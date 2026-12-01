import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBiquoteProvider, toBiquoteSymbol, type BiquoteHub, type BiquoteTick } from "../market/feeds/biquote.ts";
import { BROWSER_PROVIDERS } from "../market/config.ts";
import { FEED_MANIFESTS } from "../market/feeds/manifest.ts";
import { feedStatus } from "../market/feeds/status.ts";
import { runFeedHealthCheck } from "../market/feeds/health.ts";
import { ProviderError } from "../market/types.ts";

/**
 * Biquote (Deriv failover) — unit tests.
 *
 * Every price in the fixtures is synthetic (1.10000-style round numbers),
 * never a live quote: no test here asserts a real market price.
 */

beforeEach(() => {
  feedStatus.reset();
});

const flush = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

/** A synthetic OHLC bar; `o/h/l/c` are round made-up numbers. */
function bar(openTime: string, open: number, high: number, low: number, close: number, isOpen = false) {
  return { openTime, open, high, low, close, volume: 0, tickVolume: 100, isOpen };
}

/** N synthetic 1m bars, newest first, starting at `startSec`. */
function manyBars(n: number, startSec: number) {
  return Array.from({ length: n }, (_, i) => {
    const t = startSec - i * 60;
    const base = 1.1 + i * 0.00001;
    return bar(new Date(t * 1000).toISOString(), base, base + 0.00002, base - 0.00001, base + 0.00001, i === 0);
  });
}

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

/** Fake fetch routing by URL pattern. `seen` records every URL asked for. */
function fakeFetch(routes: Array<[RegExp, (url: string) => Response]>, seen: string[] = []) {
  return vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const url = String(input);
    seen.push(url);
    for (const [re, respond] of routes) {
      if (re.test(url)) return respond(url);
    }
    return jsonResponse({ message: "not found" }, 404);
  }) as unknown as typeof fetch;
}

function fakeHub() {
  const handlers = new Map<string, (t: BiquoteTick) => void>();
  let reconnecting: (() => void) | undefined;
  let reconnected: (() => void) | undefined;
  const hub: BiquoteHub = {
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    invoke: vi.fn(async () => undefined),
    on: vi.fn((method: string, h: (t: BiquoteTick) => void) => {
      handlers.set(method, h);
    }),
    onreconnecting: vi.fn((handler: () => void) => { reconnecting = handler; }),
    onreconnected: vi.fn((handler: () => void) => { reconnected = handler; }),
    onclose: vi.fn(() => undefined),
  };
  return {
    hub,
    fireTick: (t: BiquoteTick) => handlers.get("ReceiveTick")?.(t),
    reconnecting: () => reconnecting?.(),
    reconnected: () => reconnected?.(),
  };
}

const freshTick = (symbol: string, bid = 1.1000, ask = 1.1001): BiquoteTick => ({
  symbol,
  bid,
  ask,
  mid: (bid + ask) / 2,
  timestamp: new Date().toISOString(),
  source: "MetaTrader 5 (Broker 1)",
  marketState: "open",
  stale: false,
  quoteAgeSeconds: 0,
});

// ── Symbol mapping ────────────────────────────────────────────

describe("toBiquoteSymbol", () => {
  it("maps FX / Deriv / bare / BIQUOTE ids to the bare pair", () => {
    expect(toBiquoteSymbol("FX:EURUSD")).toBe("EURUSD");
    expect(toBiquoteSymbol("DERIV:frxEURUSD")).toBe("EURUSD");
    expect(toBiquoteSymbol("DERIV:cryBTCUSD")).toBe("BTCUSD");
    expect(toBiquoteSymbol("EURUSD")).toBe("EURUSD");
    expect(toBiquoteSymbol("BIQUOTE:XAUUSD")).toBe("XAUUSD");
    expect(toBiquoteSymbol("FX:XAUUSD")).toBe("XAUUSD");
    expect(toBiquoteSymbol("CRYPTO:BTCUSD")).toBe("BTCUSD");
  });

  it("rejects symbols Biquote does not offer", () => {
    expect(toBiquoteSymbol("NASDAQ:AAPL")).toBeNull();
    expect(toBiquoteSymbol("BINANCE:BTCUSDT")).toBeNull();
    expect(toBiquoteSymbol("DERIV:R_100")).toBeNull();
    expect(toBiquoteSymbol("TVC:SPX")).toBeNull();
    expect(toBiquoteSymbol("FX:ABCDEF")).toBeNull();
    expect(toBiquoteSymbol("BIQUOTE:AAPL")).toBeNull();
  });

  it("canHandle mirrors the mapping", () => {
    const p = createBiquoteProvider({ fetchImpl: fakeFetch([]) });
    expect(p.canHandle("FX:EURUSD")).toBe(true);
    expect(p.canHandle("FX:GBPUSD")).toBe(true);
    expect(p.canHandle("NASDAQ:AAPL")).toBe(false);
    expect(p.canHandle("DERIV:R_100")).toBe(false);
  });
});

// ── Registration (backup-only) ──────────────────────────────────
// Biquote lives in src/market/feeds/ as a BACKUP provider (1 Dec 2026):
// it serves only while Backup servers are the active feed, so it must
// not appear in the browser provider order or the live feed manifests —
// while its behaviour tests above still pass against the module.

describe("registration", () => {
  it("is not a live provider: absent from the browser provider order", () => {
    expect(BROWSER_PROVIDERS).not.toContain("biquote");
    expect(BROWSER_PROVIDERS).toEqual(["tvrelay"]);
  });

  it("has no manifest entry in the live feed list", () => {
    expect(FEED_MANIFESTS.find((x) => x.id === "biquote")).toBeUndefined();
    expect(FEED_MANIFESTS.map((x) => x.id)).toEqual(["tvrelay"]);
  });
});

// ── History: native intervals, mid price, no volume ───────────

describe("getCandles", () => {
  it("returns native 1h bars oldest-first with volume undefined (never 0)", async () => {
    const seen: string[] = [];
    const rows = [
      bar("2026-11-27T02:00:00Z", 1.1, 1.1002, 1.0998, 1.1001, true),
      bar("2026-11-27T01:00:00Z", 1.0995, 1.1001, 1.0994, 1.1),
      bar("2026-11-27T00:00:00Z", 1.099, 1.0996, 1.0989, 1.0995),
    ];
    const fetchImpl = fakeFetch(
      [[/ohlc/, () => jsonResponse({ symbol: "EURUSD", interval: "1h", bars: rows })]],
      seen,
    );
    const p = createBiquoteProvider({ fetchImpl });
    const out = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 3 });
    expect(out.map((c) => c.time)).toEqual([
      Date.parse("2026-11-27T00:00:00Z") / 1000,
      Date.parse("2026-11-27T01:00:00Z") / 1000,
      Date.parse("2026-11-27T02:00:00Z") / 1000,
    ]);
    expect(out[0]).toEqual({ time: Date.parse("2026-11-27T00:00:00Z") / 1000, open: 1.099, high: 1.0996, low: 1.0989, close: 1.0995, volume: undefined });
    for (const c of out) expect(c.volume).toBeUndefined();
    expect(seen[0]).toContain("/api/EURUSD/ohlc");
    expect(seen[0]).toContain("interval=1h");
  });

  it("builds 45m from 15m bars by resampling — never the nearest interval", async () => {
    const seen: string[] = [];
    const rows = [
      bar("2026-11-27T00:30:00Z", 1.1015, 1.1018, 1.101, 1.1012),
      bar("2026-11-27T00:15:00Z", 1.1005, 1.102, 1.1, 1.1015),
      bar("2026-11-27T00:00:00Z", 1.1, 1.101, 1.099, 1.1005),
    ];
    const fetchImpl = fakeFetch(
      [[/ohlc/, () => jsonResponse({ symbol: "EURUSD", interval: "15m", bars: rows })]],
      seen,
    );
    const p = createBiquoteProvider({ fetchImpl });
    const out = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "45m", limit: 1 });
    expect(seen[0]).toContain("interval=15m");
    expect(seen[0]).not.toContain("interval=45m");
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      time: Date.parse("2026-11-27T00:00:00Z") / 1000,
      open: 1.1,
      high: 1.102,
      low: 1.099,
      close: 1.1012,
      volume: undefined,
    });
  });

  it("builds 2h from 1h bars", async () => {
    const rows = [
      bar("2026-11-27T01:00:00Z", 1.1005, 1.1009, 1.1004, 1.1008),
      bar("2026-11-27T00:00:00Z", 1.1, 1.1006, 1.0999, 1.1005),
    ];
    const fetchImpl = fakeFetch([[/ohlc/, () => jsonResponse({ symbol: "EURUSD", interval: "1h", bars: rows })]]);
    const p = createBiquoteProvider({ fetchImpl });
    const out = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "2h", limit: 1 });
    expect(out).toHaveLength(1);
    expect(out[0]!.open).toBe(1.1);
    expect(out[0]!.high).toBe(1.1009);
    expect(out[0]!.low).toBe(1.0999);
    expect(out[0]!.close).toBe(1.1008);
  });

  it("caps a deep request at the rolling window and never pads", async () => {
    const seen: string[] = [];
    const startSec = Date.parse("2026-11-27T02:00:00Z") / 1000;
    const fetchImpl = fakeFetch(
      [[/ohlc/, () => jsonResponse({ symbol: "EURUSD", interval: "1m", bars: manyBars(300, startSec) })]],
      seen,
    );
    const p = createBiquoteProvider({ fetchImpl });
    const out = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "1m", limit: 500 });
    expect(seen[0]).toContain("limit=300");
    expect(out).toHaveLength(300);
    const times = out.map((c) => c.time);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(300);
  });

  it("throws a 404 ProviderError for an unknown symbol so the composite fails over", async () => {
    const fetchImpl = fakeFetch([[/ohlc/, () => jsonResponse({ message: "No tick data available for 'EURUSD'" }, 404)]]);
    const p = createBiquoteProvider({ fetchImpl });
    const err = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 5 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).status).toBe(404);
  });

  it("honours Retry-After on 429 and backs off without re-fetching", async () => {
    const seen: string[] = [];
    const fetchImpl = fakeFetch(
      [[/ohlc/, () => jsonResponse({ error: "rate_limited" }, 429, { "Retry-After": "60" })]],
      seen,
    );
    const p = createBiquoteProvider({ fetchImpl });
    const first = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 5 }).catch((e: unknown) => e);
    expect((first as ProviderError).status).toBe(429);
    const second = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 5 }).catch((e: unknown) => e);
    expect((second as ProviderError).status).toBe(429);
    expect(seen).toHaveLength(1);
  });
});

// ── Stats: mid price, no volume, closed market ────────────────

describe("getStats", () => {
  const dailyBars = [
    bar("2026-11-26T00:00:00Z", 1.09, 1.095, 1.089, 1.094),
    bar("2026-11-25T00:00:00Z", 1.085, 1.091, 1.084, 1.09),
  ];

  it("uses mid as the single price — `last` is always 0 for FX", async () => {
    const fetchImpl = fakeFetch([
      [/\/api\/EURUSD$/, () => jsonResponse({ ...freshTick("EURUSD", 1.1, 1.1001), last: 0, volume: 0, high: 1.101, low: 1.099, dayDiffPercent: 0.5 })],
      [/ohlc/, () => jsonResponse({ symbol: "EURUSD", interval: "1d", bars: dailyBars })],
    ]);
    const p = createBiquoteProvider({ fetchImpl });
    const stats = await p.getStats("FX:EURUSD");
    expect(stats).not.toBeNull();
    expect(stats!.last).toBeCloseTo(1.10005, 10);
    expect(stats!.volume).toBeUndefined();
    expect(stats!.provider).toBe("biquote");
    expect(stats!.prevClose).toBe(1.09);
  });

  it("averages bid/ask when mid is absent", async () => {
    const tick = freshTick("EURUSD", 1.2, 1.2002);
    delete (tick as Partial<BiquoteTick>).mid;
    const fetchImpl = fakeFetch([
      [/\/api\/EURUSD$/, () => jsonResponse(tick)],
      [/ohlc/, () => jsonResponse({ symbol: "EURUSD", interval: "1d", bars: dailyBars })],
    ]);
    const p = createBiquoteProvider({ fetchImpl });
    expect((await p.getStats("FX:EURUSD"))!.last).toBeCloseTo(1.2001, 10);
  });

  it("still returns the last price when the market is closed", async () => {
    const closed = { ...freshTick("EURUSD"), marketState: "closed", stale: true, quoteAgeSeconds: 99999 };
    const fetchImpl = fakeFetch([
      [/\/api\/EURUSD$/, () => jsonResponse(closed)],
      [/ohlc/, () => jsonResponse({ symbol: "EURUSD", interval: "1d", bars: dailyBars })],
    ]);
    const p = createBiquoteProvider({ fetchImpl });
    const stats = await p.getStats("FX:EURUSD");
    expect(stats).not.toBeNull();
    expect(stats!.last).toBeCloseTo(1.10005, 10);
  });

  it("leaves prevClose undefined with fewer than 2 daily bars instead of borrowing today's open", async () => {
    // Regression (fix/sweep-correctness): with a single daily bar the
    // old code used that bar's open as the "previous close", so the
    // day change read as last − today's open. There is no previous
    // close yet, so prevClose stays undefined.
    const fetchImpl = fakeFetch([
      [/\/api\/EURUSD$/, () => jsonResponse({ ...freshTick("EURUSD", 1.1, 1.1001), last: 0, volume: 0, high: 1.101, low: 1.099, dayDiffPercent: 0.5 })],
      [/ohlc/, () => jsonResponse({ symbol: "EURUSD", interval: "1d", bars: [dailyBars[0]] })],
    ]);
    const p = createBiquoteProvider({ fetchImpl });
    const stats = await p.getStats("FX:EURUSD");
    expect(stats).not.toBeNull();
    expect(stats!.last).toBeCloseTo(1.10005, 10);
    expect(stats!.prevClose).toBeUndefined();
  });

  it("returns null for an unknown symbol instead of throwing", async () => {
    const fetchImpl = fakeFetch([[/.*/, () => jsonResponse({ message: "nope" }, 404)]]);
    const p = createBiquoteProvider({ fetchImpl });
    expect(await p.getStats("FX:EURUSD")).toBeNull();
  });
});

// ── Live: hub ticks are online, poll-only is cached ───────────

describe("live streaming", () => {
  it("reports online on a live hub tick and emits bid/ask with the ISO timestamp", async () => {
    const { hub, fireTick } = fakeHub();
    const p = createBiquoteProvider({ fetchImpl: fakeFetch([]), hubFactory: async () => hub });
    const emitted: Array<{ symbol: string; bid: number; ask: number; timestamp: number; priceBasis?: string }> = [];
    p.setInterest(["FX:EURUSD"], (t) => emitted.push(t));
    await flush();
    expect(hub.invoke).toHaveBeenCalledWith("Subscribe", ["EURUSD"]);
    const tick = freshTick("EURUSD", 1.1002, 1.1003);
    fireTick(tick);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toEqual({
      symbol: "FX:EURUSD",
      bid: 1.1002,
      ask: 1.1003,
      timestamp: Date.parse(tick.timestamp),
      priceBasis: "bid-ask",
    });
    expect(feedStatus.get("biquote").state).toBe("online");
    p.dispose?.();
  });

  it("drops a hub tick older than 5 minutes — never live", async () => {
    const { hub, fireTick } = fakeHub();
    const p = createBiquoteProvider({ fetchImpl: fakeFetch([]), hubFactory: async () => hub });
    const emitted: unknown[] = [];
    p.setInterest(["FX:EURUSD"], (t) => emitted.push(t));
    await flush();
    fireTick({ ...freshTick("EURUSD"), timestamp: new Date(Date.now() - 10 * 60_000).toISOString() });
    expect(emitted).toHaveLength(0);
    expect(feedStatus.get("biquote").state).not.toBe("online");
    p.dispose?.();
  });

  it("falls back to REST polling when the hub cannot start, and reports cached — never online", async () => {
    const closed = { ...freshTick("EURUSD"), marketState: "closed", stale: true, quoteAgeSeconds: 99999 };
    const fetchImpl = fakeFetch([[/\/api\/latest/, () => jsonResponse([closed])]]);
    const p = createBiquoteProvider({
      fetchImpl,
      hubFactory: async () => {
        throw new Error("hub unavailable");
      },
      pollMs: 60_000,
    });
    const emitted: unknown[] = [];
    p.setInterest(["FX:EURUSD"], (t) => emitted.push(t));
    await flush(5);
    // No live tick from a closed market, and the strip state is cached
    // ("market closed — last price"), never online.
    expect(emitted).toHaveLength(0);
    expect(feedStatus.get("biquote").state).toBe("cached");
    expect(feedStatus.get("biquote").msg).toMatch(/market closed/i);
    p.dispose?.();
  });

  it("emits fresh polled quotes while the hub is down, still as cached", async () => {
    const tick = freshTick("EURUSD", 1.1004, 1.1005);
    // /api/latest answers a map keyed by symbol, not an array.
    const fetchImpl = fakeFetch([[/\/api\/latest/, () => jsonResponse({ EURUSD: tick })]]);
    const p = createBiquoteProvider({
      fetchImpl,
      hubFactory: async () => {
        throw new Error("hub unavailable");
      },
      pollMs: 60_000,
    });
    const emitted: Array<{ symbol: string; bid: number; ask: number }> = [];
    p.setInterest(["FX:EURUSD"], (t) => emitted.push(t));
    await flush(5);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.bid).toBe(1.1004);
    expect(feedStatus.get("biquote").state).toBe("cached");
    p.dispose?.();
  });

  it("polls during SignalR reconnect and replaces subscriptions with the current pairs", async () => {
    const h = fakeHub();
    const fetchImpl = fakeFetch([[/\/api\/latest/, () => jsonResponse([freshTick("USDJPY")])]]);
    const p = createBiquoteProvider({ fetchImpl, hubFactory: async () => h.hub });
    const received = vi.fn();
    try {
      p.setInterest(["FX:EURUSD", "DERIV:frxEURUSD", "FX:GBPUSD"], received);
      await flush();
      p.setInterest(["FX:EURUSD", "FX:USDJPY"], received);
      await flush();
      expect(vi.mocked(h.hub.invoke).mock.calls).toEqual([
        ["Subscribe", ["EURUSD", "GBPUSD"]], ["Unsubscribe", ["GBPUSD"]], ["Subscribe", ["USDJPY"]],
      ]);
      h.reconnecting();
      await flush();
      expect(received).toHaveBeenCalledWith(expect.objectContaining({ symbol: "FX:USDJPY" }));
      expect(feedStatus.get("biquote").state).toBe("cached");
      h.reconnected();
      await flush();
      expect(h.hub.invoke).toHaveBeenLastCalledWith("Subscribe", ["EURUSD", "USDJPY"]);
      h.fireTick(freshTick("EURUSD"));
      expect(feedStatus.get("biquote").state).toBe("online");
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally { p.dispose?.(); }
  });

  it("retries a failed hub start even while REST polling succeeds", async () => {
    vi.useFakeTimers();
    const h = fakeHub();
    const factory = vi.fn<() => Promise<BiquoteHub>>().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue(h.hub);
    const fetchImpl = fakeFetch([[/\/api\/latest/, () => jsonResponse([freshTick("EURUSD")])]]);
    const p = createBiquoteProvider({ fetchImpl, hubFactory: factory });
    try {
      p.setInterest(["FX:EURUSD"], () => undefined);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(factory).toHaveBeenCalledTimes(1);
      expect(feedStatus.get("biquote").state).toBe("cached");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(factory).toHaveBeenCalledTimes(2);
      expect(h.hub.invoke).toHaveBeenCalledWith("Subscribe", ["EURUSD"]);
    } finally { p.dispose?.(); vi.useRealTimers(); }
  });

  it("ignores a hub factory that resolves after all interest has been removed", async () => {
    const old = fakeHub();
    const current = fakeHub();
    let finishOld!: (hub: BiquoteHub) => void;
    const factory = vi.fn<() => Promise<BiquoteHub>>()
      .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
      .mockResolvedValue(current.hub);
    const p = createBiquoteProvider({ hubFactory: factory });
    try {
      p.setInterest(["FX:EURUSD"], () => undefined);
      p.setInterest([], () => undefined);
      p.setInterest(["FX:USDJPY"], () => undefined);
      finishOld(old.hub);
      await flush();
      expect(old.hub.start).not.toHaveBeenCalled();
      expect(current.hub.invoke).toHaveBeenCalledWith("Subscribe", ["USDJPY"]);
    } finally { p.dispose?.(); }
  });

  it("keeps same-time spread changes and discards crossed or out-of-order prices", async () => {
    const h = fakeHub();
    const p = createBiquoteProvider({ hubFactory: async () => h.hub });
    const received = vi.fn();
    try {
      p.setInterest(["FX:EURUSD"], received);
      await flush();
      const tick = freshTick("EURUSD", 1.0, 1.25);
      h.fireTick(tick);
      h.fireTick(tick);
      h.fireTick({ ...tick, bid: 0.875, ask: 1.375 });
      h.fireTick({ ...tick, bid: 1.25, ask: 1.0 });
      h.fireTick({ ...tick, timestamp: new Date(Date.parse(tick.timestamp) - 1).toISOString(), bid: 1.125 });
      expect(received).toHaveBeenCalledTimes(2);
      expect(received).toHaveBeenLastCalledWith(expect.objectContaining({ bid: 0.875, ask: 1.375 }));
    } finally { p.dispose?.(); }
  });

  it("selftest answers from a single quote fetch", async () => {
    const fetchImpl = fakeFetch([[/\/api\/EURUSD/, () => jsonResponse(freshTick("EURUSD"))]]);
    const p = createBiquoteProvider({ fetchImpl });
    if (!p.selftest) throw new Error("selftest missing");
    const result = await p.selftest();
    expect(result.ok).toBe(true);
    expect(result.msg).toMatch(/EURUSD/);
  });

  it("selftest fails honestly when Biquote does not answer", async () => {
    const fetchImpl = fakeFetch([[/.*/, () => jsonResponse({ message: "nope" }, 503)]]);
    const p = createBiquoteProvider({ fetchImpl });
    if (!p.selftest) throw new Error("selftest missing");
    const result = await p.selftest();
    expect(result.ok).toBe(false);
  });
});

// ── Search / resolve ──────────────────────────────────────────

describe("search and resolve", () => {
  it("resolves FX:EURUSD to a BIQUOTE id", async () => {
    const p = createBiquoteProvider({ fetchImpl: fakeFetch([]) });
    const sym = await p.resolve("FX:EURUSD");
    expect(sym?.id).toBe("BIQUOTE:EURUSD");
    expect(sym?.displayName).toMatch(/Biquote/);
    expect(await p.resolve("NASDAQ:AAPL")).toBeNull();
  });

  it("searches the static universe, never the live catalogue", async () => {
    const p = createBiquoteProvider({ fetchImpl: fakeFetch([]) });
    const hits = await p.search("EURUSD");
    expect(hits[0]!.id).toBe("BIQUOTE:EURUSD");
    expect(hits.every((h) => h.provider === "biquote")).toBe(true);
    expect(await p.search("AAPL")).toEqual([]);
    expect(await p.search("")).toEqual([]);
  });

  it("lists the static universe with BIQUOTE tickers", async () => {
    const p = createBiquoteProvider({ fetchImpl: fakeFetch([]) });
    if (!p.listSymbols) throw new Error("listSymbols missing");
    const rows = await p.listSymbols();
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.every((r) => r.ticker.startsWith("BIQUOTE:"))).toBe(true);
    expect(rows.find((r) => r.ticker === "BIQUOTE:EURUSD")?.key).toBe("EURUSD");
  });
});

// ── Issue #17: health honesty, closed-market selftest, stats clock ──
describe("health honesty (issue #17)", () => {
  it("a passing REST probe does not claim a live stream", async () => {
    const closed = { ...freshTick("EURUSD"), marketState: "closed", stale: true, quoteAgeSeconds: 99999 };
    const fetchImpl = fakeFetch([
      [/\/api\/latest/, () => jsonResponse([closed])],
      [/EURUSD/, () => jsonResponse(freshTick("EURUSD"))],
    ]);
    const p = createBiquoteProvider({
      fetchImpl,
      hubFactory: async () => { throw new Error("hub unavailable"); },
      pollMs: 60_000,
    });
    p.setInterest(["FX:EURUSD"], () => undefined);
    await flush(5);
    expect(feedStatus.get("biquote").state).toBe("cached");
    await runFeedHealthCheck([p]);
    expect(feedStatus.get("biquote").state).toBe("cached");
    p.dispose?.();
  });

  it("a fresh hub tick reads online and a passing probe does not demote it", async () => {
    const { hub, fireTick } = fakeHub();
    const p = createBiquoteProvider({ fetchImpl: fakeFetch([]), hubFactory: async () => hub });
    p.setInterest(["FX:EURUSD"], () => undefined);
    await flush();
    fireTick(freshTick("EURUSD"));
    expect(feedStatus.get("biquote").state).toBe("online");
    await runFeedHealthCheck([p]);
    expect(feedStatus.get("biquote").state).toBe("online");
    p.dispose?.();
  });

  it("a REST-probe feed reads Cached, a live-probe feed reads Online, a dead feed reads Offline", async () => {
    const rest = { id: "restfeed", selftest: async () => ({ ok: true, msg: "reachable" }) } as never;
    const live = { id: "livefeed", selftest: async () => ({ ok: true, msg: "live", live: true }) } as never;
    const dead = { id: "deadfeed", selftest: async () => ({ ok: false, msg: "no answer" }) } as never;
    await runFeedHealthCheck([rest, live, dead]);
    expect(feedStatus.get("restfeed").state).toBe("cached");
    expect(feedStatus.get("livefeed").state).toBe("online");
    expect(feedStatus.get("deadfeed").state).toBe("offline");
  });

  it("a cached or reconnecting feed stays that way after a passing probe", async () => {
    feedStatus.report("restfeed", "cached", "polling");
    const rest = { id: "restfeed", selftest: async () => ({ ok: true, msg: "reachable" }) } as never;
    await runFeedHealthCheck([rest]);
    expect(feedStatus.get("restfeed").state).toBe("cached");
    feedStatus.report("restfeed", "reconnecting", "retrying");
    await runFeedHealthCheck([rest]);
    expect(feedStatus.get("restfeed").state).toBe("reconnecting");
  });

  it("closed markets prove reachability without claiming a live feed", async () => {
    const seen: string[] = [];
    const closed = { ...freshTick("EURUSD"), marketState: "closed", stale: true, quoteAgeSeconds: 99999 };
    const fetchImpl = fakeFetch([[/EURUSD/, () => jsonResponse(closed)]], seen);
    const p = createBiquoteProvider({ fetchImpl });
    const result = await p.selftest!();
    expect(result.ok).toBe(true);
    expect(result.msg).toMatch(/market closed/i);
    expect(seen.some((u) => u.includes("allowStale=true"))).toBe(true);
    await runFeedHealthCheck([p]);
    expect(feedStatus.get("biquote").state).toBe("cached");
  });

  it.each([
    { quoteAgeSeconds: 600 },
    { stale: true },
    { timestamp: new Date(Date.now() - 600_000).toISOString() },
    { timestamp: new Date(Date.now() + 60_000).toISOString() },
  ])("marks stale or invalid-age quotes cached, never live (%j)", async (override) => {
    const stale = { ...freshTick("EURUSD"), marketState: "open", stale: false, ...override };
    const fetchImpl = fakeFetch([[/EURUSD/, () => jsonResponse(stale)]]);
    const p = createBiquoteProvider({ fetchImpl });
    expect(await p.selftest!()).toMatchObject({ ok: true, msg: expect.stringMatching(/stale \(not live\)/) });
    await runFeedHealthCheck([p]);
    expect(feedStatus.get("biquote").state).toBe("cached");
  });

  it("getStats carries the quote time and delayed=false after a hub tick, true while polling", async () => {
    const ts = "2026-11-27T14:49:34Z";
    const tick = { ...freshTick("EURUSD", 1.09516, 1.09522), timestamp: ts };
    const dailyBars = [
      bar("2026-11-26T00:00:00Z", 1.09, 1.095, 1.089, 1.094),
      bar("2026-11-25T00:00:00Z", 1.085, 1.091, 1.084, 1.09),
    ];
    const fetchImpl = fakeFetch([
      [/\/api\/EURUSD$/, () => jsonResponse(tick)],
      [/ohlc/, () => jsonResponse({ symbol: "EURUSD", interval: "1d", bars: dailyBars })],
    ]);
    const p = createBiquoteProvider({ fetchImpl });
    const stats = await p.getStats("FX:EURUSD");
    expect(stats).not.toBeNull();
    expect(stats!.asOfMs).toBe(Date.parse(ts));
    expect(stats!.delayed).toBe(true);
    const { hub, fireTick } = fakeHub();
    const p2 = createBiquoteProvider({ fetchImpl, hubFactory: async () => hub });
    p2.setInterest(["FX:EURUSD"], () => undefined);
    await flush();
    fireTick(freshTick("EURUSD"));
    const stats2 = await p2.getStats("FX:EURUSD");
    expect(stats2!.delayed).toBe(false);
    p2.dispose?.();
  });

  it("caps a maximally deep request at the documented window (live returns +1)", async () => {
    const startSec = Date.parse("2026-11-27T02:00:00Z") / 1000;
    const fetchImpl = fakeFetch([[/ohlc/, () => jsonResponse({ symbol: "EURUSD", interval: "1m", bars: manyBars(301, startSec) })]]);
    const p = createBiquoteProvider({ fetchImpl });
    const out = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "1m", limit: 500 });
    expect(out.length).toBeLessThanOrEqual(301);
    expect(out.length).toBeGreaterThan(0);
  });
});
