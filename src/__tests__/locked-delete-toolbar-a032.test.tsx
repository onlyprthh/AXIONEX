// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DrawingToolbar } from "../pages/chart/DrawingToolbar.tsx";
import { anchorToolbarWithin, type DrawingScreenBounds } from "../pages/chart/drawingToolbarAnchor.ts";
import { DrawingContextMenu, DrawingSettingsDialog } from "../pages/trading/DrawingToolsOverlay.tsx";
import { DrawingOverlays } from "../pages/trading/ChartPanel.tsx";
import { ObjectTreePage } from "../pages/chart/ObjectTreePage.tsx";
import { DrawingToolsManager, resolvedEntryBounds } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// A-032: a LOCKED drawing must survive every delete path (floating
// toolbar trash, Delete key, right-click menu, settings dialog Delete,
// Object Tree trash, bulk remove), and the floating toolbar must anchor
// just above the selected drawing — one instance, clamped in-pane —
// instead of jumping around with the cursor.

const noop = () => {};

const rect: DrawingLine = {
  id: "r1",
  type: "rectangle",
  time: 1000,
  price: 100,
  time2: 2000,
  price2: 90,
  color: "#000000",
  locked: true,
} as DrawingLine;

const trend: DrawingLine = {
  id: "t1",
  type: "trendline",
  time: 1000,
  price: 100,
  time2: 2000,
  price2: 101,
  color: "#2962ff",
} as DrawingLine;

afterEach(() => {
  // Unmount FIRST: Popover menus portal into document.body, so wiping the
  // body before React unmounts leaves it trying to remove nodes that are
  // already gone (NotFoundError). Cleanup removes the portals properly;
  // the body wipe then only clears anything non-React left behind.
  cleanup();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("A-032 floating toolbar trash respects the lock", () => {
  it("disables Remove for a locked drawing and never calls onRemove", () => {
    const onRemove = vi.fn();
    render(<DrawingToolbar drawing={rect} onUpdate={vi.fn()} onClone={noop} onRemove={onRemove} onOpenSettings={noop} />);
    const btn = screen.getByRole("button", { name: "Remove" });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("keeps Remove enabled for an unlocked drawing", () => {
    const onRemove = vi.fn();
    render(<DrawingToolbar drawing={trend} onUpdate={vi.fn()} onClone={noop} onRemove={onRemove} onOpenSettings={noop} />);
    const btn = screen.getByRole("button", { name: "Remove" });
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("removes only the unlocked drawings of a mixed multi-select", () => {
    const onRemoveMany = vi.fn();
    const locked2 = { ...trend, id: "t2", locked: true };
    render(
      <DrawingToolbar
        drawing={trend}
        drawings={[trend, locked2]}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onRemoveMany={onRemoveMany}
        onOpenSettings={noop}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove selected" }));
    expect(onRemoveMany).toHaveBeenCalledTimes(1);
    expect(onRemoveMany).toHaveBeenCalledWith(["t1"]);
  });

  it("disables Remove selected when every selected drawing is locked", () => {
    const onRemoveMany = vi.fn();
    render(
      <DrawingToolbar
        drawing={rect}
        drawings={[rect, { ...rect, id: "r2" }]}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onRemoveMany={onRemoveMany}
        onOpenSettings={noop}
      />,
    );
    const btn = screen.getByRole("button", { name: "Remove selected" });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onRemoveMany).not.toHaveBeenCalled();
  });

  it("still lets a locked drawing be unlocked from the toolbar", () => {
    const onUpdate = vi.fn();
    render(<DrawingToolbar drawing={rect} onUpdate={onUpdate} onClone={noop} onRemove={noop} onOpenSettings={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ id: "r1", locked: false }));
  });
});

describe("A-032 context menu and settings dialog respect the lock", () => {
  it("disables Delete in the right-click menu for a locked drawing", () => {
    const onRemove = vi.fn();
    render(
      <DrawingContextMenu
        drawing={rect}
        x={100}
        y={100}
        onClose={noop}
        onSettings={noop}
        onDuplicate={noop}
        onReorder={noop}
        onToggleLock={noop}
        onRemove={onRemove}
      />,
    );
    const btn = screen.getByRole("button", { name: "Delete" });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onRemove).not.toHaveBeenCalled();
    // Unlock stays available in the same menu.
    expect(screen.getByRole("button", { name: "Unlock" })).not.toBeDisabled();
  });

  it("keeps Delete enabled in the right-click menu for an unlocked drawing", () => {
    const onRemove = vi.fn();
    render(
      <DrawingContextMenu
        drawing={trend}
        x={100}
        y={100}
        onClose={noop}
        onSettings={noop}
        onDuplicate={noop}
        onReorder={noop}
        onToggleLock={noop}
        onRemove={onRemove}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("disables Delete in the settings dialog for a locked drawing", () => {
    // Trendlines and rectangles are "compactLine": their dialog has no
    // Delete button at all — the path is the non-compact case
    // where the button exists and must respect the lock.
    const onRemove = vi.fn();
    const path: DrawingLine = { id: "p1", type: "path", time: 1000, price: 100, color: "#2962ff", locked: true, points: [{ time: 1000, price: 100 }, { time: 2000, price: 101 }] } as DrawingLine;
    render(
      <DrawingSettingsDialog
        drawing={path}
        currentTf="5m"
        onUpdate={vi.fn()}
        onRemove={onRemove}
        onClose={noop}
      />,
    );
    const btn = screen.getByRole("button", { name: "Delete" });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onRemove).not.toHaveBeenCalled();
  });
});

describe("A-032 Object Tree respects the lock", () => {
  function renderTree(drawings: DrawingLine[]) {
    const handlers = { onUpdateDrawing: vi.fn(), onRemoveDrawing: vi.fn(), onSelectDrawing: vi.fn(), onRemoveIndicator: vi.fn() };
    render(
      <ObjectTreePage
        symbol="FX:USDJPY"
        intervalLabel="5m"
        showVolume={false}
        indicators={[]}
        onRemoveIndicator={handlers.onRemoveIndicator}
        drawings={drawings}
        onUpdateDrawing={handlers.onUpdateDrawing}
        onRemoveDrawing={handlers.onRemoveDrawing}
        onSelectDrawing={handlers.onSelectDrawing}
        bar={null}
        intraday={false}
        subDaily={false}
      />,
    );
    return handlers;
  }

  it("disables the per-row trash for a locked drawing", () => {
    const handlers = renderTree([rect, trend]);
    const lockedTrash = screen.getByTitle("Unlock the drawing to remove it");
    const freeTrash = screen.getByTitle("Remove");
    expect(lockedTrash).toBeDisabled();
    expect(freeTrash).not.toBeDisabled();
    fireEvent.click(lockedTrash);
    expect(handlers.onRemoveDrawing).not.toHaveBeenCalled();
    fireEvent.click(freeTrash);
    expect(handlers.onRemoveDrawing).toHaveBeenCalledWith("t1");
  });

  it("Delete all counts and removes only unlocked drawings", () => {
    const handlers = renderTree([rect, trend]);
    fireEvent.click(screen.getByTitle("Manage"));
    fireEvent.click(screen.getByRole("button", { name: "Delete all" }));
    expect(screen.getByRole("button", { name: "Delete 1 drawing?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete 1 drawing?" }));
    expect(handlers.onRemoveDrawing).toHaveBeenCalledTimes(1);
    expect(handlers.onRemoveDrawing).toHaveBeenCalledWith("t1");
  });

  it("disables Delete all when every drawing is locked", () => {
    renderTree([rect]);
    fireEvent.click(screen.getByTitle("Manage"));
    expect(screen.getByRole("button", { name: "Delete all" })).toBeDisabled();
  });
});

describe("A-032 exactly one floating toolbar renders", () => {
  const base = {
    currentTf: "5m",
    onUpdate: vi.fn(),
    onClone: noop,
    onRemove: noop,
    onOpenSettings: noop,
    onCloseSettings: noop,
  };
  it("renders one toolbar for a single selection", () => {
    render(<DrawingOverlays drawing={trend} showSettings={false} {...base} />);
    expect(screen.getAllByRole("toolbar")).toHaveLength(1);
  });
  it("renders one toolbar for a multi-selection, not one per drawing", () => {
    render(<DrawingOverlays drawing={null} drawings={[trend, { ...trend, id: "t2" }]} showSettings={false} {...base} />);
    expect(screen.getAllByRole("toolbar")).toHaveLength(1);
  });
  it("renders no toolbar while the settings dialog is open", async () => {
    render(<DrawingOverlays drawing={trend} showSettings={true} {...base} />);
    expect(screen.queryAllByRole("toolbar")).toHaveLength(0);
    // The dialog itself is lazy-loaded behind PanelBoundary's Suspense.
    expect(await screen.findByRole("dialog", { name: "Trendline settings" })).toBeInTheDocument();
  });
});

describe("A-032 toolbar anchor math", () => {
  const PANE = { w: 800, h: 600 };
  const BAR = { w: 300, h: 38 };
  const anchor = (b: DrawingScreenBounds | null) => anchorToolbarWithin(b, PANE.w, PANE.h, BAR.w, BAR.h);

  it("sits centred just above a mid-pane drawing", () => {
    expect(anchor({ left: 200, top: 300, right: 400, bottom: 400 })).toEqual({ left: 150, top: 254 });
  });
  it("drops below the drawing when there is no room above it", () => {
    expect(anchor({ left: 200, top: 10, right: 400, bottom: 60 })).toEqual({ left: 150, top: 68 });
  });
  it("clamps to the left edge for a drawing at the far left", () => {
    expect(anchor({ left: 0, top: 300, right: 60, bottom: 400 }).left).toBe(8);
  });
  it("clamps to the right edge for a drawing at the far right", () => {
    expect(anchor({ left: 700, top: 300, right: 790, bottom: 400 }).left).toBe(492);
  });
  it("never leaves the pane for a drawing in the bottom-right corner", () => {
    const pos = anchor({ left: 700, top: 550, right: 790, bottom: 590 });
    expect(pos.left).toBe(492);
    expect(pos.top).toBeLessThanOrEqual(600 - 38 - 8);
    expect(pos.top).toBeGreaterThanOrEqual(8);
  });
  it("falls back to the top-right spot with no drawing bounds", () => {
    expect(anchor(null)).toEqual({ left: 492, top: 11 });
  });
  it("pins to the left margin when the bar is wider than the pane", () => {
    expect(anchorToolbarWithin({ left: 10, top: 100, right: 50, bottom: 150 }, 200, 600, 300, 38).left).toBe(8);
  });

  it("anchors the rendered toolbar to the drawing bounds", () => {
    const bounds: DrawingScreenBounds = { left: 200, top: 300, right: 400, bottom: 400 };
    const view = render(
      <DrawingToolbar drawing={trend} anchorBounds={bounds} onUpdate={vi.fn()} onClone={noop} onRemove={noop} onOpenSettings={noop} />,
    );
    const bar = screen.getByRole("toolbar");
    // jsdom has no layout: stand in a pane and a measured bar, then
    // re-render with fresh bounds identity to re-run the layout effect.
    const pane = document.createElement("div");
    Object.defineProperty(pane, "clientWidth", { value: 800 });
    Object.defineProperty(pane, "clientHeight", { value: 600 });
    Object.defineProperty(bar, "offsetParent", { value: pane, configurable: true });
    Object.defineProperty(bar, "offsetWidth", { value: 300, configurable: true });
    Object.defineProperty(bar, "offsetHeight", { value: 38, configurable: true });
    view.rerender(
      <DrawingToolbar drawing={trend} anchorBounds={{ ...bounds }} onUpdate={vi.fn()} onClone={noop} onRemove={noop} onOpenSettings={noop} />,
    );
    expect(bar.style.left).toBe("150px");
    expect(bar.style.top).toBe("254px");
  });
});

describe("A-032 resolved entry bounds", () => {
  const entry = (over: Partial<ResolvedEntry>): ResolvedEntry =>
    ({ d: trend, x1: null, y1: null, x2: null, y2: null, state: "normal", ...over }) as ResolvedEntry;

  it("boxes a rectangle from its anchors", () => {
    expect(resolvedEntryBounds(entry({ x1: 60, y1: 300, x2: 140, y2: 340 }), 800, 600)).toEqual({
      left: 60, top: 300, right: 140, bottom: 340,
    });
  });
  it("uses the drawn segment for an extended trendline", () => {
    expect(
      resolvedEntryBounds(entry({ x1: 60, y1: 100, x2: 140, y2: 200, seg: { x1: 0, y1: 50, x2: 800, y2: 400 } }), 800, 600),
    ).toEqual({ left: 0, top: 50, right: 800, bottom: 400 });
  });
  it("includes position stop/target rows across the anchor range", () => {
    expect(
      resolvedEntryBounds(entry({ x1: 100, y1: 200, x2: 300, y2: 200, yStop: 260, yTarget: 120 }), 800, 600),
    ).toEqual({ left: 100, top: 120, right: 300, bottom: 260 });
  });
  it("includes the volume profile box", () => {
    expect(
      resolvedEntryBounds(
        entry({ x1: 100, y1: 100, x2: 200, y2: 200, volumeProfile: { left: 200, right: 420, top: 120, bottom: 380 } as ResolvedEntry["volumeProfile"] }),
        800, 600,
      ),
    ).toEqual({ left: 100, top: 100, right: 420, bottom: 380 });
  });
  it("intersects a half-off-pane drawing with the pane", () => {
    expect(resolvedEntryBounds(entry({ x1: 700, y1: 300, x2: 900, y2: 400 }), 800, 600)).toEqual({
      left: 700, top: 300, right: 800, bottom: 400,
    });
  });
  it("returns null for a drawing entirely off-pane or with no geometry", () => {
    expect(resolvedEntryBounds(entry({ x1: 900, y1: 300, x2: 1000, y2: 400 }), 800, 600)).toBeNull();
    expect(resolvedEntryBounds(entry({}), 800, 600)).toBeNull();
  });
});

// ── Manager level: Delete key + screen bounds ──────────────────────────
// Lean copy of the drawing-drag-perf mock chart: real manager, fake chart.

const T0 = 1_700_000_000;
const bars = Array.from({ length: 200 }, (_, i) => ({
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
  Object.defineProperty(container, "clientHeight", { value: 600, configurable: true });
  let primitive: DrawingsPrimitive | null = null;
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
    attachPrimitive: (p: DrawingsPrimitive) => {
      if (p instanceof DrawingsPrimitive) primitive = p;
      p.attached({ chart, series, requestUpdate: () => undefined } as never);
    },
    subscribeDataChanged: () => undefined,
    unsubscribeDataChanged: () => undefined,
  };
  const onRemoveMany = vi.fn();
  const onRemove = vi.fn();
  const manager = new DrawingToolsManager({
    chart: chart as never,
    series: series as never,
    container,
    intervalSec: 3600,
    timeframe: "1h",
    callbacks: {
      onAdd: () => undefined,
      onUpdate: () => undefined,
      onRemove,
      onRemoveMany,
      onToolFinished: () => undefined,
    },
  });
  return { manager, container, onRemove, onRemoveMany, primitive };
}

describe("A-032 Delete key respects the lock (manager)", () => {
  it("deletes only the unlocked drawing of a mixed selection", () => {
    const { manager, onRemoveMany, onRemove } = buildManager();
    // In mock-chart pixels: locked (60,300)-(140,340), free (200,300)-(280,340).
    const inRange = (id: string, x1: number, locked = false): DrawingLine => ({
      id, type: "rectangle",
      time: T0 + x1 * 60, price: 65000 - 300 * 10,
      time2: T0 + (x1 + 80) * 60, price2: 65000 - 340 * 10,
      color: "#000000", locked,
    }) as DrawingLine;
    manager.setDrawings([inRange("r1", 60, true), inRange("r2", 200)]);
    manager.setSelection(["r1", "r2"]);
    manager.focusForCommands();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    expect(onRemoveMany).toHaveBeenCalledTimes(1);
    expect(onRemoveMany).toHaveBeenCalledWith(["r2"]);
    expect(onRemove).not.toHaveBeenCalled();
    // The locked drawing is still on the chart (resolvable bounds);
    // the unlocked one is gone.
    expect(manager.drawingScreenBounds(["r1"])).toEqual({ left: 60, top: 300, right: 140, bottom: 340 });
    expect(manager.drawingScreenBounds(["r2"])).toBeNull();
    manager.destroy();
  });

  it("does nothing when the whole selection is locked", () => {
    const { manager, onRemoveMany, onRemove } = buildManager();
    manager.setDrawings([{ ...trend, id: "t1", locked: true }]);
    manager.setSelection(["t1"]);
    manager.focusForCommands();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    expect(onRemoveMany).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
    manager.destroy();
  });
});

describe("A-032 manager screen bounds", () => {
  it("boxes the selected rectangle in pane pixels", () => {
    const { manager } = buildManager();
    // time T0 + x*60, price 65000 - y*10: rect (60,300)-(140,340).
    const r: DrawingLine = {
      id: "r1", type: "rectangle",
      time: T0 + 60 * 60, price: 65000 - 300 * 10,
      time2: T0 + 140 * 60, price2: 65000 - 340 * 10,
      color: "#000000",
    } as DrawingLine;
    manager.setDrawings([r]);
    expect(manager.drawingScreenBounds(["r1"])).toEqual({ left: 60, top: 300, right: 140, bottom: 340 });
    expect(manager.drawingScreenBounds(["nope"])).toBeNull();
    expect(manager.drawingScreenBounds([])).toBeNull();
    manager.destroy();
  });
});
