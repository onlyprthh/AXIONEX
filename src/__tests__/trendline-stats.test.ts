import { describe, expect, it } from "vitest";
import { trendlineStats, type ResolveCtx } from "../lib/chart-plugins/drawing-tools/resolve.ts";
import { validateDrawing } from "../lib/chart-plugins/drawing-tools/validate.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// minMove null = the series does not expose one (the pips row is omitted).
const ctx = (intervalSec = 3600, minMove: number | null = 0.00001): ResolveCtx =>
  ({
    intervalSec,
    series: {
      priceFormatter: () => ({ format: (v: number) => v.toFixed(2) }),
      options: () =>
        minMove === null ? {} : { priceFormat: { type: "price", precision: 5, minMove } },
    },
  }) as unknown as ResolveCtx;

const line = (over: Partial<DrawingLine> = {}): DrawingLine =>
  ({
    id: "t1",
    type: "trendline",
    color: "#2962ff",
    price: 100,
    time: 1000,
    price2: 102,
    time2: 1000 + 5 * 3600,
    ...over,
  }) as DrawingLine;

describe("trendlineStats per-field toggles (T1/T2)", () => {
  it("returns Δprice + %, pips, bars, date/time range and distance by default", () => {
    expect(trendlineStats(line(), ctx())).toEqual([
      "+2.00 (2.00%)",
      "+20000 pips",
      "5 bars",
      "1 Jan '70 00:16 – 1 Jan '70 05:16",
      "2.00",
    ]);
  });

  it("recomputes bars per interval", () => {
    expect(trendlineStats(line(), ctx(60))).toEqual([
      "+2.00 (2.00%)",
      "+20000 pips",
      "300 bars",
      "1 Jan '70 00:16 – 1 Jan '70 05:16",
      "2.00",
    ]);
    expect(trendlineStats(line(), ctx(86400))).toEqual([
      "+2.00 (2.00%)",
      "+20000 pips",
      "0 bars",
      "1 Jan '70 – 1 Jan '70",
      "2.00",
    ]);
  });

  it("drops the percent when pct is off, keeps the price", () => {
    expect(trendlineStats(line({ statsFields: { pct: false } }), ctx())).toEqual([
      "+2.00",
      "+20000 pips",
      "5 bars",
      "1 Jan '70 00:16 – 1 Jan '70 05:16",
      "2.00",
    ]);
  });

  it("drops the price when price is off, keeps the percent", () => {
    expect(trendlineStats(line({ statsFields: { price: false } }), ctx())).toEqual([
      "(2.00%)",
      "+20000 pips",
      "5 bars",
      "1 Jan '70 00:16 – 1 Jan '70 05:16",
      "2.00",
    ]);
  });

  it("drops the bars row when bars is off", () => {
    expect(trendlineStats(line({ statsFields: { bars: false } }), ctx())).toEqual([
      "+2.00 (2.00%)",
      "+20000 pips",
      "1 Jan '70 00:16 – 1 Jan '70 05:16",
      "2.00",
    ]);
  });

  it("drops the pips row when pips is off", () => {
    expect(trendlineStats(line({ statsFields: { pips: false } }), ctx())).toEqual([
      "+2.00 (2.00%)",
      "5 bars",
      "1 Jan '70 00:16 – 1 Jan '70 05:16",
      "2.00",
    ]);
  });

  it("drops the date/time and distance rows when they are off", () => {
    expect(
      trendlineStats(line({ statsFields: { datetime: false, distance: false } }), ctx()),
    ).toEqual(["+2.00 (2.00%)", "+20000 pips", "5 bars"]);
  });

  it("returns no rows when every field is off (angle is a renderer row)", () => {
    expect(
      trendlineStats(
        line({
          statsFields: {
            price: false,
            pct: false,
            pips: false,
            bars: false,
            datetime: false,
            distance: false,
            angle: false,
          },
        }),
        ctx(),
      ),
    ).toEqual([]);
  });

  it("shows a negative move with a minus sign", () => {
    expect(trendlineStats(line({ price2: 98 }), ctx())).toEqual([
      "−2.00 (-2.00%)",
      "−20000 pips",
      "5 bars",
      "1 Jan '70 00:16 – 1 Jan '70 05:16",
      "2.00",
    ]);
  });
});

describe("trendlineStats pips", () => {
  it("uses the forex pip (10 ticks) for sub-cent series", () => {
    const fx = line({ price: 1.1, price2: 1.102, time: 1000, time2: 1000 + 3600 });
    expect(trendlineStats(fx, ctx(3600, 0.00001))[1]).toBe("+20 pips");
  });

  it("uses one tick as one pip when minMove is a cent or more", () => {
    // XAUUSD-style: minMove 0.01, Δ2 = 200 pips.
    expect(trendlineStats(line(), ctx(3600, 0.01))[1]).toBe("+200 pips");
  });

  it("omits the pips row when the series exposes no minMove", () => {
    expect(trendlineStats(line(), ctx(3600, null))).toEqual([
      "+2.00 (2.00%)",
      "5 bars",
      "1 Jan '70 00:16 – 1 Jan '70 05:16",
      "2.00",
    ]);
  });
});

describe("stats field validation", () => {
  it("showStats is off by default (no stats fields set)", () => {
    expect(line().showStats).toBeUndefined();
  });

  it("drops an invalid statsPosition", () => {
    const repaired = validateDrawing(line({ statsPosition: "sideways" as never }));
    expect(repaired.statsPosition).toBeUndefined();
  });

  it("keeps a valid statsPosition", () => {
    expect(validateDrawing(line({ statsPosition: "middle" })).statsPosition).toBe("middle");
  });

  it("keeps the Auto stats position", () => {
    expect(validateDrawing(line({ statsPosition: "auto" })).statsPosition).toBe("auto");
  });

  it("prunes unknown statsFields keys", () => {
    const repaired = validateDrawing(
      line({ statsFields: { price: true, bogus: true } as never }),
    );
    expect(repaired.statsFields).toEqual({ price: true });
  });
});

describe("arrow shares the trendline stats readout (arrow recon 11)", () => {
  it("returns the same rows for an arrow as for the identical trendline", () => {
    // TradingView's Arrow help page lists the same 7 STATS rows as the
    // trendline; resolve.ts computes them through the same function.
    expect(trendlineStats(line({ type: "arrow" }), ctx())).toEqual(trendlineStats(line(), ctx()));
    expect(trendlineStats(line({ type: "arrow", statsFields: { pct: false } }), ctx())).toEqual([
      "+2.00",
      "+20000 pips",
      "5 bars",
      "1 Jan '70 00:16 – 1 Jan '70 05:16",
      "2.00",
    ]);
  });
});
