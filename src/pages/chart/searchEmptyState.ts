/**
 * Symbol Search empty state (1 Dec 2026, Prtha's order): opening the
 * search with no query must not sit blank ("0 symbols" / "Start typing
 * to search"). It shows the user's Recent symbols, then a sample of
 * other available symbols, re-dealt every time the dialog opens.
 *
 * The sample is relevance-ordered, like live TradingView (checked
 * 5 Dec 2026: an empty search there leads with forex/recents and mixes
 * in the other categories — it never leads with a stocks list). A plain
 * global shuffle could deal a stocks-first top row (BA, AMD, AMZN, NFLX
 * on 5 Dec), so the pool is shuffled WITHIN each category and dealt
 * round-robin in category priority: the trader's markets first
 * (forex, metals/commodities, crypto), then indices, then stocks last.
 * Stocks stay searchable and still appear — they just never lead.
 *
 * The sample's pool is REAL data only, never invented symbols:
 * - the seeded TradingView catalog (`LIVE_WATCHLIST_SECTIONS`, 34 ids the
 *   relay can quote), and
 * - the user's own watchlist catalog (their lists + the hotlist presets).
 * In Backup mode the browse catalogue already fills the empty state, so
 * this pool is only used when the browse list is empty — in practice the
 * TV relay, which is search-only and contributes no browse rows.
 */
import { LIVE_WATCHLIST_SECTIONS } from "../../market/config.ts";
import { filterByCategory, instrumentKeyOf, type InstrumentGroup } from "../../market/feeds/instrumentSearch.ts";
import { parseId } from "../../market/symbols.ts";
import { displayNameFor, readCatalog, symbolTypeOf } from "./watchlistCatalog.ts";

/** How many sampled rows the empty state shows. */
export const EMPTY_STATE_SAMPLE_SIZE = 12;

/**
 * A random sample of `count` distinct items from `items` (Fisher–Yates
 * partial shuffle). `random` is injectable so tests can pin the shuffle.
 */
export function shuffleSample<T>(items: readonly T[], count: number, random: () => number = Math.random): T[] {
  const copy = [...items];
  const n = Math.min(count, copy.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(random() * (copy.length - i));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy.slice(0, n);
}

/** The browse category of a seeded catalog section. */
const SECTION_CATEGORY: Record<string, string> = {
  FOREX: "FOREX",
  METALS: "COMMODITY",
  INDICES: "INDEX",
  STOCKS: "STOCK",
  CRYPTO: "CRYPTO",
  FUTURES: "COMMODITY",
};

/** Metals trade as forex pairs in the watchlist grouping but are commodities in search. */
function isMetalId(id: string): boolean {
  const { ticker } = parseId(id);
  return ticker === "XAUUSD" || ticker === "XAGUSD" || ticker === "GOLD" || ticker === "SILVER";
}

/**
 * The search category of one pool id. Seeded sections carry their own
 * category; anything else (the user's own lists) derives it from the
 * watchlist type — futures and metals read as commodities, like the
 * relay's own rows.
 */
export function poolCategoryForId(id: string, section?: string): string {
  if (section && SECTION_CATEGORY[section]) return SECTION_CATEGORY[section]!;
  if (isMetalId(id)) return "COMMODITY";
  const type = symbolTypeOf(id).toUpperCase();
  return type === "FUTURES" ? "COMMODITY" : type;
}

/** One pool row: a single-source group the dialog renders like a browse row. */
function poolRow(id: string, section?: string): InstrumentGroup | null {
  const { exchange, ticker } = parseId(id);
  if (!exchange || !ticker) return null;
  return {
    id,
    key: instrumentKeyOf(ticker),
    name: displayNameFor(id),
    category: poolCategoryForId(id, section),
    sources: [{ source: "tvrelay", short: "TVR", id, ticker, label: exchange }],
  };
}

/**
 * The pool the empty-state sample is drawn from: the seeded catalog plus
 * the user's own watchlist symbols, deduped by id, in catalog order (the
 * dialog shuffles it on every open). Rows the relay cannot serve are
 * never here — every id is a real TradingView id.
 */
export function buildEmptyStatePool(): InstrumentGroup[] {
  const seen = new Set<string>();
  const rows: InstrumentGroup[] = [];
  const add = (id: string, section?: string) => {
    if (!id || seen.has(id)) return;
    const row = poolRow(id, section);
    if (!row) return;
    seen.add(id);
    rows.push(row);
  };
  for (const s of LIVE_WATCHLIST_SECTIONS) for (const id of s.symbols) add(id, s.section);
  try {
    for (const list of readCatalog().lists) {
      for (const s of list.sections) for (const id of s.symbols) add(id);
    }
  } catch {
    // A damaged catalog must not break the search box — the seeded pool stands.
  }
  return rows;
}

/**
 * Category priority for the empty-state sample (see the header comment):
 * the trader's markets first, stocks last. Anything not listed (e.g. a
 * category from the user's own lists) deals after the listed ones.
 */
export const EMPTY_STATE_CATEGORY_ORDER = ["FOREX", "COMMODITY", "CRYPTO", "INDEX", "STOCK"] as const;

/**
 * Order the pool for the empty state: shuffle WITHIN each category (so
 * every open still deals a fresh set), then deal round-robin in category
 * priority — one forex row, one commodity, one crypto, one index, one
 * stock, then the next round. The first rows are always the trader's
 * markets, and every category still shows. `random` is injectable so
 * tests can pin the shuffle.
 */
export function orderEmptyStatePool(
  pool: readonly InstrumentGroup[],
  random: () => number = Math.random,
): InstrumentGroup[] {
  const byCategory = new Map<string, InstrumentGroup[]>();
  for (const g of pool) {
    const rows = byCategory.get(g.category);
    if (rows) rows.push(g);
    else byCategory.set(g.category, [g]);
  }
  const queues = EMPTY_STATE_CATEGORY_ORDER.map((c) =>
    shuffleSample(byCategory.get(c) ?? [], Number.POSITIVE_INFINITY, random),
  );
  const rest = shuffleSample(
    pool.filter((g) => !EMPTY_STATE_CATEGORY_ORDER.includes(g.category as (typeof EMPTY_STATE_CATEGORY_ORDER)[number])),
    Number.POSITIVE_INFINITY,
    random,
  );
  if (rest.length > 0) queues.push(rest);
  const ordered: InstrumentGroup[] = [];
  for (let i = 0; i < pool.length; i++) {
    let took = false;
    for (const q of queues) {
      const row = q[i];
      if (row) {
        ordered.push(row);
        took = true;
      }
    }
    if (!took) break;
  }
  return ordered;
}

/**
 * The empty-state sample for the active tab: the pool, ordered once per
 * dialog open (see orderEmptyStatePool), filtered to the tab's category
 * ("" = all), recents removed, capped at EMPTY_STATE_SAMPLE_SIZE. An empty
 * return means the tab has no available symbols — the dialog says so
 * honestly instead of showing wrong ones.
 */
export function emptyStateSample(
  orderedPool: readonly InstrumentGroup[],
  categoryType: string | undefined,
  recentKeys: ReadonlySet<string>,
  count: number = EMPTY_STATE_SAMPLE_SIZE,
): InstrumentGroup[] {
  const inCategory = filterByCategory([...orderedPool], categoryType ?? "");
  return inCategory.filter((g) => !recentKeys.has(g.key)).slice(0, count);
}
