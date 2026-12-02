import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { calculateVolumeProfile } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { tickAlignedRows } from "../market/profileRows.ts";

/**
 * Live-TradingView row regression (FX:GBPUSD, 1 Dec 2026 01:00–23:30 UTC).
 *
 * Live TV (Rows 24, Up/Down, Values on): High 1.30939, Low 1.30099,
 * POC 1.30500, VAH 1.30519, VAL 1.30099, Total 258.56K (Up 122.35K,
 * Down 136.21K). Per-row Up x Down, top to bottom, as read off TV:
 * 743x865; 1.68Kx2.23K; 1.7Kx3.63K; 3.9Kx3.04K; 2.65Kx2.85K;
 * 6.25Kx5.95K; 9.42Kx9.79K; 6.76Kx7.1K; 2.07Kx2.09K; 1.39Kx620;
 * 3.59Kx2.87K; 10.01Kx10.04K; 11.97Kx15.3K (POC row 13);
 * 6.01Kx6.29K; 9.02Kx3.6K; 5.73Kx7.13K; 4.51Kx5.51K; 1.36Kx2K;
 * 2.4Kx4.38K; 3.06Kx3.23K; 2.93Kx3.38K; 12.59Kx13.88K;
 * 8.98Kx15.57K; 3.63Kx4.84K.
 *
 * Our rows come from the relay's own 1m series over the same window
 * (1,363 bars, total 258,554 — identical to the 15m total, so the data
 * is the same feed TV's FX:GBPUSD shows). Uniform overlap + the
 * stateful doji rule reproduces 22 of TV's 24 row totals to within
 * +-8 (TV's display rounds to K, so the centres are +-5) and the
 * per-row up split to within +-5.
 *
 * TWO ROWS DO NOT MATCH, and cannot be fixed by any allocation:
 * row 1 (bottom-up index 1) reads 30,550 here vs TV's 24,550, and
 * row 9 reads 6,616 here vs TV's 12,620 — equal and opposite (+6,000
 * / -6,004), and no bar spans rows 1-9 (max 1m range 81 ticks vs the
 * 245 ticks between them). Row 9 is infeasible outright: the total
 * volume of every 1m bar whose range touches row 9 is only 9,886,
 * less than TV's 12,620 — so TV's row 9 cannot be built from this
 * series by any range-confined allocation. The difference is a data
 * or read difference, not an allocation one; the parent must re-read
 * rows 1 and 9 on live TV. Because of it, our POC lands on row 1
 * (1.301515) instead of TV's row 11 (1.30500): with TV's row values
 * row 11's 27,270 would be the maximum.
 */

type Bar = { time: number; open: number; high: number; low: number; close: number; volume?: number };

const fixture = (name: string) =>
  JSON.parse(readFileSync(resolve(process.cwd(), `src/__tests__/fixtures/${name}`), "utf8")) as { bars: Bar[] };

/** TV's per-row up x down, bottom-up (index 0 = lowest price row). */
const TV_ROWS: Array<[number, number]> = [
  [3630, 4840],
  [8980, 15570],
  [12590, 13880],
  [2930, 3380],
  [3060, 3230],
  [2400, 4380],
  [1360, 2000],
  [4510, 5510],
  [5730, 7130],
  [9020, 3600],
  [6010, 6290],
  [11970, 15300],
  [10010, 10040],
  [3590, 2870],
  [1390, 620],
  [2070, 2090],
  [6760, 7100],
  [9420, 9790],
  [6250, 5950],
  [2650, 2850],
  [3900, 3040],
  [1700, 3630],
  [1680, 2230],
  [743, 865],
];

const ANOMALY_ROWS = new Set([1, 9]);

function frvpProfile() {
  const bars = fixture("fx-gbpusd-1m-2026-12-01.json").bars;
  const r = calculateVolumeProfile(bars, 24, 70, 0.00001);
  if (r.kind !== "profile") throw new Error(`expected a profile, got ${r.kind}`);
  return { bars, profile: r.profile };
}

describe("TradingView grid rule (tickAlignedRows)", () => {
  it("picks 35 ticks/row for 825 ticks / 24 rows — the row count closest to the request", () => {
    const grid = tickAlignedRows(1.30924, 1.30099, 24, 0.00001);
    expect(grid?.rows).toBe(24);
    expect(grid?.rowH).toBeCloseTo(0.00035, 10);
  });

  it("reproduces the help-page example: 100 ticks / 30 rows -> 3 ticks/row, 34 rows", () => {
    const grid = tickAlignedRows(1.001, 1.0, 30, 0.00001);
    expect(grid?.rows).toBe(34);
    expect(grid?.rowH).toBeCloseTo(0.00003, 10);
  });

  it("keeps 33 ticks/row for 781 ticks / 24 rows (24 rows)", () => {
    const grid = tickAlignedRows(1.30781, 1.3, 24, 0.00001);
    expect(grid?.rows).toBe(24);
    expect(grid?.rowH).toBeCloseTo(0.00033, 10);
  });
});

describe("FRVP rows vs live TradingView (1 Dec 2026 window)", () => {
  it("uses TV's 24-row grid: rowH 0.00035, low 1.30099, grid top 1.30939", () => {
    const { profile } = frvpProfile();
    expect(profile.up.length).toBe(24);
    expect(profile.rowH).toBeCloseTo(0.00035, 10);
    expect(profile.lo).toBeCloseTo(1.30099, 5);
    expect(profile.hi).toBeCloseTo(1.30924, 5);
    // TV's displayed High is the grid top, not the max bar high.
    expect(profile.lo + 24 * profile.rowH).toBeCloseTo(1.30939, 5);
  });

  it("matches 22 of TV's 24 row totals within +-10; rows 1 and 9 are the documented anomaly", () => {
    const { profile } = frvpProfile();
    for (let i = 0; i < 24; i++) {
      const ours = profile.up[i]! + profile.down[i]!;
      const tv = TV_ROWS[i]![0] + TV_ROWS[i]![1];
      if (ANOMALY_ROWS.has(i)) {
        expect(Math.abs(ours - tv)).toBeGreaterThan(5000);
      } else {
        expect(Math.abs(ours - tv)).toBeLessThanOrEqual(10);
      }
    }
    // The anomaly rows, pinned at our computed values.
    expect(profile.up[1]! + profile.down[1]!).toBeCloseTo(30550, 0);
    expect(profile.up[9]! + profile.down[9]!).toBeCloseTo(6616, 0);
  });

  it("matches TV's per-row up/down split within +-15 on the 22 non-anomaly rows", () => {
    const { profile } = frvpProfile();
    for (let i = 0; i < 24; i++) {
      if (ANOMALY_ROWS.has(i)) continue;
      expect(Math.abs(profile.up[i]! - TV_ROWS[i]![0])).toBeLessThanOrEqual(15);
      expect(Math.abs(profile.down[i]! - TV_ROWS[i]![1])).toBeLessThanOrEqual(15);
    }
    const upTotal = profile.up.reduce((a, b) => a + b, 0);
    const downTotal = profile.down.reduce((a, b) => a + b, 0);
    // TV's K-rounding accumulates across 24 rows (its up+down sums to
    // 258,538 vs the exact 258,554), so the totals get a +-30 band.
    expect(Math.abs(upTotal - 122353)).toBeLessThanOrEqual(30);
    expect(Math.abs(downTotal - 136185)).toBeLessThanOrEqual(30);
  });

  it("row 11 totals 27,270 — exactly TV's POC row", () => {
    const { profile } = frvpProfile();
    expect(profile.up[11]! + profile.down[11]!).toBeCloseTo(27270, 0);
  });

  it("row 9 is infeasible under any range-confined allocation: reachable volume 9,886 < TV 12,620", () => {
    const { bars, profile } = frvpProfile();
    const rowLow = profile.lo + 9 * profile.rowH;
    const rowHigh = rowLow + profile.rowH;
    const reachable = bars
      .filter((b) => b.low < rowHigh && b.high > rowLow)
      .reduce((a, b) => a + (b.volume ?? 0), 0);
    expect(reachable).toBeCloseTo(9886, -1);
    expect(reachable).toBeLessThan(TV_ROWS[9]![0] + TV_ROWS[9]![1]);
    // No single bar can move volume between rows 1 and 9: the widest
    // 1m bar spans 81 ticks, the gap between the rows is 245 ticks.
    const maxRangeTicks = Math.max(...bars.map((b) => (b.high - b.low) / 0.00001));
    expect(maxRangeTicks).toBeLessThan(245);
  });

  it("POC is row 1 (1.301515) only because of the rows 1/9 anomaly — TV's POC is row 11 (1.30500)", () => {
    const { profile } = frvpProfile();
    expect(profile.poc).toBe(1);
    expect(profile.pocPrice).toBeCloseTo(1.301515, 5);
    // With TV's row values, row 11's 27,270 would be the maximum.
    const tvTotals = TV_ROWS.map(([u, d]) => u + d);
    expect(Math.max(...tvTotals)).toBe(27270);
    expect(tvTotals.indexOf(27270)).toBe(11);
  });
});

describe("AVP (1 Dec 01:00 anchor) still matches live TV after the fix", () => {
  it("POC 1.30152, total 261,782 for the window to 00:24 UTC on 2 Dec", () => {
    const frvp = fixture("fx-gbpusd-1m-2026-12-01.json").bars;
    const dec2 = fixture("fx-gbpusd-1m-2026-12-02-00.json").bars.filter((b) => b.time < 1796171040);
    expect(dec2).toHaveLength(24);
    const r = calculateVolumeProfile([...frvp, ...dec2], 24, 70, 0.00001);
    if (r.kind !== "profile") throw new Error(`expected a profile, got ${r.kind}`);
    const total = r.profile.up.reduce((a, b) => a + b, 0) + r.profile.down.reduce((a, b) => a + b, 0);
    expect(r.profile.poc).toBe(1);
    expect(r.profile.pocPrice).toBeCloseTo(1.30152, 4);
    expect(total).toBeCloseTo(261782, 0);
    expect(r.profile.vaHighPrice).toBeCloseTo(1.30554, 5);
    expect(r.profile.vaLowPrice).toBeCloseTo(1.30099, 5);
  });
});
