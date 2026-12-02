import { describe, expect, it, vi } from "vitest";
import { createCompositeMarketData } from "../market/composite.ts";
import { diagnostics } from "../market/diagnostics.ts";
import { makeSymbol } from "../market/symbols.ts";
import type { MarketProvider } from "../market/types.ts";

/**
 * Symbol resolve retries (Defect 1, 2 Dec 2026).
 *
 * The live session-breaks failure was a resolve that failed once at
 * startup and never retried: no entry was cached, no error surfaced,
 * and the symbol stayed spec-less — so breaks fell back to UTC
 * midnight. The fix: up to 3 attempts with backoff, a 15 s metadata
 * cap in hybrid mode, and every failure recorded in diagnostics.
 */

function fakeProvider(id: string, resolve: MarketProvider["resolve"]): MarketProvider {
  return {
    id,
    canHandle: () => true,
    search: async () => [],
    resolve,
    getCandles: async () => [],
    getStats: async () => null,
    setInterest: () => undefined,
  };
}

describe("resolveSymbol retries with backoff", () => {
  it("resolves after two failures, with the session spec intact", async () => {
    const resolve = vi.fn()
      .mockRejectedValueOnce(new Error("relay 502"))
      .mockRejectedValueOnce(new Error("relay 502"))
      .mockResolvedValue(
        makeSymbol({ id: "FX:GBPUSD", type: "forex", session: "1700-1700", sessionTimezone: "America/New_York" }),
      );
    const md = createCompositeMarketData([fakeProvider("flaky-relay", resolve)], { hybrid: true });
    const symbol = await md.resolveSymbol("FX:GBPUSD");
    expect(resolve).toHaveBeenCalledTimes(3);
    expect(symbol).toMatchObject({
      name: "FX:GBPUSD",
      session: "1700-1700",
      sessionTimezone: "America/New_York",
    });
    // And it is cached now: a second resolve does not hit the provider again.
    expect(await md.resolveSymbol("FX:GBPUSD")).toBe(symbol);
    expect(resolve).toHaveBeenCalledTimes(3);
  }, 10_000);

  it("a provider that always fails rejects (never hangs) and surfaces a diagnostic", async () => {
    const resolve = vi.fn(async () => {
      throw new Error("relay down");
    });
    const md = createCompositeMarketData([fakeProvider("dead-relay", resolve)], { hybrid: true });
    await expect(md.resolveSymbol("FX:EURUSD")).rejects.toThrow(/relay down/);
    expect(resolve).toHaveBeenCalledTimes(3);
    const metrics = diagnostics.snapshot().providers["dead-relay"];
    expect(metrics?.resolveFailed).toBeGreaterThanOrEqual(1);
    expect(metrics?.lastError).toContain("relay down");
  }, 10_000);
});
