import { describe, it, expect } from "vitest";
import type { Coordinate, IChartApi, Logical, Time } from "lightweight-charts";
import { cn, formatCurrency, formatNumber, pnlClass } from "@/lib/utils";
import { hitsCandlestick, isTickHiddenByCrosshair } from "@/pages/trading/utils";

describe("hitsCandlestick", () => {
  const chart = {
    paneSize: () => ({ width: 100, height: 100 }),
    timeScale: () => ({
      coordinateToLogical: (x: number) => Math.round(x / 10) as Logical,
      logicalToCoordinate: (index: Logical) => (index * 10) as Coordinate,
    }) as ReturnType<IChartApi["timeScale"]>,
  };
  const series = {
    dataByIndex: (index: number) => {
      if (index === 2) return { time: 100 as Time, high: 80, low: 20, open: 40, close: 60 };
      return index === 3 ? { time: 110 as Time } : null;
    },
    priceToCoordinate: (price: number) => (100 - price) as Coordinate,
  };
  const visible = { body: true, borders: true, wicks: true };
  const hit = (x: number, y: number, parts = visible) => hitsCandlestick(chart, series, { x, y }, parts, 1);

  it("hits candle bodies and narrow wicks", () => {
    expect(hit(23, 50)).toBe(true);
    expect(hit(20, 22)).toBe(true);
    expect(hit(23, 22)).toBe(false);
    expect(hit(20, 50, { body: false, borders: false, wicks: true })).toBe(false);
  });

  it("excludes chart axes, chart gaps, and empty future bars", () => {
    expect(hit(101, 50)).toBe(false);
    expect(hit(20, 101)).toBe(false);
    expect(hit(20, 10)).toBe(false);
    expect(hit(30, 50)).toBe(false);
  });
});

describe("cn (class name merge)", () => {
  it("merges class names", () => {
    expect(cn("foo", "bar")).toBe("foo bar");
  });

  it("handles undefined and null", () => {
    expect(cn("foo", undefined, null, "bar")).toBe("foo bar");
  });

  it("handles conditional classes", () => {
    const hide = false;
    const show = true;
    expect(cn("base", hide && "hidden", show && "visible")).toBe("base visible");
  });

  it("resolves Tailwind conflicts (last wins)", () => {
    const result = cn("p-4", "p-6");
    expect(result).toBe("p-6");
  });

  it("handles empty input", () => {
    expect(cn()).toBe("");
  });
});

describe("formatCurrency", () => {
  it("formats positive numbers", () => {
    expect(formatCurrency(1234.56)).toBe("$1,234.56");
  });

  it("formats zero", () => {
    expect(formatCurrency(0)).toBe("$0.00");
  });

  it("formats negative numbers", () => {
    expect(formatCurrency(-500)).toBe("-$500.00");
  });

  it("respects custom decimals", () => {
    expect(formatCurrency(100, 0)).toBe("$100");
  });

  it("formats large numbers with commas", () => {
    expect(formatCurrency(1000000)).toBe("$1,000,000.00");
  });
});

describe("formatNumber", () => {
  it("formats with default 2 decimals", () => {
    expect(formatNumber(1234.5)).toBe("1,234.50");
  });

  it("formats zero", () => {
    expect(formatNumber(0)).toBe("0.00");
  });

  it("respects custom decimals", () => {
    expect(formatNumber(3.14159, 4)).toBe("3.1416");
  });
});

describe("pnlClass", () => {
  it("returns success for positive values", () => {
    expect(pnlClass(100)).toBe("text-success");
  });

  it("returns destructive for negative values", () => {
    expect(pnlClass(-50)).toBe("text-destructive");
  });

  it("returns muted for zero", () => {
    expect(pnlClass(0)).toBe("text-muted-foreground");
  });
});

describe("isTickHiddenByCrosshair (bughunt #7)", () => {
  // 60 s/px: the 80 px half-width covers 4800 s around the crosshair.
  const T = 1_000_000;
  it("hides the tick at the crosshair and ticks inside the pill's half-width", () => {
    expect(isTickHiddenByCrosshair(T, T, 60)).toBe(true);
    expect(isTickHiddenByCrosshair(T + 3600, T, 60)).toBe(true);
    expect(isTickHiddenByCrosshair(T - 3600, T, 60)).toBe(true);
  });
  it("shows ticks beyond the pill and at the exact boundary", () => {
    expect(isTickHiddenByCrosshair(T + 7200, T, 60)).toBe(false);
    expect(isTickHiddenByCrosshair(T - 7200, T, 60)).toBe(false);
    expect(isTickHiddenByCrosshair(T + 4800, T, 60)).toBe(false);
  });
  it("shows everything with no crosshair or no usable scale", () => {
    expect(isTickHiddenByCrosshair(T, null, 60)).toBe(false);
    expect(isTickHiddenByCrosshair(T, T, 0)).toBe(false);
    expect(isTickHiddenByCrosshair(T, T, -1)).toBe(false);
  });
});
