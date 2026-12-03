import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// FRVP drag-commit regression (drawings-recon 04 P1): a press-drag-release
// used to only preview the profile, and the next unrelated click committed
// it with a wrong end point. These tests drive the real manager with a
// mocked chart/series, exactly as the pointer events arrive.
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
  volume: 100,
}));

function buildManager(tool: DrawingTool = "frvp") {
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
  // The profile engine reads volume from a separate histogram series, not
  // from the bars: without it every profile resolves "unavailable" and the
  // hit box collapses to the label. Keyed by chart time, like the series.
  manager.setVolumeSeries({
    data: () => bars.map((b) => ({ time: b.time, value: 100 })),
    subscribeDataChanged: () => undefined,
    unsubscribeDataChanged: () => undefined,
  } as never);
  return { manager, container, onAdd, onUpdate };
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

describe("FRVP drag commit (drawings-recon 04 P1)", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("commits on mouse-up after a drag, with the drag end as point 2", () => {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    mouse("mousemove", window, 200, 150);
    mouse("mouseup", window, 200, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("frvp");
    // x=100 → T0+6000s, price 65000−1000=64000; x=200 → T0+12000s, price 63500.
    expect(d.time).toBe(T0 + 6000);
    expect(d.time2).toBe(T0 + 12000);
    expect(d.price).toBe(64000);
    expect(d.price2).toBe(63500);
  });

  it("still commits click-click, and a press-release without movement waits", () => {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    mouse("mouseup", window, 100, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
    mouse("mousedown", built.container, 200, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    expect(built.onAdd.mock.calls[0]![0].time2).toBe(T0 + 12000);
  });

  it("does not commit a sub-threshold drag", () => {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    mouse("mousemove", window, 105, 103);
    mouse("mouseup", window, 105, 103);
    expect(built.onAdd).not.toHaveBeenCalled();
  });
});

describe("Date and price range drag commit (drawings-recon 04 P2)", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("commits on mouse-up after a drag, with the drag end as point 2", () => {
    built = buildManager("datepricerange");
    mouse("mousedown", built.container, 100, 100);
    mouse("mousemove", window, 200, 150);
    mouse("mouseup", window, 200, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("datepricerange");
    // x=100 → T0+6000s, price 65000−1000=64000; x=200 → T0+12000s, price 63500.
    expect(d.time).toBe(T0 + 6000);
    expect(d.time2).toBe(T0 + 12000);
    expect(d.price).toBe(64000);
    expect(d.price2).toBe(63500);
  });

  it("still commits click-click, and a press-release without movement waits", () => {
    built = buildManager("daterange");
    mouse("mousedown", built.container, 100, 100);
    mouse("mouseup", window, 100, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
    mouse("mousedown", built.container, 200, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    expect(built.onAdd.mock.calls[0]![0].type).toBe("daterange");
    expect(built.onAdd.mock.calls[0]![0].time2).toBe(T0 + 12000);
  });

  it("does not commit a sub-threshold drag", () => {
    built = buildManager("pricerange");
    mouse("mousedown", built.container, 100, 100);
    mouse("mousemove", window, 105, 103);
    mouse("mouseup", window, 105, 103);
    expect(built.onAdd).not.toHaveBeenCalled();
  });
});

describe("FRVP body drag (frvp recon 09)", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("slides the time range and keeps the stored prices and Delta mode", () => {
    built = buildManager();
    built.manager.setTool("none");
    // All mock bars are identical (high 65100, low 64900), so the resolved
    // profile box spans y=-10..10 and x=100..200 for these anchors. The
    // stored prices (64000/63500) sit at y=100/150 — deliberately NOT the
    // box corners, so a body drag that re-derived them from the resolved
    // entry would visibly corrupt them to hi/lo.
    built.manager.setDrawings([
      {
        id: "f1", type: "frvp", color: "#2962ff",
        time: T0 + 6000, price: 64000, time2: T0 + 12000, price2: 63500,
        profileVolumeMode: "delta", profileRows: 24,
      },
    ]);
    // Inside the box, away from both corner handles.
    mouse("mousedown", built.container, 150, 0);
    mouse("mousemove", window, 180, 0);
    mouse("mouseup", window, 180, 0);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    // +30px → +1800s on both anchors; prices and mode untouched.
    expect(d.time).toBe(T0 + 7800);
    expect(d.time2).toBe(T0 + 13800);
    expect(d.price).toBe(64000);
    expect(d.price2).toBe(63500);
    expect(d.profileVolumeMode).toBe("delta");
  });

  it("does not invent a second anchor when body-dragging an AVP", () => {
    built = buildManager();
    built.manager.setTool("none");
    built.manager.setDrawings([
      {
        id: "a1", type: "avp", color: "#2962ff",
        time: T0 + 6000, price: 64000,
        profileVolumeMode: "delta",
      },
    ]);
    // A-034/A-044: the body is the row bars only, not the box. This AVP
    // is Delta mode over all-up mock bars, so every row's delta is
    // positive and the bars grow from the profile's left edge (the
    // chart's left edge for an AVP) — (25, 0) is on a bar, while the
    // old box-centre point (700, 0) is empty space between the bars
    // and the price scale.
    mouse("mousedown", built.container, 25, 0);
    mouse("mousemove", window, 55, 0);
    mouse("mouseup", window, 55, 0);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    expect(d.time).toBe(T0 + 7800);
    expect(d.price).toBe(64000);
    expect(d.time2).toBeUndefined();
    expect(d.price2).toBeUndefined();
    expect(d.profileVolumeMode).toBe("delta");
  });
});
