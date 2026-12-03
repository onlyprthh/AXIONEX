import { describe, expect, it, vi } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import type { ISeriesApi, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive";
import { renderMeasureTool } from "../lib/chart-plugins/drawing-tools/measuretools";
import { calculateVolumeProfile, profileCalculationKey } from "../lib/chart-plugins/drawing-tools/volume-profile";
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
 * Part 3: per-tool TV colours/opacities, FRVP filled rows growing
 * from the left vs AVP solid bars growing from the right, FRVP 70% /
 * AVP 30% width, and AVP level lines spanning the full chart width.
 * Fallbacks only: every assertion uses a drawing with no explicit
 * profile style fields, so these are the renderer fallbacks.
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

describe("A-029 part 3: per-tool TV colours, widths and row shapes", () => {
  it("paints the histogram box #26c6da at 5% for both tools", () => {
    for (const type of ["frvp", "avp"] as const) {
      const { fills } = renderDrawing(buildPrimitive(BARS), profileDrawing(type));
      // The box is the first, full-profile fill: x 20 → 40, y 10 → 20
      // (profile hi/lo 20/10; the tick-aligned grid extends past hi).
      expect(fills[0]).toEqual({ style: "rgba(38, 198, 218, 0.05)", x: 20, y: 10, w: 20, h: 10 });
    }
  });

  it("draws FRVP as filled stacked price bands, never thin strokes", () => {
    const { fills, strokes } = renderDrawing(buildPrimitive(BARS), profileDrawing("frvp"));
    const rows = fills.slice(1);
    expect(rows).toHaveLength(8);
    expect(rows.every(row => row.h === 3)).toBe(true);
    expect(rows.filter(row => row.x === 20)).toHaveLength(4);
    expect(Math.max(...rows.map(row => row.w))).toBe(7);
    expect(Math.max(...rows.map(row => row.x + row.w)) - 20).toBe(14);
    expect(strokes).toHaveLength(3);
  });

  it("draws AVP rows as full-height solid bars growing from the right", () => {
    const { fills, strokes } = renderDrawing(buildPrimitive(BARS), profileDrawing("avp"));
    // Box + 8 row bars; no row is a stroke (level lines are the only strokes).
    const rowFills = fills.slice(1);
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
    const frvpVaStrokes = frvpVa.fills.slice(1);
    expect(frvpVaStrokes.map((s) => s.style).sort()).toEqual([
      "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)",
      "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)",
    ].sort());
    const avpVa = renderDrawing(buildPrimitive(BARS), profileDrawing("avp"));
    const avpVaFills = avpVa.fills.slice(1);
    expect(avpVaFills.map((f) => f.style).sort()).toEqual([
      "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)", "rgba(12, 50, 153, 0.75)",
      "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)", "rgba(34, 34, 34, 0.75)",
    ].sort());
    // Value area 1%: only the POC row is inside it — the rest render at
    // 0.5 alpha in the outside-VA colours (FRVP up black / down blue,
    // AVP up blue / down black).
    const frvpOut = renderDrawing(buildPrimitive(BARS), profileDrawing("frvp", { profileValueArea: 1 }));
    const frvpOutStrokes = frvpOut.fills.slice(1);
    expect(frvpOutStrokes.some((s) => s.style === "rgba(0, 0, 0, 0.5)")).toBe(true);
    expect(frvpOutStrokes.some((s) => s.style === "rgba(12, 50, 153, 0.5)")).toBe(true);
    const avpOut = renderDrawing(buildPrimitive(BARS), profileDrawing("avp", { profileValueArea: 1 }));
    const avpOutFills = avpOut.fills.slice(1);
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
    expect(avpLevels.filter((s) => s.style === "#000000").map((s) => s.width)).toEqual([2, 2]);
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
        profileBoxColor: "#ff0000",
        profileBoxOpacity: 0.5,
        profileUpColor: "#00ff00",
        profilePocColor: "#0000ff",
        profilePocWidth: 3,
      }),
    );
    expect(fills[0]!.style).toBe("rgba(255, 0, 0, 0.5)");
    expect(strokes.find((s) => s.style === "#0000ff")).toMatchObject({ width: 3 });
    // Rows outside the (1%) value area still render in the saved up colour.
    expect(fills.some((s) => s.style === "rgba(0, 255, 0, 0.5)")).toBe(true);
  });
});


describe("profile calculation identity and independent style controls", () => {
  it("uses a fresh grid for an edited LTF-backed profile", () => {
    const primitive = buildPrimitive(BARS);
    const drawing = profileDrawing("frvp");
    const result = calculateVolumeProfile(BARS, 4, 100, 1);
    primitive.setLtfProfile(drawing.id, { status: "ready", result, provenance: {
      source: "ltf-candles", provider: "deriv", symbol: "EURUSD", granularitySec: 60,
      timeframe: "1m", chartTimeframe: "1h", rangeStart: 1, rangeEnd: 2,
      barCount: 2, estimatedBars: 2, capped: false, fetchedAt: 0, complete: true, missingBars: 0,
      calculationKey: profileCalculationKey(drawing, 1),
    } });
    expect(renderDrawing(primitive, drawing).entry.volumeProfile!.result).toBe(result);
    const edited = renderDrawing(primitive, { ...drawing, profileRows: 2 }).entry.volumeProfile!.result;
    expect(edited).not.toBe(result);
    expect(edited.kind).toBe("profile");
    if (edited.kind === "profile") expect(edited.profile.up).toHaveLength(2);
    expect(renderDrawing(primitive, drawing).entry.volumeProfile!.result).toBe(result);
  });
  it("ignores style-only changes but includes grid and anchors in the snapshot key", () => {
    const d = profileDrawing("avp");
    expect(profileCalculationKey({ ...d, profilePocColor: "#ffffff" }, 1)).toBe(profileCalculationKey(d, 1));
    expect(profileCalculationKey({ ...d, profileValueArea: 70 }, 1)).not.toBe(profileCalculationKey(d, 1));
    expect(profileCalculationKey({ ...d, points: [{ time: 2, price: 20 }] }, 1)).not.toBe(profileCalculationKey(d, 1));
  });
  it("extends only POC and hides the box without changing the FRVP range", () => {
    const { fills, strokes, entry } = renderDrawing(buildPrimitive(BARS), profileDrawing("frvp", {
      profileShowBox: false, profileExtendPocRight: true, profilePocColor: "#ff0000",
    }));
    expect(fills).toHaveLength(8);
    expect(strokes.find(s => s.style === "#ff0000")?.x2).toBe(640);
    expect(strokes.filter(s => s.style === "#0F0F0F").every(s => s.x2 === 40)).toBe(true);
    expect(entry.volumeProfile?.right).toBe(40);
  });
});


describe("filled volume histogram regression", () => {
  it.each(["frvp", "avp"] as const)("renders 100 real price rows as filled bands for %s", type => {
    const bars = [
      { time: 1, open: -100, low: -100, high: 0, close: 0, volume: 500 },
      { time: 2, open: 0, low: -100, high: 0, close: -100, volume: 500 },
    ];
    const primitive = buildPrimitive(bars);
    const drawing = profileDrawing(type, { profileRows: 100, profileShowBox: false });
    const { entry, fills } = renderDrawing(primitive, drawing);
    expect(fills).toHaveLength(200);
    expect(fills.every(row => row.h === 1)).toBe(true);
    const result = entry.volumeProfile?.result;
    expect(result?.kind).toBe("profile");
    if (result?.kind === "profile") {
      expect(result.profile.up).toHaveLength(100);
      expect(result.profile.up.reduce((a, b) => a + b, 0)).toBeCloseTo(500);
      expect(result.profile.down.reduce((a, b) => a + b, 0)).toBeCloseTo(500);
    }
  });
});
