import { describe, expect, it } from "vitest";
import { labelPlacement } from "../lib/chart-plugins/drawing-tools/drawingtext.ts";
import { isDrawingVisibleOn } from "../lib/chart-plugins/drawing-tools/visibility.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

const entry = (d: Partial<DrawingLine> & { type: DrawingLine["type"] }, x1 = 100, y1 = 100, x2 = 300, y2 = 200): ResolvedEntry =>
  ({
    d: { id: "d1", color: "#000000", price: 100, ...d },
    x1,
    y1,
    x2,
    y2,
    state: "selected",
  }) as unknown as ResolvedEntry;

describe("drawing label placement", () => {
  it("puts a trendline label at its right end, following the line", () => {
    const at = labelPlacement(entry({ type: "trendline" }), 800);
    expect(at).toMatchObject({ x: 300, y: 200, angle: expect.closeTo(Math.atan2(100, 200), 5), h: "right", v: "middle" });
    // Drawn right-to-left: the label still sits at the right end.
    const flipped = labelPlacement(entry({ type: "trendline" }, 300, 200, 100, 100), 800);
    expect(flipped).toMatchObject({ x: 300, y: 200, h: "right" });
    expect(flipped!.angle).toBeLessThanOrEqual(Math.PI / 2);
  });

  it("centres rectangle, ellipse and triangle labels", () => {
    expect(labelPlacement(entry({ type: "rectangle" }), 800)).toMatchObject({ x: 200, y: 150, angle: 0, h: "center", v: "middle" });
    expect(labelPlacement(entry({ type: "ellipse" }), 800)).toMatchObject({ x: 200, y: 150, h: "center" });
    // Triangle centroid: apex ((x1+x2)/2, y1), base y2.
    expect(labelPlacement(entry({ type: "triangle" }), 800)).toMatchObject({ x: 200, y: (100 + 2 * 200) / 3 });
  });

  it("puts a horizontal line label at the pane's right edge", () => {
    expect(labelPlacement(entry({ type: "horizontal" }), 800)).toMatchObject({ x: 792, y: 100, angle: 0, h: "right" });
  });

  it("runs a vertical line label up the line near the top", () => {
    expect(labelPlacement(entry({ type: "vertical" }), 800)).toMatchObject({ x: 100, angle: -Math.PI / 2, h: "center" });
  });

  it("rides a channel label on the middle of its upper line", () => {
    expect(labelPlacement(entry({ type: "channel" }), 800)).toMatchObject({ x: 200, y: 150, h: "center" });
  });

  it("honours the drawing's own Text-tab alignment", () => {
    const at = labelPlacement(entry({ type: "trendline", textAlignH: "left", textAlignV: "top" }), 800);
    expect(at).toMatchObject({ h: "left", v: "top" });
  });

  it("places no label for tools without text support", () => {
    expect(labelPlacement(entry({ type: "arrow" }), 800)).toBeNull();
    expect(labelPlacement(entry({ type: "position" }), 800)).toBeNull();
  });
});

describe("drawing visibility ranges", () => {
  const d = (over: Partial<DrawingLine>): DrawingLine =>
    ({ id: "d1", type: "trendline", color: "#000", price: 100, ...over }) as DrawingLine;

  it("shows everywhere with no ranges stored", () => {
    expect(isDrawingVisibleOn(d({}), "67m")).toBe(true);
    expect(isDrawingVisibleOn(d({}), "1M")).toBe(true);
  });

  it("hides a drawing outside its stored minute range", () => {
    const ranged = d({ visibilityRanges: { minutes: [1, 59] } });
    expect(isDrawingVisibleOn(ranged, "45m")).toBe(true);
    expect(isDrawingVisibleOn(ranged, "67m")).toBe(false);
    expect(isDrawingVisibleOn(ranged, "1h")).toBe(true);
  });

  it("applies day and month ranges by the timeframe's own unit", () => {
    const ranged = d({ visibilityRanges: { days: [1, 7], months: [1, 3] } });
    expect(isDrawingVisibleOn(ranged, "7d")).toBe(true);
    expect(isDrawingVisibleOn(ranged, "2d")).toBe(true);
    expect(isDrawingVisibleOn(ranged, "1M")).toBe(true);
    expect(isDrawingVisibleOn(ranged, "6M")).toBe(false);
  });

  it("keeps the timeframe scope ahead of the ranges", () => {
    const scoped = d({ visibility: "tf", createdTf: "15m", visibilityRanges: { minutes: [1, 59] } });
    expect(isDrawingVisibleOn(scoped, "15m")).toBe(true);
    expect(isDrawingVisibleOn(scoped, "5m")).toBe(false);
  });
});
