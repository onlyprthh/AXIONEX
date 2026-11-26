/**
 * TradeX feed plugin manifests, ported to TypeScript.
 *
 * Source: TradeX `hub/feeds/__init__.py` (the plugin contract) plus the
 * built-in feeds in `hub/server.py` (Deriv, Bybit, Binance). TradeX is
 * AGPL-3.0-only; these manifests are data (ids, names, terms links), not
 * copied code, and the licence notice lives in `src/market/feeds/NOTICE.md`.
 *
 * `short` is the 3-letter code the connection-status strip shows, exactly as
 * TradeX shows it (DER / BYB / BIN / CB / KRK / OKX).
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
  {
    id: "bybit",
    name: "Bybit",
    short: "BYB",
    needs: "none",
    official: true,
    default_on: true,
    markets: "crypto perpetuals, spot, inverse + metals (free, no login)",
    terms: "https://www.bybit.com/en/terms-of-service/",
    notice: "Bybit blocks some countries and many cloud / data-centre IPs.",
  },
  {
    id: "binance",
    name: "Binance",
    short: "BIN",
    needs: "none",
    official: true,
    default_on: true,
    markets: "crypto spot + USD-M futures (free, no login)",
    terms: "https://www.binance.com/en/terms",
    notice: "Binance blocks some jurisdictions and data-centre IPs.",
  },
  {
    id: "coinbase",
    name: "Coinbase",
    short: "CB",
    needs: "none",
    official: true,
    default_on: true,
    markets: "crypto spot (USD pairs)",
    terms: "https://docs.cdp.coinbase.com/exchange/",
    notice: "",
  },
  {
    id: "kraken",
    name: "Kraken",
    short: "KRK",
    needs: "none",
    official: true,
    default_on: true,
    markets: "crypto spot (USD pairs), newest 720 candles per timeframe",
    terms: "https://docs.kraken.com/api/",
    notice: "",
  },
  {
    id: "okx",
    name: "OKX",
    short: "OKX",
    needs: "none",
    official: true,
    default_on: true,
    markets: "crypto spot (USDT pairs)",
    terms: "https://www.okx.com/docs-v5/en/",
    notice: "",
  },
];

/** Provider ids in strip order (Deriv first: it is the primary feed). */
export const FEED_ORDER: readonly string[] = FEED_MANIFESTS.map((m) => m.id);

export function feedManifest(id: string): FeedManifest | undefined {
  return FEED_MANIFESTS.find((m) => m.id === id);
}

export function feedShort(id: string): string {
  return feedManifest(id)?.short ?? id.slice(0, 3).toUpperCase();
}
