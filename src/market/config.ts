import { DEMO_SYMBOL_NAMES } from "../services/demo/instruments.ts";

/**
 * Which market-data providers are enabled, from `VITE_DATA_PROVIDERS`.
 *
 * A comma-separated list, tried in order for every symbol: the first provider
 * that can serve a symbol is used, and the next one takes over when it fails.
 * `demo` alone runs the bundled offline data instead of any live source.
 *
 * Live set (30 Nov 2026): `tvrelay` is the primary feed — TradingView data
 * through the standalone `tv-relay-server` — with `deriv` kept as the FX
 * failover (its tick history also powers volume profiles). Every other
 * provider from the old feed set lives quarantined in
 * `src/market/legacy-providers/` and is not a known id here: a stale
 * `VITE_DATA_PROVIDERS` naming one logs an explicit warning and is ignored.
 */

export const KNOWN_PROVIDERS = ["tvrelay", "deriv", "demo"] as const;
export type ProviderId = (typeof KNOWN_PROVIDERS)[number];

export const DEFAULT_PROVIDERS: ProviderId[] = ["tvrelay", "deriv"];

export function parseProviders(raw: string | undefined | null): ProviderId[] {
  if (!raw || !raw.trim()) return [...DEFAULT_PROVIDERS];
  const seen = new Set<ProviderId>();
  for (const part of raw.split(",")) {
    const id = part.trim().toLowerCase();
    if ((KNOWN_PROVIDERS as readonly string[]).includes(id)) seen.add(id as ProviderId);
    else if (id) console.warn(`[market] unknown provider "${id}" in VITE_DATA_PROVIDERS — ignored`);
  }
  const list = seen.size > 0 ? [...seen] : [...DEFAULT_PROVIDERS];
  // The relay is the primary feed: no env ordering may demote it behind
  // the Deriv failover. A lone Deriv stays usable (explicit choice).
  const r = list.indexOf("tvrelay");
  if (r > 0) {
    list.splice(r, 1);
    list.unshift("tvrelay");
  }
  return list;
}

/** The live providers are all browser-native (plain HTTPS/WSS): the relay in any mode, Deriv as the failover. */
export const BROWSER_PROVIDERS: readonly ProviderId[] = ["tvrelay", "deriv"];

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
  if (providers.includes("deriv")) return "FX:EURUSD";
  return "BINANCE:BTCUSDT";
}

export interface WatchlistSection {
  section: string;
  symbols: string[];
}

const LIVE_WATCHLIST: WatchlistSection[] = [
  { section: "INDICES", symbols: ["SP:SPX", "NASDAQ:NDX", "DJ:DJI", "TVC:VIX", "TVC:DXY"] },
  { section: "STOCKS", symbols: ["NASDAQ:AAPL", "NASDAQ:TSLA", "NASDAQ:NFLX"] },
  { section: "FUTURES", symbols: ["COMEX:GC1!", "NYMEX:CL1!"] },
  { section: "FOREX", symbols: ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY"] },
  { section: "CRYPTO", symbols: ["BINANCE:BTCUSDT", "BINANCE:ETHUSDT"] },
];

export function getDefaultWatchlist(providers: readonly string[]): WatchlistSection[] {
  if (isDemoMode(providers)) return [{ section: "CRYPTO", symbols: [...DEMO_SYMBOL_NAMES] }];
  // The relay serves every market, so the full TradingView-style watchlist.
  if (providers.includes("tvrelay")) return LIVE_WATCHLIST;
  if (providers.includes("deriv")) {
    return [
      { section: "FOREX", symbols: ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY"] },
      { section: "METALS", symbols: ["FX:XAUUSD"] },
    ];
  }
  return [{ section: "FOREX", symbols: ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY"] }];
}

/** The watchlist a new user starts with, TradingView-style sections. */
export const DEFAULT_WATCHLIST: WatchlistSection[] = getDefaultWatchlist(getConfiguredProviders());
