import { afterEach, describe, expect, it, vi } from "vitest";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import { resolveEntry, type ResolveCtx } from "../lib/chart-plugins/drawing-tools/resolve.ts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { textBoxes } from "../lib/chart-plugins/drawing-tools/annotationtools.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";

// Engine-core audit fixes (Phase 1, 29 Nov 2026): M3 extended-geometry
// hit-testing, M4 channel offset line, M5 nearest-handle hit-testing,
// L4 preview text-box accumulation. Resolve-level tests use the same
// chart-time-boundary mocks as rectangle-resolve.test.ts.

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 65100,
  low: 64900,
  close: 65050,
}));

/** Pane px → data point under this mock (60s/px, 10 price units/px). */
const px = (x: number, y: number) => ({ time: T0 + x * 60, price: 65000 - y * 10 });

function ctx(): ResolveCtx {
  return {
    intervalSec: 3600,
    data: bars,
    chart: {
      timeScale: () => ({
        coordinateToTime: (x: number) => toChartTime(T0 + x * 60),
        timeToCoordinate: (t: number) => (fromChartTime(t) - T0) / 60,
        coordinateToLogical: (x: number) => x / 10,
        logicalToCoordinate: (l: number) => l * 10,
        width: () => 800,
        height: () => 30,
        getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
        subscribeVisibleLogicalRangeChange: () => undefined,
        unsubscribeVisibleLogicalRangeChange: () => undefined,
      }),
      paneSize: () => ({ width: 800, height: 600 }),
    },
    series: {
      data: () => bars,
      coordinateToPrice: (y: number) => 65000 - y * 10,
      priceToCoordinate: (p: number) => (65000 - p) / 10,
      priceFormatter: () => ({ format: (v: number) => String(v) }),
      options: () => ({ priceFormat: { minMove: 0.01 } }),
    },
  } as unknown as ResolveCtx;
}

const entry = (d: DrawingLine): ResolvedEntry => resolveEntry(d, ctx(), "normal");

describe("M3 — hit-testing follows the drawn geometry", () => {
  it("pitchfork: the median ray hits far past the anchors", () => {
    const d: DrawingLine = {
      id: "pf-1",
      type: "pitchfork",
      ...px(100, 100),
      time2: px(200, 50).time,
      price2: px(200, 50).price,
      points: [px(100, 100), px(200, 150), px(200, 50)],
      color: "#f23645",
    } as DrawingLine;
    const e = entry(d);
    // Median from (100,100) through mid(p1,p2)=(200,100), clamped to the pane.
    expect(e.extendedSegs).toContainEqual({ x1: 100, y1: 100, x2: 800, y2: 100 });
    // (500,100) is on the median ray but outside the anchors' box.
    expect(hitTest([e], { x: 500, y: 100 })?.region).toEqual({ kind: "body" });
    // A level ray: 0.5 up from the median at (200,75), running to the edge.
    expect(hitTest([e], { x: 500, y: 75 })?.region).toEqual({ kind: "body" });
    expect(hitTest([e], { x: 500, y: 300 })).toBeNull();
  });

  it("regression: the fitted lines hit outside the anchors' box", () => {
    const d: DrawingLine = {
      id: "rg-1",
      type: "regression",
      ...px(100, 100),
      time2: px(400, 200).time,
      price2: px(400, 200).price,
      points: [px(100, 100), px(400, 200)],
      color: "#2962ff",
    } as DrawingLine;
    const e = entry(d);
    // Flat closes: the fitted line sits at 65050 (y=-5), above the box.
    expect(e.extendedSegs).toHaveLength(3);
    expect(e.extendedSegs![0]).toEqual({ x1: 120, y1: -5, x2: 360, y2: -5 });
    expect(hitTest([e], { x: 240, y: -5 })?.region).toEqual({ kind: "body" });
    expect(hitTest([e], { x: 700, y: 500 })).toBeNull();
  });

  it("cyclic lines: every repeated vertical hits across the pane", () => {
    const d: DrawingLine = {
      id: "cy-1",
      type: "cycliclines",
      ...px(100, 100),
      time2: px(200, 100).time,
      price2: px(200, 100).price,
      points: [px(100, 100), px(200, 100)],
      color: "#80ccdb",
    } as DrawingLine;
    const e = entry(d);
    expect(e.extendedSegs).toContainEqual({ x1: 500, y1: 0, x2: 500, y2: 600 });
    expect(hitTest([e], { x: 500, y: 300 })?.region).toEqual({ kind: "body" });
    expect(hitTest([e], { x: 550, y: 300 })).toBeNull();
  });

  it("time cycles: the repeated arcs hit across the pane", () => {
    const d: DrawingLine = {
      id: "tc-1",
      type: "timecycles",
      ...px(100, 200),
      time2: px(200, 200).time,
      price2: px(200, 200).price,
      points: [px(100, 200), px(200, 200)],
      color: "#159980",
    } as DrawingLine;
    const e = entry(d);
    expect(e.extendedSegs!.length).toBeGreaterThan(0);
    // Top of the arc centred at (451,200) with radius 50.
    expect(hitTest([e], { x: 451, y: 150 })?.region).toEqual({ kind: "body" });
    expect(hitTest([e], { x: 451, y: 250 })).toBeNull();
  });

  it("sine line: the wave hits across the pane", () => {
    const d: DrawingLine = {
      id: "sn-1",
      type: "sineline",
      ...px(100, 200),
      time2: px(200, 100).time,
      price2: px(200, 100).price,
      points: [px(100, 200), px(200, 100)],
      color: "#159980",
    } as DrawingLine;
    const e = entry(d);
    expect(e.extendedSegs!.length).toBeGreaterThan(0);
    // The wave peaks at (0,100) — outside the anchors' box.
    expect(hitTest([e], { x: 0, y: 100 })?.region).toEqual({ kind: "body" });
    expect(hitTest([e], { x: 0, y: 300 })).toBeNull();
  });

  it("trend angle: the derived segment is resolved and hit", () => {
    const d: DrawingLine = {
      id: "ta-1",
      type: "trendangle",
      ...px(100, 100),
      time2: px(300, 200).time,
      price2: px(300, 200).price,
      points: [px(100, 100), px(300, 200)],
      angle: 0,
      distance: 100,
      color: "#2962ff",
    } as DrawingLine;
    const e = entry(d);
    expect(e.seg).toEqual({ x1: 100, y1: 100, x2: 200, y2: 100 });
    expect(hitTest([e], { x: 150, y: 100 })?.region).toEqual({ kind: "body" });
  });
});

describe("M4 — channel offset line runs through (x3, y3)", () => {
  const channel = (over: Partial<DrawingLine> = {}): DrawingLine =>
    ({
      id: "ch-1",
      type: "channel",
      ...px(100, 100),
      time2: px(200, 150).time,
      price2: px(200, 150).price,
      time3: px(300, 50).time,
      price3: px(300, 50).price,
      color: "#2962ff",
      ...over,
    }) as DrawingLine;

  it("the offset handle sits at (x3, y3), not (x1, y3)", () => {
    const e = entry(channel());
    expect(e.x3).toBe(300);
    expect(e.y3).toBe(50);
    expect(hitTest([e], { x: 300, y: 50 })?.region).toEqual({
      kind: "point",
      timeKey: "time3",
      priceKey: "price3",
    });
    // The old handle position (x1, y3) is no longer a handle.
    expect(hitTest([e], { x: 100, y: 50 })?.region).not.toEqual({
      kind: "point",
      timeKey: "time3",
      priceKey: "price3",
    });
  });

  it("a click on the offset line hits the body", () => {
    const e = entry(channel());
    // Offset line from (300,50) parallel to the main line (dx=100, dy=50).
    expect(hitTest([e], { x: 350, y: 75 })?.region).toEqual({ kind: "body" });
    expect(hitTest([e], { x: 700, y: 400 })).toBeNull();
  });

  it("a horizontal body drag moves the stored time3 with the rest", () => {
    const built = buildManager();
    built.manager.setDrawings([channel()]);
    const mouse = (type: string, target: EventTarget, x: number, y: number) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
    // (150,125) is on the main line.
    mouse("mousedown", built.container, 150, 125);
    mouse("mousemove", window, 160, 125);
    mouse("mouseup", window, 160, 125);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const u = built.onUpdate.mock.calls[0]![0];
    expect(u.time3).toBe(px(300, 50).time + 600);
    expect(u.price3).toBe(px(300, 50).price);
    built.manager.destroy();
    built.container.remove();
  });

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
    const onUpdate = vi.fn((_d: DrawingLine) => undefined);
    const manager = new DrawingToolsManager({
      chart: chart as never,
      series: series as never,
      container,
      intervalSec: 3600,
      timeframe: "1h",
      callbacks: {
        onAdd: () => undefined,
        onUpdate,
        onRemove: () => undefined,
        onToolFinished: () => undefined,
      },
    });
    return { manager, container, onUpdate };
  }
});

describe("M5 — the nearest handle wins", () => {
  it("rectangle: a point nearer the edge midpoint than the corner grabs the edge", () => {
    const e = {
      d: { id: "r1", type: "rectangle", time: 1000, price: 100, time2: 2000, price2: 90, color: "#2962ff" },
      x1: 100,
      y1: 100,
      x2: 124,
      y2: 124,
      state: "selected",
    } as unknown as ResolvedEntry;
    // (108,100) is 8px from the (100,100) corner but 4px from the top
    // edge midpoint (112,100): the edge (price only) must win.
    expect(hitTest([e], { x: 108, y: 100 })?.region).toEqual({
      kind: "point",
      timeKey: null,
      priceKey: "price",
    });
  });

  it("position: a point nearer the stop than the target grabs the stop", () => {
    const e = {
      d: { id: "pos-1", type: "position" },
      x1: 100,
      x2: 300,
      y1: 100,
      yStop: 104,
      yTarget: 96,
      state: "selected",
    } as unknown as ResolvedEntry;
    // (100,103) is 1px from the stop, 3px from the entry, 7px from the target.
    // The stop-left corner is a level-only handle (A-033: TV's left
    // handles move the level, never the time), so its time key is null.
    expect(hitTest([e], { x: 100, y: 103 })?.region).toEqual({
      kind: "point",
      timeKey: null,
      priceKey: "stopPrice",
    });
  });

  it("two-point line: a point nearer the second anchor grabs it", () => {
    const e = {
      d: { id: "tl-1", type: "trendline", color: "#2962ff" },
      x1: 100,
      y1: 100,
      x2: 107,
      y2: 100,
      state: "selected",
    } as unknown as ResolvedEntry;
    // (104,100) is 4px from anchor 1 but 3px from anchor 2.
    expect(hitTest([e], { x: 104, y: 100 })?.region).toEqual({
      kind: "point",
      timeKey: "time2",
      priceKey: "price2",
    });
  });

  it("path: a point nearer the first vertex grabs it, not the later one", () => {
    const e = {
      d: { id: "pa-1", type: "path", color: "#2962ff" },
      pts: [
        { x: 100, y: 100 },
        { x: 107, y: 100 },
        { x: 200, y: 100 },
      ],
      state: "selected",
    } as unknown as ResolvedEntry;
    // (102,100) is 2px from vertex 0 but 5px from vertex 1.
    expect(hitTest([e], { x: 102, y: 100 })?.region).toEqual({ kind: "vertex", index: 0 });
  });
});

describe("L4 — preview text boxes do not accumulate", () => {
  let prim: DrawingsPrimitive | null = null;
  afterEach(() => {
    prim = null;
    textBoxes.clear();
  });

  it("replacing a preview prunes the old preview's text box", () => {
    prim = new DrawingsPrimitive();
    const first: DrawingLine = {
      id: "preview-1",
      type: "rectangle",
      time: T0,
      price: 64000,
      color: "#9c27b0",
    } as DrawingLine;
    const second: DrawingLine = {
      id: "preview-2",
      type: "rectangle",
      time: T0,
      price: 64000,
      color: "#9c27b0",
    } as DrawingLine;
    prim.setPreview(first);
    // What the label renderer registers while the preview is drawn.
    textBoxes.set(first.id, { x: 100, y: 100, w: 30, h: 16, fontSize: 12 });
    prim.setPreview(second);
    expect(textBoxes.has(first.id)).toBe(false);
    textBoxes.set(second.id, { x: 110, y: 110, w: 30, h: 16, fontSize: 12 });
    prim.setPreview(null);
    expect(textBoxes.has(second.id)).toBe(false);
  });
});
