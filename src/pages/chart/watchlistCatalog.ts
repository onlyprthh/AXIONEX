import { useEffect, useState } from "react";
import { safeStorage } from "../../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefJson,
  writeSyncedPref,
} from "../../lib/syncedPrefs.ts";
import { isUuid, uid } from "../../lib/uid.ts";
import type { WatchlistSection } from "../../market/index.ts";
import { DEFAULT_WATCHLIST } from "../../market/config.ts";
import { displayTicker, normalizeSymbolIds, parseId, toYahooTicker } from "../../market/symbols.ts";
import { ownerId, watchlistsCollection, type WatchlistRow } from "../../services/persistence.ts";

/**
 * Watchlist catalogues (TradingView's "Watchlists" dialog): the user's own
 * lists plus TradingView's US-Exchanges Hotlists. Lists and the columns-menu
 * display prefs persist in localStorage, like the rest of the app's prefs.
 *
 * Hotlists are STATIC presets: the app has no live screener, so their
 * symbols are well-known US tickers the app's providers can quote (Yahoo
 * maps every NASDAQ/NYSE id directly). A row with no live quote shows "—",
 * never an invented price.
 */

export interface WatchlistList {
  id: string;
  name: string;
  /** "Red list" is TradingView's flagged list; hotlists are the presets. */
  kind: "flagged" | "created" | "hotlist";
  sections: WatchlistSection[];
}

export interface WatchlistCatalog {
  lists: WatchlistList[];
  activeId: string;
}

/** TradingView's Hotlists (US Exchanges), in the order TradingView shows them. */
export const HOTLIST_NAMES = [
  "Volume Gainers",
  "Percent Change Gainers",
  "Percent Change Losers",
  "Percent Range Gainers",
  "Percent Range Losers",
  "Gap Gainers",
  "Gap Losers",
  "Percent Gap Gainers",
  "Percent Gap Losers",
] as const;

/**
 * Static hotlist seeds — well-known US large caps, all real TradingView
 * ids, so the relay can quote them. They are preset membership only: the
 * app has no live screener, so nothing here claims a symbol is gaining or
 * losing today.
 */
const HOTLIST_SEEDS: Record<(typeof HOTLIST_NAMES)[number], string[]> = {
  "Volume Gainers": ["NASDAQ:AAPL", "NASDAQ:TSLA", "NASDAQ:NVDA", "NASDAQ:AMD", "NASDAQ:MSFT"],
  "Percent Change Gainers": ["NASDAQ:NVDA", "NASDAQ:TSLA", "NASDAQ:META", "NASDAQ:AMD", "NASDAQ:NFLX"],
  "Percent Change Losers": ["NASDAQ:INTC", "NYSE:BA", "NASDAQ:PYPL", "NYSE:DIS", "NASDAQ:ZM"],
  "Percent Range Gainers": ["NASDAQ:NVDA", "NASDAQ:AMZN", "NASDAQ:MSFT", "NASDAQ:GOOGL", "NASDAQ:AAPL"],
  "Percent Range Losers": ["NASDAQ:INTC", "NYSE:BA", "NASDAQ:ZM", "NYSE:DIS", "NASDAQ:PYPL"],
  "Gap Gainers": ["NASDAQ:TSLA", "NASDAQ:NVDA", "NASDAQ:META", "NASDAQ:AMD", "NASDAQ:NFLX"],
  "Gap Losers": ["NASDAQ:INTC", "NYSE:BA", "NASDAQ:PYPL", "NYSE:DIS", "NASDAQ:ZM"],
  "Percent Gap Gainers": ["NASDAQ:NVDA", "NASDAQ:TSLA", "NASDAQ:AMZN", "NASDAQ:GOOGL", "NASDAQ:MSFT"],
  "Percent Gap Losers": ["NASDAQ:INTC", "NYSE:BA", "NASDAQ:ZM", "NASDAQ:PYPL", "NYSE:DIS"],
};

export const CATALOG_KEY = "tv_watchlists_v2";
const LEGACY_KEY = "tv_watchlist_v1";

function hotlist(id: string, name: (typeof HOTLIST_NAMES)[number]): WatchlistList {
  return { id, name, kind: "hotlist", sections: [{ section: "SECTION 1", symbols: [...HOTLIST_SEEDS[name]] }] };
}

/**
 * The fresh catalogue, rebuilt from TradingView symbols (30 Nov 2026 —
 * the old single-symbol "forex" default is deleted, not patched): one
 * "My watchlist" list holding the full default watchlist — forex, metals,
 * indices, stocks, crypto, futures — plus the flagged Red list and the 9
 * hotlists. The default list's name is just a starting name, never a
 * hardcoded header: it is a normal created list the user can rename,
 * delete, or replace, and the panel header always shows the active
 * list's real name.
 */
export function defaultCatalog(): WatchlistCatalog {
  return {
    lists: [
      { id: "tradingview", name: "My watchlist", kind: "created", sections: DEFAULT_WATCHLIST.map((s) => ({ ...s, symbols: [...s.symbols] })) },
      { id: "red", name: "Red list", kind: "flagged", sections: [{ section: "SECTION 1", symbols: ["NASDAQ:AAPL", "NASDAQ:TSLA"] }] },
      ...HOTLIST_NAMES.map((name, i) => hotlist(`hotlist-${i + 1}`, name)),
    ],
    activeId: "tradingview",
  };
}

/**
 * One-time migration of saved lists to TradingView ids: an old
 * provider-prefixed row (`DERIV:frxGBPUSD`) becomes the TradingView id
 * for the same instrument (`FX:GBPUSD`). Same pair, same chart — only
 * the id changes, so the relay can serve it. Rows with no TradingView
 * equivalent (Deriv volatility indices) are left exactly as they are.
 * Runs on the existing load paths below (local catalog and cloud rows);
 * never deletes a list, a section, or a symbol.
 */
function normalizeList(list: WatchlistList): WatchlistList {
  return { ...list, sections: list.sections.map((s) => ({ ...s, symbols: normalizeSymbolIds(s.symbols) })) };
}

function normalizeCatalog(catalog: WatchlistCatalog): { catalog: WatchlistCatalog; changed: boolean } {
  let changed = false;
  const lists = catalog.lists.map((l) => {
    const next = normalizeList(l);
    if (JSON.stringify(next.sections) !== JSON.stringify(l.sections)) changed = true;
    return next;
  });
  return { catalog: { ...catalog, lists }, changed };
}

function validCatalog(parsed: unknown): parsed is WatchlistCatalog {
  if (!parsed || typeof parsed !== "object") return false;
  const c = parsed as WatchlistCatalog;
  return (
    typeof c.activeId === "string" &&
    Array.isArray(c.lists) &&
    c.lists.every(
      (l) =>
        typeof l?.id === "string" &&
        typeof l?.name === "string" &&
        ["flagged", "created", "hotlist"].includes(l.kind) &&
        Array.isArray(l.sections) &&
        l.sections.every((s) => typeof s?.section === "string" && Array.isArray(s.symbols)),
    ) &&
    c.lists.some((l) => l.id === c.activeId)
  );
}

export function readCatalog(): WatchlistCatalog {
  try {
    const raw = safeStorage.getItem(CATALOG_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (validCatalog(parsed)) {
      const { catalog, changed } = normalizeCatalog(parsed);
      if (changed) writeCatalog(catalog);
      return catalog;
    }
  } catch {
    // Fall through to the legacy list, then the default.
  }
  // Migrate the pre-catalogue single list (tv_watchlist_v1) into
  // "My watchlist", preserving the user's symbols and sections (old
  // provider ids are mapped to TradingView ids on the way in).
  try {
    const raw = safeStorage.getItem(LEGACY_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed) && parsed.every((s) => typeof s?.section === "string" && Array.isArray(s.symbols))) {
      const base = defaultCatalog();
      base.lists = base.lists.map((l) =>
        l.id === "tradingview" ? { ...l, sections: (parsed as WatchlistSection[]).map((s) => ({ ...s, symbols: normalizeSymbolIds(s.symbols) })) } : l,
      );
      return base;
    }
  } catch {
    // Fall through to the default.
  }
  return defaultCatalog();
}

export function writeCatalog(catalog: WatchlistCatalog): void {
  safeStorage.setItem(CATALOG_KEY, JSON.stringify(catalog));
}

export function activeList(catalog: WatchlistCatalog): WatchlistList {
  return catalog.lists.find((l) => l.id === catalog.activeId) ?? catalog.lists[0]!;
}

// ── Cloud sync (Phase 4) ──────────────────────────────────────────────────
// The user's own lists (flagged + created) sync to the `watchlists`
// collection; the hotlists are static presets that regenerate from seeds
// on every device and are never uploaded. The row's `is_default` carries
// the active list (the list the user is viewing), so the active selection
// syncs too. The row has no `kind` column: a list named "Red list" reads
// back as the flagged list, everything else as created.

// NOTE: the local list ids are NOT UUIDs ("red", "forex", "hotlist-n").
// They are the local identity only — the send boundary
// (`watchlistToRow` in services/persistence.ts) strips a non-UUID id
// before the upsert, so the database generates one and the row merges
// by (user_id, name). Never send a local id verbatim to the uuid column.
function listToRow(list: WatchlistList, isDefault: boolean): WatchlistRow {
  return {
    id: list.id,
    user_id: ownerId() ?? "",
    name: list.name,
    symbols: list.sections.flatMap((s) => s.symbols),
    groups: list.sections.map((s) => ({ name: s.section, symbols: [...s.symbols] })),
    is_default: isDefault,
    created_at: new Date().toISOString(),
    revision: 1,
    deleted_at: null,
    updated_at: new Date().toISOString(),
  };
}

function rowToList(row: WatchlistRow): WatchlistList {
  return {
    id: row.id,
    name: row.name,
    kind: row.name === "Red list" ? "flagged" : "created",
    sections:
      row.groups.length > 0
        ? row.groups.map((g) => ({ section: g.name, symbols: normalizeSymbolIds(g.symbols) }))
        : [{ section: "SECTION 1", symbols: normalizeSymbolIds(row.symbols) }],
  };
}

/** The user's own lists — the only ones that sync (hotlists regenerate). */
export function syncableLists(catalog: WatchlistCatalog): WatchlistList[] {
  return catalog.lists.filter((l) => l.kind !== "hotlist");
}

/** Upload the user's own lists to the synced watchlists collection. */
export async function syncCatalogToCloud(catalog: WatchlistCatalog): Promise<boolean> {
  if (!ownerId()) return false;
  const lists = syncableLists(catalog);
  if (!lists.length) return false;
  return watchlistsCollection.saveMany(lists.map((l) => listToRow(l, l.id === catalog.activeId)));
}

/**
 * Load the user's lists from the cloud and merge them into a local
 * catalog. Cloud lists replace the local created/flagged lists of the
 * same name (remote wins); local lists the cloud has never seen are
 * preserved (they upload on the next sync); hotlists always regenerate
 * from seeds. The active list is restored from the cloud's `is_default`
 * flag when it names a list that exists.
 */
export async function loadCatalogFromCloud(local: WatchlistCatalog): Promise<WatchlistCatalog> {
  if (!ownerId()) return local;
  const rows = await watchlistsCollection.load();
  const deleted = new Set(watchlistsCollection.deletedKeys());
  return mergeCatalogRows(local, rows, deleted);
}

/** Keep local editor identities stable when a cloud row acquires a UUID.
 * The database still merges by (user_id, name); an incoming server UUID
 * must not unmount an open watchlist/section name editor.
 */
export function mergeCatalogRows(local: WatchlistCatalog, rows: readonly WatchlistRow[], deleted: ReadonlySet<string>): WatchlistCatalog {
  if (!rows.length && !deleted.size) return local;
  const cloudIds = new Set(rows.map(row => row.id));
  const cloudLists = rows.map(row => {
    const list = rowToList(row);
    // A cloud row matches the local list of the same name — and a row
    // still named "TradingView" (the pre-rename seed name) matches the
    // local default list, whose seed name is now "My watchlist". Without
    // that alias the rename would duplicate the list for every user
    // whose cloud row still carries the old name. The merged list keeps
    // the cloud row's name: a saved name is the user's real name, and
    // only they rename it.
    const same = local.lists.find(l => l.kind !== "hotlist" && (l.name === row.name || (l.id === "tradingview" && row.name === "TradingView")));
    // Do not reuse an id belonging to another live cloud row.
    const id = same && (same.id === row.id || !cloudIds.has(same.id)) ? same.id : row.id;
    return { ...list, id };
  });
  const cloudNames = new Set(cloudLists.map(l => l.name));
  const localOnly = local.lists.filter(l => l.kind !== "hotlist" && !cloudNames.has(l.name) && !cloudIds.has(l.id) && !deleted.has(`name:${l.name}`) && !(l.id === "tradingview" && cloudNames.has("TradingView")));
  const lists = [...cloudLists, ...localOnly, ...local.lists.filter(l => l.kind === "hotlist")];
  const defaultRow = rows.find(r => r.is_default);
  const activeId = (defaultRow && cloudLists.find(l => l.name === defaultRow.name)?.id) || local.activeId;
  return { lists, activeId: lists.some(l => l.id === activeId) ? activeId : (lists[0]?.id ?? local.activeId) };
}

/** Immutable rename operations; duplicate and blank names are rejected. Created and flagged lists rename like on TradingView; hotlists are presets and never rename. */
export function renameCatalogList(catalog: WatchlistCatalog, id: string, value: string): WatchlistCatalog | null {
  const list = catalog.lists.find(l => l.id === id);
  const name = value.trim();
  if (!list || list.kind === "hotlist" || !name || catalog.lists.some(l => l.id !== id && l.name.toLowerCase() === name.toLowerCase())) return null;
  return { ...catalog, lists: catalog.lists.map(l => l.id === id ? { ...l, name } : l) };
}

/**
 * Immutable list deletion. Created and flagged lists delete like on
 * TradingView; hotlists are presets and never delete. Refuses the last
 * remaining user-owned list — the panel always has at least one list to
 * show, and an empty catalogue has no honest header to display.
 */
export function deleteCatalogList(catalog: WatchlistCatalog, id: string): WatchlistCatalog | null {
  const list = catalog.lists.find(l => l.id === id);
  if (!list || list.kind === "hotlist") return null;
  const owned = catalog.lists.filter(l => l.kind !== "hotlist");
  if (owned.length <= 1) return null;
  const lists = catalog.lists.filter(l => l.id !== id);
  const activeId = catalog.activeId === id ? (lists.find(l => l.kind !== "hotlist") ?? lists[0]!).id : catalog.activeId;
  return { lists, activeId };
}

/**
 * Move one element of an array from one index to another (pure, immutable).
 * Out-of-range or no-op moves return a copy unchanged. These lived in the
 * new shell's watchlist types; they are pure list helpers, so they live
 * here now, next to the other catalog operations.
 */
export function reorderSections(
  sections: readonly WatchlistSection[],
  from: number,
  to: number,
): WatchlistSection[] {
  if (from < 0 || from >= sections.length || to < 0 || to >= sections.length || from === to) {
    return [...sections];
  }
  const next = [...sections];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

export function reorderSymbols(
  symbols: readonly string[],
  from: number,
  to: number,
): string[] {
  if (from < 0 || from >= symbols.length || to < 0 || to >= symbols.length || from === to) {
    return [...symbols];
  }
  const next = [...symbols];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

export function renameCatalogSection(catalog: WatchlistCatalog, id: string, previous: string, value: string): WatchlistCatalog | null {
  const list = catalog.lists.find(l => l.id === id);
  const name = value.trim();
  if (!list || list.kind !== "created" || !name || !list.sections.some(s => s.section === previous)
    || list.sections.some(s => s.section !== previous && s.section.toLowerCase() === name.toLowerCase())) return null;
  return { ...catalog, lists: catalog.lists.map(l => l.id === id ? { ...l, sections: l.sections.map(s => s.section === previous ? { ...s, section: name } : s) } : l) };
}

/** Rename a cloud list without accidentally creating a second active list.
 * The old name is retained as a tombstone by the existing name-key protocol. */
export async function renameCloudWatchlist(previous: WatchlistList, next: WatchlistList, isDefault: boolean): Promise<boolean> {
  const owner = ownerId();
  if (!owner) return false;
  const rows = await watchlistsCollection.loadFromCloud();
  if (rows === null || ownerId() !== owner) return false;
  const old = rows.find(r => r.name === previous.name);
  if (!old || !isUuid(old.id) || rows.some(r => r.name === next.name && r.name !== previous.name)) return false;
  return watchlistsCollection.renameWatchlist(`name:${previous.name}`, old, listToRow({ ...next, id: uid() }, isDefault));
}

/** Next free "SECTION n" name inside a list. */
export function nextSectionName(list: WatchlistList): string {
  let n = list.sections.length + 1;
  const taken = new Set(list.sections.map((s) => s.section));
  while (taken.has(`SECTION ${n}`)) n++;
  return `SECTION ${n}`;
}

/** Next free copy name ("forex copy", "forex copy 2", …). */
export function nextCopyName(catalog: WatchlistCatalog, name: string): string {
  const taken = new Set(catalog.lists.map((l) => l.name));
  if (!taken.has(`${name} copy`)) return `${name} copy`;
  let n = 2;
  while (taken.has(`${name} copy ${n}`)) n++;
  return `${name} copy ${n}`;
}

// ── Upload: which symbols the app knows ─────────────────────────────────────

const KNOWN_EXCHANGES = new Set([
  "NASDAQ", "NYSE", "AMEX", "ARCA", "NYSEARCA", "BATS", "CBOE", "OTC",
  "FX", "FX_IDC", "OANDA", "FOREXCOM", "FXCM", "SAXO", "PEPPERSTONE",
  "BINANCE", "COINBASE", "BITSTAMP", "KRAKEN", "CRYPTO", "BITFINEX", "GEMINI",
  "SP", "DJ", "TVC", "COMEX", "NYMEX", "CME_MINI", "CBOT_MINI", "CME",
  "LSE", "TSE", "XETR", "FWB", "HKEX", "TSX", "TSXV", "ASX", "EURONEXT", "SIX",
  "BME", "MIL", "NSE", "BSE", "KRX", "SSE", "SZSE", "TWSE", "SGX", "OMXSTO", "OSL", "BMFBOVESPA",
]);

/** Bare crypto tickers that are symbols in their own right (BTCUSD, …). */
const BARE_CRYPTO_NAMES = ["BTCUSD", "ETHUSD", "SOLUSD", "BNBUSD", "XRPUSD", "ADAUSD"];

/**
 * Normalise one uploaded line to a TradingView-style id the app can quote,
 * or null when the app has no mapping for it. Bare 1–5 letter tickers read
 * as NASDAQ (the app's symbol search resolves them the same way).
 */
export function normaliseUploadedSymbol(line: string): string | null {
  const raw = line.trim().replace(/^["']|["']$/g, "").split(/[,\t;]/)[0]?.trim() ?? "";
  if (!raw) return null;
  if (!raw.includes(":")) {
    const upper = raw.toUpperCase();
    // Bare crypto names (BTCUSD, …) are symbols in their own right.
    if (BARE_CRYPTO_NAMES.includes(upper)) return upper;
    if (!/^[A-Za-z][A-Za-z0-9.-]{0,4}$/.test(raw)) return null;
    return `NASDAQ:${upper.replace(/\./g, ".")}`;
  }
  const id = raw.toUpperCase();
  const { exchange, ticker } = parseId(id);
  if (!exchange || !ticker || !KNOWN_EXCHANGES.has(exchange)) return null;
  // Yahoo must be able to spell the ticker (US/FX/crypto/specials all map).
  if (toYahooTicker(id) === null) return null;
  return id;
}

/** Split uploaded text into symbols the app knows and lines it skipped. */
export function parseUpload(text: string): { known: string[]; skipped: string[] } {
  const known: string[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const id = normaliseUploadedSymbol(trimmed);
    if (id && !seen.has(id)) {
      seen.add(id);
      known.push(id);
    } else if (!id) {
      skipped.push(trimmed);
    }
  }
  return { known, skipped };
}

// ── Display names (Symbol display → Name) ───────────────────────────────────

/** Display names for the symbols the app ships with; anything else falls back to its ticker. */
const DISPLAY_NAMES: Record<string, string> = {
  "NASDAQ:AAPL": "Apple Inc.",
  "NASDAQ:TSLA": "Tesla, Inc.",
  "NASDAQ:NVDA": "NVIDIA Corporation",
  "NASDAQ:MSFT": "Microsoft Corporation",
  "NASDAQ:AMZN": "Amazon.com, Inc.",
  "NASDAQ:META": "Meta Platforms, Inc.",
  "NASDAQ:GOOGL": "Alphabet Inc.",
  "NASDAQ:AMD": "Advanced Micro Devices, Inc.",
  "NASDAQ:NFLX": "Netflix, Inc.",
  "NASDAQ:INTC": "Intel Corporation",
  "NASDAQ:PYPL": "PayPal Holdings, Inc.",
  "NASDAQ:ZM": "Zoom Video Communications, Inc.",
  "NYSE:BA": "The Boeing Company",
  "NYSE:DIS": "The Walt Disney Company",
  "SP:SPX": "S&P 500",
  "NASDAQ:NDX": "Nasdaq 100",
  "DJ:DJI": "Dow Jones Industrial Average",
  "TVC:VIX": "Volatility S&P 500 Index",
  "TVC:DXY": "U.S. Dollar Index",
  "FX:EURUSD": "Euro / U.S. Dollar",
  "FX:GBPUSD": "British Pound / U.S. Dollar",
  "FX:USDJPY": "U.S. Dollar / Japanese Yen",
  "FX:XAUUSD": "Gold / U.S. Dollar",
  "FX_IDC:XAUUSD": "Gold / U.S. Dollar",
  "FX_IDC:XAGUSD": "Silver / U.S. Dollar",
  "COMEX:GC1!": "Gold Futures",
  "NYMEX:CL1!": "Crude Oil Futures",
  "BINANCE:BTCUSDT": "Bitcoin / TetherUS",
  "BINANCE:ETHUSDT": "Ethereum / TetherUS",
};

export function displayNameFor(symbol: string): string {
  return DISPLAY_NAMES[symbol] ?? displayTicker(symbol);
}

// ── Group by ────────────────────────────────────────────────────────────────

export type GroupBy = "none" | "custom" | "currency" | "symbolType" | "sector" | "exchange";

export const GROUP_BY_OPTIONS: { id: GroupBy; label: string }[] = [
  { id: "none", label: "No group" },
  { id: "custom", label: "Custom sections" },
  { id: "currency", label: "Currency" },
  { id: "symbolType", label: "Symbol type" },
  { id: "sector", label: "Sector" },
  { id: "exchange", label: "Exchange" },
];

const SECTOR_BY_TICKER: Record<string, string> = {
  AAPL: "Technology", MSFT: "Technology", NVDA: "Technology", AMD: "Technology", INTC: "Technology",
  ZM: "Technology", PYPL: "Financial", META: "Communication", GOOGL: "Communication", NFLX: "Communication",
  DIS: "Communication", AMZN: "Consumer Discretionary", TSLA: "Consumer Discretionary",
  BA: "Industrials", BTCUSDT: "Crypto", ETHUSDT: "Crypto",
};

function currencyOf(symbol: string): string {
  const { exchange, ticker } = parseId(symbol);
  if (exchange === "FX" || exchange === "FX_IDC" || exchange === "OANDA") {
    return /^[A-Z]{6}$/.test(ticker) ? ticker.slice(3) : "—";
  }
  if (ticker.endsWith("USDT") || ticker.endsWith("USDC")) return "USD";
  if (ticker.endsWith("EUR")) return "EUR";
  if (ticker.endsWith("GBP")) return "GBP";
  return "USD";
}

/** The symbol's TradingView type label ("Forex", "Crypto", …), from its id prefix. */
export function symbolTypeOf(symbol: string): string {
  const { exchange, ticker } = parseId(symbol);
  if (["FX", "FX_IDC", "OANDA", "FOREXCOM", "FXCM", "SAXO", "PEPPERSTONE"].includes(exchange)) return "Forex";
  if (["BINANCE", "COINBASE", "BITSTAMP", "KRAKEN", "CRYPTO"].includes(exchange) || /^[A-Z]+USD$/.test(ticker)) return "Crypto";
  if (["SP", "DJ", "TVC"].includes(exchange) && !ticker.endsWith("!")) return "Index";
  if (ticker.endsWith("!")) return "Futures";
  if (ticker === "XAUUSD" || ticker === "GOLD") return "Forex";
  return "Stock";
}

function sectorOf(symbol: string): string {
  const { ticker } = parseId(symbol);
  return SECTOR_BY_TICKER[ticker] ?? (symbolTypeOf(symbol) === "Stock" ? "Other" : symbolTypeOf(symbol));
}

/** Regroup the active list's symbols for the columns menu's GROUP BY choice. */
export function groupSymbols(sections: WatchlistSection[], groupBy: GroupBy): { group: string; symbols: string[] }[] {
  if (groupBy === "custom" || groupBy === "none") {
    if (groupBy === "none") {
      return [{ group: "SYMBOLS", symbols: sections.flatMap((s) => s.symbols) }];
    }
    return sections.map((s) => ({ group: s.section, symbols: [...s.symbols] }));
  }
  const keyOf = groupBy === "currency" ? currencyOf : groupBy === "symbolType" ? symbolTypeOf : groupBy === "sector" ? sectorOf : (s: string) => parseId(s).exchange || "—";
  const byKey = new Map<string, string[]>();
  for (const s of sections.flatMap((x) => x.symbols)) {
    const key = keyOf(s);
    const list = byKey.get(key) ?? [];
    list.push(s);
    byKey.set(key, list);
  }
  return [...byKey.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([group, symbols]) => ({ group, symbols }));
}

// ── Columns-menu display prefs ──────────────────────────────────────────────

export interface WatchlistDisplayPrefs {
  tableView: boolean;
  groupBy: GroupBy;
  columns: { last: boolean; change: boolean; changePct: boolean; volume: boolean; extendedHours: boolean };
  showLogo: boolean;
  /** "symbol" shows the ticker, "name" the display name. */
  symbolMode: "symbol" | "name";
}

export const DEFAULT_DISPLAY_PREFS: WatchlistDisplayPrefs = {
  tableView: false,
  groupBy: "custom",
  columns: { last: true, change: true, changePct: true, volume: false, extendedHours: false },
  showLogo: true,
  symbolMode: "symbol",
};

export const DISPLAY_PREFS_KEY = "tv_watchlist_display_v1";

export function readDisplayPrefs(): WatchlistDisplayPrefs {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  const parsed: unknown = readSyncedPrefJson("watchlistDisplay", DISPLAY_PREFS_KEY, null);
  try {
    if (parsed && typeof parsed === "object") {
      const p = parsed as Partial<WatchlistDisplayPrefs>;
      const groupBy = GROUP_BY_OPTIONS.some((o) => o.id === p.groupBy) ? (p.groupBy as GroupBy) : "custom";
      return {
        tableView: typeof p.tableView === "boolean" ? p.tableView : false,
        groupBy,
        columns: {
          last: p.columns?.last !== false,
          change: p.columns?.change !== false,
          changePct: p.columns?.changePct !== false,
          volume: p.columns?.volume === true,
          extendedHours: p.columns?.extendedHours === true,
        },
        showLogo: p.showLogo !== false,
        symbolMode: p.symbolMode === "name" ? "name" : "symbol",
      };
    }
  } catch {
    // Fall through to the defaults.
  }
  return { ...DEFAULT_DISPLAY_PREFS, columns: { ...DEFAULT_DISPLAY_PREFS.columns } };
}

export function writeDisplayPrefs(prefs: WatchlistDisplayPrefs): void {
  safeStorage.setItem(DISPLAY_PREFS_KEY, JSON.stringify(prefs));
  writeSyncedPref("watchlistDisplay", JSON.stringify(prefs));
}

/** The columns-menu display prefs, kept across sessions. */
export function useWatchlistDisplay(): [WatchlistDisplayPrefs, (next: WatchlistDisplayPrefs) => void] {
  const [prefs, setPrefs] = useState<WatchlistDisplayPrefs>(readDisplayPrefs);
  const update = (next: WatchlistDisplayPrefs) => {
    setPrefs(next);
    writeDisplayPrefs(next);
  };
  // A cloud restore on a fresh browser lands after this hook first read
  // the prefs — pick it up when the prefs blob changes.
  useEffect(() => {
    const refresh = () => {
      const next = readDisplayPrefs();
      setPrefs((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  return [prefs, update];
}
