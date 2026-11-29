import { describe, expect, it, vi } from "vitest";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { renderEntry } from "../lib/chart-plugins/drawing-tools/renderers.ts";
import type { DrawCtxInfo, ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";
import { resolveFibLevels } from "../lib/chart-plugins/drawing-tools/resolve.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

/** Minimal series: identity coordinates, 2dp price formatting. */
const series = {
  priceFormatter: () => ({ format: (p: number) => p.toFixed(2) }),
  priceToCoordinate: (p: number) => p,
} as unknown as Parameters<typeof resolveFibLevels>[1];

const fib = (over: Partial<DrawingLine> = {}): DrawingLine =>
  ({ id: "f1", type: "fibonacci", price: 100, price2: 50, color: "#2962ff", ...over }) as DrawingLine;

describe("resolveFibLevels", () => {
  it("maps level 0 to the second anchor and level 1 to the first", () => {
    const levels = resolveFibLevels(fib(), series);
    expect(levels).toHaveLength(11);
    expect(levels[0]).toMatchObject({ level: 0, price: 50 });
    expect(levels.find((l) => l.level === 1)).toMatchObject({ price: 100 });
    expect(levels.find((l) => l.level === 0.618)).toMatchObject({ price: 80.9 });
  });

  it("reversing maps the price but keeps the coefficient in the label", () => {
    const levels = resolveFibLevels(fib({ reverse: true }), series);
    const l = levels.find((x) => x.level === 0.618)!;
    expect(l.price).toBeCloseTo(69.1, 9);
    expect(l.label).toBe("0.618 (69.10)");
  });

  it("sorts and dedupes custom levels", () => {
    const levels = resolveFibLevels(fib({ fibLevels: [0.618, 0.25, 0.618, 1] }), series);
    expect(levels.map((l) => l.level)).toEqual([0.25, 0.618, 1]);
  });

  it("gives a custom-added hidden level its SDK colour (FIB_LEVELS_TV)", () => {
    const levels = resolveFibLevels(fib({ fibLevels: [1.272, 2, 4.764] }), series);
    expect(levels.map((l) => [l.level, l.color])).toEqual([
      [1.272, "#ff9800"], // hidden orange
      [2, "#089981"], // hidden minty
      [4.764, "#089981"], // hidden minty
    ]);
  });

  it("falls back to #2962ff for a level with no known colour", () => {
    const levels = resolveFibLevels(fib({ fibLevels: [0.999], fibLevelColors: {} }), series);
    expect(levels[0]!.color).toBe("#2962ff");
  });

  it("carries a per-level style, falling back to the shared style elsewhere", () => {
    const levels = resolveFibLevels(
      fib({ fibLevelStyles: { "0.618": { width: 1, lineStyle: "dashed" } } }),
      series,
    );
    const styled = levels.find((l) => l.level === 0.618)!;
    expect(styled.width).toBe(1);
    expect(styled.lineStyle).toBe("dashed");
    expect(levels.find((l) => l.level === 0.5)!.width).toBeUndefined();
    expect(levels.find((l) => l.level === 0.5)!.lineStyle).toBeUndefined();
  });

  it("labels levels and prices like TradingView", () => {
    const levels = resolveFibLevels(fib(), series);
    expect(levels.find((l) => l.level === 0.618)!.label).toBe("0.618 (80.90)");
    const noPrices = resolveFibLevels(fib({ fibShowPrices: false }), series);
    expect(noPrices.find((l) => l.level === 0.618)!.label).toBe("0.618");
    const noLevels = resolveFibLevels(fib({ fibShowLevels: false }), series);
    expect(noLevels.find((l) => l.level === 0.618)!.label).toBe("(80.90)");
  });

  it("shows percents when Levels is set to Percents", () => {
    const levels = resolveFibLevels(fib({ fibLevelsMode: "percents" }), series);
    expect(levels.find((l) => l.level === 0.618)!.label).toBe("61.8% (80.90)");
    expect(levels.find((l) => l.level === 0.5)!.label).toBe("50% (75.00)");
    expect(levels.find((l) => l.level === 1)!.label).toBe("100% (100.00)");
    expect(levels.find((l) => l.level === 2.618)!.label).toBe("261.8% (180.90)");
  });

  it("carries per-level opacity and custom text", () => {
    const levels = resolveFibLevels(
      fib({ fibLevelOpacities: { "0.618": 0.5 }, fibLevelTexts: { "0.618": "Golden pocket" } }),
      series,
    );
    const l = levels.find((x) => x.level === 0.618)!;
    expect(l.opacity).toBe(0.5);
    expect(l.text).toBe("Golden pocket");
    expect(levels.find((x) => x.level === 0.5)!.opacity).toBeUndefined();
    expect(levels.find((x) => x.level === 0.5)!.text).toBeUndefined();
  });

  it("uses the shared Levels line style, never the Trend line's width", () => {
    // The drawing's own width/lineStyle belong to the Trend line
    // (connector); levels take the shared Levels line style instead.
    const levels = resolveFibLevels(
      fib({ width: 4, lineStyle: "dashed", fibLevelsWidth: 1, fibLevelsLineStyle: "dotted" }),
      series,
    );
    expect(levels.find((l) => l.level === 0.5)!).toMatchObject({ width: 1, lineStyle: "dotted" });
    const bare = resolveFibLevels(fib({ width: 4, lineStyle: "dashed" }), series);
    expect(bare.find((l) => l.level === 0.5)!.width).toBeUndefined();
    expect(bare.find((l) => l.level === 0.5)!.lineStyle).toBeUndefined();
  });

  it("prices a negative (extension) level below the second anchor", () => {
    const levels = resolveFibLevels(fib({ fibLevels: [-0.272, 0, 1] }), series);
    expect(levels.find((l) => l.level === -0.272)).toMatchObject({ price: 36.4 });
  });
});

describe("Fibonacci label rendering", () => {
  it.each(["fibonacci", "fibextension"] as const)("draws clean %s labels at standard and high DPI", (type) => {
    for (const ratio of [1, 2]) {
      const ctx = {
        save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(),
        moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
        fillText: vi.fn(), strokeText: vi.fn(),
        measureText: vi.fn(() => ({ width: 40 * ratio })),
        fillStyle: "", font: "",
      };
      const scope = {
        context: ctx, horizontalPixelRatio: ratio, verticalPixelRatio: ratio,
        mediaSize: { width: 800, height: 600 },
        bitmapSize: { width: 800 * ratio, height: 600 * ratio },
      } as unknown as BitmapCoordinatesRenderingScope;
      const e: ResolvedEntry = {
        d: fib({ type, fibShowBackground: false, fibShowConnector: false,
          fibLabelFontSize: 14, fibLabelSide: "left", fibTextSide: "right" }),
        x1: 200, x2: 600, y1: 100, y2: 200, state: "normal",
        fibLevels: [{ level: 0.618, price: 80.9, y: 150,
          color: "#089981", label: "0.618 (80.90)", text: "Golden pocket" }],
      };
      renderEntry(scope, e, {} as DrawCtxInfo);
      expect(ctx.strokeText).not.toHaveBeenCalled();
      expect(ctx.fillText).toHaveBeenCalledWith("0.618 (80.90)", 154 * ratio, 150 * ratio);
      expect(ctx.fillText).toHaveBeenCalledWith("Golden pocket", 606 * ratio, 150 * ratio);
      expect(ctx.fillText).toHaveBeenCalledTimes(2);
      expect(ctx.fillStyle).toBe("#089981");
      expect(ctx.font).toContain(`${14 * ratio}px`);
      expect(ctx.stroke).toHaveBeenCalledTimes(1);
      ctx.fillText.mockClear();
      renderEntry(scope, { ...e, d: { ...e.d, fibLabelSide: "center", fibLabelVertical: "top", fibTextVertical: "bottom" } }, {} as DrawCtxInfo);
      expect(ctx.fillText).toHaveBeenCalledWith("0.618 (80.90)", 380 * ratio, 139.625 * ratio);
      expect(ctx.fillText).toHaveBeenCalledWith("Golden pocket", 606 * ratio, 160.375 * ratio);
      expect(ctx.strokeText).not.toHaveBeenCalled();
    }
  });
});
