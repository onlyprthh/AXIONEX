import { describe, expect, it } from "vitest";
import { calculateVolumeProfile, profileRange } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { effectiveTickRange } from "../market/tickVolume.ts";

const up = { low: 1, high: 5, open: 1, close: 5, volume: 100 };

describe("volume profiles", () => {
  it("matches a hand-calculated overlap reference, conserving both directional totals", () => {
    const result = calculateVolumeProfile([up, { low: 1.5, high: 3.5, open: 3.5, close: 1.5, volume: 40 }], 4);
    // Totals [35, 45, 35, 25], POC row 1, target 84 at the 60% default.
    // TradingView's overshoot rule: POC 45, add row 2 (35) → 80, still
    // below target, so the next larger neighbour (row 0, 35) joins too
    // and the total overshoots to 115. VA rows 0–2.
    expect(result).toMatchObject({
      kind: "profile",
      profile: { up: [25, 25, 25, 25], down: [10, 20, 10, 0], poc: 1, pocPrice: 2.5, vaLow: 0, vaHigh: 2, coveredBars: 2 },
    });
  });

  it("does not stretch price bins with uncovered bars and distinguishes missing and zero volume", () => {
    const missing = { low: -40, high: 100, open: 1, close: 2 };
    expect(calculateVolumeProfile([])).toEqual({ kind: "empty" });
    expect(calculateVolumeProfile([missing, { ...up, volume: NaN }])).toEqual({ kind: "unavailable" });
    expect(calculateVolumeProfile([{ ...up, volume: 0 }, missing])).toEqual({ kind: "zero" });
    const result = calculateVolumeProfile([up, missing, { ...up, volume: -2 }, { ...up, close: 50 }], 4);
    expect(result).toMatchObject({ kind: "profile", profile: { hi: 5, lo: 1, coveredBars: 1, rangeBars: 4, up: [25, 25, 25, 25] } });
  });

  it("keeps flat-price volume and bounds invalid settings", () => {
    const bar = { low: 1.12345, high: 1.12345, open: 1.12345, close: 1.12345, volume: 7 };
    const result = calculateVolumeProfile([bar], Infinity, NaN, 0.00001);
    expect(result).toMatchObject({ kind: "profile", profile: { pocPrice: bar.close, down: [7] } });
    const bounded = calculateVolumeProfile([up], 1_000_000, 100);
    // TradingView's tick-rounding: 400 ticks at 1 tick/row minimum gives
    // 400 rows, not the requested 500 — rows never exceed the tick count.
    expect(bounded.kind === "profile" && bounded.profile.up.length).toBe(400);
  });

  it("includes both fixed-range endpoint candles, regardless of anchor order", () => {
    const bars = [60, 120, 180, 360].map(time => ({ ...up, time }));
    for (const [start, end] of [[90, 180], [180, 90]] as const) {
      expect(profileRange(bars, start, end, 60)).toEqual({ bars: bars.slice(0, 3), partialHistory: false });
    }
    expect(profileRange(bars, 240, 360, 60).bars).toEqual([bars[3]]);
    expect(profileRange(bars, 60, 120, 60).bars).toEqual(bars.slice(0, 2));
  });

  it("handles an anchored profile inside the last candle and never includes a future candle", () => {
    const bars = [60, 120, 180].map(time => ({ ...up, time }));
    expect(profileRange(bars, 190, undefined, 60).bars).toEqual(bars.slice(2));
    expect(profileRange(bars, 240, undefined, 60).bars).toEqual([]);
    expect(profileRange(bars, 30, undefined, 60).partialHistory).toBe(true);
    expect(profileRange(bars, 120, 420, 60)).toEqual({ bars: bars.slice(1), partialHistory: true });
  });
});

it("uses calendar month ends when resolving saved anchors on monthly candles", () => {
  const month = (m: number, d = 1) => Date.UTC(2026, m - 1, d) / 1000;
  const bars = [1, 3].map(m => ({ ...up, time: month(m) }));
  expect(profileRange(bars, month(2), month(2, 25), 30 * 86400, 1).bars).toEqual([]);
  expect(profileRange(bars, month(3, 31), undefined, 30 * 86400, 1).bars).toEqual(bars.slice(1));
});

it("monthly tick range and traded range agree on the same bars (issue #20)", () => {
  const month = (m: number) => Date.UTC(2024, m - 1, 1) / 1000;
  const bars = [1, 2, 3].map((m) => ({ ...up, time: month(m) }));
  const start = month(1) + 14 * 86_400;
  const end = month(2) + 14 * 86_400;
  const traded = profileRange(bars, start, end, 30 * 86_400, 1);
  const tick = effectiveTickRange({ start, end }, bars, "1M");
  expect(traded.bars.map((b) => b.time)).toEqual(tick.rangeBars.map((b) => b.time));
  expect(tick.end).toBe(Date.UTC(2024, 2, 1) / 1000 - 1);
});

describe("volume profile value-area lines and row layouts (drawings-recon 04 P3)", () => {
  it("reports VAH/VAL prices matching the hand-calculated value area", () => {
    // Same reference as the first test: totals [35, 45, 35, 25], POC row 1,
    // value area rows 0–2 under TradingView's overshoot rule at the 60%
    // default (target 84: 45 + 35 = 80 is still below it, so the next
    // larger neighbour, row 0's 35, joins and overshoots to 115). VA low
    // is the bottom of row 0 (1) and VA high is the top of row 2 (4).
    const result = calculateVolumeProfile([up, { low: 1.5, high: 3.5, open: 3.5, close: 1.5, volume: 40 }], 4);
    expect(result).toMatchObject({
      kind: "profile",
      profile: { vaLow: 0, vaHigh: 2, vaLowPrice: 1, vaHighPrice: 4, pocPrice: 2.5 },
    });
  });

  it("takes the final row even when it overshoots the target (TV rule)", () => {
    // Totals [10, 100, 40, 40], sum 190, target 114 at the 60% default,
    // POC row 1 (100). The larger candidate above (40) is added even
    // though 100 + 40 = 140 overshoots the target — the area never stops
    // one row short of it.
    const row = (low: number, volume: number) => ({ low, high: low + 1, open: low, close: low + 1, volume });
    const result = calculateVolumeProfile([row(1, 10), row(2, 100), row(3, 40), row(4, 40)], 4);
    expect(result).toMatchObject({
      kind: "profile",
      profile: { vaLow: 1, vaHigh: 2, vaLowPrice: 2, vaHighPrice: 4, pocPrice: 2.5 },
    });
    if (result.kind === "profile") {
      const vaTotal = result.profile.up
        .slice(result.profile.vaLow, result.profile.vaHigh + 1)
        .reduce((a, u, i) => a + u + result.profile.down[result.profile.vaLow + i]!, 0);
      expect(vaTotal).toBe(140);
      expect(vaTotal).toBeGreaterThanOrEqual(114);
    }
  });

  it("breaks equal-volume ties toward the row closer to the POC (TV rule)", () => {
    // Totals [20, 20, 60, 50, 20, 20], sum 190, target 114 at the 60%
    // default, POC row 2 (60). Above (50) beats below (20) — add row 3,
    // total 110, still below target. Now above (20) ties below (20):
    // below is one row from the POC, above is two, so below wins — add
    // row 1, total 130, which overshoots the target, so stop. VA rows 1–3.
    const row = (low: number, volume: number) => ({ low, high: low + 1, open: low, close: low + 1, volume });
    const result = calculateVolumeProfile(
      [row(1, 20), row(2, 20), row(3, 60), row(4, 50), row(5, 20), row(6, 20)], 6,
    );
    expect(result).toMatchObject({
      kind: "profile",
      profile: { vaLow: 1, vaHigh: 3, vaLowPrice: 2, vaHighPrice: 5, pocPrice: 3.5 },
    });
  });

  it("ticks-per-row with row size = range/rows matches the rows layout", () => {
    const bars = [up, { low: 1.5, high: 3.5, open: 3.5, close: 1.5, volume: 40 }];
    const byRows = calculateVolumeProfile(bars, 4);
    const byTicks = calculateVolumeProfile(bars, 4, 60, undefined, { rowLayout: "ticksPerRow", rowSize: 1 });
    expect(byRows.kind).toBe("profile");
    expect(byTicks.kind).toBe("profile");
    if (byRows.kind === "profile" && byTicks.kind === "profile") {
      expect(byTicks.profile.up).toEqual(byRows.profile.up);
      expect(byTicks.profile.down).toEqual(byRows.profile.down);
      expect(byTicks.profile.vaHighPrice).toBe(byRows.profile.vaHighPrice);
      expect(byTicks.profile.vaLowPrice).toBe(byRows.profile.vaLowPrice);
    }
  });

  it("total mode conserves the combined volume per row", () => {
    const bars = [up, { low: 1.5, high: 3.5, open: 3.5, close: 1.5, volume: 40 }];
    const result = calculateVolumeProfile(bars, 4);
    expect(result.kind).toBe("profile");
    if (result.kind === "profile") {
      const totals = result.profile.up.map((u, i) => u + result.profile.down[i]!);
      expect(totals).toEqual([35, 45, 35, 25]);
      expect(totals.reduce((a, b) => a + b, 0)).toBe(140);
    }
  });

  it("a five-decimal forex range keeps its rows at the real tick size — a 0.01 tick collapses it to one row", () => {
    // The production EURUSD window (1m bars, 27–30 Nov 2026): the range is
    // 0.00781 wide, narrower than a single 0.01 tick.
    const bars = Array.from({ length: 24 }, (_, i) => {
      const mid = 1.08638 + ((1.09399 - 1.08638) * i) / 23;
      return { time: 1_700_000_000 + i * 60, open: mid, high: mid + 0.0001, low: mid - 0.0001, close: mid, volume: 100 };
    });
    const correct = calculateVolumeProfile(bars, 24, 60, 0.00001);
    expect(correct.kind).toBe("profile");
    if (correct.kind === "profile") {
      expect(correct.profile.up.length).toBe(24);
      expect(correct.profile.rowH).toBeCloseTo(0.00033, 5);
      expect(correct.profile.hi).toBeCloseTo(1.09409, 5);
      expect(correct.profile.lo).toBeCloseTo(1.08628, 5);
    }
    // The old fallback tick (0.01): the whole range fits in one tick, so
    // the profile becomes a single row — one solid up/down band on the
    // chart, with POC in the middle and VAH/VAL at the box edges.
    const collapsed = calculateVolumeProfile(bars, 24, 60, 0.01);
    expect(collapsed.kind).toBe("profile");
    if (collapsed.kind === "profile") {
      expect(collapsed.profile.up.length).toBe(1);
      expect(collapsed.profile.rowH).toBe(0.01);
      expect(collapsed.profile.vaHighPrice).toBeCloseTo(1.09628, 5);
      expect(collapsed.profile.pocPrice).toBeCloseTo(1.09128, 5);
    }
    // An unknown tick size degrades to equal slices, never a fabricated grid.
    const unknown = calculateVolumeProfile(bars, 24, 60, NaN);
    expect(unknown.kind).toBe("profile");
    if (unknown.kind === "profile") {
      expect(unknown.profile.up.length).toBe(24);
      expect(unknown.profile.rowH).toBeCloseTo(0.00781 / 24, 8);
    }
  });
});
