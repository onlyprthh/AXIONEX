// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useChartDrawings } from "../hooks/useChartDrawings.ts";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import {
  drawingIntersectsMarquee,
  marqueeSelect,
  normalizeMarqueeRect,
  type MarqueeRect,
} from "../lib/chart-plugins/drawing-tools/marquee.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// Marquee (swarm) selection: hold Ctrl and drag to open a blue
// rectangle; moving it over drawings selects them; releasing Ctrl (or
// the mouse button) hides the rectangle but keeps the selection; Delete
// removes exactly the selected set. Ctrl+double-click + move works too,
// for touchpads. Plain double-click still opens a drawing's settings.

const R = (left: number, top: number, right: number, bottom: number): MarqueeRect => ({
  left,
  top,
  right,
  bottom,
});

function entry(over: Partial<ResolvedEntry>): ResolvedEntry {
  return {
    d: { id: "x", type: "trendline", color: "#fff", width: 1 } as DrawingLine,
    x1: null,
    y1: null,
    x2: null,
    y2: null,
    state: "normal",
    ...over,
  } as ResolvedEntry;
}

const PANE = 800;

describe("marquee geometry", () => {
  it("normalises a rectangle dragged in any direction", () => {
    expect(normalizeMarqueeRect({ x: 300, y: 200 }, { x: 100, y: 50 })).toEqual({
      left: 100,
      top: 50,
      right: 300,
      bottom: 200,
    });
  });

  it("selects a trendline whose segment crosses the rectangle", () => {
    const e = entry({
      d: { id: "t", type: "trendline" } as DrawingLine,
      seg: { x1: 100, y1: 100, x2: 300, y2: 200 },
    });
    expect(drawingIntersectsMarquee(e, R(250, 150, 400, 250), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(400, 300, 500, 400), PANE)).toBe(false);
  });

  it("does NOT select a diagonal line whose bounding box contains the rectangle but whose line misses it", () => {
    // Segment (0,400)-(400,0); the rectangle (300,300)-(400,400) sits
    // inside the segment's bounding box, but the line passes through
    // (300,100)-(400,0) — nowhere near the rectangle.
    const e = entry({
      d: { id: "t", type: "trendline" } as DrawingLine,
      seg: { x1: 0, y1: 400, x2: 400, y2: 0 },
    });
    expect(drawingIntersectsMarquee(e, R(300, 300, 400, 400), PANE)).toBe(false);
    expect(drawingIntersectsMarquee(e, R(150, 150, 250, 250), PANE)).toBe(true);
  });

  it("selects a rectangle by its box, including a marquee fully inside it", () => {
    const e = entry({
      d: { id: "r", type: "rectangle" } as DrawingLine,
      x1: 100,
      y1: 100,
      x2: 300,
      y2: 300,
    });
    expect(drawingIntersectsMarquee(e, R(250, 250, 400, 400), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(150, 150, 200, 200), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(400, 400, 500, 500), PANE)).toBe(false);
  });

  it("selects a horizontal line when its price is inside the rectangle's y-range", () => {
    const e = entry({
      d: { id: "h", type: "horizontal" } as DrawingLine,
      y1: 200,
    });
    expect(drawingIntersectsMarquee(e, R(0, 150, 800, 250), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(0, 0, 800, 100), PANE)).toBe(false);
  });

  it("selects a vertical line when its time is inside the rectangle's x-range", () => {
    const e = entry({
      d: { id: "v", type: "vertical" } as DrawingLine,
      x1: 200,
    });
    expect(drawingIntersectsMarquee(e, R(150, 0, 250, 600), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(300, 0, 400, 600), PANE)).toBe(false);
  });

  it("selects a brush stroke along its polyline", () => {
    const e = entry({
      d: { id: "b", type: "brush" } as DrawingLine,
      pts: [
        { x: 100, y: 100 },
        { x: 200, y: 0 },
        { x: 300, y: 100 },
      ],
    });
    expect(drawingIntersectsMarquee(e, R(150, 40, 250, 60), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(400, 400, 500, 500), PANE)).toBe(false);
  });

  it("selects a curve along its sampled path, not its anchor line", () => {
    // Anchors (0,100)-(200,100) with control point (100,0): the curve
    // passes THROUGH the control point, apexing at (100,0) — so a
    // rectangle around the chord's middle (y≈100) must NOT select it.
    const e = entry({
      d: { id: "c", type: "curve" } as DrawingLine,
      pts: [
        { x: 0, y: 100 },
        { x: 200, y: 100 },
      ],
      controlPts: [{ x: 100, y: 0 }],
    });
    expect(drawingIntersectsMarquee(e, R(80, 0, 120, 20), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(80, 40, 120, 60), PANE)).toBe(false);
    expect(drawingIntersectsMarquee(e, R(80, 150, 120, 200), PANE)).toBe(false);
  });

  it("selects a position by its entry/stop/target box", () => {
    const e = entry({
      d: { id: "p", type: "position" } as DrawingLine,
      x1: 100,
      x2: 300,
      y1: 100,
      yStop: 200,
      yTarget: 50,
    });
    expect(drawingIntersectsMarquee(e, R(250, 150, 350, 250), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(350, 150, 400, 250), PANE)).toBe(false);
  });

  it("selects a fibonacci by its level lines", () => {
    const e = entry({
      d: { id: "f", type: "fibonacci" } as DrawingLine,
      x1: 100,
      y1: 100,
      x2: 300,
      y2: 200,
      fibLevels: [{ level: 0.5, price: 0, y: 150, color: "#fff", label: "0.5" }] as never,
    });
    expect(drawingIntersectsMarquee(e, R(150, 140, 250, 160), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(150, 300, 250, 400), PANE)).toBe(false);
  });

  it("selects a volume profile by its box", () => {
    const e = entry({
      d: { id: "vp", type: "frvp" } as DrawingLine,
      volumeProfile: {
        left: 100,
        right: 200,
        top: 50,
        bottom: 150,
        label: { x: 150, y: 100 },
        partialHistory: false,
        result: { kind: "profile" },
      } as never,
    });
    expect(drawingIntersectsMarquee(e, R(150, 100, 250, 200), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(300, 300, 400, 400), PANE)).toBe(false);
  });

  it("selects text by its estimated label box", () => {
    const e = entry({
      d: { id: "tx", type: "text", text: "Hello", fontSize: 14 } as DrawingLine,
      x1: 100,
      y1: 100,
    });
    expect(drawingIntersectsMarquee(e, R(130, 110, 200, 200), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(200, 200, 300, 300), PANE)).toBe(false);
  });

  it("selects an icon by its frame box", () => {
    const e = entry({
      d: { id: "i", type: "icon", iconSize: 72 } as DrawingLine,
      pts: [{ x: 200, y: 200 }],
    });
    expect(drawingIntersectsMarquee(e, R(220, 220, 300, 300), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(300, 300, 400, 400), PANE)).toBe(false);
  });

  it("selects an area tool (pitchfork) by its anchors' bounding box", () => {
    const e = entry({
      d: { id: "pf", type: "pitchfork" } as DrawingLine,
      pts: [
        { x: 100, y: 100 },
        { x: 300, y: 300 },
        { x: 100, y: 300 },
      ],
    });
    // Inside the hull, even though no drawn segment passes there.
    expect(drawingIntersectsMarquee(e, R(250, 120, 280, 150), PANE)).toBe(true);
    expect(drawingIntersectsMarquee(e, R(400, 400, 500, 500), PANE)).toBe(false);
  });

  it("never selects an unresolved drawing", () => {
    const e = entry({
      d: { id: "u", type: "trendline" } as DrawingLine,
      unresolved: true,
      seg: { x1: 100, y1: 100, x2: 300, y2: 200 },
    });
    expect(drawingIntersectsMarquee(e, R(0, 0, 800, 600), PANE)).toBe(false);
  });

  it("marqueeSelect returns exactly the intersecting ids", () => {
    const entries = [
      entry({ d: { id: "a", type: "trendline" } as DrawingLine, seg: { x1: 0, y1: 0, x2: 100, y2: 100 } }),
      entry({ d: { id: "b", type: "trendline" } as DrawingLine, seg: { x1: 500, y1: 500, x2: 600, y2: 600 } }),
      entry({ d: { id: "c", type: "rectangle" } as DrawingLine, x1: 50, y1: 50, x2: 90, y2: 90 }),
    ];
    expect(marqueeSelect(entries, R(0, 0, 200, 200), PANE)).toEqual(["a", "c"]);
  });
});

// ── Manager integration (real DrawingToolsManager, mocked chart/series) ──

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 65100,
  low: 64900,
  close: 65050,
}));

/** Pixels (x, y) → drawing anchors, inverting the mocks below. Stored
 * times are UTC: pixel x sits at UTC T0 + x*60 (the mock's coordinateToTime
 * is toChartTime of that value), so no fromChartTime conversion applies
 * here — applying one would shift every anchor by the viewer's UTC offset
 * outside UTC zones. */
const px = (x: number, y: number) => ({
  time: T0 + x * 60,
  price: 65000 - y * 10,
});

function buildManager(overrides: { onRemoveMany?: (ids: string[]) => void; onRemove?: (id: string) => void } = {}) {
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
  const chartOptions = {
    layout: { background: { type: "solid", color: "#101113" } },
    crosshair: { mode: 0 },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
    handleScale: {
      mouseWheel: true,
      pinch: true,
      axisPressedMouseMove: { time: true, price: true },
      axisDoubleClickReset: { time: false, price: true },
    },
  };
  const applyOptions = vi.fn((_o: unknown) => undefined);
  const chart = {
    timeScale: () => timeScale,
    paneSize: () => ({ width: 800, height: 600 }),
    options: () => chartOptions,
    applyOptions,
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
  const onRemove = vi.fn((_id: string) => undefined);
  const onSelectionChange = vi.fn((_ids: string[]) => undefined);
  const onRequestSettings = vi.fn((_id: string) => undefined);
  const manager = new DrawingToolsManager({
    chart: chart as never,
    series: series as never,
    container,
    intervalSec: 3600,
    timeframe: "1h",
    callbacks: {
      onAdd,
      onUpdate,
      onRemove,
      onToolFinished: () => undefined,
      onSelectionChange,
      onRequestSettings,
      // A host that provides onRemoveMany gets ONE call for the whole
      // marquee batch; without it the manager falls back to per-id
      // onRemove (the old behaviour the bag test below must not see).
      ...overrides,
    },
  });
  manager.setTool("none" as DrawingTool);
  return { manager, container, chart, applyOptions, onAdd, onUpdate, onRemove, onSelectionChange, onRequestSettings };
}

function mouse(type: string, target: EventTarget, x: number, y: number, opts: MouseEventInit = {}) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, ...opts }));
}

function ctrlDoubleClick(built: ReturnType<typeof buildManager>, x: number, y: number) {
  mouse("mousedown", built.container, x, y, { ctrlKey: true });
  mouse("mouseup", window, x, y, { ctrlKey: true });
  mouse("mousedown", built.container, x, y, { ctrlKey: true });
  mouse("mouseup", window, x, y, { ctrlKey: true });
  mouse("dblclick", built.container, x, y, { ctrlKey: true });
}

function plainDoubleClick(built: ReturnType<typeof buildManager>, x: number, y: number) {
  mouse("mousedown", built.container, x, y);
  mouse("mouseup", window, x, y);
  mouse("mousedown", built.container, x, y);
  mouse("mouseup", window, x, y);
  mouse("dblclick", built.container, x, y);
}

const trend1: DrawingLine = {
  id: "t1", type: "trendline", color: "#fff", width: 1, createdTf: "1h",
  ...px(100, 100), time2: px(300, 200).time, price2: px(300, 200).price,
};
const rect1: DrawingLine = {
  id: "r1", type: "rectangle", color: "#fff", width: 1, createdTf: "1h", fillOpacity: 0.1,
  ...px(400, 100), time2: px(500, 300).time, price2: px(500, 300).price,
};
const trendFar: DrawingLine = {
  id: "t2", type: "trendline", color: "#fff", width: 1, createdTf: "1h",
  ...px(600, 400), time2: px(700, 500).time, price2: px(700, 500).price,
};

describe("marquee selection in the manager", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    document.querySelectorAll("[data-marquee]").forEach((el) => el.remove());
    built = null;
  });

  const lastSelection = () => {
    const calls = built!.onSelectionChange.mock.calls;
    return calls.length ? calls[calls.length - 1]![0] : [];
  };

  const marqueeEl = () => document.querySelector("[data-marquee]");

  /** applyOptions calls that flip the chart's pan/zoom handling (not crosshair). */
  const panLockCalls = () =>
    built!.applyOptions.mock.calls
      .map((c) => c[0] as { handleScroll?: unknown; handleScale?: unknown })
      .filter((o) => o.handleScroll !== undefined);

  /** What the manager applies while Ctrl is held (drag-pan, wheel scroll/
   * zoom and axis-drag scale off; touch drags untouched). */
  const PAN_LOCKED = {
    handleScroll: { mouseWheel: false, pressedMouseMove: false, horzTouchDrag: true, vertTouchDrag: true },
    handleScale: {
      mouseWheel: false,
      pinch: true,
      axisPressedMouseMove: { time: false, price: false },
      axisDoubleClickReset: { time: false, price: true },
    },
  };
  /** The chart's own options, restored exactly when Ctrl is released. */
  const PAN_RESTORED = {
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
    handleScale: {
      mouseWheel: true,
      pinch: true,
      axisPressedMouseMove: { time: true, price: true },
      axisDoubleClickReset: { time: false, price: true },
    },
  };

  it("Ctrl+double-click opens the marquee, sweeping selects covered drawings, releasing Ctrl keeps the selection, Delete removes exactly the selected set", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    ctrlDoubleClick(built, 50, 50);
    expect(document.querySelector("[data-marquee]")).not.toBeNull();

    // Holding Ctrl locks the chart before the sweep starts: no drag-pan,
    // no wheel zoom/scale while the key is held (the reported bug was
    // the chart moving under the marquee sweep).
    expect(panLockCalls()).toEqual([PAN_LOCKED]);

    // Sweep to (350,250): covers the trendline only.
    mouse("mousemove", window, 350, 250);
    expect(lastSelection()).toEqual(["t1"]);

    // Sweep to (550,350): now covers the rectangle too, not the far trendline.
    mouse("mousemove", window, 550, 350);
    expect(lastSelection()).toEqual(["t1", "r1"]);

    // Moving the rectangle back off the drawings keeps the selection (union).
    mouse("mousemove", window, 200, 150);
    expect(lastSelection()).toEqual(["t1", "r1"]);

    // Release Ctrl: the rectangle disappears, the selection stays, and
    // the chart's own pan/zoom options are restored exactly.
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
    expect(document.querySelector("[data-marquee]")).toBeNull();
    expect(lastSelection()).toEqual(["t1", "r1"]);
    expect(panLockCalls()).toEqual([PAN_LOCKED, PAN_RESTORED]);

    // Delete removes exactly the selected set — nothing unselected.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", cancelable: true }));
    expect(built.onRemove.mock.calls.map((c) => c[0]).sort()).toEqual(["r1", "t1"]);
    expect(lastSelection()).toEqual([]);
  });

  it("plain double-click still opens settings and never starts the marquee", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    plainDoubleClick(built, 200, 150);
    expect(built.onRequestSettings).toHaveBeenCalledWith("t1");
    expect(document.querySelector("[data-marquee]")).toBeNull();
  });

  it("Escape ends the marquee and clears the selection", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    ctrlDoubleClick(built, 50, 50);
    mouse("mousemove", window, 350, 250);
    expect(lastSelection()).toEqual(["t1"]);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(document.querySelector("[data-marquee]")).toBeNull();
    expect(lastSelection()).toEqual([]);
  });

  it("holding Ctrl locks chart panning and releasing Ctrl restores it, even with no marquee", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    // Focus the pane first (a real Ctrl press lands on the focused manager).
    mouse("mousedown", built.container, 700, 50);
    mouse("mouseup", window, 700, 50);
    expect(panLockCalls()).toEqual([]);

    // Ctrl down: drag-pan, wheel scroll/zoom and axis-drag scale go off.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Control" }));
    expect(panLockCalls()).toEqual([PAN_LOCKED]);

    // Repeating the keydown (key repeat) must not re-lock or re-stash.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Control" }));
    expect(panLockCalls()).toEqual([PAN_LOCKED]);

    // Escape while Ctrl is still held must NOT unlock the chart:
    // Ctrl+drag never pans, marquee or not.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(panLockCalls()).toEqual([PAN_LOCKED]);

    // Ctrl up: the chart's own options come back exactly.
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
    expect(panLockCalls()).toEqual([PAN_LOCKED, PAN_RESTORED]);
  });

  it("losing window focus while Ctrl is held releases the pan lock", () => {
    built = buildManager();
    mouse("mousedown", built.container, 700, 50);
    mouse("mouseup", window, 700, 50);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Control" }));
    expect(panLockCalls()).toEqual([PAN_LOCKED]);

    // A missed keyup (Ctrl released outside the window) must not leave
    // the chart frozen.
    window.dispatchEvent(new Event("blur"));
    expect(panLockCalls()).toEqual([PAN_LOCKED, PAN_RESTORED]);
  });

  it("clicking empty canvas clears the selection", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    ctrlDoubleClick(built, 50, 50);
    mouse("mousemove", window, 550, 350);
    expect(lastSelection()).toEqual(["t1", "r1"]);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));

    mouse("mousedown", built.container, 700, 50);
    mouse("mouseup", window, 700, 50);
    expect(lastSelection()).toEqual([]);
  });

  it("Ctrl+mousedown+drag on empty space opens the marquee and sweep-selects; mouseup finalises it", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    // Ctrl down on empty space: the chart locks before any drag starts.
    mouse("mousedown", built.container, 50, 50, { ctrlKey: true, buttons: 1 });
    expect(panLockCalls()).toEqual([PAN_LOCKED]);
    expect(marqueeEl()).toBeNull();
    expect(lastSelection()).toEqual([]);

    // A 2px wobble is below the threshold: still nothing.
    mouse("mousemove", window, 52, 52, { ctrlKey: true, buttons: 1 });
    expect(marqueeEl()).toBeNull();
    expect(lastSelection()).toEqual([]);

    // Past the threshold the rectangle appears and sweeps the trendline in.
    mouse("mousemove", window, 350, 250, { ctrlKey: true, buttons: 1 });
    expect(marqueeEl()).not.toBeNull();
    expect(lastSelection()).toEqual(["t1"]);

    // Growing the rectangle adds the rectangle; moving back off it does
    // not remove it (union).
    mouse("mousemove", window, 550, 350, { ctrlKey: true, buttons: 1 });
    expect(lastSelection()).toEqual(["t1", "r1"]);
    mouse("mousemove", window, 350, 250, { ctrlKey: true, buttons: 1 });
    expect(lastSelection()).toEqual(["t1", "r1"]);

    // Release: the rectangle hides, the selection stays, and the chart
    // stays locked while Ctrl is still held.
    mouse("mouseup", window, 350, 250, { ctrlKey: true });
    expect(marqueeEl()).toBeNull();
    expect(lastSelection()).toEqual(["t1", "r1"]);
    expect(panLockCalls()).toEqual([PAN_LOCKED]);

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
    expect(panLockCalls()).toEqual([PAN_LOCKED, PAN_RESTORED]);
  });

  it("a plain Ctrl+click on empty space selects nothing and starts nothing", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    // Pre-select the trendline with a plain click on it.
    mouse("mousedown", built.container, 200, 150);
    mouse("mouseup", window, 200, 150);
    expect(lastSelection()).toEqual(["t1"]);

    // Ctrl+click on empty space with no movement: no rectangle, and the
    // existing selection is untouched (not cleared, not replaced).
    mouse("mousedown", built.container, 50, 50, { ctrlKey: true, buttons: 1 });
    mouse("mouseup", window, 50, 50, { ctrlKey: true });
    expect(marqueeEl()).toBeNull();
    expect(lastSelection()).toEqual(["t1"]);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
  });

  it("Ctrl+click on a drawing adds it to the selection one at a time (no marquee)", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    mouse("mousedown", built.container, 200, 150, { ctrlKey: true, buttons: 1 });
    mouse("mouseup", window, 200, 150, { ctrlKey: true });
    expect(lastSelection()).toEqual(["t1"]);
    expect(marqueeEl()).toBeNull();

    mouse("mousedown", built.container, 450, 200, { ctrlKey: true, buttons: 1 });
    mouse("mouseup", window, 450, 200, { ctrlKey: true });
    expect(lastSelection()).toEqual(["t1", "r1"]);

    // Ctrl+clicking an already-selected drawing removes it again.
    mouse("mousedown", built.container, 200, 150, { ctrlKey: true, buttons: 1 });
    mouse("mouseup", window, 200, 150, { ctrlKey: true });
    expect(lastSelection()).toEqual(["r1"]);
    expect(marqueeEl()).toBeNull();
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
  });

  it("Ctrl+drag starting on a drawing never opens a marquee", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    mouse("mousedown", built.container, 200, 150, { ctrlKey: true, buttons: 1 });
    mouse("mousemove", window, 300, 250, { ctrlKey: true, buttons: 1 });
    mouse("mousemove", window, 400, 350, { ctrlKey: true, buttons: 1 });
    expect(marqueeEl()).toBeNull();
    // The drawing is still the (only) selection: the drag is the
    // drawing's own move, not a marquee sweep.
    expect(lastSelection()).toEqual(["t1"]);
    mouse("mouseup", window, 400, 350, { ctrlKey: true });
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
  });

  it("the drag marquee follows the pointer past the pane edge (clamped)", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    mouse("mousedown", built.container, 50, 50, { ctrlKey: true, buttons: 1 });
    // Outside the 800x600 pane: the rectangle clamps to the pane edge,
    // so it still covers every drawing.
    mouse("mousemove", window, 900, 700, { ctrlKey: true, buttons: 1 });
    expect(marqueeEl()).not.toBeNull();
    expect(lastSelection()).toEqual(["t1", "r1", "t2"]);
    mouse("mouseup", window, 900, 700, { ctrlKey: true });
    expect(lastSelection()).toEqual(["t1", "r1", "t2"]);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
  });

  it("releasing Ctrl mid-drag ends the marquee and further moves do not re-select", () => {
    built = buildManager();
    built.manager.setDrawings([trend1, rect1, trendFar]);

    mouse("mousedown", built.container, 50, 50, { ctrlKey: true, buttons: 1 });
    mouse("mousemove", window, 350, 250, { ctrlKey: true, buttons: 1 });
    expect(lastSelection()).toEqual(["t1"]);

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
    expect(marqueeEl()).toBeNull();
    expect(lastSelection()).toEqual(["t1"]);

    // The button is still held, but Ctrl is gone: no new marquee, and
    // the rectangle is not re-swept over.
    mouse("mousemove", window, 550, 350, { buttons: 1 });
    expect(marqueeEl()).toBeNull();
    expect(lastSelection()).toEqual(["t1"]);
    mouse("mouseup", window, 550, 350);
  });

  it("marquee batch is ONE bag: select 10, Delete, one undo brings all 10 back, one redo removes them again", async () => {
    // The owner's case: Ctrl+drag the marquee over 10 drawings, hit
    // Delete — the bag's chain is locked, so one Ctrl+Z must pick up
    // the whole bag at once, never one pencil at a time.
    localStorage.clear();
    const hook = renderHook(() => useChartDrawings("FX:EURUSD", "1h"));
    await act(async () => {});
    const bag: DrawingLine[] = Array.from({ length: 10 }, (_, i) => {
      const x = 60 + (i % 5) * 140;
      const y = 60 + Math.floor(i / 5) * 220;
      return {
        id: `bag-${i}`, type: "trendline", color: "#fff", width: 1, createdTf: "1h",
        ...px(x, y), time2: px(x + 80, y + 50).time, price2: px(x + 80, y + 50).price,
      };
    });
    const onRemoveMany = vi.fn((ids: string[]) => hook.result.current.removeDrawings(ids));
    const onRemove = vi.fn((id: string) => hook.result.current.removeDrawing(id));
    built = buildManager({ onRemoveMany, onRemove });
    try {
      act(() => { for (const d of bag) hook.result.current.addDrawing(d); });
      expect(hook.result.current.drawings).toEqual(bag);
      built.manager.setDrawings(bag);

      // Ctrl+drag the marquee across the whole pane: all 10 selected.
      mouse("mousedown", built.container, 50, 50, { ctrlKey: true, buttons: 1 });
      mouse("mousemove", window, 900, 700, { ctrlKey: true, buttons: 1 });
      expect(lastSelection().sort()).toEqual(bag.map((d) => d.id).sort());
      mouse("mouseup", window, 900, 700, { ctrlKey: true });
      expect(lastSelection().sort()).toEqual(bag.map((d) => d.id).sort());
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));

      // Delete: exactly ONE batch call — never one per drawing — and the
      // chart shows none of the bag.
      act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", cancelable: true })); });
      expect(onRemoveMany).toHaveBeenCalledTimes(1);
      expect(onRemoveMany.mock.calls[0]![0].sort()).toEqual(bag.map((d) => d.id).sort());
      expect(onRemove).not.toHaveBeenCalled();
      expect(hook.result.current.drawings).toEqual([]);

      // ONE undo brings the whole bag back, exact prior state and order.
      act(() => hook.result.current.undo());
      expect(hook.result.current.drawings).toEqual(bag);
      // ONE redo throws the whole bag away again.
      act(() => hook.result.current.redo());
      expect(hook.result.current.drawings).toEqual([]);
    } finally {
      hook.unmount();
      await new Promise((r) => setTimeout(r, 0));
      localStorage.clear();
    }
  });
});
