import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../services/api.ts";
import type { MarketDataCandlesPayload } from "../services/api.ts";
import { queryKeys, useChartHistory, useChartHistoryState } from "../services/queries.ts";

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
  it("retains the first request and deepens at the next frame after its bars arrive", async () => {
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

    await act(() => vi.advanceTimersByTimeAsync(40));
    expect(load.mock.calls.map(([, , limit]) => limit)).toEqual([400, 8000]);
    await act(() => vi.advanceTimersByTimeAsync(5));
    expect(result.current?.candles[0]?.close).toBe(2);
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


it("does not replace a longer first-paint window with shorter deep history", async () => {
  vi.useFakeTimers();
  const { load, wrapper, client } = setup();
  const first = payload(2);
  first.candles = [ { ...first.candles[0]!, time: 30, timestamp: 30000 }, ...first.candles ];
  load.mockResolvedValueOnce(first).mockResolvedValue(payload(3));
  const { result, unmount } = renderHook(() => useChartHistory("FX:EURUSD", "15m", 400, 8000), { wrapper });
  await act(() => vi.advanceTimersByTimeAsync(10));
  await act(() => vi.advanceTimersByTimeAsync(420));
  expect(load.mock.calls.map(([, , limit]) => limit)).toEqual([400, 8000]);
  expect(result.current?.candles).toEqual(first.candles);
  unmount();
  client.clear();
});


it("does not retain candles belonging to a different history provider", async () => {
  vi.useFakeTimers();
  const { load, wrapper, client } = setup();
  const first = payload(2);
  first.metadata.historyProvider = "deriv";
  first.candles = [{...first.candles[0]!,time:30,timestamp:30000},...first.candles];
  const second = payload(3);
  second.metadata.historyProvider = "biquote";
  load.mockResolvedValueOnce(first).mockResolvedValue(second);
  const { result, unmount } = renderHook(() => useChartHistory("FX:EURUSD", "15m", 400, 8000), {wrapper});
  await act(() => vi.advanceTimersByTimeAsync(10));
  expect(result.current?.candles).toEqual(first.candles);
  await act(() => vi.advanceTimersByTimeAsync(420));
  expect(load.mock.calls.map(([, , limit]) => limit)).toEqual([400, 8000]);
  await act(() => vi.advanceTimersByTimeAsync(10));
  expect(result.current?.metadata.historyProvider).toBe("biquote");
  expect(result.current?.candles).toEqual(second.candles);
  unmount();
  client.clear();
});

it("exposes a failed first window as an error so the loading chip can clear (bughunt #4)", async () => {
  vi.useFakeTimers();
  const { load, wrapper, client } = setup();
  load.mockRejectedValue(new Error("relay down"));
  const { result, unmount } = renderHook(() => useChartHistoryState("FX:EURUSD", "15m", 400, 8000), { wrapper });
  await act(() => vi.advanceTimersByTimeAsync(10));
  expect(result.current.loading).toBe(false);
  expect(result.current.data).toBeUndefined();
  expect(result.current.error).toBeInstanceOf(Error);
  expect(result.current.error?.message).toBe("relay down");
  unmount();
  client.clear();
});
