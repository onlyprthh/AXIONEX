import { describe, expect, it, vi } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { labelCenterY, measureText, tvVolume } from "../lib/chart-plugins/drawing-tools/measure";
import { renderMeasureTool } from "../lib/chart-plugins/drawing-tools/measuretools";
import type { ISeriesApi, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test";
import { toChartTime } from "../lib/chart-time.ts";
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
    };
    const scope = {
      context,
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
    expect(hitTest([entry], { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 })).toMatchObject({
      id: drawing.id, region: { kind: "body" },
    });
    renderMeasureTool(scope, entry, info);
    expect(fills).toHaveLength(9);
    expect(fills.slice(1).every((color) => color.endsWith("0.75)"))).toBe(true);
    fills.length = 0;
    renderMeasureTool(scope, primitive.resolveDrawing({ ...drawing, profileRows: 8, profileValueArea: 1 }, ctx, "normal"), info);
    expect(fills).toHaveLength(17);
    expect(fills.slice(1).filter((color) => color.endsWith("0.75)"))).toHaveLength(2);
  });
});
