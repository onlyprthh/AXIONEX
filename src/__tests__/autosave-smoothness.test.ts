import { describe, expect, it, vi } from "vitest";
import { createRafCoalescedSetter } from "../lib/raf-coalesce.ts";
import { localOffsetSec, setChartTimezone, setChartTimeShift, toChartTime } from "../lib/chart-time.ts";
import { formatAxisTime, setAxisTimeOptions } from "../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import { DEFAULT_CHART_PREFS } from "../hooks/useChartPreferences.ts";

describe("new settings defaults", () => {
  it("defaults to Kolkata timezone, 12-hour clock and Prtha's indicator legend", () => {
    expect(DEFAULT_CHART_PREFS.chartTimezone).toBe("Asia/Kolkata");
    expect(DEFAULT_CHART_PREFS.timeHoursFormat).toBe("12-hours");
    expect(DEFAULT_CHART_PREFS.dateFormat).toBe("29 Sep '97");
    expect(DEFAULT_CHART_PREFS.showDayOfWeek).toBe(false);
    expect(DEFAULT_CHART_PREFS.showIndicatorTitles).toBe(true);
    expect(DEFAULT_CHART_PREFS.showIndicatorInputs).toBe(false);
    expect(DEFAULT_CHART_PREFS.showIndicatorValues).toBe(false);
    expect(DEFAULT_CHART_PREFS.showIndicatorBackground).toBe(false);
  });

  it("defaults the daily session-break line to solid, like TradingView", () => {
    // Decisive live-TV check, 2 Dec 2026: TV's session-break lines render
    // SOLID (1px solid black; Settings preview shows a solid line), not
    // dashed. Weekly was already solid and stays exactly as-is.
    expect(DEFAULT_CHART_PREFS.sessionBreaksLineStyle).toBe("solid");
    expect(DEFAULT_CHART_PREFS.sessionBreaksWeeklyLineStyle).toBe("solid");
    expect(DEFAULT_CHART_PREFS.sessionBreaksLineWidth).toBe("1");
    expect(DEFAULT_CHART_PREFS.sessionBreaksWeeklyLineWidth).toBe("1");
  });
});

describe("rAF-coalesced legend setter", () => {
  type Legend = { o: number; h: number; l: number; c: number; v: number; change: number };
  it("flushes only the latest update, once per frame", () => {
    vi.useFakeTimers();
    const setState = vi.fn();
    const setCoalesced = createRafCoalescedSetter<Legend | null>(setState);
    // Ten ticks in the same frame (live ticks + crosshair moves).
    for (let i = 0; i < 10; i++) setCoalesced({ o: i, h: i, l: i, c: i, v: 0, change: 0 });
    expect(setState).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(setState).toHaveBeenCalledTimes(1);
    expect(setState).toHaveBeenCalledWith({ o: 9, h: 9, l: 9, c: 9, v: 0, change: 0 });
    // A functional updater still runs against the committed state at flush.
    setCoalesced((prev) => ({ ...(prev ?? { o: 0, h: 0, l: 0, c: 0, v: 0, change: 0 }), c: 99 }));
    vi.runAllTimers();
    expect(setState).toHaveBeenCalledTimes(2);
    expect(typeof setState.mock.calls[1]?.[0]).toBe("function");
    vi.useRealTimers();
  });
});

describe("chart timezone", () => {
  it("shifts intraday times by the picked zone, and back by local when cleared", () => {
    setChartTimeShift(true);
    setChartTimezone("Asia/Kolkata");
    // 2026-01-15 10:00 UTC is 15:30 in Kolkata (UTC+5:30, no DST).
    const utc = Date.UTC(2026, 0, 15, 10, 0, 0) / 1000;
    expect(localOffsetSec(utc)).toBe(5.5 * 3600);
    expect(toChartTime(utc)).toBe(utc + 5.5 * 3600);
    setChartTimezone("UTC");
    expect(localOffsetSec(utc)).toBe(0);
    expect(toChartTime(utc)).toBe(utc);
    setChartTimezone(null);
    expect(localOffsetSec(utc)).toBe(-new Date(utc * 1000).getTimezoneOffset() * 60);
    // Unknown zones fall back to local instead of throwing.
    setChartTimezone("Not/AZone");
    expect(localOffsetSec(utc)).toBe(-new Date(utc * 1000).getTimezoneOffset() * 60);
    setChartTimezone(null);
  });
});

describe("axis time labels", () => {
  it("keeps the previous 24-hour labels by default", () => {
    setAxisTimeOptions({ hour12: false, dateFormat: "29 Sep '97", showDayOfWeek: true });
    const sec = Date.UTC(2026, 9, 22, 15, 0, 0) / 1000;
    expect(formatAxisTime(sec, true)).toBe("Thu 22 Oct '26 15:00");
    expect(formatAxisTime(sec, false)).toBe("Thu 22 Oct '26");
  });

  it("honours 12-hour clock, date format and weekday settings", () => {
    setAxisTimeOptions({ hour12: true, dateFormat: "29 Sep '97", showDayOfWeek: true });
    const sec = Date.UTC(2026, 9, 22, 15, 0, 0) / 1000;
    expect(formatAxisTime(sec, true)).toBe("Thu 22 Oct '26 3:00 PM");
    setAxisTimeOptions({ hour12: false, dateFormat: "29 Sep 1997", showDayOfWeek: false });
    expect(formatAxisTime(sec, true)).toBe("22 Oct 2026 15:00");
    setAxisTimeOptions({ hour12: false, dateFormat: "1997-09-29", showDayOfWeek: true });
    expect(formatAxisTime(sec, false)).toBe("Thu 2026-10-22");
    // Restore defaults for other tests.
    setAxisTimeOptions({ hour12: false, dateFormat: "29 Sep '97", showDayOfWeek: true });
  });
});
