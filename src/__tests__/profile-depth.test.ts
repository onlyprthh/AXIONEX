import { describe, expect, it } from "vitest";
import {
  calculateVolumeProfile,
  tickAlignedRows,
} from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { resolveLtfFetchSnapshot, selectLtfGranularity, verifyLtfCompleteness, type LtfProvenance } from "../market/ltfProfile.ts";
import { tickVolumeProfile } from "../market/tickVolume.ts";
import { schemaDefaultsFor } from "../pages/trading/drawing-settings-schema.ts";

/**
 * Volume-profile depth pass (profile-depth P2, P4–P7): TradingView's
 * lower-timeframe profile calculation, POC default black, Number-of-Rows
 * tick-rounding, uniform overlap allocation with the stateful doji rule,
 * and independent rows-layout values.
 */
describe("POC default colour (profile-depth P4, A-029)", () => {
  it("defaults the POC line to dark red #801922, TradingView's default — not gold, not black", () => {
    expect(schemaDefaultsFor("frvp").profilePocColor).toBe("#801922");
    expect(schemaDefaultsFor("avp").profilePocColor).toBe("#801922");
  });
});

describe("Number-of-Rows tick-rounding (profile-depth P5)", () => {
  it("follows TradingView's worked example: 100 ticks, Rows 30 → 3 ticks/row → 34 rows", () => {
    expect(tickAlignedRows(2, 1, 30, 0.01)).toEqual({ rows: 34, rowH: 0.03 });
    const result = calculateVolumeProfile(
      [{ low: 1, high: 2, open: 1, close: 2, volume: 100 }],
      30, 70, 0.01,
    );
    expect(result.kind).toBe("profile");
    if (result.kind === "profile") {
      expect(result.profile.up.length).toBe(34);
      expect(result.profile.rowH).toBeCloseTo(0.03, 10);
    }
  });

  it("keeps exact divisions unchanged", () => {
    expect(tickAlignedRows(5, 1, 4, 0.01)).toEqual({ rows: 4, rowH: 1 });
    const result = calculateVolumeProfile(
      [{ low: 1, high: 5, open: 1, close: 5, volume: 100 }],
      4, 70, 0.01,
    );
    expect(result.kind).toBe("profile");
    if (result.kind === "profile") {
      expect(result.profile.up.length).toBe(4);
      expect(result.profile.rowH).toBe(1);
    }
  });

  it("keeps exact equal slices when the tick size is unknown", () => {
    expect(tickAlignedRows(5, 1, 4, NaN)).toBeNull();
    const result = calculateVolumeProfile(
      [{ low: 1, high: 5, open: 1, close: 5, volume: 100 }],
      4, 70, NaN,
    );
    expect(result.kind).toBe("profile");
    if (result.kind === "profile") {
      expect(result.profile.up.length).toBe(4);
      expect(result.profile.rowH).toBe(1);
    }
  });

  it("aligns tick profiles to the same rows as traded profiles", () => {
    const ticks = Array.from({ length: 101 }, (_, i) => ({ time: i, price: 1 + i * 0.01 }));
    const { profile } = tickVolumeProfile({
      ticks,
      bars: [{ time: 0, open: 1, high: 2, low: 1, close: 2 }],
      timeframe: "1m",
      rows: 30,
      tickSize: 0.01,
      derivSymbol: "frxEURUSD",
      provider: "deriv",
      rangeStart: 0,
      rangeEnd: 59,
      requestsUsed: 1,
      truncated: false,
      fetchedAt: 0,
    });
    expect(profile?.up.length).toBe(34);
    expect(profile?.rowH).toBeCloseTo(0.03, 10);
  });
});

describe("uniform volume split (profile-depth P6)", () => {
  it("spreads a wicky bar's volume uniformly across its whole range, conserving the total", () => {
    // Bar [1,5], open 2 close 3 (up), volume 100, 4 rows: uniform
    // overlap puts 25 in every row, all up — the body/wick split used
    // to weight the body 1x and each wick 2x, which put the POC on the
    // wrong row against live TradingView (FX:GBPUSD 1 Dec 2026).
    const result = calculateVolumeProfile(
      [{ low: 1, high: 5, open: 2, close: 3, volume: 100 }],
      4, 70, 0.01,
    );
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") return;
    const { up, down } = result.profile;
    expect(up).toEqual([25, 25, 25, 25]);
    expect(down).toEqual([0, 0, 0, 0]);
    const totals = up.map((u, i) => u + down[i]!);
    expect(totals.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
  });

  it("keeps a zero-body bar fully directional instead of splitting it 50/50", () => {
    // Doji with an upper wick: close == open and no previous non-doji
    // bar, so the stateful doji rule defaults it down (whole volume down).
    const result = calculateVolumeProfile(
      [{ low: 2, high: 3, open: 2, close: 2, volume: 80 }],
      2, 70, 0.01,
    );
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") return;
    expect(result.profile.up).toEqual([0, 0]);
    expect(result.profile.down).toEqual([40, 40]);
  });

  it("a doji inherits the previous non-doji direction", () => {
    // Up bar then a doji then a down bar: the doji's volume goes up.
    const result = calculateVolumeProfile(
      [
        { low: 1, high: 2, open: 1, close: 2, volume: 60 },
        { low: 1, high: 2, open: 1.5, close: 1.5, volume: 60 },
        { low: 1, high: 2, open: 2, close: 1, volume: 60 },
      ],
      1, 70, 0.01,
    );
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") return;
    expect(result.profile.up).toEqual([120]);
    expect(result.profile.down).toEqual([60]);
  });

  it("allocates a wickless bar exactly as before", () => {
    const result = calculateVolumeProfile(
      [{ low: 1, high: 5, open: 1, close: 5, volume: 100 }],
      4, 70, 0.01,
    );
    expect(result.kind).toBe("profile");
    if (result.kind === "profile") expect(result.profile.up).toEqual([25, 25, 25, 25]);
  });
});

describe("lower-timeframe ladder selection (profile-depth P2)", () => {
  const T0 = 1_700_000_000;
  const range = (days: number) => ({ rangeStartSec: T0, rangeEndSec: T0 + days * 86400 - 1 });

  it("walks a 199-day FRVP on 1D down to 1h — ~4,770 hourly bars instead of 199 daily bars", () => {
    const sel = selectLtfGranularity({ tool: "frvp", ...range(199), chartIntervalSec: 86400 });
    expect(sel).toEqual({
      granularitySec: 3600,
      timeframe: "1h",
      estimatedBars: 4776,
      capped: false,
      reason: "ladder",
    });
  });

  it("picks 15m for a 30-day FRVP on 1D", () => {
    const sel = selectLtfGranularity({ tool: "frvp", ...range(30), chartIntervalSec: 86400 });
    expect(sel?.granularitySec).toBe(900);
    expect(sel?.timeframe).toBe("15m");
    expect(sel?.estimatedBars).toBe(2880);
  });

  it("picks 1m for a 2-day FRVP on 5m", () => {
    const sel = selectLtfGranularity({
      tool: "frvp",
      rangeStartSec: T0,
      rangeEndSec: T0 + 2 * 86400 - 1,
      chartIntervalSec: 300,
    });
    expect(sel?.granularitySec).toBe(60);
    expect(sel?.timeframe).toBe("1m");
    expect(sel?.estimatedBars).toBe(2880);
  });

  it("returns null when the chart timeframe is already as fine as the ladder would choose", () => {
    expect(
      selectLtfGranularity({
        tool: "frvp",
        rangeStartSec: T0,
        rangeEndSec: T0 + 86400 - 1,
        chartIntervalSec: 60,
      }),
    ).toBeNull();
  });

  it("selects 1s for a range of 5 minutes or less, and for second-based chart timeframes", () => {
    const short = selectLtfGranularity({
      tool: "frvp",
      rangeStartSec: T0,
      rangeEndSec: T0 + 300 - 1,
      chartIntervalSec: 60,
    });
    expect(short?.granularitySec).toBe(1);
    expect(short?.timeframe).toBe("1s");
    expect(short?.estimatedBars).toBe(300);
    const secondBased = selectLtfGranularity({
      tool: "avp",
      rangeStartSec: T0,
      rangeEndSec: T0 + 86400 - 1,
      chartIntervalSec: 1,
      isSecondBased: true,
    });
    expect(secondBased?.granularitySec).toBe(1);
  });

  it("walks the AVP ladder's 3m step where FRVP skips it", () => {
    const avp = selectLtfGranularity({ tool: "avp", ...range(10), chartIntervalSec: 86400 });
    expect(avp?.granularitySec).toBe(180);
    expect(avp?.timeframe).toBe("3m");
    expect(avp?.estimatedBars).toBe(4800);
    const frvp = selectLtfGranularity({ tool: "frvp", ...range(10), chartIntervalSec: 86400 });
    expect(frvp?.granularitySec).toBe(300);
    expect(frvp?.timeframe).toBe("5m");
  });

  it("caps at 1D with capped: true when even 1D leaves ≥5000 bars — on a chart coarser than 1D", () => {
    // A 1W chart: 1D is still finer than the chart, so the capped 1D step
    // helps. On a 1h or 1D chart the same range falls back to chart bars
    // (see the next test) — 1D would be coarser than the chart there.
    const sel = selectLtfGranularity({
      tool: "frvp",
      rangeStartSec: T0,
      rangeEndSec: T0 + 20 * 365 * 86400 - 1,
      chartIntervalSec: 604800,
    });
    expect(sel?.granularitySec).toBe(86400);
    expect(sel?.timeframe).toBe("1d");
    expect(sel?.estimatedBars).toBe(7300);
    expect(sel?.capped).toBe(true);
  });

  it("returns null for a capped range on a 1D or 1h chart — there is nothing finer to gain", () => {
    expect(
      selectLtfGranularity({
        tool: "frvp",
        rangeStartSec: T0,
        rangeEndSec: T0 + 20 * 365 * 86400 - 1,
        chartIntervalSec: 86400,
      }),
    ).toBeNull();
    expect(
      selectLtfGranularity({
        tool: "frvp",
        rangeStartSec: T0,
        rangeEndSec: T0 + 20 * 365 * 86400 - 1,
        chartIntervalSec: 3600,
      }),
    ).toBeNull();
  });

  it("uses one step below the chart timeframe on futures/spread charts", () => {
    const sel = selectLtfGranularity({
      tool: "frvp",
      ...range(30),
      chartIntervalSec: 3600,
      isFuturesOrSpread: true,
    });
    expect(sel?.granularitySec).toBe(1800);
    expect(sel?.timeframe).toBe("30m");
    expect(sel?.estimatedBars).toBe(1440);
    expect(
      selectLtfGranularity({
        tool: "frvp",
        ...range(30),
        chartIntervalSec: 60,
        isFuturesOrSpread: true,
      }),
    ).toBeNull();
  });

  it("keeps the LTF computation but builds no label lines for it (A-029)", () => {
    // A-029 removed the data-status notice from volume profiles: the
    // LTF title / completeness / capped label helpers are deleted, and
    // a profile renders no "Lower timeframe · …" line even when the
    // fetch was capped or provably incomplete. The computation itself
    // is untouched — the snapshot still resolves, and the provenance
    // still records the cap and the missing bars for the (label-free)
    // renderer to consume via the profile geometry.
    const provenance: LtfProvenance = {
      source: "ltf-candles" as const,
      provider: "bybit",
      symbol: "BTCUSD",
      granularitySec: 3600,
      timeframe: "1h",
      chartTimeframe: "1d",
      rangeStart: T0,
      rangeEnd: T0 + 199 * 86400 - 1,
      barCount: 4776,
      estimatedBars: 4776,
      capped: false,
      fetchedAt: 0,
      complete: true,
      missingBars: 0,
    };
    const result = calculateVolumeProfile(
      [{ low: 1, high: 2, open: 1, close: 2, volume: 100 }],
      30, 70, 0.01,
    );
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") return;
    const snapshot = resolveLtfFetchSnapshot(null, result, provenance);
    expect(snapshot.status).toBe("ready");
    expect(snapshot.result).toBe(result);
    expect(snapshot.provenance).toBe(provenance);
    // The capped / incomplete provenance still resolves the same way —
    // it just never becomes a rendered line any more.
    const capped = resolveLtfFetchSnapshot(null, result, { ...provenance, capped: true, complete: false, missingBars: 6 });
    expect(capped.status).toBe("ready");
    expect(capped.provenance?.capped).toBe(true);
    expect(capped.provenance?.missingBars).toBe(6);
  });
});

describe("lower-timeframe completeness verification (volume-profile estimate fix, 2 Dec 2026)", () => {
  const T0 = 1_700_000_000;
  const minuteBars = (count: number, start = T0) =>
    Array.from({ length: count }, (_, i) => ({ time: start + i * 60 }));
  const quarterBars = (count: number, start = T0) =>
    Array.from({ length: count }, (_, i) => ({ time: start + i * 900 }));

  it("the owner's case: 1,361 contiguous 1m bars are verified complete — no completeness line", () => {
    // GBPUSD 1m FRVP, 2 Dec 2026: the tooltip read "Lower timeframe ·
    // 1m · 1,361 bars / Lower-timeframe history completeness unverified
    // / … / OHLCV estimate". The 1,361 bars were real and complete; only
    // the labels were wrong. A contiguous series verifies complete.
    const ltfBars = minuteBars(1361);
    const chartBars = quarterBars(Math.ceil(1361 / 15));
    const v = verifyLtfCompleteness({
      ltfBars,
      chartBars,
      chartTimeframe: "15m",
      granularitySec: 60,
      rangeStart: T0,
      rangeEnd: T0 + 1361 * 60 - 1,
    });
    expect(v.complete).toBe(true);
    expect(v.missingBars).toBe(0);
    expect(v.gaps).toEqual([]);
  });

  it("counts an internal hole the chart bars cover — 3 missing 1m bars", () => {
    const ltfBars = [...minuteBars(60), ...minuteBars(57, T0 + 63 * 60)];
    const v = verifyLtfCompleteness({
      ltfBars,
      chartBars: quarterBars(8),
      chartTimeframe: "15m",
      granularitySec: 60,
      rangeStart: T0,
      rangeEnd: T0 + 120 * 60 - 1,
    });
    expect(v.complete).toBe(false);
    expect(v.missingBars).toBe(3);
    expect(v.gaps).toEqual([{ from: T0 + 60 * 60, to: T0 + 63 * 60, missingBars: 3 }]);
  });

  it("a weekend-style gap the chart feed also lacks is a session break, not missing history", () => {
    // Two blocks of 1m bars separated by two days, and the 15m chart
    // bars jump the same gap: no chart bar covers the hole, so nothing
    // is missing — the wall-clock span would have overcounted by ~2,880.
    const block = minuteBars(60);
    const ltfBars = [...block, ...minuteBars(60, T0 + 2 * 86400)];
    const chartBars = [...quarterBars(4), ...quarterBars(4, T0 + 2 * 86400)];
    const v = verifyLtfCompleteness({
      ltfBars,
      chartBars,
      chartTimeframe: "15m",
      granularitySec: 60,
      rangeStart: T0,
      rangeEnd: T0 + 2 * 86400 + 60 * 60 - 1,
    });
    expect(v.complete).toBe(true);
    expect(v.missingBars).toBe(0);
  });

  it("counts a leading shortfall the chart bars cover, but not a trailing lag on the forming bar", () => {
    // LTF bars start 5 minutes into the range while 15m chart bars
    // cover the start: 5 bars provably missing.
    const leading = verifyLtfCompleteness({
      ltfBars: minuteBars(55, T0 + 5 * 60),
      chartBars: quarterBars(4),
      chartTimeframe: "15m",
      granularitySec: 60,
      rangeStart: T0,
      rangeEnd: T0 + 60 * 60 - 1,
    });
    expect(leading.complete).toBe(false);
    expect(leading.missingBars).toBe(5);
    // LTF bars end one bar short of the range end, and only the final
    // (forming) chart bar covers the shortfall: not missing history.
    const trailing = verifyLtfCompleteness({
      ltfBars: minuteBars(59),
      chartBars: quarterBars(4),
      chartTimeframe: "15m",
      granularitySec: 60,
      rangeStart: T0,
      rangeEnd: T0 + 60 * 60 - 1,
    });
    expect(trailing.complete).toBe(true);
    expect(trailing.missingBars).toBe(0);
  });

  it("a trailing shortfall covered by a settled chart bar is missing, not a live-edge lag", () => {
    const v = verifyLtfCompleteness({
      ltfBars: minuteBars(50),
      chartBars: quarterBars(4),
      chartTimeframe: "15m",
      granularitySec: 60,
      rangeStart: T0,
      rangeEnd: T0 + 60 * 60 - 1,
    });
    expect(v.complete).toBe(false);
    // The last 10 minutes are covered by the 4th chart bar; one of them
    // is excused as the still-forming bar, so 9 are provably missing.
    expect(v.missingBars).toBe(9);
  });
});


it("keeps ticks-per-row exact for a non-divisible range and covers the entire grid", () => {
  const result = calculateVolumeProfile([{open:1,low:1,high:2,close:2,volume:100}], 24,70,0.01,{rowLayout:"ticksPerRow",rowSize:0.3});
  expect(result.kind).toBe("profile");
  if (result.kind === "profile") {
    expect(result.profile.rowH).toBeCloseTo(0.3);
    expect(result.profile.up.length).toBe(4);
    expect(result.profile.up.reduce((a,b)=>a+b,0)).toBeCloseTo(100);
  }
});
