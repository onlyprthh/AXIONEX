import { describe, expect, it } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { controlPoints, curvePath, extendedCurveSamples, resetControlPoints, sampleCurve } from "../lib/chart-plugins/drawing-tools/shapetools.ts";
import { renderShapeTool } from "../lib/chart-plugins/drawing-tools/shapetools.ts";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import { migrateCurveDrawing, validateDrawing } from "../lib/chart-plugins/drawing-tools/validate.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

const curve = (over: Partial<DrawingLine> = {}): DrawingLine =>
  ({
    id: "c1",
    type: "curve",
    color: "#2962ff",
    price: 100,
    time: 1000,
    price2: 101,
    time2: 2000,
    ...over,
  }) as DrawingLine;

describe("curve control-point geometry", () => {
  it("places the control point at the chord midpoint pushed sideways by 0.3 of its half", () => {
    expect(controlPoints("curve", { x: 0, y: 0 }, { x: 100, y: 0 })).toEqual([{ x: 50, y: 15 }]);
  });

  it("places double-curve control points at 0.33 / 0.67, pushed either way", () => {
    expect(controlPoints("doublecurve", { x: 0, y: 0 }, { x: 100, y: 0 })).toEqual([
      { x: 33, y: 15 },
      { x: 67, y: -15 },
    ]);
  });

  it("curvePath passes through the control point and both anchors", () => {
    const path = curvePath("curve", { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 15 });
    const sampled = sampleCurve(path);
    expect(sampled[0]).toEqual({ x: 0, y: 0 });
    expect(sampled[sampled.length - 1]).toEqual({ x: 100, y: 0 });
    const nearControl = sampled.some((p) => Math.hypot(p.x - 50, p.y - 15) < 1);
    expect(nearControl).toBe(true);
  });

  it("resetControlPoints recomputes the same default curvature", () => {
    expect(resetControlPoints("curve", { x: 0, y: 0 }, { x: 100, y: 0 })).toEqual(
      controlPoints("curve", { x: 0, y: 0 }, { x: 100, y: 0 }),
    );
  });
});

describe("curve control-point separation (C1)", () => {
  it("migrates a legacy 3-point curve to anchors + controlPoints", () => {
    const legacy = curve({
      points: [
        { time: 1000, price: 100 },
        { time: 2000, price: 101 },
        { time: 1500, price: 102 },
      ],
      time2: 1500,
      price2: 102,
    });
    const migrated = migrateCurveDrawing(legacy);
    expect(migrated.points).toEqual([
      { time: 1000, price: 100 },
      { time: 2000, price: 101 },
    ]);
    expect(migrated.controlPoints).toEqual([{ time: 1500, price: 102 }]);
    // time2/price2 mirror anchor b, not the control point.
    expect(migrated.time2).toBe(2000);
    expect(migrated.price2).toBe(101);
  });

  it("migrates a legacy 4-point double curve", () => {
    const legacy = curve({
      type: "doublecurve",
      points: [
        { time: 1000, price: 100 },
        { time: 2000, price: 101 },
        { time: 1300, price: 102 },
        { time: 1700, price: 99 },
      ],
      time2: 1700,
      price2: 99,
    });
    const migrated = migrateCurveDrawing(legacy);
    expect(migrated.points).toHaveLength(2);
    expect(migrated.controlPoints).toHaveLength(2);
    expect(migrated.time2).toBe(2000);
    expect(migrated.price2).toBe(101);
  });

  it("leaves a new-style curve untouched (idempotent)", () => {
    const next = curve({
      points: [
        { time: 1000, price: 100 },
        { time: 2000, price: 101 },
      ],
      controlPoints: [{ time: 1500, price: 102 }],
    });
    expect(migrateCurveDrawing(next)).toEqual(next);
    expect(validateDrawing(next)).toEqual(next);
  });

  it("does not migrate non-curves", () => {
    const tl = curve({ type: "trendline", points: [{ time: 1, price: 1 }] });
    expect(migrateCurveDrawing(tl).points).toHaveLength(1);
  });
});

// A curve from (100,300) to (500,300) bulging up to (300,200): the sampled
// arc passes through (200,225), (300,200), (400,225).
const arcEntry = (over: Partial<ResolvedEntry> = {}): ResolvedEntry =>
  ({
    d: {
      id: "c1",
      type: "curve",
      color: "#2962ff",
      time: 1000,
      price: 100,
      time2: 2000,
      price2: 101,
    },
    x1: 100,
    y1: 300,
    x2: 500,
    y2: 300,
    pts: [
      { x: 100, y: 300 },
      { x: 500, y: 300 },
    ],
    controlPts: [{ x: 300, y: 200 }],
    state: "selected",
    ...over,
  }) as unknown as ResolvedEntry;

const arcPath = () => curvePath("curve", { x: 100, y: 300 }, { x: 500, y: 300 }, { x: 300, y: 200 });

describe("curve extend (Style-tab Extend)", () => {
  it("returns the base samples unchanged with no Extend", () => {
    expect(extendedCurveSamples(arcPath(), 800, false, false)).toEqual(sampleCurve(arcPath()));
  });

  it("extends left to the pane edge along the same quadratic", () => {
    const ext = extendedCurveSamples(arcPath(), 800, true, false);
    expect(ext[0]!.x).toBeLessThanOrEqual(0);
    expect(ext[ext.length - 1]).toEqual({ x: 500, y: 300 });
    // The prepended points end ~3px from the start anchor (one step along
    // the first quad's parametrisation).
    const anchorIdx = ext.findIndex((p) => p.x === 100 && p.y === 300);
    expect(anchorIdx).toBeGreaterThan(0);
    expect(Math.hypot(ext[anchorIdx - 1]!.x - 100, ext[anchorIdx - 1]!.y - 300)).toBeLessThan(6);
    expect(ext.length).toBeGreaterThan(sampleCurve(arcPath()).length);
  });

  it("extends right to the pane edge", () => {
    const ext = extendedCurveSamples(arcPath(), 800, false, true);
    expect(ext[0]).toEqual({ x: 100, y: 300 });
    expect(ext[ext.length - 1]!.x).toBeGreaterThanOrEqual(800);
  });

  it("extends the correct ends when drawn right-to-left", () => {
    const reversed = curvePath("curve", { x: 500, y: 300 }, { x: 100, y: 300 }, { x: 300, y: 200 });
    const left = extendedCurveSamples(reversed, 800, true, false);
    expect(left[0]).toEqual({ x: 500, y: 300 });
    expect(left[left.length - 1]!.x).toBeLessThanOrEqual(0);
    const right = extendedCurveSamples(reversed, 800, false, true);
    expect(right[0]!.x).toBeGreaterThanOrEqual(800);
    expect(right[right.length - 1]).toEqual({ x: 100, y: 300 });
  });

  it("never runs away on a near-vertical curve", () => {
    const vertical = curvePath("curve", { x: 300, y: 100 }, { x: 300, y: 500 }, { x: 240, y: 300 });
    const ext = extendedCurveSamples(vertical, 800, true, true);
    expect(ext.length).toBeLessThan(1000);
  });
});

function mockScope() {
  const calls: { op: string; args: number[] }[] = [];
  const fills: string[] = [];
  let fillStyle = "";
  const context: Record<string, unknown> = {
    save: () => undefined,
    restore: () => undefined,
    scale: () => undefined,
    beginPath: () => calls.push({ op: "beginPath", args: [] }),
    moveTo: (x: number, y: number) => calls.push({ op: "moveTo", args: [x, y] }),
    lineTo: (x: number, y: number) => calls.push({ op: "lineTo", args: [x, y] }),
    quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => calls.push({ op: "quad", args: [cx, cy, x, y] }),
    bezierCurveTo: (c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) =>
      calls.push({ op: "cubic", args: [c1x, c1y, c2x, c2y, x, y] }),
    closePath: () => calls.push({ op: "closePath", args: [] }),
    stroke: () => calls.push({ op: "stroke", args: [] }),
    fill: () => {
      calls.push({ op: "fill", args: [] });
      fills.push(fillStyle);
    },
    setLineDash: () => undefined,
    arc: () => undefined,
  };
  Object.defineProperty(context, "fillStyle", {
    get: () => fillStyle,
    set: (v: string) => {
      fillStyle = v;
    },
  });
  Object.defineProperty(context, "strokeStyle", { get: () => "", set: () => undefined });
  Object.defineProperty(context, "lineWidth", { get: () => 2, set: () => undefined });
  Object.defineProperty(context, "lineJoin", { get: () => "", set: () => undefined });
  Object.defineProperty(context, "lineCap", { get: () => "", set: () => undefined });
  const scope = {
    context,
    horizontalPixelRatio: 1,
    verticalPixelRatio: 1,
    mediaSize: { width: 800, height: 600 },
    bitmapSize: { width: 800, height: 600 },
  } as unknown as BitmapCoordinatesRenderingScope;
  return { scope, calls, fills };
}

describe("curve rendering (Style-tab Background + end markers)", () => {
  it("fills the region between the arc and its chord when Background is on", () => {
    const { scope, calls, fills } = mockScope();
    const base = arcEntry();
    const entry = arcEntry({ d: { ...base.d, showBackground: true } });
    renderShapeTool(scope, entry);
    expect(fills).toEqual(["rgba(41, 98, 255, 0.14)"]);
    // The fill path closes back along the chord to the first anchor.
    const fillIdx = calls.findIndex((c) => c.op === "fill");
    expect(calls.slice(0, fillIdx).some((c) => c.op === "lineTo" && c.args[0] === 100 && c.args[1] === 300)).toBe(true);
  });

  it("draws no fill when Background is off", () => {
    const { scope, calls, fills } = mockScope();
    renderShapeTool(scope, arcEntry());
    expect(fills).toEqual([]);
    expect(calls.some((c) => c.op === "lineTo" && c.args[0] === 100 && c.args[1] === 300)).toBe(false);
  });

  it("draws one arrowhead per Arrow end, none for Normal ends", () => {
    const base = arcEntry();
    const both = mockScope();
    renderShapeTool(both.scope, arcEntry({ d: { ...base.d, arrowStart: true, arrowEnd: true } }));
    expect(both.fills).toEqual(["#2962ff", "#2962ff"]);
    const none = mockScope();
    renderShapeTool(none.scope, arcEntry());
    expect(none.fills).toEqual([]);
  });

  it("strokes the extended polyline to the pane edges when extended", () => {
    const { scope, calls } = mockScope();
    const ext = extendedCurveSamples(arcPath(), 800, true, true);
    renderShapeTool(scope, arcEntry({ extendedCurve: ext }));
    const moves = calls.filter((c) => c.op === "moveTo" || c.op === "lineTo");
    expect(moves[0]!.args[0]).toBeLessThanOrEqual(0);
    expect(moves[moves.length - 1]!.args[0]).toBeGreaterThanOrEqual(800);
    // No Bézier tracing when the extended polyline is stroked instead.
    expect(calls.some((c) => c.op === "quad")).toBe(false);
  });
});

describe("curve hit test agrees with the rendered curve", () => {
  it("hits the body on the visible arc, misses off it", () => {
    const e = arcEntry();
    expect(hitTest([e], { x: 200, y: 225 })?.region).toEqual({ kind: "body" });
    expect(hitTest([e], { x: 300, y: 260 })).toBeNull();
    expect(hitTest([e], { x: 300, y: 150 })).toBeNull();
  });

  it("hits the control point as its own region, ahead of the body", () => {
    const e = arcEntry();
    expect(hitTest([e], { x: 300, y: 200 })?.region).toEqual({ kind: "controlPoint", index: 0 });
  });

  it("hits the extended arc when Extend is on, misses the same point when off", () => {
    const ext = extendedCurveSamples(arcPath(), 800, true, false);
    const on = arcEntry({ extendedCurve: ext });
    const extPoint = ext[2]!;
    expect(hitTest([on], extPoint)?.region).toEqual({ kind: "body" });
    expect(hitTest([arcEntry()], extPoint)).toBeNull();
  });
});
