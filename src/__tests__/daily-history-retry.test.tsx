import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDemoAdapter } from "@/adapter/demo";
import { __clearAdapter, setAdapter } from "@/adapter/registry";
import { useQuoteStats, useSymbolDaily } from "../market/hooks.ts";
import type { QuoteStats } from "../market/types.ts";
import { api } from "../services/api.ts";
import type { Candle } from "../services/schemas.ts";

const SYMBOL = "FX:EURUSD";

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

/** 300 plausible daily bars (enough for the details computations). */
function dailyBars(): Candle[] {
  return Array.from({ length: 300 }, (_, i) => ({
    time: 1650229200 + i * 86400,
    open: 1.08 + i * 0.0001,
    high: 1.082 + i * 0.0001,
    low: 1.078 + i * 0.0001,
    close: 1.08 + i * 0.0001,
    volume: 100000 + i,
  }));
}

function setup() {
  // Default retry:false here proves the hook's own retry count applies,
  // not the client's — the hook sets retry: 3 itself.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper };
}

beforeEach(() => {
  localStorage.clear();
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

describe("useSymbolDaily recovery", () => {
  it("rides out transient relay 502s (the first-load burst 429) and returns the bars", async () => {
    const { wrapper } = setup();
    vi.spyOn(api, "getQuoteStats").mockResolvedValue(base);
    // The relay rate-limits under the burst: the first two history
    // attempts fail with 502, the third succeeds once the relay recovers.
    const candles = vi
      .spyOn(api, "getCandles")
      .mockRejectedValueOnce(new Error("relay returned HTTP 502"))
      .mockRejectedValueOnce(new Error("relay returned HTTP 502"))
      .mockResolvedValue(dailyBars());
    const { result, unmount } = renderHook(
      () => {
        const stats = useQuoteStats([SYMBOL]);
        const daily = useSymbolDaily(SYMBOL);
        return { stats, daily };
      },
      { wrapper },
    );
    // Stats settle first (the stagger), then the daily load fires.
    await waitFor(() => expect(result.current.stats.stats[SYMBOL]?.last).toBe(1.0871));
    await waitFor(() => expect(result.current.daily.bars.length).toBe(300), { timeout: 15000 });
    expect(result.current.daily.loading).toBe(false);
    expect(result.current.daily.error).toBeNull();
    expect(candles).toHaveBeenCalledWith(SYMBOL, "1d", 1200);
    unmount();
  }, 15000);

  it("surfaces a persistent failure as an error (never silently empty) and recovers on refetch", async () => {
    const { wrapper } = setup();
    vi.spyOn(api, "getQuoteStats").mockResolvedValue(base);
    const candles = vi.spyOn(api, "getCandles").mockRejectedValue(new Error("relay unreachable"));
    const { result, unmount } = renderHook(
      () => {
        const stats = useQuoteStats([SYMBOL]);
        const daily = useSymbolDaily(SYMBOL);
        return { stats, daily };
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.stats.stats[SYMBOL]?.last).toBe(1.0871));
    // All retries exhaust: the hook reports the error instead of
    // pretending there is simply no history.
    await waitFor(() => expect(result.current.daily.error).not.toBeNull(), { timeout: 15000 });
    expect(result.current.daily.bars).toEqual([]);
    expect(result.current.daily.loading).toBe(false);
    // The relay recovers; a manual refetch loads the bars.
    candles.mockResolvedValue(dailyBars());
    result.current.daily.refetch();
    await waitFor(() => expect(result.current.daily.bars.length).toBe(300), { timeout: 10000 });
    expect(result.current.daily.error).toBeNull();
    unmount();
  }, 25000);
});
