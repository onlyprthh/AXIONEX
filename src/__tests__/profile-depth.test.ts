import { describe, expect, it } from "vitest";
import {
  calculateVolumeProfile,
  tickAlignedRows,
} from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { ltfCappedLine, ltfTitle, selectLtfGranularity } from "../market/ltfProfile.ts";
import { tickVolumeProfile } from "../market/tickVolume.ts";
import { schemaDefaultsFor } from "../pages/trading/drawing-settings-schema.ts";

/**
 * Volume-profile depth pass (profile-depth P2, P4–P7): TradingView's
 * lower-timeframe profile calculation, POC default black, Number-of-Rows
 * tick-rounding, LonesomeTheBlue's body/wick volume split, and
 * independent rows-layout values.
 */
describe("POC default colour (profile-depth P4)", () => {
  it("defaults the POC line to black, TradingView's default — not gold", () => {
    expect(schemaDefaultsFor("frvp").profilePocColor).toBe("#000000");
    expect(schemaDefaultsFor("avp").profilePocColor).toBe("#000000");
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

describe("body/wick volume split (profile-depth P6)", () => {
  it("splits a wicky bar's volume by body/wick weight, conserving the total", () => {
    // Body [2,3] weight 1, top wick [3,5] weight 2×2, bottom wick [1,2]
    // weight 2×1: body 100/7 up, top wick 400/7 split 50/50 over rows
    // 2–3, bottom wick 200/7 split 50/50 in row 0.
    const result = calculateVolumeProfile(
      [{ low: 1, high: 5, open: 2, close: 3, volume: 100 }],
      4, 70, 0.01,
    );
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") return;
    const { up, down } = result.profile;
    for (const v of up) expect(v).toBeCloseTo(100 / 7, 5);
    expect(down[0]).toBeCloseTo(100 / 7, 5);
    expect(down[1]).toBe(0);
    expect(down[2]).toBeCloseTo(100 / 7, 5);
    expect(down[3]).toBeCloseTo(100 / 7, 5);
    const totals = up.map((u, i) => u + down[i]!);
    expect(totals.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
    // The body row carries the least total (body only); wick rows carry more.
    expect(totals[1]).toBeLessThan(totals[0]!);
  });

  it("keeps a zero-body bar fully directional instead of splitting it 50/50", () => {
    // Doji with an upper wick: close == open, so the old directional rule
    // (close > open ? up : down) puts the whole volume down.
    const result = calculateVolumeProfile(
      [{ low: 2, high: 3, open: 2, close: 2, volume: 80 }],
      2, 70, 0.01,
    );
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") return;
    expect(result.profile.up).toEqual([0, 0]);
    expect(result.profile.down).toEqual([40, 40]);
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

  it("labels the LTF provenance honestly, including the capped case", () => {
    const provenance = {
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
    };
    expect(ltfTitle(provenance)).toBe("Lower timeframe · 1h · 4,776 bars");
    expect(ltfCappedLine(provenance)).toBeNull();
    expect(ltfCappedLine({ ...provenance, capped: true })).toBe(
      "Range exceeds 5,000 bars even at 1D — oldest bars omitted",
    );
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
