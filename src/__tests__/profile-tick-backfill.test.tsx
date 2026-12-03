import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __clearAdapter, getAdapter, setAdapter } from "@/adapter/registry";
import { createCompositeMarketData } from "@/market/composite";
import type { LtfProfileSnapshot } from "@/market/ltfProfile";
import type { MarketProvider } from "@/market/types";
import { makeSymbol } from "@/market/symbols";
import { profileTickCache } from "@/market/tickCache";
import type { TickProfileSnapshot } from "@/market/tickVolume";
import { useProfileTickBackfill } from "@/pages/trading/useProfileTickBackfill";
import type { Candle } from "@/services/schemas";
import type { DrawingLine } from "@/pages/trading/constants";
import type { DrawingToolsManager } from "@/lib/chart-plugins/drawing-tools/manager";

const T0 = 1_700_000_000; // 2023-11-14T22:13:20Z, an hourly bar open
const TF = 3600;

const candle = (time: number): Candle => ({
  time,
  open: 1.1,
  high: 1.101,
  low: 1.099,
  close: 1.1005,
  volume: undefined,
});
const bars = Array.from({ length: 6 }, (_, i) => candle(T0 + i * TF));

function frvp(id: string, start: number, end: number): DrawingLine {
  return {
    id,
    type: "frvp",
    price: 1.1,
    points: [
      { time: start, price: 1.1 },
      { time: end, price: 1.1 },
    ],
  } as unknown as DrawingLine;
}
function avp(id: string, anchor: number): DrawingLine {
  return {
    id,
    type: "avp",
    price: 1.1,
    points: [{ time: anchor, price: 1.1 }],
  } as unknown as DrawingLine;
}

/** Manager stub that records every snapshot the hook hands to the renderer. */
function managerStub() {
  const snaps = new Map<string, TickProfileSnapshot | null>();
  const ltfSnaps = new Map<string, LtfProfileSnapshot | null>();
  const manager = {
    setTickProfile: vi.fn((id: string, snap: TickProfileSnapshot | null) => {
      snaps.set(id, snap);
    }),
    clearTickProfiles: vi.fn(() => snaps.clear()),
    setLtfProfile: vi.fn((id: string, snap: LtfProfileSnapshot | null) => {
      ltfSnaps.set(id, snap);
    }),
    clearLtfProfiles: vi.fn(() => ltfSnaps.clear()),
  } as unknown as DrawingToolsManager;
  return { manager, snaps, ltfSnaps };
}

describe("useProfileTickBackfill (issue #20)", () => {
  let fetchTicks: ReturnType<typeof vi.fn>;
  let getCandles: ReturnType<typeof vi.fn>;
  /** Live-tick emit callback captured from the fake provider's setInterest. */
  let emitTick: ((tick: { symbol: string; bid: number; ask: number; timestamp: number }) => void) | null = null;

  beforeEach(() => {
    emitTick = null;
    profileTickCache.clear();
    __clearAdapter();
    // Deriv-shaped fetcher: one tick per minute inside the requested range.
    fetchTicks = vi.fn(async (req: { start: number; end: number }) => ({
      ticks: Array.from(
        { length: Math.max(0, Math.floor((req.end - req.start) / 60) + 1) },
        (_, i) => ({ time: req.start + i * 60, price: 1.1 }),
      ),
      pipSize: 0.00001,
    }));
    // LTF candle fetcher: scripted by each test; [] by default.
    getCandles = vi.fn(async () => []);
    const deriv: MarketProvider = {
      id: "deriv",
      canHandle: (s) => s === "FX:EURUSD",
      search: async () => [],
      resolve: async (s) => makeSymbol({ id: s }),
      getCandles: getCandles as unknown as MarketProvider["getCandles"],
      getStats: async () => null,
      setInterest: (_ids: string[], onTick: (tick: { symbol: string; bid: number; ask: number; timestamp: number }) => void) => {
        emitTick = onTick;
      },
      fetchTicks: fetchTicks as unknown as MarketProvider["fetchTicks"],
    };
    setAdapter({ marketData: createCompositeMarketData([deriv]) });
  });

  afterEach(() => {
    __clearAdapter();
    profileTickCache.clear();
  });

  const render = (props: {
    drawings: DrawingLine[];
    activeProvider?: string | null;
    replayEnd?: number | null;
    candles?: Candle[];
    timeframe?: string;
    /** Explicit undefined means the symbol resolve failed/pending. */
    tickSize?: number;
  }) => {
    const { manager, snaps, ltfSnaps } = managerStub();
    const hook = renderHook(
      ({ activeProvider, replayEnd, drawings, timeframe, candles, tickSize }: typeof props) =>
        useProfileTickBackfill({
          drawings,
          candles: candles ?? bars,
          selectedSymbol: "FX:EURUSD",
          timeframe: timeframe ?? "1h",
          tickSize: "tickSize" in props ? tickSize : 0.00001,
          managerRef: { current: manager },
          activeProvider: activeProvider ?? "deriv",
          replayEnd: replayEnd ?? null,
        }),
      { initialProps: props },
    );
    return { ...hook, manager, snaps, ltfSnaps };
  };

  const settle = async () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 450));
    });

  it("updates every profile sharing the same live tick cache and preserves deduplicated coverage", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const recent = Array.from({ length: 3 }, (_, i) => candle(nowSec - 2 * TF + i * TF));
    const anchor = recent[0]!.time;
    const { snaps } = render({ drawings: [avp("a",anchor),avp("b",anchor)], candles: [recent[0]!,...recent] });
    await settle();
    expect(fetchTicks).toHaveBeenCalledTimes(1);
    expect(snaps.get("a")?.profile?.perBarTicks).toHaveLength(3);
    expect(snaps.get("b")?.profile?.perBarTicks).toHaveLength(3);
    const before = snaps.get("a")?.provenance?.tickCount ?? 0;
    const md = getAdapter().marketData;
    md.connect?.();
    md.setSymbolInterest?.(["FX:EURUSD"]);
    try {
      await act(async () => { emitTick!({symbol:"FX:EURUSD",bid:1.1007,ask:1.1007,timestamp:(anchor+10)*1000}); });
      expect(snaps.get("a")?.provenance?.tickCount).toBe(before+1);
      expect(snaps.get("b")?.provenance?.tickCount).toBe(before+1);
      expect(fetchTicks).toHaveBeenCalledTimes(1);
    } finally { md.disconnect?.(); }
  });

  it("provider switch clears the snapshot and refetches via the tick source", async () => {
    const { rerender, snaps } = render({ drawings: [frvp("p1", T0, T0 + 3 * TF)] });
    await settle();
    expect(snaps.get("p1")?.status).toBe("ready");
    expect(fetchTicks).toHaveBeenCalledTimes(1);

    rerender({ drawings: [frvp("p1", T0, T0 + 3 * TF)], activeProvider: "biquote" });
    await settle();
    // The candles may come from Biquote now, but the profile is a drawing
    // tool: it still fetches its own tick source (Deriv) for the symbol,
    // and the provenance names Deriv, not the candle provider.
    expect(snaps.get("p1")?.status).toBe("ready");
    expect(snaps.get("p1")?.provenance?.provider).toBe("deriv");
    expect(fetchTicks).toHaveBeenCalledTimes(2);

    rerender({ drawings: [frvp("p1", T0, T0 + 3 * TF)], activeProvider: "deriv" });
    await settle();
    // The cache was cleared on the switch, so the return to Deriv refetches.
    expect(fetchTicks).toHaveBeenCalledTimes(3);
    expect(snaps.get("p1")?.status).toBe("ready");
  });

  it("paints a partial profile after the first page while the walk continues", async () => {
    // Deriv-like: latest 2,000 ticks before `end`, one per second; the
    // second page is slow, so the first page must already be visible.
    let calls = 0;
    fetchTicks.mockImplementation(async (req: { start: number; end: number }) => {
      calls++;
      const latest = Math.min(req.end, T0 + 3000);
      const first = Math.max(req.start, latest - 1999);
      const ticks = [];
      for (let t = latest; t >= first; t--) ticks.push({ time: t, price: 1.1 });
      if (calls === 2) await new Promise((r) => setTimeout(r, 1500));
      return { ticks: ticks.reverse(), pipSize: 0.00001, provider: "deriv" };
    });
    const { snaps } = render({ drawings: [frvp("p1", T0, T0 + 3000)] });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    // Page 1 already painted: a real (if partial) histogram, still updating.
    const partial = snaps.get("p1");
    expect(partial?.status).toBe("loading");
    expect(partial?.profile).not.toBeNull();
    expect(partial?.provenance?.tickCount).toBe(2000);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2000));
    });
    const done = snaps.get("p1");
    expect(done?.status).toBe("ready");
    expect(done?.provenance?.tickCount).toBe(3001);
  });

  it("an FRVP past the replay cursor fetches only up to the cursor", async () => {
    const cursorEnd = T0 + 2 * TF + TF - 1; // close of bar 2
    const { snaps } = render({
      drawings: [frvp("p1", T0, T0 + 3 * TF)],
      replayEnd: cursorEnd,
    });
    await settle();
    const snap = snaps.get("p1");
    expect(snap?.status).toBe("ready");
    expect(snap?.profile?.perBarTicks).toHaveLength(3); // bars 0–2 only
    expect(snap?.provenance?.rangeEnd).toBe(cursorEnd);
    expect(fetchTicks).toHaveBeenCalledTimes(1);
    expect(fetchTicks.mock.calls[0]![0].end).toBe(cursorEnd);
  });

  it("an AVP past the replay cursor fetches only up to the cursor", async () => {
    const cursorEnd = T0 + 2 * TF + TF - 1;
    const { snaps } = render({
      drawings: [avp("a1", T0)],
      replayEnd: cursorEnd,
    });
    await settle();
    const snap = snaps.get("a1");
    expect(snap?.status).toBe("ready");
    expect(snap?.profile?.perBarTicks).toHaveLength(3);
    expect(snap?.provenance?.rangeEnd).toBe(cursorEnd);
  });

  it("profiles fully inside the cursor are unaffected by the clamp", async () => {
    const cursorEnd = T0 + 5 * TF + TF - 1; // close of the last bar
    const { snaps } = render({
      drawings: [frvp("p1", T0, T0 + 3 * TF)],
      replayEnd: cursorEnd,
    });
    await settle();
    const snap = snaps.get("p1");
    expect(snap?.status).toBe("ready");
    expect(snap?.profile?.perBarTicks).toHaveLength(4);
    expect(fetchTicks.mock.calls[0]![0].end).toBe(T0 + 3 * TF + TF - 1);
  });

  it("rewinding the cursor drops the post-cursor profile and refetches short", async () => {
    const { rerender, snaps, manager } = render({ drawings: [frvp("p1", T0, T0 + 3 * TF)] });
    await settle();
    expect(snaps.get("p1")?.profile?.perBarTicks).toHaveLength(4);

    rerender({
      drawings: [frvp("p1", T0, T0 + 3 * TF)],
      replayEnd: T0 + TF + TF - 1, // close of bar 1
    });
    await settle();
    // The old 4-bar profile was dropped (a null snapshot was handed over)
    // before the short refetch landed.
    expect(manager.setTickProfile).toHaveBeenCalledWith("p1", null);
    const snap = snaps.get("p1");
    expect(snap?.status).toBe("ready");
    expect(snap?.profile?.perBarTicks).toHaveLength(2);
  });

  it("a profile entirely beyond the cursor shows nothing and fetches nothing", async () => {
    const { snaps } = render({
      drawings: [frvp("p1", T0 + 3 * TF, T0 + 5 * TF)],
      replayEnd: T0 + TF - 1, // close of bar 0
    });
    await settle();
    expect(snaps.get("p1")).toBeNull();
    expect(fetchTicks).not.toHaveBeenCalled();
  });

  it("appends a live tick to an AVP without refetching (drawings-recon 04 P4)", async () => {
    // The range must be live-anchored (end within 24h): the cache refuses
    // appends to historical ranges, so this test uses recent bars.
    const nowSec = Math.floor(Date.now() / 1000);
    const recentBars = Array.from({ length: 6 }, (_, i) => candle(nowSec - 5 * TF + i * TF));
    const anchor = recentBars[0]!.time;
    const { snaps } = render({ drawings: [avp("a1", anchor)], candles: recentBars });
    await settle();
    expect(snaps.get("a1")?.status).toBe("ready");
    const before = snaps.get("a1")?.profile?.perBarTicks[0];
    expect(fetchTicks).toHaveBeenCalledTimes(1);

    // Drive one live Deriv quote tick into the range (bar 0).
    const md = getAdapter().marketData;
    md.connect?.();
    md.setSymbolInterest?.(["FX:EURUSD"]);
    expect(emitTick).not.toBeNull();
    await act(async () => {
      emitTick!({ symbol: "FX:EURUSD", bid: 1.1007, ask: 1.1007, timestamp: (anchor + 10) * 1000 });
    });
    // No refetch, and the first bar gained exactly one tick.
    expect(fetchTicks).toHaveBeenCalledTimes(1);
    expect(snaps.get("a1")?.profile?.perBarTicks[0]).toBe((before ?? 0) + 1);
    md.disconnect?.();
  });

  // Scripted LTF bars for the tests below: hourly/30m/1m bars for whatever
  // window the hook asks for, at the requested granularity, volume 1000.
  const ltfStepSec: Record<string, number> = { "1m": 60, "15m": 900, "30m": 1800, "1h": 3600 };
  const scriptedLtfBars = (req: { timeframe?: string; fromMs?: number; toMs?: number }) => {
    const step = ltfStepSec[req.timeframe ?? "1h"] ?? 3600;
    const start = Math.floor((req.fromMs ?? T0 * 1000) / 1000);
    const end = Math.floor((req.toMs ?? (T0 + 199 * 86400) * 1000) / 1000);
    const count = Math.max(0, Math.floor((end - start) / step));
    return Array.from({ length: count }, (_, i) => ({
      time: start + i * step,
      open: 1.1005,
      high: 1.1006,
      low: 1.1004,
      close: 1.1005,
      volume: 1000,
    }));
  };

  it("a traded 199-day FRVP on 1D is profiled from 1h bars, not 199 daily bars (profile-depth P2)", async () => {
    const DAY = 86400;
    const dailyBars = Array.from({ length: 199 }, (_, i) => ({
      time: T0 + i * DAY,
      open: 1.1,
      high: 1.101,
      low: 1.099,
      close: 1.1005,
      volume: 100,
    }));
    // The LTF fetcher answers with scripted bars for whatever window is
    // asked — the real candles endpoint, stubbed.
    getCandles.mockImplementation(async (req: { timeframe?: string; fromMs?: number; toMs?: number }) =>
      scriptedLtfBars(req),
    );
    const { ltfSnaps } = render({
      drawings: [frvp("p1", T0, T0 + 199 * DAY - 1)],
      candles: dailyBars,
      timeframe: "1d",
    });
    await settle();

    expect(getCandles).toHaveBeenCalledTimes(1);
    const call = getCandles.mock.calls[0]![0] as { symbol: string; timeframe: string; fromMs: number; toMs: number };
    expect(call.symbol).toBe("FX:EURUSD");
    expect(call.timeframe).toBe("1h");
    expect(call.fromMs).toBe(T0 * 1000);
    expect(call.toMs).toBe((T0 + 199 * DAY) * 1000);
    // No tick fetch ever runs for a range that already carries volume.
    expect(fetchTicks).not.toHaveBeenCalled();

    const snap = ltfSnaps.get("p1");
    expect(snap?.status).toBe("ready");
    expect(snap?.provenance).toMatchObject({
      source: "ltf-candles",
      provider: "deriv",
      symbol: "FX:EURUSD",
      granularitySec: 3600,
      timeframe: "1h",
      chartTimeframe: "1d",
      rangeStart: T0,
      rangeEnd: T0 + 199 * DAY - 1,
      barCount: 4776,
      estimatedBars: 4776,
      capped: false,
      // Contiguous 1h bars over daily chart bars: verified complete, so
      // the tooltip carries no completeness qualifier at all.
      complete: true,
      missingBars: 0,
    });
    // The profile is computed from the 1h bars: 4,776 × 1,000 volume, and
    // the POC sits inside the hourly bars' narrow band — not the daily
    // bars' 19,900 total. (The total is approximate: the uniform overlap
    // allocates fractional volumes, so float sums drift by ~1e-6.)
    const result = snap?.result;
    expect(result?.kind).toBe("profile");
    if (result?.kind === "profile") {
      const total = result.profile.up.reduce((a, b) => a + b, 0) + result.profile.down.reduce((a, b) => a + b, 0);
      expect(total).toBeCloseTo(4776 * 1000, 5);
      expect(result.profile.pocPrice).toBeGreaterThanOrEqual(1.1004);
      expect(result.profile.pocPrice).toBeLessThanOrEqual(1.1006);
    }
  });

  it("an LTF profile with a hole the chart bars cover reports the missing bars (volume-profile estimate fix)", async () => {
    const DAY = 86400;
    const dailyBars = Array.from({ length: 199 }, (_, i) => ({
      time: T0 + i * DAY,
      open: 1.1,
      high: 1.101,
      low: 1.099,
      close: 1.1005,
      volume: 100,
    }));
    // The 1h LTF feed drops 6 hourly bars mid-range; the daily chart
    // bars cover the hole, so those 6 bars are provably missing — the
    // snapshot must say so instead of "completeness unverified".
    const holeStart = T0 + 10 * DAY;
    getCandles.mockImplementation(async (req: { timeframe?: string; fromMs?: number; toMs?: number }) =>
      scriptedLtfBars(req).filter((b) => !(b.time >= holeStart && b.time < holeStart + 6 * 3600)),
    );
    const { ltfSnaps } = render({
      drawings: [frvp("p1", T0, T0 + 199 * DAY - 1)],
      candles: dailyBars,
      timeframe: "1d",
    });
    await settle();

    const snap = ltfSnaps.get("p1");
    expect(snap?.status).toBe("ready");
    expect(snap?.provenance?.complete).toBe(false);
    expect(snap?.provenance?.missingBars).toBe(6);
    expect(snap?.provenance?.barCount).toBe(4770);
    // The profile still renders from the bars that did arrive.
    expect(snap?.result?.kind).toBe("profile");
  });

  it("an LTF profile with an unresolved tick size still spans the full row count (never a one-row 0.01 grid)", async () => {
    const HOUR = 3600;
    const LO = 1.08638, HI = 1.09399;
    // 48 hourly chart bars carrying real volume, so the range takes the
    // LTF path instead of the tick path.
    const chartBars = Array.from({ length: 48 }, (_, i) => ({
      time: T0 + i * HOUR,
      open: 1.09,
      high: 1.0939,
      low: 1.0864,
      close: 1.09,
      volume: 100,
    }));
    // 1m LTF bars ramping across the range — the real EURUSD window that
    // collapsed to a single row in production (1 Dec 2026): the symbol
    // resolve had failed, so the hook got no tick size at all.
    getCandles.mockImplementation(async (req: { timeframe?: string; fromMs?: number; toMs?: number }) => {
      const start = Math.floor((req.fromMs ?? T0 * 1000) / 1000);
      const end = Math.floor((req.toMs ?? (T0 + 48 * HOUR) * 1000) / 1000);
      const count = Math.max(0, Math.floor((end - start) / 60));
      return Array.from({ length: count }, (_, i) => {
        const mid = LO + ((HI - LO) * i) / Math.max(1, count - 1);
        return { time: start + i * 60, open: mid, high: mid + 0.0001, low: mid - 0.0001, close: mid, volume: 100 };
      });
    });
    const { ltfSnaps } = render({
      drawings: [frvp("p1", T0, T0 + 48 * HOUR - 1)],
      candles: chartBars,
      timeframe: "1h",
      tickSize: undefined, // symbol resolve failed/pending — the production case
    });
    await settle();

    const snap = ltfSnaps.get("p1");
    expect(snap?.status).toBe("ready");
    const result = snap?.result;
    expect(result?.kind).toBe("profile");
    if (result?.kind === "profile") {
      // Equal slices when the tick size is unknown: the full row count
      // (A-034: Row Size 100 is the default row count), not the single
      // 0.01-high row the old fallback produced.
      expect(result.profile.up.length).toBe(100);
      expect(result.profile.hi).toBeGreaterThan(1.094);
      expect(result.profile.hi).toBeLessThan(1.095);
      expect(result.profile.lo).toBeGreaterThan(1.086);
      expect(result.profile.lo).toBeLessThan(1.0865);
      expect(result.profile.pocPrice).toBeGreaterThanOrEqual(LO);
      expect(result.profile.pocPrice).toBeLessThanOrEqual(HI);
      const total = result.profile.up.reduce((a, b) => a + b, 0) + result.profile.down.reduce((a, b) => a + b, 0);
      expect(total).toBeCloseTo(2880 * 100, 5);
    }
  });

  it("a tick-path profile counts ticks on the LTF grid, not the chart bars (profile-depth P2)", async () => {
    const DAY = 86400;
    const dailyBars = [candle(T0), candle(T0 + DAY)]; // volumeless 1D bars
    getCandles.mockImplementation(async (req: { fromMs?: number; toMs?: number }) => {
      const start = Math.floor((req.fromMs ?? T0 * 1000) / 1000);
      const end = Math.floor((req.toMs ?? (T0 + 2 * DAY) * 1000) / 1000);
      const count = Math.max(0, Math.floor((end - start) / 60));
      return Array.from({ length: count }, (_, i) => ({
        time: start + i * 60,
        open: 1.1,
        high: 1.1005,
        low: 1.0995,
        close: 1.1002,
        volume: undefined,
      }));
    });
    const { snaps } = render({
      drawings: [frvp("p1", T0, T0 + 2 * DAY - 1)],
      candles: dailyBars,
      timeframe: "1d",
    });
    await settle();

    expect(getCandles).toHaveBeenCalledTimes(1);
    expect((getCandles.mock.calls[0]![0] as { timeframe: string }).timeframe).toBe("1m");
    const snap = snaps.get("p1");
    expect(snap?.status).toBe("ready");
    // The coverage report counts LTF bars (2,880 1m bars), not the 2 daily bars.
    expect(snap?.provenance?.rangeBars).toBe(2880);
    expect(snap?.provenance?.coveredBars).toBe(2880);
    expect(snap?.profile?.perBarTicks).toHaveLength(2880);
  });

  it("does not publish a completed tick profile after its lower-timeframe grid is cancelled", async () => {
    const DAY = 86400;
    const dailyBars = [candle(T0), candle(T0 + DAY)];
    let release!: (rows: Candle[]) => void;
    const deferred = new Promise<Candle[]>(resolve => { release = resolve; });
    getCandles.mockImplementation(() => deferred);
    const { rerender, manager, snaps } = render({
      drawings: [frvp("stale", T0, T0 + 2 * DAY - 1)],
      candles: dailyBars,
      timeframe: "1d",
    });
    await settle();
    expect(fetchTicks).toHaveBeenCalledTimes(1);
    expect(getCandles).toHaveBeenCalledTimes(1);
    expect(snaps.get("stale")?.status).toBe("loading");
    rerender({ drawings: [], candles: dailyBars, timeframe: "1d" });
    await act(async () => { release(dailyBars); await deferred; });
    expect(manager.setTickProfile).toHaveBeenCalledWith("stale", null);
    expect(snaps.get("stale")).toBeNull();
  });

  it("an LTF fetch is clamped to the replay cursor (profile-depth P2)", async () => {
    const DAY = 86400;
    const dailyBars = Array.from({ length: 199 }, (_, i) => ({
      time: T0 + i * DAY,
      open: 1.1,
      high: 1.101,
      low: 1.099,
      close: 1.1005,
      volume: 100,
    }));
    getCandles.mockImplementation(async (req: { timeframe?: string; fromMs?: number; toMs?: number }) =>
      scriptedLtfBars(req),
    );
    const cursorEnd = T0 + 100 * DAY - 1; // close of daily bar 99
    const { ltfSnaps } = render({
      drawings: [frvp("p1", T0, T0 + 199 * DAY - 1)],
      candles: dailyBars,
      timeframe: "1d",
      replayEnd: cursorEnd,
    });
    await settle();

    expect(getCandles).toHaveBeenCalledTimes(1);
    const call = getCandles.mock.calls[0]![0] as { timeframe: string; fromMs: number; toMs: number };
    // A 100-day range walks the ladder to 30m (4,800 bars < 5,000), not 1h.
    expect(call.timeframe).toBe("30m");
    expect(call.toMs).toBe((cursorEnd + 1) * 1000);
    const snap = ltfSnaps.get("p1");
    expect(snap?.status).toBe("ready");
    expect(snap?.provenance?.rangeEnd).toBe(cursorEnd);
    expect(snap?.provenance?.barCount).toBe(4800);
    expect(snap?.provenance?.estimatedBars).toBe(4800);
    expect(fetchTicks).not.toHaveBeenCalled();
  });

  it("a provider switch clears the LTF snapshot and refetches on switch back (profile-depth P2)", async () => {
    const DAY = 86400;
    const dailyBars = Array.from({ length: 199 }, (_, i) => ({
      time: T0 + i * DAY,
      open: 1.1,
      high: 1.101,
      low: 1.099,
      close: 1.1005,
      volume: 100,
    }));
    getCandles.mockImplementation(async (req: { timeframe?: string; fromMs?: number; toMs?: number }) =>
      scriptedLtfBars(req),
    );
    const props = {
      drawings: [frvp("p1", T0, T0 + 199 * DAY - 1)],
      candles: dailyBars,
      timeframe: "1d",
    };
    const { rerender, ltfSnaps, manager } = render(props);
    await settle();
    expect(ltfSnaps.get("p1")?.status).toBe("ready");
    expect(getCandles).toHaveBeenCalledTimes(1);

    rerender({ ...props, activeProvider: "biquote" });
    // The stale snapshot was dropped by the view-change clear
    // (clearLtfProfiles) before any refetch — a provider switch must
    // never show another provider's snapshot. But the drop is NOT a
    // per-drawing setLtfProfile(null): a range change alone no longer
    // clears the snapshot, so a refetch never flashes the coarser
    // chart-bar profile meanwhile (owner's AVP top row flipped 329×292
    // to 647×647 on exactly that flash).
    expect(ltfSnaps.get("p1")).toBeUndefined();
    expect(manager.setLtfProfile).not.toHaveBeenCalledWith("p1", null);
    await settle();
    // Unlike the tick path — Biquote serves no tick history — the LTF path refetches through the
    // adapter, so a fresh snapshot is already back by settle time, labelled
    // with the new active provider. (In this test the composite still
    // serves via the Deriv stub; in production activeProvider is the
    // provider actually serving the symbol.)
    expect(manager.clearLtfProfiles).toHaveBeenCalled();
    expect(ltfSnaps.get("p1")?.status).toBe("ready");
    expect(ltfSnaps.get("p1")?.provenance?.provider).toBe("biquote");
    expect(getCandles).toHaveBeenCalledTimes(2);

    rerender({ ...props, activeProvider: "deriv" });
    await settle();
    expect(getCandles).toHaveBeenCalledTimes(3);
    expect(ltfSnaps.get("p1")?.status).toBe("ready");
    expect(ltfSnaps.get("p1")?.provenance?.provider).toBe("deriv");
  });
});

