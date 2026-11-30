/**
 * Feed manifests for the status strip and the Market Monitor.
 *
 * Live set (30 Nov 2026): the TV relay (primary, every market) and Deriv
 * (FX failover). The old TradeX feed set (Bybit, Binance, Coinbase,
 * Kraken, OKX, Biquote) and the poll fallbacks (Yahoo, TradingView bridge)
 * are quarantined in `src/market/legacy-providers/` — their manifests were
 * removed with them, so the strip only ever shows feeds the app can
 * actually use. `short` is the 3-letter code the connection-status strip
 * shows.
 */

export interface FeedManifest {
  id: string;
  name: string;
  /** 3-letter code for the status lights. */
  short: string;
  needs: "none" | "key" | "account";
  official: boolean;
  default_on: boolean;
  markets: string;
  terms: string;
  notice: string;
}

/** One instrument a feed offers, in TradeX's `symbols()` shape. */
export interface FeedSymbol {
  /** App id, e.g. `BINANCE:BTCUSDT` / `DERIV:frxEURUSD`. Unique per source. */
  ticker: string;
  name: string;
  group: string;
  /** Instrument key, e.g. `BTCUSD` — the same key across sources. */
  key: string;
  /** Search category: forex | crypto | commodity | index | stock | fund. */
  category?: string;
}

export const FEED_MANIFESTS: readonly FeedManifest[] = [
  {
    id: "tvrelay",
    name: "TV Relay",
    short: "TVR",
    needs: "none",
    official: false,
    default_on: true,
    markets: "stocks, forex, crypto, indices, futures (TradingView data via the standalone relay server)",
    terms: "https://www.tradingview.com/policies/",
    notice: "Unofficial TradingView data via @mathieuc/tradingview on our own relay server; anonymous access is delayed with limited intraday history.",
  },
  {
    id: "deriv",
    name: "Deriv",
    short: "DER",
    needs: "none",
    official: true,
    default_on: true,
    markets: "forex, metals, crypto, volatility indices (free, no login)",
    terms: "https://deriv.com/terms-and-conditions/",
    notice: "",
  },
];

/** Provider ids in strip order (relay first: it is the primary feed). */
export const FEED_ORDER: readonly string[] = FEED_MANIFESTS.map((m) => m.id);

/**
 * Poll-based fallback sources. None remain: the old Yahoo / TradingView
 * bridge fallbacks were quarantined with their providers, and the relay
 * itself streams live — there is no poll fallback left to show. Kept as
 * an (empty) export so the strip and monitor need no special-casing.
 */
export const FALLBACK_MANIFESTS: readonly FeedManifest[] = [];

export function feedManifest(id: string): FeedManifest | undefined {
  return FEED_MANIFESTS.find((m) => m.id === id) ?? FALLBACK_MANIFESTS.find((m) => m.id === id);
}

export function feedShort(id: string): string {
  return feedManifest(id)?.short ?? id.slice(0, 3).toUpperCase();
}
