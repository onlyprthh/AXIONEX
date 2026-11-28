import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// Path interaction regression (drawings-recon 08): click-per-point placement
// (TradingView's Path help page: click each anchor, double-click the final
// point or press Esc to finish), vertex drag and body drag through the real
// manager with a mocked chart/series, exactly as the pointer events arrive.
//
// The mocks model the real chart-time boundary: the series holds
// chart-shifted bar times and coordinateToTime returns chart time, so the
// manager's fromChartTime() converts back to real UTC. (A mock returning
// raw UTC passes under TZ=UTC and fails by exactly the local offset
// elsewhere — e.g. −19800s under IST.)

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 65100,
  low: 64900,
  close: 65050,
}));

function buildManager(tool: DrawingTool = "path") {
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
  return { manager, container, onAdd, onUpdate };
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

function click(built: ReturnType<typeof buildManager>, x: number, y: number) {
  mouse("mousedown", built.container, x, y);
  mouse("mouseup", window, x, y);
}

/** Click-click-click a path from (100,100) to (300,100) to (500,200); double-click to finish. */
function drawPath(built: ReturnType<typeof buildManager>) {
  click(built, 100, 100);
  click(built, 300, 100);
  click(built, 500, 200);
  // The double-click's second click adds a duplicate final point; the
  // finish drops it, so the committed path has exactly 3 points.
  click(built, 500, 200);
  mouse("dblclick", built.container, 500, 200);
  expect(built.onAdd).toHaveBeenCalledTimes(1);
  return built.onAdd.mock.calls[0]![0];
}

describe("path placement", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("does not commit after one or two clicks", () => {
    built = buildManager();
    click(built, 100, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
    click(built, 300, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
  });

  it("commits click-click-click-double-click with all three points and the end arrow on", () => {
    built = buildManager();
    const d = drawPath(built);
    expect(d.type).toBe("path");
    expect(d.points).toEqual([
      { time: T0 + 6000, price: 64000 },
      { time: T0 + 18000, price: 64000 },
      { time: T0 + 30000, price: 63000 },
    ]);
    expect(d.time).toBe(T0 + 6000);
    expect(d.price).toBe(64000);
    expect(d.time2).toBe(T0 + 30000);
    expect(d.price2).toBe(63000);
    // TradingView's Path ends in an arrow by default.
    expect(d.arrowEnd).toBe(true);
    expect(d.arrowStart).toBeFalsy();
  });

  it("finishes on Esc with the points placed so far", () => {
    built = buildManager();
    click(built, 100, 100);
    click(built, 300, 100);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.points).toHaveLength(2);
    expect(d.arrowEnd).toBe(true);
  });
});

describe("path dragging", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("dragging a vertex moves only that vertex", () => {
    built = buildManager();
    drawPath(built);
    // The middle vertex sits at (300,100).
    mouse("mousedown", built.container, 300, 100);
    mouse("mousemove", window, 300, 200);
    mouse("mouseup", window, 300, 200);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    expect(d.points).toEqual([
      { time: T0 + 6000, price: 64000 },
      { time: T0 + 18000, price: 63000 },
      { time: T0 + 30000, price: 63000 },
    ]);
    expect(d.time).toBe(T0 + 6000);
    expect(d.time2).toBe(T0 + 30000);
  });

  it("dragging the body moves every point together", () => {
    built = buildManager();
    drawPath(built);
    // (200,100) sits on the first segment, between the first two vertices.
    mouse("mousedown", built.container, 200, 100);
    mouse("mousemove", window, 210, 110);
    mouse("mouseup", window, 210, 110);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    expect(d.points).toEqual([
      { time: T0 + 6600, price: 63900 },
      { time: T0 + 18600, price: 63900 },
      { time: T0 + 30600, price: 62900 },
    ]);
  });
});
