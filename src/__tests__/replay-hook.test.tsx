import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mergeReplayCandles, useReplay } from "@/replay/useReplay";
import type { Candle } from "@/services/schemas";

const candle = (time: number, close = 100): Candle => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume: 1,
});

/** `n` 1m bars from `start`, drifting up by 1 per bar. */
function series(n: number, start = 0): Candle[] {
  return Array.from({ length: n }, (_, i) => candle(start + 60 * i, 100 + i));
}

beforeEach(() => localStorage.clear());

describe("useReplay picking (issue #18 D1)", () => {
  it("starts on a scroll-loaded bar, not the oldest loaded bar", async () => {
    const extra = series(50, 0); // times 0..2940, scroll-loaded
    const deep = series(100, 3000); // times 3000..8940, deep-loaded
    const merged = mergeReplayCandles({ view: "X:15m", bars: extra }, "X:15m", deep)!;
    expect(merged).toHaveLength(150);

    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: merged, contractSize: 1 }),
    );
    await act(async () => {
      expect(await result.current.startAt(1800)).toBe("started");
    });
    expect(result.current.snapshot?.state).toMatchObject({ index: 30, cursorTime: 1800, total: 150 });

    // Without the scroll-loaded bars the same pick clamps to the oldest
    // loaded bar — the defect's mechanism, pinned here so it stays visible.
    const { result: unmerged } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: deep, contractSize: 1 }),
    );
    await act(async () => {
      expect(await unmerged.current.startAt(1800)).toBe("started");
    });
    expect(unmerged.current.snapshot?.state).toMatchObject({ index: 0, cursorTime: 3000 });
  });

  it("rebases a running replay onto scroll-loaded bars at the same moment", async () => {
    const deep = series(100, 3000);
    const { result, rerender } = renderHook(
      ({ candles }: { candles: Candle[] }) =>
        useReplay({ symbol: "X", timeframe: "15m", candles, contractSize: 1 }),
      { initialProps: { candles: deep } },
    );
    await act(async () => {
      await result.current.startAt(6000);
    });
    expect(result.current.snapshot?.state).toMatchObject({ index: 50, cursorTime: 6000, total: 100 });

    // The user scrolls left while the replay runs: older bars arrive.
    const merged = mergeReplayCandles({ view: "X:15m", bars: series(50, 0) }, "X:15m", deep)!;
    rerender({ candles: merged });
    expect(result.current.snapshot?.state).toMatchObject({ index: 100, cursorTime: 6000, total: 150 });
  });

  it("refuses to start with no bars", async () => {
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: [], contractSize: 1 }),
    );
    await act(async () => {
      expect(await result.current.startAt(0)).toBe("unavailable");
    });
    expect(result.current.snapshot).toBeNull();
  });
});

describe("useReplay exit (issue #18 D5)", () => {
  it("tells onClosed about the positions settled on exit, at the cursor bar", async () => {
    const onClosed = vi.fn();
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: series(10), contractSize: 1, onClosed }),
    );
    await act(async () => {
      await result.current.startAt(0);
    });
    act(() => {
      result.current.order("BUY", 1);
    });
    act(() => {
      result.current.exit();
    });
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(onClosed.mock.calls[0]![0]).toEqual([
      expect.objectContaining({ reason: "session", exitPrice: 100, exitTime: 0 }),
    ]);
  });
});

describe("useReplay same-length corrections and timeframe switching (issue #18)", () => {
  it("rebases a running replay onto a same-length corrected dataset", async () => {
    const deep = series(100, 3000);
    const { result, rerender } = renderHook(
      ({ candles }: { candles: Candle[] }) =>
        useReplay({ symbol: "X", timeframe: "15m", candles, contractSize: 1 }),
      { initialProps: { candles: deep } },
    );
    await act(async () => {
      await result.current.startAt(6000);
    });
    expect(result.current.snapshot?.state).toMatchObject({ index: 50, cursorTime: 6000, total: 100 });
    const corrected = deep.map((c, i) => (i === 50 ? { ...c, close: 150 } : c));
    rerender({ candles: corrected });
    expect(result.current.snapshot?.state).toMatchObject({ index: 50, cursorTime: 6000, total: 100 });
    expect(result.current.snapshot?.candles[50]?.close).toBe(150);
  });

  it("does not rebuild the engine for a byte-identical refetch", async () => {
    const { ReplayEngine } = await import("@/replay/engine");
    const spy = vi.spyOn(ReplayEngine.prototype, "rebase");
    try {
      const deep = series(100, 3000);
      const { result, rerender } = renderHook(
        ({ candles }: { candles: Candle[] }) =>
          useReplay({ symbol: "X", timeframe: "15m", candles, contractSize: 1 }),
        { initialProps: { candles: deep } },
      );
      await act(async () => {
        await result.current.startAt(6000);
      });
      spy.mockClear();
      rerender({ candles: deep.map((c) => ({ ...c })) });
      expect(spy).not.toHaveBeenCalled();
      expect(result.current.snapshot?.state).toMatchObject({ index: 50, cursorTime: 6000 });
      const corrected = deep.map((c, i) => (i === 10 ? { ...c, close: 999 } : c));
      rerender({ candles: corrected });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("a shorter corrected dataset still rebases", async () => {
    const deep = series(100, 3000);
    const { result, rerender } = renderHook(
      ({ candles }: { candles: Candle[] }) =>
        useReplay({ symbol: "X", timeframe: "15m", candles, contractSize: 1 }),
      { initialProps: { candles: deep } },
    );
    await act(async () => {
      await result.current.startAt(6000);
    });
    rerender({ candles: deep.slice(0, 90) });
    expect(result.current.snapshot?.state).toMatchObject({ total: 90, cursorTime: 6000 });
  });

  it("switching 15m → 1h → 15m applies each overlapping bar exactly once", async () => {
    const bars15 = series(100, 3000);
    const bars1h = Array.from({ length: 20 }, (_, i) => candle(i * 3600, 500 + i));
    const { result, rerender } = renderHook(
      ({ candles, timeframe }: { candles: Candle[]; timeframe: string }) =>
        useReplay({ symbol: "X", timeframe, candles, contractSize: 1 }),
      { initialProps: { candles: bars15, timeframe: "15m" } },
    );
    await act(async () => {
      await result.current.startAt(6000);
    });
    expect(result.current.snapshot?.state).toMatchObject({ index: 50, cursorTime: 6000, total: 100 });
    rerender({ candles: bars1h, timeframe: "1h" });
    expect(result.current.snapshot?.state.total).toBe(20);
    // Return to 15m with the same bars plus one corrected close in the overlap.
    // (The cursor re-derives from the 1h bar end on rebase — the engine-level
    // test pins exact preservation for aligned rebases; here we pin that the
    // round trip neither duplicates bars nor loses the correction.)
    const corrected15 = bars15.map((c, i) => (i === 50 ? { ...c, close: 150 } : c));
    rerender({ candles: corrected15, timeframe: "15m" });
    const snap = result.current.snapshot!;
    expect(snap.state.total).toBe(100);
    expect(new Set(snap.candles.map((c) => c.time)).size).toBe(snap.candles.length);
    expect(snap.candles.find((c) => c.time === 6000)?.close).toBe(150);
    // The stale-extra path: merging stale scroll bars over the fresh load
    // still yields each timestamp once, fresh wins.
    const merged = mergeReplayCandles(
      { view: "X:15m", bars: bars15.map((c, i) => (i === 50 ? { ...c, close: 100 } : c)) },
      "X:15m",
      corrected15,
    )!;
    expect(merged).toHaveLength(100);
    expect(merged[50]!.close).toBe(150);
  });
});
