/**
 * The instrument index behind Symbol Search: one row per instrument, offered
 * by one or more sources — TradeX's model (`key` + `brokers`), in our id
 * spelling.
 *
 * TradeX ranks by its server; we rank client-side: an exact key match first,
 * then a prefix match, then a name match, then alphabetical. A source filter
 * keeps only the groups that source offers.
 */
import type { SymbolSearchResult } from "../types.ts";
import { parseId } from "../symbols.ts";
import { feedManifest, FEED_ORDER } from "./manifest.ts";

/** One source offering an instrument. */
export interface InstrumentSource {
  /** Provider id, e.g. `deriv`. */
  source: string;
  /** 3-letter badge, e.g. `DER`. */
  short: string;
  /** App id to open at this source, e.g. `DERIV:frxEURUSD`. */
  id: string;
  ticker: string;
}

/** One row in Symbol Search. */
export interface InstrumentGroup {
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
  if (g.sources.some(({ id, ticker }) => id.toUpperCase() === q || ticker.toUpperCase() === q)) return 0;
  if (key === q) return 1;
  if (key.startsWith(q)) return 2;
  if (key.includes(q)) return 3;
  if (name.includes(q)) return 4;
  return 5;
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

/** `DERIV:frxEURUSD` → provider id `deriv` (for badges and the row click). */
export function providerIdOfSymbolId(id: string): string {
  const { exchange } = parseId(id);
  const map: Record<string, string> = {
    DERIV: "deriv",
    BYBIT: "bybit",
    BINANCE: "binance",
    COINBASE: "coinbase",
    KRAKEN: "kraken",
    OKX: "okx",
    YAHOO: "yahoo",
  };
  return map[exchange] ?? exchange.toLowerCase();
}
