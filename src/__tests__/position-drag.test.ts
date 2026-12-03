import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { POSITION_STATS_TV_DEFAULT } from "../lib/chart-plugins/drawing-tools/position-math.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// Short position drag behaviour (drawings-recon 05): the mirror of the
// long — one click places it with the stop above and the target below,
// and every handle drag clamps to the correct side of the entry. These
// tests drive the real manager with a mocked chart/series, exactly as the
// pointer events arrive. The mocks model the real chart-time boundary
// (chart-shifted series times, chart-time coordinateToTime), as the
// Trendline lesson requires.
//
// Bars span 64000–66000, so the default level offset is 400 price units
// (20 % of the visible range) and the stop/target handles sit 40px from
// the entry handle — well outside the 8px hit tolerance.

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 66000,
  low: 64000,
  close: 65050,
}));

function buildManager() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  container.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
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
    data: () => bars,
    coordinateToPrice: (y: number) => 65000 - y * 10,
    priceToCoordinate: (p: number) => (65000 - p) / 10,
    priceFormatter: () => ({ format: (v: number) => String(v) }),
    options: () => ({ priceFormat: { minMove: 0.01 } }),
    attachPrimitive: (p: { attached: (a: unknown) => void }) =>
      p.attached({ chart, series, requestUpdate: () => undefined }),
    subscribeDataChanged: () => undefined,
    unsubscribeDataChanged: () => undefined,
  };
  const onAdd = vi.fn((_d: DrawingLine) => undefined);
  const onUpdate = vi.fn((_d: DrawingLine) => undefined);
  const manager = new DrawingToolsManager({
    chart: chart as never,
    series: series as never,
    container,
    intervalSec: 3600,
    timeframe: "1h",
    callbacks: {
      onAdd,
      onUpdate,
      onRemove: () => undefined,
      onToolFinished: () => undefined,
    },
  });
  manager.setTool("short-position" as unknown as DrawingTool);
  return { manager, container, onAdd, onUpdate };
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

describe("short position placement and drags (drawings-recon 05)", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  // Click at (100, 100) → entry 64000, time T0+6000; stop/target sit 400
  // away (20 % of the 2000 visible range), ratio starts at 1.
  function place() {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("position");
    expect(d.side).toBe("short");
    expect(d.price).toBe(64000);
    expect(d.time).toBe(T0 + 6000);
    expect(d.stopPrice).toBe(64400);
    expect(d.targetPrice).toBe(63600);
    return d;
  }

  function lastUpdate(): DrawingLine {
    const calls = built!.onUpdate.mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    return calls[calls.length - 1]![0];
  }

  it("places with one click, stop above and target below, ratio 1", () => {
    const d = place();
    expect(Math.abs(d.targetPrice! - d.price) / Math.abs(d.price - d.stopPrice!)).toBeCloseTo(1, 9);
    expect(d.time2).toBe(T0 + 6000 + 15 * 3600);
  });

  it("places with TradingView's Lines + Stats defaults (A-029 part 6)", () => {
    const d = place();
    expect(d.color).toBe("#808080");
    expect(d.width).toBe(1);
    expect(d.lineStyle).toBe("solid");
    expect(d.positionStats).toEqual([...POSITION_STATS_TV_DEFAULT]);
    expect(d.positionStats).not.toContain("tpPl");
    expect(d.positionStats).not.toContain("slPl");
  });

  it("entry drag moves the entry only, clamped between target and stop", () => {
    place();
    // Entry handle at (100, 100); drag down 2px → entry 63980.
    mouse("mousedown", built!.container, 100, 100);
    mouse("mousemove", window, 100, 102);
    mouse("mouseup", window, 100, 102);
    const u = lastUpdate();
    expect(u.price).toBe(63980);
    expect(u.stopPrice).toBe(64400);
    expect(u.targetPrice).toBe(63600);
    expect(u.time).toBe(T0 + 6000);
    expect(u.time2).toBe(T0 + 6000 + 15 * 3600);
  });

  it("entry drag cannot cross the stop (clamped one tick below it)", () => {
    place();
    // Drag the entry up past the stop: y=50 → price 64500, above the stop.
    mouse("mousedown", built!.container, 100, 100);
    mouse("mousemove", window, 100, 50);
    mouse("mouseup", window, 100, 50);
    const u = lastUpdate();
    expect(u.price).toBeCloseTo(64399.99, 9);
    expect(u.stopPrice).toBe(64400);
    expect(u.targetPrice).toBe(63600);
  });

  it("stop drag cannot cross the entry (clamped one tick above it)", () => {
    place();
    // Stop handle at (100, 60); drag it down past the entry: y=105 → 63950.
    mouse("mousedown", built!.container, 100, 60);
    mouse("mousemove", window, 100, 105);
    mouse("mouseup", window, 100, 105);
    const u = lastUpdate();
    expect(u.stopPrice).toBeCloseTo(64000.01, 9);
    expect(u.price).toBe(64000);
    expect(u.targetPrice).toBe(63600);
  });

  it("target drag cannot cross the entry (clamped one tick below it)", () => {
    place();
    // Target handle at (100, 140); drag it up past the entry: y=95 → 64050.
    mouse("mousedown", built!.container, 100, 140);
    mouse("mousemove", window, 100, 95);
    mouse("mouseup", window, 100, 95);
    const u = lastUpdate();
    expect(u.targetPrice).toBeCloseTo(63999.99, 9);
    expect(u.price).toBe(64000);
    expect(u.stopPrice).toBe(64400);
  });

  it("body drag moves the whole box, keeping the ratio", () => {
    place();
    // Inside the box at (200, 100); drag (+30, +20) → +30 min, −200 price.
    mouse("mousedown", built!.container, 200, 100);
    mouse("mousemove", window, 230, 120);
    mouse("mouseup", window, 230, 120);
    const u = lastUpdate();
    expect(u.time).toBe(T0 + 6000 + 1800);
    expect(u.time2).toBe(T0 + 6000 + 15 * 3600 + 1800);
    expect(u.price).toBe(63800);
    expect(u.stopPrice).toBe(64200);
    expect(u.targetPrice).toBe(63400);
    expect(Math.abs(u.targetPrice! - u.price) / Math.abs(u.price - u.stopPrice!)).toBeCloseTo(1, 9);
  });
});
