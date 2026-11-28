import { describe, expect, it } from "vitest";
import { resolveEntry, type ResolveCtx } from "../lib/chart-plugins/drawing-tools/resolve.ts";
import { hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import { fromChartTime } from "../lib/chart-time.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

const T0 = 1_700_000_000;
const ctx = {
  chart: { timeScale: () => ({ timeToCoordinate: (t: number) => (fromChartTime(t) - T0) / 60, width: () => 800 }) },
  series: { priceToCoordinate: (p: number) => p === 0 ? null : 100 - p },
  intervalSec: 60,
  data: [],
} as unknown as ResolveCtx;

describe("drawing anchor index integrity", () => {
  it("does not make a later point draggable as an earlier unresolved point", () => {
    const drawing = { id: "path", type: "path", price: 10, points: [{time:T0,price:10}, {time:T0+60,price:0}, {time:T0+120,price:30}] } as DrawingLine;
    const entry = resolveEntry(drawing, ctx, "selected");
    expect(entry.unresolved).toBe(true);
    expect(hitTest([entry], {x:2,y:70})).toBeNull();
    const restored = resolveEntry({...drawing, points:[{time:T0,price:10},{time:T0+60,price:20},{time:T0+120,price:30}]}, ctx, "selected");
    expect(restored.pts).toHaveLength(3);
    expect(hitTest([restored], {x:2,y:70})?.region).toEqual({kind:"vertex",index:2});
  });
  it("does not shift the control point indices of a double curve", () => {
    const drawing = { id:"curve",type:"doublecurve",price:10,points:[{time:T0,price:10},{time:T0+120,price:30}],controlPoints:[{time:T0+60,price:0},{time:T0+90,price:20}] } as DrawingLine;
    const entry = resolveEntry(drawing,ctx,"selected");
    expect(entry.unresolved).toBe(true);
    expect(hitTest([entry],{x:1.5,y:80})).toBeNull();
  });
});
