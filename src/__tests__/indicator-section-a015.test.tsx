import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// Volume profiles as independent drawings (A-015): two Fixed Range Volume
// Profiles (and an Anchored one beside them) coexist as separate drawings
// on the same chart, and removing one leaves the others untouched —
// exactly like any other drawing tool. Harness mirrors
// arrow-interaction.test.ts: the series holds chart-shifted bar times.

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 65100,
  low: 64900,
  close: 65050,
}));

function buildManager(tool: DrawingTool) {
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
  const onRemove = vi.fn((_id: string) => undefined);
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
    },
  });
  manager.setTool(tool);
  return { manager, container, onAdd, onUpdate, onRemove };
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

function click(built: ReturnType<typeof buildManager>, x: number, y: number) {
  mouse("mousedown", built.container, x, y);
  mouse("mouseup", window, x, y);
}

describe("volume profiles as independent drawings", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("two Fixed Range Volume Profiles coexist, and deleting one leaves the other", () => {
    built = buildManager("frvp");
    // First range.
    click(built, 100, 100);
    click(built, 300, 200);
    // The tool disarms after a commit, like every drawing tool: re-arm it.
    built.manager.setTool("frvp");
    // Second range, elsewhere on the chart.
    click(built, 400, 100);
    click(built, 600, 200);
    expect(built.onAdd).toHaveBeenCalledTimes(2);
    const [first, second] = built.onAdd.mock.calls.map(([d]) => d);
    expect(first!.type).toBe("frvp");
    expect(second!.type).toBe("frvp");
    expect(first!.id).not.toBe(second!.id);

    // An Anchored Volume Profile beside them is a third independent drawing.
    built.manager.setTool("avp");
    click(built, 200, 300);
    expect(built.onAdd).toHaveBeenCalledTimes(3);
    const third = built.onAdd.mock.calls[2]![0];
    expect(third!.type).toBe("avp");
    expect(third!.id).not.toBe(first!.id);
    expect(third!.id).not.toBe(second!.id);

    // Deleting the first profile removes only it.
    built.manager.setSelection([first!.id]);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }));
    expect(built.onRemove).toHaveBeenCalledTimes(1);
    expect(built.onRemove).toHaveBeenCalledWith(first!.id);

    // The other two are still on the chart: deleting the second works too.
    built.manager.setSelection([second!.id]);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }));
    expect(built.onRemove).toHaveBeenCalledTimes(2);
    expect(built.onRemove).toHaveBeenCalledWith(second!.id);
  });
});
