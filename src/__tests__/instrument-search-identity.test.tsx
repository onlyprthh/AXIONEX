import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInstrumentSearch } from "../market/hooks.ts";
import { createDemoAdapter } from "../adapter/demo.ts";
import { setAdapter, __clearAdapter } from "../adapter/registry.ts";
import type { InstrumentGroup } from "../market/feeds/instrumentSearch.ts";

type Result = { groups: InstrumentGroup[]; total: number; errors: string[] };
function response(key: string): Result {
  return { groups: [{ key, name: key, category: "CRYPTO", sources: [] }], total: 1, errors: [] };
}
function setup() {
  vi.useFakeTimers();
  const requests: { query: string; source?: string; resolve: (value: Result) => void; signal?: AbortSignal }[] = [];
  const demo = createDemoAdapter();
  const marketData = { ...demo.marketData,
    searchInstruments: (query: string, _category?: string, source?: string, signal?: AbortSignal) =>
      new Promise<Result>(resolve => requests.push({ query, source, resolve, signal })),
  };
  setAdapter({ ...demo, marketData });
  return requests;
}
afterEach(() => { __clearAdapter(); vi.useRealTimers(); });

describe("instrument search result identity", () => {
  it("removes previous results before debounce and rejects late provider answers", async () => {
    const requests = setup();
    const { result, rerender, unmount } = renderHook(({ query }) => useInstrumentSearch(query), { initialProps: { query: "" } });
    await act(async () => { requests[0]!.resolve(response("BTCUSD")); });
    expect(result.current.groups[0]?.key).toBe("BTCUSD");
    rerender({ query: "ETHUSDT" });
    expect(result.current).toEqual({ groups: [], total: 0, errors: [], loading: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(70); });
    expect(requests[1]?.query).toBe("ETHUSDT");
    rerender({ query: "SOLUSDT" });
    await act(async () => { requests[1]!.resolve(response("ETHUSD")); });
    expect(result.current.groups).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(70); });
    await act(async () => { requests[2]!.resolve(response("SOLUSD")); });
    expect(result.current.groups[0]?.key).toBe("SOLUSD");
    expect(result.current.loading).toBe(false);
    rerender({ query: " SOLUSDT " });
    await act(async () => { await vi.advanceTimersByTimeAsync(70); });
    expect(result.current.loading).toBe(false);
    expect(requests).toHaveLength(3);
    unmount();
  });

  it("invalidates results immediately when the source or category changes", async () => {
    const requests = setup();
    const { result, rerender, unmount } = renderHook(({ source, category }) => useInstrumentSearch("BTC", category, source), {
      initialProps: { source: "bybit", category: "crypto" },
    });
    await act(async () => { requests[0]!.resolve(response("BTCUSD")); });
    rerender({ source: "binance", category: "crypto" });
    expect(result.current.groups).toEqual([]);
    expect(requests[0]?.signal?.aborted).toBe(true);
    rerender({ source: "binance", category: "forex" });
    await act(async () => { requests[1]!.resolve(response("BTCUSD")); });
    expect(result.current.groups).toEqual([]);
    await act(async () => { requests[2]!.resolve(response("EURUSD")); });
    expect(result.current.groups[0]?.key).toBe("EURUSD");
    unmount();
  });
});
