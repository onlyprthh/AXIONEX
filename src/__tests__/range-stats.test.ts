import { describe, expect, it } from "vitest";
import { rangeStats, resolveRangeStatsFields } from "../lib/chart-plugins/drawing-tools/range-stats.ts";

const T0 = 1_700_000_000;
const HOUR = 3600;
const priceFormat = (p: number) =>
  p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 102 hourly bars, each with volume 890 (total 90,780). */
const bars = Array.from({ length: 102 }, (_, i) => ({ time: T0 + i * HOUR, volume: 890 }));

describe("rangeStats (drawings-recon 03 §5)", () => {
  it("pins the live-demo numbers", () => {
    const s = rangeStats({
      prices: [65073.6, 62685.83],
      times: [T0, T0 + 101 * HOUR],
      bars,
      tickSize: 0.01,
      priceFormat,
      showPrice: true,
      showTime: true,
    });
    expect(s.dp).toBeCloseTo(-2387.77, 9);
    expect(s.pct).toBeCloseTo(-3.67, 2);
    expect(s.ticks).toBe(-238777);
    expect(s.barCount).toBe(101);
    expect(s.span).toBe("4d 5h");
    expect(s.volume).toBe(90780);
    expect(s.partialVolume).toBe(false);
    expect(s.partialHistory).toBe(false);
    expect(s.lines).toEqual([
      "−2,387.77 (−3.67%) −238,777",
      "101 bars, 4d 5h",
      "Vol 90.78 K",
    ]);
  });

  it("never reports a negative count or span for reversed anchors", () => {
    const s = rangeStats({
      prices: [62685.83, 65073.6],
      times: [T0 + 101 * HOUR, T0],
      bars,
      tickSize: 0.01,
      priceFormat,
      showPrice: true,
      showTime: true,
    });
    expect(s.barCount).toBe(101);
    expect(s.span).toBe("4d 5h");
    expect(s.lines[1]).toBe("101 bars, 4d 5h");
  });

  it("shows — for the percentage when the first price is 0, never Infinity%", () => {
    const s = rangeStats({
      prices: [0, 100],
      times: [T0, T0 + HOUR],
      bars,
      tickSize: 0.01,
      priceFormat,
      showPrice: true,
      showTime: true,
    });
    expect(s.pct).toBeNull();
    expect(s.lines[0]).toBe("100.00 (—) 10,000");
    expect(s.lines[0]).not.toContain("Infinity");
  });

  it("renders a zero-length range as '0 bars, 0s' with no dangling comma", () => {
    const s = rangeStats({
      prices: [100, 100],
      times: [T0, T0],
      bars,
      tickSize: 0.01,
      priceFormat,
      showPrice: true,
      showTime: true,
    });
    expect(s.lines).toContain("0 bars, 0s");
    expect(s.lines.join(" ")).not.toMatch(/,\s*$/);
  });

  it("omits the Vol line when no bar has volume, and never shows Vol 0", () => {
    const noVol = bars.map((b) => ({ time: b.time, volume: 0 }));
    const s = rangeStats({
      prices: [100, 101],
      times: [T0, T0 + HOUR],
      bars: noVol,
      tickSize: 0.01,
      priceFormat,
      showPrice: true,
      showTime: true,
    });
    expect(s.lines.some((l) => l.startsWith("Vol"))).toBe(false);
    expect(s.partialVolume).toBe(false);
  });

  it("labels a mixed range as partial volume instead of understating it", () => {
    const mixed = bars.map((b, i) => (i % 2 === 0 ? b : { time: b.time }));
    const s = rangeStats({
      prices: [100, 101],
      times: [T0, T0 + 101 * HOUR],
      bars: mixed,
      tickSize: 0.01,
      priceFormat,
      showPrice: false,
      showTime: true,
    });
    expect(s.partialVolume).toBe(true);
    expect(s.lines).toContain("Partial volume · 51/102 bars");
  });

  it("shows Vol N/A when no bar carries volume data at all (never Vol 0)", () => {
    // Deriv forex bars have no volume field: unavailable volume reads N/A.
    const noVolumeField = bars.map((b) => ({ time: b.time }));
    const s = rangeStats({
      prices: [100, 101],
      times: [T0, T0 + HOUR],
      bars: noVolumeField,
      tickSize: 0.01,
      priceFormat,
      showPrice: true,
      showTime: true,
    });
    expect(s.volumeBars).toBe(0);
    expect(s.volumeMissingBars).toBe(2);
    expect(s.lines).toContain("Vol N/A");
    expect(s.lines.join(" ")).not.toMatch(/Vol 0\b/);
  });

  it("shows Vol + Partial for a mixed range, never N/A", () => {
    const mixed = bars.map((b, i) => (i % 2 === 0 ? b : { time: b.time }));
    const s = rangeStats({
      prices: [100, 101],
      times: [T0, T0 + 101 * HOUR],
      bars: mixed,
      tickSize: 0.01,
      priceFormat,
      showPrice: false,
      showTime: true,
    });
    expect(s.lines).toContain("Vol 45.39 K");
    expect(s.lines).toContain("Partial volume · 51/102 bars");
    expect(s.lines).not.toContain("Vol N/A");
  });

  it("shows Vol N/A for reversed anchors with no volume, counts stay non-negative", () => {
    const noVolumeField = bars.map((b) => ({ time: b.time }));
    const s = rangeStats({
      prices: [101, 100],
      times: [T0 + 101 * HOUR, T0],
      bars: noVolumeField,
      tickSize: 0.01,
      priceFormat,
      showPrice: true,
      showTime: true,
    });
    expect(s.barCount).toBe(101);
    expect(s.lines).toContain("Vol N/A");
    expect(s.lines[1]).toBe("101 bars, 4d 5h");
  });

  it("weekend-spanning range with no volume shows Vol N/A and no partial-history flag", () => {
    const noVolumeField = bars.map((b) => ({ time: b.time }));
    const s = rangeStats({
      prices: [100, 101],
      times: [T0, T0 + 101 * HOUR],
      bars: noVolumeField,
      tickSize: 0.01,
      priceFormat,
      showPrice: false,
      showTime: true,
    });
    expect(s.partialHistory).toBe(false);
    expect(s.lines).toContain("Vol N/A");
    expect(s.lines).not.toContain("Partial history · loaded bars only");
  });

  it("labels a range that reaches past the loaded bars as partial history", () => {
    const s = rangeStats({
      prices: [100, 101],
      times: [T0 - 10 * HOUR, T0 + HOUR],
      bars,
      tickSize: 0.01,
      priceFormat,
      showPrice: false,
      showTime: true,
    });
    expect(s.partialHistory).toBe(true);
    expect(s.lines).toContain("Partial history · loaded bars only");
  });

  it("does not flag a weekend-spanning range as partial history", () => {
    // 102 hourly bars cover 4d 5h of wall clock; the bars are all loaded,
    // so the range is complete even though the span implies more bars.
    const s = rangeStats({
      prices: [100, 101],
      times: [T0, T0 + 101 * HOUR],
      bars,
      tickSize: 0.01,
      priceFormat,
      showPrice: false,
      showTime: true,
    });
    expect(s.partialHistory).toBe(false);
  });
});

describe("rangeStats checklist (live-TV settings test, 29 Nov 2026)", () => {
  const base = {
    prices: [65073.6, 62685.83] as const,
    times: [T0, T0 + 101 * HOUR] as const,
    bars,
    tickSize: 0.01,
    priceFormat,
    showPrice: true,
    showTime: true,
  };

  it("hides unchecked rows and keeps the numeric fields computed", () => {
    const s = rangeStats({ ...base, fields: { pct: false, volume: false } });
    expect(s.lines).toEqual(["−2,387.77 −238,777", "101 bars, 4d 5h"]);
    // The numbers stay computed — re-checking a row restores it.
    expect(s.pct).toBeCloseTo(-3.67, 2);
    expect(s.volume).toBe(90780);
  });

  it("drops a line whose every part is unchecked", () => {
    const s = rangeStats({ ...base, fields: { price: false, pct: false, pips: false } });
    expect(s.lines).toEqual(["101 bars, 4d 5h", "Vol 90.78 K"]);
    const t = rangeStats({ ...base, fields: { bars: false, datetime: false } });
    expect(t.lines).toEqual(["−2,387.77 (−3.67%) −238,777", "Vol 90.78 K"]);
  });

  it("hides the Vol N/A line too when Volume is unchecked", () => {
    const noVolumeField = bars.map((b) => ({ time: b.time }));
    const s = rangeStats({ ...base, bars: noVolumeField, fields: { volume: false } });
    expect(s.lines).not.toContain("Vol N/A");
    expect(s.lines).toEqual(["−2,387.77 (−3.67%) −238,777", "101 bars, 4d 5h"]);
  });

  it("keeps the partial-history line even when every stats row is off", () => {
    const s = rangeStats({
      ...base,
      times: [T0 - 10 * HOUR, T0 + HOUR] as const,
      fields: { price: false, pct: false, pips: false, bars: false, datetime: false, volume: false },
    });
    expect(s.lines).toEqual(["Partial history · loaded bars only"]);
  });
});

describe("resolveRangeStatsFields (legacy toggle fallback)", () => {
  it("prefers the checklist when present", () => {
    expect(resolveRangeStatsFields({ statsFields: { pct: false }, rangeShowVolume: false })).toEqual({ pct: false });
  });

  it("turns every row off for a legacy Show statistics off", () => {
    expect(resolveRangeStatsFields({ rangeShowStats: false })).toEqual({
      price: false, pct: false, pips: false, bars: false, datetime: false, volume: false,
    });
  });

  it("turns only Volume off for a legacy Volume off", () => {
    expect(resolveRangeStatsFields({ rangeShowVolume: false })).toEqual({ volume: false });
  });

  it("is all-on for a drawing with neither", () => {
    expect(resolveRangeStatsFields({})).toEqual({});
  });
});
