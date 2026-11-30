import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDemoAdapter } from "@/adapter/demo";
import { __clearAdapter, setAdapter } from "@/adapter/registry";
import { useQuoteStats, useResolvedSymbol, useSymbolDaily } from "../market/hooks.ts";
import {
  LAST_KNOWN_STATS_KEY,
  readLastKnownStats,
  writeLastKnownStats,
} from "../market/lastKnownStats.ts";
import type { QuoteStats } from "../market/types.ts";
import { api } from "../services/api.ts";
import type { Symbol } from "../services/schemas.ts";

const SYMBOL = "FX:EURUSD";

// The batched /quotes response: a real spread (verified live).
const base: QuoteStats = {
  symbol: SYMBOL,
  last: 1.0871,
  change: -0.006,
  changePct: -0.55,
  prevClose: 1.0931,
  bid: 1.08713,
  ask: 1.08714,
  provider: "tvrelay",
  asOfMs: Date.now(),
};

const symbolInfo: Symbol = {
  id: SYMBOL,
  name: "EURUSD",
  displayName: "Euro / U.S. Dollar",
  category: "forex",
  exchange: "FXCM",
  contractSize: 100000,
  tickSize: 0.00001,
  tickValue: 1,
  marginPercent: 0,
  maxLeverage: 0,
  commission: 0,
  swapLong: 0,
  swapShort: 0,
  tradingHoursStart: null,
  tradingHoursEnd: null,
  isActive: true,
};

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper };
}

beforeEach(() => {
  localStorage.clear();
  // The demo adapter with a relay feed mode, so the cache's mode check
  // behaves the way it does in production.
  const demo = createDemoAdapter();
  setAdapter({
    ...demo,
    marketData: { ...demo.marketData, getFeedMode: () => "relay" as const },
  });
});

afterEach(() => {
  localStorage.clear();
  __clearAdapter();
  vi.restoreAllMocks();
});

describe("first-load stagger", () => {
  // NOTE: this test must run before any other test in this file mounts
  // useQuoteStats — the "stats primed" flag is module-level and sticks
  // once the first stats batch settles.
  it("defers /symbol resolves and daily history until the first stats batch settles", async () => {
    const { wrapper } = setup();
    const load = vi.spyOn(api, "getQuoteStats").mockResolvedValue(base);
    const resolve = vi.spyOn(api, "resolveSymbol").mockResolvedValue(symbolInfo);
    const candles = vi.spyOn(api, "getCandles").mockResolvedValue([]);
    const { result, unmount } = renderHook(
      () => {
        const stats = useQuoteStats([SYMBOL]);
        const resolved = useResolvedSymbol(SYMBOL);
        const daily = useSymbolDaily(SYMBOL);
        return { stats, resolved, daily };
      },
      { wrapper },
    );
    // The stats query has not settled yet: no resolve / history fired,
    // so the rows' /quotes is not queued behind ~18 other TV sessions.
    expect(load).toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(candles).not.toHaveBeenCalled();
    // Once the stats batch lands, the deferred queries fire.
    await waitFor(() => expect(result.current.stats.stats[SYMBOL]?.last).toBe(1.0871));
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(SYMBOL));
    await waitFor(() => expect(candles).toHaveBeenCalledWith(SYMBOL, "1d", 1200));
    expect(result.current.stats.lastKnown).toBe(false);
    unmount();
  });
});

describe("last-known stats cache", () => {
  it("serves last-known stats labelled while the first poll is pending, then clears them", async () => {
    const { wrapper } = setup();
    writeLastKnownStats({ [SYMBOL]: { ...base, last: 1.0865 } }, "relay");
    let resolveStats!: (v: QuoteStats) => void;
    const pending = new Promise<QuoteStats>((r) => {
      resolveStats = r;
    });
    vi.spyOn(api, "getQuoteStats").mockReturnValue(pending);
    const { result, unmount } = renderHook(() => useQuoteStats([SYMBOL]), { wrapper });
    expect(result.current.stats[SYMBOL]?.last).toBe(1.0865);
    expect(result.current.lastKnown).toBe(true);
    // Fresh stats arrive: the cache clears at once.
    await act(async () => {
      resolveStats(base);
    });
    await waitFor(() => expect(result.current.lastKnown).toBe(false));
    expect(result.current.stats[SYMBOL]?.last).toBe(1.0871);
    // The fresh poll is now the cached last-known for the next load.
    expect(readLastKnownStats()?.stats[SYMBOL]?.last).toBe(1.0871);
    unmount();
  });

  it("ignores a cache saved under a different feed mode", () => {
    const { wrapper } = setup();
    writeLastKnownStats({ [SYMBOL]: base }, "backup");
    vi.spyOn(api, "getQuoteStats").mockReturnValue(new Promise(() => {}));
    const { result, unmount } = renderHook(() => useQuoteStats([SYMBOL]), { wrapper });
    expect(result.current.stats[SYMBOL]).toBeUndefined();
    expect(result.current.lastKnown).toBe(false);
    unmount();
  });

  it("merges a 1-symbol poll into the stored record instead of wiping it", () => {
    writeLastKnownStats({ [SYMBOL]: base }, "relay");
    writeLastKnownStats(
      { "FX:GBPUSD": { ...base, symbol: "FX:GBPUSD", last: 1.302 } },
      "relay",
    );
    const cached = readLastKnownStats();
    expect(cached?.stats[SYMBOL]?.last).toBe(1.0871);
    expect(cached?.stats["FX:GBPUSD"]?.last).toBe(1.302);
  });

  it("replaces the record when the feed mode changes", () => {
    writeLastKnownStats({ [SYMBOL]: base }, "relay");
    writeLastKnownStats(
      { "FX:GBPUSD": { ...base, symbol: "FX:GBPUSD", last: 1.302 } },
      "backup",
    );
    const cached = readLastKnownStats();
    expect(cached?.stats[SYMBOL]).toBeUndefined();
    expect(cached?.stats["FX:GBPUSD"]?.last).toBe(1.302);
    expect(cached?.feedMode).toBe("backup");
  });

  it("drops invalid entries and corrupt JSON", () => {
    localStorage.setItem(
      LAST_KNOWN_STATS_KEY,
      JSON.stringify({
        stats: {
          [SYMBOL]: { last: "not-a-number" },
          "FX:GBPUSD": { ...base, symbol: "FX:GBPUSD", last: 1.302 },
        },
      }),
    );
    const cached = readLastKnownStats();
    expect(cached?.stats[SYMBOL]).toBeUndefined();
    expect(cached?.stats["FX:GBPUSD"]?.last).toBe(1.302);
    localStorage.setItem(LAST_KNOWN_STATS_KEY, "{not json");
    expect(readLastKnownStats()).toBeNull();
  });
});
