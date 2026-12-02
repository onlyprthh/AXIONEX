import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { validateDrawing } from "../lib/chart-plugins/drawing-tools/validate.ts";
import { snapAngle } from "../lib/chart-plugins/drawing-tools/geometry.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";
import { DEFAULT_DRAWING_COLOR } from "../pages/trading/constants.ts";

// Engine-core audit fixes (Phase 1, 29 Nov 2026): H1 double-click races,
// H2 touch eraser/measure phantoms, H3 highlighter width clamp, H4
// extended-shape drag corruption, M1 long-press mid-drag, M2 Esc-during-drag,
// M6 dropped setDrawings, M7 stay-in-mode selection, L1 vertex index guard,
// L2 45° snap by drawn type, L3 object snapping from derived anchors.
// These tests drive the real manager with a mocked chart/series, exactly
// as the pointer events arrive. The mocks model the real chart-time
// boundary (chart-shifted series times, chart-time coordinateToTime).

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

function buildManager(tool: DrawingTool = "none") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  container.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  const timeScale = {
    coordinateToTime: (x: number) => toChartTime(T0 + x * 60),
    timeToCoordinate: (t: number) => (fromChartTime(t) - T0) / 60,
    options: () => ({ barSpacing: 10 }),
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
  const onUpdate = vi.fn((_d: DrawingLine, _origin?: DrawingLine) => undefined);
  const onConcurrentEdit = vi.fn();
  const onRemove = vi.fn((_id: string) => undefined);
  const onRequestSettings = vi.fn((_id: string) => undefined);
  const onSelectionChange = vi.fn((_ids: string[]) => undefined);
  const onToolFinished = vi.fn(() => undefined);
  const manager = new DrawingToolsManager({
    chart: chart as never,
    series: series as never,
    container,
    intervalSec: 3600,
    timeframe: "1h",
    callbacks: {
      onAdd,
      onUpdate,
      onConcurrentEdit,
      onRemove,
      onToolFinished,
      onSelectionChange,
      onRequestSettings,
    },
  });
  manager.setTool(tool);
  return { manager, container, onAdd, onUpdate, onConcurrentEdit, onRemove, onRequestSettings, onSelectionChange, onToolFinished };
}

function mouse(type: string, target: EventTarget, x: number, y: number, shiftKey = false) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, shiftKey }));
}

function click(built: ReturnType<typeof buildManager>, x: number, y: number, shiftKey = false) {
  mouse("mousedown", built.container, x, y, shiftKey);
  mouse("mouseup", window, x, y, shiftKey);
}

/** jsdom has no Touch constructor: patch touches onto a plain Event. */
function touch(type: string, target: EventTarget, x: number, y: number) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const t = { clientX: x, clientY: y, identifier: 0 } as unknown as Touch;
  (ev as unknown as { touches: Touch[] }).touches = [t];
  (ev as unknown as { changedTouches: Touch[] }).changedTouches = [t];
  target.dispatchEvent(ev);
}

function key(keyName: string) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: keyName, bubbles: true }));
}

const trendline = (id = "t1"): DrawingLine =>
  ({
    id,
    type: "trendline",
    ...px(100, 100),
    time2: px(200, 150).time,
    price2: px(200, 150).price,
    color: "#2962ff",
    width: 2,
  }) as DrawingLine;

describe("H1 — double-click races", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    vi.useRealTimers();
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("a double-click right after a 2-point placement does NOT open settings", () => {
    vi.useFakeTimers();
    built = buildManager("trendline");
    click(built, 100, 100);
    click(built, 200, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    // The browser fires dblclick straight after the committing mousedown.
    mouse("dblclick", built.container, 200, 150);
    expect(built.onRequestSettings).not.toHaveBeenCalled();
    // Past the double-click window the same gesture is a real settings open.
    vi.advanceTimersByTime(400);
    mouse("dblclick", built.container, 200, 150);
    expect(built.onRequestSettings).toHaveBeenCalledTimes(1);
    expect(built.onRequestSettings).toHaveBeenCalledWith(d.id);
  });

  it("a double-click during a 3-point placement does NOT commit it", () => {
    built = buildManager("pitchfork");
    click(built, 100, 100);
    click(built, 200, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
    mouse("dblclick", built.container, 200, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
    // The third click still commits, with all three points.
    click(built, 300, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("pitchfork");
    expect(d.points).toHaveLength(3);
    expect(d.points![2]).toEqual(px(300, 150));
  });
});

describe("H2 — touch eraser / measure", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("touch eraser removes the tapped drawing and persists nothing", () => {
    built = buildManager("eraser");
    built.manager.setDrawings([trendline()]);
    built.manager.setTool("eraser");
    touch("touchstart", built.container, 150, 125);
    expect(built.onRemove).toHaveBeenCalledTimes(1);
    expect(built.onRemove).toHaveBeenCalledWith("t1");
    expect(built.onAdd).not.toHaveBeenCalled();
  });

  it("touch eraser dragged over empty space creates no drawing", () => {
    built = buildManager("eraser");
    built.manager.setDrawings([trendline()]);
    touch("touchstart", built.container, 400, 400);
    touch("touchmove", window, 500, 450);
    touch("touchend", window, 500, 450);
    expect(built.onAdd).not.toHaveBeenCalled();
    expect(built.onRemove).not.toHaveBeenCalled();
  });

  it("touch measure starts and finishes without persisting anything", () => {
    built = buildManager("measure");
    touch("touchstart", built.container, 100, 100);
    expect(built.onAdd).not.toHaveBeenCalled();
    touch("touchstart", built.container, 200, 150);
    expect(built.onAdd).not.toHaveBeenCalled();
    expect(built.onRemove).not.toHaveBeenCalled();
    // The next pointer move returns the tool to the cursor.
    mouse("mousemove", window, 210, 160);
    expect(built.onToolFinished).toHaveBeenCalled();
    expect(built.onAdd).not.toHaveBeenCalled();
  });

  it("no drawing of type eraser / measure can be constructed", () => {
    built = buildManager();
    const mgr = built.manager as unknown as {
      buildNew: (tool: DrawingTool, p1: { time: number; price: number }, p2: { time: number; price: number }) => DrawingLine;
    };
    expect(() => mgr.buildNew("eraser", px(100, 100), px(200, 150))).toThrow();
    expect(() => mgr.buildNew("measure", px(100, 100), px(200, 150))).toThrow();
  });
});

describe("H3 — highlighter width survives load", () => {
  it("validateDrawing keeps a 20px highlighter at 20px", () => {
    const base = { id: "h1", color: "rgba(242, 54, 69, 0.2)", createdTf: "1h" } as DrawingLine;
    expect(validateDrawing({ ...base, type: "highlighter", width: 20 }).width).toBe(20);
    expect(validateDrawing({ ...base, type: "highlighter", width: 31 }).width).toBe(30);
    expect(validateDrawing({ ...base, type: "brush", width: 30 }).width).toBe(2);
    expect(validateDrawing({ ...base, type: "trendline", width: 20 }).width).toBe(2);
    expect(validateDrawing({ ...base, type: "trendline", width: 0 }).width).toBe(0.5);
    expect(validateDrawing({ ...base, type: "trendline", width: 2 }).width).toBe(2);
    expect(validateDrawing({ ...base, type: "fibonacci", fibLevelsWidth: 3, fibLevelStyles: { "0.618": { width: 4 } } })).toMatchObject({ fibLevelsWidth: 2, fibLevelStyles: { "0.618": { width: 2 } } });
  });

  it("a persisted 20px highlighter still drags at 20px after setDrawings", () => {
    const built = buildManager();
    const hl: DrawingLine = {
      id: "hl-1",
      type: "highlighter",
      width: 20,
      color: "rgba(242, 54, 69, 0.2)",
      ...px(100, 100),
      time2: px(200, 150).time,
      price2: px(200, 150).price,
      points: [px(100, 100), px(200, 150)],
    } as DrawingLine;
    built.manager.setDrawings([hl]);
    mouse("mousedown", built.container, 150, 125);
    mouse("mousemove", window, 160, 135);
    mouse("mouseup", window, 160, 135);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    expect(built.onUpdate.mock.calls[0]![0].width).toBe(20);
    built.manager.destroy();
    built.container.remove();
  });
});

describe("H4 — extended-shape drags use stored anchors", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  const extRect = (): DrawingLine =>
    ({
      id: "r1",
      type: "rectangle",
      ...px(100, 100),
      time2: px(200, 150).time,
      price2: px(200, 150).price,
      color: "#9c27b0",
      extendLeft: true,
      extendRight: true,
    }) as DrawingLine;

  it("body-dragging an extended rectangle moves its anchors by exactly the drag delta", () => {
    built = buildManager();
    built.manager.setDrawings([extRect()]);
    mouse("mousedown", built.container, 150, 125);
    mouse("mousemove", window, 200, 155);
    mouse("mouseup", window, 200, 155);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const u = built.onUpdate.mock.calls[0]![0];
    // +50px → +3000s, +30px → −300 price. The old code re-derived from
    // the pane-edge-resolved x1/x2 and snapped the anchors to the edges.
    expect(u.time).toBe(px(100, 100).time + 3000);
    expect(u.time2).toBe(px(200, 150).time + 3000);
    expect(u.price).toBe(px(100, 100).price - 300);
    expect(u.price2).toBe(px(200, 150).price - 300);
  });

  it("arrow-key nudging an extended rectangle moves its anchors by exactly the nudge", () => {
    built = buildManager();
    built.manager.setDrawings([extRect()]);
    mouse("mousedown", built.container, 150, 125);
    mouse("mouseup", window, 150, 125);
    expect(built.onUpdate).not.toHaveBeenCalled();
    key("ArrowRight");
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    let u = built.onUpdate.mock.calls[0]![0];
    // One logical bar is 10 pixels in this fixture (60 seconds per pixel).
    expect(u.time).toBe(px(100, 100).time + 600);
    expect(u.time2).toBe(px(200, 150).time + 600);
    expect(u.price).toBe(px(100, 100).price);
    key("ArrowDown");
    u = built.onUpdate.mock.calls[1]![0];
    expect(u.price).toBe(px(100, 100).price - 10);
    expect(u.price2).toBe(px(200, 150).price - 10);
  });

  it("body-dragging an extended date range moves its stored points by exactly the drag delta", () => {
    built = buildManager();
    const range: DrawingLine = {
      id: "dr-1",
      type: "daterange",
      ...px(100, 100),
      time2: px(200, 150).time,
      price2: px(200, 150).price,
      points: [px(100, 100), px(200, 150)],
      rangeExtendVertical: true,
      color: "#2962ff",
    } as DrawingLine;
    built.manager.setDrawings([range]);
    mouse("mousedown", built.container, 150, 125);
    mouse("mousemove", window, 200, 155);
    mouse("mouseup", window, 200, 155);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const u = built.onUpdate.mock.calls[0]![0];
    // The old code re-derived from the pane-edge-resolved pts (y=0 / 570).
    expect(u.points).toEqual([
      { time: px(100, 100).time + 3000, price: px(100, 100).price - 300 },
      { time: px(200, 150).time + 3000, price: px(200, 150).price - 300 },
    ]);
    expect(u.time).toBe(px(100, 100).time + 3000);
    expect(u.time2).toBe(px(200, 150).time + 3000);
  });

  it("arrow-key nudging an extended date range moves its stored points by exactly the nudge", () => {
    built = buildManager();
    const range: DrawingLine = {
      id: "dr-1",
      type: "daterange",
      ...px(100, 100),
      time2: px(200, 150).time,
      price2: px(200, 150).price,
      points: [px(100, 100), px(200, 150)],
      rangeExtendVertical: true,
      color: "#2962ff",
    } as DrawingLine;
    built.manager.setDrawings([range]);
    mouse("mousedown", built.container, 150, 125);
    mouse("mouseup", window, 150, 125);
    key("ArrowRight");
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const u = built.onUpdate.mock.calls[0]![0];
    expect(u.points).toEqual([
      { time: px(100, 100).time + 600, price: px(100, 100).price },
      { time: px(200, 150).time + 600, price: px(200, 150).price },
    ]);
  });
});

describe("M1 — long-press does not fire mid-drag", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    vi.useRealTimers();
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("a slow small touch drag past 500ms opens no settings and still commits", () => {
    vi.useFakeTimers();
    built = buildManager();
    built.manager.setDrawings([trendline()]);
    // Touch down on the line: drag begins and the long-press timer starts.
    touch("touchstart", built.container, 150, 125);
    // A small move (< 10px, so the move handler does not cancel the timer)
    // starts the drag; the drag itself must cancel the long-press timer.
    touch("touchmove", window, 155, 128);
    vi.advanceTimersByTime(32);
    vi.advanceTimersByTime(1000);
    expect(built.onRequestSettings).not.toHaveBeenCalled();
    touch("touchend", window, 155, 128);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const u = built.onUpdate.mock.calls[0]![0];
    expect(u.time).toBe(px(100, 100).time + 300);
    expect(u.time2).toBe(px(200, 150).time + 300);
  });
});

describe("M2 — Escape cancels a drag", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("Esc mid-drag restores the anchors, emits no update, and keeps the selection", () => {
    built = buildManager();
    built.manager.setDrawings([trendline()]);
    mouse("mousedown", built.container, 150, 125);
    mouse("mousemove", window, 170, 145);
    key("Escape");
    mouse("mouseup", window, 170, 145);
    expect(built.onUpdate).not.toHaveBeenCalled();
    expect(built.onSelectionChange).toHaveBeenLastCalledWith(["t1"]);
    // A fresh drag from the same spot moves from the ORIGINAL anchors.
    mouse("mousedown", built.container, 150, 125);
    mouse("mousemove", window, 160, 135);
    mouse("mouseup", window, 160, 135);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const u = built.onUpdate.mock.calls[0]![0];
    expect(u.time).toBe(px(100, 100).time + 600);
    expect(u.price).toBe(px(100, 100).price - 100);
  });
});

describe("M6 — setDrawings dropped mid-drag", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  const rectA = (): DrawingLine =>
    ({ id: "r1", type: "rectangle", ...px(100, 100), time2: px(200, 150).time, price2: px(200, 150).price, color: "#9c27b0" }) as DrawingLine;
  const rectB = (): DrawingLine =>
    ({ id: "r1", type: "rectangle", ...px(100, 200), time2: px(200, 250).time, price2: px(200, 250).price, color: "#9c27b0" }) as DrawingLine;

  it("re-applies the dropped update when the drag never moves", () => {
    built = buildManager();
    built.manager.setDrawings([rectA()]);
    mouse("mousedown", built.container, 150, 125);
    built.manager.setDrawings([rectB()]);
    mouse("mouseup", window, 150, 125);
    expect(built.onUpdate).not.toHaveBeenCalled();
    // Drag the (now B) rectangle sideways: the price must be B's, not A's.
    mouse("mousedown", built.container, 150, 225);
    mouse("mousemove", window, 160, 225);
    mouse("mouseup", window, 160, 225);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    expect(built.onUpdate.mock.calls[0]![0].price).toBe(px(100, 200).price);
  });

  it("rejects a stale gesture and preserves the externally edited drawing", () => {
    built = buildManager();
    built.manager.setDrawings([rectA()]);
    mouse("mousedown", built.container, 150, 125);
    built.manager.setDrawings([rectB()]);
    mouse("mousemove", window, 160, 125);
    mouse("mouseup", window, 160, 125);
    expect(built.onUpdate).not.toHaveBeenCalled();
    expect(built.onConcurrentEdit).toHaveBeenCalledTimes(1);
    mouse("mousedown", built.container, 150, 225);
    mouse("mousemove", window, 160, 225);
    mouse("mouseup", window, 160, 225);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    expect(built.onUpdate.mock.calls[0]![0].price).toBe(px(100, 200).price);
    expect(built.onUpdate.mock.calls[0]![1]?.price).toBe(px(100,200).price);
  });

  it("does not resurrect a drawing deleted while dragging", () => {
    built = buildManager();
    built.manager.setDrawings([rectA()]);
    mouse("mousedown", built.container, 150, 125);
    built.manager.setDrawings([]);
    mouse("mousemove", window, 160, 125);
    mouse("mouseup", window, 160, 125);
    expect(built.onUpdate).not.toHaveBeenCalled();
    expect(built.onConcurrentEdit).toHaveBeenCalledTimes(1);
  });
});

describe("M7 — stay-in-mode commit selects the new drawing", () => {
  it("the new drawing is selected even when the tool stays armed", () => {
    const built = buildManager("trendline");
    built.manager.setStayInDrawingMode(true);
    click(built, 100, 100);
    click(built, 200, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const id = built.onAdd.mock.calls[0]![0].id;
    expect(built.onSelectionChange).toHaveBeenLastCalledWith([id]);
    // The tool is still armed: a second drawing commits too.
    click(built, 300, 100);
    click(built, 400, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(2);
    built.manager.destroy();
    built.container.remove();
  });
});

describe("L1 — vertex index guard", () => {
  it("a vertex drag with an out-of-range index is a no-op, not a corrupt write", () => {
    const built = buildManager();
    const mgr = built.manager as unknown as {
      dragPoint: (
        drag: {
          hit: { id: string; region: { kind: string; index: number } };
          startX: number;
          startY: number;
          origin: DrawingLine;
          originEntry: unknown;
          group: never[];
          moved: boolean;
          isTouch: boolean;
        },
        pos: { x: number; y: number },
        shiftKey: boolean,
      ) => DrawingLine | null;
    };
    const origin: DrawingLine = {
      id: "p1",
      type: "path",
      ...px(100, 100),
      time2: px(300, 150).time,
      price2: px(300, 150).price,
      points: [px(100, 100), px(200, 100), px(300, 150)],
      color: "#2962ff",
    } as DrawingLine;
    const drag = {
      hit: { id: "p1", region: { kind: "vertex", index: 99 } },
      startX: 150,
      startY: 125,
      origin,
      originEntry: {},
      group: [],
      moved: false,
      isTouch: false,
    };
    expect(mgr.dragPoint(drag, { x: 150, y: 125 }, false)).toBeNull();
    expect(origin.points).toHaveLength(3);
    built.manager.destroy();
    built.container.remove();
  });
});

describe("L2 — 45° snap follows the drawn type", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("Shift-snaps while placing a ray (a trendline by stored type)", () => {
    built = buildManager("ray");
    click(built, 100, 100);
    click(built, 200, 160, true);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("trendline");
    expect(d.extendRight).toBe(true);
    const snapped = snapAngle({ x: 100, y: 100 }, { x: 200, y: 160 });
    expect(d.time2).toBeCloseTo(T0 + snapped.x * 60, 0);
    expect(d.price2).toBeCloseTo(65000 - snapped.y * 10, 6);
  });

  it("Shift-snaps while dragging an arrow anchor", () => {
    built = buildManager();
    const arrow: DrawingLine = {
      id: "a1",
      type: "arrow",
      ...px(100, 100),
      time2: px(200, 100).time,
      price2: px(200, 100).price,
      color: "#07BCD4",
      arrowEnd: true,
    } as DrawingLine;
    built.manager.setDrawings([arrow]);
    mouse("mousedown", built.container, 200, 100);
    mouse("mousemove", window, 250, 130, true);
    mouse("mouseup", window, 250, 130, true);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const u = built.onUpdate.mock.calls[0]![0];
    // Snapped to 0° from (100,100): the price must not move.
    expect(u.price2).toBe(px(200, 100).price);
    const snapped = snapAngle({ x: 100, y: 100 }, { x: 250, y: 130 });
    expect(u.time2).toBeCloseTo(T0 + snapped.x * 60, 0);
  });
});

describe("L3 — object snapping from derived anchors", () => {
  it("snaps to a trend angle's derived second point, not its stored raw anchor", () => {
    const built = buildManager("trendline");
    // Stored raw second point is (300,200); the angle (0°) and distance
    // (100px) derive the drawn second point at (200,100).
    const trendangle: DrawingLine = {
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
    built.manager.setDrawings([trendangle]);
    // Click next to the DERIVED anchor (200,100): the new trendline's
    // first point must snap to it.
    click(built, 202, 102);
    click(built, 300, 100);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.time).toBe(px(200, 100).time);
    expect(d.price).toBe(px(200, 100).price);
    built.manager.destroy();
    built.container.remove();
  });
});

// A-022 — a new trendline must default to black, not TradingView's blue
// (#2962ff). The default lives in one central place
// (DEFAULT_DRAWING_COLOR, src/pages/trading/constants.ts); a saved
// per-type style default still wins over it (see makeNew), and
// arrow / shapes / position / brush keep their own deliberate colours.
describe("A-022 — new drawing default colour", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    vi.useRealTimers();
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("pins the factory default colour to black in one central place", () => {
    expect(DEFAULT_DRAWING_COLOR).toBe("#000000");
  });

  it("a newly drawn trendline is black at the default width", () => {
    built = buildManager("trendline");
    click(built, 100, 100);
    click(built, 200, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("trendline");
    expect(d.color).toBe("#000000");
    expect(d.width).toBe(2);
  });
});
