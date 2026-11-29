import { DEMO_SYMBOL_NAMES } from "../services/demo/instruments.ts";
import { hostedTvBridge } from "./bridge-config.ts";

/**
 * Which market-data providers are enabled, from `VITE_DATA_PROVIDERS`.
 *
 * A comma-separated list, tried in order for every symbol: the first provider
 * that can serve a symbol is used, and the next one takes over when it fails.
 * `demo` alone runs the bundled offline data instead of any live source.
 */

export const KNOWN_PROVIDERS = ["deriv", "biquote", "bybit", "binance", "coinbase", "kraken", "okx", "yahoo", "tradingview", "demo"] as const;
export type ProviderId = (typeof KNOWN_PROVIDERS)[number];

export const DEFAULT_PROVIDERS: ProviderId[] = ["deriv", "biquote", "bybit", "binance", "coinbase", "kraken", "okx"];

export function parseProviders(raw: string | undefined | null): ProviderId[] {
  if (!raw || !raw.trim()) return [...DEFAULT_PROVIDERS];
  const seen = new Set<ProviderId>();
  for (const part of raw.split(",")) {
    const id = part.trim().toLowerCase();
    if ((KNOWN_PROVIDERS as readonly string[]).includes(id)) seen.add(id as ProviderId);
    else if (id) console.warn(`[market] unknown provider "${id}" in VITE_DATA_PROVIDERS — ignored`);
  }
  const list = seen.size > 0 ? [...seen] : [...DEFAULT_PROVIDERS];
  // Deriv is the primary feed and Biquote its failover: no env ordering
  // may invert them. A lone Biquote stays usable (explicit choice).
  const d = list.indexOf("deriv");
  const b = list.indexOf("biquote");
  if (d > -1 && b > -1 && b < d) {
    list.splice(b, 1);
    list.splice(list.indexOf("deriv") + 1, 0, "biquote");
  }
  return list;
}

/** Static cloud mode has no Vite middleware. Never call the local-only bridges. Biquote is browser-native (REST + SignalR), so it stays in cloud mode as the Deriv failover. */
export const BROWSER_PROVIDERS: readonly ProviderId[] = ["deriv", "biquote", "bybit", "binance", "coinbase", "kraken", "okx"];

export function providersForMode(raw: string | undefined, mode: string, tvBridge?: string, nativeBridge = false): ProviderId[] {
  const configured = parseProviders(raw);
  if (mode === "cloud" && nativeBridge && !configured.includes("demo") && !configured.includes("tradingview")) configured.push("tradingview");
  if (mode !== "cloud") return configured;
  const direct = configured.filter((id) => BROWSER_PROVIDERS.includes(id) || (id === "tradingview" && (nativeBridge || !!hostedTvBridge(tvBridge))));
  return direct.length > 0 ? direct : [...BROWSER_PROVIDERS];
}

export function getConfiguredProviders(): string[] {
  return providersForMode(import.meta.env.VITE_DATA_PROVIDERS as string | undefined, import.meta.env.MODE, import.meta.env.VITE_TV_BRIDGE_URL as string | undefined, import.meta.env.VITE_TV_NATIVE_BRIDGE === "1");
}

/** Demo mode: the bundled offline instruments, no live provider. */
export function isDemoMode(providers: readonly string[] = getConfiguredProviders()): boolean {
  return providers.length === 1 && providers[0] === "demo";
}

export function getDefaultSymbol(providers: readonly string[] = getConfiguredProviders()): string {
  if (isDemoMode(providers)) return DEMO_SYMBOL_NAMES[0] ?? "BTCUSD";
  if (providers.includes("deriv")) return "FX:EURUSD";
  if (providers.includes("yahoo") || providers.includes("tradingview")) return "NASDAQ:AAPL";
  if (providers.includes("binance")) return "BINANCE:BTCUSDT";
  if (providers.includes("bybit")) return "BYBIT:BTCUSDT";
  if (providers.includes("coinbase")) return "COINBASE:BTC-USD";
  if (providers.includes("kraken")) return "KRAKEN:BTCUSD";
  if (providers.includes("okx")) return "OKX:BTC-USDT";
  if (providers.includes("biquote")) return "FX:EURUSD";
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

const BINANCE_ONLY_WATCHLIST: WatchlistSection[] = [
  {
    section: "CRYPTO",
    symbols: ["BINANCE:BTCUSDT", "BINANCE:ETHUSDT", "BINANCE:SOLUSDT", "BINANCE:BNBUSDT", "BINANCE:XRPUSDT"],
  },
];

export function getDefaultWatchlist(providers: readonly string[]): WatchlistSection[] {
  if (isDemoMode(providers)) return [{ section: "CRYPTO", symbols: [...DEMO_SYMBOL_NAMES] }];
  if (!providers.includes("yahoo") && !providers.includes("tradingview")) {
    const sections: WatchlistSection[] = [];
    if (providers.includes("deriv") || providers.includes("biquote")) sections.push(
      { section: "FOREX", symbols: ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY"] },
      { section: "METALS", symbols: ["FX:XAUUSD"] },
    );
    if (providers.includes("binance")) sections.push(...BINANCE_ONLY_WATCHLIST);
    else if (providers.includes("bybit") || providers.includes("coinbase") || providers.includes("kraken") || providers.includes("okx")) {
      sections.push({ section: "CRYPTO", symbols: [getDefaultSymbol(providers.filter((id) => id !== "deriv"))] });
    }
    return sections;
  }
  return LIVE_WATCHLIST;
}

/** The watchlist a new user starts with, TradingView-style sections. */
export const DEFAULT_WATCHLIST: WatchlistSection[] = getDefaultWatchlist(getConfiguredProviders());
