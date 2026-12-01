import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getBackupActivation, resetBackupActivation, runBackupActivation } from "../market/backupActivation.ts";
import { makeSymbol } from "../market/symbols.ts";
import type { MarketProvider } from "../market/types.ts";

function fakeProvider(id: string, opts: Partial<MarketProvider> = {}): MarketProvider {
  return {
    id,
    timeframes: ["1h"],
    canHandle: () => true,
    search: async () => [],
    resolve: async (s) => makeSymbol({ id: s }),
    getCandles: async () => [],
    getStats: async () => null,
    setInterest: () => undefined,
    ...opts,
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * The staged backup switch-on is a connect check, not the periodic
 * health probe (fix/sweep-correctness): it prefers the provider's cheap
 * latencyProbe when one exists and only falls back to the full selftest.
 */
describe("backup activation prefers latencyProbe", () => {
  beforeEach(() => {
    resetBackupActivation();
  });

  afterEach(() => {
    resetBackupActivation();
  });

  it("runs latencyProbe, not selftest, when the provider has one", async () => {
    const used: string[] = [];
    const p = fakeProvider("binance", {
      latencyProbe: async () => {
        used.push("latencyProbe");
        return { ok: true, msg: "ping answered" };
      },
      selftest: async () => {
        used.push("selftest");
        return { ok: true, msg: "markets" };
      },
    });
    runBackupActivation([p]);
    await flush();
    await flush();
    expect(used).toEqual(["latencyProbe"]);
    expect(getBackupActivation().phase).toBe("active");
  });

  it("falls back to selftest when there is no latencyProbe", async () => {
    const used: string[] = [];
    const p = fakeProvider("deriv", {
      selftest: async () => {
        used.push("selftest");
        return { ok: true, msg: "ok" };
      },
    });
    runBackupActivation([p]);
    await flush();
    await flush();
    expect(used).toEqual(["selftest"]);
    expect(getBackupActivation().phase).toBe("active");
  });

  it("reports a failed latencyProbe honestly and ends partial", async () => {
    const p = fakeProvider("binance", {
      latencyProbe: async () => ({ ok: false, msg: "ping timed out" }),
      selftest: async () => ({ ok: true, msg: "markets" }),
    });
    runBackupActivation([p]);
    await flush();
    await flush();
    const state = getBackupActivation();
    expect(state.phase).toBe("partial");
    expect(state.providers).toEqual([{ id: "binance", state: "failed", msg: "ping timed out" }]);
  });
});
