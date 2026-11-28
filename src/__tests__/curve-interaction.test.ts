import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// Curve interaction regression (drawings-recon 06): placement, drag-commit,
// control-point drag, anchor drag and body drag through the real manager
// with a mocked chart/series, exactly as the pointer events arrive.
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

function buildManager(tool: DrawingTool = "curve") {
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

/** Click-click a curve from (100,100) to (300,100); returns the committed drawing. */
function drawCurve(built: ReturnType<typeof buildManager>) {
  mouse("mousedown", built.container, 100, 100);
  mouse("mouseup", window, 100, 100);
  mouse("mousedown", built.container, 300, 100);
  expect(built.onAdd).toHaveBeenCalledTimes(1);
  return built.onAdd.mock.calls[0]![0];
}

describe("curve placement and drag commit", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("commits click-click with the default control point stored", () => {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    mouse("mouseup", window, 100, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
    mouse("mousedown", built.container, 300, 100);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("curve");
    expect(d.time).toBe(T0 + 6000);
    expect(d.time2).toBe(T0 + 18000);
    expect(d.price).toBe(64000);
    expect(d.price2).toBe(64000);
    expect(d.points).toHaveLength(2);
    // Default curvature: chord midpoint (200,100) pushed sideways 30px.
    expect(d.controlPoints).toEqual([{ time: T0 + 12000, price: 63700 }]);
  });

  it("commits on mouse-up after a drag, with the drag end as point 2", () => {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    mouse("mousemove", window, 300, 100);
    mouse("mouseup", window, 300, 100);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("curve");
    expect(d.time).toBe(T0 + 6000);
    expect(d.time2).toBe(T0 + 18000);
    // A drag-committed curve stores its control points too (same as click-click).
    expect(d.controlPoints).toEqual([{ time: T0 + 12000, price: 63700 }]);
  });

  it("does not commit a sub-threshold drag", () => {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    mouse("mousemove", window, 105, 103);
    mouse("mouseup", window, 105, 103);
    expect(built.onAdd).not.toHaveBeenCalled();
  });

  it("commits a double curve with two control points", () => {
    built = buildManager("doublecurve");
    const d = drawCurve(built);
    expect(d.type).toBe("doublecurve");
    expect(d.controlPoints).toHaveLength(2);
  });
});

describe("curve dragging", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("dragging the control point bends the curve; the anchors stay put", () => {
    built = buildManager();
    drawCurve(built);
    // The square control handle sits on the arc at (200,130).
    mouse("mousedown", built.container, 200, 130);
    mouse("mousemove", window, 200, 180);
    mouse("mouseup", window, 200, 180);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    expect(d.time).toBe(T0 + 6000);
    expect(d.time2).toBe(T0 + 18000);
    expect(d.price).toBe(64000);
    expect(d.price2).toBe(64000);
    expect(d.controlPoints).toEqual([{ time: T0 + 12000, price: 63200 }]);
  });

  it("dragging an anchor moves only that anchor", () => {
    built = buildManager();
    drawCurve(built);
    mouse("mousedown", built.container, 100, 100);
    mouse("mousemove", window, 130, 110);
    mouse("mouseup", window, 130, 110);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    expect(d.time).toBe(T0 + 7800);
    expect(d.price).toBe(63900);
    expect(d.time2).toBe(T0 + 18000);
    expect(d.price2).toBe(64000);
    expect(d.controlPoints).toEqual([{ time: T0 + 12000, price: 63700 }]);
  });

  it("dragging the body moves anchors and control point together", () => {
    built = buildManager();
    drawCurve(built);
    // (150,122) sits on the arc between the first anchor and the control point.
    mouse("mousedown", built.container, 150, 122);
    mouse("mousemove", window, 160, 132);
    mouse("mouseup", window, 160, 132);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    expect(d.time).toBe(T0 + 6600);
    expect(d.time2).toBe(T0 + 18600);
    expect(d.price).toBe(63900);
    expect(d.price2).toBe(63900);
    expect(d.controlPoints).toEqual([{ time: T0 + 12600, price: 63600 }]);
  });
});
