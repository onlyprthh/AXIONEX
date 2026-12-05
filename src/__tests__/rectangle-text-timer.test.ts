import { afterEach, describe, expect, it, vi } from "vitest";
import { textBoxes } from "../lib/chart-plugins/drawing-tools/annotationtools.ts";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// Rectangle inline-text timer regression (drawings-recon 04 R4): the
// inline editor used to open on the mousedown that lands on a selected
// rectangle's text area. That mounts a textarea over the label, so the
// second click of a double-click landed on the textarea instead of the
// chart — the dblclick never reached the container and settings did not
// open. Which path ran depended on whether React had flushed the editor
// mount before the second mousedown, so the failure was racy: one verify
// run opened settings on double-click, the next did not. The editor now
// opens on a 300ms timer that a double-click (or any new mousedown)
// cancels. These tests drive the real manager with a mocked chart/series,
// exactly as the pointer events arrive.
//
// The mocks model the real chart-time boundary (see
// profile-drag-commit.test.ts): chart-shifted series times, chart-time
// coordinateToTime.

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 65100,
  low: 64900,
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
  const onEditText = vi.fn((_id: string) => undefined);
  const onRequestSettings = vi.fn((_id: string) => undefined);
  const onSelectionChange = vi.fn((_ids: string[]) => undefined);
  const onToolFinished = vi.fn();
  const onContextMenu = vi.fn();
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
      onToolFinished,
      onContextMenu,
      onSelectionChange,
      onRequestSettings,
      onEditText,
    },
  });
  manager.setTool("rectangle");
  return { manager, container, onAdd, onUpdate, onEditText, onRequestSettings, onSelectionChange, onToolFinished, onContextMenu };
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

/** Draw a rectangle (100,100)→(200,150), feed it back, select it, and
 * register its centred text box — the state the real app is in after a
 * rectangle is drawn and its "+ Add text" placeholder rendered. */
function drawSelectedRectangle(built: ReturnType<typeof buildManager>) {
  mouse("mousedown", built.container, 100, 100);
  mouse("mousemove", window, 200, 150);
  mouse("mouseup", window, 200, 150);
  expect(built.onAdd).toHaveBeenCalledTimes(1);
  const d = built.onAdd.mock.calls[0]![0];
  expect(d.type).toBe("rectangle");
  built.manager.setDrawings([d]);
  built.manager.setTool("none");
  // Centre of the box (150,125) — the "+ Add text" placeholder position.
  textBoxes.set(d.id, { x: 140, y: 120, w: 30, h: 16, fontSize: 12 });
  // First click on the body (outside the text box) selects it.
  mouse("mousedown", built.container, 110, 110);
  mouse("mouseup", window, 110, 110);
  expect(built.onSelectionChange).toHaveBeenCalledWith([d.id]);
  return d;
}

describe("Rectangle inline-text open is deferred past the double-click window", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  let drawingId: string | null = null;
  afterEach(() => {
    vi.useRealTimers();
    built?.manager.destroy();
    built?.container.remove();
    if (drawingId) textBoxes.delete(drawingId);
    built = null;
    drawingId = null;
  });

  it("opens the editor 300ms after a single click on the text area — not on mousedown", () => {
    vi.useFakeTimers();
    built = buildManager();
    drawingId = drawSelectedRectangle(built).id;
    mouse("mousedown", built.container, 150, 125);
    mouse("mouseup", window, 150, 125);
    expect(built.onEditText).not.toHaveBeenCalled();
    vi.advanceTimersByTime(299);
    expect(built.onEditText).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(built.onEditText).toHaveBeenCalledTimes(1);
    expect(built.onEditText).toHaveBeenCalledWith(drawingId);
  });

  it("a double-click on the text area opens settings and never opens the editor", () => {
    vi.useFakeTimers();
    built = buildManager();
    drawingId = drawSelectedRectangle(built).id;
    // Past the post-commit double-click window (H1): a double-click
    // within ~350ms of the placement commit is the placement's own
    // second click, not a settings gesture.
    vi.advanceTimersByTime(400);
    mouse("mousedown", built.container, 150, 125);
    mouse("mouseup", window, 150, 125);
    vi.advanceTimersByTime(100);
    mouse("mousedown", built.container, 150, 125);
    mouse("mouseup", window, 150, 125);
    mouse("dblclick", built.container, 150, 125);
    vi.advanceTimersByTime(1000);
    expect(built.onEditText).not.toHaveBeenCalled();
    expect(built.onRequestSettings).toHaveBeenCalledTimes(1);
    expect(built.onRequestSettings).toHaveBeenCalledWith(drawingId);
  });

  it("a click elsewhere cancels the pending editor open", () => {
    vi.useFakeTimers();
    built = buildManager();
    drawingId = drawSelectedRectangle(built).id;
    mouse("mousedown", built.container, 150, 125);
    mouse("mouseup", window, 150, 125);
    vi.advanceTimersByTime(100);
    // Click empty chart space — deselects, and must not open the editor.
    mouse("mousedown", built.container, 400, 400);
    mouse("mouseup", window, 400, 400);
    vi.advanceTimersByTime(1000);
    expect(built.onEditText).not.toHaveBeenCalled();
  });

  it("a click on a freshly drawn rectangle does not move it (stale placement move)", () => {
    // Drawings-recon 04 R5: the placement's last coalesced mousemove
    // (200,150) survived the commit and endDrag's flushPendingMove
    // applied it to the next drag — a click on the new rectangle shifted
    // it by (+90,+40)px. Placement now clears the pending move on commit.
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    mouse("mousemove", window, 200, 150);
    mouse("mouseup", window, 200, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    built.manager.setDrawings([d]);
    built.manager.setTool("none");
    mouse("mousedown", built.container, 110, 110);
    mouse("mouseup", window, 110, 110);
    expect(built.onUpdate).not.toHaveBeenCalled();
  });
});


describe("secondary click cancels an armed drawing tool",()=>{
  function rightClick(b:ReturnType<typeof buildManager>,x=100,y=100){
    const event=new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:x,clientY:y,button:2});
    b.container.dispatchEvent(event);
    return event;
  }
  it.each(["rectangle","horizontal"] as const)("cancels %s without a placement or menu, then allows normal right-click",tool=>{
    const b=buildManager();
    try{
      b.manager.setTool(tool);
      expect(rightClick(b).defaultPrevented).toBe(true);
      expect(b.onToolFinished).toHaveBeenCalledTimes(1);
      expect(b.onAdd).not.toHaveBeenCalled();
      expect(b.onRequestSettings).not.toHaveBeenCalled();
      expect(b.onContextMenu).not.toHaveBeenCalled();
      expect(rightClick(b).defaultPrevented).toBe(false);
    }finally{b.manager.destroy();b.container.remove();}
  });
  it("cancels an unfinished rectangle without removing existing drawings",()=>{
    const b=buildManager();
    try{
      mouse("mousedown",b.container,100,100);
      mouse("mouseup",window,100,100);
      expect(rightClick(b,150,150).defaultPrevented).toBe(true);
      expect(b.onAdd).not.toHaveBeenCalled();
      expect(b.onToolFinished).toHaveBeenCalledTimes(1);
    }finally{b.manager.destroy();b.container.remove();}
  });
  it("preserves immediate primary-click placement for a horizontal line",()=>{
    const b=buildManager();
    try{
      b.manager.setTool("horizontal");
      b.container.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,cancelable:true,clientX:100,clientY:100,button:0,detail:1}));
      expect(b.onAdd).toHaveBeenCalledTimes(1);
    }finally{b.manager.destroy();b.container.remove();}
  });
  it.each([[100,100],[110,110],[150,125]])("opens the drawing menu on the first right-click on a selected drawing at (%i,%i)", (x,y)=>{
    const b=buildManager();
    try{
      const d=drawSelectedRectangle(b);
      expect(rightClick(b,x,y).defaultPrevented).toBe(true);
      expect(b.onContextMenu).toHaveBeenCalledWith(d.id,x,y);
      // Cancel cleared the selection, hit-testing re-selected it.
      expect(b.onSelectionChange).toHaveBeenLastCalledWith([d.id]);
      expect(b.onRequestSettings).not.toHaveBeenCalled();
      expect(b.onAdd).toHaveBeenCalledTimes(1);
      expect(b.onUpdate).not.toHaveBeenCalled();
    }finally{b.manager.destroy();b.container.remove();}
  });
  it("right-click on empty space with a selection clears it and lets the chart menu open", ()=>{
    const b=buildManager();
    try{
      drawSelectedRectangle(b);
      expect(rightClick(b,500,400).defaultPrevented).toBe(false);
      expect(b.onSelectionChange).toHaveBeenLastCalledWith([]);
      expect(b.onContextMenu).not.toHaveBeenCalled();
      expect(b.onRequestSettings).not.toHaveBeenCalled();
      expect(b.onAdd).toHaveBeenCalledTimes(1);
      expect(b.onUpdate).not.toHaveBeenCalled();
    }finally{b.manager.destroy();b.container.remove();}
  });
});
