import { describe, expect, it } from "vitest";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import type { VolumeProfileResult } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// A-029 (overlap hit-testing): when two boxes overlap, the outer box's
// body used to swallow the inner box's corner, so the inner box could
// never be grabbed. Hit-testing now prefers a handle (corner / edge /
// anchor) of ANY drawing over every drawing's body — TradingView's rule:
// the drawing whose corner you are touching is the one you get.

function rect(id: string, x1: number, y1: number, x2: number, y2: number): ResolvedEntry {
  return {
    d: { id, type: "rectangle", color: "#2962ff" } as DrawingLine,
    x1, y1, x2, y2,
    state: "normal",
  };
}

function profile(id: string, left: number, top: number, right: number, bottom: number, pts: { x: number; y: number }[]): ResolvedEntry {
  return {
    d: { id, type: "frvp", color: "#2962ff" } as DrawingLine,
    x1: left, y1: top, x2: right, y2: bottom,
    pts,
    volumeProfile: {
      left, right, top, bottom,
      label: { x: (left + right) / 2, y: (top + bottom) / 2 },
      partialHistory: false,
      result: { kind: "profile" } as unknown as VolumeProfileResult,
    },
    state: "normal",
  };
}

describe("A-029 overlapping boxes: a corner beats an overlapping body", () => {
  it("hovering the inner rectangle's corner selects the inner box, not the outer one", () => {
    // Draw order: inner first, outer on top (last-drawn wins bodies).
    const entries = [rect("inner", 200, 150, 300, 250), rect("outer", 100, 100, 400, 300)];
    expect(hitTest(entries, { x: 200, y: 150 })).toEqual({ id: "inner", region: { kind: "point", timeKey: "time", priceKey: "price" } });
    expect(hitTest(entries, { x: 300, y: 250 })).toEqual({ id: "inner", region: { kind: "point", timeKey: "time2", priceKey: "price2" } });
    // A derived corner (top-right) is a handle too.
    expect(hitTest(entries, { x: 300, y: 150 })).toEqual({ id: "inner", region: { kind: "point", timeKey: "time2", priceKey: "price" } });
    // An edge midpoint is a handle too.
    expect(hitTest(entries, { x: 250, y: 150 })).toEqual({ id: "inner", region: { kind: "point", timeKey: null, priceKey: "price" } });
  });

  it("hovering the inner profile's corner selects the inner profile, not the outer one", () => {
    const entries = [
      profile("inner", 200, 150, 400, 250, [{ x: 200, y: 150 }, { x: 400, y: 250 }]),
      profile("outer", 100, 100, 500, 300, [{ x: 100, y: 100 }, { x: 500, y: 300 }]),
    ];
    // Stored anchor corner.
    expect(hitTest(entries, { x: 200, y: 150 })).toEqual({ id: "inner", region: { kind: "vertex", index: 0 } });
    // Derived corners (not in pts): top-right maps to the time2 anchor,
    // bottom-left to the time anchor.
    expect(hitTest(entries, { x: 400, y: 150 })).toEqual({ id: "inner", region: { kind: "vertex", index: 1 } });
    expect(hitTest(entries, { x: 200, y: 250 })).toEqual({ id: "inner", region: { kind: "vertex", index: 0 } });
    expect(hitTest(entries, { x: 400, y: 250 })).toEqual({ id: "inner", region: { kind: "vertex", index: 1 } });
  });

  it("an AVP's left corners map to its single anchor", () => {
    const avp = (id: string, left: number, top: number, right: number, bottom: number, anchorY: number): ResolvedEntry => ({
      d: { id, type: "avp", color: "#2962ff" } as DrawingLine,
      x1: left, y1: anchorY, x2: null, y2: null,
      pts: [{ x: left, y: anchorY }],
      volumeProfile: {
        left, right, top, bottom,
        label: { x: (left + right) / 2, y: (top + bottom) / 2 },
        partialHistory: false,
        result: { kind: "profile" } as unknown as VolumeProfileResult,
      },
      state: "normal",
    });
    const entries = [avp("inner", 200, 150, 400, 250, 200), avp("outer", 100, 100, 500, 300, 200)];
    expect(hitTest(entries, { x: 200, y: 150 })).toEqual({ id: "inner", region: { kind: "vertex", index: 0 } });
    expect(hitTest(entries, { x: 200, y: 250 })).toEqual({ id: "inner", region: { kind: "vertex", index: 0 } });
  });

  it("bodies still resolve topmost-first when no handle is under the cursor", () => {
    const entries = [rect("inner", 200, 150, 300, 250), rect("outer", 100, 100, 400, 300)];
    // Inside both boxes, far from any corner or edge: the outer (topmost) body wins.
    expect(hitTest(entries, { x: 250, y: 200 })).toEqual({ id: "outer", region: { kind: "body" } });
    // The outer box's own corner still grabs the outer box.
    expect(hitTest(entries, { x: 100, y: 100 })).toEqual({ id: "outer", region: { kind: "point", timeKey: "time", priceKey: "price" } });
  });
});

describe("A-029 long position overlapping a volume profile: the position's handles win", () => {
  // The owner's video (XAUUSD 15m): dragging the Long Position's corner
  // moved the overlapping volume profile instead — the corner was body-only,
  // so the topmost profile's body swallowed it. The de650fe fix made all
  // six corners handles; A-033 (owner's real-TradingView video, 3 Dec 2026)
  // measured that TV has only FOUR handles — the left corners are
  // level-only, the mid-right handle is time-only, and the right corners
  // have no handles at all (a grab there is a body drag). So the overlap
  // fix now protects the four real handles: they beat any body underneath,
  // and the right corners stay body-only exactly as on TradingView (a
  // profile on top wins there, as it does on TV).
  function position(id: string): ResolvedEntry {
    return {
      d: { id, type: "position", side: "long", color: "#808080" } as DrawingLine,
      x1: 100, y1: 200, x2: 300, y2: 200,
      yTarget: 150, yStop: 250,
      state: "normal",
    };
  }

  it("the position's four handles grab the position, not the profile underneath", () => {
    const entries = [
      position("pos"),
      profile("outer", 150, 100, 350, 300, [{ x: 150, y: 100 }, { x: 350, y: 300 }]),
    ];
    // Left corners: level-only handles (A-033).
    expect(hitTest(entries, { x: 100, y: 150 })).toEqual({ id: "pos", region: { kind: "point", timeKey: null, priceKey: "targetPrice" } });
    expect(hitTest(entries, { x: 100, y: 250 })).toEqual({ id: "pos", region: { kind: "point", timeKey: null, priceKey: "stopPrice" } });
    // Entry circle (left) is level-only; mid-right square is time-only.
    expect(hitTest(entries, { x: 100, y: 200 })).toEqual({ id: "pos", region: { kind: "point", timeKey: null, priceKey: "price" } });
    expect(hitTest(entries, { x: 300, y: 200 })).toEqual({ id: "pos", region: { kind: "point", timeKey: "time2", priceKey: null } });
  });

  it("the right corners have no handles on TradingView, so the topmost body wins there", () => {
    const entries = [
      position("pos"),
      profile("outer", 150, 100, 350, 300, [{ x: 150, y: 100 }, { x: 350, y: 300 }]),
    ];
    // No handle at either right corner — the profile (drawn on top) takes both.
    expect(hitTest(entries, { x: 300, y: 150 })).toEqual({ id: "outer", region: { kind: "body" } });
    expect(hitTest(entries, { x: 300, y: 250 })).toEqual({ id: "outer", region: { kind: "body" } });
    // With no profile on top, the same points are the position's own body.
    expect(hitTest([position("pos")], { x: 300, y: 150 })).toEqual({ id: "pos", region: { kind: "body" } });
    expect(hitTest([position("pos")], { x: 300, y: 250 })).toEqual({ id: "pos", region: { kind: "body" } });
  });

  it("a body point inside both still takes the topmost profile", () => {
    const entries = [
      position("pos"),
      profile("outer", 150, 100, 350, 300, [{ x: 150, y: 100 }, { x: 350, y: 300 }]),
    ];
    expect(hitTest(entries, { x: 250, y: 200 })).toEqual({ id: "outer", region: { kind: "body" } });
  });
});
