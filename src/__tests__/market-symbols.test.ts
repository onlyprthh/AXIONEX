import { describe, expect, it } from "vitest";
import { parseProviders, providersForMode, BROWSER_PROVIDERS, getDefaultSymbol, getDefaultWatchlist } from "../market/config.ts";
import {
  aggregateCandles,
  barsWanted,
  canonicalSymbolId,
  cleanCandles,
  fromYahooTicker,
  normalizeCategory,
  normalizeSymbolIds,
  parseId,
  tickFromPricescale,
  toTradingViewSymbolId,
  toYahooTicker,
  windowCandles,
} from "../market/symbols.ts";

const bar = (time: number, close: number, extra: Partial<{ open: number; high: number; low: number; volume: number }> = {}) => ({
  time,
  open: extra.open ?? close,
  high: extra.high ?? close,
  low: extra.low ?? close,
  close,
  volume: extra.volume ?? 1,
});

describe("symbol ids", () => {
  it("parses EXCHANGE:TICKER", () => {
    expect(parseId("nasdaq:aapl")).toEqual({ exchange: "NASDAQ", ticker: "AAPL" });
    expect(parseId("AAPL")).toEqual({ exchange: "", ticker: "AAPL" });
  });

  it.each([
    ["NASDAQ:AAPL", "AAPL"],
    ["NYSE:BRK.B", "BRK-B"],
    ["FX:EURUSD", "EURUSD=X"],
    ["OANDA:GBPJPY", "GBPJPY=X"],
    ["COINBASE:BTCUSD", "BTC-USD"],
    ["KRAKEN:ETHUSDT", "ETH-USD"],
    ["SP:SPX", "^GSPC"],
    ["TVC:VIX", "^VIX"],
    ["TVC:DXY", "DX-Y.NYB"],
    ["COMEX:GC1!", "GC=F"],
    ["CME_MINI:NQ1!", "NQ=F"],
    ["LSE:VOD", "VOD.L"],
    ["TSE:7203", "7203.T"],
    ["XETR:SAP", "SAP.DE"],
    ["YAHOO:^FTMC", "^FTMC"],
  ])("maps %s to Yahoo %s", (id, yahoo) => {
    expect(toYahooTicker(id)).toBe(yahoo);
  });

  it("refuses ids Yahoo can't serve", () => {
    expect(toYahooTicker("BINANCE:BTCUSDT")).toBeNull();
    expect(toYahooTicker("FX:NOTAPAIR")).toBeNull();
  });

  it.each([
    ["AAPL", "NMS", "NASDAQ:AAPL"],
    ["IBM", "NYQ", "NYSE:IBM"],
    ["BRK-B", "NYQ", "NYSE:BRK.B"],
    ["EURUSD=X", "CCY", "FX:EURUSD"],
    ["BTC-USD", "CCC", "COINBASE:BTCUSD"],
    ["^GSPC", "SNP", "SP:SPX"],
    ["GC=F", "CMX", "COMEX:GC1!"],
    ["VOD.L", "LSE", "LSE:VOD"],
    ["^FTMC", "FGI", "YAHOO:^FTMC"],
  ])("maps Yahoo %s (%s) back to %s", (ticker, exchange, id) => {
    expect(fromYahooTicker(ticker, exchange)).toBe(id);
  });

  it("round-trips the mapped ids", () => {
    for (const id of ["FX:EURUSD", "SP:SPX", "COMEX:GC1!", "LSE:VOD"]) {
      expect(fromYahooTicker(toYahooTicker(id)!)).toBe(id);
    }
    // A plain US ticker needs Yahoo's exchange code to tell NASDAQ from NYSE.
    expect(fromYahooTicker(toYahooTicker("NASDAQ:AAPL")!, "NMS")).toBe("NASDAQ:AAPL");
  });

  it("normalises provider types into categories", () => {
    expect(normalizeCategory("EQUITY")).toBe("STOCK");
    expect(normalizeCategory("cryptocurrency")).toBe("CRYPTO");
    expect(normalizeCategory("spot")).toBe("CRYPTO");
    expect(normalizeCategory("ETF")).toBe("FUND");
    expect(normalizeCategory(undefined)).toBe("OTHER");
  });

  it("derives the tick from pricescale and minmov", () => {
    expect(tickFromPricescale(100, 1)).toBe(0.01);
    expect(tickFromPricescale(100000, 5)).toBeCloseTo(0.00005);
    expect(tickFromPricescale(0, 1)).toBeNull();
  });

  it("maps old Deriv ids to the TradingView id for the same instrument", () => {
    expect(toTradingViewSymbolId("DERIV:frxEURUSD")).toBe("FX:EURUSD");
    expect(toTradingViewSymbolId("DERIV:frxGBPUSD")).toBe("FX:GBPUSD");
    expect(toTradingViewSymbolId("DERIV:frxUSDJPY")).toBe("FX:USDJPY");
    expect(toTradingViewSymbolId("DERIV:frxXAUUSD")).toBe("FX:XAUUSD");
    expect(toTradingViewSymbolId("DERIV:cryBTCUSD")).toBe("BINANCE:BTCUSDT");
    expect(toTradingViewSymbolId("DERIV:cryETHUSD")).toBe("BINANCE:ETHUSDT");
    // Deriv volatility indices have no TradingView equivalent: untouched.
    expect(toTradingViewSymbolId("DERIV:R_100")).toBe("DERIV:R_100");
    // TradingView ids and anything else pass through untouched.
    expect(toTradingViewSymbolId("FX:EURUSD")).toBe("FX:EURUSD");
    expect(toTradingViewSymbolId("NASDAQ:AAPL")).toBe("NASDAQ:AAPL");
    expect(normalizeSymbolIds(["DERIV:frxEURUSD", "FX:EURUSD", "DERIV:R_100"])).toEqual(["FX:EURUSD", "DERIV:R_100"]);
  });

  it("canonicalises the legacy FX: spot metals to TradingView's FX_IDC: listing", () => {
    // 4 Dec 2026, verified live against the relay: the FX: (FXCM) silver
    // feed sits ~0.14 below TradingView's own FX_IDC:XAGUSD on every 15m
    // bar, while FX_IDC: agrees with OANDA/CAPITALCOM within 0.025.
    expect(canonicalSymbolId("FX:XAUUSD")).toBe("FX_IDC:XAUUSD");
    expect(canonicalSymbolId("FX:XAGUSD")).toBe("FX_IDC:XAGUSD");
    // Explicitly chosen variants and everything else pass through untouched.
    expect(canonicalSymbolId("OANDA:XAUUSD")).toBe("OANDA:XAUUSD");
    expect(canonicalSymbolId("CAPITALCOM:XAGUSD")).toBe("CAPITALCOM:XAGUSD");
    expect(canonicalSymbolId("FX:EURUSD")).toBe("FX:EURUSD");
    expect(canonicalSymbolId("FX_IDC:XAUUSD")).toBe("FX_IDC:XAUUSD");
    expect(canonicalSymbolId("  fx:xagusd ")).toBe("FX_IDC:XAGUSD");
    // Saved lists canonicalise on load, so a stored FX: metal id serves
    // the canonical price without rewriting the stored value.
    expect(normalizeSymbolIds(["FX:XAUUSD", "FX:XAGUSD", "FX:EURUSD"])).toEqual([
      "FX_IDC:XAUUSD",
      "FX_IDC:XAGUSD",
      "FX:EURUSD",
    ]);
  });
});

describe("providers config", () => {
  it("opens the relay chart and watchlist (Deriv disconnected 30 Nov 2026: 'deriv' is unknown and falls back to the relay)", () => {
    const providers = providersForMode("deriv", "cloud");
    const sections = getDefaultWatchlist(providers);
    const symbols = sections.flatMap(section => section.symbols);
    expect(providers).toEqual(["tvrelay"]);
    expect(getDefaultSymbol(providers)).toBe("FX:EURUSD");
    // Prtha's default watchlist (30 Nov 2026): his 4 core pairs first,
    // then a varied handful — flat, in exactly this order.
    expect(sections).toHaveLength(1);
    expect(symbols).toEqual(["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX_IDC:XAUUSD", "FX:AUDUSD", "FX:USDCAD", "BINANCE:BTCUSDT", "BINANCE:ETHUSDT", "BINANCE:SOLUSDT", "NASDAQ:AAPL", "NASDAQ:MSFT", "NASDAQ:NVDA", "SP:SPX", "NASDAQ:NDX", "FX_IDC:XAGUSD", "TVC:DXY"]);
  });

  it("defaults to the relay only", () => {
    expect(parseProviders(undefined)).toEqual(["tvrelay"]);
    expect(parseProviders("  ")).toEqual(["tvrelay"]);
  });

  it("keeps order, drops unknown and duplicate entries", () => {
    expect(parseProviders("tvrelay, nope, deriv,tvrelay")).toEqual(["tvrelay"]);
    // "demo" is an unknown provider id now: it falls back to the relay.
    expect(parseProviders("demo")).toEqual(["tvrelay"]);
    // Quarantined ids are unknown now: all-unknown input falls back to the default list.
    expect(parseProviders("Binance, nope, yahoo,binance")).toEqual(["tvrelay"]);
  });
});

describe("bars", () => {
  it("sorts, dedupes and drops broken rows", () => {
    const rows = cleanCandles([bar(120, 2), bar(60, 1), bar(120, 3), { ...bar(180, 4), close: NaN }]);
    expect(rows.map((r) => [r.time, r.close])).toEqual([
      [60, 1],
      [120, 3],
    ]);
  });

  it("aggregates 1h bars into epoch-aligned 4h bars", () => {
    const h = 3600;
    const rows = aggregateCandles(
      [
        bar(0, 10, { open: 9, high: 11, low: 8, volume: 1 }),
        bar(h, 12, { open: 10, high: 13, low: 10, volume: 2 }),
        bar(3 * h, 11, { open: 12, high: 12, low: 7, volume: 3 }),
        bar(4 * h, 15, { open: 11, high: 16, low: 11, volume: 4 }),
      ],
      4 * h,
    );
    expect(rows).toEqual([
      { time: 0, open: 9, high: 13, low: 7, close: 11, volume: 6 },
      { time: 4 * h, open: 11, high: 16, low: 11, close: 15, volume: 4 },
    ]);
  });

  it("applies the contract window: fromMs inclusive, toMs exclusive, newest `limit`", () => {
    const rows = [bar(60, 1), bar(120, 2), bar(180, 3), bar(240, 4)];
    expect(windowCandles(rows, { fromMs: 120_000, toMs: 240_000 }).map((r) => r.time)).toEqual([120, 180]);
    expect(windowCandles(rows, { limit: 2 }).map((r) => r.time)).toEqual([180, 240]);
  });

  it("sizes a request from its window when it has no limit", () => {
    expect(barsWanted({ timeframe: "1h", limit: 300 })).toBe(300);
    expect(barsWanted({ timeframe: "1h", fromMs: 0, toMs: 10 * 3_600_000 })).toBe(11);
    expect(barsWanted({ timeframe: "1h" })).toBe(500);
  });
});


describe("static cloud provider selection", () => {
  it("uses only browser-native providers by default", () => {
    expect(providersForMode(undefined, "cloud")).toEqual(BROWSER_PROVIDERS);
    expect(BROWSER_PROVIDERS).toEqual(["tvrelay"]);
    expect(providersForMode("deriv", "cloud")).toEqual(["tvrelay"]);
  });
  it("drops quarantined ids in any mode, falling back to the default list when nothing is left", () => {
    expect(providersForMode("deriv,yahoo,tradingview", "cloud")).toEqual(["tvrelay"]);
    expect(providersForMode("yahoo,tradingview", "cloud")).toEqual(BROWSER_PROVIDERS);
    expect(providersForMode("yahoo,tradingview", "development")).toEqual(BROWSER_PROVIDERS);
  });
});

describe("provider order (relay only)", () => {
  it("a stale 'deriv' entry is dropped, never ordered before the relay", () => {
    expect(parseProviders("deriv,tvrelay")).toEqual(["tvrelay"]);
    expect(parseProviders("tvrelay")).toEqual(["tvrelay"]);
    expect(providersForMode("deriv,tvrelay", "cloud")).toEqual(["tvrelay"]);
  });
});
