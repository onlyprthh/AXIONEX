import { describe, expect, it } from "vitest";
import { calculateVolumeProfile, profileRange } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { effectiveTickRange } from "../market/tickVolume.ts";

const up = { low: 1, high: 5, open: 1, close: 5, volume: 100 };

describe("volume profiles", () => {
  it("matches a hand-calculated overlap reference, conserving both directional totals", () => {
    const result = calculateVolumeProfile([up, { low: 1.5, high: 3.5, open: 3.5, close: 1.5, volume: 40 }], 4);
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
    expect(bounded.kind === "profile" && bounded.profile.up.length).toBe(500);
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
