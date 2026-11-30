// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager";
import { fromChartTime, toChartTime } from "../lib/chart-time";
import type { DrawingLine } from "../pages/trading/constants";

const T0 = 1_700_000_000;
const BAR = 60;
function setup(drawing: DrawingLine, spacing = 12) {
  const scale = {
    options: () => ({ barSpacing: spacing }),
    timeToCoordinate: (t: number) => (fromChartTime(t) - T0) / BAR * spacing,
    coordinateToTime: (x: number) => toChartTime(T0 + Math.round(x / spacing) * BAR),
  };
  const chart = { timeScale: () => scale };
  const series = { priceToCoordinate: (p: number) => 100 - p, coordinateToPrice: (y: number) => 100 - y };
  const onUpdate = vi.fn();
  const manager = Object.assign(Object.create(DrawingToolsManager.prototype) as {
    handleArrowNudge: (event: KeyboardEvent) => boolean;
    drawings: DrawingLine[];
  }, {
    chart, series, drawings: [drawing], selectedIds: [drawing.id],
    ctx: () => ({ chart, series, data: [], intervalSec: BAR }),
    resolveAll: () => [{ d: drawing, pts: drawing.points?.map(p => ({ x: scale.timeToCoordinate(toChartTime(p.time)), y: 100 - p.price })) }],
    primitive: { setDrawings: vi.fn() }, cb: { onUpdate },
  });
  const press = (key: string, shiftKey = false) => manager.handleArrowNudge(new KeyboardEvent("keydown", { key, shiftKey, cancelable: true }));
  return { manager, press, onUpdate };
}

const trend: DrawingLine = { id: "trend", type: "trendline", color: "#fff", width: 1, time: T0 + BAR, price: 10, time2: T0 + 3 * BAR, price2: 20 };

describe("drawing keyboard nudges", () => {
  it("moves both trendline anchors by one candle, preserving prices", () => {
    const { manager, press, onUpdate } = setup(trend);
    expect(press("ArrowRight")).toBe(true);
    expect(manager.drawings[0]).toMatchObject({ time: T0 + 2 * BAR, time2: T0 + 4 * BAR, price: 10, price2: 20 });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    press("ArrowLeft");
    expect(manager.drawings[0]).toEqual(trend);
  });
  it("moves a horizontal ray by ten candles with Shift", () => {
    const ray: DrawingLine = { ...trend, type: "horzray", time2: trend.time, price2: trend.price, points: [{ time: T0 + BAR, price: 10 }] };
    const { manager, press } = setup(ray);
    press("ArrowRight", true);
    expect(manager.drawings[0]).toMatchObject({ time: T0 + 11 * BAR, price: 10, points: [{ time: T0 + 11 * BAR, price: 10 }] });
  });
  it("does not change a full-width horizontal line sideways, but moves its price vertically", () => {
    const { manager, press, onUpdate } = setup({ id: "h", type: "horizontal", price: 10, color: "#fff", width: 1 });
    press("ArrowLeft");
    expect(onUpdate).not.toHaveBeenCalled();
    press("ArrowUp");
    expect(manager.drawings[0]?.price).toBe(11);
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });
  it("does not move locked drawings", () => {
    const { manager, press, onUpdate } = setup({ ...trend, locked: true });
    press("ArrowRight");
    expect(manager.drawings[0]).toEqual({ ...trend, locked: true });
    expect(onUpdate).not.toHaveBeenCalled();
  });
});
