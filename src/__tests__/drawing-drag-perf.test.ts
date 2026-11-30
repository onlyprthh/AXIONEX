import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// Fast-finger drawing lag (1 Dec 2026): a fast stroke used to re-resolve
// every drawing on every move frame — once in the manager (object snapping
// re-ran resolveAll per move) and once per repaint (the pane view
// re-resolved everything on each full chart update) — plus a
// getBoundingClientRect() per move event. A 120-move placement stroke on a
// 35-drawing chart cost ~8,600 resolves (72/move). These tests pin the fix:
// snap anchors are cached per gesture, resolved entries are cached across
// repaints while the visible scale is unchanged, and the pane rect is
// measured once per gesture.

const T0 = 1_700_000_000;
const bars = Array.from({ length: 200 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 65100,
  low: 64900,
  close: 65050,
}));

const px = (x: number, y: number) => ({ time: T0 + x * 60, price: 65000 - y * 10 });

/** Mutable visible range, so tests can simulate a pan. */
let visibleRange = { from: 0, to: 100 };

function seedDrawings(): DrawingLine[] {
  const out: DrawingLine[] = [];
  for (let i = 0; i < 22; i++) {
    const p = px(60 + i * 28, 80 + (i % 7) * 40);
    const q = px(200 + i * 28, 120 + (i % 7) * 40);
    out.push({ id: `tl${i}`, type: "trendline", ...p, time2: q.time, price2: q.price, color: "#2962ff", width: 2 } as DrawingLine);
  }
  for (let i = 0; i < 9; i++) {
    const p = px(60 + i * 60, 300 + (i % 3) * 60);
    const q = px(140 + i * 60, 340 + (i % 3) * 60);
    out.push({ id: `rect${i}`, type: "rectangle", ...p, time2: q.time, price2: q.price, color: "#9c27b0", width: 1 } as DrawingLine);
  }
  for (let i = 0; i < 2; i++) {
    const p = px(100 + i * 300, 200);
    out.push({ id: `pos${i}`, type: "position", side: i === 0 ? "long" : "short", ...p, color: "#089981", width: 1 } as DrawingLine);
  }
  const c1 = px(150, 400);
  const c2 = px(450, 200);
  out.push({ id: "curve1", type: "curve", points: [c1, { time: T0 + 300 * 60, price: 65000 - 300 * 10 }, c2], color: "#2962ff", width: 2 } as DrawingLine);
  out.push({ id: "path1", type: "path", points: [px(100, 500), px(300, 450), px(500, 520)], color: "#2962ff", width: 2 } as DrawingLine);
  return out;
}

interface Built {
  manager: DrawingToolsManager;
  container: HTMLDivElement;
  onAdd: ReturnType<typeof vi.fn>;
  onUpdate: ReturnType<typeof vi.fn>;
  requestUpdates: { count: number };
  rectReads: { count: number };
  rafQueue: Array<FrameRequestCallback>;
  rafFlushes: { count: number };
  /** The real primitive the manager attached (captured via attachPrimitive). */
  primitive: DrawingsPrimitive | null;
}

function buildManager(tool: DrawingTool = "none"): Built {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const rectReads = { count: 0 };
  container.getBoundingClientRect = () => {
    rectReads.count++;
    return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  const requestUpdates = { count: 0 };
  let primitive: DrawingsPrimitive | null = null;
  const timeScale = {
    coordinateToTime: (x: number) => toChartTime(T0 + x * 60),
    timeToCoordinate: (t: number) => (fromChartTime(t) - T0) / 60,
    options: () => ({ barSpacing: 10 }),
    coordinateToLogical: (x: number) => x / 10,
    logicalToCoordinate: (l: number) => l * 10,
    width: () => 800,
    height: () => 30,
    getVisibleLogicalRange: () => visibleRange,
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
    attachPrimitive: (p: DrawingsPrimitive) => {
      // The manager attaches three primitives (drawings, demo, measure);
      // only the drawings primitive re-resolves on repaint.
      if (p instanceof DrawingsPrimitive) primitive = p;
      p.attached({ chart, series, requestUpdate: () => requestUpdates.count++ } as never);
    },
    subscribeDataChanged: () => undefined,
    unsubscribeDataChanged: () => undefined,
  };
  const onAdd = vi.fn((_d: DrawingLine) => undefined);
  const onUpdate = vi.fn((_d: DrawingLine, _origin?: DrawingLine) => undefined);
  const rafQueue: Array<FrameRequestCallback> = [];
  const rafFlushes = { count: 0 };
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  let rafId = 0;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return ++rafId;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((_id: number) => undefined) as typeof cancelAnimationFrame;
  const manager = new DrawingToolsManager({
    chart: chart as never,
    series: series as never,
    container,
    intervalSec: 3600,
    timeframe: "1h",
    callbacks: { onAdd, onUpdate, onRemove: () => undefined, onToolFinished: () => undefined },
  });
  manager.setTool(tool);
  const built: Built = {
    manager, container, onAdd, onUpdate, requestUpdates, rectReads, rafQueue, rafFlushes, primitive,
  };
  (built as unknown as { __origRaf: unknown; __origCancel: unknown }).__origRaf = origRaf;
  (built as unknown as { __origRaf: unknown; __origCancel: unknown }).__origCancel = origCancel;
  return built;
}

function restoreRaf(built: Built) {
  const b = built as unknown as { __origRaf: typeof requestAnimationFrame; __origCancel: typeof cancelAnimationFrame };
  globalThis.requestAnimationFrame = b.__origRaf;
  globalThis.cancelAnimationFrame = b.__origCancel;
}

function flushRaf(built: Built) {
  while (built.rafQueue.length) {
    const cbs = built.rafQueue.splice(0);
    built.rafFlushes.count += cbs.length;
    for (const cb of cbs) cb(performance.now());
    // A real browser repaints after the rAF: the primitive's requestUpdate
    // is a full chart update, so the pane view re-resolves every drawing.
    built.primitive?.updateAllViews();
  }
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

function touch(type: string, target: EventTarget, x: number, y: number) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const t = { clientX: x, clientY: y, identifier: 0 } as unknown as Touch;
  (ev as unknown as { touches: Touch[] }).touches = [t];
  (ev as unknown as { changedTouches: Touch[] }).changedTouches = [t];
  target.dispatchEvent(ev);
}

/** Sweep a stroke across the pane in N small steps, flushing rAF after each move (one frame per move). */
function stroke(built: Built, moves: number, from: [number, number], to: [number, number], input: "touch" | "mouse") {
  for (let i = 0; i <= moves; i++) {
    const x = from[0] + ((to[0] - from[0]) * i) / moves;
    const y = from[1] + ((to[1] - from[1]) * i) / moves;
    if (input === "touch") touch("touchmove", window, x, y);
    else mouse("mousemove", window, x, y);
    flushRaf(built);
  }
}

describe("fast-stroke performance", () => {
  let built: Built | null = null;
  let resolveSpy: ReturnType<typeof vi.spyOn> | null = null;

  afterEach(() => {
    resolveSpy?.mockRestore();
    resolveSpy = null;
    visibleRange = { from: 0, to: 100 };
    if (built) {
      restoreRaf(built);
      built.manager.destroy();
      built.container.remove();
      built = null;
    }
  });

  it("touch trendline placement: ~1 resolve per frame, not one full resolve per move", () => {
    built = buildManager("trendline");
    built.manager.setDrawings(seedDrawings());
    resolveSpy = vi.spyOn(DrawingsPrimitive.prototype, "resolveDrawing");
    const resolves0 = resolveSpy.mock.calls.length;
    const rect0 = built.rectReads.count;
    touch("touchstart", built.container, 100, 300);
    stroke(built, 120, [100, 300], [700, 120], "touch");
    touch("touchend", window, 700, 120);
    flushRaf(built);
    const resolves = resolveSpy.mock.calls.length - resolves0;
    // Was 8,661 resolves (72/move: a full resolveAll per move for snapping
    // plus a full re-resolve per repaint). Now: one cache build + one
    // repaint fill + one preview resolve per frame ≈ 190.
    expect(resolves).toBeLessThan(300);
    expect(built.rectReads.count - rect0).toBeLessThanOrEqual(3);
    expect(built.onUpdate).not.toHaveBeenCalled();
    expect(built.onAdd).toHaveBeenCalledTimes(1);
  });

  it("touch brush stroke: ~1 resolve per frame, all points sampled", () => {
    built = buildManager("brush");
    built.manager.setDrawings(seedDrawings());
    resolveSpy = vi.spyOn(DrawingsPrimitive.prototype, "resolveDrawing");
    const resolves0 = resolveSpy.mock.calls.length;
    touch("touchstart", built.container, 100, 300);
    stroke(built, 120, [100, 300], [700, 120], "touch");
    touch("touchend", window, 700, 120);
    flushRaf(built);
    const resolves = resolveSpy.mock.calls.length - resolves0;
    expect(resolves).toBeLessThan(300);
    const added = built.onAdd.mock.calls[0]?.[0] as DrawingLine | undefined;
    expect(added?.points?.length).toBeGreaterThanOrEqual(100);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
  });

  it("mouse body-drag: ~1 resolve per frame, no React update mid-drag", () => {
    built = buildManager("none");
    built.manager.setDrawings(seedDrawings());
    resolveSpy = vi.spyOn(DrawingsPrimitive.prototype, "resolveDrawing");
    const resolves0 = resolveSpy.mock.calls.length;
    const rect0 = built.rectReads.count;
    // tl0 spans px(60,80)->px(200,120): body midpoint ≈ (130,100).
    mouse("mousedown", built.container, 130, 100);
    stroke(built, 120, [130, 100], [500, 260], "mouse");
    expect(built.onUpdate).not.toHaveBeenCalled();
    mouse("mouseup", window, 500, 260);
    flushRaf(built);
    const resolves = resolveSpy.mock.calls.length - resolves0;
    expect(resolves).toBeLessThan(350);
    expect(built.rectReads.count - rect0).toBeLessThanOrEqual(3);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
  });

  it("repaint reuses resolved entries until the visible range changes", () => {
    built = buildManager("none");
    built.manager.setDrawings(seedDrawings());
    resolveSpy = vi.spyOn(DrawingsPrimitive.prototype, "resolveDrawing");
    built.primitive!.updateAllViews();
    const first = resolveSpy.mock.calls.length;
    expect(first).toBe(35);
    built.primitive!.updateAllViews();
    expect(resolveSpy.mock.calls.length).toBe(first);
    visibleRange = { from: 10, to: 110 };
    built.primitive!.updateAllViews();
    expect(resolveSpy.mock.calls.length).toBe(first + 35);
  });

  it("object snapping still works with the per-gesture anchor cache", () => {
    built = buildManager("trendline");
    const tl1 = { id: "tl1", type: "trendline", ...px(60, 80), time2: px(200, 120).time, price2: px(200, 120).price, color: "#2962ff", width: 2 } as DrawingLine;
    built.manager.setDrawings([tl1]);
    // First click anchors the new line away from any anchor; the second
    // click lands ~3px from tl1's first anchor and must snap onto it.
    mouse("mousedown", built.container, 100, 100);
    mouse("mouseup", window, 100, 100);
    mouse("mousedown", built.container, 62, 82);
    mouse("mouseup", window, 62, 82);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.time2).toBe(px(60, 80).time);
    expect(d.price2).toBe(px(60, 80).price);
  });

  it("manager takes the touch over: touch-action none on the container", () => {
    built = buildManager("none");
    expect(built.container.style.touchAction).toBe("none");
    built.manager.destroy();
    expect(built.container.style.touchAction).toBe("");
    built = null;
  });
});
