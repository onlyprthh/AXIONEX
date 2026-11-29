import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { editingText, inlineTextDrafts, textBoxes } from "../lib/chart-plugins/drawing-tools/annotationtools.ts";
import { horizontalTextGap, labelPlacement, renderDrawingLabel, rememberTrendlineTextClick, trendlineTextClicks, trendlineTextGap, rememberRectangleTextClick, rectangleTextClicks } from "../lib/chart-plugins/drawing-tools/drawingtext.ts";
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
    expect(at).toMatchObject({ x: 100, y: 100, h: "left", v: "top" });
    expect(labelPlacement(entry({ type: "trendline", textAlignH: "center", textAlignV: "middle" }), 800)).toMatchObject({ x: 200, y: 150 });
  });

  it("positions rectangle top and bottom labels outside the box, keeping middle inside", () => {
    // Defaults (Inside, Center) stay at the box centre.
    expect(labelPlacement(entry({ type: "rectangle" }), 800)).toMatchObject({ x: 200, y: 150, h: "center", v: "middle" });
    // Top + Left: inset 4px from the top-left corner.
    expect(labelPlacement(entry({ type: "rectangle", textAlignH: "left", textAlignV: "top" }), 800)).toMatchObject({
      x: 104,
      y: 95.5,
      h: "left",
      v: "top",
    });
    // Bottom + Right: inset 4px from the bottom-right corner.
    expect(labelPlacement(entry({ type: "rectangle", textAlignH: "right", textAlignV: "bottom" }), 800)).toMatchObject({
      x: 296,
      y: 204.5,
      h: "right",
      v: "bottom",
    });
    // Drawn right-to-left: the edges are still the drawn box's edges.
    expect(labelPlacement(entry({ type: "rectangle", textAlignH: "left", textAlignV: "top" }, 300, 200, 100, 100), 800)).toMatchObject({
      x: 104,
      y: 95.5,
    });
  });

  it("puts an arrow label at the segment midpoint, angled with the line, Top + Center by default", () => {
    // TradingView's Arrow help-page Text screenshot: the text sits along
    // the line near its middle, angled with it, Top + Center.
    const at = labelPlacement(entry({ type: "arrow" }), 800);
    expect(at).toMatchObject({ x: 200, y: 150, angle: expect.closeTo(Math.atan2(100, 200), 5), h: "center", v: "top" });
    // Drawn right-to-left: the midpoint is still the segment midpoint.
    const flipped = labelPlacement(entry({ type: "arrow" }, 300, 200, 100, 100), 800);
    expect(flipped).toMatchObject({ x: 200, y: 150, h: "center", v: "top" });
    expect(flipped!.angle).toBeLessThanOrEqual(Math.PI / 2);
  });

  it("honours an arrow's own Text-tab alignment", () => {
    const at = labelPlacement(entry({ type: "arrow", textAlignH: "left", textAlignV: "bottom" }), 800);
    expect(at).toMatchObject({ h: "left", v: "bottom" });
  });

  it("anchors an extended arrow's label to the drawn segment's midpoint, clamped to the pane", () => {
    const e = entry({ type: "arrow", extendRight: true }, 100, 100, 300, 200) as ResolvedEntry;
    (e as unknown as { seg: { x1: number; y1: number; x2: number; y2: number } }).seg = { x1: 100, y1: 100, x2: 800, y2: 200 };
    expect(labelPlacement(e, 800)).toMatchObject({ x: 450, y: 150 });
    // A segment running far past the pane: the midpoint clamps to the pane.
    (e as unknown as { seg: { x1: number; y1: number; x2: number; y2: number } }).seg = { x1: 100, y1: 100, x2: 2000, y2: 200 };
    const at = labelPlacement(e, 800);
    expect(at).toMatchObject({ x: 792 });
    expect(at!.y).toBeCloseTo(136.4, 1);
  });

  it("places no label for tools without text support", () => {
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

  it("hides disabled timeframe families while retaining their stored ranges", () => {
    const scoped = d({ visibilityRanges: { hoursOn: false, hours: [1, 4], minutes: [1, 59] } });
    expect(isDrawingVisibleOn(scoped, "1h")).toBe(false);
    expect(isDrawingVisibleOn(scoped, "15m")).toBe(true);
    expect(isDrawingVisibleOn({ ...scoped, visibilityRanges: { ...scoped.visibilityRanges, hoursOn: true } }, "4h")).toBe(true);
    expect(isDrawingVisibleOn({ ...scoped, visibilityRanges: { ...scoped.visibilityRanges, hoursOn: true } }, "6h")).toBe(false);
  });

  it("keeps the timeframe scope ahead of the ranges", () => {
    const scoped = d({ visibility: "tf", createdTf: "15m", visibilityRanges: { minutes: [1, 59] } });
    expect(isDrawingVisibleOn(scoped, "15m")).toBe(true);
    expect(isDrawingVisibleOn(scoped, "5m")).toBe(false);
  });
});

describe("trendline label anchoring (T4/T5)", () => {
  it("anchors the label to the extended segment, clamped to the pane", () => {
    const e = entry({ type: "trendline", extendRight: true }, 100, 100, 300, 200) as ResolvedEntry;
    (e as unknown as { seg: { x1: number; y1: number; x2: number; y2: number } }).seg = { x1: 100, y1: 100, x2: 800, y2: 200 };
    const at = labelPlacement(e, 800);
    expect(at).toMatchObject({ x: 792 });
  });
});

describe("inline text placeholder — rectangle, arrow and trendline", () => {
  function mockScope() {
    const fillText = vi.fn();
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText,
      measureText: () => ({ width: 10 }) as TextMetrics,
    } as unknown as CanvasRenderingContext2D;
    const scope = {
      context: ctx,
      horizontalPixelRatio: 1,
      verticalPixelRatio: 1,
      mediaSize: { width: 800, height: 600 },
    } as unknown as BitmapCoordinatesRenderingScope;
    return { fillText, scope };
  }

  beforeEach(() => { textBoxes.clear(); trendlineTextClicks.clear(); rectangleTextClicks.clear(); editingText.clear(); inlineTextDrafts.clear(); });

  it("shows '+ Add text' for a selected rectangle without text", () => {
    const { fillText, scope } = mockScope();
    renderDrawingLabel(scope, entry({ type: "rectangle" }));
    expect(fillText).toHaveBeenCalledWith(expect.stringContaining("+ Add text"), expect.any(Number), expect.any(Number));
    // The placeholder registers the click box that opens the inline editor.
    expect(textBoxes.has("d1")).toBe(true);
  });

  it("positions rectangle placeholders by click, follows resize and keeps the selected colour", () => {
    const { scope, fillText } = mockScope();
    const e = entry({ type: "rectangle", textColor: "#aabbcc80", textAlignH: "right", textAlignV: "top" });
    for (const point of [{ x: 130, y: 120 }, { x: 270, y: 180 }]) {
      rememberRectangleTextClick(e, point);
      renderDrawingLabel(scope, e);
      const box = textBoxes.get("d1")!;
      expect(box.x + box.w / 2).toBeCloseTo(point.x);
      expect(box.y + box.h / 2).toBeCloseTo(point.y);
      expect(scope.context.fillStyle).toBe("#aabbcc80");
      expect(fillText).toHaveBeenCalledWith("+ Add text", expect.any(Number), expect.any(Number));
    }
    renderDrawingLabel(scope, { ...e, x1: 300, y1: 200, x2: 100, y2: 100 });
    expect(textBoxes.get("d1")!.x + textBoxes.get("d1")!.w / 2).toBeCloseTo(270);
    renderDrawingLabel(scope, { ...e, x2: 500, y2: 300 });
    const resized = textBoxes.get("d1")!;
    expect(resized.x + resized.w / 2).toBeCloseTo(440);
    expect(resized.y + resized.h / 2).toBeCloseTo(260);
    renderDrawingLabel(scope, { ...e, state: "hovered" });
    expect(textBoxes.has("d1")).toBe(false);
    renderDrawingLabel(scope, { ...e, d: { ...e.d, text: "QM" } });
    const saved = textBoxes.get("d1")!;
    expect(saved.y + saved.h).toBeLessThan(100);
  });

  it("places the complete rectangle text box outside the top and bottom borders", () => {
    const { scope } = mockScope();
    for (const h of ["left","center","right"] as const) {
      renderDrawingLabel(scope,entry({type:"rectangle",text:"QM",textAlignH:h,textAlignV:"top"}));
      const top = textBoxes.get("d1")!;
      expect(top.y+top.h).toBeLessThan(100);
      renderDrawingLabel(scope,entry({type:"rectangle",text:"QM",textAlignH:h,textAlignV:"bottom"}));
      expect(textBoxes.get("d1")!.y).toBeGreaterThan(200);
    }
  });
  it("leaves a transparent gap around inside horizontal text only", () => {
    const { scope } = mockScope();
    const e = entry({type:"horzray",text:"QM",textAlignH:"left",textAlignV:"middle"});
    const gap = horizontalTextGap(scope.context,e,800)!;
    expect(gap.left).toBeGreaterThan(100);
    expect(gap.right-gap.left).toBe(24);
    expect(horizontalTextGap(scope.context,entry({...e.d,textAlignV:"top"}),800)).toBeNull();
  });

  it("shows a clickable placeholder at the projected selection position", () => {
    const { fillText, scope } = mockScope();
    const e = entry({ type: "trendline", textAlignH: "center", textAlignV: "middle" });
    rememberTrendlineTextClick(e, { x: 150, y: 125 }, 800);
    renderDrawingLabel(scope, e);
    expect(fillText).toHaveBeenCalledWith("+ Add text", expect.any(Number), expect.any(Number));
    const first = textBoxes.get("d1")!;
    expect(first.x + first.w / 2).toBeCloseTo(150);
    rememberTrendlineTextClick(e, { x: 250, y: 175 }, 800);
    renderDrawingLabel(scope, e);
    const second = textBoxes.get("d1")!;
    expect(second.x + second.w / 2).toBeCloseTo(250);
    renderDrawingLabel(scope, { ...e, state: "normal" });
    expect(textBoxes.has("d1")).toBe(false);
  });

  it("centres middle text on the stroke and keeps endpoint labels inside the segment", () => {
    const { scope } = mockScope();
    const e = entry({ type: "trendline", text: "QM", textAlignH: "center", textAlignV: "middle" });
    const gap = trendlineTextGap(scope.context, e, 800)!;
    expect((gap.start + gap.end) / 2).toBeCloseTo(0.5);
    renderDrawingLabel(scope, e);
    const box = textBoxes.get("d1")!;
    expect(box.x + box.w / 2).toBeCloseTo(200);
    expect(box.y + box.h / 2).toBeCloseTo(150);
    expect(trendlineTextGap(scope.context, { ...e, d: { ...e.d, textAlignV: "top" } }, 800)).toBeNull();
    const right = { ...e, d: { ...e.d, textAlignH: "right" as const } };
    renderDrawingLabel(scope, right);
    expect(textBoxes.get("d1")!.x + textBoxes.get("d1")!.w).toBeLessThan(300);
    expect(trendlineTextGap(scope.context, right, 800)).not.toBeNull();
  });

  it("updates rotated edit geometry and the transparent gap from the local draft", () => {
    const { scope, fillText } = mockScope();
    scope.context.measureText = (text: string) => ({ width: text.length * 7 }) as TextMetrics;
    const e = entry({ type: "trendline", text: "QM", textAlignH: "center", textAlignV: "middle" }, 100, 200, 300, 100);
    renderDrawingLabel(scope, e);
    const before = textBoxes.get("d1")!.editor!;
    expect(before.angle).toBeCloseTo(Math.atan2(-100,200));
    const gapBefore = trendlineTextGap(scope.context,e,800)!;
    editingText.add("d1");
    inlineTextDrafts.set("d1","Longer draft");
    fillText.mockClear();
    renderDrawingLabel(scope,e);
    const edited = textBoxes.get("d1")!.editor!;
    expect(fillText).not.toHaveBeenCalled();
    expect(edited.angle).toBeCloseTo(before.angle);
    expect(edited.w).toBeGreaterThan(before.w);
    const centerX = edited.x + Math.cos(edited.angle)*edited.w/2 - Math.sin(edited.angle)*edited.h/2;
    const centerY = edited.y + Math.sin(edited.angle)*edited.w/2 + Math.cos(edited.angle)*edited.h/2;
    expect(centerX).toBeCloseTo(200);
    expect(centerY).toBeCloseTo(150);
    const gap = trendlineTextGap(scope.context,e,800)!;
    expect(gap.end-gap.start).toBeGreaterThan(gapBefore.end-gapBefore.start);
    expect((gap.start+gap.end)/2).toBeCloseTo(0.5);
    renderDrawingLabel(scope,{...e,x1:150,x2:350});
    expect(textBoxes.get("d1")!.editor!.x).toBeCloseTo(edited.x+50);
    editingText.delete("d1");
    inlineTextDrafts.delete("d1");
    expect(e.d.text).toBe("QM");
  });

  it("keeps flat trendline text between its endpoints with a matching transparent gap", () => {
    const { scope } = mockScope();
    for (const [x1, x2] of [[100, 300], [300, 100]] as const) {
      for (const h of ["left", "center", "right"] as const) {
        const e = entry({ type: "trendline", text: "hh", textAlignH: h, textAlignV: "middle" }, x1, 100, x2, 100);
        renderDrawingLabel(scope, e);
        const box = textBoxes.get("d1")!;
        expect(box.x).toBeGreaterThan(100);
        expect(box.x + box.w).toBeLessThan(300);
        expect(box.y + box.h / 2).toBeCloseTo(100);
        const gap = trendlineTextGap(scope.context, e, 800)!;
        const a = x1 + gap.start * (x2 - x1), b = x1 + gap.end * (x2 - x1);
        expect(Math.min(a, b)).toBeLessThan(box.x);
        expect(Math.max(a, b)).toBeGreaterThan(box.x + box.w);
        expect(gap.start).toBeGreaterThanOrEqual(0);
        expect(gap.end).toBeLessThanOrEqual(1);
      }
    }
  });

  it("keeps right-aligned text inside an extended-left flat trendline", () => {
    const { scope } = mockScope();
    const e = entry({ type: "trendline", text: "hh", extendLeft: true, textAlignH: "right", textAlignV: "middle" }, 176, 292, 542, 292);
    const extended = { ...e, seg: { x1: 0, y1: 292, x2: 542, y2: 292 } };
    renderDrawingLabel(scope, extended);
    const box = textBoxes.get("d1")!;
    expect(box.x + box.w).toBeLessThan(542);
    expect(box.y + box.h / 2).toBeCloseTo(292);
    expect(trendlineTextGap(scope.context, extended, 800)).not.toBeNull();
  });

  it("renders horizontal line and ray placeholders at the selected position with a matching gap", () => {
    const { scope, fillText } = mockScope();
    for (const type of ["horizontal", "horzray"] as const) {
      const e = entry({ type, textAlignV: "middle" });
      for (const x of [200, 600]) {
        rememberTrendlineTextClick(e, { x, y: 100 }, 800);
        renderDrawingLabel(scope, e);
        const box = textBoxes.get("d1")!;
        expect(box.x + box.w / 2).toBeCloseTo(x);
        expect(scope.context.fillStyle).toBe("#000000");
        expect(fillText).toHaveBeenCalledWith("+ Add text", expect.any(Number), expect.any(Number));
        const gap = horizontalTextGap(scope.context, e, 800)!;
        expect((gap.left + gap.right) / 2).toBeCloseTo(x);
      }
      renderDrawingLabel(scope, { ...e, state: "normal" });
      expect(textBoxes.has("d1")).toBe(false);
      expect(horizontalTextGap(scope.context, { ...e, state: "normal" }, 800)).toBeNull();
    }
  });

  it("inherits each drawing's selected text colour including opacity, rather than the chart background", () => {
    const { scope } = mockScope();
    for (const type of ["trendline", "horizontal", "horzray", "rectangle", "arrow"] as const) {
      const e = entry({ type, color: "#2962ff", textColor: "#b628a080" });
      renderDrawingLabel(scope, e);
      expect(scope.context.fillStyle).toBe("#b628a080");
      renderDrawingLabel(scope, { ...e, d: { ...e.d, text: "QM" } });
      expect(scope.context.fillStyle).toBe("#b628a080");
      renderDrawingLabel(scope, { ...e, d: { ...e.d, textColor: "#000000" } });
      expect(scope.context.fillStyle).toBe("#000000");
      renderDrawingLabel(scope, { ...e, d: { ...e.d, textColor: undefined } });
      expect(scope.context.fillStyle).toBe("#2962ff");
    }
  });

  it("still draws a trendline's real Text-tab text", () => {
    const { fillText, scope } = mockScope();
    renderDrawingLabel(scope, entry({ type: "trendline", text: "QM" }));
    expect(fillText).toHaveBeenCalledWith("QM", expect.any(Number), expect.any(Number));
  });

  it("shows '+ Add text' for a selected arrow without text (TV's Arrow help page: edit text directly on the chart)", () => {
    const { fillText, scope } = mockScope();
    renderDrawingLabel(scope, entry({ type: "arrow" }));
    expect(fillText).toHaveBeenCalledWith(expect.stringContaining("+ Add text"), expect.any(Number), expect.any(Number));
    // The placeholder registers the click box that opens the inline editor.
    expect(textBoxes.has("d1")).toBe(true);
  });

  it("still draws an arrow's real Text-tab text", () => {
    const { fillText, scope } = mockScope();
    renderDrawingLabel(scope, entry({ type: "arrow", text: "Hi" }));
    expect(fillText).toHaveBeenCalledWith("Hi", expect.any(Number), expect.any(Number));
  });
});


describe("horizontal text alignment", () => {
  it("uses the visible ray start, midpoint and price-scale edge", () => {
    for (const v of ["top","middle","bottom"] as const) {
      expect(labelPlacement(entry({type:"horzray",textAlignH:"left",textAlignV:v}),800)).toMatchObject({x:108,y:100,h:"left",v});
      expect(labelPlacement(entry({type:"horzray",textAlignH:"center",textAlignV:v}),800)).toMatchObject({x:450,y:100,h:"center",v});
      expect(labelPlacement(entry({type:"horzray",textAlignH:"right",textAlignV:v}),800)).toMatchObject({x:792,y:100,h:"right",v});
    }
    expect(labelPlacement(entry({type:"horizontal",textAlignH:"left"}),800)?.x).toBe(8);
    expect(labelPlacement(entry({type:"horzray",textAlignH:"center"},900),800)).toBeNull();
  });
});
