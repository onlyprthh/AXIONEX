/**
 * Feed manifests for the status strip and the Market Monitor.
 *
 * Live set (30 Nov 2026): the TV relay only (every market). Deriv was
 * disconnected at Prtha's order on 30 Nov 2026 (relay-only feed) and came
 * back as the backup feed the same day; on 1 Dec 2026 the other
 * no-key providers (Biquote, Binance, Bybit, Coinbase, Kraken, OKX) were
 * restored from quarantine as backup-only feeds too, at his order
 * ("other providers are missing from backup"). The poll fallbacks
 * (Yahoo, TradingView bridge) stay quarantined in
 * `src/market/legacy-providers/` — their manifests were removed with
 * them. `short` is the 3-letter code the connection-status strip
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
  /** App id, e.g. `BINANCE:BTCUSDT` / `FX:EURUSD`. Unique per source. */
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
    notice: "Unofficial TradingView data via @mathieuc/tradingview on our own relay server; anonymous access may be delayed for some exchanges, with limited intraday history.",
  },
];

/** Provider ids in strip order (relay first: it is the primary feed). */
export const FEED_ORDER: readonly string[] = FEED_MANIFESTS.map((m) => m.id);

/**
 * Backup servers (30 Nov 2026, restored 1 Dec 2026): the old feeds, kept
 * as the alternative to the TV relay — Deriv (`src/market/feeds/deriv.ts`)
 * first for forex/metals/crypto, then Biquote (the Deriv failover for
 * FX/metals/crypto) and the crypto venues (Binance, Bybit, Coinbase,
 * Kraken, OKX), all restored from quarantine on 1 Dec 2026 at Prtha's
 * order ("other providers are missing from backup"). They serve only
 * while the user selects Backup servers in the Market Monitor — the
 * switch chooses the feed outright (TradingView or backup, never both),
 * and there is no automatic failover. The moment the user switches back
 * to TradingView they disconnect all at once and the relay takes over.
 * These manifests are shown only in the monitor's Backup servers
 * section, never in the live feed list, so the strip never shows two live
 * feeds at once. TradingView-bridge and Yahoo stay quarantined in
 * `src/market/legacy-providers/` — the bridge route does not exist on the
 * Vercel deployment for Yahoo, and the TradingView bridge needs an owner
 * session plus VITE_TV_NATIVE_BRIDGE=1, so neither can serve in backup
 * mode as configured; stocks, indices and DXY therefore have no backup
 * coverage until one of those is set up.
 */
export const BACKUP_MANIFESTS: readonly FeedManifest[] = [
  {
    id: "deriv",
    name: "Deriv (backup)",
    short: "DER",
    needs: "none",
    official: false,
    default_on: false,
    markets: "forex, metals, crypto and volatility indices (Deriv — backup only, active only while Backup servers are selected)",
    terms: "https://deriv.com/terms-and-conditions/",
    notice: "Backup feed. Serves the same TradingView ids as the relay (FX:EURUSD, …), so a failover never renames the instrument; Deriv-only volatility indices keep their DERIV:R_* ids.",
  },
  {
    id: "biquote",
    name: "Biquote (backup)",
    short: "BIQ",
    needs: "none",
    official: false,
    default_on: false,
    markets: "forex, metals, crypto (free, no key — Deriv failover)",
    terms: "https://biquote.io/terms.html",
    notice: "MT5 broker CFD feed ('MetaTrader 5 (Broker 1)') for the FX/metals/crypto served here — indicative prices, not exchange data; OHLC history partly bootstrapped from Yahoo Finance. Biquote aggregates other third-party sources for other instruments.",
  },
  {
    id: "binance",
    name: "Binance (backup)",
    short: "BIN",
    needs: "none",
    official: false,
    default_on: false,
    markets: "crypto spot (free public market data)",
    terms: "https://www.binance.com/en/terms",
    notice: "Binance blocks some jurisdictions and data-centre IPs.",
  },
  {
    id: "bybit",
    name: "Bybit (backup)",
    short: "BYB",
    needs: "none",
    official: false,
    default_on: false,
    markets: "crypto perpetuals, spot, inverse + metals (free, no login)",
    terms: "https://www.bybit.com/en/terms-of-service/",
    notice: "Bybit blocks some countries and many cloud / data-centre IPs.",
  },
  {
    id: "coinbase",
    name: "Coinbase (backup)",
    short: "CB",
    needs: "none",
    official: false,
    default_on: false,
    markets: "crypto spot (USD pairs)",
    terms: "https://docs.cdp.coinbase.com/exchange/",
    notice: "",
  },
  {
    id: "kraken",
    name: "Kraken (backup)",
    short: "KRK",
    needs: "none",
    official: false,
    default_on: false,
    markets: "crypto spot (USD pairs), newest 720 candles per timeframe",
    terms: "https://docs.kraken.com/api/",
    notice: "",
  },
  {
    id: "okx",
    name: "OKX (backup)",
    short: "OKX",
    needs: "none",
    official: false,
    default_on: false,
    markets: "crypto spot (USDT pairs)",
    terms: "https://www.okx.com/docs-v5/en/",
    notice: "",
  },
];

/**
 * Poll-based fallback sources. None remain: the old Yahoo / TradingView
 * bridge fallbacks were quarantined with their providers, and the relay
 * itself streams live — there is no poll fallback left to show. Kept as
 * an (empty) export so the strip and monitor need no special-casing.
 */
export const FALLBACK_MANIFESTS: readonly FeedManifest[] = [];

export function feedManifest(id: string): FeedManifest | undefined {
  return FEED_MANIFESTS.find((m) => m.id === id) ?? FALLBACK_MANIFESTS.find((m) => m.id === id) ?? BACKUP_MANIFESTS.find((m) => m.id === id);
}

/** Manifest for a backup feed id (Deriv, …), or undefined when unknown. */
export function backupFeedManifest(id: string): FeedManifest | undefined {
  return BACKUP_MANIFESTS.find((m) => m.id === id);
}

export function feedShort(id: string): string {
  return feedManifest(id)?.short ?? id.slice(0, 3).toUpperCase();
}
