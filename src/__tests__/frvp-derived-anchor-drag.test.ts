import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";

// FRVP anchor drag with a computed profile: the visible handles sit at
// the DERIVED hi/lo corners (resolveDrawing re-prices the anchors from
// the profile), not at the stored anchor prices. Dragging the hi-corner
// handle must move the first stored anchor (time AND price) and leave
// the second anchor untouched — never degrade to a time-only body drag.
// Regression test for the verify-frvp-recon anchor-drag check, which
// is timing-sensitive in the browser (the demo's live tick stream moves
// the profile hi, so the hardcoded handle pixel can drift a few px).

const T0 = 1_700_000_000;
// Bars with volume and a rising high, so the profile hi (derived first
// point) differs from the stored anchor price.
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 64000 + i * 10,
  high: 64100 + i * 10,
  low: 63900 + i * 10,
  close: 64050 + i * 10,
  volume: 100 + i,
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
  // The profile's volume comes from the separate volume (histogram) series.
  const volumeSeries = {
    data: () => bars.map((b) => ({ time: b.time, value: 100 })),
    subscribeDataChanged: () => undefined,
    unsubscribeDataChanged: () => undefined,
  };
  manager.setVolumeSeries(volumeSeries as never);
  return { manager, container, onAdd, onUpdate };
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

describe("FRVP derived-anchor drag", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("drags the derived hi-corner handle as a vertex, moving time and price of the first anchor only", () => {
    built = buildManager();
    const px = (x: number, y: number) => ({ time: T0 + x * 60, price: 65000 - y * 10 });
    const frvp: DrawingLine = {
      id: "fr-1",
      type: "frvp",
      ...px(100, 100),
      time2: px(200, 150).time,
      price2: px(200, 150).price,
      points: [px(100, 100), px(200, 150)],
      color: "#2962ff",
    } as DrawingLine;
    built.manager.setDrawings([frvp]);
    const prim = (built.manager as unknown as { primitive: { resolveEntries: () => ResolvedEntry[] } }).primitive;
    const entries = prim.resolveEntries();
    const e = entries.find((en) => en.d.id === "fr-1")!;
    // The profile hi (64130) re-prices the first point: the handle is at
    // y=87, not at the stored anchor's y=100.
    expect(e.pts![0]).toEqual({ x: 100, y: 87 });
    expect(e.pts![1]).toEqual({ x: 200, y: 109 });
    const handle = e.pts![0]!;
    expect(hitTest(entries, { x: handle.x, y: handle.y })).toEqual({ id: "fr-1", region: { kind: "vertex", index: 0 } });
    // The stored anchor pixel is no longer a handle — it is inside the box.
    expect(hitTest(entries, { x: 100, y: 100 })).toEqual({ id: "fr-1", region: { kind: "body" } });
    mouse("mousedown", built.container, handle.x, handle.y);
    mouse("mousemove", window, handle.x + 30, handle.y + 30);
    mouse("mouseup", window, handle.x + 30, handle.y + 30);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const u = built.onUpdate.mock.calls[0]![0];
    // Dragged +30px right and +30px down from the handle at (100, 87):
    // time +1800s, price at y=117; second anchor untouched.
    expect(u.points![0]).toEqual(px(130, 117));
    expect(u.points![1]).toEqual(px(200, 150));
  });
});
