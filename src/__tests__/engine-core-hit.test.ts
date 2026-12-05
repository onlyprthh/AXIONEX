import { afterEach, describe, expect, it } from "vitest";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import { textBoxes } from "../lib/chart-plugins/drawing-tools/annotationtools.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";

// Engine-core audit fixes (Phase 1, 29 Nov 2026): M3 extended-geometry
// hit-testing, M5 nearest-handle hit-testing,
// L4 preview text-box accumulation. Resolve-level tests use the same
// chart-time-boundary mocks as rectangle-resolve.test.ts.

const T0 = 1_700_000_000;


describe("M5 — the nearest handle wins", () => {
  it("rectangle: a point nearer the edge midpoint than the corner grabs the edge", () => {
    const e = {
      d: { id: "r1", type: "rectangle", time: 1000, price: 100, time2: 2000, price2: 90, color: "#2962ff" },
      x1: 100,
      y1: 100,
      x2: 124,
      y2: 124,
      state: "selected",
    } as unknown as ResolvedEntry;
    // (108,100) is 8px from the (100,100) corner but 4px from the top
    // edge midpoint (112,100): the edge (price only) must win.
    expect(hitTest([e], { x: 108, y: 100 })?.region).toEqual({
      kind: "point",
      timeKey: null,
      priceKey: "price",
    });
  });

  it("position: a point nearer the stop than the target grabs the stop", () => {
    const e = {
      d: { id: "pos-1", type: "position" },
      x1: 100,
      x2: 300,
      y1: 100,
      yStop: 104,
      yTarget: 96,
      state: "selected",
    } as unknown as ResolvedEntry;
    // (100,103) is 1px from the stop, 3px from the entry, 7px from the target.
    // The stop-left corner is a level-only handle (A-033: TV's left
    // handles move the level, never the time), so its time key is null.
    expect(hitTest([e], { x: 100, y: 103 })?.region).toEqual({
      kind: "point",
      timeKey: null,
      priceKey: "stopPrice",
    });
  });

  it("two-point line: a point nearer the second anchor grabs it", () => {
    const e = {
      d: { id: "tl-1", type: "trendline", color: "#2962ff" },
      x1: 100,
      y1: 100,
      x2: 107,
      y2: 100,
      state: "selected",
    } as unknown as ResolvedEntry;
    // (104,100) is 4px from anchor 1 but 3px from anchor 2.
    expect(hitTest([e], { x: 104, y: 100 })?.region).toEqual({
      kind: "point",
      timeKey: "time2",
      priceKey: "price2",
    });
  });

  it("path: a point nearer the first vertex grabs it, not the later one", () => {
    const e = {
      d: { id: "pa-1", type: "path", color: "#2962ff" },
      pts: [
        { x: 100, y: 100 },
        { x: 107, y: 100 },
        { x: 200, y: 100 },
      ],
      state: "selected",
    } as unknown as ResolvedEntry;
    // (102,100) is 2px from vertex 0 but 5px from vertex 1.
    expect(hitTest([e], { x: 102, y: 100 })?.region).toEqual({ kind: "vertex", index: 0 });
  });
});

describe("L4 — preview text boxes do not accumulate", () => {
  let prim: DrawingsPrimitive | null = null;
  afterEach(() => {
    prim = null;
    textBoxes.clear();
  });

  it("replacing a preview prunes the old preview's text box", () => {
    prim = new DrawingsPrimitive();
    const first: DrawingLine = {
      id: "preview-1",
      type: "rectangle",
      time: T0,
      price: 64000,
      color: "#9c27b0",
    } as DrawingLine;
    const second: DrawingLine = {
      id: "preview-2",
      type: "rectangle",
      time: T0,
      price: 64000,
      color: "#9c27b0",
    } as DrawingLine;
    prim.setPreview(first);
    // What the label renderer registers while the preview is drawn.
    textBoxes.set(first.id, { x: 100, y: 100, w: 30, h: 16, fontSize: 12 });
    prim.setPreview(second);
    expect(textBoxes.has(first.id)).toBe(false);
    textBoxes.set(second.id, { x: 110, y: 110, w: 30, h: 16, fontSize: 12 });
    prim.setPreview(null);
    expect(textBoxes.has(second.id)).toBe(false);
  });
});
