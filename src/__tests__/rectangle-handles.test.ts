import { describe, expect, it } from "vitest";
import { drawingInteractionCursor, hitTest } from "../lib/chart-plugins/drawing-tools/hit-test.ts";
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
