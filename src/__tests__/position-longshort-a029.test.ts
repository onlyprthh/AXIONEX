import { describe, expect, it, vi } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { renderEntry } from "../lib/chart-plugins/drawing-tools/renderers";
import type { DrawCtxInfo, ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types";
import { POSITION_CURRENCIES, getToolTabs, schemaDefaultsFor } from "../pages/trading/drawing-settings-schema.ts";
import { POSITION_STATS, POSITION_STATS_TV_DEFAULT, formatQty } from "../lib/chart-plugins/drawing-tools/position-math.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// A-029 part 6 (Long/Short Position rebuild vs live TradingView, 3 Dec 2026):
// the tools showed a dotted entry→close path ending in a 12px arrowhead
// (the owner's "white cross + dotted line"), a re-filled "played" stretch,
// zone-coloured level edges, and dark circle handles — none of which real
// TradingView shows. TV's look: two stacked 20% boxes, three thin solid
// grey (#808080, 1px) lines, solid axis tags, stats pills only while
// selected/hovered, and 4 handles (white squares + a blue circle).

const T1 = 1000;
const T2 = 2000;

function renderPosition(
  drawing: DrawingLine,
  bars: { time: number; open: number; high: number; low: number; close: number }[],
) {
  const texts: string[] = [];
  const fills: string[] = [];
  const rects: { style: string; x: number; y: number; w: number; h: number }[] = [];
  const dashes: unknown[][] = [];
  const strokes: { style: string; width: number }[] = [];
  const moveTos: unknown[][] = [];
  const lineTos: unknown[][] = [];
  const roundRects: unknown[][] = [];
  const arcs: unknown[][] = [];
  let strokeStyle = "";
  let lineWidth = 0;
  const context: Record<string, unknown> = {
    fillText: vi.fn((t: string) => texts.push(t)),
    measureText: (t: string) => ({ width: t.length * 6 }),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => rects.push({ style: fillStyle, x, y, w, h })),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    setLineDash: vi.fn((d: unknown) => dashes.push(d as unknown[])),
    moveTo: vi.fn((...a: unknown[]) => moveTos.push(a)),
    lineTo: vi.fn((...a: unknown[]) => lineTos.push(a)),
    stroke: vi.fn(() => strokes.push({ style: strokeStyle, width: lineWidth })),
    fill: vi.fn(),
    roundRect: vi.fn((...a: unknown[]) => roundRects.push(a)),
    arc: vi.fn((...a: unknown[]) => arcs.push(a)),
    closePath: vi.fn(),
    strokeRect: vi.fn(),
  };
  let font = "";
  Object.defineProperty(context, "font", {
    get: () => font,
    set: (v: string) => { font = v; },
  });
  let fillStyle = "";
  Object.defineProperty(context, "fillStyle", {
    get: () => fillStyle,
    set: (v: string) => { fillStyle = v; fills.push(v); },
  });
  Object.defineProperty(context, "strokeStyle", {
    get: () => strokeStyle,
    set: (v: string) => { strokeStyle = v; },
  });
  Object.defineProperty(context, "lineWidth", {
    get: () => lineWidth,
    set: (v: number) => { lineWidth = v; },
  });
  const scope = {
    context,
    horizontalPixelRatio: 1,
    verticalPixelRatio: 1,
    mediaSize: { width: 640, height: 480 },
  } as unknown as BitmapCoordinatesRenderingScope;
  const entry = {
    d: drawing,
    x1: 100,
    y1: 200,
    x2: 300,
    y2: 200,
    yStop: drawing.side === "short" ? 180 : 220,
    yTarget: drawing.side === "short" ? 220 : 180,
    state: "selected",
    pts: [{ x: 100, y: 200 }, { x: 300, y: 200 }],
  } as unknown as ResolvedEntry;
  const info = {
    accountEquity: 0,
    priceFormat: (p: number) => p.toFixed(2),
    tickSize: 0.01,
    paneHeight: 480,
    paneWidth: 640,
    bars: () => bars,
    timeToX: () => 200,
    priceToY: (p: number) => 400 - p * 2,
    yToPrice: (y: number) => (400 - y) / 2,
  } as unknown as DrawCtxInfo;
  renderEntry(scope, entry, info);
  return { texts, fills, rects, dashes, strokes, moveTos, lineTos, roundRects, arcs };
}

// Entry 100, target 110, stop 90, account 1000, risk 25% → qty 25, RR 1.
// Bar 1 reaches the entry, bar 2 reaches the target, so the outcome is
// closed at the target — the old code drew its dashed path + arrowhead +
// played re-fill exactly in this case.
const longBase: DrawingLine = {
  id: "pos-1",
  type: "position",
  side: "long",
  time: T1,
  time2: T2,
  price: 100,
  stopPrice: 90,
  targetPrice: 110,
  accountSize: 1000,
  lotSize: 1,
  riskPct: 25,
  leverage: 10000,
  pointValue: 1,
  color: "#808080",
  width: 1,
  lineStyle: "solid",
};
const closedBars = [
  { time: 1100, open: 100, high: 106, low: 99, close: 105 },
  { time: 1200, open: 105, high: 113, low: 104, close: 112 },
];

const shortBase: DrawingLine = {
  ...longBase,
  id: "pos-2",
  side: "short",
  stopPrice: 110,
  targetPrice: 90,
};
const shortClosedBars = [
  { time: 1100, open: 100, high: 101, low: 94, close: 95 },
  { time: 1200, open: 95, high: 96, low: 87, close: 88 },
];

describe("A-029 long/short render: only what TradingView shows", () => {
  it("long: no dotted line, no arrowhead, no played re-fill, three solid grey 1px lines", () => {
    const r = renderPosition(longBase, closedBars);
    // The old entry→close dashed path called setLineDash([4, 4]); the
    // three level lines are solid, so no dash is ever set now.
    expect(r.dashes).toEqual([]);
    // Only the two zone fills: the old code added a third fillRect for
    // the "played" stretch up to the close.
    expect(r.rects).toHaveLength(2);
    expect(r.rects).toContainEqual({ style: "rgba(8, 153, 129, 0.2)", x: 100, y: 180, w: 200, h: 20 });
    expect(r.rects).toContainEqual({ style: "rgba(242, 54, 69, 0.2)", x: 100, y: 200, w: 200, h: 20 });
    // Exactly three moveTo/lineTo pairs: the entry, target and stop lines.
    // The dashed path (+1 pair) and the 12px arrowhead (+1 moveTo, +2
    // lineTo) are gone.
    expect(r.moveTos).toHaveLength(3);
    expect(r.lineTos).toHaveLength(3);
    // The three line strokes are the Lines colour at 1px; the other
    // strokes are the middle label's grey border (1) and the three square
    // handles' blue outlines (3). No zone-coloured edge.
    expect(r.strokes).toHaveLength(7);
    expect(r.strokes.filter((s) => s.style === "#808080")).toHaveLength(3);
    expect(r.strokes.filter((s) => s.style === "#808080").every((s) => s.width === 1)).toBe(true);
    expect(r.strokes.filter((s) => s.style === "#527d89")).toHaveLength(3);
    expect(r.strokes.filter((s) => s.style === "#527d89").every((s) => s.width === 1.25)).toBe(true);
    expect(r.strokes.map((s) => s.style)).not.toContain("#089981");
    expect(r.strokes.map((s) => s.style)).not.toContain("#f23645");
    expect(r.strokes.map((s) => s.style).some((s) => s.startsWith("rgba"))).toBe(false);
    // No tool title text on the chart.
    expect(r.texts.join(" ")).not.toMatch(/Long position|Short position/);
  });

  it("long: TV's 4 handles — 3 white squares, 1 blue circle", () => {
    const r = renderPosition(longBase, closedBars);
    // 3 label pills + 3 square handles.
    expect(r.roundRects).toHaveLength(6);
    // Square handles: 9x9 at the left end of the target line, the left
    // end of the stop line, and the right end of the entry line.
    expect(r.roundRects).toContainEqual([95.5, 175.5, 9, 9, 2]);
    expect(r.roundRects).toContainEqual([95.5, 215.5, 9, 9, 2]);
    expect(r.roundRects).toContainEqual([295.5, 195.5, 9, 9, 2]);
    // One circle handle: the left end of the entry line.
    expect(r.arcs).toHaveLength(1);
    expect(r.arcs[0]).toEqual([100, 200, 4.5, 0, Math.PI * 2]);
    // The squares are white-filled (the fills list holds the square fills
    // plus the label fills and the white label text).
    expect(r.fills).toContain("#ffffff");
  });

  it("long: TV's default stats omit TP PL and SL PL from the level lines", () => {
    const r = renderPosition({ ...longBase, positionStats: [...POSITION_STATS_TV_DEFAULT] }, closedBars);
    expect(r.texts).toContain("Target: 10.00 (10.000%) 1000, Amount: 1250");
    expect(r.texts).toContain("Stop: 10.00 (10.000%) 1000, Amount: 750");
    expect(r.texts.join(" ")).not.toContain("P&L: 250.00");
    expect(r.texts.join(" ")).not.toContain("P&L: −250.00");
    expect(r.texts).toContain("Closed P&L: 10.00, Qty: 25");
  });

  it("short: no dotted line, no arrowhead, no played re-fill, no title text", () => {
    const r = renderPosition(shortBase, shortClosedBars);
    expect(r.dashes).toEqual([]);
    expect(r.rects).toHaveLength(2);
    expect(r.rects).toContainEqual({ style: "rgba(8, 153, 129, 0.2)", x: 100, y: 200, w: 200, h: 20 });
    expect(r.rects).toContainEqual({ style: "rgba(242, 54, 69, 0.2)", x: 100, y: 180, w: 200, h: 20 });
    expect(r.moveTos).toHaveLength(3);
    expect(r.lineTos).toHaveLength(3);
    expect(r.strokes).toHaveLength(7);
    expect(r.strokes.filter((s) => s.style === "#808080")).toHaveLength(3);
    expect(r.texts.join(" ")).not.toMatch(/Long position|Short position/);
  });
});

describe("A-029 long/short defaults vs the live-TV capture", () => {
  it("schema defaults match TV for both tools (one schema, both sides)", () => {
    expect(schemaDefaultsFor("position")).toMatchObject({
      color: "#808080",
      width: 1,
      lineStyle: "solid",
      accountSize: 1000,
      lotSize: 1,
      riskPct: 25,
      riskMode: "percent",
      leverage: 10000,
      positionProfitColor: "#089981",
      positionProfitOpacity: 0.2,
      positionStopColor: "#f23645",
      positionStopOpacity: 0.2,
      positionTextColor: "#ffffff",
      positionFontSize: 12,
      showPriceLabels: true,
      compactStats: false,
      alwaysShowStats: false,
    });
    const defaults = schemaDefaultsFor("position") as { positionStats?: string[] };
    expect(defaults.positionStats).toEqual([...POSITION_STATS_TV_DEFAULT]);
    // TV's Inputs has no Point value row.
    expect(schemaDefaultsFor("position")).not.toHaveProperty("pointValue");
  });

  it("the dialog has exactly TV's 3 tabs — Inputs, Style, Visibility", () => {
    expect(getToolTabs("position")).toEqual(["inputs", "style", "visibility"]);
  });

  it("TV's Stats default is all thirteen except TP PL and SL PL", () => {
    expect(POSITION_STATS_TV_DEFAULT).toHaveLength(11);
    expect(POSITION_STATS_TV_DEFAULT).not.toContain("tpPl");
    expect(POSITION_STATS_TV_DEFAULT).not.toContain("slPl");
    expect([...POSITION_STATS_TV_DEFAULT].sort()).toEqual(
      POSITION_STATS.map((s) => s.key).filter((k) => k !== "tpPl" && k !== "slPl").sort(),
    );
  });

  it("the currency list is TV's: Default plus 21 codes in order", () => {
    expect(POSITION_CURRENCIES[0]).toBe("Default");
    expect(POSITION_CURRENCIES).toHaveLength(22);
    expect([...POSITION_CURRENCIES]).toContain("USD");
    expect([...POSITION_CURRENCIES]).toContain("INR");
    expect([...POSITION_CURRENCIES]).toContain("USDT");
  });

  it("QTY precision runs to 10 decimals (TV's list: Default, Integer, 1–10)", () => {
    expect(formatQty(123.456, 10)).toBe("123.4560000000");
    expect(formatQty(123.456, 0)).toBe("123");
    expect(formatQty(25.5)).toBe("25");
  });
});
