import { describe, expect, it } from "vitest";
import { replayFollowsAtEdge } from "../pages/trading/utils.ts";

// Replay pan snap-back (owner video, 3 Dec 2026): during replay playback
// the user dragged the newest bar to the middle of the pane and the next
// tick snapped the view back so the newest bar sat at the top-right edge
// again. The cause was the follow test: `showsLatest` is true whenever the
// newest bar is anywhere on screen, so the data effect re-anchored with
// scrollToLatest on every tick. The replay follow now needs the view
// anchored at the right edge (replayFollowsAtEdge); the ChartPanel data
// effect only moves the view when this returns true, so a false here means
// the visible range survives the tick unchanged.

const MARGIN = 6; // rightMarginBars for non-1m timeframes

describe("replayFollowsAtEdge", () => {
  it("follows while the view is anchored at the right edge", () => {
    // scrollToLatest leaves the newest bar `margin` bars from the edge.
    const last = 99;
    expect(replayFollowsAtEdge({ from: last + MARGIN - 240, to: last + MARGIN }, 100, MARGIN)).toBe(true);
    // A 1-bar rounding slack either way still counts as anchored.
    expect(replayFollowsAtEdge({ from: 0, to: last + MARGIN + 1 }, 100, MARGIN)).toBe(true);
    expect(replayFollowsAtEdge({ from: 0, to: last - 1 }, 100, MARGIN)).toBe(true);
  });

  it("stops following after a manual pan drags the newest bar to the middle", () => {
    // The user drags the chart so the newest bar sits mid-pane: the range
    // extends far past the newest bar. The old test saw the newest bar on
    // screen and snapped the view back; the anchored test must say no.
    const last = 99;
    expect(replayFollowsAtEdge({ from: 0, to: last + MARGIN + 50 }, 100, MARGIN)).toBe(false);
    expect(replayFollowsAtEdge({ from: 0, to: last + MARGIN + 3 }, 100, MARGIN)).toBe(false);
  });

  it("a panned view survives the next replay tick unchanged", () => {
    // Simulate the reported sequence: anchored playback, user drags the
    // newest bar to the middle, one more bar arrives. The follow decision
    // must be false both before and after the new bar, so the effect makes
    // no setVisibleLogicalRange call and the range is untouched.
    let barCount = 100;
    let range = { from: 99 + MARGIN - 240, to: 99 + MARGIN };
    expect(replayFollowsAtEdge(range, barCount, MARGIN)).toBe(true);
    // The drag: the whole range moves right by 50 bars.
    range = { from: range.from + 50, to: range.to + 50 };
    expect(replayFollowsAtEdge(range, barCount, MARGIN)).toBe(false);
    // Next replay tick: one more bar, same range.
    barCount = 101;
    expect(replayFollowsAtEdge(range, barCount, MARGIN)).toBe(false);
  });

  it("stops following once the newest bar is scrolled off screen", () => {
    expect(replayFollowsAtEdge({ from: 0, to: 50 }, 100, MARGIN)).toBe(false);
  });

  it("re-engages when the user scrolls back to the right edge", () => {
    // Panned away, then scrolled back so the newest bar is at the margin.
    expect(replayFollowsAtEdge({ from: 0, to: 99 + MARGIN + 50 }, 100, MARGIN)).toBe(false);
    expect(replayFollowsAtEdge({ from: 0, to: 99 + MARGIN }, 100, MARGIN)).toBe(true);
  });

  it("follows with no view yet, so starting a replay lands on the cursor bar", () => {
    expect(replayFollowsAtEdge(null, 100, MARGIN)).toBe(true);
    expect(replayFollowsAtEdge(null, 0, MARGIN)).toBe(true);
  });

  it("uses the 1m right margin", () => {
    expect(replayFollowsAtEdge({ from: 0, to: 99 + 10 }, 100, 10)).toBe(true);
    expect(replayFollowsAtEdge({ from: 0, to: 99 + 10 + 5 }, 100, 10)).toBe(false);
  });
});
