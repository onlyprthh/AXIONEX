import { describe, expect, it, vi } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { labelCenterY, MeasurePrimitive, measureText, tvVolume } from "../lib/chart-plugins/drawing-tools/measure";
import { rangeLabelBoxes, renderMeasureTool } from "../lib/chart-plugins/drawing-tools/measuretools";
import type { ISeriesApi, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test";
import { createChartClock, registerChartClock, toChartTime } from "../lib/chart-time.ts";
import { setAxisTimeOptions } from "../lib/chart-plugins/drawing-tools/axis-time.ts";
import { tickVolumeProfile } from "../market/tickVolume.ts";
import type { DrawingLine } from "../pages/trading/constants";

describe("Measure", () => {
  it("writes TradingView's three lines", () => {
    const lines = measureText({
      from: { index: 10, price: 79934.3 },
      to: { index: 61, price: 80476.67 },
      seconds: 12 * 3600 + 45 * 60,
      volume: 10070,
      formatPrice: (p) => p.toFixed(2),
      minMove: 0.01,
    });
    expect(lines).toEqual(["542.37 (0.68%) 54,237", "51 bars, 12h 45m", "Vol 10.07 K"]);
  });
  it("drops the volume line when every bar's volume is explicitly zero", () => {
    // MeasurePrimitive.volume() returns NaN for an all-zero volume series,
    // so measureText omits the Vol line instead of printing "Vol 0".
    const primitive = new MeasurePrimitive();
    const bars = [{ time: 1 }, { time: 2 }];
    const volumeSeries = { data: () => [{ time: 1, value: 0 }, { time: 2, value: 0 }] };
    (primitive as unknown as { setVolumeSeries: (s: unknown) => void }).setVolumeSeries(volumeSeries);
    (primitive as unknown as { series: unknown }).series = { data: () => bars };
    const volume = (primitive as unknown as { volume: (a: number, b: number) => number }).volume(0, 1);
    expect(volume).toBeNaN();
    const lines = measureText({
      from: { index: 0, price: 100 },
      to: { index: 1, price: 101 },
      seconds: 60,
      volume,
      formatPrice: (p) => p.toFixed(2),
      minMove: 0.01,
    });
    expect(lines).toEqual(["1.00 (1.00%) 100", "1 bars, 1m"]);
    const mixed = new MeasurePrimitive();
    (mixed as unknown as { setVolumeSeries: (s: unknown) => void }).setVolumeSeries({
      data: () => [{ time: 1, value: 0 }, { time: 2, value: 5 }],
    });
    (mixed as unknown as { series: unknown }).series = { data: () => bars };
    expect((mixed as unknown as { volume: (a: number, b: number) => number }).volume(0, 1)).toBe(5);
  });

  it("signs a fall with the minus sign and drops volume when there is none", () => {
    const lines = measureText({
      from: { index: 5, price: 100 },
      to: { index: 2, price: 99 },
      seconds: -180,
      volume: NaN,
      formatPrice: (p) => (p < 0 ? `−${Math.abs(p).toFixed(2)}` : p.toFixed(2)),
      minMove: 0.01,
    });
    expect(lines).toEqual(["−1.00 (−1.00%) −100", "-3 bars, -3m"]);
  });
  it("does not display infinite percentages, ticks or volume for invalid inputs", () => {
    expect(measureText({ from: { index: 0, price: 0 }, to: { index: 1, price: 1 }, seconds: 60, volume: Infinity, formatPrice: p => String(p), minMove: 0 })).toEqual(["1 (N/A) N/A", "1 bars, 1m"]);
  });
  it("formats volume as TradingView's VolumeFormatter", () => {
    expect(tvVolume(999)).toBe("999");
    expect(tvVolume(2230)).toBe("2.23 K");
    expect(tvVolume(1_234_567)).toBe("1.23 M");
  });
  it("puts the label above a rise and below a fall, kept inside the pane", () => {
    expect(labelCenterY(56, 300, 200, 10, 800)).toBe(200 - 10 - 28); // rising: above
    expect(labelCenterY(56, 200, 300, 10, 800)).toBe(300 + 10 + 28); // falling: below
    expect(labelCenterY(56, 300, 20, 10, 800)).toBe(300 + 10 + 28); // no room above: below
  });
});

describe("date and price range label (drawings-recon 04)", () => {
  const T0 = 1_700_000_000;
  const HOUR = 3600;
  const barsWithVolume = Array.from({ length: 5 }, (_, i) => ({ time: T0 + i * HOUR, volume: 100 }));
  const barsNoVolume = Array.from({ length: 5 }, (_, i) => ({ time: T0 + i * HOUR }));

  function renderRange(drawing: DrawingLine, bars: { time: number; volume?: number }[]) {
    const texts: string[] = [];
    const context = {
      fillStyle: "",
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      setLineDash: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn((t: string) => texts.push(t)),
      fill: vi.fn(),
      roundRect: vi.fn(),
      measureText: (t: string) => ({ width: t.length * 6 }),
    };
    const scope = {
      context,
      horizontalPixelRatio: 1,
      verticalPixelRatio: 1,
      mediaSize: { width: 640, height: 480 },
    } as unknown as BitmapCoordinatesRenderingScope;
    const entry = {
      d: drawing,
      x1: 100,
      y1: 100,
      x2: 300,
      y2: 200,
      pts: [
        { x: 100, y: 100 },
        { x: 300, y: 200 },
      ],
      state: "normal",
    } as const;
    const info = {
      accountEquity: 0,
      priceFormat: (p: number) => p.toFixed(2),
      tickSize: 0.01,
      bars: () => bars,
      timeToX: () => null,
    };
    renderMeasureTool(scope, entry as never, info as never);
    return { texts, context };
  }

  it("grows the label box with the statistics font size instead of clipping", () => {
    const base: DrawingLine = {
      id: "r-h12",
      type: "datepricerange",
      price: 100,
      price2: 101,
      color: "#2962ff",
      points: [
        { time: T0, price: 100 },
        { time: T0 + 4 * HOUR, price: 101 },
      ],
    };
    renderRange(base, barsWithVolume);
    const h12 = rangeLabelBoxes.get("r-h12")![0]!.h;
    renderRange({ ...base, id: "r-h24", rangeLabelFontSize: 24 }, barsWithVolume);
    const h24 = rangeLabelBoxes.get("r-h24")![0]!.h;
    expect(h12).toBe(3 * 16 + 10);
    expect(h24).toBe(3 * 28 + 10);
    expect(h24).toBeGreaterThan(h12);
  });

  it("draws Vol N/A on the label when the bars carry no volume", () => {
    const { texts } = renderRange(
      {
        id: "r-na",
        type: "datepricerange",
        price: 100,
        price2: 101,
        color: "#2962ff",
        points: [
          { time: T0, price: 100 },
          { time: T0 + 4 * HOUR, price: 101 },
        ],
      },
      barsNoVolume,
    );
    expect(texts).toContain("Vol N/A");
    expect(texts.join(" ")).not.toMatch(/Vol 0\b/);
  });

  it("hides the Vol line when the legacy Volume toggle is off", () => {
    const { texts } = renderRange(
      {
        id: "r-nov",
        type: "datepricerange",
        price: 100,
        price2: 101,
        color: "#2962ff",
        rangeShowVolume: false,
        points: [
          { time: T0, price: 100 },
          { time: T0 + 4 * HOUR, price: 101 },
        ],
      },
      barsWithVolume,
    );
    expect(texts.some((t) => t.startsWith("Vol"))).toBe(false);
  });

  it("draws no label at all when the legacy Show statistics is off", () => {
    const { texts } = renderRange(
      {
        id: "r-nos",
        type: "datepricerange",
        price: 100,
        price2: 101,
        color: "#2962ff",
        rangeShowStats: false,
        points: [
          { time: T0, price: 100 },
          { time: T0 + 4 * HOUR, price: 101 },
        ],
      },
      barsWithVolume,
    );
    expect(texts).toEqual([]);
  });

  it("hides unchecked checklist rows from the label (live-TV settings test, 29 Nov 2026)", () => {
    const { texts } = renderRange(
      {
        id: "r-check",
        type: "datepricerange",
        price: 100,
        price2: 101,
        color: "#2962ff",
        statsFields: { pct: false, volume: false },
        points: [
          { time: T0, price: 100 },
          { time: T0 + 4 * HOUR, price: 101 },
        ],
      },
      barsWithVolume,
    );
    expect(texts).toEqual(["1.00 100", "4 bars, 4h"]);
  });

  it("draws the Text-tab text as a second line under the stats label", () => {
    const { texts } = renderRange(
      {
        id: "r-text",
        type: "datepricerange",
        price: 100,
        price2: 101,
        color: "#2962ff",
        text: "QM",
        points: [
          { time: T0, price: 100 },
          { time: T0 + 4 * HOUR, price: 101 },
        ],
      },
      barsWithVolume,
    );
    expect(texts).toEqual(["1.00 (1.00%) 100", "4 bars, 4h", "Vol 500", "QM"]);
    // Both the stats box and the text line are hit-testable.
    expect(rangeLabelBoxes.get("r-text")).toHaveLength(2);
  });

  it("draws the custom text at the label position when every stats row is off", () => {
    const { texts } = renderRange(
      {
        id: "r-textonly",
        type: "datepricerange",
        price: 100,
        price2: 101,
        color: "#2962ff",
        text: "QM",
        statsFields: { price: false, pct: false, pips: false, bars: false, datetime: false, volume: false },
        points: [
          { time: T0, price: 100 },
          { time: T0 + 4 * HOUR, price: 101 },
        ],
      },
      barsWithVolume,
    );
    expect(texts).toEqual(["QM"]);
    expect(rangeLabelBoxes.get("r-textonly")).toHaveLength(1);
  });

  it("draws no background box when Label background is off, and applies the label text opacity", () => {
    const base: DrawingLine = {
      id: "r-bg",
      type: "datepricerange",
      price: 100,
      price2: 101,
      color: "#2962ff",
      points: [
        { time: T0, price: 100 },
        { time: T0 + 4 * HOUR, price: 101 },
      ],
    };
    const on = renderRange(base, barsWithVolume);
    expect(on.context.roundRect).toHaveBeenCalled();
    const off = renderRange({ ...base, id: "r-bg-off", rangeShowLabelBackground: false }, barsWithVolume);
    expect(off.context.roundRect).not.toHaveBeenCalled();
    expect(off.texts).toEqual(["1.00 (1.00%) 100", "4 bars, 4h", "Vol 500"]);
    const dim = renderRange({ ...base, id: "r-bg-dim", rangeTextOpacity: 0.5 }, barsWithVolume);
    expect(dim.context.fillStyle).toBe("rgba(228, 231, 237, 0.5)");
  });
});

describe("volume profile drawing settings", () => {
  it.each(["frvp", "avp"] as const)("uses the row count and value area for %s", (type) => {
    const bars = [
      { time: 1, open: 10, low: 10, high: 20, close: 20, volume: 40 },
      { time: 2, open: 20, low: 10, high: 20, close: 10, volume: 40 },
    ];
    const getPriceY = (price: number) => 30 - price;
    const chart = {
      timeScale: () => ({ timeToCoordinate: (time: number) => (time - toChartTime(0)) * 20 }),
      paneSize: () => ({ width: 640, height: 480 }),
      options: () => ({ layout: { background: { type: "solid", color: "#101113" } } }),
    };
    const series = {
      subscribeDataChanged: vi.fn(),
      data: () => bars.map(bar => ({ ...bar, time: toChartTime(bar.time) })),
      options: () => ({ priceFormat: { minMove: 1 } }),
      priceToCoordinate: getPriceY,
      priceFormatter: () => ({ format: (v: number) => String(v) }),
    };
    const primitive = new DrawingsPrimitive();
    primitive.attached({ chart, series, requestUpdate: vi.fn() } as unknown as SeriesAttachedParameter<Time>);
    primitive.setVolumeSeries({
      subscribeDataChanged: vi.fn(),
      data: () => bars.map(bar => ({ time: toChartTime(bar.time), value: bar.volume })),
    } as unknown as ISeriesApi<SeriesType>);
    const info = primitive.drawInfo();
    const fills: string[] = [];
    const context = {
      fillStyle: "",
      fillRect() { fills.push(this.fillStyle); },
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      setLineDash: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      fill: vi.fn(),
      roundRect: vi.fn(),
      measureText: (t: string) => ({ width: t.length * 6 }),
    };
    const scope = {
      context,
      mediaSize: chart.paneSize(),
      horizontalPixelRatio: 1,
      verticalPixelRatio: 1,
    } as unknown as BitmapCoordinatesRenderingScope;
    const drawing: DrawingLine = {
      id: "profile", type, price: 20, color: "#2962ff",
      points: [{ time: 1, price: 20 }],
      profileRows: 4, profileValueArea: 100,
    };
    if (type === "frvp") drawing.points!.push({ time: 2, price: 10 });
    const ctx = primitive.resolveContext();
    const entry = primitive.resolveDrawing(drawing, ctx, "normal");
    const area = entry.volumeProfile!;
    expect(area.left).toBe(20);
    expect(area.right).toBe(40);
    // The body is the row bars: FRVP bars start at the box's left edge,
    // AVP bars end at the pane's right edge (A-034) — the box centre is
    // empty space for an AVP.
    const bodyPoint = type === "avp"
      ? { x: 637, y: (area.top + area.bottom) / 2 }
      : { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 };
    expect(hitTest([entry], bodyPoint)).toMatchObject({
      id: drawing.id, region: { kind: "body" },
    });
    renderMeasureTool(scope, entry, info);
    if (type === "avp") {
      // A-034/A-044: AVP rows are full-height solid bars and the
      // histogram box is gone — 4 rows × up/down = 8 fills, all in the
      // value area at 75%.
      expect(fills).toHaveLength(8);
      expect(fills.every((color) => color.endsWith("0.75)"))).toBe(true);
    } else {
      // A-034/A-044: FRVP rows are solid fills too (the A-029 "thin 1px
      // strokes" reading was 1–2px-tall bars at Row Size 100) and the
      // box fill is gone — 4 rows × up/down = 8 fills; only the 3 level
      // lines (POC/VAH/VAL) stroke.
      expect(fills).toHaveLength(8);
      expect(context.stroke.mock.calls).toHaveLength(3);
    }
    fills.length = 0;
    context.stroke.mockClear();
    renderMeasureTool(scope, primitive.resolveDrawing({ ...drawing, profileRows: 8, profileValueArea: 1 }, ctx, "normal"), info);
    // Profile-depth P5 (TradingView's Number-of-Rows tick-rounding): this
    // range is only 10 ticks at the test context's tick size of 1, so 8
    // requested rows round to 1 tick/row and add remainder rows → 10 rows
    // (10 rows × up/down = 20 fills, no box tint), not the old exact 8.
    if (type === "avp") {
      expect(fills).toHaveLength(20);
      expect(fills.filter((color) => color.endsWith("0.75)"))).toHaveLength(2);
    } else {
      // FRVP: 10 rows × 2 fills + 3 level lines.
      expect(fills).toHaveLength(20);
      expect(context.stroke.mock.calls).toHaveLength(3);
    }
  });

  it("never prints 0 × 0 for unobserved rows on a tick-derived profile", () => {
    // The screenshot bug (29 Nov 2026): a partial tick profile printed
    // "0 × 0" on every row, presenting missing data as measured zero.
    // Bars carry no volume here, so the chart-bar profile is
    // unavailable and the tick snapshot wins — three ticks in the first
    // bar only, at prices 14.5–15.5.
    const bars = [
      { time: 1, open: 10, low: 10, high: 20, close: 20 },
      { time: 2, open: 20, low: 10, high: 20, close: 10 },
    ];
    const getPriceY = (price: number) => 480 - price * 20;
    const chart = {
      timeScale: () => ({ timeToCoordinate: (time: number) => (time - toChartTime(0)) * 20 }),
      paneSize: () => ({ width: 640, height: 480 }),
      options: () => ({ layout: { background: { type: "solid", color: "#101113" } } }),
    };
    const series = {
      subscribeDataChanged: vi.fn(),
      data: () => bars.map(bar => ({ ...bar, time: toChartTime(bar.time) })),
      options: () => ({ priceFormat: { minMove: 1 } }),
      priceToCoordinate: getPriceY,
      priceFormatter: () => ({ format: (v: number) => String(v) }),
    };
    const primitive = new DrawingsPrimitive();
    primitive.attached({ chart, series, requestUpdate: vi.fn() } as unknown as SeriesAttachedParameter<Time>);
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
    const info = primitive.drawInfo();
    const texts: string[] = [];
    const context = {
      fillStyle: "",
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      setLineDash: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn((t: string) => texts.push(t)),
      fill: vi.fn(),
      roundRect: vi.fn(),
      measureText: (t: string) => ({ width: t.length * 6 }),
    };
    const scope = {
      context,
      mediaSize: chart.paneSize(),
      horizontalPixelRatio: 1,
      verticalPixelRatio: 1,
    } as unknown as BitmapCoordinatesRenderingScope;
    const drawing: DrawingLine = {
      id: "profile", type: "frvp", price: 20, color: "#2962ff",
      points: [{ time: 1, price: 20 }, { time: 2, price: 10 }],
      profileRows: 4, profileValueArea: 70,
      // Values is off by default on FRVP (A-034); this test is about
      // the value text, so it opts in explicitly.
      profileShowValues: true,
    };
    const ctx = primitive.resolveContext();
    const entry = primitive.resolveDrawing(drawing, ctx, "normal");
    expect(entry.volumeProfile!.result.kind).toBe("profile");
    renderMeasureTool(scope, entry, info);
    expect(texts).not.toContain("0 × 0");
    // A-034: Values is a single total per row, not "up × down" — the
    // rows that hold ticks still show their counts, as plain numbers.
    expect(texts.some((t) => /^\d+$/.test(t))).toBe(true);
    // And the tooltip still says what the ticks are.
    expect(texts).toContain("Tick volume · 3 ticks");
  });
});

describe("measure labels use their own pane's clock", () => {
  it("labels the same UTC bar differently per pane (intraday vs daily clock)", () => {
    // Two panes on the same UTC bar: one intraday in Asia/Kolkata, one
    // daily. Before the per-pane routing both labels read the global
    // shift — whichever pane was last active — so they agreed; now each
    // pane's label follows its own clock.
    const T0 = 1_700_000_000; // Tue 14 Nov '23 22:13 UTC
    const HOUR = 3600;
    setAxisTimeOptions({ hour12: false, dateFormat: "29 Sep '97", showDayOfWeek: true });
    const labelFor = (intraday: boolean, zone: string | null, chartTimes: number[]) => {
      const fakeChart = {
        timeScale: () => ({ logicalToCoordinate: (i: number) => i * 10 }),
      };
      registerChartClock(fakeChart, createChartClock(intraday, zone));
      const primitive = new MeasurePrimitive();
      const series = {
        data: () => chartTimes.map((time) => ({ time })),
        priceToCoordinate: () => 100,
        priceFormatter: () => ({ format: (v: number) => String(v) }),
      };
      primitive.attached({ chart: fakeChart, series, requestUpdate: vi.fn() } as unknown as SeriesAttachedParameter<Time>);
      primitive.startMeasuring({ index: 0, price: 100 });
      primitive.updateAllViews();
      const views = primitive.timeAxisViews();
      expect(views).toHaveLength(2);
      return views[0]!.text();
    };
    // Pane A (intraday, Kolkata): its bars sit at chart time T0+5:30.
    expect(labelFor(true, "Asia/Kolkata", [0, 1, 2].map((i) => T0 + 19800 + i * HOUR))).toBe("Wed 15 Nov '23 03:43");
    // Pane B (daily, same zone): no shift, so the same UTC bar reads a day earlier.
    expect(labelFor(false, "Asia/Kolkata", [0, 1, 2].map((i) => T0 + i * HOUR))).toBe("Tue 14 Nov '23 22:13");
  });
});
