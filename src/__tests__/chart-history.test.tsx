import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../services/api.ts";
import type { MarketDataCandlesPayload } from "../services/api/market-data.ts";
import { queryKeys, useChartHistory } from "../services/queries.ts";

const payload = (close: number): MarketDataCandlesPayload => ({
  candles: [{ time: 60, timestamp: 60_000, open: close, high: close, low: close, close }],
  metadata: { historicalCoverageStart: null, isPartial: false, backfillQueued: false },
});

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const load = vi.spyOn(api, "getCandlesWithMeta");
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, load, wrapper };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("progressive chart history", () => {
  it("retains the first request beyond 400 ms and deepens only after its bars arrive", async () => {
    vi.useFakeTimers();
    const { load, wrapper } = setup();
    let resolve!: (data: MarketDataCandlesPayload) => void;
    load.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    load.mockResolvedValue(payload(2));
    const { result, unmount } = renderHook(() => useChartHistory("FX:EURUSD", "15m", 400, 8000), { wrapper });
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(load.mock.calls.map(([, , limit]) => limit)).toEqual([400]);
    expect(load.mock.calls[0]![4]?.aborted).toBe(false);

    await act(async () => {
      resolve(payload(1));
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(result.current?.candles[0]?.close).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(405));
    expect(load.mock.calls.map(([, , limit]) => limit)).toEqual([400, 8000]);
    await act(() => vi.advanceTimersByTimeAsync(5));
    expect(result.current?.candles[0]?.close).toBe(2);
    unmount();
  });

  it("keeps the larger first paint if deepening returns a shorter partial response", async () => {
    vi.useFakeTimers();
    const { load, wrapper } = setup();
    const shallow = payload(1);
    shallow.candles.unshift({ ...shallow.candles[0]!, time: 0, timestamp: 0 });
    const deep = payload(2);
    deep.metadata.historyShortfall = { provider: "deriv", timeframe: "15m", requested: 5000, loaded: 1, baseTimeframe: "15m", baseRequested: 5000, baseLoaded: 1, baseLimit: 32000 };
    let resolveDeep!: (data: MarketDataCandlesPayload) => void;
    load.mockResolvedValueOnce(shallow).mockImplementationOnce(() => new Promise(done => { resolveDeep = done; }));
    const { result, unmount } = renderHook(() => useChartHistory("FX:EURUSD", "15m", 400, 5000), { wrapper });
    await act(() => vi.advanceTimersByTimeAsync(10));
    await act(() => vi.advanceTimersByTimeAsync(410));
    expect(load.mock.calls.map(([, , limit]) => limit)).toEqual([400, 5000]);
    await act(async () => { resolveDeep(deep); await vi.advanceTimersByTimeAsync(5); });
    // React Query schedules observer notifications after the promise settles.
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(result.current?.candles).toHaveLength(2);
    expect(result.current?.metadata.historyShortfall?.loaded).toBe(2);
    unmount();
  });

  it("uses the exact cached deep view without fetching the shallow window again", async () => {
    const { client, load, wrapper } = setup();
    client.setQueryData([...queryKeys.market.candles("FX:EURUSD", "15m"), 8000], payload(3));
    client.setQueryData([...queryKeys.market.candles("FX:GBPUSD", "1h"), 8000], payload(4));
    const { result, rerender, unmount } = renderHook(({ symbol, timeframe }) => useChartHistory(symbol, timeframe, 400, 8000), {
      initialProps: { symbol: "FX:EURUSD", timeframe: "15m" }, wrapper,
    });
    expect(result.current?.candles[0]?.close).toBe(3);
    rerender({ symbol: "FX:GBPUSD", timeframe: "1h" });
    expect(result.current?.candles[0]?.close).toBe(4);
    expect(load).not.toHaveBeenCalled();
    unmount();
    client.clear();
  });
});
