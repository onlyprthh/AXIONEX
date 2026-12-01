import { DEMO_SYMBOL_NAMES } from "../services/demo/instruments.ts";

/**
 * Which market-data providers are enabled, from `VITE_DATA_PROVIDERS`.
 *
 * A comma-separated list, tried in order for every symbol: the first provider
 * that can serve a symbol is used, and the next one takes over when it fails.
 * `demo` alone runs the bundled offline data instead of any live source.
 *
 * Live set (30 Nov 2026): `tvrelay` is the ONLY live feed — TradingView
 * data through the standalone `tv-relay-server`. Deriv was disconnected
 * at Prtha's order on 30 Nov 2026 (relay-only feed) and came back the
 * same day as the backup feed; on 1 Dec 2026 the other no-key providers
 * (Biquote, Binance, Bybit, Coinbase, Kraken, OKX) were restored from
 * quarantine as backup-only feeds too, at his order. Backup providers
 * are constructed in `src/adapter/live.ts` (gated: they never serve
 * while the relay is up) but are deliberately NOT known ids here — a
 * stale `VITE_DATA_PROVIDERS` naming one logs a warning and is ignored,
 * so the relay stays the only live feed by configuration.
 * Volume profiles: relay candles carry real traded volume, so profiles
 * refine from finer relay bars; the old Deriv tick backfill path has no
 * tick source any more and fails gracefully (error state, never a
 * crash) for a volumeless range. The two providers that cannot serve in
 * the cloud (Yahoo, TradingView bridge) stay quarantined in
 * `src/market/legacy-providers/` and are not known ids here.
 */

export const KNOWN_PROVIDERS = ["tvrelay", "demo"] as const;
export type ProviderId = (typeof KNOWN_PROVIDERS)[number];

export const DEFAULT_PROVIDERS: ProviderId[] = ["tvrelay"];

export function parseProviders(raw: string | undefined | null): ProviderId[] {
  if (!raw || !raw.trim()) return [...DEFAULT_PROVIDERS];
  const seen = new Set<ProviderId>();
  for (const part of raw.split(",")) {
    const id = part.trim().toLowerCase();
    if ((KNOWN_PROVIDERS as readonly string[]).includes(id)) seen.add(id as ProviderId);
    else if (id) console.warn(`[market] unknown provider "${id}" in VITE_DATA_PROVIDERS — ignored`);
  }
  const list = seen.size > 0 ? [...seen] : [...DEFAULT_PROVIDERS];
  // The relay is the only live feed; no env ordering can add a failover.
  return list;
}

/** The live providers are all browser-native (plain HTTPS/WSS): the relay in any mode. */
export const BROWSER_PROVIDERS: readonly ProviderId[] = ["tvrelay"];

export function providersForMode(raw: string | undefined, mode: string): ProviderId[] {
  const configured = parseProviders(raw);
  if (mode !== "cloud") return configured;
  const direct = configured.filter((id) => BROWSER_PROVIDERS.includes(id));
  return direct.length > 0 ? direct : [...BROWSER_PROVIDERS];
}

export function getConfiguredProviders(): string[] {
  return providersForMode(import.meta.env.VITE_DATA_PROVIDERS as string | undefined, import.meta.env.MODE);
}

/** Demo mode: the bundled offline instruments, no live provider. */
export function isDemoMode(providers: readonly string[] = getConfiguredProviders()): boolean {
  return providers.length === 1 && providers[0] === "demo";
}

export function getDefaultSymbol(providers: readonly string[] = getConfiguredProviders()): string {
  if (isDemoMode(providers)) return DEMO_SYMBOL_NAMES[0] ?? "BTCUSD";
  if (providers.includes("tvrelay")) return "FX:EURUSD";
  return "BINANCE:BTCUSDT";
}

export interface WatchlistSection {
  section: string;
  symbols: string[];
}

/**
 * The default watchlist, rebuilt fresh from TradingView's own symbols
 * (30 Nov 2026 — the old provider-prefixed lists are deleted, not patched).
 * Every id below is a real TradingView symbol: forex and metals as `FX:`,
 * indices as `SP:`/`NASDAQ:`/`DJ:`/`TVC:`/`XETR:`, stocks as `NASDAQ:`,
 * crypto as `BINANCE:`, futures as `COMEX:`/`NYMEX:` and oil as `TVC:USOIL`.
 * The relay serves all of them, so Symbol Search can open any of them too —
 * this list is only the starting preset. Volatility indices and other
 * Deriv-only instruments are NOT here: TradingView does not list them.
 */
const LIVE_WATCHLIST: WatchlistSection[] = [
  { section: "FOREX", symbols: ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX:AUDUSD", "FX:USDCAD", "FX:USDCHF", "FX:NZDUSD", "FX:EURGBP", "FX:EURJPY", "FX:GBPJPY"] },
  { section: "METALS", symbols: ["FX:XAUUSD", "FX:XAGUSD"] },
  { section: "INDICES", symbols: ["SP:SPX", "NASDAQ:NDX", "DJ:DJI", "TVC:VIX", "TVC:DXY", "XETR:DAX", "TVC:NI225"] },
  { section: "STOCKS", symbols: ["NASDAQ:AAPL", "NASDAQ:MSFT", "NASDAQ:NVDA", "NASDAQ:TSLA", "NASDAQ:AMZN", "NASDAQ:META", "NASDAQ:NFLX", "NASDAQ:GOOGL"] },
  { section: "CRYPTO", symbols: ["BINANCE:BTCUSDT", "BINANCE:ETHUSDT", "BINANCE:SOLUSDT"] },
  { section: "FUTURES", symbols: ["COMEX:GC1!", "NYMEX:CL1!", "COMEX:SI1!", "TVC:USOIL"] },
];

/**
 * The full seeded TradingView catalog (same 34 ids as LIVE_WATCHLIST):
 * the pool Symbol Search draws its empty-state sample from when the feed
 * has no browse catalogue (the TV relay is search-only). Every id is a
 * real TradingView symbol the relay can quote — nothing here is invented.
 */
export const LIVE_WATCHLIST_SECTIONS: readonly WatchlistSection[] = LIVE_WATCHLIST;

/**
 * The fresh-user default watchlist, in Prtha's order (30 Nov 2026):
 * his 4 core pairs first — EURUSD, GBPUSD, USDJPY, XAUUSD — then a
 * varied handful across forex, crypto, stocks, indices and metals.
 * Flat (one section) so the order is exactly as listed. Every id is
 * drawn from the full LIVE_WATCHLIST catalog above; the catalog itself
 * is untouched — this is only which pairs the default watchlist shows.
 */
const DEFAULT_WATCHLIST_ORDER: string[] = [
  "FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX:XAUUSD",
  "FX:AUDUSD", "FX:USDCAD",
  "BINANCE:BTCUSDT", "BINANCE:ETHUSDT", "BINANCE:SOLUSDT",
  "NASDAQ:AAPL", "NASDAQ:MSFT", "NASDAQ:NVDA",
  "SP:SPX", "NASDAQ:NDX",
  "FX:XAGUSD", "TVC:DXY",
];

/** The full 34-symbol TradingView catalog the default order is drawn from. */
const LIVE_WATCHLIST_SYMBOLS: ReadonlySet<string> = new Set(
  LIVE_WATCHLIST.flatMap((s) => s.symbols),
);

export function getDefaultWatchlist(providers: readonly string[]): WatchlistSection[] {
  if (isDemoMode(providers)) return [{ section: "CRYPTO", symbols: [...DEMO_SYMBOL_NAMES] }];
  // The relay serves every market; the fresh-user watchlist shows Prtha's
  // 16 pairs in his order, all from the full catalog above.
  if (providers.includes("tvrelay")) {
    const missing = DEFAULT_WATCHLIST_ORDER.filter((s) => !LIVE_WATCHLIST_SYMBOLS.has(s));
    if (missing.length > 0) console.warn(`[market] default watchlist symbols missing from catalog: ${missing.join(", ")}`);
    return [{ section: "SECTION 1", symbols: [...DEFAULT_WATCHLIST_ORDER] }];
  }
  return [{ section: "FOREX", symbols: ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY"] }];
}

/** The watchlist a new user starts with, TradingView-style sections. */
export const DEFAULT_WATCHLIST: WatchlistSection[] = getDefaultWatchlist(getConfiguredProviders());
