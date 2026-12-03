// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { DrawingToolbar } from "../pages/chart/DrawingToolbar.tsx";
import {
  anchorToolbarWithin,
  clampToolbarPosition,
  parseToolbarPosition,
  serializeToolbarPosition,
  type DrawingScreenBounds,
  type ToolbarPosition,
} from "../pages/chart/drawingToolbarAnchor.ts";
import { DEFAULT_CHART_PREFS, getChartPreferencesFromStorage, updateChartPreferences } from "../hooks/useChartPreferences.ts";
import { setMemoryTraderPrefs } from "../hooks/useTraderPreferences.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// A-038: the floating toolbar must move freely by its grip and stay
// where the owner put it — a saved (dragged) position wins over the
// A-032 anchor across selection changes and remounts, and is stored in
// the chart_preferences row; a user who never dragged it still gets the
// anchored default near the drawing, clamped inside the pane.

const noop = () => {};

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
  document.body.innerHTML = "";
  localStorage.removeItem("trader_prefs");
  setMemoryTraderPrefs(null);
  vi.restoreAllMocks();
});

/** jsdom has no PointerEvent constructor, so fire pointer events as
 * MouseEvents typed "pointerdown" etc. — React reads the type, and
 * clientX/clientY/pointerId ride on the native event. */
function firePointer(
  el: HTMLElement,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: { pointerId: number; clientX: number; clientY: number },
) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.clientX, clientY: init.clientY });
  Object.defineProperty(event, "pointerId", { value: init.pointerId });
  // Raw dispatch is not wrapped in act() (unlike fireEvent), so flush
  // React's state updates synchronously here.
  act(() => {
    el.dispatchEvent(event);
  });
}

/** jsdom has no layout: stand the bar in a fake pane, then re-render with
 * fresh prop identity to re-run the layout effect (as in A-032). */
function standInPane(bar: HTMLElement, paneW = 800, paneH = 600, barW = 300, barH = 38) {
  const pane = document.createElement("div");
  Object.defineProperty(pane, "clientWidth", { value: paneW });
  Object.defineProperty(pane, "clientHeight", { value: paneH });
  Object.defineProperty(bar, "offsetParent", { value: pane, configurable: true });
  Object.defineProperty(bar, "offsetWidth", { value: barW, configurable: true });
  Object.defineProperty(bar, "offsetHeight", { value: barH, configurable: true });
}

describe("A-038 toolbar position storage", () => {
  it("parses a stored position and rejects malformed values", () => {
    expect(parseToolbarPosition(undefined)).toBeNull();
    expect(parseToolbarPosition("")).toBeNull();
    expect(parseToolbarPosition('{"left":120,"top":60}')).toEqual({ left: 120, top: 60 });
    expect(parseToolbarPosition("not json")).toBeNull();
    expect(parseToolbarPosition("{}")).toBeNull();
    expect(parseToolbarPosition('{"left":120}')).toBeNull();
    expect(parseToolbarPosition('{"left":"120","top":60}')).toBeNull();
    expect(parseToolbarPosition('{"left":1e999,"top":60}')).toBeNull();
    expect(parseToolbarPosition("[120,60]")).toBeNull();
  });

  it("round-trips through serialize/parse, in whole pixels", () => {
    const pos: ToolbarPosition = { left: 120.6, top: 59.4 };
    expect(parseToolbarPosition(serializeToolbarPosition(pos))).toEqual({ left: 121, top: 59 });
  });

  it("clamps an explicit position inside the pane", () => {
    expect(clampToolbarPosition({ left: 100, top: 100 }, 800, 600, 300, 38)).toEqual({ left: 100, top: 100 });
    expect(clampToolbarPosition({ left: -50, top: -20 }, 800, 600, 300, 38)).toEqual({ left: 8, top: 8 });
    expect(clampToolbarPosition({ left: 900, top: 700 }, 800, 600, 300, 38)).toEqual({ left: 492, top: 554 });
    // A bar wider than the pane pins to the left margin, never off-screen.
    expect(clampToolbarPosition({ left: 400, top: 100 }, 200, 600, 300, 38)).toEqual({ left: 8, top: 100 });
  });

  it("defaults to no saved position and round-trips through the prefs row", () => {
    expect(DEFAULT_CHART_PREFS.drawingToolbarPosition).toBe("");
    expect(parseToolbarPosition(DEFAULT_CHART_PREFS.drawingToolbarPosition)).toBeNull();
    const before = getChartPreferencesFromStorage().drawingToolbarPosition;
    try {
      const written = serializeToolbarPosition({ left: 120, top: 60 });
      updateChartPreferences({ drawingToolbarPosition: written });
      expect(getChartPreferencesFromStorage().drawingToolbarPosition).toBe(written);
      expect(parseToolbarPosition(getChartPreferencesFromStorage().drawingToolbarPosition)).toEqual({ left: 120, top: 60 });
    } finally {
      updateChartPreferences({ drawingToolbarPosition: before });
    }
  });
});

describe("A-038 saved position wins over the anchor", () => {
  const bounds: DrawingScreenBounds = { left: 200, top: 300, right: 400, bottom: 400 };

  it("anchors near the drawing when there is no saved position", () => {
    const view = render(
      <DrawingToolbar drawing={trend} anchorBounds={bounds} onUpdate={vi.fn()} onClone={noop} onRemove={noop} onOpenSettings={noop} />,
    );
    const bar = screen.getByRole("toolbar");
    standInPane(bar);
    view.rerender(
      <DrawingToolbar drawing={trend} anchorBounds={{ ...bounds }} onUpdate={vi.fn()} onClone={noop} onRemove={noop} onOpenSettings={noop} />,
    );
    expect(bar.style.left).toBe("150px");
    expect(bar.style.top).toBe("254px");
    expect(anchorToolbarWithin(bounds, 800, 600, 300, 38)).toEqual({ left: 150, top: 254 });
  });

  it("restores a saved position on mount instead of anchoring", () => {
    const view = render(
      <DrawingToolbar
        drawing={trend}
        anchorBounds={bounds}
        savedPosition={{ left: 400, top: 100 }}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    const bar = screen.getByRole("toolbar");
    standInPane(bar);
    view.rerender(
      <DrawingToolbar
        drawing={trend}
        anchorBounds={{ ...bounds }}
        savedPosition={{ left: 400, top: 100 }}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    expect(bar.style.left).toBe("400px");
    expect(bar.style.top).toBe("100px");
  });

  it("keeps the saved position when the selection (and anchor) changes", () => {
    const other: DrawingScreenBounds = { left: 50, top: 50, right: 90, bottom: 90 };
    const view = render(
      <DrawingToolbar
        drawing={trend}
        anchorBounds={bounds}
        savedPosition={{ left: 400, top: 100 }}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    const bar = screen.getByRole("toolbar");
    standInPane(bar);
    view.rerender(
      <DrawingToolbar
        drawing={trend}
        anchorBounds={{ ...bounds }}
        savedPosition={{ left: 400, top: 100 }}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    expect(bar.style.left).toBe("400px");
    // The drawing moves elsewhere — the bar must not follow it.
    view.rerender(
      <DrawingToolbar
        drawing={trend}
        anchorBounds={{ ...other }}
        savedPosition={{ left: 400, top: 100 }}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    expect(bar.style.left).toBe("400px");
    expect(bar.style.top).toBe("100px");
  });

  it("clamps a saved position that no longer fits the pane", () => {
    const view = render(
      <DrawingToolbar
        drawing={trend}
        anchorBounds={bounds}
        savedPosition={{ left: 900, top: 700 }}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    const bar = screen.getByRole("toolbar");
    standInPane(bar);
    view.rerender(
      <DrawingToolbar
        drawing={trend}
        anchorBounds={{ ...bounds }}
        savedPosition={{ left: 900, top: 700 }}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    expect(bar.style.left).toBe("492px");
    expect(bar.style.top).toBe("554px");
  });
});

describe("A-038 dragging the grip", () => {
  const bounds: DrawingScreenBounds = { left: 200, top: 300, right: 400, bottom: 400 };

  function renderDraggable(onPositionChange = vi.fn()) {
    const view = render(
      <DrawingToolbar
        drawing={trend}
        anchorBounds={bounds}
        savedPosition={{ left: 100, top: 100 }}
        onPositionChange={onPositionChange}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    const bar = screen.getByRole("toolbar");
    standInPane(bar);
    view.rerender(
      <DrawingToolbar
        drawing={trend}
        anchorBounds={{ ...bounds }}
        savedPosition={{ left: 100, top: 100 }}
        onPositionChange={onPositionChange}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    expect(bar.style.left).toBe("100px");
    expect(bar.style.top).toBe("100px");
    return { view, bar, grip: screen.getByTitle("Drag to move toolbar"), onPositionChange };
  }

  it("shows a discoverable drag grip", () => {
    const { grip } = renderDraggable();
    expect(grip).toBeTruthy();
    expect(grip.className).toContain("cursor-grab");
  });

  it("moves the bar with the pointer and commits once on release", () => {
    const { bar, grip, onPositionChange } = renderDraggable();
    firePointer(grip, "pointerdown", { pointerId: 1, clientX: 110, clientY: 115 });
    firePointer(grip, "pointermove", { pointerId: 1, clientX: 160, clientY: 145 });
    expect(bar.style.left).toBe("150px");
    expect(bar.style.top).toBe("130px");
    expect(onPositionChange).not.toHaveBeenCalled();
    firePointer(grip, "pointerup", { pointerId: 1, clientX: 160, clientY: 145 });
    expect(onPositionChange).toHaveBeenCalledTimes(1);
    expect(onPositionChange).toHaveBeenCalledWith({ left: 150, top: 130 });
  });

  it("clamps the drag inside the pane", () => {
    const { bar, grip, onPositionChange } = renderDraggable();
    firePointer(grip, "pointerdown", { pointerId: 1, clientX: 110, clientY: 115 });
    firePointer(grip, "pointermove", { pointerId: 1, clientX: 2000, clientY: 145 });
    expect(bar.style.left).toBe("492px");
    expect(bar.style.top).toBe("130px");
    firePointer(grip, "pointerup", { pointerId: 1, clientX: 2000, clientY: 145 });
    expect(onPositionChange).toHaveBeenCalledWith({ left: 492, top: 130 });
  });

  it("does not commit when the grip is clicked without moving", () => {
    const { grip, onPositionChange } = renderDraggable();
    firePointer(grip, "pointerdown", { pointerId: 1, clientX: 110, clientY: 115 });
    firePointer(grip, "pointerup", { pointerId: 1, clientX: 110, clientY: 115 });
    expect(onPositionChange).not.toHaveBeenCalled();
  });

  it("ignores pointer moves from another pointer", () => {
    const { bar, grip, onPositionChange } = renderDraggable();
    firePointer(grip, "pointerdown", { pointerId: 1, clientX: 110, clientY: 115 });
    firePointer(grip, "pointermove", { pointerId: 2, clientX: 500, clientY: 500 });
    expect(bar.style.left).toBe("100px");
    expect(bar.style.top).toBe("100px");
    firePointer(grip, "pointerup", { pointerId: 1, clientX: 110, clientY: 115 });
    expect(onPositionChange).not.toHaveBeenCalled();
  });
});
