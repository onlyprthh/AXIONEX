import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReplay, type ReplayController } from "@/replay/useReplay";
import { ReplayToolbarRow } from "../pages/chart/ChartControlsBar.tsx";
import { replayFollowsAtEdge } from "../pages/trading/utils.ts";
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
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

/** Start a replay on the bar at `time` (index 50 for time 3000 in a 100-bar series). */
async function startAt(result: { current: ReplayController }, time: number) {
  await act(async () => {
    expect(await result.current.startAt(time)).toBe("started");
  });
}

/** Switch to fake timers and reverse at 10 bars/sec (1 bar per 100 ms tick). */
function startReversing(result: { current: ReplayController }) {
  act(() => {
    result.current.setSpeed(10);
  });
  vi.useFakeTimers();
  act(() => {
    result.current.reverse();
  });
  expect(result.current.playing).toBe(true);
  expect(result.current.direction).toBe("reverse");
}

describe("useReplay reverse play (A-041)", () => {
  it("reverse play steps bars backwards at the replay speed", async () => {
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: series(100), contractSize: 1 }),
    );
    await startAt(result, 3000);
    expect(result.current.snapshot?.state.index).toBe(50);
    startReversing(result);
    act(() => {
      vi.advanceTimersByTime(350);
    });
    // 10 bars/sec = 1 bar per 100 ms tick: 3 ticks in 350 ms.
    expect(result.current.snapshot?.state).toMatchObject({ index: 47, cursorTime: 2820, total: 100 });
    // The replayed series shrinks as the cursor moves back.
    expect(result.current.snapshot?.candles).toHaveLength(48);
    act(() => {
      result.current.pause();
    });
  });

  it("reverse then forward resumes correctly from the reversed position", async () => {
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: series(100), contractSize: 1 }),
    );
    await startAt(result, 3000);
    startReversing(result);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current.snapshot?.state.index).toBe(47);
    act(() => {
      result.current.play();
    });
    expect(result.current.direction).toBe("forward");
    expect(result.current.playing).toBe(true);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(result.current.snapshot?.state).toMatchObject({ index: 49, cursorTime: 2940 });
    act(() => {
      result.current.pause();
    });
  });

  it("pause stops reverse play", async () => {
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: series(100), contractSize: 1 }),
    );
    await startAt(result, 3000);
    startReversing(result);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(result.current.snapshot?.state.index).toBe(48);
    act(() => {
      result.current.pause();
    });
    expect(result.current.playing).toBe(false);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current.snapshot?.state.index).toBe(48);
  });

  it("play while reversing switches to forward play", async () => {
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: series(100), contractSize: 1 }),
    );
    await startAt(result, 3000);
    startReversing(result);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(result.current.snapshot?.state.index).toBe(49);
    act(() => {
      result.current.play();
    });
    expect(result.current.direction).toBe("forward");
    expect(result.current.playing).toBe(true);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(result.current.snapshot?.state.index).toBe(51);
    act(() => {
      result.current.pause();
    });
  });

  it("reverse while playing forward switches to reverse", async () => {
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: series(100), contractSize: 1 }),
    );
    await startAt(result, 3000);
    act(() => {
      result.current.setSpeed(10);
    });
    vi.useFakeTimers();
    act(() => {
      result.current.play();
    });
    expect(result.current.direction).toBe("forward");
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(result.current.snapshot?.state.index).toBe(52);
    act(() => {
      result.current.reverse();
    });
    expect(result.current.direction).toBe("reverse");
    expect(result.current.playing).toBe(true);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(result.current.snapshot?.state.index).toBe(50);
    act(() => {
      result.current.pause();
    });
  });

  it("reverse does nothing at the first bar", async () => {
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: series(100), contractSize: 1 }),
    );
    await startAt(result, 0);
    expect(result.current.snapshot?.state.index).toBe(0);
    act(() => {
      result.current.reverse();
    });
    expect(result.current.playing).toBe(false);
    expect(result.current.direction).toBe("forward");
    expect(result.current.snapshot?.state.index).toBe(0);
  });

  it("reverse play stops at the first bar and goes no further", async () => {
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: series(100), contractSize: 1 }),
    );
    await startAt(result, 120);
    expect(result.current.snapshot?.state.index).toBe(2);
    startReversing(result);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current.snapshot?.state.index).toBe(0);
    expect(result.current.playing).toBe(false);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current.snapshot?.state.index).toBe(0);
  });

  it("exiting replay after reversing leaves the hook off, forward and stopped", async () => {
    const { result } = renderHook(() =>
      useReplay({ symbol: "X", timeframe: "15m", candles: series(100), contractSize: 1 }),
    );
    await startAt(result, 3000);
    startReversing(result);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(result.current.snapshot?.state.index).toBe(49);
    act(() => {
      result.current.exit();
    });
    // Mode off means the host shows the full series again; the snapshot
    // (the truncated replayed series) is gone and nothing keeps playing.
    expect(result.current.mode).toBe("off");
    expect(result.current.snapshot).toBeNull();
    expect(result.current.playing).toBe(false);
    expect(result.current.direction).toBe("forward");
  });
});

describe("replay follow across a reverse tick (A-041)", () => {
  it("an anchored view stays anchored when the series shrinks by one bar", () => {
    const margin = 10;
    // scrollToLatest leaves the newest bar at the right margin: to = last + margin.
    const anchored = { from: 0, to: 99 + margin };
    expect(replayFollowsAtEdge(anchored, 100, margin)).toBe(true);
    // One reverse tick: the series shrinks to 99 bars and the newest bar is
    // one earlier, but the same view is still at the edge (the window's
    // upper bound is last + margin + 1, inclusive) — follow continues.
    expect(replayFollowsAtEdge(anchored, 99, margin)).toBe(true);
  });

  it("a panned view does not snap on a reverse tick", () => {
    const margin = 10;
    const pannedLeft = { from: 0, to: 50 };
    expect(replayFollowsAtEdge(pannedLeft, 100, margin)).toBe(false);
    expect(replayFollowsAtEdge(pannedLeft, 99, margin)).toBe(false);
    const pannedRight = { from: 0, to: 130 };
    expect(replayFollowsAtEdge(pannedRight, 100, margin)).toBe(false);
    expect(replayFollowsAtEdge(pannedRight, 99, margin)).toBe(false);
  });
});

describe("ReplayToolbar reverse button (A-041)", () => {
  let controller: ReplayController | null = null;
  function Harness({ candles }: { candles: Candle[] }) {
    const replay = useReplay({ symbol: "X", timeframe: "15m", candles, contractSize: 1 });
    controller = replay;
    return (
      <ReplayToolbarRow
        replay={replay}
        timeframe="15m"
        onTimeframe={() => {}}
        onFirst={() => {}}
        onRandom={() => {}}
        onDate={() => {}}
      />
    );
  }

  it("starts reverse play and shows its active state while reversing", async () => {
    render(<Harness candles={series(100)} />);
    await act(async () => {
      expect(await controller!.startAt(3000)).toBe("started");
    });
    const reverseButton = screen.getByRole("button", { name: "Play in reverse" });
    expect(reverseButton).toBeEnabled();
    fireEvent.click(reverseButton);
    expect(controller!.direction).toBe("reverse");
    expect(controller!.playing).toBe(true);
    // The button now pauses reverse and shows the active state.
    const pausing = screen.getByRole("button", { name: "Pause reverse" });
    expect(pausing).toHaveAttribute("aria-pressed", "true");
    expect(pausing).toHaveClass("bg-secondary");
    act(() => {
      controller!.pause();
    });
  });

  it("is disabled at the first bar", async () => {
    render(<Harness candles={series(100)} />);
    await act(async () => {
      expect(await controller!.startAt(0)).toBe("started");
    });
    expect(screen.getByRole("button", { name: "Play in reverse" })).toBeDisabled();
  });

  it("pressing play while reversing switches to forward play", async () => {
    render(<Harness candles={series(100)} />);
    await act(async () => {
      expect(await controller!.startAt(3000)).toBe("started");
    });
    fireEvent.click(screen.getByRole("button", { name: "Play in reverse" }));
    expect(controller!.direction).toBe("reverse");
    fireEvent.click(screen.getByRole("button", { name: "Play (Shift + ↓)" }));
    expect(controller!.direction).toBe("forward");
    expect(controller!.playing).toBe(true);
    act(() => {
      controller!.pause();
    });
  });
});
