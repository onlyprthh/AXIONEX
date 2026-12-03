import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import { resolveEntry, type ResolveCtx } from "../lib/chart-plugins/drawing-tools/resolve.ts";
import { renderEntry } from "../lib/chart-plugins/drawing-tools/renderers";
import type { DrawCtxInfo, ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types";
import { DrawingSettingsDialog } from "../pages/trading/DrawingToolsOverlay.tsx";
import type { DrawingLine } from "../pages/trading/constants.ts";

// Final live-TV settings test fixes (29 Nov 2026): the three confirmed
// mismatches — range Text tab + Extend + Stats checklist + Label rows,
// profile Coordinates bar-only, position zone opacities + Lines row.

// ── Range Extend (resolveEntry) ────────────────────────────────────────────
// The mocks model the real chart-time boundary — the series holds
// chart-shifted bar times and coordinateToTime returns chart time — so
// the test passes in any timezone (a mock returning raw UTC passes under
// TZ=UTC and fails by exactly the local offset elsewhere).

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 65100,
  low: 64900,
  close: 65050,
}));

function ctx(): ResolveCtx {
  return {
    intervalSec: 3600,
    data: bars,
    chart: {
      timeScale: () => ({
        coordinateToTime: (x: number) => toChartTime(T0 + x * 60),
        timeToCoordinate: (t: number) => (fromChartTime(t) - T0) / 60,
        coordinateToLogical: (x: number) => x / 10,
        logicalToCoordinate: (l: number) => l * 10,
        width: () => 800,
        height: () => 30,
        getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
        subscribeVisibleLogicalRangeChange: () => undefined,
        unsubscribeVisibleLogicalRangeChange: () => undefined,
      }),
      paneSize: () => ({ width: 800, height: 600 }),
    },
    series: {
      data: () => bars,
      coordinateToPrice: (y: number) => 65000 - y * 10,
      priceToCoordinate: (p: number) => (65000 - p) / 10,
      priceFormatter: () => ({ format: (v: number) => String(v) }),
      options: () => ({ priceFormat: { minMove: 0.01 } }),
    },
  } as unknown as ResolveCtx;
}

const range = (type: "daterange" | "pricerange" | "datepricerange", over: Partial<DrawingLine> = {}): DrawingLine =>
  ({
    id: "r1",
    type,
    time: T0 + 6000,
    price: 64000,
    time2: T0 + 12000,
    price2: 63500,
    color: "#2962ff",
    points: [
      { time: T0 + 6000, price: 64000 },
      { time: T0 + 12000, price: 63500 },
    ],
    ...over,
  }) as DrawingLine;

describe("range Extend resolves the band to the pane edge", () => {
  it("leaves the points alone with no Extend set", () => {
    const e = resolveEntry(range("daterange"), ctx(), "normal");
    expect(e.pts).toEqual([
      { x: 100, y: 100 },
      { x: 200, y: 150 },
    ]);
  });

  it("stretches a Date range vertically to the full pane height", () => {
    const e = resolveEntry(range("daterange", { rangeExtendVertical: true }), ctx(), "normal");
    expect(e.pts).toEqual([
      { x: 100, y: 0 },
      { x: 200, y: 600 },
    ]);
  });

  it("stretches a Price range horizontally to the full pane width", () => {
    const e = resolveEntry(range("pricerange", { rangeExtendHorizontal: true }), ctx(), "normal");
    expect(e.pts).toEqual([
      { x: 0, y: 100 },
      { x: 800, y: 150 },
    ]);
  });

  it("ignores the wrong direction's extend flag", () => {
    const e = resolveEntry(range("daterange", { rangeExtendHorizontal: true }), ctx(), "normal");
    expect(e.pts).toEqual([
      { x: 100, y: 100 },
      { x: 200, y: 150 },
    ]);
    const p = resolveEntry(range("pricerange", { rangeExtendVertical: true }), ctx(), "normal");
    expect(p.pts).toEqual([
      { x: 100, y: 100 },
      { x: 200, y: 150 },
    ]);
  });

  it("does not extend the combined Date and price range (TV has no Extend row for it)", () => {
    const e = resolveEntry(
      range("datepricerange", { rangeExtendVertical: true, rangeExtendHorizontal: true }),
      ctx(),
      "normal",
    );
    expect(e.pts).toEqual([
      { x: 100, y: 100 },
      { x: 200, y: 150 },
    ]);
  });

  it("does not move the stored anchors", () => {
    const d = range("daterange", { rangeExtendVertical: true });
    resolveEntry(d, ctx(), "normal");
    expect(d.time).toBe(T0 + 6000);
    expect(d.time2).toBe(T0 + 12000);
    expect(d.price).toBe(64000);
    expect(d.price2).toBe(63500);
  });
});

// ── Position zone opacity (renderPosition) ─────────────────────────────────
// The zone fills (posFill) are the only fillRect calls in a position
// render, so their recorded styles pin the zone alpha.

const T1 = 1000;
const T2 = 2000;

const posBase: DrawingLine = {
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

function renderPositionRects(drawing: DrawingLine) {
  const rects: { style: string; x: number; y: number; w: number; h: number }[] = [];
  const context: Record<string, unknown> = {
    fillText: vi.fn(),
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
    set: (v: string) => { font = v; },
  });
  let fillStyle = "";
  Object.defineProperty(context, "fillStyle", {
    get: () => fillStyle,
    set: (v: string) => { fillStyle = v; },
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
    // Two bars inside the box: the first reaches the entry, the second
    // reaches the target, so the trade closes at the target — the profit
    // zone is fully "played" (its set opacity) and the stop zone is fully
    // "unplayed" (half its set opacity, A-033). Only the two zone fills
    // are recorded as fillRects (labels use roundRect, the diagonal uses
    // strokes).
    bars: () => [
      { time: 1100, open: 100, high: 106, low: 99, close: 105 },
      { time: 1200, open: 105, high: 113, low: 104, close: 112 },
    ],
    timeToX: () => 200,
    priceToY: (p: number) => 400 - p * 2,
    yToPrice: (y: number) => (400 - y) / 2,
  } as unknown as DrawCtxInfo;
  renderEntry(scope, entry, info);
  return rects;
}

describe("position zone opacity (live-TV settings test, 29 Nov 2026)", () => {
  // The trade closes at the target, so the profit zone is fully played
  // (its set opacity) and the stop zone is fully unplayed (half its set
  // opacity, A-033's two-tone rule). Each test pins its zone's own
  // opacity through that split.
  it("uses each zone's own opacity", () => {
    const rects = renderPositionRects({ ...posBase, positionProfitOpacity: 0.5, positionStopOpacity: 0.1 });
    expect(rects).toContainEqual({ style: "rgba(8, 153, 129, 0.5)", x: 100, y: 180, w: 200, h: 20 });
    expect(rects).toContainEqual({ style: "rgba(242, 54, 69, 0.05)", x: 100, y: 200, w: 200, h: 20 });
  });

  it("falls back to the legacy global fillOpacity when no per-zone opacity is set", () => {
    const rects = renderPositionRects({ ...posBase, fillOpacity: 0.6 });
    expect(rects).toContainEqual({ style: "rgba(8, 153, 129, 0.6)", x: 100, y: 180, w: 200, h: 20 });
    expect(rects).toContainEqual({ style: "rgba(242, 54, 69, 0.3)", x: 100, y: 200, w: 200, h: 20 });
  });

  it("prefers the per-zone opacity over the legacy fillOpacity", () => {
    const rects = renderPositionRects({ ...posBase, fillOpacity: 0.6, positionProfitOpacity: 0.3 });
    expect(rects).toContainEqual({ style: "rgba(8, 153, 129, 0.3)", x: 100, y: 180, w: 200, h: 20 });
    expect(rects).toContainEqual({ style: "rgba(242, 54, 69, 0.3)", x: 100, y: 200, w: 200, h: 20 });
  });

  it("defaults both zones to 0.2 with neither set", () => {
    const rects = renderPositionRects(posBase);
    expect(rects).toContainEqual({ style: "rgba(8, 153, 129, 0.2)", x: 100, y: 180, w: 200, h: 20 });
    expect(rects).toContainEqual({ style: "rgba(242, 54, 69, 0.1)", x: 100, y: 200, w: 200, h: 20 });
  });
});

// ── Dialog: range Text tab + profile Coordinates bar-only ──────────────────

function renderDialog(
  drawing: DrawingLine,
  onUpdate = vi.fn(),
  bars?: { barIndexOf: (time: number) => number | null; barTimeAt: (index: number) => number | null },
) {
  const onRemove = vi.fn();
  const onClose = vi.fn();
  render(
    <DrawingSettingsDialog
      drawing={drawing}
      currentTf="15m"
      barIndexOf={bars?.barIndexOf}
      barTimeAt={bars?.barTimeAt}
      onUpdate={onUpdate}
      onRemove={onRemove}
      onClose={onClose}
    />,
  );
  return { onUpdate, onRemove, onClose };
}

const barResolvers = {
  barIndexOf: (t: number) => (t === 1000 ? 76 : t === 2000 ? 161 : null),
  barTimeAt: (i: number) => (i === 76 ? 1000 : i === 161 ? 2000 : null),
};

describe("range Text tab (live-TV settings test, 29 Nov 2026)", () => {
  const rangeDrawing: DrawingLine = {
    id: "r1",
    type: "datepricerange",
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 90,
    color: "#2962ff",
  };

  it("has a Text tab with colour, size, Bold/Italic and a text box — no alignment, no Background/Border", async () => {
    const user = userEvent.setup();
    renderDialog(rangeDrawing);
    await user.click(screen.getByRole("tab", { name: "Text" }));
    expect(screen.getByPlaceholderText("Add text")).toBeInTheDocument();
    expect(screen.getByTitle("Font size")).toBeInTheDocument();
    expect(screen.getByTitle("Bold")).toBeInTheDocument();
    expect(screen.getByTitle("Italic")).toBeInTheDocument();
    expect(screen.queryByTitle("Vertical alignment")).toBeNull();
    expect(screen.queryByTitle("Horizontal alignment")).toBeNull();
    expect(screen.queryByText("Background")).toBeNull();
    expect(screen.queryByText("Border")).toBeNull();
  });

  it("round-trips Text-tab text through Ok", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(rangeDrawing);
    await user.click(screen.getByRole("tab", { name: "Text" }));
    await user.type(screen.getByPlaceholderText("Add text"), "QM");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ text: "QM" }));
  });
});

describe("range Style tab checklist and Label rows (live-TV settings test, 29 Nov 2026)", () => {
  const rangeDrawing: DrawingLine = {
    id: "r1",
    type: "datepricerange",
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 90,
    color: "#2962ff",
  };

  it("shows the 6-row INFO checklist and the Label rows, not the old toggles", async () => {
    const user = userEvent.setup();
    renderDialog(rangeDrawing);
    await user.click(screen.getByRole("button", { name: "Stats" }));
    for (const label of ["Price range", "Percent change", "Change in pips", "Bars range", "Date/time range", "Volume"]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
    expect(screen.queryByLabelText("Show statistics")).toBeNull();
    expect(screen.queryByLabelText("Statistics background")).toBeNull();
    expect(screen.queryByLabelText("Statistics text")).toBeNull();
    expect(screen.queryByLabelText("Statistics font size")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Label$/ }));
    expect(screen.getByRole("slider", { name: "Opacity" })).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByLabelText("Label font size")).toBeInTheDocument();
    expect(screen.getByLabelText("Label background")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Label background color" }));
    expect(screen.getByRole("slider", { name: "Opacity" })).toHaveAttribute("aria-valuenow", "100");
  });

  it("unchecks one checklist row and commits only that row off", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(rangeDrawing);
    await user.click(screen.getByRole("button", { name: "Stats" }));
    await user.click(screen.getByLabelText("Percent change"));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ statsFields: expect.objectContaining({ pct: false }) }),
    );
  });

  it("shows the Extend row only on the variant TV documents", () => {
    renderDialog({ ...rangeDrawing, type: "daterange" });
    expect(screen.getByLabelText("Extend vertically")).toBeInTheDocument();
    expect(screen.queryByLabelText("Extend horizontally")).toBeNull();
  });
});

describe("profile Coordinates expose date and read-only price references", () => {
  it("FRVP shows both bar and date coordinates", async () => {
    const user = userEvent.setup();
    renderDialog(
      {
        id: "v1",
        type: "frvp",
        time: 1000,
        price: 100,
        time2: 2000,
        price2: 90,
        color: "#2962ff",
        points: [
          { time: 1000, price: 100 },
          { time: 2000, price: 90 },
        ],
      },
      vi.fn(),
      barResolvers,
    );
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("#1 (bar)")).toHaveValue(76);
    expect(screen.getByLabelText("#2 (bar)")).toHaveValue(161);
    expect(screen.getByLabelText("Price 1")).toHaveAttribute("readonly");
    expect(screen.queryByLabelText("Time 1 (Unix seconds)")).toBeNull();
    expect(screen.getByLabelText("Date 1")).toBeInTheDocument();
    expect(screen.getByLabelText("Price 2")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Date 2")).toBeInTheDocument();
  });

  it("AVP shows only the first anchor", async () => {
    const user = userEvent.setup();
    renderDialog(
      {
        id: "v2",
        type: "avp",
        time: 1000,
        price: 100,
        color: "#2962ff",
        points: [{ time: 1000, price: 100 }],
      },
      vi.fn(),
      barResolvers,
    );
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("#1 (bar)")).toHaveValue(76);
    expect(screen.queryByLabelText("#2 (bar)")).toBeNull();
    expect(screen.getByLabelText("Price 1")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Date 1")).toBeInTheDocument();
  });

  it("editing #2 (bar) moves the second anchor", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(
      {
        id: "v1",
        type: "frvp",
        time: 1000,
        price: 100,
        time2: 2000,
        price2: 90,
        color: "#2962ff",
        points: [
          { time: 1000, price: 100 },
          { time: 2000, price: 90 },
        ],
      },
      vi.fn(),
      barResolvers,
    );
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    fireEvent.change(screen.getByLabelText("#2 (bar)"), { target: { value: "76" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({
      points: [
        { time: 1000, price: 100 },
        { time: 1000, price: 90 },
      ],
      time2: 1000,
    });
  });
});

describe("position Style tab zone opacities (live-TV settings test, 29 Nov 2026)", () => {
  const longPos: DrawingLine = {
    id: "p1",
    type: "position",
    side: "long",
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 90,
    stopPrice: 90,
    targetPrice: 110,
    color: "#787b86",
  };

  it("shows per-zone opacity sliders and no global Background opacity", async () => {
    const user = userEvent.setup();
    renderDialog(longPos);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    await user.click(screen.getByRole("button", { name: "Stop color" }));
    expect(screen.getByRole("slider", { name: "Opacity" })).toHaveAttribute("aria-valuenow", "20");
    await user.click(screen.getByRole("button", { name: "Target color" }));
    expect(screen.getByRole("slider", { name: "Opacity" })).toHaveAttribute("aria-valuenow", "20");
    expect(screen.queryByLabelText("Background opacity")).toBeNull();
  });

  it("shows the Lines row in grey with the 2px default and solid style", async () => {
    const user = userEvent.setup();
    renderDialog(longPos);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    await user.click(screen.getByRole("button", { name: "Line appearance" }));
    // A-018: the position line follows the global default (2px) — the
    // creation path (manager makePosition) and the dialog default agree.
    // TV's own Lines row is 1px (live-TV settings test, 29 Nov 2026);
    // the owner's 2px default governs here.
    expect(screen.getByRole("button", { name: "2px" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTitle("solid")).toBeNull();
    // Owner order (2 Dec 2026): the width range 0.75–2 covers 1 and 1.5,
    // so both buttons now exist — unpressed, since the 2px default governs.
    expect(screen.getByRole("button", { name: "1px" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "1.5px" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "0.5px" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "#00bcd4" }));
    expect(screen.getByRole("button", { name: "#00bcd4" })).toHaveAttribute("aria-pressed", "true");
  });

  it("commits a zone opacity change through Ok", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(longPos);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    await user.click(screen.getByRole("button", { name: "Stop color" }));
    fireEvent.change(screen.getByLabelText("Opacity percentage"), { target: { value: "50" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ positionStopOpacity: 0.5 }));
  });
});
