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
  it("starts on a scroll-loaded bar, not the oldest loaded bar", () => {
    const extra = series(50, 0); // times 0..2940, scroll-loaded
    const deep = series(100, 3000); // times 3000..8940, deep-loaded
    const merged = mergeReplayCandles({ view: "X:15m", bars: extra }, "X:15m", deep)!;
    expect(merged).toHaveLength(150);

    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: merged, contractSize: 1 }),
    );
    let started = false;
    act(() => {
      started = result.current.startAt(1800);
    });
    expect(started).toBe(true);
    expect(result.current.snapshot?.state).toMatchObject({ index: 30, cursorTime: 1800, total: 150 });

    // Without the scroll-loaded bars the same pick clamps to the oldest
    // loaded bar — the defect's mechanism, pinned here so it stays visible.
    const { result: unmerged } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: deep, contractSize: 1 }),
    );
    act(() => {
      started = unmerged.current.startAt(1800);
    });
    expect(started).toBe(true);
    expect(unmerged.current.snapshot?.state).toMatchObject({ index: 0, cursorTime: 3000 });
  });

  it("rebases a running replay onto scroll-loaded bars at the same moment", () => {
    const deep = series(100, 3000);
    const { result, rerender } = renderHook(
      ({ candles }: { candles: Candle[] }) =>
        useReplay({ symbol: "X", timeframe: "15m", candles, contractSize: 1 }),
      { initialProps: { candles: deep } },
    );
    act(() => {
      result.current.startAt(6000);
    });
    expect(result.current.snapshot?.state).toMatchObject({ index: 50, cursorTime: 6000, total: 100 });

    // The user scrolls left while the replay runs: older bars arrive.
    const merged = mergeReplayCandles({ view: "X:15m", bars: series(50, 0) }, "X:15m", deep)!;
    rerender({ candles: merged });
    expect(result.current.snapshot?.state).toMatchObject({ index: 100, cursorTime: 6000, total: 150 });
  });

  it("refuses to start with no bars", () => {
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: [], contractSize: 1 }),
    );
    let started = true;
    act(() => {
      started = result.current.startAt(0);
    });
    expect(started).toBe(false);
    expect(result.current.snapshot).toBeNull();
  });
});

describe("useReplay exit (issue #18 D5)", () => {
  it("tells onClosed about the positions settled on exit, at the cursor bar", () => {
    const onClosed = vi.fn();
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: series(10), contractSize: 1, onClosed }),
    );
    act(() => {
      result.current.startAt(0);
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
