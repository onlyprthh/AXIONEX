import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { resolveFibLevels } from "../lib/chart-plugins/drawing-tools/resolve.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// Fibonacci retracement interaction (drawings-recon 07): placement
// (click-click AND press-drag-release, like TradingView), anchor drag
// recomputing the levels, and body drag moving both anchors — all through
// the real manager with a mocked chart/series, exactly as the pointer
// events arrive. The mocks model the real chart-time boundary
// (chart-shifted series times, chart-time coordinateToTime), as the
// Trendline lesson requires.
//
// Bars span 64000–66000, so a fib from (100,100) to (300,200) runs
// 64000 → 63000 and level 0.618 sits at 63618 (y = 138.2).

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 66000,
  low: 64000,
  close: 65050,
}));

function buildManager(tool: DrawingTool = "fibonacci") {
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
  manager.setTool(tool);
  return { manager, container, onAdd, onUpdate, series };
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

const seriesLike = {
  priceFormatter: () => ({ format: (p: number) => p.toFixed(2) }),
  priceToCoordinate: (p: number) => (65000 - p) / 10,
} as unknown as Parameters<typeof resolveFibLevels>[1];

describe("fibonacci placement and drags (drawings-recon 07)", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  // Click-click from (100,100) to (300,200): 64000 → 63000.
  function place() {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    mouse("mouseup", window, 100, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
    mouse("mousedown", built.container, 300, 200);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("fibonacci");
    expect(d.price).toBe(64000);
    expect(d.price2).toBe(63000);
    expect(d.time).toBe(T0 + 6000);
    expect(d.time2).toBe(T0 + 18000);
    // Factory-new fibs carry TV's thin dashed Trend line (connector),
    // at the global default width (A-018: new drawings start at 2).
    expect(d.width).toBe(2);
    expect(d.lineStyle).toBe("dashed");
    return d;
  }

  function lastUpdate(): DrawingLine {
    const calls = built!.onUpdate.mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    return calls[calls.length - 1]![0];
  }

  it("commits click-click with levels from the two anchors", () => {
    const d = place();
    const levels = resolveFibLevels(d, seriesLike);
    expect(levels.find((l) => l.level === 0)).toMatchObject({ price: 63000 });
    expect(levels.find((l) => l.level === 1)).toMatchObject({ price: 64000 });
    expect(levels.find((l) => l.level === 0.618)).toMatchObject({ price: 63618 });
    expect(levels.find((l) => l.level === 0.5)).toMatchObject({ price: 63500 });
  });

  it("commits on press-drag-release with the drag end as point 2", () => {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    mouse("mousemove", window, 200, 150);
    mouse("mouseup", window, 200, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.price).toBe(64000);
    expect(d.price2).toBe(63500);
    expect(d.time).toBe(T0 + 6000);
    expect(d.time2).toBe(T0 + 12000);
  });

  it("press-release without movement does not commit", () => {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    mouse("mouseup", window, 100, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
  });

  it("anchor drag moves one anchor and the levels recompute", () => {
    place();
    // Anchor 1 at (100,100); drag down 20px → 63800.
    mouse("mousedown", built!.container, 100, 100);
    mouse("mousemove", window, 100, 120);
    mouse("mouseup", window, 100, 120);
    const u = lastUpdate();
    expect(u.price).toBe(63800);
    expect(u.price2).toBe(63000);
    const levels = resolveFibLevels(u, seriesLike);
    expect(levels.find((l) => l.level === 0.618)!.price).toBeCloseTo(63494.4, 9);
    expect(levels.find((l) => l.level === 1)).toMatchObject({ price: 63800 });
  });

  it("body drag on a level line moves both anchors together", () => {
    place();
    // Level 0.618 sits at y = 138.2; grab it at (200,138) and drag (+30,+20).
    mouse("mousedown", built!.container, 200, 138);
    mouse("mousemove", window, 230, 158);
    mouse("mouseup", window, 230, 158);
    const u = lastUpdate();
    expect(u.time).toBe(T0 + 6000 + 1800);
    expect(u.time2).toBe(T0 + 18000 + 1800);
    expect(u.price).toBe(63800);
    expect(u.price2).toBe(62800);
    const levels = resolveFibLevels(u, seriesLike);
    expect(levels.find((l) => l.level === 0.618)!.price).toBeCloseTo(63418, 9);
  });

  it("reversed anchors still label 0 at the second anchor", () => {
    built = buildManager();
    mouse("mousedown", built.container, 100, 200);
    mouse("mouseup", window, 100, 200);
    mouse("mousedown", built.container, 300, 100);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.price).toBe(63000);
    expect(d.price2).toBe(64000);
    const levels = resolveFibLevels(d, seriesLike);
    expect(levels.find((l) => l.level === 0)).toMatchObject({ price: 64000 });
    expect(levels.find((l) => l.level === 1)).toMatchObject({ price: 63000 });
    // 61.8% of the way from p2 (64000) down toward p1 (63000).
    expect(levels.find((l) => l.level === 0.618)).toMatchObject({ price: 63382 });
  });
});
