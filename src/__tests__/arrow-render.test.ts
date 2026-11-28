import { describe, expect, it } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { renderEntry } from "../lib/chart-plugins/drawing-tools/renderers.ts";
import type { DrawCtxInfo, ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// Arrow reconstruction regression (drawings-recon 11, the last tool):
// TradingView's Arrow is a trendline sibling (its own help page, read
// 28 Nov 2026) — same line, midpoint handle, middle-point dot, stats box
// and alert badge — only the right end defaults to an arrowhead. The old
// renderArrow drew the end head unconditionally and ignored both dialog
// toggles; the "arrow" case now routes through renderTrendline with
// arrowEndDefault=true, so a legacy arrow without arrowEnd keeps its head
// while arrowEnd:false removes it.

const arrowDrawing = (over: Partial<DrawingLine> = {}): DrawingLine =>
  ({
    id: "a1",
    type: "arrow",
    color: "#07BCD4",
    width: 2,
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 102,
    ...over,
  }) as DrawingLine;

const arrowEntry = (over: Partial<ResolvedEntry> = {}, dOver: Partial<DrawingLine> = {}): ResolvedEntry =>
  ({
    d: arrowDrawing(dOver),
    x1: 100,
    y1: 300,
    x2: 500,
    y2: 200,
    state: "default",
    ...over,
  }) as unknown as ResolvedEntry;

const info = {
  accountEquity: 1000,
  priceFormat: (p: number) => String(p),
  tickSize: 0.01,
  bars: () => [],
  background: "#101113",
} as unknown as DrawCtxInfo;

function mockScope() {
  const calls: { op: string; args: number[] }[] = [];
  const fills: string[] = [];
  const arcs: { x: number; y: number; r: number }[] = [];
  const texts: string[] = [];
  let fillStyle = "";
  const context: Record<string, unknown> = {
    save: () => undefined,
    restore: () => undefined,
    scale: () => undefined,
    translate: () => undefined,
    rotate: () => undefined,
    beginPath: () => calls.push({ op: "beginPath", args: [] }),
    roundRect: () => calls.push({ op: "roundRect", args: [] }),
    moveTo: (x: number, y: number) => calls.push({ op: "moveTo", args: [x, y] }),
    lineTo: (x: number, y: number) => calls.push({ op: "lineTo", args: [x, y] }),
    closePath: () => calls.push({ op: "closePath", args: [] }),
    stroke: () => calls.push({ op: "stroke", args: [] }),
    fill: () => {
      calls.push({ op: "fill", args: [] });
      fills.push(fillStyle);
    },
    fillRect: () => calls.push({ op: "fillRect", args: [] }),
    fillText: (t: string) => texts.push(t),
    measureText: () => ({ width: 10 }) as TextMetrics,
    setLineDash: () => undefined,
    arc: (x: number, y: number, r: number) => arcs.push({ x, y, r }),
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
  Object.defineProperty(context, "font", { get: () => "", set: () => undefined });
  Object.defineProperty(context, "textAlign", { get: () => "", set: () => undefined });
  Object.defineProperty(context, "textBaseline", { get: () => "", set: () => undefined });
  const scope = {
    context,
    horizontalPixelRatio: 1,
    verticalPixelRatio: 1,
    mediaSize: { width: 800, height: 600 },
    bitmapSize: { width: 800, height: 600 },
  } as unknown as BitmapCoordinatesRenderingScope;
  return { scope, calls, fills, arcs, texts };
}

describe("arrow rendering", () => {
  it("strokes the line between the two anchors", () => {
    const { scope, calls } = mockScope();
    renderEntry(scope, arrowEntry(), info);
    const moves = calls.filter((c) => c.op === "moveTo" || c.op === "lineTo");
    // The first two moves are the line itself; the arrowhead's own
    // moveTo/lineTo calls follow it (the tip is the second anchor).
    expect(moves.slice(0, 2)).toEqual([
      { op: "moveTo", args: [100, 300] },
      { op: "lineTo", args: [500, 200] },
    ]);
    expect(calls.some((c) => c.op === "stroke")).toBe(true);
  });

  it("draws the end arrowhead when arrowEnd is missing (legacy arrows keep theirs)", () => {
    const { scope, fills } = mockScope();
    renderEntry(scope, arrowEntry(), info);
    // One filled arrowhead, in the line colour; the line itself never fills.
    expect(fills).toEqual(["#07BCD4"]);
  });

  it("draws no arrowhead when arrowEnd is false", () => {
    const { scope, fills } = mockScope();
    renderEntry(scope, arrowEntry({}, { arrowEnd: false }), info);
    expect(fills).toEqual([]);
  });

  it("draws both heads when arrowStart is on", () => {
    const { scope, fills } = mockScope();
    renderEntry(scope, arrowEntry({}, { arrowStart: true }), info);
    // End head first, then the start head — both in the line colour.
    expect(fills).toEqual(["#07BCD4", "#07BCD4"]);
  });

  it("draws only the start head when arrowStart is on and arrowEnd is false", () => {
    const { scope, fills } = mockScope();
    renderEntry(scope, arrowEntry({}, { arrowStart: true, arrowEnd: false }), info);
    expect(fills).toEqual(["#07BCD4"]);
  });

  it("a trendline with no arrowEnd still draws no head (the default is per-tool, not global)", () => {
    const { scope, fills } = mockScope();
    const trend = arrowEntry();
    (trend.d as DrawingLine).type = "trendline";
    renderEntry(scope, trend, info);
    expect(fills).toEqual([]);
  });

  it("draws the midpoint handle on a selected arrow, on the drawn segment", () => {
    const { scope, arcs } = mockScope();
    renderEntry(scope, arrowEntry({ state: "selected" }), info);
    // Two anchor handles plus the midpoint handle, all the TV size.
    expect(arcs).toEqual([
      { x: 100, y: 300, r: 4.5 },
      { x: 500, y: 200, r: 4.5 },
      { x: 300, y: 250, r: 4.5 },
    ]);
  });

  it("draws the Style-tab middle-point dot at the segment midpoint, in the line colour", () => {
    const { scope, arcs, fills } = mockScope();
    renderEntry(scope, arrowEntry({}, { middlePoint: true }), info);
    expect(arcs).toEqual([{ x: 300, y: 250, r: 3 }]);
    // End arrowhead first, then the middle-point dot.
    expect(fills).toEqual(["#07BCD4", "#07BCD4"]);
  });

  it("draws the stats box from the resolved stats, like a trendline", () => {
    const { scope, texts } = mockScope();
    renderEntry(scope, arrowEntry({ state: "selected", stats: ["+2.00 (2.00%)", "5 bars"] }), info);
    expect(texts).toContain("+2.00 (2.00%)");
    expect(texts).toContain("5 bars");
  });
});
