import { describe, expect, it, vi } from "vitest";
import type { IChartApi, IPriceLine, ISeriesApi } from "lightweight-charts";
import { createPriceLineSafe, removeChartSafe } from "../pages/trading/price-lines.ts";
import { syncLines } from "../pages/trading/useChallengeLevels.ts";

// "Object is disposed" (small-leftovers fix): lightweight-charts throws
// that exact error when a price line is created/moved on a series whose
// chart was removed, and when chart.remove() runs twice. Removal was
// already guarded everywhere; creation was not. These tests prove the
// creation side now no-ops on a disposed series instead of throwing an
// uncaught page error — using a mock series that throws exactly like the
// disposed lightweight-charts series does.

function disposedSeries(): ISeriesApi<"Candlestick"> {
  return {
    createPriceLine: () => {
      throw new Error("Object is disposed");
    },
    removePriceLine: () => {
      throw new Error("Object is disposed");
    },
  } as unknown as ISeriesApi<"Candlestick">;
}

function healthySeries() {
  const lines: IPriceLine[] = [];
  const series = {
    createPriceLine: vi.fn((opts: unknown) => {
      const line = { applyOptions: vi.fn(), opts } as unknown as IPriceLine;
      lines.push(line);
      return line;
    }),
    removePriceLine: vi.fn((line: IPriceLine) => {
      const i = lines.indexOf(line);
      if (i >= 0) lines.splice(i, 1);
    }),
    lines,
  } as unknown as ISeriesApi<"Candlestick">;
  return series;
}

describe("removeChartSafe", () => {
  it("removes a live chart once, and no-ops (never throws) on a second remove or null", () => {
    const remove = vi.fn();
    const chart = { remove } as unknown as IChartApi;
    removeChartSafe(chart);
    expect(remove).toHaveBeenCalledTimes(1);
    remove.mockImplementation(() => {
      throw new Error("Object is disposed");
    });
    expect(() => removeChartSafe(chart)).not.toThrow();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(() => removeChartSafe(null)).not.toThrow();
  });
});

describe("createPriceLineSafe", () => {
  it("returns the line on a live series", () => {
    const series = healthySeries();
    const line = createPriceLineSafe(series, { price: 1.1, color: "#000000" });
    expect(line).not.toBeNull();
    expect((series.createPriceLine as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it("returns null instead of throwing on a disposed series", () => {
    const line = createPriceLineSafe(disposedSeries(), { price: 1.1, color: "#000000" });
    expect(line).toBeNull();
  });
});

describe("syncLines on a disposed series", () => {
  const level = { key: "daily-loss" as const, price: 1.1, title: "Daily loss", color: "#f23645" };

  it("does not throw when creation fails, and leaves nothing tracked", () => {
    const map = new Map<string, IPriceLine>();
    expect(() => syncLines(disposedSeries(), map, [level])).not.toThrow();
    expect(map.size).toBe(0);
  });

  it("drops a stale line whose applyOptions throws, and recreates it on the live series", () => {
    const stale = {
      applyOptions: () => {
        throw new Error("Object is disposed");
      },
    } as unknown as IPriceLine;
    const map = new Map<string, IPriceLine>([["daily-loss", stale]]);
    const series = healthySeries();
    expect(() => syncLines(series, map, [level])).not.toThrow();
    expect(map.size).toBe(1);
    expect(map.get("daily-loss")).not.toBe(stale);
  });

  it("drops a stale line and tracks nothing when recreation also fails", () => {
    const stale = {
      applyOptions: () => {
        throw new Error("Object is disposed");
      },
    } as unknown as IPriceLine;
    const map = new Map<string, IPriceLine>([["daily-loss", stale]]);
    expect(() => syncLines(disposedSeries(), map, [level])).not.toThrow();
    expect(map.size).toBe(0);
  });

  it("still syncs normally on a live series (create, move in place, remove unwanted)", () => {
    const series = healthySeries();
    const map = new Map<string, IPriceLine>();
    syncLines(series, map, [level]);
    expect(map.size).toBe(1);
    const line = map.get("daily-loss")!;
    syncLines(series, map, [{ ...level, price: 1.2 }]);
    expect(map.get("daily-loss")).toBe(line);
    expect((line.applyOptions as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
    syncLines(series, map, []);
    expect(map.size).toBe(0);
  });
});
