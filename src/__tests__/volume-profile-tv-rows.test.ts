import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { calculateVolumeProfile } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { profileLevelIndices, tickAlignedRows } from "../market/profileRows.ts";

/**
 * Live-TradingView row regression (FX:GBPUSD, 1 Dec 2026 01:00–23:30 UTC).
 *
 * Live TV (Rows 24, Up/Down, Values on): High 1.30939, Low 1.30099,
 * POC 1.30500, VAH 1.30519, VAL 1.30099, Total 258.56K (Up 122.35K,
 * Down 136.21K). Per-row Up x Down, top to bottom, as read off TV:
 * 743x865; 1.68Kx2.23K; 1.7Kx3.63K; 3.9Kx3.04K; 2.65Kx2.85K;
 * 6.25Kx5.95K; 9.42Kx9.79K; 6.76Kx7.1K; 2.07Kx2.09K; 1.39Kx620;
 * 3.59Kx2.87K; 10.01Kx10.04K; 11.97Kx15.3K (POC row 13);
 * 6.01Kx6.29K; 3.02Kx3.6K; 5.73Kx7.13K; 4.51Kx5.51K; 1.36Kx2K;
 * 2.4Kx4.38K; 3.06Kx3.23K; 2.93Kx3.38K; 12.59Kx13.88K;
 * 14.98Kx15.57K; 3.63Kx4.84K.
 *
 * Re-read provenance (2 Dec ~07:05 IST): the first reading misread two
 * Up values — top-down row 23 (8.98K → actually 14.98K) and row 15
 * (9.02K → actually 3.02K). Two reads 6 min apart, stable; the
 * corrected rows sum exactly to the relay total 258,554. There is no
 * "rows 1/9 anomaly": our 24 rows match TV's exactly, all within ±10
 * (TV's display rounds to K, so the centres are ±5).
 *
 * Our rows come from the relay's own 1m series over the same window
 * (1,363 bars, total 258,554 — identical to the 15m total, so the data
 * is the same feed TV's FX:GBPUSD shows). Uniform overlap + the
 * stateful doji rule reproduces every row.
 *
 * POC (known limitation, honest): our POC is the max row's centre
 * (row 1, 1.301515). TV's POC is row 11 (1.30500) — a tick-level
 * price peak, NOT the max row (TV's max row is row 1, 30.55K) — and
 * no 1m-derived rule recovers it on both windows: fresh FRVPs drawn
 * at 1h and 5m over the same window also read POC 1.30500 (probe
 * 2 Dec ~07:40 IST). The POC price needs tick data; do not fake it.
 */

type Bar = { time: number; open: number; high: number; low: number; close: number; volume?: number };

const fixture = (name: string) =>
  JSON.parse(readFileSync(resolve(process.cwd(), `src/__tests__/fixtures/${name}`), "utf8")) as { bars: Bar[] };

/** TV's per-row up x down, bottom-up (index 0 = lowest price row). */
const TV_ROWS: Array<[number, number]> = [
  [3630, 4840],
  [14980, 15570],
  [12590, 13880],
  [2930, 3380],
  [3060, 3230],
  [2400, 4380],
  [1360, 2000],
  [4510, 5510],
  [5730, 7130],
  [3020, 3600],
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

function frvpProfile() {
  const bars = fixture("fx-gbpusd-1m-2026-12-01.json").bars;
  const r = calculateVolumeProfile(bars, 24, 60, 0.00001);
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

  it("matches all 24 of TV's row totals within +-10", () => {
    const { profile } = frvpProfile();
    for (let i = 0; i < 24; i++) {
      const ours = profile.up[i]! + profile.down[i]!;
      const tv = TV_ROWS[i]![0] + TV_ROWS[i]![1];
      expect(Math.abs(ours - tv)).toBeLessThanOrEqual(10);
    }
    // The two rows the first TV reading misread, pinned at our values.
    expect(profile.up[1]! + profile.down[1]!).toBeCloseTo(30550, 0);
    expect(profile.up[9]! + profile.down[9]!).toBeCloseTo(6616, 0);
    // The corrected rows sum exactly to the relay total.
    const total = profile.up.reduce((a, b) => a + b, 0) + profile.down.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(258554, 6);
  });

  it("matches TV's per-row up/down split within +-15 on all 24 rows", () => {
    const { profile } = frvpProfile();
    for (let i = 0; i < 24; i++) {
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

  it("row 11 totals 27,270 — TV's POC row", () => {
    const { profile } = frvpProfile();
    expect(profile.up[11]! + profile.down[11]!).toBeCloseTo(27270, 0);
  });

  it("POC is the max row (row 1, 1.301515); TV's POC is row 11 (1.30500), a tick-level peak", () => {
    const { profile } = frvpProfile();
    expect(profile.poc).toBe(1);
    expect(profile.pocPrice).toBeCloseTo(1.301515, 5);
    // TV's own rows: the max row is row 1 (30,550), yet TV labels row
    // 11 (27,270) the POC. POC on TV is a price level — the tick-level
    // peak — not the max row, and no 1m-derived rule recovers it (fresh
    // FRVPs drawn at 1h and 5m over the same window also read POC
    // 1.30500, probe 2 Dec ~07:40 IST). Known limitation: needs tick
    // data. This test pins the honest current behaviour, not a fix.
    const tvTotals = TV_ROWS.map(([u, d]) => u + d);
    expect(Math.max(...tvTotals)).toBe(30550);
    expect(tvTotals.indexOf(30550)).toBe(1);
    expect(tvTotals[11]).toBe(27270);
  });

  it("value area seeded at TV's POC row 11 spans rows 1–13 (overshoot rule at 60%)", () => {
    const { profile } = frvpProfile();
    const totals = profile.up.map((v, i) => v + profile.down[i]!);
    const levels = profileLevelIndices(totals, 60, 11);
    expect(levels?.poc).toBe(11);
    expect(levels?.vaLow).toBe(1);
    expect(levels?.vaHigh).toBe(13);
    // Prices: VAL = lo + 1 row (1.30134), VAH = lo + 14 rows (1.30589).
    expect(profile.lo + levels!.vaLow * profile.rowH).toBeCloseTo(1.30134, 5);
    expect(profile.lo + (levels!.vaHigh + 1) * profile.rowH).toBeCloseTo(1.30589, 5);
    // End to end, the FRVP value area follows the POC row: it is seeded
    // at the max row (row 1) until tick data identifies the true POC
    // row (row 11), so the end-to-end VA is rows 0–11, not 1–13.
    expect(profile.vaLow).toBe(0);
    expect(profile.vaHigh).toBe(11);
  });
});

describe("AVP (1 Dec 01:00 anchor) still matches live TV after the fix", () => {
  it("POC 1.30152, total 261,782, VA rows 0–11 for the window to 00:24 UTC on 2 Dec", () => {
    const frvp = fixture("fx-gbpusd-1m-2026-12-01.json").bars;
    const dec2 = fixture("fx-gbpusd-1m-2026-12-02-00.json").bars.filter((b) => b.time < 1796171040);
    expect(dec2).toHaveLength(24);
    const r = calculateVolumeProfile([...frvp, ...dec2], 24, 60, 0.00001);
    if (r.kind !== "profile") throw new Error(`expected a profile, got ${r.kind}`);
    const total = r.profile.up.reduce((a, b) => a + b, 0) + r.profile.down.reduce((a, b) => a + b, 0);
    expect(r.profile.poc).toBe(1);
    expect(r.profile.pocPrice).toBeCloseTo(1.30152, 4);
    expect(total).toBeCloseTo(261782, 0);
    // Overshoot rule at 60% (TV's default): VA rows 0–11.
    expect(r.profile.vaLow).toBe(0);
    expect(r.profile.vaHigh).toBe(11);
    expect(r.profile.vaHighPrice).toBeCloseTo(1.30519, 5);
    expect(r.profile.vaLowPrice).toBeCloseTo(1.30099, 5);
  });
});
