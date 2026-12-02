import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSessionBreaks, type PluginBuildCtx } from "../lib/chart-plugins/session-breaks/build-session-breaks.ts";
import { SessionBreaks } from "../lib/chart-plugins/session-breaks/session-breaks.ts";
import { fromChartTime, setChartTimeShift, setChartTimezone, toChartTime } from "../lib/chart-time.ts";

function mustBuild(ctx: PluginBuildCtx): SessionBreaks {
  const primitive = buildSessionBreaks(ctx);
  expect(primitive).toBeInstanceOf(SessionBreaks);
  if (!(primitive instanceof SessionBreaks)) throw new Error("buildSessionBreaks returned null");
  return primitive;
}

/**
 * The spec-derived session rule reaches the session-breaks primitive
 * (Defect 1, 2 Dec 2026).
 *
 * The rule itself is pinned in session-calendar.test.ts; this file pins
 * the wiring one level up: `buildSessionBreaks` — the factory the chart
 * plugin effect calls — must turn a resolved FX symbol's session spec
 * ("1700-1700" / "America/New_York") into 22:00 UTC breaks, fall back
 * through the category when the spec is absent, and keep UTC midnight
 * only when both are absent. It also pins the line style: a fresh
 * install renders SOLID (live TradingView, 2 Dec 2026) while an
 * explicitly stored "dashed" style is preserved, never overridden.
 */

const DAY = 86_400;
const MON = Date.UTC(2026, 11, 7, 0, 0, 0) / 1000; // Monday 2026-12-07 00:00 UTC
const WEEK_START = MON - 2 * 3600; // Sunday 2026-12-06 22:00 UTC
const TUE_START = MON + 22 * 3600;
const WED_START = TUE_START + DAY;
const THU_START = WED_START + DAY;
const FRI_START = THU_START + DAY;

function buildBars(startUtc: number, count: number, stepSec = 3600) {
  const bars: { time: number; open: number; high: number; low: number; close: number }[] = [];
  for (let i = 0; i < count; i++) {
    bars.push({ time: toChartTime(startUtc + i * stepSec), open: 1.16, high: 1.161, low: 1.159, close: 1.1605 });
  }
  return bars;
}

function attach(bars: ReturnType<typeof buildBars>, primitive: SessionBreaks) {
  let dataChanged: ((scope: string) => void) | undefined;
  const timeScale = {
    timeToCoordinate: (t: number) => (fromChartTime(t) - WEEK_START) / 60,
    logicalToCoordinate: (l: number) => l * 60,
    coordinateToLogical: (x: number) => x / 60,
    width: () => 14400,
    height: () => 30,
    getVisibleLogicalRange: () => ({ from: 0, to: bars.length - 1 }),
    subscribeVisibleLogicalRangeChange: () => undefined,
    unsubscribeVisibleLogicalRangeChange: () => undefined,
  };
  const chart = {
    timeScale: () => timeScale,
    paneSize: () => ({ width: 14400, height: 600 }),
    options: () => ({ layout: { background: { type: "solid", color: "#101113" } }, crosshair: { mode: 0 } }),
  };
  const series = {
    data: () => bars,
    subscribeDataChanged: (cb: (scope: string) => void) => {
      dataChanged = cb;
    },
    unsubscribeDataChanged: () => {
      dataChanged = undefined;
    },
  };
  primitive.attached({ chart, series, requestUpdate: () => undefined } as never);
  return { fireDataChanged: (scope: string) => dataChanged?.(scope) };
}

describe("buildSessionBreaks: spec-derived rule reaches the primitive", () => {
  beforeEach(() => {
    setChartTimeShift(true);
    setChartTimezone("Asia/Kolkata");
  });
  afterEach(() => {
    setChartTimezone(null);
    setChartTimeShift(true);
  });

  it("FX:GBPUSD's spec (1700-1700 New York) yields 22:00 UTC breaks", () => {
    const primitive = mustBuild({
      isDark: false,
      timeframe: "1h",
      symbolCategory: "FOREX",
      symbolSession: "1700-1700",
      symbolSessionTimezone: "America/New_York",
    });
    expect(primitive.options().rule).toEqual({ kind: "ny-1700", tradesWeekends: false });
    attach(buildBars(WEEK_START, 120), primitive);
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical.map((b) => b.utc)).toEqual([TUE_START, WED_START, THU_START, FRI_START]);
    expect(historical.map((b) => b.utc)).not.toContain(MON);
  });

  it("fallback chain: no spec + FOREX category still yields ny-1700; neither yields UTC midnight", () => {
    const fromCategory = mustBuild({
      isDark: false,
      timeframe: "1h",
      symbolCategory: "FOREX",
    });
    expect(fromCategory.options().rule).toEqual({ kind: "ny-1700", tradesWeekends: false });
    const fromNothing = mustBuild({ isDark: false, timeframe: "1h" });
    expect(fromNothing.options().rule).toEqual({ kind: "utc-midnight", tradesWeekends: false });
  });

  it("default line style is solid; a stored dashed style is preserved, not overridden", () => {
    const fresh = mustBuild({
      isDark: false,
      timeframe: "1h",
      symbolCategory: "FOREX",
      symbolSession: "1700-1700",
      symbolSessionTimezone: "America/New_York",
    });
    expect(fresh.options().dash).toEqual([]);
    const storedDashed = mustBuild({
      isDark: false,
      timeframe: "1h",
      symbolCategory: "FOREX",
      symbolSession: "1700-1700",
      symbolSessionTimezone: "America/New_York",
      sessionBreaksLineStyle: "dashed",
    });
    expect(storedDashed.options().dash).toEqual([5, 5]);
    const storedDotted = mustBuild({
      isDark: false,
      timeframe: "1h",
      sessionBreaksLineStyle: "dotted",
    });
    expect(storedDotted.options().dash).toEqual([1, 4]);
  });
});
