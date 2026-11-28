import { describe, expect, it } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import { renderShapeTool } from "../lib/chart-plugins/drawing-tools/shapetools.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import { validateDrawing } from "../lib/chart-plugins/drawing-tools/validate.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// Path reconstruction regression (drawings-recon 08): the polyline strokes
// through every pivot point in order, the end markers follow arrowStart /
// arrowEnd (TradingView's Path ends in an arrow by default; the arrow can
// mark the beginning as well as the end — TV blog, 2020), and the hit test
// agrees with the rendered path because both consume the same point list.

const pathDrawing = (over: Partial<DrawingLine> = {}): DrawingLine =>
  ({
    id: "p1",
    type: "path",
    color: "#2962ff",
    width: 2,
    time: 1000,
    price: 100,
    time2: 3000,
    price2: 102,
    points: [
      { time: 1000, price: 100 },
      { time: 2000, price: 101 },
      { time: 3000, price: 102 },
    ],
    arrowEnd: true,
    ...over,
  }) as DrawingLine;

const pathEntry = (over: Partial<ResolvedEntry> = {}): ResolvedEntry =>
  ({
    d: pathDrawing(),
    x1: 100,
    y1: 300,
    x2: 500,
    y2: 300,
    pts: [
      { x: 100, y: 300 },
      { x: 300, y: 200 },
      { x: 500, y: 300 },
    ],
    state: "selected",
    ...over,
  }) as unknown as ResolvedEntry;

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

describe("path rendering", () => {
  it("strokes the polyline through every pivot point in order", () => {
    const { scope, calls } = mockScope();
    renderShapeTool(scope, pathEntry());
    const moves = calls.filter((c) => c.op === "moveTo" || c.op === "lineTo");
    // The first three moves are the polyline itself; the arrowhead's own
    // moveTo/lineTo calls follow it (the arrow tip is the last point).
    expect(moves.slice(0, 3)).toEqual([
      { op: "moveTo", args: [100, 300] },
      { op: "lineTo", args: [300, 200] },
      { op: "lineTo", args: [500, 300] },
    ]);
    expect(calls.some((c) => c.op === "stroke")).toBe(true);
  });

  it("draws the end arrow by default (arrowEnd true)", () => {
    const { scope, fills } = mockScope();
    renderShapeTool(scope, pathEntry());
    // One filled arrowhead, in the line colour; the polyline itself never fills.
    expect(fills).toEqual(["#2962ff"]);
  });

  it("draws the end arrow for a legacy drawing without the arrowEnd field", () => {
    const { scope, fills } = mockScope();
    const { arrowEnd: _arrowEnd, ...legacy } = pathDrawing();
    renderShapeTool(scope, pathEntry({ d: legacy }));
    expect(fills).toEqual(["#2962ff"]);
  });

  it("draws no arrowhead when arrowEnd is false and arrowStart is false", () => {
    const { scope, fills } = mockScope();
    renderShapeTool(scope, pathEntry({ d: pathDrawing({ arrowEnd: false }) }));
    expect(fills).toEqual([]);
  });

  it("draws one arrowhead per Arrow end, none for Normal ends", () => {
    const both = mockScope();
    renderShapeTool(both.scope, pathEntry({ d: pathDrawing({ arrowStart: true, arrowEnd: true }) }));
    expect(both.fills).toEqual(["#2962ff", "#2962ff"]);
    const startOnly = mockScope();
    renderShapeTool(startOnly.scope, pathEntry({ d: pathDrawing({ arrowStart: true, arrowEnd: false }) }));
    expect(startOnly.fills).toEqual(["#2962ff"]);
  });
});

describe("path hit test agrees with the rendered path", () => {
  const entry = pathEntry();

  it("hits a point on a middle segment", () => {
    // (400, 250) is the midpoint of the second segment (300,200)–(500,300).
    const hit = hitTest([entry], { x: 400, y: 250 });
    expect(hit?.id).toBe("p1");
    expect(hit?.region.kind).toBe("body");
  });

  it("misses a point well off every segment", () => {
    expect(hitTest([entry], { x: 400, y: 100 })).toBeNull();
  });

  it("hits a vertex as a vertex, with its index", () => {
    const hit = hitTest([entry], { x: 300, y: 200 });
    expect(hit?.id).toBe("p1");
    expect(hit?.region).toEqual({ kind: "vertex", index: 1 });
  });
});

describe("path persistence round-trip", () => {
  it("keeps every pivot point and the end markers through JSON + validateDrawing", () => {
    const d = pathDrawing({ arrowStart: true });
    const restored = validateDrawing(JSON.parse(JSON.stringify(d)) as DrawingLine);
    expect(restored.points).toEqual(d.points);
    expect(restored.arrowStart).toBe(true);
    expect(restored.arrowEnd).toBe(true);
    expect(restored.time).toBe(1000);
    expect(restored.price).toBe(100);
    expect(restored.time2).toBe(3000);
    expect(restored.price2).toBe(102);
  });
});
