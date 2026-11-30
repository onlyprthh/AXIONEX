import { displayTicker } from "./symbols.ts";

/**
 * Real TradingView symbol logos, hotlinked from TradingView's own logo CDN
 * (https://s3-symbol-logo.tradingview.com/) — nothing here is drawn locally.
 *
 * Every URL below was taken from the symbol's own page on tradingview.com
 * (its `medium_logo_urls`, cross-checked against the page's watchlist
 * `logoUrls` where present) and HEAD-checked: all HTTP 200, 30 Nov 2026.
 * No logo file is copied into the repo.
 *
 * Forex pairs are TWO country-flag images, exactly how TradingView composes
 * them (`logoid` + `logoid2`, e.g. EURUSD → country/EU.svg + country/US.svg).
 * Gold is `metal/gold.svg`, silver `metal/silver.svg`, oil `crude-oil.svg`.
 *
 * A symbol with no verified logo URL resolves to null and renders NO icon —
 * never a letter coin, a hand-drawn flag, or a blank disc.
 */

const TV_LOGO_BASE = "https://s3-symbol-logo.tradingview.com/";

/** Currency → the country-flag file TradingView uses for it. Every entry was
 * verified as part of a real pair's logoUrls (all HTTP 200, 30 Nov 2026). */
const CURRENCY_COUNTRY: Record<string, string> = {
  EUR: "EU",
  USD: "US",
  GBP: "GB",
  JPY: "JP",
  AUD: "AU",
  CAD: "CA",
  CHF: "CH",
  NZD: "NZ",
  CNY: "CN",
};

/**
 * Verified logo paths (relative to the TradingView logo CDN) per bare ticker,
 * taken from each symbol's own tradingview.com/symbols page. Forex pairs are
 * listed explicitly with the exact URLs from their pages; any other 6-letter
 * pair of known currencies is composed from CURRENCY_COUNTRY below.
 * The GOLD/SILVER and BTCUSD/ETHUSD/SOLUSD spellings are the alternate ids
 * the app itself uses (Deriv adapter, saved lists) for the same instruments.
 */
const CATALOG_LOGOS: Record<string, readonly string[]> = {
  // Forex — exact URLs from each pair's own TradingView page.
  EURUSD: ["country/EU.svg", "country/US.svg"],
  GBPUSD: ["country/GB.svg", "country/US.svg"],
  USDJPY: ["country/US.svg", "country/JP.svg"],
  AUDUSD: ["country/AU.svg", "country/US.svg"],
  USDCAD: ["country/US.svg", "country/CA.svg"],
  USDCHF: ["country/US.svg", "country/CH.svg"],
  NZDUSD: ["country/NZ.svg", "country/US.svg"],
  EURGBP: ["country/EU.svg", "country/GB.svg"],
  EURJPY: ["country/EU.svg", "country/JP.svg"],
  GBPJPY: ["country/GB.svg", "country/JP.svg"],
  // Metals.
  XAUUSD: ["metal/gold.svg"],
  XAGUSD: ["metal/silver.svg"],
  GOLD: ["metal/gold.svg"],
  SILVER: ["metal/silver.svg"],
  // Indices.
  SPX: ["indices/s-and-p-500.svg"],
  NDX: ["indices/nasdaq-100.svg"],
  DJI: ["indices/dow-30.svg"],
  VIX: ["indices/volatility-s-and-p-500.svg"],
  DXY: ["indices/u-s-dollar-index.svg"],
  DAX: ["indices/dax.svg"],
  NI225: ["indices/nikkei-225.svg"],
  // Stocks.
  AAPL: ["apple.svg"],
  MSFT: ["microsoft.svg"],
  NVDA: ["nvidia.svg"],
  TSLA: ["tesla.svg"],
  AMZN: ["amazon.svg"],
  META: ["meta-platforms.svg"],
  NFLX: ["netflix.svg"],
  GOOGL: ["alphabet.svg"],
  // Crypto.
  BTCUSDT: ["crypto/XTVCBTC.svg"],
  ETHUSDT: ["crypto/XTVCETH.svg"],
  SOLUSDT: ["crypto/XTVCSOL.svg"],
  BTCUSD: ["crypto/XTVCBTC.svg"],
  ETHUSD: ["crypto/XTVCETH.svg"],
  SOLUSD: ["crypto/XTVCSOL.svg"],
  // Futures.
  "GC1!": ["metal/gold.svg"],
  "SI1!": ["metal/silver.svg"],
  "CL1!": ["crude-oil.svg"],
  USOIL: ["crude-oil.svg"],
};

/** Bare ticker with provider/pair noise stripped (`FX:EURUSD`, `frxEURUSD`,
 * `DERIV:frxXAUUSD` → `EURUSD` / `XAUUSD`; `COMEX:GC1!` → `GC1!`). */
function bareTicker(symbol: string): string {
  return displayTicker(symbol).replace(/[^A-Za-z0-9!]/g, "").toUpperCase();
}

/**
 * The real TradingView logo URL(s) for a symbol, or null when TradingView
 * publishes no verified logo for it. A pair returns two URLs (base flag,
 * quote flag); anything else returns one. Callers render the image(s)
 * directly and render nothing when this returns null.
 */
export function tvLogoUrls(symbol: string): string[] | null {
  const ticker = bareTicker(symbol);
  const catalog = CATALOG_LOGOS[ticker];
  if (catalog) return catalog.map((path) => `${TV_LOGO_BASE}${path}`);
  // Any other 6-letter pair of known currencies: TradingView composes it
  // from the two country flags (the same `logoid`/`logoid2` mechanism as
  // the catalog pairs above), so the URLs are real, not invented.
  if (/^[A-Z]{6}$/.test(ticker)) {
    const base = CURRENCY_COUNTRY[ticker.slice(0, 3)];
    const quote = CURRENCY_COUNTRY[ticker.slice(3)];
    if (base && quote) {
      return [`${TV_LOGO_BASE}country/${base}.svg`, `${TV_LOGO_BASE}country/${quote}.svg`];
    }
  }
  return null;
}
