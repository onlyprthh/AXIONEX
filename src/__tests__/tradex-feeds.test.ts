import { beforeEach, describe, expect, it, vi } from "vitest";
import { diagnostics } from "../market/diagnostics.ts";
import { abortError } from "../market/abort.ts";
import { candlesFromMeta, createCompositeMarketData } from "../market/composite.ts";
import { resampleBars } from "../market/feeds/bars.ts";
import { createBybitProvider, parseBybitTicker } from "../market/feeds/bybit.ts";
import { createCoinbaseProvider, toCoinbaseProduct } from "../market/feeds/coinbase.ts";
import {
  createDerivProvider,
  instrumentKeyOfSymbol,
  toDerivSymbol,
} from "../market/feeds/deriv.ts";
import {
  describeForexPair,
  filterByCategory,
  filterBySource,
  groupSearchResults,
  groupSearchVariants,
  instrumentKeyOf,
  pickIdForGroup,
  providerIdOfSymbolId,
  rankGroups,
} from "../market/feeds/instrumentSearch.ts";
import { createKrakenProvider, toKrakenPair } from "../market/feeds/kraken.ts";
import { FALLBACK_MANIFESTS, FEED_MANIFESTS } from "../market/feeds/manifest.ts";
import { createOkxProvider, toOkxInstId } from "../market/feeds/okx.ts";
import { runFeedHealthCheck } from "../market/feeds/health.ts";
import { loadRecentSymbols, saveRecentSymbol } from "../market/feeds/recentSymbols.ts";
import { feedStatus, FEED_STATE_LABEL, feedDisplayLabel } from "../market/feeds/status.ts";
import { createBinanceProvider } from "../market/feeds/binance.ts";
import { createTradingViewProvider } from "../market/legacy-providers/tradingview.ts";
import { createYahooProvider } from "../market/legacy-providers/yahoo.ts";
import { makeSymbol } from "../market/symbols.ts";
import type { Candle } from "../services/schemas.ts";
import type { MarketEvent } from "../adapter/types.ts";
import type { MarketProvider } from "../market/types.ts";

beforeEach(() => {
  feedStatus.reset();
  localStorage.clear();
});

// ── Manifests ─────────────────────────────────────────────────

describe("feed manifests", () => {
  it("lists the live sources, relay first, with unique 3-letter codes", () => {
    expect(FEED_MANIFESTS.map((m) => m.id)).toEqual(["tvrelay"]);
    expect(FEED_MANIFESTS.map((m) => m.short)).toEqual(["TVR"]);
    for (const m of FEED_MANIFESTS) {
      expect(m.needs).toBe("none");
      expect(m.name.length).toBeGreaterThan(0);
      expect(m.markets.length).toBeGreaterThan(0);
    }
  });

  it("has no poll-based fallback manifests left — the relay streams live", () => {
    // The old Yahoo / TradingView bridge fallbacks were quarantined with
    // their providers; nothing poll-based remains to list.
    expect(FALLBACK_MANIFESTS).toEqual([]);
  });
});

// ── Status hub ────────────────────────────────────────────────

describe("feed status hub", () => {
  it("starts disconnected, never green, until a provider reports", () => {
    expect(feedStatus.get("deriv").state).toBe("idle");
  });

  it("notifies listeners on a state change", () => {
    const seen: string[] = [];
    feedStatus.subscribe((id, s) => seen.push(`${id}:${s.state}`));
    feedStatus.report("deriv", "connecting", "connecting");
    feedStatus.report("deriv", "online", "streaming");
    expect(seen).toEqual(["deriv:connecting", "deriv:online"]);
  });

  it("a tick marks the provider online, then refreshes silently", () => {
    const seen: string[] = [];
    feedStatus.subscribe((id, s) => seen.push(`${id}:${s.state}`));
    feedStatus.tick("kraken", "streaming");
    expect(feedStatus.get("kraken").state).toBe("online");
    const count = seen.length;
    feedStatus.tick("kraken", "streaming");
    expect(seen.length).toBe(count);
    expect(feedStatus.get("kraken").lastTickAt).toBeGreaterThan(0);
  });

  it("cached is a serving state for a poll-based fallback, distinct from online", () => {
    // Phase 4 issue 1: a fallback that is serving data reads "Cached"
    // (blue), never "Online" (green, reserved for a live stream) and
    // never "Disconnected" while it is feeding the chart.
    feedStatus.report("yahoo", "cached", "serving FX:EURUSD via poll");
    const s = feedStatus.get("yahoo");
    expect(s.state).toBe("cached");
    expect(s.lastTickAt).toBeUndefined();
    expect(FEED_STATE_LABEL.cached).toBe("Cached");
    expect(FEED_STATE_LABEL.online).toBe("Online");
  });
});

// ── Feed health (TradeX selftest) ───────────────────────────────────

describe("feed health (TradeX selftest)", () => {
  it("deriv selftest probes the live socket, not the static fallback", async () => {
    // Phase 4 issue 1 (revised): TradeX's feed_status reads Deriv's health
    // from its symbol cache; our listSymbols() falls back to the static
    // universe when blocked, so it would always answer. The selftest must
    // ask the live socket, and count only the TradeX markets.
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = p.selftest!();
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const req = lastSent(ws);
      expect(req.active_symbols).toBe("brief");
      ws.receive({
        req_id: req.req_id,
        active_symbols: [
          { symbol: "frxEURUSD", display_name: "EUR/USD", market: "forex", exchange_is_open: true, pip_size: 0.00001 },
          { symbol: "R_100", display_name: "Volatility 100 Index", market: "synthetic_index", exchange_is_open: true, pip_size: 0.01 },
          { symbol: "cryBTCUSD", display_name: "BTC/USD", market: "cryptocurrency", exchange_is_open: true, pip_size: 0.01 },
        ],
      });
      await expect(promise).resolves.toEqual({ ok: true, msg: "2 symbols", live: true });
    } finally {
      p.dispose?.();
    }
  });

  it("supports modern Deriv public transport and symbol response names", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, transport: "public" });
    try {
      const promise = p.selftest!();
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      expect(ws.url).toBe("wss://api.derivws.com/trading/v1/options/ws/public");
      ws.open();
      await flush();
      const req = lastSent(ws);
      ws.receive({ req_id: req.req_id, active_symbols: [
        { underlying_symbol: "frxEURUSD", underlying_symbol_name: "EUR/USD", market: "forex", pip_size: 0.00001 },
      ] });
      await expect(promise).resolves.toEqual({ ok: true, msg: "1 symbols", live: true });
    } finally {
      p.dispose?.();
    }
  });

  it("deriv selftest fails when the socket dies (no static-fallback false positive)", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = p.selftest!();
      await flush();
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.onerror?.({});
      ws.close();
      await expect(promise).resolves.toMatchObject({ ok: false });
    } finally {
      p.dispose?.();
    }
  });

  it("bybit selftest reads its symbol list", async () => {
    const inst = { retCode: 0, retMsg: "OK", result: { list: [{ symbol: "BTCUSDT", baseCoin: "BTC", quoteCoin: "USDT", status: "Trading", contractType: "LinearPerpetual", priceFilter: { tickSize: "0.01" } }], nextPageCursor: "" } };
    const tick = { retCode: 0, retMsg: "OK", result: { list: [{ symbol: "BTCUSDT", turnover24h: "100" }] } };
    const p = createBybitProvider({ fetchImpl: mockFetch([["/v5/market/instruments-info", inst], ["/v5/market/tickers", tick]]) });
    const res = await p.selftest!();
    expect(res.ok).toBe(true);
    expect(res.msg).toMatch(/symbols$/);
    p.dispose?.();
  });

  it("binance selftest reads its market list", async () => {
    const info = { symbols: [{ symbol: "BTCUSDT", status: "TRADING", baseAsset: "BTC", quoteAsset: "USDT", filters: [] }] };
    const p = createBinanceProvider({ fetchImpl: mockFetch([["/exchangeInfo", info]]) });
    await expect(p.selftest!()).resolves.toEqual({ ok: true, msg: "1 markets (spot)" });
    p.dispose?.();
  });

  it("coinbase selftest fetches 3 M1 candles, TradeX-style", async () => {
    const rows: Array<[number, number, number, number, number, number]> = [
      [2700, 1.0, 1.3, 1.1, 1.2, 4],
      [1800, 1.0, 1.2, 1.05, 1.1, 3],
      [900, 0.9, 1.1, 1.0, 1.05, 2],
    ];
    const p = createCoinbaseProvider({ fetchImpl: mockFetch([["/candles?granularity=60", rows]]) });
    await expect(p.selftest!()).resolves.toEqual({ ok: true, msg: "3 candles, last close 1.2" });
    p.dispose?.();
  });

  it("kraken selftest fetches M1 candles, TradeX-style", async () => {
    const ohlc = {
      error: [],
      result: {
        XBTUSD: [
          [1000, "1.0", "1.2", "0.9", "1.1", "1.05", "10", 5],
          [1060, "1.1", "1.3", "1.0", "1.2", "1.15", "20", 6],
        ],
        last: 9999,
      },
    };
    const p = createKrakenProvider({ fetchImpl: mockFetch([["/OHLC?pair=XBTUSD", ohlc]]) });
    await expect(p.selftest!()).resolves.toEqual({ ok: true, msg: "2 candles, last close 1.2" });
    p.dispose?.();
  });

  it("okx selftest fetches 3 M1 candles, TradeX-style", async () => {
    const rows = [
      ["2700000", "1.2", "1.3", "1.1", "1.25", "4"],
      ["1800000", "1.1", "1.2", "1.0", "1.15", "3"],
      ["900000", "1.0", "1.1", "0.9", "1.05", "2"],
    ];
    const p = createOkxProvider({ fetchImpl: mockFetch([["/candles?instId=BTC-USDT", { code: "0", data: rows }]]) });
    await expect(p.selftest!()).resolves.toEqual({ ok: true, msg: "3 candles, last close 1.25" });
    p.dispose?.();
  });

  it("reads every reachable feed at the same time — Online only for a live probe, Cached for REST probes (issue #17)", async () => {
    // TradeX parity, corrected: all six feeds are probed independently
    // of the current symbol, but reachability is not liveness — only
    // the live-probe feed (Deriv) reads Online; REST-probe feeds read
    // Cached.
    const ids = ["deriv", "bybit", "binance", "coinbase", "kraken", "okx"];
    const providers = ids.map((id): MarketProvider => ({
      ...fakeProvider(id, []),
      selftest: async () => (id === "deriv" ? { ok: true, msg: "ok", live: true } : { ok: true, msg: "ok" }),
    }));
    await runFeedHealthCheck(providers);
    expect(feedStatus.get("deriv").state).toBe("online");
    for (const id of ids.filter((x) => x !== "deriv")) expect(feedStatus.get(id).state).toBe("cached");
  });

  it("a failed probe does not hide a live stream or an active retry, but an idle feed reads Offline", async () => {
    feedStatus.tick("kraken", "streaming");
    feedStatus.report("bybit", "reconnecting", "reconnecting");
    feedStatus.report("binance", "online", "catalogue probe");
    const providers: MarketProvider[] = [
      { ...fakeProvider("kraken", []), selftest: async () => ({ ok: false, msg: "down" }) },
      { ...fakeProvider("bybit", []), selftest: async () => ({ ok: false, msg: "down" }) },
      { ...fakeProvider("okx", []), selftest: async () => ({ ok: false, msg: "down" }) },
      { ...fakeProvider("binance", []), selftest: async () => ({ ok: false, msg: "down" }) },
    ];
    await runFeedHealthCheck(providers);
    expect(feedStatus.get("kraken").state).toBe("online");
    expect(feedStatus.get("bybit").state).toBe("reconnecting");
    expect(feedStatus.get("okx").state).toBe("offline");
    expect(feedStatus.get("binance").state).toBe("offline");
    expect(feedStatus.get("binance").lastTickAt).toBeUndefined();
  });
});

// ── Bar resampling (TradeX base.resample) ─────────────────────

describe("resampleBars", () => {
  it("joins 15m bars into 30m buckets aligned to the epoch", () => {
    const bars: Candle[] = [
      { time: 0, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
      { time: 900, open: 1.5, high: 1.8, low: 1.2, close: 1.7, volume: 5 },
      { time: 1800, open: 1.7, high: 1.9, low: 1.6, close: 1.8, volume: 7 },
      { time: 2700, open: 1.8, high: 2.0, low: 1.7, close: 1.9, volume: 3 },
    ];
    expect(resampleBars(bars, "30m")).toEqual([
      { time: 0, open: 1, high: 2, low: 0.5, close: 1.7, volume: 15 },
      { time: 1800, open: 1.7, high: 2.0, low: 1.6, close: 1.9, volume: 10 },
    ]);
  });

  it("keeps volume missing when no bar in the bucket has one", () => {
    const bars: Candle[] = [
      { time: 0, open: 1, high: 1, low: 1, close: 1 },
      { time: 900, open: 1, high: 1, low: 1, close: 1 },
    ];
    const out = resampleBars(bars, "30m");
    expect(out).toHaveLength(1);
    expect(out[0]!.volume).toBeUndefined();
  });
});

// ── Instrument keys and grouping ──────────────────────────────

describe("instrumentKeyOf", () => {
  it("normalises every source's spelling to one key", () => {
    expect(instrumentKeyOf("BTCUSDT")).toBe("BTCUSD");
    expect(instrumentKeyOf("BTC-USD")).toBe("BTCUSD");
    expect(instrumentKeyOf("BTC-USDT")).toBe("BTCUSD");
    expect(instrumentKeyOf("XBTUSD")).toBe("BTCUSD");
    expect(instrumentKeyOf("XDGUSD")).toBe("DOGEUSD");
    expect(instrumentKeyOf("frxEURUSD")).toBe("EURUSD");
    expect(instrumentKeyOf("R_100")).toBe("R_100");
  });

  it("keeps cross pairs intact — a non-USD quote is the pair, not a suffix", () => {
    // Regression: EURGBP lost its GBP and came out as EURUSD, so the
    // EURUSD row in Symbol Search described EUR/GBP and opened frxEURGBP.
    expect(instrumentKeyOf("frxEURGBP")).toBe("EURGBP");
    expect(instrumentKeyOf("EURGBP")).toBe("EURGBP");
    expect(instrumentKeyOf("EUR/GBP")).toBe("EURGBP");
    expect(instrumentKeyOf("GBPEUR")).toBe("GBPEUR");
    expect(instrumentKeyOf("EURJPY")).toBe("EURJPY");
    expect(instrumentKeyOf("XAUUSD")).toBe("XAUUSD");
  });
});

describe("groupSearchResults", () => {
  const results = [
    { id: "BINANCE:BTCUSDT", symbol: "BTCUSDT", exchange: "BINANCE", description: "Bitcoin / Tether", type: "crypto", provider: "binance" },
    { id: "BYBIT:BTCUSDT", symbol: "BTCUSDT", exchange: "BYBIT", description: "Bybit Perp - BTC/USDT", type: "crypto", provider: "bybit" },
    { id: "COINBASE:BTC-USD", symbol: "BTC-USD", exchange: "COINBASE", description: "Bitcoin / US Dollar", type: "crypto", provider: "coinbase" },
    { id: "KRAKEN:XBTUSD", symbol: "XBTUSD", exchange: "KRAKEN", description: "Bitcoin / US Dollar", type: "crypto", provider: "kraken" },
    { id: "OKX:BTC-USDT", symbol: "BTC-USDT", exchange: "OKX", description: "Bitcoin / Tether", type: "crypto", provider: "okx" },
    { id: "FX:EURUSD", symbol: "EURUSD", exchange: "FX", description: "EUR/USD (Deriv)", type: "forex", provider: "deriv" },
  ];

  it("folds one instrument offered by five sources into one row, Deriv first", () => {
    const groups = groupSearchResults(results);
    expect(groups).toHaveLength(2);
    const btc = groups.find((g) => g.key === "BTCUSD")!;
    // Backup providers have manifests again (restored 1 Dec 2026), so
    // badges use the manifest shorts — CB and KRK, not the id-derived
    // fallbacks COI and KRA.
    expect(btc.sources.map((s) => s.short)).toEqual(["BIN", "BYB", "CB", "KRK", "OKX"]);
    expect(btc.category).toBe("CRYPTO");
    expect(groups.find((g) => g.key === "EURUSD")!.sources.map((s) => s.short)).toEqual(["DER"]);
  });

  it("keeps cross pairs on separate rows (EURUSD vs EURGBP)", () => {
    const groups = groupSearchResults([
      { id: "FX:EURUSD", symbol: "EURUSD", exchange: "FX", description: "EUR/USD (Deriv)", type: "forex", provider: "deriv" },
      { id: "FX:EURGBP", symbol: "EURGBP", exchange: "FX", description: "EUR/GBP (Deriv)", type: "forex", provider: "deriv" },
    ]);
    expect(groups).toHaveLength(2);
    // TradeX-style (Phase 4 issue 2): the venue suffix is stripped and a
    // forex pair gets its human-readable currency names.
    expect(groups.find((g) => g.key === "EURUSD")!.name).toBe("Euro / U.S. Dollar");
    expect(groups.find((g) => g.key === "EURUSD")!.sources[0]!.id).toBe("FX:EURUSD");
    expect(groups.find((g) => g.key === "EURGBP")!.name).toBe("Euro / British Pound");
    expect(groups.find((g) => g.key === "EURGBP")!.sources[0]!.id).toBe("FX:EURGBP");
  });

  it("strips the venue suffix from a non-forex description and keeps the name", () => {
    const groups = groupSearchResults([
      { id: "BINANCE:BTCUSDT", symbol: "BTCUSDT", exchange: "BINANCE", description: "Bitcoin / U.S. Dollar (Deriv)", type: "crypto", provider: "deriv" },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.name).toBe("Bitcoin / U.S. Dollar");
  });

  it("describes a forex pair by its currency names", () => {
    expect(describeForexPair("EURUSD")).toBe("Euro / U.S. Dollar");
    expect(describeForexPair("AUDCAD")).toBe("Australian Dollar / Canadian Dollar");
    expect(describeForexPair("USDJPY")).toBe("U.S. Dollar / Japanese Yen");
    expect(describeForexPair("XAUUSD")).toBeNull(); // gold is not a currency pair
    expect(describeForexPair("BTCUSD")).toBeNull();
  });

  it("picks the current source when it offers the instrument", () => {
    const groups = groupSearchResults(results);
    const btc = groups.find((g) => g.key === "BTCUSD")!;
    expect(pickIdForGroup(btc, "kraken")).toBe("KRAKEN:XBTUSD");
    // A source that does not offer it falls back to the first badge (Binance, first in result order).
    expect(pickIdForGroup(btc, "deriv")).toBe("BINANCE:BTCUSDT");
    expect(pickIdForGroup(btc)).toBe("BINANCE:BTCUSDT");
  });

  it("filters by source and category, and ranks exact matches first", () => {
    const groups = groupSearchResults(results);
    expect(filterBySource(groups, "kraken")).toHaveLength(1);
    expect(filterByCategory(groups, "forex")).toHaveLength(1);
    expect(filterByCategory(groups, "crypto")).toHaveLength(1);
    expect(rankGroups(groups, "EURUSD")[0]!.key).toBe("EURUSD");
    expect(rankGroups(groups, "")[0]!.key).toBe("EURUSD"); // forex sorts before crypto
  });

  it("ranks an exact trade ticker ahead of index and mark variants", () => {
    const groups = groupSearchResults([
      ...results,
      { id: "BYBIT:BTCUSDT.INDEX", symbol: "BTCUSDT.INDEX", exchange: "BYBIT", type: "crypto", provider: "bybit", description: "BTC index" },
      { id: "BYBIT:BTCUSDT.MARK", symbol: "BTCUSDT.MARK", exchange: "BYBIT", type: "crypto", provider: "bybit", description: "BTC mark" },
    ]);
    const exact = rankGroups(groups, "BTCUSDT")[0]!;
    expect(pickIdForGroup(exact, "kraken", "BTCUSDT")).toBe("BINANCE:BTCUSDT");
    expect(pickIdForGroup(exact, "bybit", "KRAKEN:XBTUSD")).toBe("KRAKEN:XBTUSD");
    const mark = rankGroups(groups, "BYBIT:BTCUSDT.MARK")[0]!;
    expect(pickIdForGroup(mark, "kraken", "BYBIT:BTCUSDT.MARK")).toBe("BYBIT:BTCUSDT.MARK");
  });

  it("maps a symbol id back to its provider", () => {
    expect(providerIdOfSymbolId("DERIV:frxEURUSD")).toBe("deriv");
    // Every other exchange is served by the TV relay now.
    expect(providerIdOfSymbolId("BYBIT:S_BTCUSDT")).toBe("tvrelay");
    expect(providerIdOfSymbolId("KRAKEN:XBTUSD")).toBe("tvrelay");
    expect(providerIdOfSymbolId("OKX:BTC-USDT")).toBe("tvrelay");
    expect(providerIdOfSymbolId("BINANCE:BTCUSDT")).toBe("tvrelay");
  });
});

// ── One row per provider variant (search rule, 1 Dec 2026) ───────────
// Searching XAUUSD must list EVERY provider variant independently
// (OANDA:XAUUSD, VANTAGE:XAUUSD, FXCM:XAUUSD, …), each with its own
// provider label, exactly like TradingView — never fold variants into
// one row, on either feed. The grouped row above stays the BROWSE list.

describe("groupSearchVariants", () => {
  // Real relay rows for XAUUSD, as the live relay returns them
  // (1 Dec 2026): same instrument, one row per exchange.
  const relayXau = [
    { id: "TVC:GOLD", symbol: "GOLD", exchange: "TVC", description: "Gold", type: "commodity", provider: "tvrelay" },
    { id: "FX_IDC:XAUUSD", symbol: "XAUUSD", exchange: "ICE", description: "GOLD / U.S. DOLLAR", type: "commodity", provider: "tvrelay" },
    { id: "VANTAGE:XAUUSD", symbol: "XAUUSD", exchange: "Vantage", description: "Gold US Dollar", type: "commodity", provider: "tvrelay" },
    { id: "OANDA:XAUUSD", symbol: "XAUUSD", exchange: "OANDA", description: "Gold", type: "commodity", provider: "tvrelay" },
    { id: "FX:XAUUSD", symbol: "XAUUSD", exchange: "FXCM", description: "XAU/USD Spot - Gold", type: "commodity", provider: "tvrelay" },
  ];

  it("lists every relay variant as its own row with its own exchange label", () => {
    const groups = groupSearchVariants(relayXau);
    expect(groups).toHaveLength(5);
    // Four XAUUSD rows share the instrument key but are separate rows.
    const xau = groups.filter((g) => g.key === "XAUUSD");
    expect(xau).toHaveLength(4);
    expect(xau.map((g) => g.sources[0]!.id)).toEqual(["FX_IDC:XAUUSD", "VANTAGE:XAUUSD", "OANDA:XAUUSD", "FX:XAUUSD"]);
    // Broker rows keep TradingView's display spelling; the aggregate
    // buckets are badged with their listing exchange from the id — the
    // record's exchange there names the data provider (ICE / FXCM),
    // which TradingView never displays (see variantLabel).
    expect(xau.map((g) => g.sources[0]!.label)).toEqual(["FX_IDC", "Vantage", "OANDA", "FX"]);
    expect(xau.map((g) => g.id)).toEqual([
      "tvrelay::FX_IDC:XAUUSD",
      "tvrelay::VANTAGE:XAUUSD",
      "tvrelay::OANDA:XAUUSD",
      "tvrelay::FX:XAUUSD",
    ]);
    for (const g of groups) expect(g.sources).toHaveLength(1);
    // TVC:GOLD is its own instrument row.
    expect(groups.find((g) => g.key === "GOLD")!.sources[0]!.label).toBe("TVC");
    expect(groups.every((g) => g.category === "COMMODITY")).toBe(true);
  });

  it("keeps the same TV id from two feeds as two rows", () => {
    const groups = groupSearchVariants([
      { id: "FX:XAUUSD", symbol: "XAUUSD", exchange: "FX", description: "Gold vs US Dollar (Deriv)", type: "commodity", provider: "deriv" },
      { id: "FX:XAUUSD", symbol: "XAUUSD", exchange: "FXCM", description: "XAU/USD Spot - Gold", type: "commodity", provider: "tvrelay" },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.id)).toEqual(["deriv::FX:XAUUSD", "tvrelay::FX:XAUUSD"]);
  });

  it("keeps Deriv's and Biquote's XAUUSD as separate backup rows", () => {
    const groups = groupSearchVariants([
      { id: "FX:XAUUSD", symbol: "XAUUSD", exchange: "FX", description: "Gold vs US Dollar (Deriv)", type: "commodity", provider: "deriv" },
      { id: "BIQUOTE:XAUUSD", symbol: "XAUUSD", exchange: "BIQUOTE", description: "Gold vs US Dollar (Biquote)", type: "commodity", provider: "biquote" },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.sources[0]!.label ?? g.sources[0]!.short)).toEqual(["DER", "BIQ"]);
    expect(groups.map((g) => pickIdForGroup(g))).toEqual(["FX:XAUUSD", "BIQUOTE:XAUUSD"]);
  });

  it("dedupes the same provider returning the same variant twice", () => {
    const groups = groupSearchVariants([relayXau[2]!, relayXau[2]!]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.sources[0]!.id).toBe("VANTAGE:XAUUSD");
  });

  it("ranks the XAUUSD variants ahead of the GOLD row, canonical variant first", () => {
    const ranked = rankGroups(groupSearchVariants(relayXau), "XAUUSD");
    // The canonical/default variant (FX:XAUUSD) ranks first, ahead of
    // the broker variants — the other exact-ticker variants keep relay
    // order behind it, and the GOLD row stays last.
    expect(ranked.map((g) => g.sources[0]!.id)).toEqual([
      "FX:XAUUSD",
      "FX_IDC:XAUUSD",
      "VANTAGE:XAUUSD",
      "OANDA:XAUUSD",
      "TVC:GOLD",
    ]);
    // A typed EXCHANGE:TICKER ranks that exact variant first.
    expect(rankGroups(groupSearchVariants(relayXau), "OANDA:XAUUSD")[0]!.sources[0]!.id).toBe("OANDA:XAUUSD");
  });

  it("ranks plain FX:EURUSD first even when the relay lists it after broker variants", () => {
    // Regression (fix/sweep-correctness): the canonical variant tied
    // with every other exact-ticker variant and could be buried below
    // the broker rows in relay order, so plain FX:EURUSD went missing
    // from the visible results.
    const relayEur = [
      { id: "OANDA:EURUSD", symbol: "EURUSD", exchange: "OANDA", description: "Euro / U.S. Dollar", type: "forex", provider: "tvrelay" },
      { id: "VANTAGE:EURUSD", symbol: "EURUSD", exchange: "Vantage", description: "Euro / U.S. Dollar", type: "forex", provider: "tvrelay" },
      { id: "FX:EURUSD", symbol: "EURUSD", exchange: "FXCM", description: "Euro / U.S. Dollar", type: "forex", provider: "tvrelay" },
    ];
    const ranked = rankGroups(groupSearchVariants(relayEur), "EURUSD");
    expect(ranked.map((g) => g.sources[0]!.id)).toEqual(["FX:EURUSD", "OANDA:EURUSD", "VANTAGE:EURUSD"]);
    // Typing the full id ranks it first too.
    expect(rankGroups(groupSearchVariants(relayEur), "FX:EURUSD")[0]!.sources[0]!.id).toBe("FX:EURUSD");
  });

  it("badges plain FX:EURUSD as FX, not FXCM — live relay rows, live order", () => {
    // Regression (2 Dec 2026, live production): the relay returns the
    // canonical variant third with exchange "FXCM" (its DATA provider),
    // so the row wore an "FXCM" badge and plain FX:EURUSD was unfindable
    // in search even though it ranked first. The badge must be the
    // listing exchange from the id; broker rows keep TV's spelling.
    const liveRelayEur = [
      { id: "FX_IDC:EURUSD", symbol: "EURUSD", exchange: "ICE", description: "EURO / U.S. DOLLAR", type: "forex", provider: "tvrelay" },
      { id: "OANDA:EURUSD", symbol: "EURUSD", exchange: "OANDA", description: "EUR/USD", type: "forex", provider: "tvrelay" },
      { id: "FX:EURUSD", symbol: "EURUSD", exchange: "FXCM", description: "Euro vs. US Dollar", type: "forex", provider: "tvrelay" },
      { id: "FOREXCOM:EURUSD", symbol: "EURUSD", exchange: "FOREXCOM", description: "Euro / U.S. Dollar", type: "forex", provider: "tvrelay" },
      { id: "VANTAGE:EURUSD", symbol: "EURUSD", exchange: "Vantage", description: "Euro vs US Dollar", type: "forex", provider: "tvrelay" },
    ];
    const groups = groupSearchVariants(liveRelayEur);
    expect(groups.map((g) => g.sources[0]!.label)).toEqual(["FX_IDC", "OANDA", "FX", "FOREXCOM", "Vantage"]);
    const ranked = rankGroups(groups, "EURUSD");
    expect(ranked[0]!.sources[0]!.id).toBe("FX:EURUSD");
    expect(ranked[0]!.sources[0]!.label).toBe("FX");
    // No row is badged with a data provider for an aggregate bucket.
    expect(groups.map((g) => g.sources[0]!.label)).not.toContain("FXCM");
    expect(groups.map((g) => g.sources[0]!.label)).not.toContain("ICE");
  });

  it("filters variant rows by source and category", () => {
    const groups = groupSearchVariants(relayXau);
    expect(filterBySource(groups, "tvrelay")).toHaveLength(5);
    expect(filterBySource(groups, "deriv")).toHaveLength(0);
    expect(filterByCategory(groups, "commodity")).toHaveLength(5);
    expect(filterByCategory(groups, "forex")).toHaveLength(0);
  });
});

// ── Deriv mapping ─────────────────────────────────────────────

describe("deriv symbol mapping", () => {
  it("maps app ids to Deriv underlying symbols", () => {
    expect(toDerivSymbol("DERIV:frxEURUSD")).toBe("frxEURUSD");
    expect(toDerivSymbol("FX:EURUSD")).toBe("frxEURUSD");
    expect(toDerivSymbol("EURUSD")).toBe("frxEURUSD");
    expect(toDerivSymbol("FX:XAUUSD")).toBe("frxXAUUSD");
    expect(toDerivSymbol("DERIV:cryBTCUSD")).toBe("cryBTCUSD");
    expect(toDerivSymbol("BTCUSD")).toBe("cryBTCUSD");
    expect(toDerivSymbol("DERIV:R_100")).toBe("R_100");
    expect(toDerivSymbol("NASDAQ:AAPL")).toBeNull();
    expect(toDerivSymbol("BINANCE:BTCUSDT")).toBeNull();
  });

  it("derives instrument keys from underlying symbols", () => {
    expect(instrumentKeyOfSymbol("frxEURUSD")).toBe("EURUSD");
    expect(instrumentKeyOfSymbol("cryBTCUSD")).toBe("BTCUSD");
    expect(instrumentKeyOfSymbol("R_100")).toBe("R_100");
  });


});

// ── Bybit / Coinbase / Kraken / OKX mappings ──────────────────

describe("bybit ticker parsing", () => {
  it("parses linear, spot, inverse, mark and index tickers", () => {
    expect(parseBybitTicker("BYBIT:BTCUSDT")).toEqual({ category: "linear", symbol: "BTCUSDT", kind: "trade" });
    expect(parseBybitTicker("BYBIT:S_BTCUSDT")).toEqual({ category: "spot", symbol: "BTCUSDT", kind: "trade" });
    expect(parseBybitTicker("BYBIT:I_BTCUSDT")).toEqual({ category: "inverse", symbol: "BTCUSDT", kind: "trade" });
    expect(parseBybitTicker("BYBIT:BTCUSDT.MARK")).toEqual({ category: "linear", symbol: "BTCUSDT", kind: "mark" });
    expect(parseBybitTicker("BYBIT:S_BTCUSDT.INDEX")).toEqual({ category: "spot", symbol: "BTCUSDT", kind: "index" });
    expect(parseBybitTicker("BINANCE:BTCUSDT")).toBeNull();
    expect(parseBybitTicker("BYBIT:")).toBeNull();
  });
});

describe("exchange product mappings", () => {
  it("coinbase normalises USDT pairs to USD products", () => {
    expect(toCoinbaseProduct("COINBASE:BTC-USD")).toBe("BTC-USD");
    expect(toCoinbaseProduct("COINBASE:BTCUSD")).toBe("BTC-USD");
    expect(toCoinbaseProduct("COINBASE:BTCUSDT")).toBe("BTC-USD");
    expect(toCoinbaseProduct("BINANCE:BTCUSDT")).toBeNull();
  });

  it("kraken maps BTC/DOGE spellings to XBT/XDG", () => {
    expect(toKrakenPair("KRAKEN:XBTUSD")).toBe("XBTUSD");
    expect(toKrakenPair("KRAKEN:BTCUSD")).toBe("XBTUSD");
    expect(toKrakenPair("KRAKEN:DOGEUSD")).toBe("XDGUSD");
    expect(toKrakenPair("KRAKEN:ETHUSD")).toBe("ETHUSD");
    expect(toKrakenPair("COINBASE:BTC-USD")).toBeNull();
  });

  it("okx normalises to dash USDT instrument ids", () => {
    expect(toOkxInstId("OKX:BTC-USDT")).toBe("BTC-USDT");
    expect(toOkxInstId("OKX:BTCUSDT")).toBe("BTC-USDT");
    expect(toOkxInstId("BINANCE:BTCUSDT")).toBeNull();
  });
});

// ── Mocked REST history ───────────────────────────────────────

function mockFetch(routes: Array<[string, unknown]>): typeof fetch {
  return (async (url: string) => {
    for (const [needle, data] of routes) {
      if (url.includes(needle)) {
        return { ok: true, status: 200, json: async () => data } as unknown as Response;
      }
    }
    return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
  }) as unknown as typeof fetch;
}

describe("coinbase history", () => {
  it("returns oldest-first candles from newest-first rows", async () => {
    const rows: Array<[number, number, number, number, number, number]> = [
      [2700, 1.0, 1.3, 1.1, 1.2, 4],
      [1800, 1.0, 1.2, 1.05, 1.1, 3],
      [900, 0.9, 1.1, 1.0, 1.05, 2],
      [0, 0.8, 1.0, 0.9, 1.0, 1],
    ];
    const p = createCoinbaseProvider({ fetchImpl: mockFetch([["/candles?granularity=60", rows]]) });
    const bars = await p.getCandles({ symbol: "COINBASE:BTC-USD", timeframe: "1m", limit: 4 });
    expect(bars.map((b) => b.time)).toEqual([0, 900, 1800, 2700]);
    expect(bars[0]).toEqual({ time: 0, open: 0.9, high: 1.0, low: 0.8, close: 1.0, volume: 1 });
  });

  it("builds 30m candles from 15m ones, like TradeX", async () => {
    const rows: Array<[number, number, number, number, number, number]> = [
      [2700, 1.7, 2.0, 1.8, 1.9, 3],
      [1800, 1.6, 1.9, 1.7, 1.8, 7],
      [900, 1.2, 1.8, 1.5, 1.7, 5],
      [0, 0.5, 2.0, 1.0, 1.5, 10],
    ];
    const p = createCoinbaseProvider({ fetchImpl: mockFetch([["/candles?granularity=900", rows]]) });
    const bars = await p.getCandles({ symbol: "COINBASE:BTC-USD", timeframe: "30m", limit: 2 });
    expect(bars).toEqual([
      { time: 0, open: 1.0, high: 2.0, low: 0.5, close: 1.7, volume: 15 },
      { time: 1800, open: 1.7, high: 2.0, low: 1.6, close: 1.9, volume: 10 },
    ]);
  });
});

describe("kraken history", () => {
  it("reads OHLC rows and caps at the newest 720", async () => {
    const ohlc = {
      error: [],
      result: {
        XBTUSD: [
          [1000, "1.0", "1.2", "0.9", "1.1", "1.05", "10", 5],
          [1060, "1.1", "1.3", "1.0", "1.2", "1.15", "20", 6],
        ],
        last: 9999,
      },
    };
    const p = createKrakenProvider({ fetchImpl: mockFetch([["/OHLC?pair=XBTUSD", ohlc]]) });
    const bars = await p.getCandles({ symbol: "KRAKEN:XBTUSD", timeframe: "1m", limit: 10 });
    expect(bars).toEqual([
      { time: 1000, open: 1.0, high: 1.2, low: 0.9, close: 1.1, volume: 10 },
      { time: 1060, open: 1.1, high: 1.3, low: 1.0, close: 1.2, volume: 20 },
    ]);
  });
});

describe("okx history", () => {
  it("returns oldest-first candles from newest-first rows", async () => {
    const rows = [
      ["2700000", "1.2", "1.3", "1.1", "1.25", "4"],
      ["1800000", "1.1", "1.2", "1.0", "1.15", "3"],
      ["900000", "1.0", "1.1", "0.9", "1.05", "2"],
    ];
    const p = createOkxProvider({ fetchImpl: mockFetch([["/candles?instId=BTC-USDT", { code: "0", data: rows }]]) });
    const bars = await p.getCandles({ symbol: "OKX:BTC-USDT", timeframe: "1m", limit: 3 });
    expect(bars.map((b) => b.time)).toEqual([900, 1800, 2700]);
    expect(bars[0]!.close).toBe(1.05);
  });
});

describe("binance listSymbols", () => {
  it("derives the spot universe from the cached exchangeInfo", async () => {
    const info = {
      symbols: [
        { symbol: "BTCUSDT", status: "TRADING", baseAsset: "BTC", quoteAsset: "USDT", filters: [] },
        { symbol: "PAXGUSDT", status: "TRADING", baseAsset: "PAXG", quoteAsset: "USDT", filters: [] },
        { symbol: "OLDUSDT", status: "BREAK", baseAsset: "OLD", quoteAsset: "USDT", filters: [] },
      ],
    };
    const p = createBinanceProvider({ fetchImpl: mockFetch([["/exchangeInfo", info]]) });
    const list = await p.listSymbols!();
    expect(list.map((s) => s.ticker)).toEqual(["BINANCE:BTCUSDT", "BINANCE:PAXGUSDT"]);
    expect(list[0]!.key).toBe("BTCUSD");
    expect(list[0]!.category).toBe("crypto");
    expect(list[1]!.category).toBe("commodity");
  });
});

// ── Deriv over a fake WebSocket ───────────────────────────────

class FakeWS {
  static instances: FakeWS[] = [];
  url: string;
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  sent: string[] = [];

  constructor(url: string) {
    this.url = url;
    FakeWS.instances.push(this);
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function lastSent(ws: FakeWS): Record<string, unknown> {
  return JSON.parse(ws.sent[ws.sent.length - 1]!) as Record<string, unknown>;
}

describe("deriv provider over a fake socket", () => {
  beforeEach(() => {
    FakeWS.instances = [];
  });

  it("prefers the public Deriv endpoint in cloud mode and retains explicit legacy override", () => {
    vi.stubEnv("MODE", "cloud");
    vi.stubEnv("VITE_DERIV_TRANSPORT", "");
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket });
    const legacy = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, transport: "legacy", appId: "1089" });
    try {
      p.setInterest(["FX:EURUSD"], vi.fn());
      legacy.setInterest(["FX:EURUSD"], vi.fn());
      expect(FakeWS.instances[0]?.url).toBe("wss://api.derivws.com/trading/v1/options/ws/public");
      expect(FakeWS.instances[1]?.url).toContain("app_id=1089");
    } finally {
      p.dispose?.();
      legacy.dispose?.();
      vi.unstubAllEnvs();
    }
  });

  it("retries a rejected non-closure subscription without dropping other symbols", () => {
    vi.useFakeTimers();
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket });
    try {
      const emit = vi.fn();
      p.setInterest(["FX:EURUSD", "FX:GBPUSD"], emit);
      const ws = FakeWS.instances[0]!;
      ws.open();
      const requests = ws.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
      const euro = requests.find((req) => req.ticks === "frxEURUSD")!;
      const pound = requests.find((req) => req.ticks === "frxGBPUSD")!;
      ws.receive({ req_id: euro.req_id, error: { code: "RateLimit", message: "Retry later" } });
      ws.receive({ req_id: pound.req_id, msg_type: "tick", subscription: { id: "gbp-stream" }, tick: { quote: 1.25, epoch: 1760000000, symbol: "frxGBPUSD" } });
      vi.advanceTimersByTime(60_000);
      const after = ws.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
      expect(after.filter((req) => req.ticks === "frxEURUSD")).toHaveLength(2);
      expect(after.filter((req) => req.ticks === "frxGBPUSD")).toHaveLength(1);
      expect(FakeWS.instances).toHaveLength(1);
      expect(emit).toHaveBeenCalledTimes(1);
    } finally {
      p.dispose?.();
      vi.useRealTimers();
    }
  });

  it("preserves the actual provider timestamp on Deriv quote statistics", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket });
    try {
      const promise = p.getStats("FX:EURUSD");
      const ws = FakeWS.instances[0]!;
      ws.open();
      await flush();
      const requests = ws.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
      const quote = requests.find((req) => req.ticks === "frxEURUSD")!;
      const daily = requests.find((req) => req.ticks_history === "frxEURUSD")!;
      ws.receive({ req_id: quote.req_id, tick: { quote: 1.1, epoch: 1760000000 } });
      ws.receive({ req_id: daily.req_id, candles: [] });
      await expect(promise).resolves.toMatchObject({ last: 1.1, asOfMs: 1760000000000, provider: "deriv" });
    } finally {
      p.dispose?.();
    }
  });

  it("loads candles from ticks_history, volume stays missing", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 1 });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      expect(ws.url).toContain("app_id=1089");
      ws.open();
      await flush();
      const req = lastSent(ws);
      expect(req.ticks_history).toBe("frxEURUSD");
      expect(req.granularity).toBe(3600);
      ws.receive({
        req_id: req.req_id,
        candles: [{ epoch: 1760000000, open: "1.10", high: "1.11", low: "1.09", close: "1.105" }],
      });
      await expect(promise).resolves.toEqual([
        { time: 1760000000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, volume: undefined },
      ]);
    } finally {
      p.dispose?.();
    }
  });

  it("reopens independent history workers after an adapter disconnect", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, transport: "public", historyConnections: 2 });
    const req = { symbol: "FX:EURUSD", timeframe: "1h", limit: 1 };
    try {
      for (let pass = 0; pass < 2; pass++) {
        const pending = p.getCandles(req);
        const ws = FakeWS.instances.at(-1)!;
        ws.open();
        await flush();
        ws.receive({ req_id: lastSent(ws).req_id, candles: [{ epoch: 1760000000, open: 1, high: 2, low: 1, close: 2 }] });
        await expect(pending).resolves.toHaveLength(1);
        p.dispose?.();
        expect(ws.readyState).toBe(3);
      }
      expect(FakeWS.instances).toHaveLength(2);
    } finally { p.dispose?.(); }
  });

  it("loads 5,000 45m candles through parallel public-API history windows", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, transport: "public" });
    try {
      const result = candlesFromMeta(p, { symbol: "FX:EURUSD", timeframe: "45m", limit: 5000 });
      const ws = FakeWS.instances[0]!;
      ws.open();
      const origin = Date.UTC(2026, 0, 1) / 1000;
      const newest = origin + 17_999 * 900;
      const seen = new Set<unknown>();
      let maxParallel = 0;
      for (let round = 0; round < 24; round++) {
        await flush();
        const pending = ws.sent.map(s => JSON.parse(s) as Record<string, unknown>)
          .filter(r => r.ticks_history && !seen.has(r.req_id));
        if (!pending.length) break;
        maxParallel = Math.max(maxParallel, pending.length);
        for (const req of pending.reverse()) {
          seen.add(req.req_id);
          const end = req.end === "latest" ? newest : Number(req.end);
          const last = origin + Math.floor((end - origin) / 900) * 900;
          const start = req.start == null ? last - (Number(req.count) - 1) * 900 : Number(req.start);
          if (req.start != null) {
            expect(typeof req.end).toBe("string");
            expect(req.adjust_start_time).toBeUndefined();
          }
          const candles = [];
          for (let epoch = last; epoch >= Math.max(start, origin); epoch -= 900) {
            candles.push({ epoch, open: 1.1, high: 1.2, low: 1, close: 1.15 });
          }
          ws.receive({ req_id: req.req_id, candles });
        }
      }
      const page = await result;
      expect(maxParallel).toBe(3);
      expect(page.candles).toHaveLength(5000);
      expect(page.shortfall).toBeNull();
      expect(new Set(page.candles.map(bar => bar.time)).size).toBe(5000);
      expect(page.candles.every(bar => bar.volume === undefined)).toBe(true);
    } finally { p.dispose?.(); }
  });

  it.each(["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX:XAUUSD"])("recovers ignored exact windows with a strict older cursor for %s", async (symbol) => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, transport: "public" });
    try {
      const result = p.getCandles({ symbol, timeframe: "1h", limit: 2000 });
      const ws = FakeWS.instances[0]!;
      ws.open();
      await flush();
      const bar = (epoch: number) => ({ epoch, open: 100, high: 101, low: 99, close: 100 });
      const latest = 1760000400;
      const recent = Array.from({ length: 1000 }, (_, i) => bar(latest - i * 3600));
      const cursor = recent.at(-1)!.epoch - 1;
      ws.receive({ req_id: lastSent(ws).req_id, candles: recent });
      await flush();
      const exact = lastSent(ws);
      expect(exact.start).toBeDefined();
      expect(Number(exact.end)).toBe(cursor);
      // Upstream ignores the older bounds and repeats the latest page.
      ws.receive({ req_id: exact.req_id, candles: recent });
      await flush();
      const recovery = lastSent(ws);
      expect(recovery.req_id).not.toBe(exact.req_id);
      expect(recovery.start).toBeUndefined();
      expect(Number(recovery.end)).toBe(cursor);
      const older = Array.from({ length: 1000 }, (_, i) => bar(cursor - 3599 - i * 3600));
      ws.receive({ req_id: recovery.req_id, candles: [...older, recent.at(-1)!] });
      const rows = await result;
      expect(rows).toHaveLength(2000);
      expect(new Set(rows.map(b => b.time)).size).toBe(2000);
      expect(rows[0]!.time).toBe(older.at(-1)!.epoch);
      expect(rows.at(-1)!.time).toBe(latest);
      expect(p.lastHistoryWalk?.(rows)?.stopReason).toBe("completed");
    } finally { p.dispose?.(); }
  });

  it("does not invent older candles when the count-based recovery also ignores the cursor", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, transport: "public" });
    try {
      const pending = p.getCandles({ symbol: "FX:GBPUSD", timeframe: "2h", limit: 2000 });
      const ws = FakeWS.instances[0]!;
      ws.open();
      await flush();
      const recent = Array.from({ length: 1000 }, (_, i) => ({ epoch: 1760000400 - i * 7200, open: 1, high: 2, low: 1, close: 2 }));
      for (let i = 0; i < 3; i++) {
        ws.receive({ req_id: lastSent(ws).req_id, candles: recent });
        await flush();
      }
      const rows = await pending;
      expect(rows).toHaveLength(1000);
      expect(p.lastHistoryWalk?.(rows)).toMatchObject({ stopReason: "ended-error", pagesTried: 3 });
    } finally { p.dispose?.(); }
  });

  it("continues past a short history page and keeps strictly older unique bars", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket });
    try {
      const result = p.getCandles({ symbol: "FX:GBPUSD", timeframe: "15m", limit: 4 });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const first = lastSent(ws);
      const bar = (epoch: number) => ({ epoch, open: 1.1, high: 1.2, low: 1, close: 1.15 });
      ws.receive({ req_id: first.req_id, candles: [bar(1760001800), bar(1760000900)] });
      await flush();
      const second = lastSent(ws);
      expect(second.end).toBe(1760000899);
      expect(second.count).toBe(2);
      ws.receive({ req_id: second.req_id, candles: [bar(1760000900), bar(1760000000), bar(1759999100)] });
      expect((await result).map(b => b.time)).toEqual([1759999100, 1760000000, 1760000900, 1760001800]);
    } finally { p.dispose?.(); }
  });

  it("preserves received history when an older page fails", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket });
    try {
      const result = p.getCandles({ symbol: "FX:USDJPY", timeframe: "15m", limit: 3 });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const first = lastSent(ws);
      ws.receive({ req_id: first.req_id, candles: [{ epoch: 1760000900, open: 150, high: 151, low: 149, close: 150.5 }] });
      await flush();
      const second = lastSent(ws);
      expect(second.req_id).not.toBe(first.req_id);
      ws.receive({ req_id: second.req_id, error: { code: "RateLimit", message: "Retry later" } });
      await expect(result).resolves.toMatchObject([{ time: 1760000900, close: 150.5 }]);
    } finally { p.dispose?.(); }
  });

  it("uses genuine daily closes as a delayed snapshot when live quotes are closed", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket });
    try {
      const result = p.getStats("FX:XAUUSD");
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const requests = ws.sent.map(s => JSON.parse(s) as Record<string, unknown>);
      const quote = requests.find(r => r.ticks === "frxXAUUSD")!;
      const daily = requests.find(r => r.ticks_history === "frxXAUUSD")!;
      ws.receive({ req_id: quote.req_id, error: { code: "MarketIsClosed", message: "Market closed" } });
      ws.receive({ req_id: daily.req_id, candles: [
        { epoch: 1760000000, open: 2600, high: 2610, low: 2590, close: 2605 },
        { epoch: 1760086400, open: 2605, high: 2620, low: 2600, close: 2615 },
      ] });
      await expect(result).resolves.toMatchObject({ last: 2615, prevClose: 2605, change: 10, delayed: true, asOfMs: undefined });
    } finally { p.dispose?.(); }
  });

  it("requests past candle history when Deriv reports a closed market", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 1 });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const first = lastSent(ws);
      ws.receive({ req_id: first.req_id, error: { code: "MarketIsClosed", message: "Market is closed" } });
      await flush();
      await flush();
      const retry = lastSent(ws);
      expect(retry.end).toBeGreaterThanOrEqual(Math.floor(Date.now() / 1000) - 61);
      expect(retry.end).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) - 60);
      ws.receive({
        req_id: retry.req_id,
        candles: [{ epoch: 1760000000, open: "1.10", high: "1.11", low: "1.09", close: "1.105" }],
      });
      await expect(promise).resolves.toHaveLength(1);
      expect(diagnostics.getMarketClosed("FX:EURUSD", "deriv")).toBe("Market closed — last traded bars");
    } finally {
      p.dispose?.();
    }
  });

  it("streams ticks for the watched symbols", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const ticks: Array<{ symbol: string; bid: number; ask: number; timestamp: number }> = [];
      p.setInterest(["FX:EURUSD"], (t) => ticks.push(t));
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      expect(lastSent(ws)).toMatchObject({ ticks: "frxEURUSD", subscribe: 1 });
      ws.receive({ msg_type: "tick", tick: { quote: 1.0976, epoch: 1760000000, symbol: "frxEURUSD" } });
      expect(ticks).toEqual([{ symbol: "FX:EURUSD", bid: 1.0976, ask: 1.0976, timestamp: 1760000000000, priceBasis: "indicative" }]);
      expect(feedStatus.get("deriv").state).toBe("online");
    } finally {
      p.dispose?.();
    }
  });

  it("reports a provider-closed market and resumes quotes after the retry", () => {
    vi.useFakeTimers();
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket });
    try {
      const emit = vi.fn();
      p.setInterest(["FX:XAUUSD"], emit);
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      const initial = lastSent(ws);
      ws.receive({ req_id: initial.req_id, error: { code: "MarketIsClosed", message: "Gold market is closed" } });
      expect(diagnostics.getMarketClosed("FX:XAUUSD", "deriv")).toBe("Gold market is closed");
      expect(emit).not.toHaveBeenCalled();

      vi.advanceTimersByTime(60_000);
      const retry = lastSent(ws);
      expect(retry).toMatchObject({ ticks: "frxXAUUSD", subscribe: 1 });
      expect(retry.req_id).not.toBe(initial.req_id);
      ws.receive({ req_id: retry.req_id, msg_type: "tick", tick: { quote: 2700, epoch: 1760000000, symbol: "frxXAUUSD" } });
      expect(emit).toHaveBeenCalledTimes(1);
      expect(diagnostics.getMarketClosed("FX:XAUUSD", "deriv")).toBeNull();
    } finally {
      p.dispose?.();
      vi.useRealTimers();
    }
  });

  it("keeps retained subscriptions alive after removing a symbol and fans out aliases", async () => {
    const provider = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    const seen: string[] = [];
    const emit = (tick: { symbol: string }) => seen.push(tick.symbol);
    try {
      provider.setInterest(["FX:EURUSD", "DERIV:frxEURUSD", "FX:GBPUSD"], emit);
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const requests = ws.sent.map((s) => JSON.parse(s));
      expect(requests.filter((s) => s.ticks === "frxEURUSD")).toHaveLength(1);
      for (const request of requests) {
        ws.receive({
          req_id: request.req_id,
          msg_type: "tick",
          subscription: { id: request.ticks },
          tick: { symbol: request.ticks, quote: 1.1, epoch: 1760000000 },
        });
      }
      expect(seen).toEqual(["FX:EURUSD", "DERIV:frxEURUSD", "FX:GBPUSD"]);
      ws.sent.length = 0;
      provider.setInterest(["FX:EURUSD", "DERIV:frxEURUSD"], emit);
      expect(ws.sent.map((s) => JSON.parse(s))).toEqual([{ forget: "frxGBPUSD" }]);
      ws.receive({ msg_type: "tick", subscription: { id: "frxGBPUSD" }, tick: { symbol: "frxGBPUSD", quote: 1.3, epoch: 1760000001 } });
      ws.receive({ msg_type: "tick", subscription: { id: "frxEURUSD" }, tick: { symbol: "frxEURUSD", quote: 1.12, epoch: 1760000001 } });
      expect(seen).toEqual(["FX:EURUSD", "DERIV:frxEURUSD", "FX:GBPUSD", "FX:EURUSD", "DERIV:frxEURUSD"]);
    } finally {
      provider.dispose?.();
    }
  });

  it("forgets a stream acknowledged after the symbol was removed", () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket });
    const emit = vi.fn();
    try {
      p.setInterest(["FX:EURUSD", "FX:GBPUSD"], emit);
      const ws = FakeWS.instances[0]!;
      ws.open();
      const { req_id } = lastSent(ws);
      p.setInterest(["FX:EURUSD"], emit);
      ws.receive({
        req_id, msg_type: "tick", subscription: { id: "old-gbp" },
        tick: { symbol: "frxGBPUSD", quote: 1.29, epoch: 1760000000 },
      });
      expect(lastSent(ws)).toEqual({ forget: "old-gbp" });
      expect(emit).not.toHaveBeenCalled();
      p.setInterest(["FX:EURUSD", "FX:GBPUSD"], emit);
      expect(lastSent(ws)).toMatchObject({ ticks: "frxGBPUSD", subscribe: 1 });
      ws.receive({ msg_type: "tick", subscription: { id: "old-gbp" }, tick: { symbol: "frxGBPUSD", quote: 1.29, epoch: 1760000000 } });
      expect(emit).not.toHaveBeenCalled();
    } finally {
      p.dispose?.();
    }
  });

  it("reconnects a silent socket and resubscribes only the desired underlying symbols", async () => {
    vi.useFakeTimers();
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, transport: "public" });
    const emit = vi.fn();
    try {
      p.setInterest(["FX:EURUSD", "DERIV:frxEURUSD"], emit);
      const first = FakeWS.instances[0]!;
      first.open();
      first.receive({
        req_id: lastSent(first).req_id, msg_type: "tick", subscription: { id: "initial" },
        tick: { symbol: "frxEURUSD", quote: 1.1, epoch: 1760000000 },
      });
      await vi.advanceTimersByTimeAsync(83_000);
      expect(first.readyState).toBe(3);
      const second = FakeWS.instances[1]!;
      expect(second.url).toBe(first.url);
      second.open();
      expect(second.sent.map((s) => JSON.parse(s))).toEqual([expect.objectContaining({ ticks: "frxEURUSD", subscribe: 1 })]);
      second.receive({
        req_id: lastSent(second).req_id, msg_type: "tick", subscription: { id: "restored" },
        tick: { symbol: "frxEURUSD", quote: 1.11, epoch: 1760000001 },
      });
      expect(emit.mock.calls.map(([tick]) => tick.symbol)).toEqual(["FX:EURUSD", "DERIV:frxEURUSD", "FX:EURUSD", "DERIV:frxEURUSD"]);
    } finally {
      p.dispose?.();
      vi.useRealTimers();
    }
  });

  it("searches the active-symbols list", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = p.search("EUR");
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const req = lastSent(ws);
      expect(req.active_symbols).toBe("brief");
      ws.receive({
        req_id: req.req_id,
        active_symbols: [
          { symbol: "frxEURUSD", display_name: "EUR/USD", market: "forex", exchange_is_open: true, pip_size: 0.00001 },
          { symbol: "frxGBPUSD", display_name: "GBP/USD", market: "forex", exchange_is_open: true, pip_size: 0.00001 },
        ],
      });
      const results = await promise;
      expect(results.map((r) => r.id)).toEqual(["FX:EURUSD"]);
      expect(results[0]!.provider).toBe("deriv");
    } finally {
      p.dispose?.();
    }
  });

  it("excludes synthetic indices from the symbol index (TradeX's DERIV_GROUP filter)", async () => {
    // Phase 4 issue 2: TradeX's deriv_load_symbols skips any symbol whose
    // market is not forex / commodities / cryptocurrency / indices, so its
    // index has 1,412 symbols while ours had 4,167 (the synthetics were
    // mapped to "forex"). A synthetic is still openable by typing its id.
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = p.listSymbols!();
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const req = lastSent(ws);
      expect(req.active_symbols).toBe("brief");
      ws.receive({
        req_id: req.req_id,
        active_symbols: [
          { symbol: "frxEURUSD", display_name: "EUR/USD", market: "forex", exchange_is_open: true, pip_size: 0.00001 },
          { symbol: "R_100", display_name: "Volatility 100 Index", market: "synthetic_index", exchange_is_open: true, pip_size: 0.01 },
          { symbol: "BOOM1000", display_name: "Boom 1000 Index", market: "synthetic_index", exchange_is_open: true, pip_size: 0.01 },
          { symbol: "cryBTCUSD", display_name: "BTC/USD", market: "cryptocurrency", exchange_is_open: true, pip_size: 0.01 },
        ],
      });
      const rows = await promise;
      expect(rows.map((r) => r.ticker)).toEqual(["FX:EURUSD", "BINANCE:BTCUSDT"]);
    } finally {
      p.dispose?.();
    }
  });

  it("caches the static universe when active_symbols cannot be reached, so a second search opens no new socket", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      // The socket dies before opening (blocked network): connect rejects,
      // loadSymbols falls back to the static universe, which includes the
      // core forex pairs (EURUSD, GBPUSD, USDJPY, XAUUSD).
      const first = p.search("EUR");
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.close();
      const results = await first;
      expect(results.map((r) => r.id)).toContain("FX:EURUSD");
      // A second search must answer from the cached static universe —
      // re-paying the connect-failure latency on every search can time
      // the search out even though the fallback is ready.
      const second = await p.search("EUR");
      expect(second.map((r) => r.id)).toContain("FX:EURUSD");
      expect(FakeWS.instances).toHaveLength(1);
    } finally {
      p.dispose?.();
    }
  });
});

// ── Poll streams ──────────────────────────────────────────────

describe("native Coinbase trade stream", () => {
  it("subscribes to the exact venue product, emits only valid exchange events, and stops on unsubscribe", async () => {
    FakeWS.instances = [];
    const provider = createCoinbaseProvider({
      webSocketImpl: FakeWS as unknown as typeof WebSocket,
      fetchImpl: vi.fn(async () => Response.json({ price: "1", time: new Date(0).toISOString() })),
    });
    const ticks = vi.fn();
    try {
      provider.setInterest(["COINBASE:PAXG-USD"], ticks);
      const ws = FakeWS.instances[0]!;
      ws.open();
      expect(lastSent(ws)).toMatchObject({ type: "subscribe", product_ids: ["PAXG-USD"] });
      const time = new Date().toISOString();
      ws.receive({ type: "ticker", product_id: "BTC-USD", price: "2", time });
      ws.receive({ type: "ticker", product_id: "PAXG-USD", price: "3650", time: new Date(0).toISOString() });
      expect(ticks).not.toHaveBeenCalled();
      ws.receive({ type: "ticker", product_id: "PAXG-USD", price: "3650", time });
      expect(ticks).toHaveBeenCalledTimes(1);
      expect(ticks).toHaveBeenCalledWith({ symbol: "COINBASE:PAXG-USD", bid: 3650, ask: 3650, timestamp: Date.parse(time), priceBasis: "last" });
      expect(feedDisplayLabel(feedStatus.get("coinbase"))).toBe("Live");
      provider.setInterest([], ticks);
      expect(ws.readyState).toBe(3);
      expect(feedDisplayLabel(feedStatus.get("coinbase"))).toBe("Idle");
    } finally { provider.dispose?.(); }
  });
});

describe("exchange trade polling", () => {
  it.each([
    { id: "coinbase", symbol: "COINBASE:BTCUSD", path: "/BTC-USD/ticker", create: createCoinbaseProvider,
      reply: (time: number) => ({ price: "1.2", time: new Date(time).toISOString() }) },
    { id: "kraken", symbol: "KRAKEN:BTCUSD", path: "/Trades?pair=XBTUSD&count=1", create: createKrakenProvider,
      reply: (time: number) => ({ error: [], result: { XXBTZUSD: [["1.2", "0.1", time / 1000]], last: "1" } }) },
    { id: "okx", symbol: "OKX:BTCUSDT", path: "/trades?instId=BTC-USDT&limit=1", create: createOkxProvider,
      reply: (time: number) => ({ code: "0", data: [{ px: "1.2", ts: String(time) }] }) },
  ])("$id uses the last trade event clock, aliases and an honest REST status", async ({ id, symbol, path, create, reply }) => {
    vi.useFakeTimers();
    const time = Date.now() - 7;
    const fetchImpl = mockFetch([[path, reply(time)]]);
    const p = create({ fetchImpl });
    try {
      const ticks = vi.fn();
      p.setInterest([symbol], ticks);
      await vi.advanceTimersByTimeAsync(2100);
      expect(ticks).toHaveBeenCalledTimes(1);
      expect(ticks).toHaveBeenCalledWith({ symbol, bid: 1.2, ask: 1.2, timestamp: time, priceBasis: "last" });
      expect(feedStatus.get(id).state).toBe("cached");
    } finally {
      p.dispose?.();
      vi.useRealTimers();
    }
  });

  it("ignores old trades and a pending response from a cancelled subscription", async () => {
    vi.useFakeTimers();
    let settleOldRequest!: (value: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise(resolve => { settleOldRequest = resolve; }))
      .mockImplementation(async () => Response.json({ price: "3", time: new Date(Date.now() - 61_000).toISOString() }));
    const p = createCoinbaseProvider({ fetchImpl });
    const ticks = vi.fn();
    try {
      p.setInterest(["COINBASE:BTCUSD"], ticks);
      const firstSignal = fetchImpl.mock.calls[0]?.[1]?.signal;
      p.setInterest([], ticks);
      p.setInterest(["COINBASE:BTCUSD"], ticks);
      settleOldRequest(Response.json({ price: "2", time: new Date().toISOString() }));
      await vi.advanceTimersByTimeAsync(2000);
      expect(firstSignal?.aborted).toBe(true);
      expect(ticks).not.toHaveBeenCalled();
      expect(feedStatus.get("coinbase").state).not.toBe("online");
    } finally {
      p.dispose?.();
      vi.useRealTimers();
    }
  });
});

// ── Composite: instrument search, connection state, gap-fill ──

function fakeProvider(id: string, bars: Candle[]): MarketProvider {
  return {
    id,
    canHandle: () => true,
    search: async () => [],
    resolve: async (sid) => makeSymbol({ id: sid, description: sid, type: "crypto" }),
    getCandles: async () => bars,
    getStats: async () => null,
    setInterest: () => undefined,
  };
}

describe("composite searchInstruments", () => {
  it("browses the feed index grouped by instrument with per-source badges", async () => {
    const md = createCompositeMarketData([createCoinbaseProvider(), createKrakenProvider()]);
    const res = await md.searchInstruments("", undefined, undefined);
    expect(res.total).toBe(10);
    const btc = res.groups.find((g) => g.key === "BTCUSD")!;
    expect(btc.sources.map((s) => s.source)).toEqual(["coinbase", "kraken"]);
    expect(res.errors).toEqual([]);
  });

  it("searches every provider and filters by source and category", async () => {
    const md = createCompositeMarketData([createCoinbaseProvider(), createKrakenProvider()]);
    const eth = await md.searchInstruments("ETH");
    // A query lists one row per provider variant (1 Dec 2026 rule), not
    // one folded row: ETHUSD from Coinbase and from Kraken are two rows.
    expect(eth.total).toBe(2);
    expect(eth.groups.map((g) => g.key)).toEqual(["ETHUSD", "ETHUSD"]);
    expect(eth.groups.map((g) => g.sources[0]!.source).sort()).toEqual(["coinbase", "kraken"]);
    for (const g of eth.groups) expect(g.sources).toHaveLength(1);
    // The empty-query browse list still folds one instrument into one row.
    const bybitOnly = await md.searchInstruments("", undefined, "bybit");
    expect(bybitOnly.total).toBe(0);
    const forex = await md.searchInstruments("", "forex");
    expect(forex.total).toBe(0);
    const crypto = await md.searchInstruments("", "crypto");
    expect(crypto.total).toBe(10);
  });
});

describe("composite connection state and gap-fill", () => {
  it("reports connected when a feed comes online", async () => {
    const md = createCompositeMarketData([fakeProvider("connfeed", [])]);
    const seen: string[] = [];
    md.onConnectionChange?.((s) => seen.push(s));
    feedStatus.report("connfeed", "online", "streaming");
    expect(md.getConnectionState?.()).toBe("connected");
    expect(seen).toContain("connected");
  });

  it("recovers the newest bar as a candle event after a reconnect", async () => {
    const bars: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 1, close: 1.5 },
      { time: 1060, open: 1.5, high: 1.6, low: 1.4, close: 1.55 },
    ];
    const md = createCompositeMarketData([fakeProvider("testfeed", bars)]);
    const events: MarketEvent[] = [];
    md.subscribe((e) => events.push(e));
    md.setSymbolInterest?.(["TEST:X"]);
    await md.getCandles({ symbol: "TEST:X", timeframe: "1h", limit: 10 });
    feedStatus.report("testfeed", "reconnecting", "dropped");
    feedStatus.report("testfeed", "online", "back");
    await new Promise((r) => setTimeout(r, 50));
    expect(events).toContainEqual(
      expect.objectContaining({ type: "candle", symbol: "TEST:X", timeframe: "1h", close: 1.55, timestamp: 1060000 }),
    );
  });

  it("does not gap-fill on first connect", async () => {
    const bars: Candle[] = [{ time: 1000, open: 1, high: 2, low: 1, close: 1.5 }];
    const md = createCompositeMarketData([fakeProvider("freshfeed", bars)]);
    const events: MarketEvent[] = [];
    md.subscribe((e) => events.push(e));
    md.setSymbolInterest?.(["TEST:Y"]);
    await md.getCandles({ symbol: "TEST:Y", timeframe: "1h", limit: 10 });
    feedStatus.report("freshfeed", "online", "first connect");
    await new Promise((r) => setTimeout(r, 50));
    expect(events.filter((e) => e.type === "candle")).toHaveLength(0);
  });
});

// ── Recent symbols ────────────────────────────────────────────

describe("recent symbols", () => {
  it("keeps the most recent first, deduped, at most eight", () => {
    saveRecentSymbol("EURUSD", "DERIV:frxEURUSD");
    saveRecentSymbol("BTCUSD", "BINANCE:BTCUSDT");
    saveRecentSymbol("EURUSD", "FX:EURUSD");
    const recent = loadRecentSymbols();
    expect(recent).toHaveLength(2);
    expect(recent[0]).toEqual({ key: "EURUSD", id: "FX:EURUSD" });
    for (let i = 0; i < 10; i++) saveRecentSymbol(`SYM${i}`, `X:SYM${i}`);
    expect(loadRecentSymbols()).toHaveLength(8);
    expect(loadRecentSymbols()[0]!.key).toBe("SYM9");
  });
});

// ── A blocked socket must fail, never hang ─────────────────────────

describe("deriv connect failure", () => {
  beforeEach(() => {
    FakeWS.instances = [];
  });

  it("rejects candles promptly when the socket dies before opening", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 1 });
      // The VM blocks Deriv: the socket errors and closes without opening.
      await flush();
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.onerror?.({});
      ws.close();
      // Must reject, not hang: race against a 3 s fuse.
      const outcome = await Promise.race([
        promise.then(() => "resolved" as const, () => "rejected" as const),
        new Promise((r) => setTimeout(() => r("hung" as const), 3000)),
      ]);
      expect(outcome).toBe("rejected");
    } finally {
      p.dispose?.();
    }
  });

  it("search falls back to the static universe when the socket is blocked", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    // Kill every socket the provider opens before it can connect.
    const killer = setInterval(() => {
      for (const ws of FakeWS.instances) if (ws.readyState === 0) ws.close();
    }, 10);
    try {
      const results = await p.search("EUR");
      expect(results.map((r) => r.id)).toContain("FX:EURUSD");
    } finally {
      clearInterval(killer);
      p.dispose?.();
    }
  });
});

describe("composite never hangs on a dead provider", () => {
  it("a search that never settles times out and the other feeds still answer", async () => {
    const hanging: MarketProvider = {
      ...fakeProvider("hang", []),
      search: () => new Promise<never>(() => undefined),
    };
    const md = createCompositeMarketData([hanging, createCoinbaseProvider()]);
    const res = await md.searchInstruments("BTC");
    expect(res.groups.find((g) => g.key === "BTCUSD")).toBeDefined();
    expect(res.errors.some((e) => e.includes("hang"))).toBe(true);
  }, 15000);

  it("a candle load that never settles fails over to the next provider", async () => {
    const hanging: MarketProvider = {
      ...fakeProvider("hangc", []),
      getCandles: () => new Promise<never>(() => undefined),
    };
    const good = fakeProvider("good", [{ time: 1000, open: 1, high: 2, low: 1, close: 1.5 }]);
    const md = createCompositeMarketData([hanging, good]);
    const bars = await md.getCandles({ symbol: "TEST:Z", timeframe: "1h", limit: 10 });
    expect(bars).toHaveLength(1);
    expect(bars[0]!.close).toBe(1.5);
  }, 25000);
});

// ── An explicit provider prefix pins the venue ──────────────────────

describe("explicit provider prefix pins the venue", () => {
  const krakenBars: Candle[] = [{ time: 1000, open: 1, high: 2, low: 1, close: 1.5 }];
  const yahooBars: Candle[] = [{ time: 1000, open: 9, high: 10, low: 9, close: 9.5 }];

  it("a KRAKEN: pick is served by Kraken, never by Yahoo", async () => {
    const md = createCompositeMarketData([fakeProvider("yahoo", yahooBars), fakeProvider("kraken", krakenBars)]);
    const bars = await md.getCandles({ symbol: "KRAKEN:XBTUSD", timeframe: "1h", limit: 10 });
    expect(bars[0]!.close).toBe(1.5);
    expect(md.getActiveProvider?.("KRAKEN:XBTUSD")).toBe("kraken");
  });

  it("an unprefixed symbol keeps full failover order", async () => {
    const md = createCompositeMarketData([fakeProvider("yahoo", yahooBars), fakeProvider("kraken", krakenBars)]);
    const bars = await md.getCandles({ symbol: "XBTUSD", timeframe: "1h", limit: 10 });
    expect(bars[0]!.close).toBe(9.5);
  });

  it("a pinned provider that fails errors honestly — no silent substitution", async () => {
    const failing: MarketProvider = {
      ...fakeProvider("kraken", []),
      getCandles: async () => {
        throw new Error("kraken is down");
      },
    };
    const md = createCompositeMarketData([failing, fakeProvider("yahoo", yahooBars)]);
    // The load throws with Kraken's error; Yahoo's bars (close 9.5) are
    // never substituted under the KRAKEN: name.
    await expect(md.getCandles({ symbol: "KRAKEN:XBTUSD", timeframe: "1h", limit: 10 })).rejects.toThrow(
      /kraken is down/,
    );
  });
});

// ── Candle abort signals (Phase 6 issue 3) ────────────────────
// Every feed must honour the AbortSignal on its candle fetch: the fetch
// stops promptly when the chart switches symbol/timeframe, and the abort
// surfaces as an AbortError — never wrapped in a ProviderError (which the
// composite would misread as a failure and fail over from).

/**
 * A fetch that hangs until the signal it was handed fires — the way a real
 * in-flight fetch behaves. Records every signal it received.
 */
function hangingFetch(captured: Array<AbortSignal | undefined>): typeof fetch {
  return (async (_url: string, init?: RequestInit) => {
    captured.push(init?.signal ?? undefined);
    await new Promise<void>((_, reject) => {
      const signal = init?.signal;
      if (!signal) return; // no signal: hang forever (tests always pass one)
      if (signal.aborted) reject(abortError(signal));
      else signal.addEventListener("abort", () => reject(abortError(signal)), { once: true });
    });
    throw new Error("unreachable");
  }) as unknown as typeof fetch;
}

describe("candle abort signals", () => {
  it("bybit passes the signal to fetch and aborts with AbortError", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const p = createBybitProvider({ fetchImpl: hangingFetch(seen) });
    try {
      const controller = new AbortController();
      const settled = p.getCandles({ symbol: "BYBIT:BTCUSDT", timeframe: "1h", limit: 1, signal: controller.signal });
      await flush();
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(controller.signal);
      controller.abort();
      await expect(settled).rejects.toMatchObject({ name: "AbortError" });
      expect(seen[0]?.aborted).toBe(true);
    } finally {
      p.dispose?.();
    }
  });

  it("coinbase passes the signal to fetch and aborts with AbortError", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const p = createCoinbaseProvider({ fetchImpl: hangingFetch(seen) });
    try {
      const controller = new AbortController();
      const settled = p.getCandles({ symbol: "COINBASE:BTC-USD", timeframe: "1h", limit: 1, signal: controller.signal });
      await flush();
      expect(seen).toHaveLength(1);
      controller.abort();
      await expect(settled).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      p.dispose?.();
    }
  });

  it("kraken passes the signal to fetch and aborts with AbortError", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const p = createKrakenProvider({ fetchImpl: hangingFetch(seen) });
    try {
      const controller = new AbortController();
      const settled = p.getCandles({ symbol: "KRAKEN:XBTUSD", timeframe: "1h", limit: 1, signal: controller.signal });
      await flush();
      expect(seen).toHaveLength(1);
      controller.abort();
      await expect(settled).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      p.dispose?.();
    }
  });

  it("okx passes the signal to fetch and aborts with AbortError", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const p = createOkxProvider({ fetchImpl: hangingFetch(seen) });
    try {
      const controller = new AbortController();
      const settled = p.getCandles({ symbol: "OKX:BTC-USDT", timeframe: "1h", limit: 1, signal: controller.signal });
      await flush();
      expect(seen).toHaveLength(1);
      controller.abort();
      await expect(settled).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      p.dispose?.();
    }
  });

  it("binance passes the signal to fetch and aborts with AbortError", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const p = createBinanceProvider({ fetchImpl: hangingFetch(seen) });
    try {
      const controller = new AbortController();
      const settled = p.getCandles({ symbol: "BINANCE:BTCUSDT", timeframe: "1h", limit: 1, signal: controller.signal });
      await flush();
      expect(seen).toHaveLength(1);
      controller.abort();
      await expect(settled).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      p.dispose?.();
    }
  });

  it("a non-aborted signal does not disturb a normal fetch (bybit)", async () => {
    const klines = {
      retCode: 0,
      retMsg: "OK",
      result: { list: [["1760000000000", "67000", "68000", "66500", "67800", "12"]] },
    };
    const p = createBybitProvider({ fetchImpl: mockFetch([["/v5/market/kline", klines]]) });
    try {
      const bars = await p.getCandles({
        symbol: "BYBIT:BTCUSDT",
        timeframe: "1h",
        limit: 1,
        signal: new AbortController().signal,
      });
      expect(bars).toEqual([{ time: 1760000000, open: 67000, high: 68000, low: 66500, close: 67800, volume: 12 }]);
    } finally {
      p.dispose?.();
    }
  });

  it("rejects an impossible OHLC candle from Bybit", async () => {
    const klines = { retCode: 0, retMsg: "OK", result: { list: [["1760000000000", "67000", "68000", "67500", "67800", "12"]] } };
    const p = createBybitProvider({ fetchImpl: mockFetch([["/v5/market/kline", klines]]) });
    try {
      await expect(p.getCandles({ symbol: "BYBIT:BTCUSDT", timeframe: "1h", limit: 1 })).resolves.toEqual([]);
    } finally {
      p.dispose?.();
    }
  });

  it("yahoo passes the signal through the bridge and aborts with AbortError", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const p = createYahooProvider({ fetchImpl: hangingFetch(seen) });
    try {
      const controller = new AbortController();
      const settled = p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 1, signal: controller.signal });
      await flush();
      expect(seen).toHaveLength(1);
      controller.abort();
      await expect(settled).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      p.dispose?.();
    }
  });

  it("tradingview passes the signal through the bridge and aborts with AbortError", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const p = createTradingViewProvider({ fetchImpl: hangingFetch(seen) });
    try {
      const controller = new AbortController();
      const settled = p.getCandles({ symbol: "NASDAQ:AAPL", timeframe: "1h", limit: 1, signal: controller.signal });
      await flush();
      expect(seen).toHaveLength(1);
      controller.abort();
      await expect(settled).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      p.dispose?.();
    }
  });

  it("deriv rejects an already-aborted signal at once, without sending", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const controller = new AbortController();
      controller.abort();
      await expect(
        p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 1, signal: controller.signal }),
      ).rejects.toMatchObject({ name: "AbortError" });
      // Nothing was ever sent on the socket.
      expect(FakeWS.instances.flatMap((ws) => ws.sent)).toHaveLength(0);
    } finally {
      p.dispose?.();
    }
  });

  it("deriv aborts a mid-flight ticks_history and drops the late reply", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const controller = new AbortController();
      const promise = p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 1, signal: controller.signal });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const sentReq = lastSent(ws);
      expect(sentReq.ticks_history).toBe("frxEURUSD");
      controller.abort();
      await expect(promise).rejects.toMatchObject({ name: "AbortError" });
      // The reply arrives after the abort: it must be ignored, not delivered.
      ws.receive({
        req_id: sentReq.req_id,
        candles: [{ epoch: 1760000000, open: "1.10", high: "1.11", low: "1.09", close: "1.105" }],
      });
      await flush();
      // A fresh load after the abort works normally on the same socket.
      const fresh = p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 1 });
      await flush();
      const freshReq = lastSent(ws);
      expect(freshReq.ticks_history).toBe("frxEURUSD");
      expect(freshReq.req_id).not.toBe(sentReq.req_id);
      ws.receive({
        req_id: freshReq.req_id,
        candles: [{ epoch: 1760000000, open: "1.10", high: "1.11", low: "1.09", close: "1.105" }],
      });
      await expect(fresh).resolves.toEqual([
        { time: 1760000000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, volume: undefined },
      ]);
    } finally {
      p.dispose?.();
    }
  });
});
