import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// Arrow interaction regression (drawings-recon 11, the last tool):
// click-click placement (TradingView's Arrow is a 2-anchor line tool),
// anchor drag and body drag through the real manager with a mocked
// chart/series, exactly as the pointer events arrive.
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

function buildManager(tool: DrawingTool = "arrow") {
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

/** Click-click an arrow from (100,100) to (300,200). */
function drawArrow(built: ReturnType<typeof buildManager>) {
  click(built, 100, 100);
  click(built, 300, 200);
  expect(built.onAdd).toHaveBeenCalledTimes(1);
  return built.onAdd.mock.calls[0]![0];
}

describe("arrow placement", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("does not commit after one click", () => {
    built = buildManager();
    click(built, 100, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
  });

  it("commits click-click with TradingView's teal and the end arrowhead on", () => {
    built = buildManager();
    const d = drawArrow(built);
    expect(d.type).toBe("arrow");
    expect(d.time).toBe(T0 + 6000);
    expect(d.price).toBe(64000);
    expect(d.time2).toBe(T0 + 18000);
    expect(d.price2).toBe(63000);
    // TV's Arrow starts teal (#07BCD4, sampled from its help screenshot)
    // with the head on its right end — that is what makes it an arrow.
    expect(d.color).toBe("#07BCD4");
    expect(d.arrowEnd).toBe(true);
    expect(d.arrowStart).toBeFalsy();
  });
});

describe("arrow dragging", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("dragging an anchor moves only that anchor", () => {
    built = buildManager();
    drawArrow(built);
    // The second anchor sits at (300,200).
    mouse("mousedown", built.container, 300, 200);
    mouse("mousemove", window, 300, 300);
    mouse("mouseup", window, 300, 300);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    expect(d.time).toBe(T0 + 6000);
    expect(d.price).toBe(64000);
    expect(d.time2).toBe(T0 + 18000);
    expect(d.price2).toBe(62000);
  });

  it("dragging the body moves both anchors together", () => {
    built = buildManager();
    drawArrow(built);
    // (200,150) sits on the line, between the two anchors.
    mouse("mousedown", built.container, 200, 150);
    mouse("mousemove", window, 210, 160);
    mouse("mouseup", window, 210, 160);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    expect(d.time).toBe(T0 + 6600);
    expect(d.price).toBe(63900);
    expect(d.time2).toBe(T0 + 18600);
    expect(d.price2).toBe(62900);
  });
});
