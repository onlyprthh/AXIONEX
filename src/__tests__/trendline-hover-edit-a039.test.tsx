// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { DrawingOverlays } from "../pages/trading/ChartPanel.tsx";
import { textBoxes } from "../lib/chart-plugins/drawing-tools/annotationtools.ts";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import { writeTraderPrefs } from "../hooks/useTraderPreferences.ts";
import { getStyleDefaults, pickStyle } from "../pages/trading/drawingStyles.ts";
import { validateStylePatch } from "../pages/trading/drawing-settings-schema.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// A-039 (owner, 3 Dec 2026): every new trendline came pre-labelled "MS",
// and hovering a line showed no edit option at all.
//   (1) Text is per-drawing CONTENT, not style: the owner's saved
//       trendline default held text "MS", and `makeNew` merged saved
//       defaults over the factory drawing — so every new line inherited
//       the label. Content keys must never ride the saved-defaults merge.
//   (2) Hover showed nothing: the floating toolbar was gated on
//       SELECTION only, the manager never reported hover to React, and
//       the line hit tolerance (3px + half width) is too tight to hover
//       a 1px line "near" it. Hovering must surface the toolbar (like
//       TradingView) and double-click must open settings.
//   (3) The standing rule (owner decision 28 Nov 2026): trendline text
//       is settings-Text-tab only — NO inline text editing. The
//       single-click inline editor must not arm for trendlines.

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 65100,
  low: 64900,
  close: 65050,
}));

function buildManager(tool: DrawingTool = "trendline") {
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
  const onHover = vi.fn((_id: string | null) => undefined);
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
      onSelectionChange,
      onRequestSettings,
      onEditText,
      onHover,
    },
  });
  manager.setTool(tool);
  return { manager, container, onAdd, onUpdate, onEditText, onRequestSettings, onSelectionChange, onHover };
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

function click(built: ReturnType<typeof buildManager>, x: number, y: number) {
  mouse("mousedown", built.container, x, y);
  mouse("mouseup", window, x, y);
}

/** A trendline from screen (100,100) to (300,200), as the mocks resolve it. */
function trendlineDrawing(id = "tl1"): DrawingLine {
  return {
    id,
    type: "trendline",
    color: "#000000",
    width: 0.75,
    text: "MS",
    time: T0 + 6000,
    price: 64000,
    time2: T0 + 18000,
    price2: 63000,
    createdTf: "1h",
  } as DrawingLine;
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

describe("A-039 content is not style: saved defaults never carry a label", () => {
  afterEach(() => localStorage.clear());

  it("pickStyle drops the label but keeps the style", () => {
    const style = pickStyle(trendlineDrawing());
    expect(style).not.toHaveProperty("text");
    expect(style.color).toBe("#000000");
    expect(style.width).toBe(0.75);
  });

  it("a legacy stored default carrying 'MS' reads back without the label", () => {
    writeTraderPrefs({
      drawingDefaults: JSON.stringify({
        trendline: { color: "#ff0000", width: 2, text: "MS", fontSize: 20 },
        fibonacci: { fibLevels: [0, 0.5, 1], fibLevelTexts: { "0": "MS", "1": "MS" } },
      }),
    });
    const defaults = getStyleDefaults();
    expect(defaults.trendline).toEqual({ color: "#ff0000", width: 2, fontSize: 20 });
    expect(defaults.fibonacci).toEqual({ fibLevels: [0, 0.5, 1] });
  });

  it("validateStylePatch drops content keys for a stored patch", () => {
    expect(validateStylePatch("trendline", { color: "#ff0000", text: "MS" })).toEqual({ color: "#ff0000" });
    expect(validateStylePatch("fibonacci", { fibLevels: [0, 1], fibLevelTexts: { "0": "x" } })).toEqual({ fibLevels: [0, 1] });
  });
});

describe("A-039 makeNew: a new trendline starts with empty text", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    vi.useRealTimers();
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("a saved default carrying 'MS' does not label the new line — style still inherits", () => {
    built = buildManager("trendline");
    built.manager.setStyleDefaults({ trendline: { color: "#ff0000", width: 2, text: "MS", fontSize: 20 } as Partial<DrawingLine> });
    click(built, 100, 100);
    click(built, 300, 200);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("trendline");
    expect(d.text).toBeFalsy();
    expect(d.color).toBe("#ff0000");
    expect(d.width).toBe(2);
    expect(d.fontSize).toBe(20);
  });

  it("the Text tool still gets its factory 'Text' placeholder", () => {
    built = buildManager("text");
    click(built, 100, 100);
    click(built, 300, 200);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    expect(built.onAdd.mock.calls[0]![0].text).toBe("Text");
  });
});

describe("A-039 hover: a near-hover surfaces the drawing, a click does not grab it", () => {
  it("a point 6px off a 0.75px line misses in pointer mode but hits in hover mode", () => {
    const e: ResolvedEntry = {
      d: { id: "tl1", type: "trendline", color: "#000000", width: 0.75 } as DrawingLine,
      x1: 100, y1: 100, x2: 300, y2: 200,
      state: "normal",
    };
    // Midpoint (200,150) offset 6px along the normal: (197,155).
    expect(hitTest([e], { x: 197, y: 155 })).toBeNull();
    expect(hitTest([e], { x: 197, y: 155 }, 1, true)).toEqual({ id: "tl1", region: { kind: "body" } });
  });

  it("hovering near the line reports it, moving away clears it", async () => {
    const built = buildManager("none");
    try {
      built.manager.setDrawings([trendlineDrawing()]);
      mouse("mousemove", window, 197, 155);
      await nextFrame();
      await nextFrame();
      expect(built.onHover).toHaveBeenCalledWith("tl1");
      mouse("mousemove", window, 700, 500);
      await nextFrame();
      await nextFrame();
      expect(built.onHover).toHaveBeenLastCalledWith(null);
    } finally {
      built.manager.destroy();
      built.container.remove();
    }
  });

  it("double-clicking the line opens its settings", async () => {
    const built = buildManager("none");
    try {
      built.manager.setDrawings([trendlineDrawing()]);
      mouse("dblclick", built.container, 200, 150);
      expect(built.onRequestSettings).toHaveBeenCalledTimes(1);
      expect(built.onRequestSettings).toHaveBeenCalledWith("tl1");
    } finally {
      built.manager.destroy();
      built.container.remove();
    }
  });
});

describe("A-039 inline editing: trendline text is settings-only", () => {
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

  it("single-clicking a selected trendline's label never opens the inline editor", () => {
    vi.useFakeTimers();
    built = buildManager("none");
    const d = trendlineDrawing();
    drawingId = d.id;
    built.manager.setDrawings([d]);
    // The label box, seeded where the renderer draws it (near the line end).
    textBoxes.set(d.id, { x: 280, y: 185, w: 30, h: 16, fontSize: 12 });
    // First click on the line selects it.
    click(built, 200, 150);
    expect(built.onSelectionChange).toHaveBeenCalledWith([d.id]);
    // Second click, on the label itself.
    mouse("mousedown", built.container, 285, 190);
    mouse("mouseup", window, 285, 190);
    vi.advanceTimersByTime(1000);
    expect(built.onEditText).not.toHaveBeenCalled();
  });

  it("single-clicking a selected rectangle's label still opens the inline editor", () => {
    vi.useFakeTimers();
    built = buildManager("rectangle");
    mouse("mousedown", built.container, 100, 100);
    mouse("mousemove", window, 200, 150);
    mouse("mouseup", window, 200, 150);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    drawingId = d.id;
    built.manager.setDrawings([d]);
    built.manager.setTool("none");
    textBoxes.set(d.id, { x: 140, y: 120, w: 30, h: 16, fontSize: 12 });
    click(built, 110, 110);
    expect(built.onSelectionChange).toHaveBeenCalledWith([d.id]);
    mouse("mousedown", built.container, 150, 125);
    mouse("mouseup", window, 150, 125);
    vi.advanceTimersByTime(1000);
    expect(built.onEditText).toHaveBeenCalledTimes(1);
    expect(built.onEditText).toHaveBeenCalledWith(d.id);
  });
});

describe("A-039 double-click opens the trendline settings on the Text tab", () => {
  const noop = () => undefined;
  const base = {
    currentTf: "1h",
    onUpdate: vi.fn(),
    onClone: noop,
    onRemove: noop,
    onOpenSettings: noop,
    onCloseSettings: noop,
  };
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("a tab request for the drawing opens its settings on the Text tab", async () => {
    const trend = trendlineDrawing();
    render(
      <DrawingOverlays
        drawing={trend}
        showSettings
        settingsTabRequest={{ id: trend.id, tab: "text" }}
        {...base}
      />,
    );
    await screen.findByRole("dialog", { name: "Trendline settings" });
    expect(screen.getByRole("tab", { name: "Text" })).toHaveAttribute("aria-selected", "true");
  });

  it("without a tab request the dialog opens on its default Style tab", async () => {
    const trend = trendlineDrawing();
    render(<DrawingOverlays drawing={trend} showSettings {...base} />);
    await screen.findByRole("dialog", { name: "Trendline settings" });
    expect(screen.getByRole("tab", { name: "Style" })).toHaveAttribute("aria-selected", "true");
  });

  it("a tab request for another drawing does not hijack the tab", async () => {
    const trend = trendlineDrawing();
    render(
      <DrawingOverlays
        drawing={trend}
        showSettings
        settingsTabRequest={{ id: "someone-else", tab: "text" }}
        {...base}
      />,
    );
    await screen.findByRole("dialog", { name: "Trendline settings" });
    expect(screen.getByRole("tab", { name: "Style" })).toHaveAttribute("aria-selected", "true");
  });
});
