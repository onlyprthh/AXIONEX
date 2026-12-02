import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionBreaks, applyOpacity } from "../lib/chart-plugins/session-breaks/session-breaks.ts";
import { ruleForSessionSpec, ruleForSymbol } from "../lib/chart-plugins/session-breaks/session-calendar.ts";
import { fromChartTime, setChartTimeShift, setChartTimezone, toChartTime } from "../lib/chart-time.ts";

const DAY = 86_400;
const MON = Date.UTC(2026, 11, 7, 0, 0, 0) / 1000; // Monday 2026-12-07 00:00 UTC
// Winter (EST): the FX week opens Sunday 22:00 UTC = 17:00 New York.
const WEEK_START = MON - 2 * 3600; // Sunday 2026-12-06 22:00 UTC
const TUE_START = MON + 22 * 3600; // Monday 22:00 UTC (Tuesday's session)
const WED_START = TUE_START + DAY;
const THU_START = WED_START + DAY;
const FRI_START = THU_START + DAY;
const NEXT_MON = MON + 7 * DAY;
const NEXT_MON_START = NEXT_MON - 2 * 3600; // Sunday 2026-12-13 22:00 UTC
const NEXT_TUE_START = NEXT_MON_START + DAY;
const NEXT_WED_START = NEXT_TUE_START + DAY;
const NEXT_THU_START = NEXT_WED_START + DAY;
const NEXT_FRI_START = NEXT_THU_START + DAY;

const FX = ruleForSymbol("forex");

// Hourly bars for a real FX week: Sunday 22:00 UTC through Friday 21:00
// UTC (120 bars). The market is closed before Sunday 22:00 and after
// Friday 22:00, so there are no weekend bars and no Friday 22:00 bar.
// Built lazily inside each test: toChartTime depends on the chart
// timezone, which beforeEach sets to Asia/Kolkata — bars built at module
// level would use whatever zone the process started in, and the primitive
// (which converts back with the Asia/Kolkata clock) would then see every
// bar 5:30 early under a UTC process zone.
function buildBars(startUtc: number, count: number, stepSec = 3600) {
  const bars: { time: number; open: number; high: number; low: number; close: number }[] = [];
  for (let i = 0; i < count; i++) {
    bars.push({ time: toChartTime(startUtc + i * stepSec), open: 1.16, high: 1.161, low: 1.159, close: 1.1605 });
  }
  return bars;
}

const week1Bars = () => buildBars(WEEK_START, 120);
const twoWeekBars = () => [...week1Bars(), ...buildBars(NEXT_MON_START, 120)];

function buildHarness(bars: ReturnType<typeof buildBars>, opts: ConstructorParameters<typeof SessionBreaks>[0] = {}) {
  let dataChanged: ((scope: string) => void) | undefined;
  // 60px per bar; logical positions are bar-index based (like the real
  // time scale). timeToCoordinate is a fallback only — breaks carry a
  // fractional logical index, so it is never consulted for them.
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
  const primitive = new SessionBreaks({
    rule: FX,
    intervalSec: 3600,
    ...opts,
  });
  primitive.attached({ chart, series, requestUpdate: () => undefined } as never);
  return {
    primitive,
    bars,
    fireDataChanged: (scope: string) => dataChanged?.(scope),
  };
}

describe("SessionBreaks", () => {
  // The chart renders in Asia/Kolkata (+5:30) — the owner's zone. The old
  // primitive keyed bars by their chart-shifted times, which put FX breaks
  // at chart-timezone midnight (18:30 UTC). These tests fail under that bug
  // and pass only when breaks are computed in real UTC.
  beforeEach(() => {
    setChartTimeShift(true);
    setChartTimezone("Asia/Kolkata");
  });
  afterEach(() => {
    setChartTimezone(null);
    setChartTimeShift(true);
  });

  it("places daily breaks at 22:00 UTC (17:00 New York), not chart-timezone midnight", () => {
    const { primitive } = buildHarness(week1Bars());
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical.map((b) => b.utc)).toEqual([TUE_START, WED_START, THU_START, FRI_START]);
    expect(historical.every((b) => b.kind === "daily")).toBe(true);
    // The old bugs' positions must not appear: UTC midnight (00:00) and
    // chart-timezone midnight (18:30 UTC).
    expect(historical.map((b) => b.utc)).not.toContain(MON);
    expect(historical.map((b) => b.utc)).not.toContain(MON + 18.5 * 3600);
  });

  it("labels each day with its session weekday, centred on that day's bars", () => {
    const { primitive } = buildHarness(week1Bars());
    expect(primitive.dayRanges().map((r) => r.text)).toEqual([
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
    ]);
    // Monday's session starts Sunday 22:00 UTC — its label spans the
    // Sunday-evening bars too, not just Monday 00:00 onwards.
    expect(primitive.dayRanges()[0]).toMatchObject({
      firstTime: toChartTime(WEEK_START),
      lastTime: toChartTime(WEEK_START + 23 * 3600),
    });
    expect(primitive.dayRanges()[1]).toMatchObject({
      firstTime: toChartTime(TUE_START),
      lastTime: toChartTime(TUE_START + 23 * 3600),
    });
  });

  it("projects future sessions past the last bar without fake candles", () => {
    const { primitive, bars } = buildHarness(week1Bars());
    const future = primitive.breaks().filter((b) => b.future);
    expect(future.length).toBeGreaterThan(0);
    expect(future[0]!.utc).toBe(NEXT_MON_START); // Sunday 22:00 UTC, weekend skipped
    expect(future[0]!.kind).toBe("daily"); // weekly off → Monday is a daily break
    // A-011: the break lands on the projected bar at its time — the first
    // projected bar after Friday 21:00 UTC is Sunday 22:00 UTC (index
    // 120). The old continuous-time arithmetic gave 119 + 49 (49 hourly
    // steps), which pointed at a projected bar days later once the
    // projection went sparse.
    expect(future[0]!.logical).toBe(120);
    expect(bars).toHaveLength(120); // no bars were fabricated
  });

  it("weekly separators replace the Monday daily break (no duplicate line)", () => {
    const { primitive } = buildHarness(twoWeekBars(), { showWeekly: true });
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical.map((b) => b.utc)).toEqual([
      TUE_START,
      WED_START,
      THU_START,
      FRI_START,
      NEXT_MON_START,
      NEXT_TUE_START,
      NEXT_WED_START,
      NEXT_THU_START,
      NEXT_FRI_START,
    ]);
    const monday2 = historical.find((b) => b.utc === NEXT_MON_START)!;
    expect(monday2.kind).toBe("weekly");
    expect(historical.filter((b) => b.utc === NEXT_MON_START)).toHaveLength(1);
  });

  it("with weekly off, the second Monday is a plain daily break", () => {
    const { primitive } = buildHarness(twoWeekBars());
    const monday2 = primitive.breaks().find((b) => b.utc === NEXT_MON_START && !b.future)!;
    expect(monday2.kind).toBe("daily");
  });

  it("positions historical breaks by fractional logical index and future breaks the same way", () => {
    const { primitive } = buildHarness(week1Bars());
    const positions = primitive.positions();
    // Tuesday's session starts at the Monday 22:00 UTC bar, index 24.
    expect(positions).toContainEqual({ x: 24 * 60, kind: "daily" });
    expect(positions).toContainEqual({ x: 120 * 60, kind: "daily" }); // next Monday, projected (A-011)
  });

  it("places a coarse-interval break at the true session start inside the bar", () => {
    // 4h bars from Sunday 20:00 UTC: the Monday session starts Sunday
    // 22:00 UTC, halfway through the Sunday 20:00 bar — the line must sit
    // mid-bar (logical 0.5), not on the Monday 00:00 bar.
    const bars4h = buildBars(WEEK_START - 2 * 3600, 25, 4 * 3600);
    const { primitive } = buildHarness(bars4h, { intervalSec: 4 * 3600 });
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical.map((b) => b.utc)).toEqual([WEEK_START, TUE_START, WED_START, THU_START]);
    expect(historical.map((b) => b.logical)).toEqual([0.5, 6.5, 12.5, 18.5]);
    expect(primitive.positions()).toContainEqual({ x: 0.5 * 60, kind: "daily" });
    expect(primitive.positions()).toContainEqual({ x: 6.5 * 60, kind: "daily" });
  });

  it("appends a break incrementally when a live bar opens a new session", () => {
    const { primitive, bars, fireDataChanged } = buildHarness(week1Bars());
    const before = primitive.breaks().filter((b) => !b.future).length;
    // Same bar ticking: no new break.
    fireDataChanged("update");
    expect(primitive.breaks().filter((b) => !b.future)).toHaveLength(before);
    // A new bar at next Sunday 22:00 UTC opens Monday's session.
    bars.push({ time: toChartTime(NEXT_MON_START), open: 1.16, high: 1.161, low: 1.159, close: 1.1605 });
    fireDataChanged("update");
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical).toHaveLength(before + 1);
    expect(historical[historical.length - 1]!.utc).toBe(NEXT_MON_START);
    expect(primitive.dayRanges().map((r) => r.text).slice(-1)).toEqual(["Monday"]);
  });

  it("with daily and weekly off, the indicator draws nothing (legend eye-off)", () => {
    const { primitive } = buildHarness(week1Bars(), { showDaily: false, showWeekly: false });
    expect(primitive.breaks()).toEqual([]);
    expect(primitive.positions()).toEqual([]);
  });

  it("with daily off and weekly on, only the Monday weekly line remains", () => {
    const { primitive } = buildHarness(twoWeekBars(), { showDaily: false, showWeekly: true });
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical.map((b) => b.utc)).toEqual([NEXT_MON_START]);
    expect(historical[0]!.kind).toBe("weekly");
  });

  it("applyOpacity rewrites the alpha of hex and rgba colours", () => {
    expect(applyOpacity("#8296be", 0.5)).toBe("rgba(130, 150, 190, 0.5)");
    expect(applyOpacity("rgba(130, 150, 190, 0.9)", 0.5)).toBe("rgba(130, 150, 190, 0.5)");
    expect(applyOpacity("rgb(130, 150, 190)", 0.25)).toBe("rgba(130, 150, 190, 0.25)");
    expect(applyOpacity("red", 0.5)).toBe("red");
  });

  it("derives breaks from the symbol's session spec: FX:GBPUSD 1700-1700 on the production window", () => {
    // Regression for the 2 Dec 2026 live failure: production showed 00:00
    // UTC lines because the rule fell through to the UTC-midnight fallback
    // when the category string never reached the plugin. The rule now
    // comes from the symbol's own session spec ("1700-1700" /
    // "America/New_York" from the relay /symbol record), so the same
    // 15m window breaks at 22:00 UTC with Monday/Tuesday/Wednesday labels
    // and no Sunday stub — whatever the category string does.
    const specRule = ruleForSessionSpec({ session: "1700-1700", timezone: "America/New_York" }, undefined);
    const start = Date.UTC(2026, 10, 29, 22, 0, 0) / 1000; // Sun 29 Nov 22:00 UTC
    const bars = buildBars(start, 3 * 96, 900); // 15m bars, 3 days
    const { primitive } = buildHarness(bars, { rule: specRule, intervalSec: 900 });
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical.map((b) => b.utc)).toEqual([
      Date.UTC(2026, 10, 30, 22, 0, 0) / 1000, // Mon 30 Nov 22:00 UTC
      Date.UTC(2026, 11, 1, 22, 0, 0) / 1000, // Tue 1 Dec 22:00 UTC
    ]);
    expect(primitive.dayRanges().map((r) => r.text)).toEqual(["Monday", "Tuesday", "Wednesday"]);
    // The fallback's positions must not appear: 00:00 UTC breaks and a
    // Sunday label would mean the spec never reached the primitive.
    expect(historical.map((b) => b.utc)).not.toContain(Date.UTC(2026, 11, 1, 0, 0, 0) / 1000);
    expect(primitive.dayRanges().map((r) => r.text)).not.toContain("Sunday");
  });

  it("derives breaks from the symbol's session spec: FX:XAUUSD 1800-1700 opens 23:00 UTC in winter", () => {
    const xauRule = ruleForSessionSpec(
      { session: "1800-1700|1800-1645:6", timezone: "America/New_York" },
      "commodity",
    );
    const xauStart = Date.UTC(2026, 11, 6, 23, 0, 0) / 1000; // Sun 6 Dec 23:00 UTC
    const { primitive } = buildHarness(buildBars(xauStart, 120), { rule: xauRule, intervalSec: 3600 });
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical.map((b) => b.utc)).toEqual([
      Date.UTC(2026, 11, 7, 23, 0, 0) / 1000,
      Date.UTC(2026, 11, 8, 23, 0, 0) / 1000,
      Date.UTC(2026, 11, 9, 23, 0, 0) / 1000,
      Date.UTC(2026, 11, 10, 23, 0, 0) / 1000,
    ]);
    expect(primitive.dayRanges().map((r) => r.text)).toEqual([
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
    ]);
    // Tuesday's session starts at the Monday 23:00 UTC bar, index 24.
    expect(primitive.positions()).toContainEqual({ x: 24 * 60, kind: "daily" });
  });
});
