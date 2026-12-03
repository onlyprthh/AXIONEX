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
  // Line segments (moveTo → lineTo) with the dash in force at the time,
  // so the diagonal can be pinned: its endpoints and its dashed pattern.
  const segments: { x1: number; y1: number; x2: number; y2: number; dash: number[] | null }[] = [];
  const dashes: number[][] = [];
  const strokes: string[] = [];
  let pen: { x: number; y: number } | null = null;
  let dash: number[] | null = null;
  let strokeStyle = "";
  const context: Record<string, unknown> = {
    fillText: vi.fn((t: string) => texts.push(t)),
    measureText: (t: string) => ({ width: t.length * 6 }),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => rects.push({ style: fillStyle, x, y, w, h })),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    setLineDash: vi.fn((d: number[]) => { dash = d; dashes.push(d); }),
    moveTo: vi.fn((x: number, y: number) => { pen = { x, y }; }),
    lineTo: vi.fn((x: number, y: number) => { if (pen) segments.push({ x1: pen.x, y1: pen.y, x2: x, y2: y, dash }); pen = { x, y }; }),
    stroke: vi.fn(() => strokes.push(strokeStyle)),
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
  Object.defineProperty(context, "strokeStyle", {
    get: () => strokeStyle,
    set: (v: string) => { strokeStyle = v; },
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
  return { texts, fonts, fills, rects, segments, dashes, strokes };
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
    // (y 200 → 180) — the mirror of the long's fills. Closed by the
    // target, so the profit zone is all "played" at its full 20% while
    // the stop zone is all "unplayed" at half, 10% (A-033, TV video).
    expect(rects).toContainEqual({ style: "rgba(8, 153, 129, 0.2)", x: 100, y: 200, w: 200, h: 20 });
    expect(rects).toContainEqual({ style: "rgba(242, 54, 69, 0.1)", x: 100, y: 180, w: 200, h: 20 });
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

describe("position render (A-033, owner's TV video, 3 Dec 2026)", () => {
  it("splits the profit zone at the current price while open, and runs the diagonal to the right edge", () => {
    // One bar: entry reached, price up to 105, target 110 not touched.
    // The mark is the current price 105 (y=190): the profit zone is split
    // there — entry→105 played at the full 20%, 105→target unplayed at
    // half, 10% — and the stop zone (never entered) is all unplayed.
    const { texts, rects, segments } = renderPosition(base, [
      { time: 1100, open: 100, high: 106, low: 99, close: 105 },
    ]);
    expect(texts).toContain("Open P&L: 5.00, Qty: 25");
    expect(rects).toContainEqual({ style: "rgba(8, 153, 129, 0.2)", x: 100, y: 190, w: 200, h: 10 });
    expect(rects).toContainEqual({ style: "rgba(8, 153, 129, 0.1)", x: 100, y: 180, w: 200, h: 10 });
    expect(rects).toContainEqual({ style: "rgba(242, 54, 69, 0.1)", x: 100, y: 200, w: 200, h: 20 });
    expect(rects).toHaveLength(3);
    // The diagonal runs from the entry point (100, 200) to the right edge
    // (300) at the current price (y=190), dashed.
    expect(segments).toContainEqual({ x1: 100, y1: 200, x2: 300, y2: 190, dash: [5, 6] });
  });

  it("runs the diagonal to the first touch bar at the target once closed", () => {
    const { texts, segments, dashes } = renderPosition(base, closedBars);
    expect(texts).toContain("Closed P&L: 10.00, Qty: 25");
    // Closed at the target: the diagonal ends at the touch bar's x (the
    // mock's timeToX returns 200) at the target level y=180, dashed.
    expect(segments).toContainEqual({ x1: 100, y1: 200, x2: 200, y2: 180, dash: [5, 6] });
    expect(dashes).toEqual([[5, 6]]);
    // No arrowhead: the diagonal is a single moveTo/lineTo pair.
    expect(segments.filter((s) => s.dash)).toHaveLength(1);
  });

  it("the middle label switches Open -> Closed when the price touches the target, and back when the target is raised", () => {
    // The target is touched (bar 2 high 113 >= 110) → Closed.
    expect(renderPosition(base, closedBars).texts).toContain("Closed P&L: 10.00, Qty: 25");
    // The same bars, but the target raised to 115 — a level the price
    // never reached — → Open again at the last bar's close (112 → 12.00).
    // The state is derived from the current levels, not latched: this is
    // the TV video's tv-07 → tv-09 switch (Closed 1.072, then Open again
    // at 1.435).
    const raised = renderPosition({ ...base, targetPrice: 115 }, closedBars);
    expect(raised.texts).toContain("Open P&L: 12.00, Qty: 25");
    expect(raised.texts.join(" ")).not.toContain("Closed P&L");
  });

  it("uses TV's dark pill colours and a white border on the middle label", () => {
    const { fills, strokes } = renderPosition(base, closedBars);
    // Target pill and profitable middle label: dark slate teal; stop
    // pill: dark red — measured from the TV video, not the raw zone
    // colours.
    expect(fills).toContain("#3f6870");
    expect(fills).toContain("#680d20");
    expect(fills).not.toContain("#089981");
    expect(fills).not.toContain("#f23645");
    // The middle label's border is white (the old code passed #39414f).
    expect(strokes).toContain("#ffffff");
  });

  it("the short mirrors the long: diagonal down to the touch bar, profit zone below the entry", () => {
    const { texts, segments, rects } = renderPosition(shortBase, shortClosedBars);
    expect(texts).toContain("Closed P&L: 10.00, Qty: 25");
    // Closed at the target (below the entry for a short): the diagonal
    // runs down from the entry point to the touch bar at the target level.
    expect(segments).toContainEqual({ x1: 100, y1: 200, x2: 200, y2: 220, dash: [5, 6] });
    // The profit zone (below the entry) is all played at 20%; the stop
    // zone (above) is all unplayed at 10%.
    expect(rects).toContainEqual({ style: "rgba(8, 153, 129, 0.2)", x: 100, y: 200, w: 200, h: 20 });
    expect(rects).toContainEqual({ style: "rgba(242, 54, 69, 0.1)", x: 100, y: 180, w: 200, h: 20 });
  });
});

describe("position diagonal live sync (A-042, owner screenshot 3 Dec 2026)", () => {
  // The box ends at t2=2000 but the series' latest bar sits after it
  // (time 3000) — the position was drawn a while ago, so the box's right
  // edge is behind the live edge. The diagonal, the two-tone split and the
  // Open PnL must all follow the LIVE price (the latest bar's close),
  // moving together on every tick — not sit frozen at the last bar close
  // inside the box. Mock priceToY: y = 400 - price * 2, so 108 -> 184,
  // 102 -> 196, 94 -> 212, 92 -> 216, 107 -> 186.
  it("long in profit: diagonal, split and label follow the live price across ticks", () => {
    const tick1 = renderPosition(base, [
      { time: 1100, open: 100, high: 106, low: 99, close: 105 },
      { time: 3000, open: 105, high: 109, low: 104, close: 108 },
    ]);
    expect(tick1.texts).toContain("Open P&L: 8.00, Qty: 25");
    expect(tick1.segments).toContainEqual({ x1: 100, y1: 200, x2: 300, y2: 184, dash: [5, 6] });
    expect(tick1.rects).toContainEqual({ style: "rgba(8, 153, 129, 0.2)", x: 100, y: 184, w: 200, h: 16 });
    expect(tick1.rects).toContainEqual({ style: "rgba(8, 153, 129, 0.1)", x: 100, y: 180, w: 200, h: 4 });
    expect(tick1.rects).toContainEqual({ style: "rgba(242, 54, 69, 0.1)", x: 100, y: 200, w: 200, h: 20 });
    // The live price falls to 102: everything moves down with it, in sync.
    const tick2 = renderPosition(base, [
      { time: 1100, open: 100, high: 106, low: 99, close: 105 },
      { time: 3000, open: 108, high: 109, low: 101, close: 102 },
    ]);
    expect(tick2.texts).toContain("Open P&L: 2.00, Qty: 25");
    expect(tick2.segments).toContainEqual({ x1: 100, y1: 200, x2: 300, y2: 196, dash: [5, 6] });
    expect(tick2.rects).toContainEqual({ style: "rgba(8, 153, 129, 0.2)", x: 100, y: 196, w: 200, h: 4 });
    expect(tick2.rects).toContainEqual({ style: "rgba(8, 153, 129, 0.1)", x: 100, y: 180, w: 200, h: 16 });
  });

  it("long in loss: diagonal and split follow the live price down into the stop box", () => {
    const { texts, segments, rects } = renderPosition(base, [
      { time: 1100, open: 100, high: 101, low: 96, close: 98 },
      { time: 3000, open: 98, high: 99, low: 93, close: 94 },
    ]);
    expect(texts).toContain("Open P&L: −6.00, Qty: 25");
    expect(segments).toContainEqual({ x1: 100, y1: 200, x2: 300, y2: 212, dash: [5, 6] });
    // Profit zone never entered: all unplayed. Stop zone split at 94.
    expect(rects).toContainEqual({ style: "rgba(8, 153, 129, 0.1)", x: 100, y: 180, w: 200, h: 20 });
    expect(rects).toContainEqual({ style: "rgba(242, 54, 69, 0.2)", x: 100, y: 200, w: 200, h: 12 });
    expect(rects).toContainEqual({ style: "rgba(242, 54, 69, 0.1)", x: 100, y: 212, w: 200, h: 8 });
  });

  it("short mirrors the long: diagonal follows the live price in profit and in loss", () => {
    const profit = renderPosition(shortBase, [
      { time: 1100, open: 100, high: 101, low: 94, close: 95 },
      { time: 3000, open: 95, high: 96, low: 91, close: 92 },
    ]);
    expect(profit.texts).toContain("Open P&L: 8.00, Qty: 25");
    expect(profit.segments).toContainEqual({ x1: 100, y1: 200, x2: 300, y2: 216, dash: [5, 6] });
    expect(profit.rects).toContainEqual({ style: "rgba(8, 153, 129, 0.2)", x: 100, y: 200, w: 200, h: 16 });
    expect(profit.rects).toContainEqual({ style: "rgba(8, 153, 129, 0.1)", x: 100, y: 216, w: 200, h: 4 });
    expect(profit.rects).toContainEqual({ style: "rgba(242, 54, 69, 0.1)", x: 100, y: 180, w: 200, h: 20 });
    const loss = renderPosition(shortBase, [
      { time: 1100, open: 100, high: 106, low: 99, close: 105 },
      { time: 3000, open: 105, high: 108, low: 104, close: 107 },
    ]);
    expect(loss.texts).toContain("Open P&L: −7.00, Qty: 25");
    expect(loss.segments).toContainEqual({ x1: 100, y1: 200, x2: 300, y2: 186, dash: [5, 6] });
    expect(loss.rects).toContainEqual({ style: "rgba(8, 153, 129, 0.1)", x: 100, y: 200, w: 200, h: 20 });
    expect(loss.rects).toContainEqual({ style: "rgba(242, 54, 69, 0.2)", x: 100, y: 186, w: 200, h: 14 });
    expect(loss.rects).toContainEqual({ style: "rgba(242, 54, 69, 0.1)", x: 100, y: 180, w: 200, h: 6 });
  });

  it("a closed trade keeps the touch-point diagonal and does not live-track", () => {
    const { texts, segments } = renderPosition(base, [
      ...closedBars,
      { time: 3000, open: 500, high: 510, low: 499, close: 500 },
    ]);
    expect(texts).toContain("Closed P&L: 10.00, Qty: 25");
    expect(texts.join(" ")).not.toContain("400.00");
    // Still ends at the touch bar (the mock's timeToX returns 200) at the
    // target level, even though the live price has run far past it.
    expect(segments).toContainEqual({ x1: 100, y1: 200, x2: 200, y2: 180, dash: [5, 6] });
  });
});
