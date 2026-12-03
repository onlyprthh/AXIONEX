import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ISeriesApi, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import { calculateVolumeProfile } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { toChartTime } from "../lib/chart-time.ts";
import { tickVolumeProfile, type DerivTick } from "../market/tickVolume.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

/**
 * Value-area percent default regression (2 Dec 2026, corrected 3 Dec 2026
 * by A-029).
 *
 * Premise correction (2 Dec): the live FX:GBPUSD volume profiles have NO
 * stored `profileValueArea` (null in Supabase `public.drawings` — zero
 * drawings anywhere carry the field), and both computation paths fell back
 * to the shared 60% default when it is undefined. The settings dialog used
 * to display a stale literal 70 for such drawings (`drawing.profileValueArea
 * ?? 70`), showing a value the profile never computed at. The dialog now
 * displays the per-tool default.
 *
 * A-029 correction (3 Dec, live TradingView capture): the default is
 * PER TOOL — FRVP 60, AVP 62. An AVP with no stored value now computes at
 * 62% (rows 0–12 on this fixture, VAH 1.30554), resolved at the call sites
 * via profileValueAreaFor; the shared function-level default in
 * calculateVolumeProfile stays 60. The FRVP path below still pins 60%.
 *
 * These tests pin the effective percent on every path for an undefined
 * profileValueArea — chart-bar (resolveDrawing), LTF backfill job
 * (calculateVolumeProfile as useProfileTickBackfill calls it — now with
 * the per-tool value resolved), and tick (tickVolumeProfile) — and pin
 * the dialog display at the per-tool default (see
 * drawing-settings-dialog.test.tsx and volume-profile-defaults-a029.test.tsx).
 * No test here asserts 70% for these drawings: 70% would REGRESS the AVP
 * away from live TV (overshoot at 70% from the max-row POC gives rows
 * 0–13, VAH 1.30589).
 *
 * The FRVP's remaining gap vs live TV (TV rows 1–13, VAH 1.30589 /
 * VAL 1.30134) is the known POC-seed limitation, not a percent bug:
 * TV seeds its VA at its tick-level POC (row 11); we seed at the
 * max-row POC (row 1). It is documented in volume-profile-tv-rows.test.ts
 * and is NOT asserted here.
 */

type Bar = { time: number; open: number; high: number; low: number; close: number; volume?: number };

const fixtureBars = (): Bar[] =>
  (JSON.parse(readFileSync(resolve(process.cwd(), "src/__tests__/fixtures/fx-gbpusd-1m-2026-12-01.json"), "utf8")) as { bars: Bar[] }).bars;

/** Resolve one drawing against the 1 Dec 1m fixture through the chart-bar path. */
function resolveOnFixture(drawing: DrawingLine) {
  const bars = fixtureBars();
  const first = bars[0]!;
  const chart = {
    timeScale: () => ({ timeToCoordinate: (time: number) => (time - toChartTime(first.time)) / 1000 }),
    paneSize: () => ({ width: 640, height: 480 }),
    options: () => ({ layout: { background: { type: "solid", color: "#101113" } } }),
  };
  const series = {
    subscribeDataChanged: vi.fn(),
    data: () => bars.map((bar) => ({ ...bar, time: toChartTime(bar.time) })),
    options: () => ({ priceFormat: { minMove: 0.00001 } }),
    priceToCoordinate: (price: number) => 480 - (price - 1.30099) * 20000,
    priceFormatter: () => ({ format: (v: number) => String(v) }),
  };
  const primitive = new DrawingsPrimitive();
  primitive.attached({ chart, series, requestUpdate: vi.fn() } as unknown as SeriesAttachedParameter<Time>);
  primitive.setVolumeSeries({
    subscribeDataChanged: vi.fn(),
    data: () => bars.map((bar) => ({ time: toChartTime(bar.time), value: bar.volume })),
  } as unknown as ISeriesApi<SeriesType>);
  const ctx = primitive.resolveContext();
  return primitive.resolveDrawing(drawing, ctx, "normal");
}

function profileOf(entry: ReturnType<typeof resolveOnFixture>) {
  const result = entry.volumeProfile?.result;
  expect(result?.kind).toBe("profile");
  if (result?.kind !== "profile") throw new Error(`expected a profile, got ${result?.kind}`);
  return result.profile;
}

describe("undefined profileValueArea computes the value area at the tool default (FRVP 60%, AVP 62%)", () => {
  it("chart-bar path (resolveDrawing): FRVP with no stored value area gives VA rows 0–11", () => {
    const bars = fixtureBars();
    const first = bars[0]!;
    const last = bars.at(-1)!;
    const drawing: DrawingLine = {
      id: "frvp-no-va",
      type: "frvp",
      price: first.close,
      color: "#2962ff",
      points: [
        { time: first.time, price: first.high },
        { time: last.time, price: last.low },
      ],
      profileRows: 24,
      // No profileValueArea — exactly what the live drawings store.
    };
    const profile = profileOf(resolveOnFixture(drawing));
    expect(profile.vaLow).toBe(0);
    expect(profile.vaHigh).toBe(11);
    expect(profile.vaHighPrice).toBeCloseTo(1.30519, 5);
    expect(profile.vaLowPrice).toBeCloseTo(1.30099, 5);
    expect(profile.pocPrice).toBeCloseTo(1.301515, 5);
    // And it agrees with the same computation at an explicit 60.
    const direct = calculateVolumeProfile(bars, 24, 60, 0.00001);
    if (direct.kind !== "profile") throw new Error(`expected a profile, got ${direct.kind}`);
    expect(profile.vaLow).toBe(direct.profile.vaLow);
    expect(profile.vaHigh).toBe(direct.profile.vaHigh);
    expect(profile.vaHighPrice).toBeCloseTo(direct.profile.vaHighPrice, 10);
    expect(profile.vaLowPrice).toBeCloseTo(direct.profile.vaLowPrice, 10);
  });

  it("chart-bar path (resolveDrawing): AVP with no stored value area computes at 62% → rows 0–12 (A-029 live capture)", () => {
    const bars = fixtureBars();
    const first = bars[0]!;
    const drawing: DrawingLine = {
      id: "avp-no-va",
      type: "avp",
      price: first.close,
      color: "#2962ff",
      points: [{ time: first.time, price: first.high }],
      profileRows: 24,
      // No profileValueArea — exactly what the live drawings store.
    };
    const profile = profileOf(resolveOnFixture(drawing));
    expect(profile.vaLow).toBe(0);
    expect(profile.vaHigh).toBe(12);
    expect(profile.vaHighPrice).toBeCloseTo(1.30554, 5);
    expect(profile.vaLowPrice).toBeCloseTo(1.30099, 5);
    // And it agrees with the same computation at an explicit 62.
    const direct = calculateVolumeProfile(bars, 24, 62, 0.00001);
    if (direct.kind !== "profile") throw new Error(`expected a profile, got ${direct.kind}`);
    expect(profile.vaLow).toBe(direct.profile.vaLow);
    expect(profile.vaHigh).toBe(direct.profile.vaHigh);
    expect(profile.vaHighPrice).toBeCloseTo(direct.profile.vaHighPrice, 10);
    expect(profile.vaLowPrice).toBeCloseTo(direct.profile.vaLowPrice, 10);
  });

  it("LTF backfill path: calculateVolumeProfile called directly with undefined still falls back to the shared 60% function default", () => {
    const bars = fixtureBars();
    // The function-level default is 60; the per-tool resolution happens
    // at the call sites via profileValueAreaFor (useProfileTickBackfill
    // passes the resolved value — AVP 62, FRVP 60 — never raw undefined).
    const result = calculateVolumeProfile(bars, 24, undefined, 0.00001);
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") throw new Error(`expected a profile, got ${result.kind}`);
    expect(result.profile.vaLow).toBe(0);
    expect(result.profile.vaHigh).toBe(11);
    expect(result.profile.vaHighPrice).toBeCloseTo(1.30519, 5);
    expect(result.profile.vaLowPrice).toBeCloseTo(1.30099, 5);
    // Identical to an explicit 60 — the undefined fallback is 60, not 70.
    const at60 = calculateVolumeProfile(bars, 24, 60, 0.00001);
    if (at60.kind !== "profile") throw new Error(`expected a profile, got ${at60.kind}`);
    expect(result.profile.vaLow).toBe(at60.profile.vaLow);
    expect(result.profile.vaHigh).toBe(at60.profile.vaHigh);
    expect(result.profile.up).toEqual(at60.profile.up);
    expect(result.profile.down).toEqual(at60.profile.down);
  });

  it("tick path: tickVolumeProfile with no valueArea equals explicit 60 and differs from 70", () => {
    // Synthetic ticks whose row totals are [40, 100, 40, 40] over 4 rows
    // (bars 1.099–1.101, tickSize 0.00001 → rowH 0.0005). Overshoot from
    // the POC row (row 1, 100 ticks): at 60% (target 132) the VA is rows
    // 1–2; at 70% (target 154) it expands to rows 0–2 — so the two
    // percents are distinguishable here.
    const T0 = 1_700_000_000;
    const bars = [0, 1, 2, 3, 4, 5].map((i) => ({
      time: T0 + i * 3600,
      open: 1.1,
      high: 1.101,
      low: 1.099,
      close: 1.1005,
    }));
    const rowPrices = [1.09925, 1.09975, 1.10025, 1.10075];
    const rowCounts = [40, 100, 40, 40];
    const ticks: DerivTick[] = [];
    rowPrices.forEach((price, row) => {
      for (let i = 0; i < rowCounts[row]!; i++) ticks.push({ time: T0 + 10 + ticks.length, price });
    });
    const base = {
      ticks,
      bars,
      timeframe: "1h",
      rows: 4,
      tickSize: 0.00001,
      derivSymbol: "frxEURUSD",
      provider: "deriv",
      rangeStart: T0,
      rangeEnd: T0 + 5 * 3600 + 3599,
      requestsUsed: 1,
      truncated: false,
      fetchedAt: 1_700_010_000_000,
    };
    const { profile: undef } = tickVolumeProfile(base);
    const { profile: at60 } = tickVolumeProfile({ ...base, valueArea: 60 });
    const { profile: at70 } = tickVolumeProfile({ ...base, valueArea: 70 });
    expect(undef).not.toBeNull();
    expect(at60).not.toBeNull();
    expect(at70).not.toBeNull();
    expect(undef!.up.map((u, i) => u + undef!.down[i]!)).toEqual([40, 100, 40, 40]);
    // Undefined falls back to 60: identical VA to an explicit 60.
    expect(undef!.vaLow).toBe(1);
    expect(undef!.vaHigh).toBe(2);
    expect(undef!.vaLow).toBe(at60!.vaLow);
    expect(undef!.vaHigh).toBe(at60!.vaHigh);
    expect(undef!.vaHighPrice).toBeCloseTo(at60!.vaHighPrice, 10);
    expect(undef!.vaLowPrice).toBeCloseTo(at60!.vaLowPrice, 10);
    expect(undef!.up).toEqual(at60!.up);
    expect(undef!.down).toEqual(at60!.down);
    // …and NOT to 70: at 70% the VA expands one row further down.
    expect(at70!.vaLow).toBe(0);
    expect(at70!.vaHigh).toBe(2);
    expect(undef!.vaLow).not.toBe(at70!.vaLow);
  });
});
