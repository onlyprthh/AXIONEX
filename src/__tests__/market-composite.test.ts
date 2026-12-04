import { describe, expect, it, vi } from "vitest";
import type { CandleRequest } from "../adapter/types.ts";
import { abortError, combineSignals, raceWithSignal } from "../market/abort.ts";
import { candlesFrom, candlesFromMeta, createCompositeMarketData } from "../market/composite.ts";
import { feedStatus } from "../market/feeds/status.ts";
import { createBinanceProvider } from "../market/feeds/binance.ts";
import { createYahooProvider } from "../market/legacy-providers/yahoo.ts";
import { makeSymbol } from "../market/symbols.ts";
import { type LiveTick, type MarketProvider, ProviderError } from "../market/types.ts";
import type { Candle } from "../services/schemas.ts";

const candle = (time: number, close = 1): Candle => ({ time, open: close, high: close, low: close, close, volume: 1 });

function fakeProvider(id: string, opts: Partial<MarketProvider> & { handles?: (s: string) => boolean } = {}): MarketProvider {
  return {
    id,
    ...(opts.timeframes ? { timeframes: opts.timeframes } : {}),
    canHandle: opts.handles ?? (() => true),
    search: opts.search ?? (async () => []),
    resolve: opts.resolve ?? (async (s) => makeSymbol({ id: s })),
    getCandles: opts.getCandles ?? (async () => []),
    getStats: opts.getStats ?? (async () => null),
    setInterest: opts.setInterest ?? (() => undefined),
    ...(opts.fetchTicks ? { fetchTicks: opts.fetchTicks } : {}),
  };
}

const req = (over: Partial<CandleRequest> = {}): CandleRequest => ({ symbol: "NASDAQ:AAPL", timeframe: "1h", limit: 10, ...over });

describe("composite market data", () => {
  it("warms several instruments immediately without changing their venue or fetching them twice", async () => {
    const getCandles = vi.fn(async (request: CandleRequest) => [candle(60, request.symbol === "FX:EURUSD" ? 1 : 2)]);
    const md = createCompositeMarketData([fakeProvider("deriv", { timeframes: ["1h"], getCandles })], { hybrid: true });
    md.connect?.();
    try {
      const a = req({ symbol: "FX:EURUSD" });
      const b = req({ symbol: "FX:GBPUSD" });
      await Promise.all([md.prefetchChartHistory(a), md.prefetchChartHistory(b)]);
      expect(getCandles).toHaveBeenCalledTimes(2);
      expect(md.getActiveProvider(a.symbol)).toBeNull();
      expect(md.getActiveProvider(b.symbol)).toBeNull();
      await md.prefetchChartHistory(a);
      expect(await md.getCandles(a)).toEqual([candle(60, 1)]);
      expect(await md.getCandles(b)).toEqual([candle(60, 2)]);
      expect(getCandles).toHaveBeenCalledTimes(2);
    } finally { md.disconnect?.(); }
  });
  it("falls back to the next provider when one is rate-limited, and remembers who served", async () => {
    const yahoo = fakeProvider("yahoo", {
      getCandles: vi.fn(async () => {
        throw new ProviderError("yahoo", "HTTP 429", 429);
      }),
    });
    const tv = fakeProvider("tradingview", { getCandles: vi.fn(async () => [candle(60), candle(120)]) });
    const md = createCompositeMarketData([yahoo, tv]);

    const rows = await md.getCandles(req());
    expect(rows).toHaveLength(2);
    expect(md.getActiveProvider("NASDAQ:AAPL")).toBe("tradingview");

    // Yahoo is cooling down now: the next request goes to TradingView first.
    await md.getCandles(req());
    expect(yahoo.getCandles).toHaveBeenCalledTimes(1);
    expect(tv.getCandles).toHaveBeenCalledTimes(2);
  });

  it("serves tick history from the tick source even when another provider serves the candles", async () => {
    // A volume profile is a drawing tool: its ticks come from Deriv for
    // the symbol, even on a failover chart whose candles came from Biquote.
    const biquote = fakeProvider("biquote", { getCandles: vi.fn(async () => [candle(60)]) });
    const derivTicks = vi.fn(async () => ({ ticks: [{ time: 60, price: 1.1 }] }));
    const deriv = fakeProvider("deriv", { fetchTicks: derivTicks });
    const md = createCompositeMarketData([biquote, deriv]);

    await md.getCandles(req({ symbol: "FX:EURUSD" }));
    expect(md.getActiveProvider("FX:EURUSD")).toBe("biquote");

    const page = await md.fetchTicks("FX:EURUSD", { symbol: "frxEURUSD", start: 0, end: 60 });
    expect(derivTicks).toHaveBeenCalledTimes(1);
    expect(page.ticks).toHaveLength(1);
    expect(page.provider).toBe("deriv");
  });

  it("throws when no provider offers tick history for the symbol", async () => {
    const md = createCompositeMarketData([fakeProvider("biquote", { getCandles: async () => [candle(60)] })]);
    await expect(
      md.fetchTicks("FX:EURUSD", { symbol: "frxEURUSD", start: 0, end: 60 }),
    ).rejects.toThrow(/no tick history/);
  });

  it("reports a poll-based fallback as Cached in the feed status when it serves (Phase 4 issue 1)", async () => {
    // The strip must show the ACTUAL data source. The TradeX feeds report
    // their own streaming state, but Yahoo / TradingView never do — so when
    // one of them is the provider actually serving a symbol, the composite
    // reports it here as "cached" (serving via poll, never "online").
    // The live browser cannot exercise this (Yahoo is 429 at the edge and
    // Deriv is unreachable in this VM), so it is covered here.
    feedStatus.reset();
    const yahoo = fakeProvider("yahoo", {
      getCandles: vi.fn(async () => {
        throw new ProviderError("yahoo", "HTTP 429", 429);
      }),
    });
    const tv = fakeProvider("tradingview", { getCandles: vi.fn(async () => [candle(60), candle(120)]) });
    const md = createCompositeMarketData([yahoo, tv]);

    const rows = await md.getCandles(req());
    expect(rows).toHaveLength(2);
    expect(md.getActiveProvider("NASDAQ:AAPL")).toBe("tradingview");
    expect(feedStatus.get("tradingview").state).toBe("cached");
    expect(feedStatus.get("tradingview").msg).toContain("NASDAQ:AAPL");
    expect(feedStatus.get("yahoo").state).not.toBe("cached");
  });

  it("only routes to providers that can handle the id", async () => {
    const binance = fakeProvider("binance", {
      handles: (s) => s.startsWith("BINANCE:"),
      getCandles: vi.fn(async () => [candle(60)]),
    });
    const tv = fakeProvider("tradingview", { getCandles: vi.fn(async () => [candle(60)]) });
    const md = createCompositeMarketData([binance, tv]);
    await md.getCandles(req({ symbol: "NASDAQ:AAPL" }));
    expect(binance.getCandles).not.toHaveBeenCalled();
    await md.getCandles(req({ symbol: "BINANCE:BTCUSDT" }));
    expect(binance.getCandles).toHaveBeenCalledTimes(1);
  });

  it("treats an empty scroll-back window as an answer, not a failure", async () => {
    const a = fakeProvider("a", { getCandles: vi.fn(async () => []) });
    const b = fakeProvider("b", { getCandles: vi.fn(async () => [candle(60)]) });
    const md = createCompositeMarketData([a, b]);
    expect(await md.getCandles(req({ fromMs: 0, toMs: 60_000, limit: undefined }))).toEqual([]);
    expect(b.getCandles).not.toHaveBeenCalled();
    // Without a window, empty means "try someone else".
    expect(await md.getCandles(req())).toHaveLength(1);
  });

  it("throws with every provider's reason when all fail", async () => {
    const md = createCompositeMarketData([
      fakeProvider("a", { getCandles: async () => Promise.reject(new ProviderError("a", "down", 502)) }),
      fakeProvider("b", { getCandles: async () => Promise.reject(new ProviderError("b", "unknown symbol", 404)) }),
    ]);
    await expect(md.getCandles(req())).rejects.toThrow(/a: down.*b: unknown symbol/);
  });

  it("merges search results, dedupes by id and keeps going when a provider fails", async () => {
    const md = createCompositeMarketData([
      fakeProvider("yahoo", {
        search: async () => Promise.reject(new ProviderError("yahoo", "HTTP 429", 429)),
      }),
      fakeProvider("tradingview", {
        search: async () => [
          { id: "NASDAQ:AAPL", symbol: "AAPL", exchange: "NASDAQ", description: "Apple", type: "stock", provider: "tradingview" },
          { id: "CRYPTO:APPLEUSD", symbol: "APPLEUSD", exchange: "CRYPTO", description: "AppleSwap", type: "spot", provider: "tradingview" },
        ],
      }),
      fakeProvider("other", {
        search: async () => [
          { id: "nasdaq:aapl", symbol: "AAPL", exchange: "NASDAQ", description: "dup", type: "stock", provider: "other" },
        ],
      }),
    ]);
    const { results, errors } = await md.searchSymbols("aapl");
    expect(results.map((r) => r.id)).toEqual(["NASDAQ:AAPL", "CRYPTO:APPLEUSD"]);
    expect(errors).toEqual(["yahoo: HTTP 429"]);
  });

  it("resolves once, publishes the symbol and lists it", async () => {
    const resolve = vi.fn(async (s: string) => makeSymbol({ id: s, description: "Apple", type: "stock", tickSize: 0.01 }));
    const md = createCompositeMarketData([fakeProvider("tradingview", { resolve })]);
    const seen: string[] = [];
    md.onResolved((s) => seen.push(s.name));
    const changed = vi.fn();
    md.onSymbolsChange!(changed);

    const [a, b] = await Promise.all([md.resolveSymbol("NASDAQ:AAPL"), md.resolveSymbol("NASDAQ:AAPL")]);
    expect(a).toBe(b);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["NASDAQ:AAPL"]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect((await md.getSymbols()).map((s) => s.name)).toEqual(["NASDAQ:AAPL"]);
    expect(a?.category).toBe("STOCK");
  });

  it("streams each symbol from the provider that serves it and forwards ticks", async () => {
    const interest: Record<string, string[]> = {};
    const make = (id: string, handles: (s: string) => boolean) =>
      fakeProvider(id, {
        handles,
        setInterest: (ids, emit) => {
          interest[id] = ids;
          for (const s of ids) emit({ symbol: s, bid: 1, ask: 2, timestamp: 0 });
        },
      });
    const md = createCompositeMarketData([
      make("binance", (s) => s.startsWith("BINANCE:")),
      make("tradingview", () => true),
    ]);
    const ticks: string[] = [];
    md.subscribe((e) => {
      if (e.type === "tick") ticks.push(e.symbol);
    });
    md.setSymbolInterest!(["BINANCE:BTCUSDT", "NASDAQ:AAPL"]);
    expect(interest).toEqual({ binance: ["BINANCE:BTCUSDT"], tradingview: ["NASDAQ:AAPL"] });
    expect(ticks.sort()).toEqual(["BINANCE:BTCUSDT", "NASDAQ:AAPL"]);
    // The last streamed price primes getQuote without a request.
    expect(await md.getQuote!("NASDAQ:AAPL")).toMatchObject({ bid: 1, ask: 2 });
  });

  it("forwards a tick whose last price moved even when the book did not", async () => {
    // fix/live-candle: the relay's quote session prints lp inside the
    // spread without moving bid/ask, so two ticks can share a timestamp
    // and a book and still be different prices. The composite's duplicate
    // guard must compare `last` too, or the candle never sees the move.
    const md = createCompositeMarketData([
      fakeProvider("tradingview", {
        handles: () => true,
        setInterest: (ids, emit) => {
          for (const s of ids) {
            emit({ symbol: s, bid: 1, ask: 2, timestamp: 1000, last: 1.5 });
            emit({ symbol: s, bid: 1, ask: 2, timestamp: 1000, last: 1.6 });
            emit({ symbol: s, bid: 1, ask: 2, timestamp: 1000, last: 1.6 });
          }
        },
      }),
    ]);
    const ticks: Array<{ last?: number }> = [];
    md.subscribe((e) => {
      if (e.type === "tick") ticks.push(e);
    });
    md.setSymbolInterest!(["FX:EURUSD"]);
    expect(ticks).toHaveLength(2);
    expect(ticks.map((t) => t.last)).toEqual([1.5, 1.6]);
  });
});

describe("binance provider", () => {
  const kline = (tSec: number) => [tSec * 1000, "1", "2", "0.5", "1.5", "10"];

  it("pages backwards past Binance's 1000-bar cap", async () => {
    const calls: URL[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      calls.push(url);
      const limit = Number(url.searchParams.get("limit"));
      const end = url.searchParams.get("endTime");
      const newest = end ? Math.floor((Number(end) + 1) / 1000) - 60 : 1_000_000 * 60;
      const rows = Array.from({ length: limit }, (_, i) => kline(newest - (limit - 1 - i) * 60));
      return new Response(JSON.stringify(rows));
    }) as unknown as typeof fetch;
    const p = createBinanceProvider({ fetchImpl });
    const rows = await p.getCandles({ symbol: "BINANCE:BTCUSDT", timeframe: "1m", limit: 1500 });
    expect(rows).toHaveLength(1500);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.searchParams.get("limit")).toBe("500");
    expect(rows[0]!.time).toBeLessThan(rows[1]!.time);
  });

  it("pages to TradeX's 10,000-candle deep history", async () => {
    // TradeX's HISTORY is 10,000 candles; our MAX_PAGES was 5 (5,000).
    // Phase 4 (TradeX extras): the cap is 10 pages × 1,000.
    const calls: URL[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      calls.push(url);
      const limit = Number(url.searchParams.get("limit"));
      const end = url.searchParams.get("endTime");
      const newest = end ? Math.floor((Number(end) + 1) / 1000) - 60 : 1_000_000 * 60;
      const rows = Array.from({ length: limit }, (_, i) => kline(newest - (limit - 1 - i) * 60));
      return new Response(JSON.stringify(rows));
    }) as unknown as typeof fetch;
    const p = createBinanceProvider({ fetchImpl });
    const rows = await p.getCandles({ symbol: "BINANCE:BTCUSDT", timeframe: "1m", limit: 10000 });
    expect(rows).toHaveLength(10000);
    expect(calls).toHaveLength(10);
    expect(rows[0]!.time).toBeLessThan(rows[1]!.time);
  });

  it("turns HTTP errors into provider errors with the status", async () => {
    const fetchImpl = (async () => new Response("", { status: 451 })) as unknown as typeof fetch;
    const p = createBinanceProvider({ fetchImpl });
    await expect(p.getCandles({ symbol: "BINANCE:BTCUSDT", timeframe: "1h", limit: 5 })).rejects.toMatchObject({
      provider: "binance",
      status: 451,
    });
  });
});

describe("yahoo provider", () => {
  const chart = (timestamps: number[], close: number[]) => ({
    chart: {
      result: [
        {
          meta: { symbol: "AAPL", regularMarketPrice: 105, chartPreviousClose: 100, priceHint: 2, instrumentType: "EQUITY", longName: "Apple Inc." },
          timestamp: timestamps,
          indicators: { quote: [{ open: close, high: close, low: close, close, volume: close.map(() => 1) }] },
        },
      ],
      error: null,
    },
  });

  it("builds 4h from Yahoo's 1h bars and skips null padding", async () => {
    const h = 3600;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://x");
      expect(url.pathname).toBe("/api/market/yahoo/chart");
      expect(url.searchParams.get("symbol")).toBe("AAPL");
      expect(url.searchParams.get("interval")).toBe("60m");
      const body = chart([0, h, 2 * h, 4 * h], [1, 2, 3, 4]);
      (body.chart.result[0]!.indicators.quote[0]!.close as (number | null)[])[2] = null;
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
    const p = createYahooProvider({ fetchImpl });
    const rows = await candlesFrom(p, { symbol: "NASDAQ:AAPL", timeframe: "4h", limit: 10 });
    expect(rows.map((r) => [r.time, r.close])).toEqual([
      [0, 2],
      [4 * h, 4],
    ]);
  });

  it("reports the day change against the previous close", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify(chart([], [])))) as unknown as typeof fetch;
    const stats = await createYahooProvider({ fetchImpl }).getStats("NASDAQ:AAPL");
    expect(stats).toMatchObject({ last: 105, change: 5, changePct: 5, prevClose: 100, provider: "yahoo" });
  });

  it("passes a bridge 429 through as a ProviderError so the composite can fall back", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: "Yahoo HTTP 429: Too Many Requests", status: 429 }), { status: 429 })) as unknown as typeof fetch;
    await expect(createYahooProvider({ fetchImpl }).getStats("NASDAQ:AAPL")).rejects.toMatchObject({
      status: 429,
      message: "yahoo: Yahoo HTTP 429: Too Many Requests",
    });
  });
});

describe("canServeTimeframe", () => {
  // The default live providers' native intervals, as the "Change interval"
  // box asks about them.
  const yahooLike = fakeProvider("yahoo", {
    timeframes: ["1m", "2m", "5m", "15m", "30m", "1h", "1d", "1w", "1M", "3M"],
  });
  const tvLike = fakeProvider("tradingview", {
    timeframes: ["1m", "3m", "5m", "15m", "30m", "45m", "1h", "2h", "3h", "4h", "1d", "1w", "1M", "3M", "6M", "12M"],
  });

  it("serves every interval the user asked for, built from finer bars", () => {
    const md = createCompositeMarketData([yahooLike, tvLike]);
    for (const tf of ["67m", "90m", "2d", "5d", "2w", "3w", "4w", "2M", "45m", "3h", "12M", "7m"]) {
      expect(md.canServeTimeframe("FX:EURUSD", tf)).toBe(true);
    }
  });

  it("says no when no provider that handles the symbol can build it", () => {
    const daysOnly = fakeProvider("days-only", { timeframes: ["1d"] });
    const md = createCompositeMarketData([daysOnly]);
    expect(md.canServeTimeframe("NASDAQ:AAPL", "45m")).toBe(false);
    expect(md.canServeTimeframe("NASDAQ:AAPL", "7m")).toBe(false);
    expect(md.canServeTimeframe("NASDAQ:AAPL", "2d")).toBe(true);
    // Months build from 1d when no month interval is native.
    expect(md.canServeTimeframe("NASDAQ:AAPL", "2M")).toBe(true);
  });

  it("only asks providers that can handle the symbol", () => {
    const binance = fakeProvider("binance", {
      handles: (s) => s.startsWith("BINANCE:"),
      timeframes: ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w", "1M"],
    });
    const daysOnly = fakeProvider("days-only", { timeframes: ["1d"] });
    const md = createCompositeMarketData([binance, daysOnly]);
    // Binance builds 45m from its 15m bars.
    expect(md.canServeTimeframe("BINANCE:BTCUSDT", "45m")).toBe(true);
    // A stock only days-only can handle cannot build 45m from days.
    expect(md.canServeTimeframe("NASDAQ:AAPL", "45m")).toBe(false);
  });
});

// ── Candle cancellation (Phase 6 issue 3) ─────────────────────
// Switching symbol or timeframe must abort the in-flight history fetch
// for the previous instrument — never show the old instrument's candles,
// never waste the fetch. The latest load wins; an aborted load never
// delivers its bars, and the next load still completes normally.

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("candle cancellation", () => {
  /**
   * A provider that hangs for `hangSymbol` until its signal fires, and
   * answers every other symbol at once. `seen` records every request's
   * signal so the test can assert which loads were aborted.
   */
  function hangingProvider(
    id: string,
    hangSymbol: string,
    seen: Array<{ symbol: string; timeframe: string; signal: AbortSignal | undefined }>,
  ): MarketProvider {
    return fakeProvider(id, {
      getCandles: vi.fn(async (req: CandleRequest) => {
        seen.push({ symbol: req.symbol, timeframe: req.timeframe, signal: req.signal });
        if (req.symbol === hangSymbol) {
          await new Promise<void>((_, reject) => {
            if (req.signal?.aborted) reject(abortError(req.signal));
            else req.signal?.addEventListener("abort", () => reject(abortError(req.signal)), { once: true });
          });
        }
        return [candle(60, req.symbol === hangSymbol ? 1 : 2)];
      }),
    });
  }

  it("(a) switching symbol aborts the previous fetch", async () => {
    const seen: Array<{ symbol: string; timeframe: string; signal: AbortSignal | undefined }> = [];
    const md = createCompositeMarketData([hangingProvider("slow", "FX:EURUSD", seen)]);
    const firstSettled = md.getCandles(req({ symbol: "FX:EURUSD" })).then(
      () => "resolved",
      (e) => (e as Error).name,
    );
    await flush();
    await flush();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.signal?.aborted).toBe(false);

    const rows = await md.getCandles(req({ symbol: "FX:GBPUSD" }));
    expect(rows).toEqual([candle(60, 2)]);
    expect(seen[0]!.signal?.aborted).toBe(true);
    expect(await firstSettled).toBe("AbortError");
  });

  it("(b) switching timeframe aborts the previous fetch", async () => {
    const seen: Array<{ symbol: string; timeframe: string; signal: AbortSignal | undefined }> = [];
    const slow = fakeProvider("slow", {
      getCandles: vi.fn(async (r: CandleRequest) => {
        seen.push({ symbol: r.symbol, timeframe: r.timeframe, signal: r.signal });
        if (r.timeframe === "1h") {
          await new Promise<void>((_, reject) => {
            if (r.signal?.aborted) reject(abortError(r.signal));
            else r.signal?.addEventListener("abort", () => reject(abortError(r.signal)), { once: true });
          });
        }
        return [candle(60, r.timeframe === "1h" ? 1 : 2)];
      }),
    });
    const md = createCompositeMarketData([slow]);
    const firstSettled = md.getCandles(req({ symbol: "FX:EURUSD", timeframe: "1h" })).then(
      () => "resolved",
      (e) => (e as Error).name,
    );
    await flush();
    await flush();
    expect(seen).toHaveLength(1);

    const rows = await md.getCandles(req({ symbol: "FX:EURUSD", timeframe: "5m" }));
    expect(rows).toEqual([candle(60, 2)]);
    expect(seen[0]!.signal?.aborted).toBe(true);
    expect(await firstSettled).toBe("AbortError");
  });

  it("(c) an aborted fetch never delivers its bars, even when the provider ignores the signal", async () => {
    const seen: Array<{ symbol: string; signal: AbortSignal | undefined }> = [];
    const stubborn = fakeProvider("stubborn", {
      getCandles: vi.fn(async (r: CandleRequest) => {
        seen.push({ symbol: r.symbol, signal: r.signal });
        if (r.symbol === "FX:EURUSD") {
          // Deliberately ignores the signal and resolves late with stale bars.
          await new Promise((resolve) => setTimeout(resolve, 20));
          return [candle(60, 111)];
        }
        return [candle(60, 222)];
      }),
    });
    const md = createCompositeMarketData([stubborn]);
    const firstSettled = md.getCandles(req({ symbol: "FX:EURUSD" })).then(
      () => "resolved",
      (e) => (e as Error).name,
    );
    await flush();
    await flush();

    const rows = await md.getCandles(req({ symbol: "FX:GBPUSD" }));
    expect(rows).toEqual([candle(60, 222)]);
    expect(await firstSettled).toBe("AbortError");
    // The stale load never marked itself as the serving provider, and its
    // late bars never surface even after its fetch finally resolves.
    expect(md.getActiveProvider("FX:EURUSD")).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.find((s) => s.symbol === "FX:EURUSD")!.signal?.aborted).toBe(true);
    expect(md.getActiveProvider("FX:GBPUSD")).toBe("stubborn");
  });

  it("(d) the next load completes normally after an abort — the slot is not stuck", async () => {
    const seen: Array<{ symbol: string; signal: AbortSignal | undefined }> = [];
    let eurCalls = 0;
    const slow = fakeProvider("slow", {
      getCandles: vi.fn(async (r: CandleRequest) => {
        seen.push({ symbol: r.symbol, signal: r.signal });
        // Hang only the FIRST EURUSD load; a fresh EURUSD load afterwards
        // must work — the aborted slot must not poison later loads.
        if (r.symbol === "FX:EURUSD" && ++eurCalls === 1) {
          await new Promise<void>((_, reject) => {
            if (r.signal?.aborted) reject(abortError(r.signal));
            else r.signal?.addEventListener("abort", () => reject(abortError(r.signal)), { once: true });
          });
        }
        return [candle(60, r.symbol === "FX:EURUSD" ? 1 : 2)];
      }),
    });
    const md = createCompositeMarketData([slow]);
    const firstSettled = md.getCandles(req({ symbol: "FX:EURUSD" })).then(
      () => "resolved",
      (e) => (e as Error).name,
    );
    await flush();
    await flush();
    await md.getCandles(req({ symbol: "FX:GBPUSD" }));
    expect(await firstSettled).toBe("AbortError");

    const rows = await md.getCandles(req({ symbol: "FX:EURUSD" }));
    expect(rows).toEqual([candle(60, 1)]);
    expect(seen).toHaveLength(3);
    expect(seen[2]!.signal?.aborted).toBe(false);
  });

  it("an abort never fails over to the next provider", async () => {
    const seen: Array<{ symbol: string; timeframe: string; signal: AbortSignal | undefined }> = [];
    const slow = hangingProvider("slow", "FX:EURUSD", seen);
    const fast = fakeProvider("fast", {
      getCandles: vi.fn(async () => [candle(60, 9)]),
    });
    const md = createCompositeMarketData([slow, fast]);
    const firstSettled = md.getCandles(req({ symbol: "FX:EURUSD" })).then(
      () => "resolved",
      (e) => (e as Error).name,
    );
    await flush();
    await flush();
    await md.getCandles(req({ symbol: "FX:GBPUSD" }));
    expect(await firstSettled).toBe("AbortError");
    // The aborted EURUSD load stopped instead of falling through to "fast".
    expect(fast.getCandles).not.toHaveBeenCalled();
  });

  it("a scroll-back load never aborts the primary load, but a switch aborts both", async () => {
    const seen: Array<{ symbol: string; timeframe: string; signal: AbortSignal | undefined }> = [];
    const slow = fakeProvider("slow", {
      getCandles: vi.fn(async (r: CandleRequest) => {
        seen.push({ symbol: r.symbol, timeframe: r.timeframe, signal: r.signal });
        if (r.symbol === "FX:EURUSD") {
          await new Promise<void>((_, reject) => {
            if (r.signal?.aborted) reject(abortError(r.signal));
            else r.signal?.addEventListener("abort", () => reject(abortError(r.signal)), { once: true });
          });
        }
        return [candle(60, 2)];
      }),
    });
    const md = createCompositeMarketData([slow]);
    const primarySettled = md.getCandles(req({ symbol: "FX:EURUSD" })).then(
      () => "resolved",
      (e) => (e as Error).name,
    );
    await flush();
    await flush();
    const scrollSettled = md
      .getCandles(req({ symbol: "FX:EURUSD", fromMs: 0, toMs: 60_000, limit: undefined }))
      .then(
        () => "resolved",
        (e) => (e as Error).name,
      );
    await flush();
    await flush();
    // The scroll-back started alongside the primary without killing it.
    expect(seen).toHaveLength(2);
    expect(seen[0]!.signal?.aborted).toBe(false);
    expect(seen[1]!.signal?.aborted).toBe(false);

    await md.getCandles(req({ symbol: "FX:GBPUSD" }));
    expect(seen[0]!.signal?.aborted).toBe(true);
    expect(seen[1]!.signal?.aborted).toBe(true);
    expect(await primarySettled).toBe("AbortError");
    expect(await scrollSettled).toBe("AbortError");
  });

  it("a caller-passed signal aborts the load too", async () => {
    const slow = fakeProvider("slow", {
      getCandles: vi.fn(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        return [candle(60, 1)];
      }),
    });
    const md = createCompositeMarketData([slow]);
    const controller = new AbortController();
    const settled = md.getCandles(req({ symbol: "FX:EURUSD", signal: controller.signal })).then(
      () => "resolved",
      (e) => (e as Error).name,
    );
    await flush();
    controller.abort();
    expect(await settled).toBe("AbortError");
  });
});


describe("market stream integrity", () => {
  it("rejects malformed, older and unsubscribed ticks", () => {
    let push: ((tick: { symbol: string; bid: number; ask: number; timestamp: number }) => void) | undefined;
    const provider = fakeProvider("test", { setInterest: (_ids, callback) => { push = callback; } });
    const md = createCompositeMarketData([provider]);
    const received: unknown[] = [];
    const unsub = md.subscribe((event) => received.push(event));
    md.setSymbolInterest!(["FX:EURUSD"]);
    push?.({ symbol: "FX:EURUSD", bid: 1.1, ask: 1.2, timestamp: 2000 });
    push?.({ symbol: "FX:EURUSD", bid: 1.0, ask: 1.1, timestamp: 1000 });
    push?.({ symbol: "FX:EURUSD", bid: 2, ask: 1, timestamp: 3000 });
    push?.({ symbol: "FX:GBPUSD", bid: 1, ask: 2, timestamp: 3000 });
    expect(received).toHaveLength(1);
    md.disconnect?.();
    unsub();
  });
});


describe("hybrid market routing", () => {
  it("coalesces identical history loads without cancelling independent charts", async () => {
    const getCandles = vi.fn(async (r: CandleRequest) => [candle(60, r.symbol === "FX:EURUSD" ? 1 : 2)]);
    const md = createCompositeMarketData([fakeProvider("deriv", { getCandles })], { hybrid: true });
    const a = req({ symbol: "FX:EURUSD" });
    const b = req({ symbol: "FX:GBPUSD" });
    const [first, second, other] = await Promise.all([md.getCandles(a), md.getCandles(a), md.getCandles(b)]);
    expect(first).toEqual(second);
    expect(other).toEqual([candle(60, 2)]);
    expect(getCandles).toHaveBeenCalledTimes(2);
    expect(await md.getCandles(a)).toEqual(first);
    expect(getCandles).toHaveBeenCalledTimes(2);
  });

  it("does not silently substitute a disabled explicitly selected venue", async () => {
    // An explicit provider prefix is a venue pick: "tvrelay" is a known
    // provider id, but no relay provider is registered in this composite,
    // so a TVRELAY: symbol must come back empty — Deriv must not silently
    // substitute its own price for it. Any explicit provider prefix is
    // a venue pick, registered or not.
    const getCandles = vi.fn(async () => [candle(60)]);
    const md = createCompositeMarketData([fakeProvider("deriv", { getCandles })], { hybrid: true });
    expect(await md.getCandles(req({ symbol: "TVRELAY:BTCUSDT" }))).toEqual([]);
    expect(getCandles).not.toHaveBeenCalled();
  });

  it("does not mix a second venue into historical scrollback", async () => {
    const a = fakeProvider("deriv", { getCandles: vi.fn(async (r: CandleRequest) => r.toMs == null ? [candle(60)] : Promise.reject(new Error("history unavailable"))) });
    const b = fakeProvider("bybit", { getCandles: vi.fn(async () => [candle(30, 9)]) });
    const md = createCompositeMarketData([a, b], { hybrid: true });
    await md.getCandles(req({ symbol: "FX:EURUSD" }));
    await expect(md.getCandles(req({ symbol: "FX:EURUSD", toMs: 60_000 }))).rejects.toThrow("history unavailable");
    expect(b.getCandles).not.toHaveBeenCalled();
    expect(md.getActiveProvider("FX:EURUSD")).toBe("deriv");
  });

  it("keeps the first successful source pinned on subsequent primary loads", async () => {
    let unavailable = false;
    const a = fakeProvider("deriv", { getCandles: vi.fn(async () => {
      if (unavailable) throw new Error("venue offline");
      return [candle(60)];
    }) });
    const b = fakeProvider("bybit", { getCandles: vi.fn(async () => [candle(60, 9)]) });
    const md = createCompositeMarketData([a, b], { hybrid: true });
    await md.getCandles(req({ symbol: "FX:EURUSD" }));
    unavailable = true;
    await expect(md.getCandles(req({ symbol: "FX:EURUSD", limit: 20 }))).rejects.toThrow("venue offline");
    expect(b.getCandles).not.toHaveBeenCalled();
    expect(md.getActiveProvider("FX:EURUSD")).toBe("deriv");
  });

  it("keeps metadata and interval capability on the history venue", async () => {
    const symbol = "FX:EURUSD";
    const first = fakeProvider("deriv", {
      timeframes: ["5m"],
      resolve: async () => makeSymbol({ id: symbol, tickSize: 0.01 }),
    });
    const second = fakeProvider("yahoo", {
      timeframes: ["1h"],
      getCandles: async () => [candle(60)],
      resolve: async () => makeSymbol({ id: "YAHOO:EURUSD=X", tickSize: 0.001 }),
    });
    const md = createCompositeMarketData([first, second], { hybrid: true });

    expect((await md.resolveSymbol(symbol))?.tickSize).toBe(0.01);
    await md.getCandles(req({ symbol }));
    expect(md.getActiveProvider(symbol)).toBe("yahoo");
    expect(await md.resolveSymbol(symbol)).toMatchObject({ id: "YAHOO:EURUSD=X", name: symbol, tickSize: 0.001 });
    expect(md.canServeTimeframe(symbol, "5m")).toBe(false);
  });

  it("drops in-flight statistics from a venue that did not supply history", async () => {
    const symbol = "FX:EURUSD";
    const first = fakeProvider("deriv", {
      getStats: () => new Promise((resolve) => {
        complete = () => resolve({ symbol, last: 1.2, change: 0, changePct: 0, provider: "deriv" });
      }),
    });
    const second = fakeProvider("yahoo", { getCandles: async () => [candle(60)] });
    const md = createCompositeMarketData([first, second], { hybrid: true });
    let complete!: () => void;
    const stats = md.getQuoteStats(symbol);
    await md.getCandles(req({ symbol }));
    complete();
    expect(await stats).toBeNull();
  });

  it("keeps instrument freshness separate from overall connectivity", () => {
    let emit!: (tick: LiveTick) => void;
    const md = createCompositeMarketData([fakeProvider("deriv", {
      setInterest: (_, callback) => { emit = callback; },
    })], { hybrid: true });
    md.setSymbolInterest?.(["FX:EURUSD", "FX:GBPUSD"]);
    emit({ symbol: "FX:EURUSD", bid: 1.1, ask: 1.2, timestamp: Date.now() });

    expect(md.getConnectionState?.()).toBe("connected");
    expect(md.hasFreshQuote("FX:EURUSD")).toBe(true);
    expect(md.hasFreshQuote("FX:GBPUSD")).toBe(false);
    md.disconnect?.();
    expect(md.hasFreshQuote("FX:EURUSD")).toBe(false);
  });

  it("does not represent historical stats as a fresh executable quote", async () => {
    const provider = fakeProvider("deriv", { getStats: vi.fn(async () => ({ symbol: "FX:EURUSD", last: 1.2, change: 0, changePct: 0, provider: "deriv" })) });
    const md = createCompositeMarketData([provider], { hybrid: true });
    expect(await md.getQuote!("FX:EURUSD")).toBeNull();
    expect(provider.getStats).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([md.getQuoteStats("FX:EURUSD"), md.getQuoteStats("FX:EURUSD")]);
    expect(a).toEqual(b);
    expect(provider.getStats).toHaveBeenCalledTimes(1);
  });
});

describe("aggregation shortfall (issue #18 D4)", () => {
  // A Deriv-like provider: Deriv's native intervals, answering at most
  // 10,000 base bars per history request (the fixture's own cap), from bars
  // starting at the epoch so the bucket arithmetic is exact. The real
  // Deriv per-load budget is 32,000 base bars (48 pages × 1,000).
  const SEC: Record<string, number> = {
    "1m": 60,
    "5m": 300,
    "15m": 900,
    "30m": 1800,
    "1h": 3600,
    "4h": 14400,
    "1d": 86400,
  };
  const cappedDeriv = fakeProvider("deriv", {
    timeframes: ["1m", "5m", "15m", "30m", "1h", "4h", "1d"],
    getCandles: async (r) => {
      const sec = SEC[r.timeframe] ?? 60;
      const n = Math.min(r.limit ?? 10_000, 10_000);
      return Array.from({ length: n }, (_, i) => candle(i * sec, 100 + i));
    },
  });

  it("reports a prime-minute interval's truncated window instead of silently shorting it", async () => {
    // 67m needs (5,000 + 1) × 67 = 335,067 1m bars for the full window;
    // Deriv answers 10,000, which aggregate to 153 day-anchored 67m bars.
    const { candles, shortfall } = await candlesFromMeta(cappedDeriv, {
      symbol: "FX:EURUSD",
      timeframe: "67m",
      limit: 5000,
    });
    expect(candles).toHaveLength(153);
    expect(shortfall).toMatchObject({
      provider: "deriv",
      timeframe: "67m",
      requested: 5000,
      loaded: 153,
      baseTimeframe: "1m",
      baseRequested: 335_067,
      baseLoaded: 10_000,
      baseLimit: 32_000,
    });
  });

  it("reports the same truncation for a non-prime interval that still overflows the cap", async () => {
    // 45m needs (5,000 + 1) × 3 = 15,003 15m bars; Deriv answers 10,000.
    const { candles, shortfall } = await candlesFromMeta(cappedDeriv, {
      symbol: "FX:EURUSD",
      timeframe: "45m",
      limit: 5000,
    });
    expect(candles).toHaveLength(3334);
    expect(shortfall).toMatchObject({
      provider: "deriv",
      timeframe: "45m",
      requested: 5000,
      loaded: 3334,
      baseTimeframe: "15m",
      baseRequested: 15_003,
      baseLoaded: 10_000,
      baseLimit: 32_000,
    });
  });

  it("reports no shortfall when the window fits inside the cap", async () => {
    const { candles, shortfall } = await candlesFromMeta(cappedDeriv, {
      symbol: "FX:EURUSD",
      timeframe: "67m",
      limit: 100,
    });
    expect(candles).toHaveLength(100);
    expect(shortfall).toBeNull();
  });

  it("reports a native shortfall when Deriv returns fewer bars than requested (D12)", async () => {
    // The "Only 260 of 2,000 requested 1d bars loaded" case: a native
    // load used to report no shortfall at all, so no banner appeared.
    const shortDeriv = fakeProvider("deriv", {
      timeframes: ["1m", "5m", "15m", "30m", "1h", "4h", "1d"],
      getCandles: async () => Array.from({ length: 260 }, (_, i) => candle(i * 86400, 100 + i)),
    });
    const { candles, shortfall } = await candlesFromMeta(shortDeriv, {
      symbol: "FX:EURUSD",
      timeframe: "1d",
      limit: 2000,
    });
    expect(candles).toHaveLength(260);
    expect(shortfall).toMatchObject({
      provider: "deriv",
      timeframe: "1d",
      requested: 2000,
      loaded: 260,
      baseTimeframe: "1d",
      baseRequested: 2000,
      baseLoaded: 260,
    });
    // A windowed load (from/to) is a range request, not a count request:
    // no shortfall is computed for it.
    const windowed = await candlesFromMeta(shortDeriv, {
      symbol: "FX:EURUSD",
      timeframe: "1d",
      limit: 2000,
      fromMs: 0,
      toMs: 260 * 86400_000,
    });
    expect(windowed.shortfall).toBeNull();
  });

  it("carries the provider walk into a native shortfall (stop reason, coverage, pages)", async () => {
    // Part C: the 260-of-2000 diagnostic needs more than counts — why the
    // walk stopped, which dates are actually covered, and how many pages
    // were tried. A provider that reports its walk supplies them; one that
    // does not leaves the reason "unknown" instead of an invented one.
    const DAY = 86400;
    const newest = 1760000000;
    const walkingDeriv = fakeProvider("deriv", {
      timeframes: ["1m", "5m", "15m", "30m", "1h", "4h", "1d"],
      getCandles: async () => Array.from({ length: 260 }, (_, i) => candle((newest - 259 * DAY + i * DAY), 100 + i)),
    });
    // fakeProvider only picks known fields, so the walk is attached here.
    walkingDeriv.lastHistoryWalk = () => ({ stopReason: "ended-empty-page", pagesTried: 5 });
    const { candles, shortfall } = await candlesFromMeta(walkingDeriv, {
      symbol: "FX:EURUSD",
      timeframe: "1d",
      limit: 2000,
    });
    expect(candles).toHaveLength(260);
    expect(shortfall).toMatchObject({
      provider: "deriv",
      requested: 2000,
      loaded: 260,
      stopReason: "ended-empty-page",
      pagesTried: 5,
      retryPossible: false,
    });
    expect(shortfall?.oldestLoaded).toBe((newest - 259 * DAY) * 1000);
    expect(shortfall?.newestLoaded).toBe(newest * 1000);
  });

  it("marks a deadline stop as retryable and an unknown walk as unknown", async () => {
    const deadlineDeriv = fakeProvider("deriv", {
      timeframes: ["1m", "5m", "15m", "30m", "1h", "4h", "1d"],
      getCandles: async () => Array.from({ length: 1000 }, (_, i) => candle(i * 86400, 100 + i)),
    });
    deadlineDeriv.lastHistoryWalk = () => ({ stopReason: "ended-deadline", pagesTried: 3, budgetMs: 23_000 });
    const { shortfall } = await candlesFromMeta(deadlineDeriv, {
      symbol: "FX:EURUSD",
      timeframe: "1d",
      limit: 2000,
    });
    expect(shortfall).toMatchObject({
      stopReason: "ended-deadline",
      retryPossible: true,
    });
    expect(shortfall?.budgetMs).toBe(23_000);
    const silentDeriv = fakeProvider("deriv", {
      timeframes: ["1m", "5m", "15m", "30m", "1h", "4h", "1d"],
      getCandles: async () => Array.from({ length: 260 }, (_, i) => candle(i * 86400, 100 + i)),
    });
    const silent = await candlesFromMeta(silentDeriv, {
      symbol: "FX:EURUSD",
      timeframe: "1d",
      limit: 2000,
    });
    expect(silent.shortfall?.stopReason).toBe("unknown");
    expect(silent.shortfall?.retryPossible).toBeUndefined();
  });

  it("records a cached shortfall, so a cache hit never clears the warning", async () => {
    // Part C: the shortfall is recorded from the winning page itself, not
    // from a loader ref — a cached hit never calls the loader, so the old
    // ref-based recording silently dropped it on the second load.
    const shortDeriv = fakeProvider("deriv", {
      timeframes: ["1m", "5m", "15m", "30m", "1h", "4h", "1d"],
      getCandles: async () => Array.from({ length: 260 }, (_, i) => candle(i * 86400, 100 + i)),
    });
    const md = createCompositeMarketData([shortDeriv], { hybrid: true });
    const rows = await md.getCandles({ symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 });
    expect(rows).toHaveLength(260);
    expect(md.getHistoryShortfall("FX:EURUSD", "1d", 2000)).toMatchObject({ loaded: 260 });
    const again = await md.getCandles({ symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 });
    expect(again).toHaveLength(260);
    expect(md.getHistoryShortfall("FX:EURUSD", "1d", 2000)).toMatchObject({ loaded: 260 });
  });

  it("exposes the shortfall on the composite, and clears it when a load is complete", async () => {
    const md = createCompositeMarketData([cappedDeriv]);
    expect(md.getHistoryShortfall("FX:EURUSD", "67m", 5000)).toBeNull();
    const rows = await md.getCandles({ symbol: "FX:EURUSD", timeframe: "67m", limit: 5000 });
    expect(rows).toHaveLength(153);
    expect(md.getHistoryShortfall("FX:EURUSD", "67m", 5000)).toMatchObject({
      requested: 5000,
      loaded: 153,
      baseLoaded: 10_000,
    });
    // A complete load for another key clears only that key.
    await md.getCandles({ symbol: "FX:EURUSD", timeframe: "67m", limit: 100 });
    expect(md.getHistoryShortfall("FX:EURUSD", "67m", 100)).toBeNull();
    expect(md.getHistoryShortfall("FX:EURUSD", "67m", 5000)).toMatchObject({ loaded: 153 });
  });
});

describe("quote honesty (issue #17)", () => {
  it("drops a tick older than 60 s even when the provider calls it fresh", () => {
    let push: ((tick: LiveTick) => void) | undefined;
    const provider = fakeProvider("deriv", { setInterest: (_ids, callback) => { push = callback; } });
    const md = createCompositeMarketData([provider], { hybrid: true });
    const received: unknown[] = [];
    const unsub = md.subscribe((event) => received.push(event));
    md.setSymbolInterest!(["FX:EURUSD"]);
    push?.({ symbol: "FX:EURUSD", bid: 1.1, ask: 1.2, timestamp: Date.now() - 120_000 });
    expect(received).toHaveLength(0);
    push?.({ symbol: "FX:EURUSD", bid: 1.1, ask: 1.2, timestamp: Date.now() - 30_000 });
    expect(received).toHaveLength(1);
    md.disconnect?.();
    unsub();
  });

  it("non-hybrid getQuote never stamps a stats price with Date.now()", async () => {
    const fixed = Date.parse("2026-11-27T14:49:34Z");
    const withTime = fakeProvider("deriv", { getStats: vi.fn(async () => ({ symbol: "FX:EURUSD", last: 1.2, change: 0, changePct: 0, provider: "deriv", asOfMs: fixed })) });
    const md = createCompositeMarketData([withTime]);
    const q = await md.getQuote!("FX:EURUSD");
    expect(q).not.toBeNull();
    expect(q!.timestamp).toBe(fixed);
    expect(q!.timestamp).not.toBe(Date.now());
    const noTime = fakeProvider("deriv", { getStats: vi.fn(async () => ({ symbol: "FX:EURUSD", last: 1.2, change: 0, changePct: 0, provider: "deriv" })) });
    const md2 = createCompositeMarketData([noTime]);
    expect(await md2.getQuote!("FX:EURUSD")).toBeNull();
  });
});


describe("atomic history page contract", () => {
  it("returns diagnostics attached to each result and never leaks them into an empty range", async () => {
    const provider = fakeProvider("deriv", { timeframes: ["1h"], getCandles: async request => request.toMs != null ? [] : [candle(60), candle(120)] });
    const md = createCompositeMarketData([provider], { hybrid: true });
    try {
      const [short, full] = await Promise.all([md.getHistoryPage(req({ limit: 10 })), md.getHistoryPage(req({ limit: 2 }))]);
      expect(short.provider).toBe("deriv");
      expect(short.shortfall).toMatchObject({requested:10,loaded:2});
      expect(full.shortfall).toBeNull();
      const range = await md.getHistoryPage(req({limit:10,toMs:60000}));
      expect(range.candles).toEqual([]);
      expect(range.shortfall).toBeNull();
      expect(short.shortfall?.requested).toBe(10);
    } finally { md.disconnect?.(); }
  });
});

describe("cancellation resource ownership",()=>{
  it("retains custom cancellation reasons and observes late upstream rejection", async()=>{
    const a=new AbortController(), b=new AbortController();
    const signal=combineSignals(a.signal,b.signal,a.signal);
    const reason=new Error("pane switched");
    b.abort(reason);
    expect(signal.reason).toBe(reason);
    await expect(raceWithSignal(Promise.reject(new Error("late failure")),signal)).rejects.toBe(reason);
  });
  it("does not fail over on custom cancellation",async()=>{
    const ctl=new AbortController();
    const reason=new Error("pane closed");
    const first=vi.fn(async()=>{ctl.abort(reason);return [];});
    const second=vi.fn(async()=>[candle(60)]);
    const md=createCompositeMarketData([fakeProvider("one",{getCandles:first}),fakeProvider("two",{getCandles:second})]);
    await expect(md.getCandles(req({signal:ctl.signal}))).rejects.toBe(reason);
    expect(second).not.toHaveBeenCalled();
  });
});
