import { describe, expect, it, vi } from "vitest";
import { HistoryCache } from "../market/historyCache.ts";
import type { Candle } from "../services/schemas.ts";
import { abortError } from "../market/abort.ts";

const req = { symbol: "FX:EURUSD", timeframe: "1h", limit: 1 };
const row = (close = 1): Candle => ({ time: 60, open: close, high: close, low: close, close });

describe("source-scoped history cache", () => {
  it("deduplicates concurrent loads and retains independent caller cancellation", async () => {
    const cache = new HistoryCache();
    let resolve!: (rows: Candle[]) => void;
    let upstream!: AbortSignal;
    const load = vi.fn((signal: AbortSignal) => {
      upstream = signal;
      return new Promise<{ candles: Candle[]; shortfall: null }>((done) => { resolve = (rows: Candle[]) => done({ candles: rows, shortfall: null }); });
    });
    const abort = new AbortController();
    const first = cache.read("deriv", { ...req, signal: abort.signal }, load);
    const second = cache.read("deriv", req, load);
    await Promise.resolve();
    abort.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(upstream.aborted).toBe(false);
    resolve([row()]);
    expect((await second).candles).toEqual([row()]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("keeps venue and range keys distinct, isolates mutations and expires entries", async () => {
    let now = 1000;
    const cache = new HistoryCache({ now: () => now, latestTtlMs: 100 });
    const load = vi.fn(async () => ({ candles: [row()], shortfall: null }));
    const a = await cache.read("deriv", req, load);
    a.candles[0]!.close = 9;
    expect((await cache.read("deriv", req, load)).candles).toEqual([row()]);
    await cache.read("other", req, load);
    await cache.read("deriv", { ...req, toMs: 1000 }, load);
    expect(load).toHaveBeenCalledTimes(3);
    now += 101;
    await cache.read("deriv", req, load);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("enforces the bar budget and never caches rejected requests", async () => {
    const cache = new HistoryCache({ maxBars: 1 });
    const load = vi.fn(async () => ({ candles: [row()], shortfall: null }));
    await cache.read("deriv", req, load);
    await cache.read("other", req, load);
    await cache.read("deriv", req, load);
    expect(load).toHaveBeenCalledTimes(3);
    const fail = vi.fn(async () => { throw new Error("down"); });
    await expect(cache.read("failed", req, fail)).rejects.toThrow("down");
    await expect(cache.read("failed", req, fail)).rejects.toThrow("down");
    expect(fail).toHaveBeenCalledTimes(2);
  });

  it("aborts the upstream after the last subscriber leaves", async () => {
    const cache = new HistoryCache();
    const controller = new AbortController();
    let upstream!: AbortSignal;
    const load = (signal: AbortSignal) => {
      upstream = signal;
      return new Promise<{ candles: Candle[]; shortfall: null }>((_, reject) => signal.addEventListener("abort", () => reject(abortError(signal)), { once: true }));
    };
    const pending = cache.read("deriv", { ...req, signal: controller.signal }, load);
    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(upstream.aborted).toBe(true);
  });

  it("round-trips a short page with its shortfall, so a cached hit never looks complete", async () => {
    // Part C: the cached HistoryPage carries its shortfall with its rows.
    // A refetch inside the TTL must re-serve the same short window *and*
    // the same shortfall, never the rows alone as if the window were full.
    const cache = new HistoryCache();
    const shortfall = {
      provider: "deriv", timeframe: "1d", requested: 2000, loaded: 260,
      baseTimeframe: "1d", baseRequested: 2000, baseLoaded: 260, baseLimit: 32_000,
      stopReason: "ended-empty-page" as const, retryPossible: false,
    };
    const load = vi.fn(async () => ({ candles: [row()], shortfall }));
    const first = await cache.read("deriv", { ...req, timeframe: "1d", limit: 2000 }, load);
    expect(first.shortfall).toEqual(shortfall);
    const second = await cache.read("deriv", { ...req, timeframe: "1d", limit: 2000 }, load);
    expect(second.shortfall).toEqual(shortfall);
    expect(second.candles).toEqual([row()]);
    expect(load).toHaveBeenCalledTimes(1);
    // Mutating the returned copy must not corrupt the cached shortfall.
    second.shortfall!.loaded = 999;
    expect((await cache.read("deriv", { ...req, timeframe: "1d", limit: 2000 }, load)).shortfall!.loaded).toBe(260);
  });

  it("gives deep loads the 60 s historical TTL instead of the 1.5 s latest TTL", async () => {
    // Part C: a 2,000-bar deep load is effectively uncached after 1.5 s
    // under the latest TTL, so every refetch re-pays the full walk.
    let now = 1000;
    const cache = new HistoryCache({ now: () => now });
    const load = vi.fn(async () => ({ candles: [row()], shortfall: null }));
    const deep = { symbol: "FX:EURUSD", timeframe: "1d", limit: 2000 };
    await cache.read("deriv", deep, load);
    now += 1500; // past the 1.5 s latest TTL
    await cache.read("deriv", deep, load);
    expect(load).toHaveBeenCalledTimes(1);
    now += 60_000; // past the 60 s historical TTL
    await cache.read("deriv", deep, load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("gives a short load the historical TTL even when its limit is small", async () => {
    let now = 1000;
    const cache = new HistoryCache({ now: () => now });
    const shortfall = {
      provider: "deriv", timeframe: "1d", requested: 100, loaded: 60,
      baseTimeframe: "1d", baseRequested: 100, baseLoaded: 60, baseLimit: 32_000,
      stopReason: "ended-empty-page" as const, retryPossible: false,
    };
    const load = vi.fn(async () => ({ candles: [row()], shortfall }));
    const small = { symbol: "FX:EURUSD", timeframe: "1d", limit: 100 };
    await cache.read("deriv", small, load);
    now += 1500;
    await cache.read("deriv", small, load);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
