import { afterEach, describe, expect, it, vi } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import type { VolumeProfileResult } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// A-029 left corners (3 Dec 2026, live verification of part 6): the
// right corners were made handles, but the LEFT corners only moved the
// level — dragging the Long's top-left corner over the owner's overlapping
// Short moved the Short instead of the Long. The de650fe fix made the
// left corners move time + level, on the claim that on TradingView a
// corner square drags both its edge and its level. A-033 (owner's
// real-TradingView video, 3 Dec 2026) measured the truth and proved that
// claim WRONG for positions: TV's left handles are LEVEL-ONLY (the left
// edge stayed exactly x=112 while the target was dragged 1.248→1.072→
// 0.961→1.435), the mid-right handle is time-only, and the right corners
// have no handles at all. So the left corners now carry a null time key
// and only their level key, the entry circle is level-only too, and the
// right-corner candidates are gone. The overlap fix itself is kept: the
// two-pass hit test prefers any handle over every body, and when two
// positions' handles coincide the topmost (last-drawn) one wins, because
// pass 1 scans topmost-first.

function position(
  id: string,
  side: "long" | "short",
  x1: number,
  y1: number,
  x2: number,
  yTarget: number,
  yStop: number,
): ResolvedEntry {
  return {
    d: { id, type: "position", side, color: "#808080" } as DrawingLine,
    x1, y1, x2, y2: y1,
    yTarget, yStop,
    state: "normal",
  };
}

function profile(id: string, left: number, top: number, right: number, bottom: number, pts: { x: number; y: number }[]): ResolvedEntry {
  return {
    d: { id, type: "frvp", color: "#2962ff" } as DrawingLine,
    x1: left, y1: top, x2: right, y2: bottom,
    pts,
    volumeProfile: {
      left, right, top, bottom,
      label: { x: (left + right) / 2, y: (top + bottom) / 2 },
      partialHistory: false,
      result: { kind: "profile" } as unknown as VolumeProfileResult,
    },
    state: "normal",
  };
}

describe("A-029 position left corners: a corner beats an overlapping body", () => {
  // Long: entry y=200, target y=150 (above), stop y=250 (below).
  // Short underneath, drawn first: its body (x 50–350, y 120–280) covers
  // both of the Long's left corners, but no Short handle is within the
  // 8px tolerance of either one.
  const longTop = position("long", "long", 100, 200, 300, 150, 250);
  const shortUnder = position("short", "short", 50, 200, 350, 280, 120);

  it("the Long's target-left corner grabs the Long, not the Short underneath", () => {
    expect(hitTest([shortUnder, longTop], { x: 100, y: 150 })).toEqual({
      id: "long", region: { kind: "point", timeKey: null, priceKey: "targetPrice" },
    });
  });

  it("the Long's stop-left corner grabs the Long, not the Short underneath", () => {
    expect(hitTest([shortUnder, longTop], { x: 100, y: 250 })).toEqual({
      id: "long", region: { kind: "point", timeKey: null, priceKey: "stopPrice" },
    });
  });

  it("the Long's left corners win even when the Short is drawn on top", () => {
    // Handles beat bodies across drawings regardless of draw order —
    // the Short's body cannot swallow the Long's corner either way.
    expect(hitTest([longTop, shortUnder], { x: 100, y: 150 })).toEqual({
      id: "long", region: { kind: "point", timeKey: null, priceKey: "targetPrice" },
    });
    expect(hitTest([longTop, shortUnder], { x: 100, y: 250 })).toEqual({
      id: "long", region: { kind: "point", timeKey: null, priceKey: "stopPrice" },
    });
  });

  it("the Long's left corners grab the Long, not a volume profile underneath", () => {
    const prof = profile("prof", 50, 100, 350, 300, [{ x: 50, y: 100 }, { x: 350, y: 300 }]);
    expect(hitTest([longTop, prof], { x: 100, y: 150 })).toEqual({
      id: "long", region: { kind: "point", timeKey: null, priceKey: "targetPrice" },
    });
    expect(hitTest([longTop, prof], { x: 100, y: 250 })).toEqual({
      id: "long", region: { kind: "point", timeKey: null, priceKey: "stopPrice" },
    });
  });

  it("the Short mirrors the Long: target-left below, stop-left above", () => {
    const shortTop = position("short2", "short", 100, 200, 300, 250, 150);
    const longUnder = position("long2", "long", 50, 200, 350, 120, 280);
    expect(hitTest([longUnder, shortTop], { x: 100, y: 250 })).toEqual({
      id: "short2", region: { kind: "point", timeKey: null, priceKey: "targetPrice" },
    });
    expect(hitTest([longUnder, shortTop], { x: 100, y: 150 })).toEqual({
      id: "short2", region: { kind: "point", timeKey: null, priceKey: "stopPrice" },
    });
  });

  it("the entry handles: circle moves the entry level only, right square moves time2 only", () => {
    expect(hitTest([longTop], { x: 100, y: 200 })).toEqual({
      id: "long", region: { kind: "point", timeKey: null, priceKey: "price" },
    });
    expect(hitTest([longTop], { x: 300, y: 200 })).toEqual({
      id: "long", region: { kind: "point", timeKey: "time2", priceKey: null },
    });
  });

  it("coincident handles resolve to the topmost (last-drawn) position", () => {
    // Both Longs share the same target-left corner pixel (100, 150).
    const a = position("a", "long", 100, 200, 300, 150, 250);
    const b = position("b", "long", 100, 210, 320, 150, 260);
    expect(hitTest([a, b], { x: 100, y: 150 })?.id).toBe("b");
    expect(hitTest([b, a], { x: 100, y: 150 })?.id).toBe("a");
  });
});

// ── Manager drags ────────────────────────────────────────────────────
// Same harness as position-drag.test.ts, but placing a LONG: click at
// (100, 100) → entry 64000, target 64400 (y=60), stop 63600 (y=140),
// time T0+6000, time2 T0+6000+15h. Target-left corner (100, 60),
// stop-left corner (100, 140).

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 66000,
  low: 64000,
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
  manager.setTool("long-position" as unknown as DrawingTool);
  return { manager, container, onAdd, onUpdate };
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

describe("long position left-corner drags (A-029)", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  function place() {
    built = buildManager();
    mouse("mousedown", built.container, 100, 100);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("position");
    expect(d.side).toBe("long");
    expect(d.price).toBe(64000);
    expect(d.time).toBe(T0 + 6000);
    expect(d.stopPrice).toBe(63600);
    expect(d.targetPrice).toBe(64400);
    return d;
  }

  function lastUpdate(): DrawingLine {
    const calls = built!.onUpdate.mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    return calls[calls.length - 1]![0];
  }

  it("target-left drag moves only the target level (the left edge is the fixed start time)", () => {
    place();
    // Target-left corner at (100, 60); drag (+30, −10) → the +30px
    // horizontal component is ignored (level-only handle), +100 price.
    mouse("mousedown", built!.container, 100, 60);
    mouse("mousemove", window, 130, 50);
    mouse("mouseup", window, 130, 50);
    const u = lastUpdate();
    expect(u.time).toBe(T0 + 6000);
    expect(u.targetPrice).toBe(64500);
    expect(u.price).toBe(64000);
    expect(u.stopPrice).toBe(63600);
    expect(u.time2).toBe(T0 + 6000 + 15 * 3600);
  });

  it("stop-left drag moves only the stop level (the left edge is the fixed start time)", () => {
    place();
    // Stop-left corner at (100, 140); drag (+30, +10) → the +30px
    // horizontal component is ignored (level-only handle), −100 price.
    mouse("mousedown", built!.container, 100, 140);
    mouse("mousemove", window, 130, 150);
    mouse("mouseup", window, 130, 150);
    const u = lastUpdate();
    expect(u.time).toBe(T0 + 6000);
    expect(u.stopPrice).toBe(63500);
    expect(u.price).toBe(64000);
    expect(u.targetPrice).toBe(64400);
    expect(u.time2).toBe(T0 + 6000 + 15 * 3600);
  });

  it("target-left drag cannot cross the entry (clamped one tick above it)", () => {
    place();
    // Drag the target-left corner down past the entry: y=105 → 63950.
    mouse("mousedown", built!.container, 100, 60);
    mouse("mousemove", window, 100, 105);
    mouse("mouseup", window, 100, 105);
    const u = lastUpdate();
    expect(u.targetPrice).toBeCloseTo(64000.01, 9);
    expect(u.time).toBe(T0 + 6000);
    expect(u.price).toBe(64000);
    expect(u.stopPrice).toBe(63600);
  });

  it("stop-left drag cannot cross the entry (clamped one tick below it)", () => {
    place();
    // Drag the stop-left corner up past the entry: y=95 → 64050.
    mouse("mousedown", built!.container, 100, 140);
    mouse("mousemove", window, 100, 95);
    mouse("mouseup", window, 100, 95);
    const u = lastUpdate();
    expect(u.stopPrice).toBeCloseTo(63999.99, 9);
    expect(u.time).toBe(T0 + 6000);
    expect(u.price).toBe(64000);
    expect(u.targetPrice).toBe(64400);
  });

  it("dragging the Long's left corner over an overlapping Short moves only the Long", () => {
    const long = place();
    // A Short whose body (x 50–1000, y 40–120) covers the Long's
    // target-left corner (100, 60) with no Short handle within 8px of it:
    // its nearest handles are (50, 80) and (50, 40), ~54px away.
    const short: DrawingLine = {
      id: "short-1",
      type: "position",
      side: "short",
      time: T0 + 3000,
      time2: T0 + 6000 + 15 * 3600,
      price: 64200,
      stopPrice: 64600,
      targetPrice: 63800,
      color: "#808080",
      width: 1,
      lineStyle: "solid",
    };
    built!.manager.setDrawings([long, short]);
    mouse("mousedown", built!.container, 100, 60);
    mouse("mousemove", window, 130, 50);
    mouse("mouseup", window, 130, 50);
    const calls = built!.onUpdate.mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    // Every update is the Long's; the Short was never touched.
    expect(calls.every((c) => c[0].id === long.id)).toBe(true);
    const u = calls[calls.length - 1]![0];
    expect(u.time).toBe(T0 + 6000);
    expect(u.targetPrice).toBe(64500);
  });
});
