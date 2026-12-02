import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RefObject } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAdapter } from "../adapter/registry.ts";
import type { OpenChartsAdapter } from "../adapter/types.ts";
import {
  ltfErrorSnapshot,
  resolveLtfFetchSnapshot,
  verifyLtfCompleteness,
  type LtfProfileSnapshot,
  type LtfProvenance,
} from "../market/ltfProfile.ts";
import { calculateVolumeProfile, profileRowValues } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { useProfileTickBackfill } from "../pages/trading/useProfileTickBackfill.ts";
import type { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import type { Candle } from "../services/schemas.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

/**
 * LTF volume-profile stability (owner's AVP, 2 Dec 2026).
 *
 * The live AVP's top row flipped 329×292 → 647×647 → 289×292 across
 * refetches while the total stayed ~506K. The flip is the hook clearing
 * the good LTF snapshot on every range change and on every failed
 * fetch, so the renderer fell back to the coarser 15m chart-bar
 * profile meanwhile. The fix: a good LTF snapshot stays visible across
 * refetches, a failed/empty/thinner re-fetch keeps it (flagged stale),
 * and only a successful fetch for a same-or-wider window with at least
 * as many bars replaces it.
 *
 * NOTE on the top-row numbers: the owner's live readings (329×292 LTF,
 * 647×647 15m) match the PREVIOUS body/wick allocation on the old
 * 25-row grid (reproduced: LTF 329.40/291.72, 15m 646.65/646.65).
 * Under the current uniform-overlap allocation on TradingView's
 * 24-row grid the same window gives LTF 1488.61/1179.48 and 15m
 * 1342.17/1533.36 — the AVP's live top row must be re-verified after
 * this change (its grid may be fixed at draw time or use a different
 * Rows setting). The flip MECHANISM (LTF → 15m fallback) is what this
 * file pins, not the old top-row values; the AVP POC still matches
 * live TV (1.30152) under the new allocation.
 *
 * The "missing bars" lines are TRUE, not false positives — pinned here
 * against the relay's own series (FX:GBPUSD, fetched 2 Dec 2026):
 * the 1m series over 1 Dec 01:00–23:30 UTC holds 1,363 bars with
 * exactly 2 real gaps (22:14 and 23:22 UTC); the owner's AVP window
 * (anchor 30 Nov 04:45 UTC) holds 6 (the 2 above plus 22:01–22:04 on
 * 30 Nov). The absent minutes carried zero volume — each covering 15m
 * bar's volume equals the sum of its present 1m bars — so the profile
 * totals are exact (FRVP total 258,554 = the 15m total).
 */

const fixture = (name: string) =>
  JSON.parse(readFileSync(resolve(process.cwd(), `src/__tests__/fixtures/${name}`), "utf8")) as {
    bars: { time: number; open: number; high: number; low: number; close: number; volume?: number }[];
  };

const gapsFixture = () =>
  JSON.parse(readFileSync(resolve(process.cwd(), "src/__tests__/fixtures/ltf-gaps-fx-gbpusd.json"), "utf8")) as {
    rangeStartFrvp: number;
    rangeEnd: number;
    rangeStartAvp: number;
    bars15m: Candle[];
    bars1m: Candle[];
  };

function provenance(over: Partial<LtfProvenance>): LtfProvenance {
  return {
    source: "ltf-candles",
    provider: "tvrelay",
    symbol: "FX:GBPUSD",
    granularitySec: 60,
    timeframe: "1m",
    chartTimeframe: "15m",
    rangeStart: 1796086800,
    rangeEnd: 1796168700,
    barCount: 1363,
    estimatedBars: 1365,
    capped: false,
    fetchedAt: 1,
    complete: false,
    missingBars: 2,
    ...over,
  };
}

function readySnapshot(over: Partial<LtfProvenance> = {}): LtfProfileSnapshot {
  const prov = provenance(over);
  const computed = calculateVolumeProfile(gapsFixture().bars1m, 24, 70, 0.00001);
  if (computed.kind !== "profile") throw new Error("fixture bars must produce a profile");
  return { status: "ready", result: computed, provenance: prov };
}

describe("missing-bars lines are real gaps (relay series)", () => {
  it("FRVP window: 1,363 1m bars, exactly 2 missing — 22:14 and 23:22 UTC 1 Dec", () => {
    const m1 = fixture("fx-gbpusd-1m-2026-12-01.json").bars;
    const m15 = fixture("fx-gbpusd-15m-2026-12-01.json").bars;
    expect(m15.length).toBe(91);
    expect(m1.length).toBe(1363);
    expect(m1.reduce((a, b) => a + (b.volume ?? 0), 0)).toBe(258554);
    expect(m15.reduce((a, b) => a + (b.volume ?? 0), 0)).toBe(258554);
    const v = verifyLtfCompleteness({
      ltfBars: m1,
      chartBars: m15,
      chartTimeframe: "15m",
      granularitySec: 60,
      rangeStart: 1796086800,
      rangeEnd: 1796168700,
    });
    expect(v).toEqual({
      complete: false,
      missingBars: 2,
      gaps: [
        { from: 1796163240, to: 1796163300, missingBars: 1 },
        { from: 1796167320, to: 1796167380, missingBars: 1 },
      ],
    });
  });

  it("AVP window: 6 missing — 22:01–22:04 on 30 Nov plus the 2 above", () => {
    const f = gapsFixture();
    const frvp1m = f.bars1m.filter((b) => (b.time as number) >= f.rangeStartFrvp);
    const frvp15m = f.bars15m.filter((b) => (b.time as number) >= f.rangeStartFrvp);
    const frvp = verifyLtfCompleteness({
      ltfBars: frvp1m,
      chartBars: frvp15m,
      chartTimeframe: "15m",
      granularitySec: 60,
      rangeStart: f.rangeStartFrvp,
      rangeEnd: f.rangeEnd,
    });
    expect(frvp.missingBars).toBe(2);
    const avp = verifyLtfCompleteness({
      ltfBars: f.bars1m,
      chartBars: f.bars15m,
      chartTimeframe: "15m",
      granularitySec: 60,
      rangeStart: f.rangeStartAvp,
      rangeEnd: f.rangeEnd,
    });
    expect(avp.missingBars).toBe(6);
    // Note: in this compact fixture the 1m bars between 22:15 and 23:15
    // on 1 Dec are omitted, so the 22:14 hole's record runs to the next
    // present bar (23:15) — the count is what matters, and it is exactly
    // the live reading (full-series run: to 1796163300, same 1 missing).
    expect(avp.gaps).toEqual([
      { from: 1796076060, to: 1796076300, missingBars: 4 },
      { from: 1796163240, to: 1796166900, missingBars: 1 },
      { from: 1796167320, to: 1796167380, missingBars: 1 },
    ]);
  });

  it("the absent minutes carried zero volume: each covering 15m bar equals its present 1m bars", () => {
    const f = gapsFixture();
    for (const bar15 of f.bars15m) {
      const t15 = bar15.time as number;
      const sum1m = f.bars1m
        .filter((b) => (b.time as number) >= t15 && (b.time as number) < t15 + 900)
        .reduce((a, b) => a + (b.volume ?? 0), 0);
      expect(sum1m).toBe(bar15.volume);
    }
  });
});

describe("deterministic FRVP numbers for the 1 Dec window", () => {
  it("computes the same POC/VAH/VAL/total on every run over the relay 1m series", () => {
    const m1 = fixture("fx-gbpusd-1m-2026-12-01.json").bars;
    const run = () => {
      const r = calculateVolumeProfile(m1, 24, 70, 0.00001);
      if (r.kind !== "profile") throw new Error(`expected a profile, got ${r.kind}`);
      const total = r.profile.up.reduce((a, b) => a + b, 0) + r.profile.down.reduce((a, b) => a + b, 0);
      return { poc: r.profile.pocPrice, vah: r.profile.vaHighPrice, val: r.profile.vaLowPrice, total, rows: r.profile.up };
    };
    const first = run();
    const second = run();
    expect(second).toEqual(first);
    // Uniform overlap on TradingView's 24-row grid (rowH 0.00035):
    // POC row 1 (1.301515), VAH row 12 (1.30554), VAL row 0 (1.30099).
    // TV's FRVP POC is 1.30500 (row 11) — the difference is entirely
    // the rows 1/9 anomaly pinned in volume-profile-tv-rows.test.ts
    // (row 1 reads 30,550 vs TV 24,550, row 9 reads 6,616 vs TV
    // 12,620); with TV's row values row 11's 27,270 would be the max.
    expect(first.poc).toBeCloseTo(1.301515, 5);
    expect(first.vah).toBeCloseTo(1.30554, 5);
    expect(first.val).toBeCloseTo(1.30099, 5);
    expect(first.total).toBeCloseTo(258554, 6);
  });

  it("the 1m LTF profile and the 15m chart-bar profile are different displays — flipping between them is visible", () => {
    const f = gapsFixture();
    const ltf = calculateVolumeProfile(f.bars1m, 24, 70, 0.00001);
    const chart = calculateVolumeProfile(f.bars15m, 24, 70, 0.00001);
    if (ltf.kind !== "profile" || chart.kind !== "profile") throw new Error("expected profiles");
    const ltfTop = profileRowValues(ltf.profile).rows.at(-1)!;
    const chartTop = profileRowValues(chart.profile).rows.at(-1)!;
    expect([Math.round(ltfTop.up), Math.round(ltfTop.down)]).not.toEqual([
      Math.round(chartTop.up),
      Math.round(chartTop.down),
    ]);
  });
});

describe("LTF snapshot transitions keep the good snapshot", () => {
  it("a thinner re-fetch for the same-or-wider window keeps the fuller snapshot", () => {
    const prev = readySnapshot();
    const thin = provenance({ barCount: 900, fetchedAt: 2 });
    const result = calculateVolumeProfile(gapsFixture().bars1m.slice(0, 30), 24, 70, 0.00001);
    expect(resolveLtfFetchSnapshot(prev, result, thin)).toBe(prev);
    // A wider window that also gained bars replaces it.
    const wider = provenance({ rangeEnd: 1796169600, barCount: 1400, fetchedAt: 2 });
    expect(resolveLtfFetchSnapshot(prev, result, wider)).not.toBe(prev);
    // A narrower window legitimately holds fewer bars: replace.
    const narrower = provenance({ rangeStart: 1796120000, barCount: 500, fetchedAt: 2 });
    expect(resolveLtfFetchSnapshot(prev, result, narrower)).not.toBe(prev);
  });

  it("a failed fetch keeps the last good result, flagged stale; with no previous snapshot it errors cleanly", () => {
    const prev = readySnapshot();
    const kept = ltfErrorSnapshot(prev, provenance({ barCount: 0, fetchedAt: 2 }), "relay 502");
    expect(kept.status).toBe("error");
    expect(kept.result).toBe(prev.result);
    expect(kept.provenance).toBe(prev.provenance);
    expect(kept.error).toBe("relay 502");
    const fresh = ltfErrorSnapshot(null, provenance({ barCount: 0, fetchedAt: 2 }), "relay 502");
    expect(fresh).toEqual({ status: "error", result: null, provenance: provenance({ barCount: 0, fetchedAt: 2 }), error: "relay 502" });
  });
});

describe("hook: refetches never flash the chart-bar profile", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps the ready LTF snapshot across a failed refresh, a thin refresh, and a range extension", async () => {
    const f = gapsFixture();
    const chartBars: Candle[] = [...f.bars15m];
    const avp: DrawingLine = {
      id: "avp1",
      type: "avp",
      price: 1.304,
      time: f.rangeStartAvp,
      color: "#ffffff",
    } as DrawingLine;
    const setLtfProfile = vi.fn();
    const manager = {
      setTickProfile: vi.fn(),
      setLtfProfile,
      clearTickProfiles: vi.fn(),
      clearLtfProfiles: vi.fn(),
    };
    let mode: "full" | "fail" | "thin" = "full";
    const getCandles = vi.fn(async () => {
      if (mode === "fail") throw new Error("relay 502");
      const bars = mode === "thin" ? f.bars1m.slice(0, 30) : f.bars1m;
      return bars.map((b) => ({ ...b }));
    });
    const uninstall = setAdapter({
      marketData: { getCandles } as unknown as OpenChartsAdapter["marketData"],
    } as OpenChartsAdapter);
    try {
      const input = {
        drawings: [avp],
        candles: chartBars,
        selectedSymbol: "FX:GBPUSD",
        timeframe: "15m",
        tickSize: 0.00001,
        managerRef: { current: manager } as unknown as RefObject<DrawingToolsManager | null>,
        activeProvider: "tvrelay",
        replayEnd: null,
      };
      const { rerender } = renderHook((props: typeof input) => useProfileTickBackfill(props), {
        initialProps: input,
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      const ready = setLtfProfile.mock.calls.map((c) => c[1] as LtfProfileSnapshot | null).filter((s) => s?.status === "ready");
      expect(ready.length).toBeGreaterThanOrEqual(1);
      expect(ready.at(-1)?.result?.kind).toBe("profile");
      expect(ready.at(-1)?.provenance?.barCount).toBe(f.bars1m.length);
      const callsAfterReady = () => setLtfProfile.mock.calls.length;

      // Failed refresh (60 s timer): the snapshot stays, flagged stale.
      // The interval's state update flushes at the act boundary, so the
      // 200 ms settle timer it schedules needs a second advance.
      mode = "fail";
      const beforeFail = callsAfterReady();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(setLtfProfile.mock.calls.length).toBeGreaterThan(beforeFail);
      const afterFail = setLtfProfile.mock.calls.map((c) => c[1] as LtfProfileSnapshot | null).at(-1)!;
      expect(afterFail.status).toBe("error");
      expect(afterFail.result?.kind).toBe("profile");
      expect(afterFail.provenance?.barCount).toBe(f.bars1m.length);
      expect(setLtfProfile.mock.calls.slice(beforeFail).every((c) => c[1] !== null)).toBe(true);

      // Thin refresh: fewer bars for the same window must not displace the fuller snapshot.
      mode = "thin";
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      const afterThin = setLtfProfile.mock.calls.map((c) => c[1] as LtfProfileSnapshot | null).at(-1)!;
      expect(afterThin.provenance?.barCount).toBe(f.bars1m.length);
      expect(afterThin.result?.kind).toBe("profile");

      // Range extension (a new 15m bar loads): no clear-to-null while the refetch runs.
      mode = "full";
      const beforeExtend = setLtfProfile.mock.calls.length;
      const extended = [
        ...chartBars,
        { time: 1796168700, open: 1.3019, high: 1.30195, low: 1.30188, close: 1.30193, volume: 120 } as Candle,
      ];
      rerender({ ...input, candles: extended });
      expect(setLtfProfile.mock.calls.slice(beforeExtend).every((c) => c[1] !== null)).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      const afterExtend = setLtfProfile.mock.calls.map((c) => c[1] as LtfProfileSnapshot | null).at(-1)!;
      expect(afterExtend.status).toBe("ready");
      expect(afterExtend.result?.kind).toBe("profile");
    } finally {
      uninstall();
    }
  });

  it("hiding then showing a ready AVP never deletes its LTF snapshot (no chart-bar flash)", async () => {
    const f = gapsFixture();
    const chartBars: Candle[] = [...f.bars15m];
    const avp: DrawingLine = {
      id: "avp1",
      type: "avp",
      price: 1.304,
      time: f.rangeStartAvp,
      color: "#ffffff",
    } as DrawingLine;
    const setLtfProfile = vi.fn();
    const manager = {
      setTickProfile: vi.fn(),
      setLtfProfile,
      clearTickProfiles: vi.fn(),
      clearLtfProfiles: vi.fn(),
    };
    const getCandles = vi.fn(async () => f.bars1m.map((b) => ({ ...b })));
    const uninstall = setAdapter({
      marketData: { getCandles } as unknown as OpenChartsAdapter["marketData"],
    } as OpenChartsAdapter);
    try {
      const input = {
        drawings: [avp],
        candles: chartBars,
        selectedSymbol: "FX:GBPUSD",
        timeframe: "15m",
        tickSize: 0.00001,
        managerRef: { current: manager } as unknown as RefObject<DrawingToolsManager | null>,
        activeProvider: "tvrelay",
        replayEnd: null,
      };
      const { rerender } = renderHook((props: typeof input) => useProfileTickBackfill(props), {
        initialProps: input,
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      const ready = setLtfProfile.mock.calls.map((c) => c[1] as LtfProfileSnapshot | null).filter((s) => s?.status === "ready");
      expect(ready.length).toBeGreaterThanOrEqual(1);
      expect(ready.at(-1)?.provenance?.barCount).toBe(f.bars1m.length);
      const nullCalls = () => setLtfProfile.mock.calls.filter((c) => c[1] === null);

      // Hide (legend eye): the snapshot must survive — the old code
      // dropped it here, so showing again flashed the 15m fallback.
      rerender({ ...input, drawings: [{ ...avp, hidden: true }] });
      expect(nullCalls()).toEqual([]);
      expect(setLtfProfile.mock.calls.at(-1)?.[1]?.status).toBe("ready");

      // Show again: before the refetch even starts (settle timer not
      // yet fired) there must be no null and no fallback — the retained
      // snapshot is still what the primitive paints.
      rerender({ ...input, drawings: [avp] });
      expect(nullCalls()).toEqual([]);
      expect(setLtfProfile.mock.calls.at(-1)?.[1]?.status).toBe("ready");
      expect(setLtfProfile.mock.calls.at(-1)?.[1]?.provenance?.barCount).toBe(f.bars1m.length);

      // The refetch completes and the snapshot is still the full LTF one.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(nullCalls()).toEqual([]);
      const afterShow = setLtfProfile.mock.calls.map((c) => c[1] as LtfProfileSnapshot | null).at(-1)!;
      expect(afterShow.status).toBe("ready");
      expect(afterShow.provenance?.barCount).toBe(f.bars1m.length);
    } finally {
      uninstall();
    }
  });
});
