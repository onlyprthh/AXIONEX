// Part C (drawings reconstruction): the 260-of-2,000 daily-bars shortfall.
//
// A fake Deriv socket, no live Deriv. Proves the walker no longer stops at
// the first short page, records *why* it stopped, preserves partial rows on
// errors/deadlines, rejects malformed pages, types rate limits as 429, and
// never stalls live ticks behind a slow history page.
//
// Ported from the analyst repro/simulator
// (~/workspace/drawings-recon/05-history-banner/repro-short-page.test.ts,
// sim-short-page.test.ts), rewritten for the fixed walker: the old tests
// asserted the defect (260 bars / 1 request); these assert the fix.
import { describe, expect, it } from "vitest";
import { createDerivProvider } from "../market/feeds/deriv.ts";
import { candlesFromMeta, createCompositeMarketData } from "../market/composite.ts";
import { type MarketProvider, ProviderError } from "../market/types.ts";
import { makeSymbol } from "../market/symbols.ts";
import type { Candle } from "../services/schemas.ts";

const DAY = 86400;
const NEWEST = 1760000000; // fixed newest daily-bar epoch (day-grid anchor)
const flush = () => new Promise((r) => setTimeout(r, 0));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** n daily candles ending at `newest`, oldest first (Deriv's reply order). */
function dailyPage(newest: number, n: number) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const t = newest - i * DAY;
    out.push({ epoch: t, open: "1.10", high: "1.11", low: "1.09", close: "1.105" });
  }
  return out;
}

function candle(time: number, close = 100): Candle {
  return { time, open: close - 1, high: close + 1, low: close - 2, close, volume: undefined };
}

function fakeProvider(id: string, opts: Partial<MarketProvider> = {}): MarketProvider {
  return {
    id,
    canHandle: () => true,
    search: async () => [],
    resolve: async (s) => makeSymbol({ id: s }),
    getCandles: async () => [],
    getStats: async () => null,
    setInterest: () => undefined,
    ...opts,
  };
}

/** Manual-reply socket: the test answers each ticks_history request itself. */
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

function historyReqs(ws: FakeWS) {
  return ws.sent.map((s) => JSON.parse(s)).filter((r) => r.ticks_history);
}

/** Auto-answering socket: behaves like Deriv with `oldest` as its first bar. */
class SimWS {
  static instances: SimWS[] = [];
  static oldest = NEWEST - 259 * DAY;
  /** First candles reply is short (260) even though older bars exist. */
  static shortFirstPage = false;
  static requests = 0;
  url: string;
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  sent: string[] = [];
  constructor(url: string) {
    this.url = url;
    SimWS.instances.push(this);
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
    const req = JSON.parse(data) as Record<string, unknown>;
    if (req.ticks_history == null || req.style !== "candles") return;
    SimWS.requests++;
    const count = Number(req.count ?? 1000);
    const end = req.end === "latest" || req.end == null ? NEWEST : Number(req.end);
    let t = NEWEST;
    while (t > end) t -= DAY;
    const bars: Array<{ epoch: number; open: string; high: string; low: string; close: string }> = [];
    let n = 0;
    const cap = SimWS.shortFirstPage && SimWS.requests === 1 ? 260 : count;
    while (n < cap && t >= SimWS.oldest) {
      bars.unshift({ epoch: t, open: "1.10", high: "1.11", low: "1.09", close: "1.105" });
      t -= DAY;
      n++;
    }
    queueMicrotask(() => this.receive({ req_id: req.req_id, candles: bars }));
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

/** First history page answers at once; later pages take `delayMs`. */
class DelayedWS extends SimWS {
  static delayMs = 300;
  override send(data: string): void {
    this.sent.push(data);
    const req = JSON.parse(data) as Record<string, unknown>;
    if (req.ticks_history == null || req.style !== "candles") return;
    SimWS.requests++;
    const count = Number(req.count ?? 1000);
    const end = req.end === "latest" || req.end == null ? NEWEST : Number(req.end);
    let t = NEWEST;
    while (t > end) t -= DAY;
    const bars: Array<{ epoch: number; open: string; high: string; low: string; close: string }> = [];
    let n = 0;
    while (n < count && t >= SimWS.oldest) {
      bars.unshift({ epoch: t, open: "1.10", high: "1.11", low: "1.09", close: "1.105" });
      t -= DAY;
      n++;
    }
    const reply = () => this.receive({ req_id: req.req_id, candles: bars });
    if (SimWS.requests === 1) queueMicrotask(reply);
    else setTimeout(reply, DelayedWS.delayMs);
  }
}

async function simLoad(
  opts: { oldestDays: number; shortFirstPage: boolean; budgetMs?: number },
  load: (p: ReturnType<typeof createDerivProvider>) => Promise<unknown>,
) {
  SimWS.instances = [];
  SimWS.requests = 0;
  SimWS.oldest = NEWEST - opts.oldestDays * DAY;
  SimWS.shortFirstPage = opts.shortFirstPage;
  const p = createDerivProvider({
    webSocketImpl: SimWS as unknown as typeof WebSocket,
    appId: "1089",
    ...(opts.budgetMs != null ? { historyBudgetMs: opts.budgetMs } : {}),
  });
  try {
    const promise = load(p);
    const ws = SimWS.instances[SimWS.instances.length - 1]!;
    ws.open();
    return { result: await promise, requests: SimWS.requests, provider: p };
  } finally {
    p.dispose?.();
  }
}

describe("Deriv history: short pages must not end the walk (260-of-2000)", () => {
  it("recovers the full 2000 when the first page is short but older bars exist", async () => {
    const { result, requests } = await simLoad({ oldestDays: 5000, shortFirstPage: true }, (p) =>
      p.getCandles({ symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 }));
    const rows = result as Candle[];
    expect(rows).toHaveLength(2000);
    expect(rows[0]!.time).toBe(NEWEST - 1999 * DAY);
    expect(rows.at(-1)!.time).toBe(NEWEST);
    // The old walker sent exactly 1 request and returned 260.
    expect(requests).toBeGreaterThanOrEqual(2);
  }, 15000);

  it("continues past a mid-walk short page (1000 then 260)", async () => {
    // Short first page is off; force the mid-walk short page by capping the
    // upstream at 1260 bars — page 1 full (1000), page 2 short (260), then
    // the walker must still probe for older bars before concluding.
    const { result, requests } = await simLoad({ oldestDays: 1259, shortFirstPage: false }, (p) =>
      p.getCandles({ symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 }));
    const rows = result as Candle[];
    expect(rows).toHaveLength(1260);
    expect(requests).toBeGreaterThanOrEqual(3);
  }, 15000);

  it("upstream genuinely ends at 260: returns 260 after probing, with an ended-empty-page shortfall", async () => {
    const { result, requests } = await simLoad({ oldestDays: 259, shortFirstPage: false }, (p) =>
      candlesFromMeta(p, { symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 }));
    const page = result as { candles: Candle[]; shortfall: import("../adapter/types.ts").HistoryShortfall | null };
    expect(page.candles).toHaveLength(260);
    expect(page.candles[0]!.time).toBe(NEWEST - 259 * DAY);
    expect(page.candles.at(-1)!.time).toBe(NEWEST);
    // The walker must have asked at least once more past the 260.
    expect(requests).toBeGreaterThanOrEqual(2);
    expect(page.shortfall).toMatchObject({
      provider: "deriv",
      timeframe: "1d",
      requested: 2000,
      loaded: 260,
      baseTimeframe: "1d",
      baseRequested: 2000,
      baseLoaded: 260,
      stopReason: "ended-empty-page",
      retryPossible: false,
    });
    expect(page.shortfall?.oldestLoaded).toBe((NEWEST - 259 * DAY) * 1000);
    expect(page.shortfall?.newestLoaded).toBe(NEWEST * 1000);
    expect(page.shortfall?.pagesTried).toBeGreaterThanOrEqual(2);
  }, 15000);

  it("mid-walk page error preserves partial rows with an ended-error shortfall", async () => {
    FakeWS.instances = [];
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = candlesFromMeta(p, { symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const req1 = historyReqs(ws).at(-1)!;
      ws.receive({ req_id: req1.req_id, candles: dailyPage(NEWEST, 1000) });
      await flush();
      await flush();
      // The deep load goes parallel after the anchor page: answer every
      // in-flight window with the same error.
      const pending = historyReqs(ws).slice(1);
      expect(pending.length).toBeGreaterThanOrEqual(1);
      for (const r of pending) ws.receive({ req_id: r.req_id, error: { code: "SomeError", message: "boom" } });
      const page = await promise;
      expect(page.candles).toHaveLength(1000);
      expect(page.shortfall).toMatchObject({
        requested: 2000,
        loaded: 1000,
        stopReason: "ended-error",
        retryPossible: true,
      });
      expect(page.shortfall?.errorMessage).toContain("boom");
      expect(page.shortfall?.errorMessage).not.toMatch(/^deriv:/i);
    } finally {
      p.dispose?.();
    }
  }, 15000);

  it("deadline expiry mid-walk preserves partial rows with an ended-deadline shortfall", async () => {
    SimWS.instances = [];
    SimWS.requests = 0;
    SimWS.oldest = NEWEST - 5000 * DAY;
    SimWS.shortFirstPage = false;
    const p = createDerivProvider({
      webSocketImpl: DelayedWS as unknown as typeof WebSocket,
      appId: "1089",
      historyBudgetMs: 100,
    });
    try {
      const promise = candlesFromMeta(p, { symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 });
      const ws = SimWS.instances[SimWS.instances.length - 1]!;
      ws.open();
      const page = await promise;
      // Page 1 (1000 bars) answered at once; the parallel older windows
      // were still in flight when the 100 ms budget expired.
      expect(page.candles).toHaveLength(1000);
      expect(page.shortfall).toMatchObject({
        requested: 2000,
        loaded: 1000,
        stopReason: "ended-deadline",
        retryPossible: true,
      });
      expect(page.shortfall?.budgetMs).toBeGreaterThan(0);
      expect(page.shortfall?.budgetMs).toBeLessThanOrEqual(100);
      // Let the late replies arrive while the socket is still open: they
      // must be ignored, not delivered as a late fuller load.
      await sleep(350);
    } finally {
      p.dispose?.();
    }
  }, 15000);

  it("malformed candle row rejects the page, keeps newer verified pages", async () => {
    FakeWS.instances = [];
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = candlesFromMeta(p, { symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const req1 = historyReqs(ws).at(-1)!;
      ws.receive({ req_id: req1.req_id, candles: dailyPage(NEWEST, 1000) });
      await flush();
      await flush();
      const pending = historyReqs(ws).slice(1);
      expect(pending.length).toBeGreaterThanOrEqual(1);
      for (const r of pending) {
        const bad = dailyPage(NEWEST - 1000 * DAY, 2);
        // epoch "" is not a real market observation (Number("") is 0).
        (bad[0] as unknown as Record<string, unknown>).epoch = "";
        ws.receive({ req_id: r.req_id, candles: bad });
      }
      const page = await promise;
      expect(page.candles).toHaveLength(1000);
      expect(page.shortfall).toMatchObject({
        requested: 2000,
        loaded: 1000,
        stopReason: "ended-malformed-page",
        retryPossible: true,
      });
    } finally {
      p.dispose?.();
    }
  }, 15000);

  it("rate-limit reply is a typed 429 and the composite cools Deriv, then fails over", async () => {
    FakeWS.instances = [];
    const deriv = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    const fallback = fakeProvider("biquote", {
      getCandles: async () => [candle(60, 100), candle(120, 101)],
    });
    const md = createCompositeMarketData([deriv, fallback]);
    try {
      const promise = md.getCandles({ symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      await flush();
      const req1 = historyReqs(ws).at(-1)!;
      expect(req1).toBeDefined();
      ws.receive({ req_id: req1.req_id, error: { code: "RateLimit", message: "Too many requests" } });
      const rows = await promise;
      expect(rows).toHaveLength(2);
      expect(md.getActiveProvider("FX:EURUSD")).toBe("biquote");
      const remaining = md.getProviderCooldownRemainingMs?.("deriv") ?? 0;
      expect(remaining).toBeGreaterThan(0);
      expect(remaining).toBeLessThanOrEqual(60_000);
      expect(deriv.lastHistoryWalk?.()?.stopReason).toBe("ended-rate-limit");
    } finally {
      deriv.dispose?.();
      md.disconnect?.();
    }
  }, 15000);

  it("a slow history page cannot stall live ticks (no history pool; shared socket)", async () => {
    SimWS.instances = [];
    SimWS.requests = 0;
    SimWS.oldest = NEWEST - 5000 * DAY;
    SimWS.shortFirstPage = false;
    const p = createDerivProvider({ webSocketImpl: DelayedWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const emitted: Array<{ symbol: string; bid: number }> = [];
      p.setInterest(["FX:EURUSD"], (tick) => {
        emitted.push({ symbol: tick.symbol, bid: tick.bid });
      });
      const ws = SimWS.instances[SimWS.instances.length - 1]!;
      ws.open();
      await flush();
      const promise = p.getCandles({ symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 });
      await flush();
      // History is still in flight (300 ms replies); a tick arriving now
      // must be emitted immediately, not queued behind the history pages.
      ws.receive({ msg_type: "tick", tick: { quote: 1.1, epoch: NEWEST, symbol: "frxEURUSD" } });
      expect(emitted).toHaveLength(1);
      expect(emitted[0]!.symbol).toBe("FX:EURUSD");
      const rows = await promise;
      expect(rows).toHaveLength(2000);
    } finally {
      p.dispose?.();
    }
  }, 15000);

  it("cached deep load keeps its shortfall; a genuinely fuller reload clears it", async () => {
    const hybrid = (oldestDays: number) => {
      SimWS.instances = [];
      SimWS.requests = 0;
      SimWS.oldest = NEWEST - oldestDays * DAY;
      SimWS.shortFirstPage = false;
      const p = createDerivProvider({ webSocketImpl: SimWS as unknown as typeof WebSocket, appId: "1089" });
      const md = createCompositeMarketData([p], { hybrid: true });
      // The socket is created lazily by the first load; open it once the
      // load has started, as the SimWS harness requires.
      const load = async () => {
        const promise = md.getCandles({ symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 });
        const ws = SimWS.instances[SimWS.instances.length - 1]!;
        ws.open();
        return promise;
      };
      return { p, md, load };
    };
    const first = hybrid(259);
    try {
      const rows = await first.load();
      expect(rows).toHaveLength(260);
      expect(first.md.getHistoryShortfall("FX:EURUSD", "1d", 2000)).toMatchObject({
        loaded: 260,
        stopReason: "ended-empty-page",
      });
      // Same key again: the cached page re-serves the same short window,
      // and the recorded shortfall must survive the cache hit.
      const again = await first.load();
      expect(again).toHaveLength(260);
      expect(first.md.getHistoryShortfall("FX:EURUSD", "1d", 2000)).toMatchObject({
        loaded: 260,
        stopReason: "ended-empty-page",
      });
    } finally {
      first.p.dispose?.();
      first.md.disconnect?.();
    }
    // Upstream now holds the full depth: a fresh load for the same key
    // verifies complete coverage and clears the warning.
    const second = hybrid(5000);
    try {
      const rows = await second.load();
      expect(rows).toHaveLength(2000);
      expect(second.md.getHistoryShortfall("FX:EURUSD", "1d", 2000)).toBeNull();
    } finally {
      second.p.dispose?.();
      second.md.disconnect?.();
    }
  }, 15000);

  it("a complete 2000-bar load reports no shortfall", async () => {
    const { result } = await simLoad({ oldestDays: 5000, shortFirstPage: false }, (p) =>
      candlesFromMeta(p, { symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 }));
    const page = result as { candles: Candle[]; shortfall: unknown };
    expect(page.candles).toHaveLength(2000);
    expect(page.shortfall).toBeNull();
  }, 15000);
});

describe("Deriv history: rate-limit typing", () => {
  it("throws a ProviderError with status 429 for a rate-limit reply", async () => {
    FakeWS.instances = [];
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = p.getCandles({ symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const req1 = historyReqs(ws).at(-1)!;
      ws.receive({ req_id: req1.req_id, error: { code: "RateLimit", message: "Too many requests" } });
      await expect(promise).rejects.toMatchObject({ status: 429 });
      try {
        await promise;
      } catch (err) {
        expect(err).toBeInstanceOf(ProviderError);
      }
    } finally {
      p.dispose?.();
    }
  });
});
