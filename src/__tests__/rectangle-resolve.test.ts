import { describe, expect, it } from "vitest";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import { resolveEntry, type ResolveCtx } from "../lib/chart-plugins/drawing-tools/resolve.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// Rectangle Extend (rectangle recon): the box stretches to the pane edges
// at resolve time, so rendering, hit-testing and handles all follow the
// visible corners while the stored anchors stay put. The mocks model the
// real chart-time boundary — the series holds chart-shifted bar times and
// coordinateToTime returns chart time — so the test passes in any timezone
// (a mock returning raw UTC passes under TZ=UTC and fails by exactly the
// local offset elsewhere).

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 65000,
  high: 65100,
  low: 64900,
  close: 65050,
}));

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

const rect = (over: Partial<DrawingLine> = {}): DrawingLine =>
  ({
    id: "r1",
    type: "rectangle",
    time: T0 + 6000,
    price: 64000,
    time2: T0 + 12000,
    price2: 63500,
    color: "#9c27b0",
    ...over,
  }) as DrawingLine;

describe("rectangle Extend resolves the box to the pane edges", () => {
  it("leaves the anchors alone with no Extend set", () => {
    const e = resolveEntry(rect(), ctx(), "normal");
    expect(e.x1).toBe(100);
    expect(e.x2).toBe(200);
  });

  it("stretches the left edge to 0 on Extend left", () => {
    const e = resolveEntry(rect({ extendLeft: true }), ctx(), "normal");
    expect(e.x1).toBe(0);
    expect(e.x2).toBe(200);
  });

  it("stretches the right edge to the pane width on Extend right", () => {
    const e = resolveEntry(rect({ extendRight: true }), ctx(), "normal");
    expect(e.x1).toBe(100);
    expect(e.x2).toBe(800);
  });

  it("stretches both edges when both extends are set", () => {
    const e = resolveEntry(rect({ extendLeft: true, extendRight: true }), ctx(), "normal");
    expect(e.x1).toBe(0);
    expect(e.x2).toBe(800);
  });

  it("extends by drawn orientation, not anchor order", () => {
    // Drawn right-to-left: anchor 1 is the right edge, anchor 2 the left.
    const flipped = rect({ time: T0 + 12000, time2: T0 + 6000 });
    const left = resolveEntry(flipped, ctx(), "normal");
    expect(left.x1).toBe(200);
    expect(left.x2).toBe(100);
    const extLeft = resolveEntry({ ...flipped, extendLeft: true }, ctx(), "normal");
    expect(extLeft.x1).toBe(200);
    expect(extLeft.x2).toBe(0);
    const extRight = resolveEntry({ ...flipped, extendRight: true }, ctx(), "normal");
    expect(extRight.x1).toBe(800);
    expect(extRight.x2).toBe(100);
  });

  it("does not move the stored anchors", () => {
    const d = rect({ extendLeft: true, extendRight: true });
    resolveEntry(d, ctx(), "normal");
    expect(d.time).toBe(T0 + 6000);
    expect(d.time2).toBe(T0 + 12000);
  });
});
