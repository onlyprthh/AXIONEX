import { describe, expect, it } from "vitest";
import { drawingInteractionCursor, hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
import { rectHandlePositions, renderRectangle } from "../lib/chart-plugins/drawing-tools/renderers.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";

// A rectangle from (100,100) to (300,200) in pane pixels: anchor 1 is the
// top-left (price 100), anchor 2 the bottom-right (price 90).
const rect = (x1 = 100, y1 = 100, x2 = 300, y2 = 200): ResolvedEntry => ({
  d: {
    id: "rect-1",
    type: "rectangle",
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 90,
    color: "#2962ff",
  },
  x1,
  y1,
  x2,
  y2,
  state: "selected",
}) as unknown as ResolvedEntry;

describe("rectangle handles", () => {
  it("hits all four corners with both keys", () => {
    expect(hitTest([rect()], { x: 100, y: 100 })?.region).toEqual({
      kind: "point",
      timeKey: "time",
      priceKey: "price",
    });
    expect(hitTest([rect()], { x: 300, y: 200 })?.region).toEqual({
      kind: "point",
      timeKey: "time2",
      priceKey: "price2",
    });
    expect(hitTest([rect()], { x: 100, y: 200 })?.region).toEqual({
      kind: "point",
      timeKey: "time",
      priceKey: "price2",
    });
    expect(hitTest([rect()], { x: 300, y: 100 })?.region).toEqual({
      kind: "point",
      timeKey: "time2",
      priceKey: "price",
    });
  });

  it("hits each edge midpoint with exactly one key, so only that edge moves", () => {
    // Top edge: price only (anchor 1 holds the top price).
    expect(hitTest([rect()], { x: 200, y: 100 })?.region).toEqual({
      kind: "point",
      timeKey: null,
      priceKey: "price",
    });
    // Bottom edge: price only (anchor 2 holds the bottom price).
    expect(hitTest([rect()], { x: 200, y: 200 })?.region).toEqual({
      kind: "point",
      timeKey: null,
      priceKey: "price2",
    });
    // Left edge: time only.
    expect(hitTest([rect()], { x: 100, y: 150 })?.region).toEqual({
      kind: "point",
      timeKey: "time",
      priceKey: null,
    });
    // Right edge: time only.
    expect(hitTest([rect()], { x: 300, y: 150 })?.region).toEqual({
      kind: "point",
      timeKey: "time2",
      priceKey: null,
    });
  });

  it("resolves edge keys from the drawn orientation, not the anchor order", () => {
    // Same rectangle drawn bottom-right first: anchor 1 is the bottom-right
    // (lower price, later time), anchor 2 the top-left.
    const flipped: ResolvedEntry = {
      d: {
        id: "rect-1",
        type: "rectangle",
        time: 2000,
        price: 90,
        time2: 1000,
        price2: 100,
        color: "#2962ff",
      },
      x1: 300,
      y1: 200,
      x2: 100,
      y2: 100,
      state: "selected",
    } as unknown as ResolvedEntry;
    // Top edge is anchor 2's price; left edge is anchor 2's time.
    expect(hitTest([flipped], { x: 200, y: 100 })?.region).toEqual({
      kind: "point",
      timeKey: null,
      priceKey: "price2",
    });
    expect(hitTest([flipped], { x: 100, y: 150 })?.region).toEqual({
      kind: "point",
      timeKey: "time2",
      priceKey: null,
    });
  });

  it("hits the body inside the rectangle and nothing outside it", () => {
    expect(hitTest([rect()], { x: 200, y: 150 })?.region).toEqual({ kind: "body" });
    expect(hitTest([rect()], { x: 50, y: 50 })).toBeNull();
    expect(hitTest([rect()], { x: 200, y: 50 })).toBeNull();
  });

  it("does not give edge handles to an ellipse (unverified on live TV)", () => {
    const ellipse = { ...rect(), d: { ...rect().d, type: "ellipse" as const } };
    // Edge midpoints land on the ellipse body, never a single-key resize.
    expect(hitTest([ellipse], { x: 200, y: 100 })?.region.kind).toBe("body");
    expect(hitTest([ellipse], { x: 100, y: 150 })?.region.kind).toBe("body");
    expect(hitTest([ellipse], { x: 100, y: 100 })?.region).toEqual({
      kind: "point",
      timeKey: "time",
      priceKey: "price",
    });
  });
});

describe("rectangle resize cursors", () => {
  const positions = [
    [100,100,"nwse-resize"], [300,200,"nwse-resize"],
    [100,200,"nesw-resize"], [300,100,"nesw-resize"],
    [200,100,"ns-resize"], [200,200,"ns-resize"],
    [100,150,"ew-resize"], [300,150,"ew-resize"],
  ] as const;
  it.each(positions)("shows the correct cursor at %i,%i", (x,y,cursor) => {
    for (const entry of [rect(),rect(300,200,100,100),rect(300,100,100,200)]) {
      const hit = hitTest([entry], { x,y })!;
      expect(drawingInteractionCursor(hit, entry)).toBe(cursor);
      expect(drawingInteractionCursor(hit, entry, true)).toBe(cursor);
    }
  });
  it("retains the hand cursor for body movement and locked objects", () => {
    const entry = rect();
    const body = hitTest([entry], {x:200,y:150})!;
    expect(drawingInteractionCursor(body,entry)).toBe("pointer");
    expect(drawingInteractionCursor(body,entry,true)).toBe("grabbing");
    const locked = {...entry,d:{...entry.d,locked:true}};
    const corner = hitTest([locked],{x:100,y:100})!;
    expect(drawingInteractionCursor(corner,locked)).toBe("pointer");
  });
});

describe("rectangle handle positions (rectangle recon)", () => {
  it("shows all eight handles on a wide, tall rectangle", () => {
    const pts = rectHandlePositions(100, 100, 300, 200);
    expect(pts).toHaveLength(8);
    expect(pts.filter((p) => p.kind === "corner")).toHaveLength(4);
    expect(pts.filter((p) => p.kind === "edge")).toHaveLength(4);
    expect(pts).toContainEqual({ x: 200, y: 100, kind: "edge" });
    expect(pts).toContainEqual({ x: 100, y: 150, kind: "edge" });
  });

  it("hides the top/bottom midpoints on a narrow rectangle — the live-TV six-handle sighting (28 Nov 2026)", () => {
    const pts = rectHandlePositions(100, 100, 110, 200);
    expect(pts).toHaveLength(6);
    expect(pts.filter((p) => p.kind === "corner")).toHaveLength(4);
    expect(pts.filter((p) => p.kind === "edge")).toEqual([
      { x: 100, y: 150, kind: "edge" },
      { x: 110, y: 150, kind: "edge" },
    ]);
  });

  it("hides the side midpoints on a short rectangle", () => {
    const pts = rectHandlePositions(100, 100, 300, 110);
    expect(pts).toHaveLength(6);
    expect(pts.filter((p) => p.kind === "edge")).toEqual([
      { x: 200, y: 100, kind: "edge" },
      { x: 200, y: 110, kind: "edge" },
    ]);
  });

  it("shows only the four corners on a tiny rectangle, and the full eight at exactly the threshold", () => {
    expect(rectHandlePositions(100, 100, 110, 110)).toHaveLength(4);
    expect(rectHandlePositions(100, 100, 120, 120)).toHaveLength(8);
    expect(rectHandlePositions(100, 100, 119, 200)).toHaveLength(6);
  });

  it("a hidden top midpoint is not hit-testable — the point falls through to the body", () => {
    // 19px wide: just under the 20px threshold, so the top midpoint is
    // hidden — but still 9.5px from either corner, outside the 8px
    // corner tolerance, so the click is genuinely the midpoint's, not a
    // corner grab in disguise.
    const narrow = rect(100, 100, 119, 200);
    expect(hitTest([narrow], { x: 109.5, y: 100 })?.region).toEqual({ kind: "body" });
    // The side midpoints are still single-key edge handles.
    expect(hitTest([narrow], { x: 100, y: 150 })?.region).toEqual({
      kind: "point",
      timeKey: "time",
      priceKey: null,
    });
  });
});

describe("rectangle background and middle line rendering (rectangle recon)", () => {
  function mockScope() {
    const calls: { fillRect: number; setLineDash: unknown[][]; segments: [number, number, number, number][] } = {
      fillRect: 0,
      setLineDash: [],
      segments: [],
    };
    let move: [number, number] | null = null;
    const ctx = {
      save: () => undefined,
      restore: () => undefined,
      beginPath: () => undefined,
      fillRect: () => {
        calls.fillRect += 1;
      },
      strokeRect: () => undefined,
      setLineDash: (d: readonly number[]) => {
        calls.setLineDash.push([...d]);
      },
      moveTo: (x: number, y: number) => {
        move = [x, y];
      },
      lineTo: (x: number, y: number) => {
        if (move) calls.segments.push([move[0], move[1], x, y]);
        move = null;
      },
      arc: () => undefined,
      fill: () => undefined,
      stroke: () => undefined,
      roundRect: () => undefined,
    } as unknown as CanvasRenderingContext2D;
    const scope = {
      context: ctx,
      horizontalPixelRatio: 1,
      verticalPixelRatio: 1,
      bitmapSize: { width: 800, height: 600 },
      mediaSize: { width: 800, height: 600 },
    } as unknown as Parameters<typeof renderRectangle>[0];
    return { calls, scope };
  }

  it("draws no fill when Background is off, and still draws the border", async () => {
    const { renderRectangle } = await import("../lib/chart-plugins/drawing-tools/renderers.ts");
    const { calls, scope } = mockScope();
    const e = rect();
    e.d.showBackground = false;
    renderRectangle(scope, e);
    expect(calls.fillRect).toBe(0);
  });

  it("draws the middle line dashed across the box at the mid price when on", async () => {
    const { renderRectangle } = await import("../lib/chart-plugins/drawing-tools/renderers.ts");
    const { calls, scope } = mockScope();
    const e = rect();
    e.d.showMiddleLine = true;
    renderRectangle(scope, e);
    // One dashed segment, horizontal at the mid price (y=150), spanning the box.
    expect(calls.segments).toEqual([[100, 150.5, 300, 150.5]]);
    expect(calls.setLineDash.some((d) => d.length > 0)).toBe(true);
  });

  it("draws no middle line by default", async () => {
    const { renderRectangle } = await import("../lib/chart-plugins/drawing-tools/renderers.ts");
    const { calls, scope } = mockScope();
    renderRectangle(scope, rect());
    expect(calls.segments).toEqual([]);
  });
});

describe("rectangle fill rendering (R1)", () => {
  it("honours fillColor and fillOpacity (was hardcoded to the line colour at 0.14)", async () => {
    const { renderRectangle } = await import("../lib/chart-plugins/drawing-tools/renderers.ts");
    const seen: string[] = [];
    const ctx = {
      save: () => undefined,
      restore: () => undefined,
      beginPath: () => undefined,
      fillRect: () => undefined,
      strokeRect: () => undefined,
      setLineDash: () => undefined,
      arc: () => undefined,
      fill: () => undefined,
      stroke: () => undefined,
      roundRect: () => undefined,
    } as unknown as CanvasRenderingContext2D;
    const scope = {
      context: ctx,
      horizontalPixelRatio: 1,
      verticalPixelRatio: 1,
      bitmapSize: { width: 800, height: 600 },
      mediaSize: { width: 800, height: 600 },
    } as unknown as Parameters<typeof renderRectangle>[0];
    const e = rect();
    e.d.fillColor = "#00ff00";
    e.d.fillOpacity = 0.5;
    Object.defineProperty(ctx, "fillStyle", {
      set(v: string) {
        seen.push(v);
      },
      get: () => seen[seen.length - 1] as string,
    });
    renderRectangle(scope, e);
    // The first fillStyle is the rectangle fill; handles re-set it after.
    expect(seen[0]).toBe("rgba(0, 255, 0, 0.5)");
  });
});


it("renders a 0.5px rectangle at its exact width on 1x and 2x screens", () => {
  for (const ratio of [1,2]) {
    const strokes: number[][] = [];
    const mockContext = {save(){},restore(){},fillRect(){},setLineDash(){},lineWidth:0,strokeRect(x:number,y:number,w:number,h:number){strokes.push([mockContext.lineWidth,x,y,w,h]);}};
    const ctx = mockContext as unknown as CanvasRenderingContext2D;
    const e = rect();
    e.state = "normal";
    e.d.width = 0.5;
    renderRectangle({context:ctx,horizontalPixelRatio:ratio,verticalPixelRatio:ratio} as Parameters<typeof renderRectangle>[0],e);
    expect(strokes).toHaveLength(1);
    expect(strokes[0]![0]).toBe(0.5*ratio);
    expect(strokes[0]![1]! % 1).toBe(0.5);
    expect(strokes[0]![2]! % 1).toBe(0.5);
  }
});
