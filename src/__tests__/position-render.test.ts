import { describe, expect, it, vi } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { renderEntry } from "../lib/chart-plugins/drawing-tools/renderers";
import type { DrawCtxInfo, ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types";
import type { DrawingLine } from "../pages/trading/constants";

const T1 = 1000;
const T2 = 2000;

const base: DrawingLine = {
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
  color: "#787b86",
};

function renderPosition(
  drawing: DrawingLine,
  bars: { time: number; open: number; high: number; low: number; close: number }[],
) {
  const texts: string[] = [];
  const fonts: string[] = [];
  const fills: string[] = [];
  // Zone fills (posFill) are the only fillRect calls in a position render,
  // so they pin the zone geometry: profit below the entry for a short,
  // above it for a long.
  const rects: { style: string; x: number; y: number; w: number; h: number }[] = [];
  const context: Record<string, unknown> = {
    fillText: vi.fn((t: string) => texts.push(t)),
    measureText: (t: string) => ({ width: t.length * 6 }),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => rects.push({ style: fillStyle, x, y, w, h })),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    setLineDash: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    roundRect: vi.fn(),
    arc: vi.fn(),
    closePath: vi.fn(),
    strokeRect: vi.fn(),
  };
  let font = "";
  Object.defineProperty(context, "font", {
    get: () => font,
    set: (v: string) => { font = v; fonts.push(v); },
  });
  let fillStyle = "";
  Object.defineProperty(context, "fillStyle", {
    get: () => fillStyle,
    set: (v: string) => { fillStyle = v; fills.push(v); },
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
    yStop: 220,
    yTarget: 180,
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
  return { texts, fonts, fills, rects };
}

// Entry 100, target 110, stop 90, account 1000, risk 25% → qty 25, RR 1,
// amount target 1250, amount stop 750. Bar 1 reaches the entry, bar 2
// reaches the target, so the outcome is closed at the target. The middle
// "P&L" is TradingView's price offset (its doc image shows "Closed P&L:
// 6.64" where 6.64 is the offset, while the currency P&L lives on the
// level lines), so here it is 10.00, not 250.00.
const closedBars = [
  { time: 1100, open: 100, high: 106, low: 99, close: 105 },
  { time: 1200, open: 105, high: 113, low: 104, close: 112 },
];

describe("position labels (long position, drawings-recon 04)", () => {
  it("writes TradingView's label format, with P&L on the level lines", () => {
    const { texts } = renderPosition(base, closedBars);
    expect(texts).toContain("Target: 10.00 (10.000%) 1000, Amount: 1250, P&L: 250.00");
    expect(texts).toContain("Stop: 10.00 (10.000%) 1000, Amount: 750, P&L: −250.00");
    expect(texts).toContain("Closed P&L: 10.00, Qty: 25");
    expect(texts).toContain("Risk/Reward Ratio: 1");
    expect(texts.join(" ")).not.toMatch(/PnL|Risk\/reward ratio/);
  });

  it("omits label lines whose stats are all off", () => {
    const { texts } = renderPosition({ ...base, positionStats: ["qty", "rr"] }, closedBars);
    expect(texts).toEqual(["Qty: 25", "Risk/Reward Ratio: 1"]);
    expect(texts.join(" ")).not.toMatch(/Target:|Stop:/);
  });

  it("shortens the tags in compact stats mode", () => {
    const { texts } = renderPosition({ ...base, compactStats: true }, closedBars);
    expect(texts).toContain("Target: Amount: 1250, P&L: 250.00");
    expect(texts).toContain("Stop: Amount: 750, P&L: −250.00");
    expect(texts).toContain("Qty: 25, Risk/Reward Ratio: 1");
    expect(texts.join(" ")).not.toMatch(/Closed P&L|\(10\.000%\)/);
  });

  it("uses the Style-tab text colour and font size for the labels", () => {
    const { texts, fonts, fills } = renderPosition(
      { ...base, positionTextColor: "#ff0000", positionFontSize: 20 },
      closedBars,
    );
    expect(texts.length).toBeGreaterThan(0);
    expect(fonts.some((f) => f.startsWith("20px"))).toBe(true);
    expect(fills).toContain("#ff0000");
  });

  it("marks the open PnL at the right-edge close, never at a later bar", () => {
    // No bar falls inside the box (t1=1000, t2=2000): the outcome must use
    // the close of the last bar at or before the right edge (the 500 bar,
    // close 103 → P&L 3.00), never the series' last close (the 3000 bar,
    // close 500 → P&L 400.00). That is the future-data leak the right-edge
    // fix closes.
    const { texts } = renderPosition(base, [
      { time: 500, open: 103, high: 104, low: 102, close: 103 },
      { time: 3000, open: 500, high: 510, low: 499, close: 500 },
    ]);
    expect(texts).toContain("Open P&L: 3.00, Qty: 25");
    expect(texts.join(" ")).not.toContain("400.00");
  });
});

const shortBase: DrawingLine = {
  ...base,
  side: "short",
  stopPrice: 110,
  targetPrice: 90,
  color: "#f23645",
};

// Mirror of the long case: entry 100, target 90, stop 110, same account and
// risk — the sizing, amounts, RR and label strings must be identical to
// the long's, with the zones flipped (profit below the entry, stop above).
const shortClosedBars = [
  { time: 1100, open: 100, high: 101, low: 94, close: 95 },
  { time: 1200, open: 95, high: 96, low: 87, close: 88 },
];

describe("position labels (short position, drawings-recon 05)", () => {
  it("mirrors the long's labels exactly, with the zones flipped", () => {
    const { texts, rects } = renderPosition(shortBase, shortClosedBars);
    expect(texts).toContain("Target: 10.00 (10.000%) 1000, Amount: 1250, P&L: 250.00");
    expect(texts).toContain("Stop: 10.00 (10.000%) 1000, Amount: 750, P&L: −250.00");
    expect(texts).toContain("Closed P&L: 10.00, Qty: 25");
    expect(texts).toContain("Risk/Reward Ratio: 1");
    // Profit zone below the entry line (y 200 → 220), stop zone above it
    // (y 200 → 180) — the mirror of the long's fills.
    expect(rects).toContainEqual({ style: "rgba(8, 153, 129, 0.2)", x: 100, y: 200, w: 200, h: 20 });
    expect(rects).toContainEqual({ style: "rgba(242, 54, 69, 0.2)", x: 100, y: 180, w: 200, h: 20 });
  });

  it("marks a positive open P&L when the price falls", () => {
    const { texts } = renderPosition(shortBase, [
      { time: 1100, open: 100, high: 101, low: 94, close: 95 },
    ]);
    expect(texts).toContain("Open P&L: 5.00, Qty: 25");
  });

  it("closes at the stop with a negative P&L when price rises through it", () => {
    const { texts } = renderPosition(shortBase, [
      { time: 1100, open: 100, high: 101, low: 94, close: 95 },
      { time: 1200, open: 95, high: 111, low: 94, close: 96 },
    ]);
    expect(texts).toContain("Closed P&L: −10.00, Qty: 25");
  });

  it("checks the stop before the target when one bar hits both", () => {
    const { texts } = renderPosition(shortBase, [
      { time: 1100, open: 100, high: 101, low: 94, close: 95 },
      { time: 1200, open: 95, high: 112, low: 88, close: 90 },
    ]);
    expect(texts).toContain("Closed P&L: −10.00, Qty: 25");
  });

  it("shortens the tags in compact stats mode", () => {
    const { texts } = renderPosition({ ...shortBase, compactStats: true }, shortClosedBars);
    expect(texts).toContain("Target: Amount: 1250, P&L: 250.00");
    expect(texts).toContain("Stop: Amount: 750, P&L: −250.00");
    expect(texts).toContain("Qty: 25, Risk/Reward Ratio: 1");
    expect(texts.join(" ")).not.toMatch(/Closed P&L|\(10\.000%\)/);
  });
});
