import { describe, expect, it, vi } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import type { ISeriesApi, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive";
import { renderMeasureTool } from "../lib/chart-plugins/drawing-tools/measuretools";
import { calculateVolumeProfile } from "../lib/chart-plugins/drawing-tools/volume-profile";
import { toChartTime } from "../lib/chart-time.ts";
import type { LtfProfileSnapshot } from "../market/ltfProfile.ts";
import { tickVolumeProfile } from "../market/tickVolume.ts";
import type { DrawingLine } from "../pages/trading/constants";

/**
 * A-029 render tests (live TradingView capture, EURUSD 1h, 3 Dec 2026).
 *
 * Part 1: a volume profile renders NO data-status notice — no "Partial
 * history", no "Partial volume", no LTF title / completeness / capped /
 * unavailable lines, no developing-levels lines — even when the range
 * runs past the loaded bars, some bars carry no volume, or the LTF
 * fetch was capped / incomplete / failed. The tick-volume identity
 * lines and the non-profile error boxes are kept.
 *
 * Part 3 (rebuilt A-034, live TradingView capture EURUSD 15m,
 * 3 Dec 2026): per-tool TV colours/opacities, solid full-height row
 * bars on BOTH tools — FRVP growing from the left, AVP from the
 * right — FRVP 70% / AVP 30% width, AVP level lines spanning the
 * full chart width, VAH/VAL 1px on both tools, and NO histogram box
 * (A-044: no fill, no outline, no hit area). Fallbacks only: every
 * assertion uses a drawing with no explicit profile style fields, so
 * these are the renderer fallbacks.
 */

type Fill = { style: string; x: number; y: number; w: number; h: number };
type Stroke = { style: string; width: number; x1: number; y1: number; x2: number; y2: number };

const BARS = [
  { time: 1, open: 10, low: 10, high: 20, close: 20, volume: 40 },
  { time: 2, open: 20, low: 10, high: 20, close: 10, volume: 40 },
];

function buildPrimitive(bars: readonly { time: number; open: number; low: number; high: number; close: number; volume?: number }[]) {
  const getPriceY = (price: number) => 30 - price;
  const chart = {
    timeScale: () => ({ timeToCoordinate: (time: number) => (time - toChartTime(0)) * 20 }),
    paneSize: () => ({ width: 640, height: 480 }),
    options: () => ({ layout: { background: { type: "solid", color: "#101113" } } }),
  };
  const series = {
    subscribeDataChanged: vi.fn(),
    data: () => bars.map((bar) => ({ ...bar, time: toChartTime(bar.time) })),
    options: () => ({ priceFormat: { minMove: 1 } }),
    priceToCoordinate: getPriceY,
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

function renderDrawing(primitive: DrawingsPrimitive, drawing: DrawingLine) {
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

function profileDrawing(type: "frvp" | "avp", overrides: Partial<DrawingLine> = {}): DrawingLine {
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

const NOTICE = /Partial history|Partial volume|Lower timeframe|Developing levels|Range exceeds 5,000/;

describe("A-029 part 1: no data-status notice on volume profiles", () => {
  it.each(["frvp", "avp"] as const)(
    "never renders the notice for %s, even with partial history and partial volume",
    (type) => {
      // Range starts before the first loaded bar (partial history) and
      // the second bar carries no volume (partial volume 1/2) — the old
      // code annotated both.
      const bars = [
        { time: 1, open: 10, low: 10, high: 20, close: 20, volume: 40 },
        { time: 2, open: 20, low: 10, high: 20, close: 10 },
      ];
      const primitive = buildPrimitive(bars);
      const drawing = profileDrawing(type, {
        points: type === "frvp"
          ? [{ time: 0, price: 20 }, { time: 2, price: 10 }]
          : [{ time: 0, price: 20 }],
      });
      const { texts, entry } = renderDrawing(primitive, drawing);
      expect(entry.volumeProfile!.partialHistory).toBe(true);
      const profile = entry.volumeProfile!.result;
      expect(profile.kind).toBe("profile");
      if (profile.kind === "profile") {
        expect(profile.profile.coveredBars).toBeLessThan(profile.profile.rangeBars);
      }
      expect(texts.join(" ")).not.toMatch(NOTICE);
      expect(texts).toEqual([]);
    },
  );

  it.each(["frvp", "avp"] as const)(
    "never renders LTF lines for %s, even when the LTF fetch was capped and incomplete",
    (type) => {
      const primitive = buildPrimitive(BARS);
      const result = calculateVolumeProfile(BARS, 4, 100, 1);
      expect(result.kind).toBe("profile");
      const snapshot: LtfProfileSnapshot = {
        status: "ready",
        result,
        provenance: {
          source: "ltf-candles",
          provider: "deriv",
          symbol: "EURUSD",
          granularitySec: 60,
          timeframe: "1m",
          chartTimeframe: "1h",
          rangeStart: 1,
          rangeEnd: 2,
          barCount: 120,
          estimatedBars: 120,
          capped: true,
          fetchedAt: 0,
          complete: false,
          missingBars: 6,
        },
      };
      primitive.setLtfProfile("profile", snapshot);
      const { texts, entry } = renderDrawing(primitive, profileDrawing(type));
      // The LTF computation is kept: the rendered profile IS the LTF one.
      expect(entry.volumeProfile!.result).toBe(result);
      expect(texts.join(" ")).not.toMatch(NOTICE);
      expect(texts).toEqual([]);
    },
  );

  it.each(["frvp", "avp"] as const)(
    "never renders the LTF-unavailable line for %s when an LTF refresh fails",
    (type) => {
      const primitive = buildPrimitive(BARS);
      const result = calculateVolumeProfile(BARS, 4, 100, 1);
      primitive.setLtfProfile("profile", {
        status: "error",
        result,
        provenance: {
          source: "ltf-candles",
          provider: "deriv",
          symbol: "EURUSD",
          granularitySec: 60,
          timeframe: "1m",
          chartTimeframe: "1h",
          rangeStart: 1,
          rangeEnd: 2,
          barCount: 120,
          estimatedBars: 120,
          capped: false,
          fetchedAt: 0,
          complete: true,
          missingBars: 0,
        },
        error: "fetch failed",
      });
      const { texts, entry } = renderDrawing(primitive, profileDrawing(type));
      // The stale LTF profile stays visible across the failed refresh.
      expect(entry.volumeProfile!.result).toBe(result);
      expect(texts.join(" ")).not.toMatch(/Lower timeframe unavailable/);
      expect(texts).toEqual([]);
    },
  );

  it("never renders developing-levels lines when developing POC/VA is on", () => {
    const primitive = buildPrimitive(BARS);
    const { texts } = renderDrawing(
      primitive,
      profileDrawing("frvp", { profileShowDevelopingPoc: true, profileShowDevelopingVa: true }),
    );
    expect(texts.join(" ")).not.toMatch(/Developing levels/);
    expect(texts).toEqual([]);
  });

  it("keeps the tick-volume identity lines, and only those", () => {
    const bars = [
      { time: 1, open: 10, low: 10, high: 20, close: 20 },
      { time: 2, open: 20, low: 10, high: 20, close: 10 },
    ];
    const primitive = buildPrimitive(bars);
    const { profile, provenance } = tickVolumeProfile({
      ticks: [
        { time: 100, price: 15 },
        { time: 200, price: 15.5 },
        { time: 300, price: 14.5 },
      ],
      bars,
      timeframe: "1h",
      rows: 4,
      valueArea: 70,
      tickSize: 1,
      derivSymbol: "frxEURUSD",
      provider: "deriv",
      rangeStart: 1,
      rangeEnd: 3599,
      requestsUsed: 2,
      truncated: true,
      fetchedAt: 1_700_010_000_000,
    });
    expect(profile).not.toBeNull();
    primitive.setTickProfile("profile", { status: "ready", profile, provenance });
    const { texts } = renderDrawing(primitive, profileDrawing("frvp", { profileValueArea: 70 }));
    expect(texts).toContain("Tick volume · 3 ticks");
    expect(texts.join(" ")).not.toMatch(/Partial history|Partial volume|Lower timeframe|Developing levels/);
  });

  it("keeps the non-profile error boxes", () => {
    // All-zero volume: "No volume recorded".
    const zero = buildPrimitive([
      { time: 1, open: 10, low: 10, high: 20, close: 20, volume: 0 },
      { time: 2, open: 20, low: 10, high: 20, close: 10, volume: 0 },
    ]);
    expect(renderDrawing(zero, profileDrawing("frvp")).texts).toEqual(["No volume recorded"]);
    // Range with no loaded bars at all: "No loaded bars in range".
    // (A range that far out resolves off-pane, so the entry is built
    // from a resolved on-pane profile with its result swapped to empty
    // — the renderer branch under test is the same one resolveDrawing
    // hands it.)
    const emptyPrim = buildPrimitive(BARS);
    const emptyCtx = emptyPrim.resolveContext();
    const emptyEntry = emptyPrim.resolveDrawing(profileDrawing("frvp"), emptyCtx, "normal");
    expect(emptyEntry.volumeProfile!.result.kind).toBe("profile");
    emptyEntry.volumeProfile = { ...emptyEntry.volumeProfile!, result: { kind: "empty" } };
    const emptyTexts: string[] = [];
    const emptyScope = {
      context: {
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        font: "",
        textAlign: "",
        textBaseline: "",
        fillRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        beginPath: vi.fn(),
        setLineDash: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        fillText: vi.fn((t: string) => emptyTexts.push(t)),
        fill: vi.fn(),
        roundRect: vi.fn(),
        measureText: (t: string) => ({ width: t.length * 6 }),
      },
      mediaSize: { width: 640, height: 480 },
      horizontalPixelRatio: 1,
      verticalPixelRatio: 1,
    } as unknown as BitmapCoordinatesRenderingScope;
    renderMeasureTool(emptyScope, emptyEntry, emptyPrim.drawInfo());
    expect(emptyTexts).toEqual(["No loaded bars in range"]);
  });
});

describe("A-029 part 3 (rebuilt A-034): per-tool TV colours, widths and row shapes", () => {
  it("paints NO histogram box for either tool (A-044)", () => {
    for (const type of ["frvp", "avp"] as const) {
      const { fills } = renderDrawing(buildPrimitive(BARS), profileDrawing(type));
      // Every fill is a row bar (h 2); no full-profile wash, no box.
      expect(fills.every((f) => f.h === 2)).toBe(true);
      expect(fills.some((f) => f.style === "rgba(38, 198, 218, 0.05)")).toBe(false);
    }
  });

  it("draws FRVP rows as full-height solid bars growing from the left", () => {
    const { fills, strokes } = renderDrawing(buildPrimitive(BARS), profileDrawing("frvp"));
    // No row is a stroke (level lines are the only strokes).
    expect(strokes.every((s) => !s.style.startsWith("rgba("))).toBe(true);
    const rowFills = fills.filter((f) => f.h === 2);
    expect(rowFills).toHaveLength(8);
    // Row bands are 3px tall (tick-aligned rowH 3: y 17–20, 14–17,
    // 11–14, 8–11 top-down); the bars fill the band from its top.
    expect(rowFills.map((f) => f.y).sort((a, b) => a - b)).toEqual([8, 11, 14, 17, 8, 11, 14, 17].sort((a, b) => a - b));
    // Up segments start at the box's left edge; down segments follow them.
    expect(rowFills.filter((f) => f.x === 20)).toHaveLength(4);
    // Width 70% of the 20px box = 14px max row; each half (up/down 10 of
    // scale 20) is 7px.
    expect(Math.max(...rowFills.map((f) => f.w))).toBe(7);
    expect(Math.max(...rowFills.map((f) => f.x + f.w)) - 20).toBe(14);
  });

  it("draws AVP rows as full-height solid bars growing from the right", () => {
    const { fills, strokes } = renderDrawing(buildPrimitive(BARS), profileDrawing("avp"));
    // 8 row bars and nothing else; no row is a stroke (level lines are
    // the only strokes).
    expect(fills).toHaveLength(8);
    const rowFills = fills.filter((f) => f.h === 2);
    expect(rowFills).toHaveLength(8);
    expect(strokes.every((s) => s.style === "#801922" || s.style === "#000000")).toBe(true);
    // Full row-band height, each row's outer (up) segment ending at
    // the pane's right edge (placement right); the down segment sits
    // just inside it, so the row as a whole still reaches the edge.
    expect(Math.max(...rowFills.map((f) => f.x + f.w))).toBe(640);
    expect(rowFills.filter((f) => f.x + f.w === 640)).toHaveLength(4);
    // Width 30% of the 20px box = 6px max row; each half is 3px.
    expect(Math.max(...rowFills.map((f) => f.w))).toBe(3);
  });

  it("uses TV's per-tool row colours, swapped between FRVP and AVP, at 0.5 outside / 0.75 inside the VA", () => {
    // Value area 100%: every row is inside it → 0.75 alpha, VA colours.
    const frvpVa = renderDrawing(buildPrimitive(BARS), profileDrawing("frvp"));
    const frvpVaFills = frvpVa.fills.filter((f) => f.h === 2);
    expect(frvpVaFills.map((f) => f.style).sort()).toEqual([
      "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)",
      "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)",
    ].sort());
    const avpVa = renderDrawing(buildPrimitive(BARS), profileDrawing("avp"));
    const avpVaFills = avpVa.fills.filter((f) => f.h === 2);
    expect(avpVaFills.map((f) => f.style).sort()).toEqual([
      "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)",
      "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)",
    ].sort());
    // Value area 1%: only the POC row is inside it — the rest render at
    // 0.5 alpha in the outside-VA colours (FRVP up black / down blue,
    // AVP up blue / down black).
    const frvpOut = renderDrawing(buildPrimitive(BARS), profileDrawing("frvp", { profileValueArea: 1 }));
    const frvpOutFills = frvpOut.fills.filter((f) => f.h === 2);
    expect(frvpOutFills.some((f) => f.style === "rgba(0, 0, 0, 0.5)")).toBe(true);
    expect(frvpOutFills.some((f) => f.style === "rgba(12, 50, 153, 0.5)")).toBe(true);
    const avpOut = renderDrawing(buildPrimitive(BARS), profileDrawing("avp", { profileValueArea: 1 }));
    const avpOutFills = avpOut.fills.filter((f) => f.h === 2);
    expect(avpOutFills.some((f) => f.style === "rgba(12, 50, 153, 0.5)")).toBe(true);
    expect(avpOutFills.some((f) => f.style === "rgba(0, 0, 0, 0.5)")).toBe(true);
  });

  it("draws POC/VAH/VAL in the TV colours and widths per tool", () => {
    const frvp = renderDrawing(buildPrimitive(BARS), profileDrawing("frvp"));
    const frvpLevels = frvp.strokes.filter((s) => !s.style.startsWith("rgba("));
    expect(frvpLevels).toHaveLength(3);
    expect(frvpLevels.find((s) => s.style === "#801922")).toMatchObject({ width: 2 });
    expect(frvpLevels.filter((s) => s.style === "#0F0F0F").map((s) => s.width)).toEqual([1, 1]);
    const avp = renderDrawing(buildPrimitive(BARS), profileDrawing("avp"));
    const avpLevels = avp.strokes.filter((s) => !s.style.startsWith("rgba("));
    expect(avpLevels).toHaveLength(3);
    expect(avpLevels.find((s) => s.style === "#801922")).toMatchObject({ width: 2 });
    // A-034: AVP VAH/VAL are 1px, like FRVP's (was 2px under A-029).
    expect(avpLevels.filter((s) => s.style === "#000000").map((s) => s.width)).toEqual([1, 1]);
  });

  it("confines FRVP level lines to the box but spans AVP lines across the full chart width", () => {
    const frvp = renderDrawing(buildPrimitive(BARS), profileDrawing("frvp"));
    for (const s of frvp.strokes.filter((s) => !s.style.startsWith("rgba("))) {
      expect(s.x1).toBe(20);
      expect(s.x2).toBe(40);
    }
    const avp = renderDrawing(buildPrimitive(BARS), profileDrawing("avp"));
    for (const s of avp.strokes.filter((s) => !s.style.startsWith("rgba("))) {
      expect(s.x1).toBe(0);
      expect(s.x2).toBe(640);
    }
  });

  it("keeps an explicit saved style untouched — fallbacks only apply when the field is absent", () => {
    const { fills, strokes } = renderDrawing(
      buildPrimitive(BARS),
      profileDrawing("frvp", {
        profileValueArea: 1,
        profileUpColor: "#00ff00",
        profilePocColor: "#0000ff",
        profilePocWidth: 3,
      }),
    );
    expect(strokes.find((s) => s.style === "#0000ff")).toMatchObject({ width: 3 });
    // Rows outside the (1%) value area still render in the saved up colour.
    expect(fills.some((f) => f.style === "rgba(0, 255, 0, 0.5)")).toBe(true);
  });
});
