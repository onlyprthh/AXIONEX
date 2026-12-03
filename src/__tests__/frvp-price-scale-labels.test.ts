import { describe, expect, it } from "vitest";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import {
  calculateVolumeProfile,
  profileRange,
} from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// Volume-profile price-scale labels (A-029, live TV capture 3 Dec 2026):
// FRVP has NO price-axis labels at all — its dialog has no "Labels on
// price scale" row — so an FRVP prints no POC/VAH/VAL tags whether
// selected or not. AVP does (its dialog has the toggle, checked by
// default): black #000000 tags for VAH/VAL, red #801922 for POC.

const T0 = 1_700_000_000;
const HOUR = 3600;

function flatBars(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    time: toChartTime(T0 + i * HOUR),
    open: 65000,
    high: 65100,
    low: 64900,
    close: 65050,
    volume: 100,
  }));
}

function buildPrimitive() {
  const data = flatBars(100);
  const timeScale = {
    coordinateToTime: (x: number) => toChartTime(T0 + x * 60),
    timeToCoordinate: (t: number) => (fromChartTime(t) - T0) / 60,
    coordinateToLogical: (x: number) => x / 10,
    logicalToCoordinate: (l: number) => l * 10,
    width: () => 800,
    height: () => 30,
    getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
    subscribeVisibleLogicalRangeChange: () => undefined,
    unsubscribeVisibleLogicalRangeChange: () => undefined,
  };
  const chart = {
    timeScale: () => timeScale,
    paneSize: () => ({ width: 800, height: 600 }),
    options: () => ({ layout: { background: { type: "solid", color: "#101113" } }, crosshair: { mode: 0 } }),
  };
  const series = {
    data: () => data,
    coordinateToPrice: (y: number) => 65000 - y * 10,
    priceToCoordinate: (p: number) => (65000 - p) / 10,
    priceFormatter: () => ({ format: (v: number) => String(v) }),
    options: () => ({ priceFormat: { minMove: 0.01 } }),
    attachPrimitive: (p: { attached: (a: never) => void }) =>
      p.attached({ chart, series, requestUpdate: () => undefined } as never),
    subscribeDataChanged: () => undefined,
    unsubscribeDataChanged: () => undefined,
  };
  const primitive = new DrawingsPrimitive();
  series.attachPrimitive(primitive);
  primitive.setTimeframe("1h", 3600);
  primitive.setVolumeSeries({
    data: () => data.map((b) => ({ time: b.time, value: 100 })),
    subscribeDataChanged: () => undefined,
    unsubscribeDataChanged: () => undefined,
  } as never);
  return { primitive, data };
}

function frvpDrawing(overrides: Partial<DrawingLine> = {}): DrawingLine {
  const base: DrawingLine = {
    id: "frvp1",
    type: "frvp",
    color: "#2962ff",
    price: 65000,
    time: T0 + 10 * HOUR,
    // Drawings keep real UTC times; the chart runs on chart time.
    points: [
      { time: T0 + 10 * HOUR, price: 65100 },
      { time: T0 + 50 * HOUR, price: 64900 },
    ],
  };
  return Object.assign(base, overrides);
}

function avpDrawing(overrides: Partial<DrawingLine> = {}): DrawingLine {
  const base: DrawingLine = {
    id: "avp1",
    type: "avp",
    color: "#2962ff",
    price: 65000,
    time: T0 + 10 * HOUR,
    // One anchor only — an AVP grows to the last loaded bar.
    points: [{ time: T0 + 10 * HOUR, price: 65100 }],
  };
  return Object.assign(base, overrides);
}

describe("FRVP price-scale labels (A-029)", () => {
  it("shows NO axis labels for FRVP, selected or not", () => {
    const { primitive } = buildPrimitive();
    primitive.setDrawings([frvpDrawing()]);
    primitive.resolveEntries();
    expect(primitive.priceAxisViews()).toHaveLength(0);
    primitive.setSelected(["frvp1"]);
    expect(primitive.priceAxisViews()).toHaveLength(0);
  });

  it("shows NO axis labels for FRVP even with 'Labels on price scale' on", () => {
    const { primitive } = buildPrimitive();
    primitive.setDrawings([frvpDrawing({ profileShowPriceScaleLabels: true })]);
    primitive.resolveEntries();
    expect(primitive.priceAxisViews()).toHaveLength(0);
  });
});

describe("AVP price-scale labels (A-029)", () => {
  it("shows POC/VAH/VAL axis labels without selection, in the TV level colours", () => {
    const { primitive, data } = buildPrimitive();
    primitive.setDrawings([avpDrawing()]);
    primitive.resolveEntries();
    const views = primitive.priceAxisViews();
    expect(views).toHaveLength(3);
    // The primitive converts series (chart) times back to real UTC for the
    // profile range; mirror that here for the expected values. An AVP
    // runs from its anchor to the last loaded bar.
    const utcBars = data.map((b) => ({ ...b, time: fromChartTime(b.time) }));
    const range = profileRange(utcBars, T0 + 10 * HOUR, undefined, 3600);
    // The drawing carries no stored row count or VA%, so the primitive
    // computes at the defaults — A-034 Row Size 100, AVP Value Area 62%.
    const expected = calculateVolumeProfile(range.bars, 100, 62, 0.01);
    expect(expected.kind).toBe("profile");
    if (expected.kind !== "profile") return;
    expect(views.map((v) => v.text()).sort()).toEqual(
      [expected.profile.vaHighPrice, expected.profile.pocPrice, expected.profile.vaLowPrice]
        .map(String)
        .sort(),
    );
    // VAH/VAL black tags, POC red tag (live TV capture).
    expect(views.map((v) => v.backColor()).sort()).toEqual(["#000000", "#000000", "#801922"].sort());
  });

  it("hides the labels when 'Labels on price scale' is off, and keeps them when selected", () => {
    const { primitive } = buildPrimitive();
    primitive.setDrawings([avpDrawing({ profileShowPriceScaleLabels: false })]);
    primitive.resolveEntries();
    expect(primitive.priceAxisViews()).toHaveLength(0);
    primitive.setSelected(["avp1"]);
    expect(primitive.priceAxisViews()).toHaveLength(0);
    primitive.setDrawings([avpDrawing()]);
    primitive.resolveEntries();
    expect(primitive.priceAxisViews()).toHaveLength(3);
    primitive.setSelected(["avp1"]);
    expect(primitive.priceAxisViews()).toHaveLength(3);
  });

  it("honours the individual VAH/POC/VAL toggles", () => {
    const { primitive } = buildPrimitive();
    primitive.setDrawings([avpDrawing({ profileShowPoc: false })]);
    primitive.resolveEntries();
    expect(primitive.priceAxisViews()).toHaveLength(2);
    expect(primitive.priceAxisViews().map((v) => v.backColor()).sort()).toEqual(
      ["#000000", "#000000"].sort(),
    );
  });
});
