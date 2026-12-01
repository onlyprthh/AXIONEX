import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionBreaks, applyOpacity } from "../lib/chart-plugins/session-breaks/session-breaks.ts";
import { fromChartTime, setChartTimeShift, setChartTimezone, toChartTime } from "../lib/chart-time.ts";

const DAY = 86_400;
const MON = Date.UTC(2026, 11, 7, 0, 0, 0) / 1000; // Monday 2026-12-07 00:00 UTC
const TUE = MON + DAY;
const WED = MON + 2 * DAY;
const THU = MON + 3 * DAY;
const FRI = MON + 4 * DAY;
const NEXT_MON = MON + 7 * DAY;

// Hourly bars for the given UTC-midnight day starts (FX has no weekend bars).
function buildBars(days: number[]) {
  const bars: { time: number; open: number; high: number; low: number; close: number }[] = [];
  for (const day of days) {
    for (let h = 0; h < 24; h++) {
      bars.push({ time: toChartTime(day + h * 3600), open: 1.16, high: 1.161, low: 1.159, close: 1.1605 });
    }
  }
  return bars;
}

const WEEK1 = [MON, TUE, WED, THU, FRI];
const TWO_WEEKS = [...WEEK1, NEXT_MON, NEXT_MON + DAY, NEXT_MON + 2 * DAY, NEXT_MON + 3 * DAY, NEXT_MON + 4 * DAY];

function buildHarness(days: number[], opts: ConstructorParameters<typeof SessionBreaks>[0] = {}) {
  const bars = buildBars(days);
  let dataChanged: ((scope: string) => void) | undefined;
  // 60px per hour, consistent between the bar-time and logical mappings —
  // a future break at logical index L lands where bar L would sit.
  const timeScale = {
    timeToCoordinate: (t: number) => (fromChartTime(t) - MON) / 60,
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
    rule: { kind: "utc-midnight", tradesWeekends: false },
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

  it("places daily breaks at 00:00 UTC, not chart-timezone midnight", () => {
    const { primitive } = buildHarness(WEEK1);
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical.map((b) => b.utc)).toEqual([TUE, WED, THU, FRI]);
    expect(historical.every((b) => b.kind === "daily")).toBe(true);
    // The old bug's positions (18:30 UTC) must not appear.
    expect(historical.map((b) => b.utc)).not.toContain(MON + 18.5 * 3600);
  });

  it("labels each day with its weekday, centred on that day's bars", () => {
    const { primitive } = buildHarness(WEEK1);
    expect(primitive.dayRanges().map((r) => r.text)).toEqual([
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
    ]);
    expect(primitive.dayRanges()[0]).toMatchObject({
      firstTime: toChartTime(MON),
      lastTime: toChartTime(MON + 23 * 3600),
    });
  });

  it("projects future sessions past the last bar without fake candles", () => {
    const { primitive, bars } = buildHarness(WEEK1);
    const future = primitive.breaks().filter((b) => b.future);
    expect(future.length).toBeGreaterThan(0);
    expect(future[0]!.utc).toBe(NEXT_MON); // weekend skipped
    expect(future[0]!.kind).toBe("daily"); // weekly off → Monday is a daily break
    expect(future[0]!.logical).toBe(119 + 49); // last bar index + 49 hourly steps
    expect(bars).toHaveLength(120); // no bars were fabricated
  });

  it("weekly separators replace the Monday daily break (no duplicate line)", () => {
    const { primitive } = buildHarness(TWO_WEEKS, { showWeekly: true });
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical.map((b) => b.utc)).toEqual([
      TUE,
      WED,
      THU,
      FRI,
      NEXT_MON,
      NEXT_MON + DAY,
      NEXT_MON + 2 * DAY,
      NEXT_MON + 3 * DAY,
      NEXT_MON + 4 * DAY,
    ]);
    const monday2 = historical.find((b) => b.utc === NEXT_MON)!;
    expect(monday2.kind).toBe("weekly");
    expect(historical.filter((b) => b.utc === NEXT_MON)).toHaveLength(1);
  });

  it("with weekly off, the second Monday is a plain daily break", () => {
    const { primitive } = buildHarness(TWO_WEEKS);
    const monday2 = primitive.breaks().find((b) => b.utc === NEXT_MON && !b.future)!;
    expect(monday2.kind).toBe("daily");
  });

  it("positions historical breaks by bar time and future breaks by logical index", () => {
    const { primitive } = buildHarness(WEEK1);
    const positions = primitive.positions();
    expect(positions).toContainEqual({ x: 24 * 60, kind: "daily" }); // Tuesday 00:00
    expect(positions).toContainEqual({ x: (119 + 49) * 60, kind: "daily" }); // next Monday, projected
  });

  it("appends a break incrementally when a live bar opens a new session", () => {
    const { primitive, bars, fireDataChanged } = buildHarness(WEEK1);
    const before = primitive.breaks().filter((b) => !b.future).length;
    // Same bar ticking: no new break.
    fireDataChanged("update");
    expect(primitive.breaks().filter((b) => !b.future)).toHaveLength(before);
    // A new bar at next Monday 00:00 UTC opens a new session.
    bars.push({ time: toChartTime(NEXT_MON), open: 1.16, high: 1.161, low: 1.159, close: 1.1605 });
    fireDataChanged("update");
    const historical = primitive.breaks().filter((b) => !b.future);
    expect(historical).toHaveLength(before + 1);
    expect(historical[historical.length - 1]!.utc).toBe(NEXT_MON);
    expect(primitive.dayRanges().map((r) => r.text).slice(-1)).toEqual(["Monday"]);
  });

  it("applyOpacity rewrites the alpha of hex and rgba colours", () => {
    expect(applyOpacity("#8296be", 0.5)).toBe("rgba(130, 150, 190, 0.5)");
    expect(applyOpacity("rgba(130, 150, 190, 0.9)", 0.5)).toBe("rgba(130, 150, 190, 0.5)");
    expect(applyOpacity("rgb(130, 150, 190)", 0.25)).toBe("rgba(130, 150, 190, 0.25)");
    expect(applyOpacity("red", 0.5)).toBe("red");
  });
});
