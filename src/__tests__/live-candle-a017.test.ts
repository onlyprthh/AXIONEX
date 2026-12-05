/**
 * A-017: the live candle is frozen in the Data window.
 *
 * Root cause: the bar the Data window reports (`crosshairBar`) was only
 * re-reported when history loaded, and the tick-built live bar only counted
 * when it was a fresh bucket (`live.time > last.time`). In the normal live
 * case — ticks updating the CURRENT bar, a continuation — the Data window
 * kept showing the last history bar's frozen OHLC/Vol, even though the
 * series and legend updated per tick. The relay feed was proven healthy
 * by a direct probe (its own current bar updates live).
 *
 * These tests pin both halves:
 * - `pickLiveBarForDataWindow`: a continuation live bar is reported.
 * - `applyTick` / `applyServerCandle`: ticks after a server candle at the
 *   bar open update the current bar's OHLC (and are not dropped), and
 *   ticks at/before the server candle timestamp are dropped.
 */
import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  applyServerCandle,
  applyTick,
  pickLiveBarForDataWindow,
} from "../pages/trading/ChartPanel.tsx";
import { VOLUME_TV_DEFAULTS } from "../pages/trading/volume-settings.ts";
import { createChartClock, registerChartClock } from "../lib/chart-time.ts";

type Ctx = Parameters<typeof applyTick>[1];
type Bar = Parameters<typeof applyTick>[1]["lastCandle"] extends { current: infer T } ? NonNullable<T> : never;

// 2 Dec 2026, 13:00 UTC == 18:30 IST — the live 1h bar from the report.
const BAR_OPEN_UTC = 1796216400;
const CLOCK = createChartClock(true, "Asia/Calcutta");
const BAR_TIME = CLOCK.to(BAR_OPEN_UTC) as number;

function fakeSeries() {
  const updates: unknown[] = [];
  const series = {
    update: (row: unknown) => {
      updates.push(row);
    },
    data: (): unknown[] => [],
    setData: () => {},
  };
  registerChartClock(series, CLOCK);
  return { series, updates };
}

function makeCtx(
  series: unknown,
  lastCandle: Bar | null,
  legendCalls: unknown[],
  displayedLoadKey = "FX:GBPUSD:1h",
): Ctx {
  return {
    series: series as Ctx["series"],
    volume: null,
    lastCandle: { current: lastCandle },
    previousClose: { current: undefined },
    colorByPreviousClose: false,
    sessionOffset: { current: 0 },
    sessionOpenByDay: { current: new Map() },
    sessionRule: { current: undefined },
    liveCandleTs: { current: 0 },
    legendVol: { current: null },
    volumeLabel: { current: null },
    gapAt: { current: 0 },
    bidLine: { current: null },
    askLine: { current: null },
    midLine: { current: null },
    colors: {} as Ctx["colors"],
    volumeSettings: VOLUME_TV_DEFAULTS,
    timeframe: "1h" as Ctx["timeframe"],
    symbol: "FX:GBPUSD",
    displayedLoadKey,
    qc: new QueryClient(),
    setLegend: ((v: unknown) => {
      legendCalls.push(v);
    }) as unknown as Ctx["setLegend"],
  } as Ctx;
}

function histBar(): Bar {
  return {
    time: BAR_TIME as never,
    open: 1.30268,
    high: 1.30268,
    low: 1.30205,
    close: 1.3021,
  };
}

describe("pickLiveBarForDataWindow (A-017)", () => {
  it("reports the live bar for a continuation of the current bar", () => {
    const live = {
      ...histBar(),
      high: 1.30268,
      low: 1.30188,
      close: 1.30212,
    };
    const reported = pickLiveBarForDataWindow(histBar(), live, null);
    expect(reported).not.toBeNull();
    expect(reported!.open).toBe(1.30268);
    expect(reported!.low).toBe(1.30188);
    expect(reported!.close).toBe(1.30212);
    expect(reported!.time).toBe(BAR_TIME);
  });

  it("reports the live bar for a fresh bucket", () => {
    const live = {
      time: (BAR_TIME + 3600) as never,
      open: 1.30212,
      high: 1.3022,
      low: 1.302,
      close: 1.30215,
    };
    const reported = pickLiveBarForDataWindow(histBar(), live, 500);
    expect(reported).not.toBeNull();
    expect(reported!.open).toBe(1.30212);
    expect(reported!.volume).toBe(500);
  });

  it("returns null when the live bar is older than history", () => {
    const live = { ...histBar(), time: (BAR_TIME - 3600) as never };
    expect(pickLiveBarForDataWindow(histBar(), live, null)).toBeNull();
  });

  it("returns null with no live bar or no history bar", () => {
    expect(pickLiveBarForDataWindow(histBar(), null, null)).toBeNull();
    expect(pickLiveBarForDataWindow(undefined, histBar(), null)).toBeNull();
  });
});

describe("applyTick (A-017)", () => {
  it("updates the current bar's OHLC when the tick moves below its low", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls);
    // 13:05 UTC, mid 1.30188 — below the bar's low of 1.30205.
    applyTick({ bid: 1.30187, ask: 1.30189, timestamp: (BAR_OPEN_UTC + 300) * 1000 }, ctx);
    expect(updates).toHaveLength(1);
    const bar = updates[0] as { open: number; high: number; low: number; close: number; time: number };
    expect(bar.time).toBe(BAR_TIME);
    expect(bar.open).toBe(1.30268);
    expect(bar.high).toBe(1.30268);
    expect(bar.low).toBeCloseTo(1.30188, 10);
    expect(bar.close).toBeCloseTo(1.30188, 10);
    expect(ctx.lastCandle.current?.close).toBeCloseTo(1.30188, 10);
    expect(legendCalls.length).toBeGreaterThan(0);
  });

  it("does not drop ticks after a server candle stamped at the bar open", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls);
    // Server candle for the current bar, stamped at its open (seconds,
    // as the relay's bars carry them).
    applyServerCandle(
      { open: 1.30268, high: 1.30268, low: 1.30205, close: 1.3021, timestamp: BAR_OPEN_UTC },
      ctx,
    );
    expect(updates).toHaveLength(1);
    expect(ctx.liveCandleTs.current).toBe(BAR_OPEN_UTC * 1000);
    // Ticks inside the bar must still update it.
    applyTick({ bid: 1.30199, ask: 1.30201, timestamp: (BAR_OPEN_UTC + 600) * 1000 }, ctx);
    expect(updates).toHaveLength(2);
    const bar = updates[1] as { low: number; close: number };
    expect(bar.low).toBeCloseTo(1.302, 10);
    expect(bar.close).toBeCloseTo(1.302, 10);
  });

  it("drops ticks at or before the server candle timestamp", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls);
    applyServerCandle(
      { open: 1.30268, high: 1.30268, low: 1.30205, close: 1.3021, timestamp: BAR_OPEN_UTC },
      ctx,
    );
    const before = updates.length;
    applyTick({ bid: 1.30187, ask: 1.30189, timestamp: (BAR_OPEN_UTC - 60) * 1000 }, ctx);
    applyTick({ bid: 1.30187, ask: 1.30189, timestamp: BAR_OPEN_UTC * 1000 }, ctx);
    expect(updates).toHaveLength(before);
  });

  it("seeds a new bar when the tick lands in the next bucket", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls);
    // 14:05 UTC — the next 1h bucket (19:30 IST).
    applyTick({ bid: 1.3022, ask: 1.30224, timestamp: (BAR_OPEN_UTC + 3900) * 1000 }, ctx);
    expect(updates).toHaveLength(1);
    const bar = updates[0] as { time: number; open: number; close: number };
    expect(bar.time).toBe(BAR_TIME + 3600);
    expect(bar.open).toBeCloseTo(1.30222, 10);
    expect(bar.close).toBeCloseTo(1.30222, 10);
  });

  it("applyServerCandle paints the authoritative bar and arms the tick guard", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls);
    applyServerCandle(
      { open: 1.30268, high: 1.3027, low: 1.30187, close: 1.30196, volume: 2455, timestamp: BAR_OPEN_UTC },
      ctx,
    );
    expect(updates).toHaveLength(1);
    const bar = updates[0] as { open: number; high: number; low: number; close: number; time: number };
    expect(bar).toMatchObject({ open: 1.30268, high: 1.3027, low: 1.30187, close: 1.30196, time: BAR_TIME });
    expect(ctx.lastCandle.current?.close).toBe(1.30196);
  });
});

describe("applyTick with last price (fix/live-candle)", () => {
  it("tracks the last price for the close, not the mid, when the feed carries it", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls);
    // Mid 1.30188, last price 1.30180 — inside the spread, below the bar's
    // low. TradingView's candle close is the last price, not the mid.
    applyTick({ bid: 1.30187, ask: 1.30189, last: 1.3018, timestamp: (BAR_OPEN_UTC + 300) * 1000 }, ctx);
    expect(updates).toHaveLength(1);
    const bar = updates[0] as { high: number; low: number; close: number };
    expect(bar.low).toBeCloseTo(1.3018, 10);
    expect(bar.close).toBeCloseTo(1.3018, 10);
    expect(bar.high).toBe(1.30268);
    expect(ctx.lastCandle.current?.close).toBeCloseTo(1.3018, 10);
  });

  it("falls back to the mid when the feed carries no last price", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls);
    applyTick({ bid: 1.30187, ask: 1.30189, timestamp: (BAR_OPEN_UTC + 300) * 1000 }, ctx);
    expect(updates).toHaveLength(1);
    const bar = updates[0] as { close: number };
    expect(bar.close).toBeCloseTo(1.30188, 10);
  });

  it("updates the bar when only the last price moves — same book, new last", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls);
    // The quote session's lp prints inside the spread without moving the
    // book (measured: lp and book changes never coincide on one event).
    // The candle must still move: the close tracks `last`, and a tick
    // whose last moved is new even when bid/ask did not.
    applyTick({ bid: 1.30187, ask: 1.30189, last: 1.3018, timestamp: (BAR_OPEN_UTC + 300) * 1000 }, ctx);
    applyTick({ bid: 1.30187, ask: 1.30189, last: 1.30182, timestamp: (BAR_OPEN_UTC + 301) * 1000 }, ctx);
    expect(updates).toHaveLength(2);
    expect((updates[1] as { close: number }).close).toBeCloseTo(1.30182, 10);
    expect(ctx.lastCandle.current?.close).toBeCloseTo(1.30182, 10);
  });

  it("ignores an invalid last price and falls back to the mid", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls);
    applyTick({ bid: 1.30187, ask: 1.30189, last: 0, timestamp: (BAR_OPEN_UTC + 300) * 1000 }, ctx);
    applyTick({ bid: 1.30187, ask: 1.30189, last: Number.NaN, timestamp: (BAR_OPEN_UTC + 301) * 1000 }, ctx);
    applyTick({ bid: 1.30187, ask: 1.30189, last: -1, timestamp: (BAR_OPEN_UTC + 302) * 1000 }, ctx);
    expect(updates).toHaveLength(3);
    for (const u of updates) expect((u as { close: number }).close).toBeCloseTo(1.30188, 10);
  });

  it("seeds a new bar's open from the last price", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls);
    // 14:05 UTC — the next 1h bucket. Mid 1.30222, last 1.30218.
    applyTick({ bid: 1.3022, ask: 1.30224, last: 1.30218, timestamp: (BAR_OPEN_UTC + 3900) * 1000 }, ctx);
    expect(updates).toHaveLength(1);
    const bar = updates[0] as { time: number; open: number; close: number };
    expect(bar.time).toBe(BAR_TIME + 3600);
    expect(bar.open).toBeCloseTo(1.30218, 10);
    expect(bar.close).toBeCloseTo(1.30218, 10);
  });
});

describe("displayed-load gate (F5)", () => {
  it("does not paint a new-timeframe tick into the old series while its history is in flight", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    // The chart still shows the 15m bars; the user just switched to 1h.
    // The tick is bucketed 1h — its bucket (13:00) is newer than the old
    // series' last bar only when the old series ends before it, and the
    // timestamp guard alone would let it through. The gate must stop it.
    const ctx = makeCtx(series, histBar(), legendCalls, "FX:GBPUSD:15m");
    applyTick({ bid: 1.3022, ask: 1.30224, timestamp: (BAR_OPEN_UTC + 3900) * 1000 }, ctx);
    expect(updates).toHaveLength(0);
    expect(ctx.lastCandle.current?.close).toBe(1.3021);
  });

  it("does not paint a new-timeframe server candle into the old series", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls, "FX:GBPUSD:15m");
    // The 1h candle's timestamp equals the old last bar's time, so the
    // timestamp guard (ts < last) would NOT reject it — only the gate does.
    applyServerCandle(
      { open: 1.30268, high: 1.3027, low: 1.30187, close: 1.30196, volume: 2455, timestamp: BAR_OPEN_UTC },
      ctx,
    );
    expect(updates).toHaveLength(0);
    expect(ctx.lastCandle.current?.close).toBe(1.3021);
  });

  it("merges resume once the displayed load matches the requested one", () => {
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls, "FX:GBPUSD:1h");
    applyTick({ bid: 1.30187, ask: 1.30189, timestamp: (BAR_OPEN_UTC + 300) * 1000 }, ctx);
    expect(updates).toHaveLength(1);
    expect(ctx.lastCandle.current?.close).toBeCloseTo(1.30188, 10);
  });

  it("a cached (stale) last bar is corrected by the next tick", () => {
    // F5: the history cache may serve a last bar up to a TTL old. The
    // live tick path must correct it within a tick — the cached bar is
    // the current bucket, so the tick continues it with the fresh price.
    const { series, updates } = fakeSeries();
    const legendCalls: unknown[] = [];
    const ctx = makeCtx(series, histBar(), legendCalls, "FX:GBPUSD:1h");
    expect(ctx.lastCandle.current?.close).toBe(1.3021);
    applyTick({ bid: 1.30249, ask: 1.30251, last: 1.3025, timestamp: (BAR_OPEN_UTC + 300) * 1000 }, ctx);
    expect(updates).toHaveLength(1);
    const bar = updates[0] as { time: number; open: number; close: number };
    expect(bar.time).toBe(BAR_TIME);
    expect(bar.open).toBe(1.30268);
    expect(bar.close).toBeCloseTo(1.3025, 10);
    expect(ctx.lastCandle.current?.close).toBeCloseTo(1.3025, 10);
  });
});
