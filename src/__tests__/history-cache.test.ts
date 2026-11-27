import { describe, expect, it, vi } from "vitest";
import { HistoryCache, type HistoryPage } from "../market/historyCache.ts";
import type { Candle } from "../services/schemas.ts";
import { abortError } from "../market/abort.ts";

const req = { symbol: "FX:EURUSD", timeframe: "1h", limit: 1 };
const row = (close = 1): Candle => ({ time: 60, open: close, high: close, low: close, close });
const page = (): HistoryPage => ({ candles: [row()], shortfall: { provider: "deriv", timeframe: "1h", requested: 3, loaded: 1, baseTimeframe: "1m", baseRequested: 240, baseLoaded: 60, baseLimit: null } });

describe("source-scoped history cache", () => {
  it("deduplicates concurrent loads and retains independent caller cancellation", async () => {
    const cache = new HistoryCache();
    let resolve!: (value: HistoryPage) => void;
    let upstream!: AbortSignal;
    const load = vi.fn((signal: AbortSignal) => {
      upstream = signal;
      return new Promise<HistoryPage>((done) => { resolve = done; });
    });
    const abort = new AbortController();
    const first = cache.read("deriv", { ...req, signal: abort.signal }, load);
    const second = cache.read("deriv", req, load);
    await Promise.resolve();
    abort.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(upstream.aborted).toBe(false);
    resolve(page());
    expect(await second).toEqual(page());
    expect(await cache.read("deriv", req, load)).toEqual(page());
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("keeps venue and range keys distinct, isolates mutations and expires entries", async () => {
    let now = 1000;
    const cache = new HistoryCache({ now: () => now, latestTtlMs: 100 });
    const load = vi.fn(async () => page());
    const a = await cache.read("deriv", req, load);
    a.candles[0]!.close = 9;
    a.shortfall!.loaded = 2;
    expect(await cache.read("deriv", req, load)).toEqual(page());
    await cache.read("other", req, load);
    await cache.read("deriv", { ...req, toMs: 1000 }, load);
    expect(load).toHaveBeenCalledTimes(3);
    now += 101;
    await cache.read("deriv", req, load);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("enforces the bar budget and never caches rejected requests", async () => {
    const cache = new HistoryCache({ maxBars: 1 });
    const load = vi.fn(async () => page());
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
      return new Promise<HistoryPage>((_, reject) => signal.addEventListener("abort", () => reject(abortError(signal)), { once: true }));
    };
    const pending = cache.read("deriv", { ...req, signal: controller.signal }, load);
    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(upstream.aborted).toBe(true);
  });
});
