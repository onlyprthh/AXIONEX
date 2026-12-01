/**
 * The instrument index behind Symbol Search: one row per instrument, offered
 * by one or more sources — TradeX's model (`key` + `brokers`), in our id
 * spelling. That grouped row is the BROWSE list (empty query).
 *
 * A typed query instead lists one row per provider VARIANT
 * (`groupSearchVariants`): searching XAUUSD shows OANDA:XAUUSD,
 * VANTAGE:XAUUSD, FXCM:XAUUSD, … each with its own provider label, exactly
 * like TradingView (Prtha's rule, 1 Dec 2026) — never fold variants into
 * one row, on either feed.
 *
 * TradeX ranks by its server; we rank client-side: an exact key match first,
 * then a prefix match, then a name match, then alphabetical. A source filter
 * keeps only the groups that source offers.
 */
import type { SymbolSearchResult } from "../types.ts";
import { parseId } from "../symbols.ts";
import { isAggregateListingExchange } from "../exchangeLabel.ts";
import { feedManifest, FEED_ORDER } from "./manifest.ts";
import { TV_RELAY_PROVIDER_ID } from "./tvRelayAdapter.ts";

/** One source offering an instrument. */
export interface InstrumentSource {
  /** Provider id, e.g. `deriv`. */
  source: string;
  /** 3-letter badge, e.g. `DER`. */
  short: string;
  /** App id to open at this source, e.g. `FX:EURUSD` (or `DERIV:R_100` for a Deriv-only instrument). */
  id: string;
  ticker: string;
  /**
   * Badge text for this variant, when it is not the provider's 3-letter
   * code — a relay row's exchange in TradingView's display spelling
   * (`OANDA`, `Vantage`, `Capital.com`), i.e. the provider of that
   * variant. For the aggregate forex buckets (`FX:`, `FX_IDC:`) it is the
   * listing exchange from the id (`FX`, `FX_IDC`) — the record's exchange
   * there names the data provider (FXCM / ICE), which TradingView never
   * displays (see `variantLabel`). Absent: the badge shows `short`.
   */
  label?: string;
}

/** One row in Symbol Search. */
export interface InstrumentGroup {
  /**
   * Row identity, unique across rows: the first source's id in grouped
   * (browse) mode, the `provider::id` variant key in variant mode.
   * Absent only for hand-built groups in tests; the dialog falls back to
   * `key` then.
   */
  id?: string;
  /** Instrument key, e.g. `EURUSD` / `BTCUSD`. */
  key: string;
  name: string;
  category: string;
  sources: InstrumentSource[];
}

/** Category order in the browse list: what Prtha trades first. */
export const CATEGORY_ORDER = ["FOREX", "CRYPTO", "COMMODITY", "INDEX", "STOCK", "FUND", "OTHER"];

const QUOTE_ALIASES: Record<string, string> = { XBT: "BTC", XDG: "DOGE" };

/**
 * Normalise a provider's ticker to the instrument key: the base asset plus
 * USD. `BTCUSDT` → `BTCUSD`, `BTC-USD` → `BTCUSD`, `XBTUSD` → `BTCUSD`,
 * `frxEURUSD` → `EURUSD`, `1HZ100V` stays itself (volatility indices have
 * no USD quote to normalise).
 */
export function instrumentKeyOf(ticker: string): string {
  let t = ticker.trim().toUpperCase();
  // Deriv underlying symbols carry a market prefix: frx / cry / 1hz…
  const deriv = /^(FRX|CRY)([A-Z]{6,})$/.exec(t);
  if (deriv) t = deriv[2]!;
  // Strip separators and a trailing stable/fiat quote. Underscores stay:
  // volatility indices are `R_100`, not `R100`.
  t = t.replace(/[-/]/g, "");
  // A 6-letter ticker is already a forex/crypto pair (EURUSD, EURGBP,
  // BTCUSD) — its last three letters ARE the quote, not a suffix to strip.
  // Stripping a non-USD quote here mangled cross pairs: EURGBP lost its
  // GBP and came out as EURUSD, so the EURUSD row opened EURGBP.
  if (/^[A-Z]{6}$/.test(t)) {
    const base = t.slice(0, 3);
    return `${QUOTE_ALIASES[base] ?? base}${t.slice(3)}`;
  }
  for (const quote of ["USDT", "USDC", "USD", "EUR", "GBP"]) {
    if (t.endsWith(quote) && t.length > quote.length) {
      const base = t.slice(0, -quote.length);
      return `${QUOTE_ALIASES[base] ?? base}USD`;
    }
  }
  // Bare base (e.g. a volatility index): apply the alias, keep the rest.
  return QUOTE_ALIASES[t] ?? t;
}

/** Provider ids in the order their badges are shown (Deriv first). */
function sourceRank(source: string): number {
  const i = FEED_ORDER.indexOf(source);
  return i >= 0 ? i : FEED_ORDER.length;
}

/**
 * Merge provider search results into one row per instrument. The same
 * instrument offered by several sources folds into one row with a badge per
 * source — the way TradeX shows `DER / BIN / BYB / CB / KRK / OKX` on one
 * row. The first result's description wins; sources sort Deriv-first.
 */
/** Human-readable currency names, for a real description instead of a bare pair code. */
const CURRENCY_NAMES: Record<string, string> = {
  USD: "U.S. Dollar", EUR: "Euro", GBP: "British Pound", JPY: "Japanese Yen",
  AUD: "Australian Dollar", CAD: "Canadian Dollar", CHF: "Swiss Franc",
  NZD: "New Zealand Dollar", SEK: "Swedish Krona", NOK: "Norwegian Krone",
  DKK: "Danish Krone", PLN: "Polish Zloty", CZK: "Czech Koruna",
  HUF: "Hungarian Forint", TRY: "Turkish Lira", ZAR: "South African Rand",
  MXN: "Mexican Peso", SGD: "Singapore Dollar", HKD: "Hong Kong Dollar",
  CNY: "Chinese Yuan", KRW: "South Korean Won", INR: "Indian Rupee",
  BRL: "Brazilian Real", RUB: "Russian Ruble", ILS: "Israeli Shekel",
};

/** "AUDCAD" → "Australian Dollar / Canadian Dollar". Null when unknown. */
export function describeForexPair(key: string): string | null {
  if (key.length !== 6) return null;
  const base = CURRENCY_NAMES[key.slice(0, 3)];
  const quote = CURRENCY_NAMES[key.slice(3)];
  if (!base || !quote) return null;
  return `${base} / ${quote}`;
}

/**
 * The row's description, TradeX-style (`build_instruments` strips the venue
 * suffix from the name and lets the badges carry the source): drop a
 * trailing " (Venue)" so the name is the instrument, not the venue, and for
 * a forex pair prefer the human-readable currency names over the bare code.
 */
function groupName(r: SymbolSearchResult, key: string): string {
  const raw = (r.description || r.symbol).replace(/\s*\([^)]*\)\s*$/, "");
  // Only a forex pair gets the currency-names description; a 6-letter
  // crypto/commodity key must not be misread as two currencies.
  const pretty = (r.type || "").toLowerCase() === "forex" ? describeForexPair(key) : null;
  if (pretty) return pretty;
  return raw || r.symbol;
}

export function groupSearchResults(results: SymbolSearchResult[]): InstrumentGroup[] {
  const groups = new Map<string, InstrumentGroup>();
  for (const r of results) {
    const key = instrumentKeyOf(r.symbol);
    const manifest = feedManifest(r.provider);
    const source: InstrumentSource = {
      source: r.provider,
      short: manifest?.short ?? r.provider.slice(0, 3).toUpperCase(),
      id: r.id,
      ticker: r.symbol,
    };
    const g = groups.get(key);
    if (g) {
      if (!g.sources.some((s) => s.source === source.source)) g.sources.push(source);
      if (!g.name && r.description) g.name = groupName(r, key);
    } else {
      groups.set(key, {
        id: source.id,
        key,
        name: groupName(r, key),
        category: (r.type || "other").toUpperCase(),
        sources: [source],
      });
    }
  }
  for (const g of groups.values()) g.sources.sort((a, b) => sourceRank(a.source) - sourceRank(b.source));
  return [...groups.values()];
}

/**
 * One row per provider variant — the search rule (1 Dec 2026, Prtha's
 * correction): searching XAUUSD lists EVERY provider variant
 * independently (OANDA:XAUUSD, VANTAGE:XAUUSD, FXCM:XAUUSD, …), each with
 * its own provider label, exactly like TradingView — never fold variants
 * into one row. The same rule holds on the backup servers (Deriv's
 * XAUUSD, Biquote's XAUUSD, … each its own row).
 *
 * Identity is (provider, id): the same TradingView id served by two feeds
 * (Deriv's `FX:XAUUSD` vs the relay's `FX:XAUUSD`) stays two rows, because
 * the feeds are independent. A provider returning the same variant twice
 * is deduped. Rows keep the providers' own order (the relay's ranking
 * leads); `rankGroups` only re-orders by query relevance.
 *
 * The badge label is the variant's exchange for relay rows — TradingView's
 * own spelling (`OANDA`, `Vantage`, `Capital.com`) — and the provider's
 * 3-letter code for backup rows (`DER`, `BIQ`, …), where the provider
 * itself is the label. One exception: the aggregate forex buckets (`FX:`,
 * `FX_IDC:`) — their record's exchange names the DATA provider (FXCM /
 * ICE), which TradingView never displays, so those rows are badged with
 * the listing exchange from the id (`FX`, `FX_IDC`). Otherwise plain
 * `FX:EURUSD` hides behind an "FXCM" badge and is unfindable in search.
 */
function variantLabel(r: SymbolSearchResult): string | undefined {
  if (r.provider !== TV_RELAY_PROVIDER_ID) return undefined;
  const listing = parseId(r.id).exchange;
  if (isAggregateListingExchange(listing)) return listing;
  return r.exchange || undefined;
}

export function groupSearchVariants(results: SymbolSearchResult[]): InstrumentGroup[] {
  const groups = new Map<string, InstrumentGroup>();
  for (const r of results) {
    const key = instrumentKeyOf(r.symbol);
    const variantId = `${r.provider}::${r.id}`;
    if (groups.has(variantId)) continue;
    const manifest = feedManifest(r.provider);
    const source: InstrumentSource = {
      source: r.provider,
      short: manifest?.short ?? r.provider.slice(0, 3).toUpperCase(),
      id: r.id,
      ticker: r.symbol,
      label: variantLabel(r),
    };
    groups.set(variantId, {
      id: variantId,
      key,
      name: groupName(r, key),
      category: (r.type || "other").toUpperCase(),
      sources: [source],
    });
  }
  return [...groups.values()];
}

/** Keep only the groups a source offers (`""` = all sources). */
export function filterBySource(groups: InstrumentGroup[], source: string): InstrumentGroup[] {
  if (!source) return groups;
  return groups.filter((g) => g.sources.some((s) => s.source === source));
}

/** Keep only the groups in a category (`""` = all categories). */
export function filterByCategory(groups: InstrumentGroup[], category: string): InstrumentGroup[] {
  if (!category) return groups;
  const want = category.toUpperCase();
  return groups.filter((g) => g.category.toUpperCase() === want);
}

function matchScore(g: InstrumentGroup, q: string): number {
  const key = g.key.toUpperCase();
  const name = g.name.toUpperCase();
  // Tier 0: the exact id the user typed, or the canonical/default
  // variant of the typed ticker (`FX:EURUSD` for "EURUSD") — the row
  // the user almost always wants first. Without this the canonical
  // variant tied with every other exact-ticker variant at score 0 and
  // could be buried below broker variants in relay order, so plain
  // `FX:EURUSD` went missing from the visible results.
  if (g.sources.some(({ id }) => id.toUpperCase() === q || id.toUpperCase() === `FX:${q}`)) return 0;
  // Tier 1: other exact-ticker variants, in relay order (stable sort).
  if (g.sources.some(({ ticker }) => ticker.toUpperCase() === q)) return 1;
  if (key === q) return 2;
  if (key.startsWith(q)) return 3;
  if (key.includes(q)) return 4;
  if (name.includes(q)) return 5;
  return 6;
}

/**
 * Rank groups for a query: exact key, prefix, contains, name match, then
 * category order, then alphabetical. An empty query lists the browse order:
 * category first (forex, crypto, …), then alphabetical.
 */
export function rankGroups(groups: InstrumentGroup[], query: string): InstrumentGroup[] {
  const q = query.trim().toUpperCase();
  const cat = (g: InstrumentGroup) => {
    const i = CATEGORY_ORDER.indexOf(g.category.toUpperCase());
    return i >= 0 ? i : CATEGORY_ORDER.length;
  };
  return [...groups].sort((a, b) => {
    if (q) {
      const s = matchScore(a, q) - matchScore(b, q);
      if (s !== 0) return s;
    }
    const c = cat(a) - cat(b);
    if (c !== 0) return c;
    return a.key.localeCompare(b.key);
  });
}

/** Prefer the exact requested ticker or ID, then the current source. */
export function pickIdForGroup(g: InstrumentGroup, currentSource?: string | null, query = ""): string {
  const requested = query.trim().toUpperCase();
  const exact = g.sources.filter(s => s.id.toUpperCase() === requested || s.ticker.toUpperCase() === requested);
  const candidates = exact.length ? exact : g.sources;
  return candidates.find(s => s.source === currentSource)?.id ?? candidates[0]?.id ?? "";
}

/** `DERIV:…` (a Deriv-only instrument, or a legacy Deriv id) → provider id `deriv`; every other exchange is served by the TV relay (for badges and the row click). */
export function providerIdOfSymbolId(id: string): string {
  const { exchange } = parseId(id);
  if (exchange === "DERIV") return "deriv";
  return "tvrelay";
}
