import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import type { ISeriesApi, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test";
import { renderMeasureTool } from "../lib/chart-plugins/drawing-tools/measuretools";
import { isDrawingVisibleOn } from "../lib/chart-plugins/drawing-tools/visibility";
import { toChartTime } from "../lib/chart-time.ts";
import { ObjectTreePage } from "../pages/chart/ObjectTreePage.tsx";
import { DrawingSettingsDialog } from "../pages/trading/DrawingToolsOverlay.tsx";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { schemaDefaultsFor } from "../pages/trading/drawing-settings-schema.ts";

/**
 * A-034 + A-035 rebuild (live TradingView capture, EURUSD 15m, 3 Dec 2026),
 * plus the A-044 owner order (no histogram box at all).
 *
 * Capture values pinned here: FRVP Nov 24–25, POC 1.09780, VAH 1.09900,
 * VAL 1.09600; Rows Layout "Number Of Rows", Row Size 100, Volume
 * "Up/Down", Value Area Volume 60%, Extend Right OFF; Width 70%,
 * Placement Left; Up #000000 @50%, Down #0c3299 @50%, VA Up #222222
 * @75%, VA Down #0c3299 @75%; VAH/VAL grey 1px, POC #801922 @100% 2px;
 * Developing POC ON (grey 1px), Developing VA OFF (teal 1px); Values
 * OFF, colour #0f0f0f. AVP anchor bar −238 (26 Nov 2026 01:00), POC
 * 1.08630, VAH 1.09251, VAL 1.08261; Rows 100, Volume "Up/Down", Value
 * Area Volume 62%, NO Extend controls; Width 30%, Placement Right; Up
 * #0c3299 @50%, Down #000000 @50%, VA Up #0c3299 @75%, VA Down #222222
 * @75%; VAH/VAL grey 1px, POC #801922 @100% 2px; Developing POC OFF,
 * Developing VA OFF; Values ON, colour #000000; Labels on price scale ON.
 *
 * TV's FRVP currently renders NO histogram bars (its computed data
 * appears empty) — that is TV's current state, NOT the target: our
 * FRVP renders its rows correctly from data.
 */

type Fill = { style: string; x: number; y: number; w: number; h: number };
type Stroke = { style: string; width: number; x1: number; y1: number; x2: number; y2: number };

function buildPrimitive(
  bars: readonly { time: number; open: number; low: number; high: number; close: number; volume?: number }[],
  yOf: (price: number) => number,
) {
  const chart = {
    timeScale: () => ({ timeToCoordinate: (time: number) => (time - toChartTime(0)) * 20 }),
    paneSize: () => ({ width: 640, height: 480 }),
    options: () => ({ layout: { background: { type: "solid", color: "#101113" } } }),
  };
  const series = {
    subscribeDataChanged: vi.fn(),
    data: () => bars.map((bar) => ({ ...bar, time: toChartTime(bar.time) })),
    options: () => ({ priceFormat: { minMove: 1 } }),
    priceToCoordinate: yOf,
    priceFormatter: () => ({ format: (v: number) => String(v) }),
  };
  const primitive = new DrawingsPrimitive();
  primitive.attached({ chart, series, requestUpdate: vi.fn() } as unknown as SeriesAttachedParameter<Time>);
  primitive.setVolumeSeries({
    subscribeDataChanged: vi.fn(),
    data: () => bars.map((bar) => ({ time: toChartTime(bar.time), value: bar.volume })),
  } as unknown as ISeriesApi<SeriesType>);
  return primitive;
}

function renderDrawing(
  primitive: DrawingsPrimitive,
  drawing: DrawingLine,
) {
  const texts: string[] = [];
  const fills: Fill[] = [];
  const strokes: Stroke[] = [];
  let path: { x: number; y: number }[] = [];
  const context = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "",
    textBaseline: "",
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push({ style: this.fillStyle, x, y, w, h });
    },
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    beginPath() {
      path = [];
    },
    setLineDash: vi.fn(),
    moveTo(x: number, y: number) {
      path.push({ x, y });
    },
    lineTo(x: number, y: number) {
      path.push({ x, y });
    },
    stroke() {
      if (path.length >= 2) {
        strokes.push({
          style: this.strokeStyle,
          width: this.lineWidth,
          x1: path[0]!.x,
          y1: path[0]!.y,
          x2: path[path.length - 1]!.x,
          y2: path[path.length - 1]!.y,
        });
      }
    },
    fillText(t: string) {
      texts.push(t);
    },
    fill: vi.fn(),
    roundRect: vi.fn(),
    measureText: (t: string) => ({ width: t.length * 6 }),
  };
  const scope = {
    context,
    mediaSize: { width: 640, height: 480 },
    horizontalPixelRatio: 1,
    verticalPixelRatio: 1,
  } as unknown as BitmapCoordinatesRenderingScope;
  const ctx = primitive.resolveContext();
  const entry = primitive.resolveDrawing(drawing, ctx, "normal");
  const info = primitive.drawInfo();
  renderMeasureTool(scope, entry, info);
  return { texts, fills, strokes, entry };
}

// Small harness: price 10–20, box x 20–40, y 10–20, 4 rows of 3px.
const SMALL_BARS = [
  { time: 1, open: 10, low: 10, high: 20, close: 20, volume: 40 },
  { time: 2, open: 20, low: 10, high: 20, close: 10, volume: 40 },
];

function smallDrawing(type: "frvp" | "avp", overrides: Partial<DrawingLine> = {}): DrawingLine {
  const drawing: DrawingLine = {
    id: "profile",
    type,
    price: 20,
    color: "#2962ff",
    points: [{ time: 1, price: 20 }],
    profileRows: 4,
    profileValueArea: 100,
  };
  if (type === "frvp") drawing.points!.push({ time: 2, price: 10 });
  return { ...drawing, ...overrides };
}

// Tall harness: price 0–100, 4 rows of 25px (h 24, so Values text fits).
const TALL_Y = (price: number) => 200 - price;

function tallDrawing(type: "frvp" | "avp", overrides: Partial<DrawingLine> = {}): DrawingLine {
  const drawing: DrawingLine = {
    id: "profile",
    type,
    price: 100,
    color: "#2962ff",
    points: [{ time: 1, price: 100 }],
    profileRows: 4,
    profileValueArea: 100,
  };
  if (type === "frvp") drawing.points!.push({ time: 2, price: 0 });
  return { ...drawing, ...overrides };
}

describe("A-034/A-035 schema defaults match the live capture", () => {
  it("Row Size is 100 rows on both tools", () => {
    expect(schemaDefaultsFor("frvp").profileRows).toBe(100);
    expect(schemaDefaultsFor("avp").profileRows).toBe(100);
  });

  it("FRVP defaults: VA 60, width 70%, Left, Values off in #0f0f0f", () => {
    expect(schemaDefaultsFor("frvp")).toMatchObject({
      profileValueArea: 60, profileWidth: 0.7, profilePlacement: "left",
      profileShowValues: false, profileValuesColor: "#0f0f0f",
      profileUpColor: "#000000", profileDownColor: "#0c3299",
      profileVaUpColor: "#222222", profileVaDownColor: "#0c3299",
      profileVahWidth: 1, profileValWidth: 1, profilePocWidth: 2,
      profileDevelopingPocWidth: 1, profileDevelopingVaWidth: 1,
      profileShowDevelopingPoc: true, profileShowDevelopingVa: false,
    });
  });

  it("AVP defaults: VA 62, width 30%, Right, Values on in #000000, VAH/VAL 1px", () => {
    expect(schemaDefaultsFor("avp")).toMatchObject({
      profileValueArea: 62, profileWidth: 0.3, profilePlacement: "right",
      profileShowValues: true, profileValuesColor: "#000000",
      profileUpColor: "#0c3299", profileDownColor: "#000000",
      profileVaUpColor: "#0c3299", profileVaDownColor: "#222222",
      profileVahWidth: 1, profileValWidth: 1, profilePocWidth: 2,
      profileDevelopingPocWidth: 1, profileDevelopingVaWidth: 1,
      profileShowDevelopingPoc: false, profileShowDevelopingVa: false,
      profileShowPriceScaleLabels: true,
    });
  });
});

describe("A-034/A-035 dialog shows the capture defaults and no box rows", () => {
  function renderDialog(drawing: DrawingLine) {
    return render(
      <DrawingSettingsDialog
        drawing={drawing}
        currentTf="15m"
        onUpdate={vi.fn()}
        onRemove={vi.fn()}
        onClose={vi.fn()}
      />,
    );
  }

  it.each(["frvp", "avp"] as const)("Row size is 100 and the Style tab has no Histogram Box rows (%s)", (type) => {
    const drawing: DrawingLine = {
      id: "v1", type, time: 1000, price: 100, color: "#57b7a5",
      ...(type === "frvp" ? { time2: 2000, price2: 50 } : {}),
    };
    renderDialog(drawing);
    expect((screen.getByLabelText("Row size") as HTMLInputElement).value).toBe("100");
    fireEvent.click(screen.getByRole("tab", { name: "Style" }));
    expect(screen.queryByLabelText("Histogram box")).toBeNull();
    expect(screen.queryByLabelText("Histogram box opacity")).toBeNull();
  });
});

describe("A-034/A-035 rendering: solid bars, no box, capture geometry", () => {
  it("paints no histogram box wash on either tool", () => {
    for (const type of ["frvp", "avp"] as const) {
      const { fills } = renderDrawing(buildPrimitive(SMALL_BARS, (p) => 30 - p), smallDrawing(type));
      expect(fills.every((f) => f.h === 2)).toBe(true);
      expect(fills.some((f) => f.style === "rgba(38, 198, 218, 0.05)")).toBe(false);
    }
  });

  it("FRVP rows are solid bars from the left edge; AVP rows are solid bars from the pane's right edge", () => {
    const frvp = renderDrawing(buildPrimitive(SMALL_BARS, (p) => 30 - p), smallDrawing("frvp"));
    expect(frvp.fills).toHaveLength(8);
    expect(Math.min(...frvp.fills.map((f) => f.x))).toBe(20);
    expect(Math.max(...frvp.fills.map((f) => f.x + f.w))).toBe(34);
    const avp = renderDrawing(buildPrimitive(SMALL_BARS, (p) => 30 - p), smallDrawing("avp"));
    expect(avp.fills).toHaveLength(8);
    expect(Math.max(...avp.fills.map((f) => f.x + f.w))).toBe(640);
    expect(Math.min(...avp.fills.map((f) => f.x))).toBe(634);
  });

  it("AVP Placement Left grows from the chart's left edge (x=0), not from the anchor", () => {
    const { fills } = renderDrawing(
      buildPrimitive(SMALL_BARS, (p) => 30 - p),
      smallDrawing("avp", { profilePlacement: "left" }),
    );
    expect(fills).toHaveLength(8);
    expect(Math.min(...fills.map((f) => f.x))).toBe(0);
    expect(Math.max(...fills.map((f) => f.x + f.w))).toBe(6);
  });

  it("FRVP Placement Right ends at the box's right edge", () => {
    const { fills } = renderDrawing(
      buildPrimitive(SMALL_BARS, (p) => 30 - p),
      smallDrawing("frvp", { profilePlacement: "right" }),
    );
    expect(fills).toHaveLength(8);
    expect(Math.max(...fills.map((f) => f.x + f.w))).toBe(40);
    expect(Math.min(...fills.map((f) => f.x))).toBe(26);
  });

  it("colours scope by segment and VA: up/down outside, VA up/down inside, 0.5 outside / 0.75 inside", () => {
    // VA 100%: every row inside → VA colours at 0.75.
    const inVa = renderDrawing(buildPrimitive(SMALL_BARS, (p) => 30 - p), smallDrawing("frvp"));
    expect(inVa.fills.map((f) => f.style).sort()).toEqual([
      "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)",
      "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)",
    ].sort());
    // VA 1%: only the POC row inside — the rest at 0.5 in the
    // outside-VA colours (FRVP up black / down blue).
    const outVa = renderDrawing(
      buildPrimitive(SMALL_BARS, (p) => 30 - p),
      smallDrawing("frvp", { profileValueArea: 1 }),
    );
    expect(outVa.fills.some((f) => f.style === "rgba(0, 0, 0, 0.5)")).toBe(true);
    expect(outVa.fills.some((f) => f.style === "rgba(12, 50, 153, 0.5)")).toBe(true);
  });

  it("Values: FRVP shows none by default; AVP shows one total per row (never 'up × down')", () => {
    const tallBars = [
      { time: 1, open: 0, low: 0, high: 100, close: 100, volume: 40000 },
      { time: 2, open: 100, low: 0, high: 100, close: 0, volume: 40000 },
    ];
    const frvp = renderDrawing(buildPrimitive(tallBars, TALL_Y), tallDrawing("frvp"));
    expect(frvp.texts).toEqual([]);
    const avp = renderDrawing(buildPrimitive(tallBars, TALL_Y), tallDrawing("avp"));
    // One total per row: 20K up + 20K down = "20 K" (tvVolume).
    expect(avp.texts).toEqual(["20 K", "20 K", "20 K", "20 K"]);
    expect(avp.texts.every((t) => !t.includes("×"))).toBe(true);
  });

  it("Delta is diverging: positive deltas grow from the left edge, negative from the right edge", () => {
    const upBars = [
      { time: 1, open: 0, low: 0, high: 100, close: 100, volume: 60000 },
      { time: 2, open: 100, low: 0, high: 100, close: 0, volume: 20000 },
    ];
    const positive = renderDrawing(
      buildPrimitive(upBars, TALL_Y),
      tallDrawing("frvp", { profileVolumeMode: "delta" }),
    );
    expect(positive.fills).toHaveLength(4);
    expect(positive.fills.every((f) => f.x === 20)).toBe(true);
    const downBars = [
      { time: 1, open: 0, low: 0, high: 100, close: 100, volume: 20000 },
      { time: 2, open: 100, low: 0, high: 100, close: 0, volume: 60000 },
    ];
    const negative = renderDrawing(
      buildPrimitive(downBars, TALL_Y),
      tallDrawing("frvp", { profileVolumeMode: "delta" }),
    );
    expect(negative.fills).toHaveLength(4);
    expect(negative.fills.every((f) => f.x + f.w === 40)).toBe(true);
  });

  it("bell shape: the longest bar is on the POC row, tapering above and below", () => {
    const bars = [
      { time: 1, open: 0, low: 0, high: 100, close: 50, volume: 10000 },
      { time: 2, open: 25, low: 25, high: 75, close: 75, volume: 30000 },
      { time: 3, open: 75, low: 50, high: 75, close: 50, volume: 20000 },
    ];
    // FRVP range covers all three bars (time 1–3).
    const drawing: DrawingLine = {
      id: "profile", type: "frvp", price: 100, color: "#2962ff",
      points: [{ time: 1, price: 100 }, { time: 3, price: 0 }],
      profileRows: 4, profileValueArea: 100,
    };
    const { fills } = renderDrawing(buildPrimitive(bars, TALL_Y), drawing);
    // Row bands (price → y): 0–25 → y 175, 25–50 → y 150,
    // 50–75 → y 125 (POC row), 75–100 → y 100.
    const widestByY = new Map<number, number>();
    for (const f of fills) widestByY.set(f.y, Math.max(widestByY.get(f.y) ?? 0, f.w));
    const w = (y: number) => widestByY.get(y) ?? 0;
    expect(w(125)).toBeGreaterThan(w(150));
    expect(w(150)).toBeGreaterThan(w(175));
    expect(w(125)).toBeGreaterThan(w(100));
  });

  it("AVP VAH/VAL are 1px grey, POC is 2px #801922", () => {
    const { strokes } = renderDrawing(buildPrimitive(SMALL_BARS, (p) => 30 - p), smallDrawing("avp"));
    const levels = strokes.filter((s) => !s.style.startsWith("rgba("));
    expect(levels).toHaveLength(3);
    expect(levels.find((s) => s.style === "#801922")).toMatchObject({ width: 2 });
    expect(levels.filter((s) => s.style === "#000000").map((s) => s.width)).toEqual([1, 1]);
  });
});

describe("A-034/A-044 hit-test: bars only, no box hit area", () => {
  it("a click on a row bar selects the profile; a click inside the old box but off any bar does not", () => {
    const primitive = buildPrimitive(SMALL_BARS, (p) => 30 - p);
    // AVP: bars sit at the pane's right edge (x 634–640); the old box
    // spanned x 20–40, y 10–20. (30, 15) is inside that box, far from
    // every bar and from every corner handle.
    const avp = renderDrawing(primitive, smallDrawing("avp"));
    expect(hitTest([avp.entry], { x: 638, y: 12 })).toEqual({ id: "profile", region: { kind: "body" } });
    expect(hitTest([avp.entry], { x: 30, y: 15 })).toBeNull();
    // FRVP: (30, 12) is on the down segment of a row, away from the
    // corner handles; (30, 2) is outside the profile entirely.
    const frvp = renderDrawing(primitive, smallDrawing("frvp"));
    expect(hitTest([frvp.entry], { x: 30, y: 12 })).toEqual({ id: "profile", region: { kind: "body" } });
    expect(hitTest([frvp.entry], { x: 30, y: 2 })).toBeNull();
  });
});

describe("A-034 visibility per timeframe + Object Tree flag", () => {
  const hiddenOnMinutes: DrawingLine = {
    id: "v1", type: "avp", time: 1000, price: 100, color: "#2962ff",
    visibilityRanges: { minutesOn: false, hoursOn: true, daysOn: true, weeksOn: true, monthsOn: true },
  };

  it("Minutes OFF hides the profile on 15m but not on 1h", () => {
    expect(isDrawingVisibleOn(hiddenOnMinutes, "15m")).toBe(false);
    expect(isDrawingVisibleOn(hiddenOnMinutes, "1h")).toBe(true);
    expect(isDrawingVisibleOn({ ...hiddenOnMinutes, visibilityRanges: undefined }, "15m")).toBe(true);
  });

  function renderTree(drawings: DrawingLine[], intervalLabel: string) {
    return render(
      <ObjectTreePage
        symbol="FX:EURUSD"
        intervalLabel={intervalLabel}
        showVolume={false}
        indicators={[]}
        onRemoveIndicator={vi.fn()}
        drawings={drawings}
        onUpdateDrawing={vi.fn()}
        onRemoveDrawing={vi.fn()}
        onSelectDrawing={vi.fn()}
        bar={null}
        intraday={false}
        subDaily={false}
      />,
    );
  }

  it("flags the row 'hidden on current interval' on 15m, and not on 1h", () => {
    const { unmount } = renderTree([hiddenOnMinutes], "15m");
    expect(screen.getByText("hidden on current interval")).toBeInTheDocument();
    unmount();
    renderTree([hiddenOnMinutes], "1h");
    expect(screen.queryByText("hidden on current interval")).toBeNull();
  });
});
