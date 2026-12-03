import { describe, expect, it } from "vitest";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// A-033 (owner's real-TradingView video, 3 Dec 2026): the measured
// handle-purpose table for the Long/Short position tool. Each handle moves
// exactly ONE thing — the left edge is the fixed start time, so its three
// handles are level-only; the mid-right handle is time-only; the right
// corners have no handles at all. The de650fe mapping (left corners
// time+level, right corners as handles) was wrong for positions and is
// reverted here. The Short mirrors the Long (target below the entry, stop
// above), with the same purposes.

function position(id: string, side: "long" | "short"): ResolvedEntry {
  // Long: entry y=200, target y=150 (above), stop y=250 (below).
  // Short: entry y=200, target y=250 (below), stop y=150 (above).
  const yTarget = side === "long" ? 150 : 250;
  const yStop = side === "long" ? 250 : 150;
  return {
    d: { id, type: "position", side, color: "#808080" } as DrawingLine,
    x1: 100, y1: 200, x2: 300, y2: 200,
    yTarget, yStop,
    state: "normal",
  };
}

describe("A-033 position handles: each handle moves exactly what TradingView's moves", () => {
  it.each(["long", "short"] as const)("top-left sets the target level only (%s)", (side) => {
    const e = position("pos", side);
    const yTarget = side === "long" ? 150 : 250;
    expect(hitTest([e], { x: 100, y: yTarget })?.region).toEqual({
      kind: "point",
      timeKey: null,
      priceKey: "targetPrice",
    });
  });

  it.each(["long", "short"] as const)("mid-left circle sets the entry level only (%s)", (side) => {
    const e = position("pos", side);
    expect(hitTest([e], { x: 100, y: 200 })?.region).toEqual({
      kind: "point",
      timeKey: null,
      priceKey: "price",
    });
  });

  it.each(["long", "short"] as const)("bottom-left sets the stop level only (%s)", (side) => {
    const e = position("pos", side);
    const yStop = side === "long" ? 250 : 150;
    expect(hitTest([e], { x: 100, y: yStop })?.region).toEqual({
      kind: "point",
      timeKey: null,
      priceKey: "stopPrice",
    });
  });

  it.each(["long", "short"] as const)("mid-right sets the end time only (%s)", (side) => {
    const e = position("pos", side);
    expect(hitTest([e], { x: 300, y: 200 })?.region).toEqual({
      kind: "point",
      timeKey: "time2",
      priceKey: null,
    });
  });

  it.each(["long", "short"] as const)("the right corners have no handles — they are body (%s)", (side) => {
    const e = position("pos", side);
    const yTarget = side === "long" ? 150 : 250;
    const yStop = side === "long" ? 250 : 150;
    // A grab at either right corner moves the whole position (body drag),
    // exactly as on TradingView, which draws no handle there.
    expect(hitTest([e], { x: 300, y: yTarget })).toEqual({ id: "pos", region: { kind: "body" } });
    expect(hitTest([e], { x: 300, y: yStop })).toEqual({ id: "pos", region: { kind: "body" } });
  });

  it("there are exactly four handles: no other point on the box is a handle", () => {
    const e = position("pos", "long");
    // The top and bottom edges, away from the handles, are body.
    expect(hitTest([e], { x: 200, y: 150 })).toEqual({ id: "pos", region: { kind: "body" } });
    expect(hitTest([e], { x: 200, y: 250 })).toEqual({ id: "pos", region: { kind: "body" } });
    // The inside of the box is body.
    expect(hitTest([e], { x: 200, y: 200 })).toEqual({ id: "pos", region: { kind: "body" } });
  });
});
