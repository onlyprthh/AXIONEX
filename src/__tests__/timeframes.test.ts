import { describe, expect, it } from "vitest";
import {
  aggregateTimeframe,
  barEndSec,
  futureBarTimes,
  baseTimeframe,
  liveBucket,
  parseTimeframe,
  barSpanSec,
  sessionOpenOffset,
  sessionOpenOffsets,
  timeframeSeconds,
} from "../market/timeframes.ts";
import { buildChartUrl, intervalToTimeframe, timeframeToInterval } from "../routing.ts";
import { parseIntervalInput } from "../market/intervalInput.ts";
import type { Candle } from "../services/schemas.ts";

const bar = (time: number, close: number, volume = 1): Candle => ({ time, open: close, high: close, low: close, close, volume });

describe("timeframes", () => {
  it("parses any count of minutes, hours, days, weeks and months", () => {
    expect(parseTimeframe("45m")).toEqual({ n: 45, unit: "m" });
    expect(parseTimeframe("12M")).toEqual({ n: 12, unit: "M" });
    expect(parseTimeframe("0m")).toBeNull();
    expect(parseTimeframe("5s")).toBeNull();
    expect(timeframeSeconds("3h")).toBe(10_800);
  });

  it("builds from the coarsest native interval that divides the target", () => {
    const binance = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w", "1M"];
    expect(baseTimeframe("45m", binance)).toBe("15m");
    expect(baseTimeframe("10m", binance)).toBe("5m");
    expect(baseTimeframe("3h", binance)).toBe("1h");
    expect(baseTimeframe("12M", binance)).toBe("1M");
    expect(baseTimeframe("4h", binance)).toBe("4h");
    expect(baseTimeframe("6M", ["1m", "1d"])).toBe("1d");
    expect(baseTimeframe("7m", ["5m"])).toBeNull();
    expect(baseTimeframe("45m", undefined)).toBe("45m");
  });

  it("never builds a day-multiple interval from week bars", () => {
    // Weeks are Monday-anchored while day buckets are epoch-aligned
    // (Thursdays); a whole week bar would land in the wrong 7D bucket.
    const deriv = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];
    expect(baseTimeframe("7d", deriv)).toBe("1d");
    expect(baseTimeframe("2d", deriv)).toBe("1d");
    expect(baseTimeframe("1w", deriv)).toBe("1w");
    expect(baseTimeframe("2w", deriv)).toBe("1w");
    expect(baseTimeframe("67m", deriv)).toBe("1m");
    expect(baseTimeframe("90m", deriv)).toBe("30m");
  });

  it("ends monthly bars at the calendar month end, not after 30 days", () => {
    // January has 31 days: a 1M bar starting 1 Jan closes 1 Feb.
    expect(barEndSec(Date.UTC(2026, 0, 1) / 1000, "1M")).toBe(Date.UTC(2026, 1, 1) / 1000);
    // February 2026 has 28 days: closes 1 Mar, not 2 Mar.
    expect(barEndSec(Date.UTC(2026, 1, 1) / 1000, "1M")).toBe(Date.UTC(2026, 2, 1) / 1000);
    expect(barEndSec(Date.UTC(2026, 0, 1) / 1000, "3M")).toBe(Date.UTC(2026, 3, 1) / 1000);
    // Non-monthly bars close one interval after they open.
    expect(barEndSec(1_000_000, "1h")).toBe(1_000_000 + 3600);
  });

  it("aggregates 7D from daily bars on Thursday boundaries", () => {
    // 14 consecutive daily bars starting Thu 1 Jan 2026.
    const day = 86_400;
    const start = Date.UTC(2026, 0, 1) / 1000; // a Thursday
    const rows = Array.from({ length: 14 }, (_, i) => bar(start + i * day, i));
    const out = aggregateTimeframe(rows, "7d");
    expect(out).toHaveLength(2);
    expect(out[0]!.time).toBe(start);
    expect(out[0]!.close).toBe(6);
    expect(out[1]!.time).toBe(start + 7 * day);
    expect(out[1]!.close).toBe(13);
  });

  it("starts intraday buckets at each day's session open, as TradingView does", () => {
    const day = 86_400;
    const open = 13.5 * 3600; // 09:30 New York in UTC
    const rows = [0, 1, 2, 3, 4].flatMap((d) => [0, 15, 30, 45, 60, 75].map((m) => bar(d * day + open + m * 60, m)));
    expect(sessionOpenOffset(rows)).toBe(open);
    const out = aggregateTimeframe(rows, "45m");
    expect(out.slice(0, 2).map((c) => [c.time - open, c.close, c.volume])).toEqual([
      [0, 30, 3],
      [45 * 60, 75, 3],
    ]);
    expect(out[2]!.time).toBe(day + open);
    expect(liveBucket(day * 7 + open + 50 * 60, "45m", open)).toBe(day * 7 + open + 45 * 60);
  });

  it("groups months by calendar month", () => {
    const months = [0, 1, 2, 3, 4, 5].map((m) => bar(Date.UTC(2024, m, 1) / 1000, m));
    expect(aggregateTimeframe(months, "3M").map((c) => [new Date(c.time * 1000).getUTCMonth(), c.close])).toEqual([
      [0, 2],
      [3, 5],
    ]);
  });
});

describe("chart URL intervals", () => {
  it("reads TradingView's interval spellings", () => {
    expect(intervalToTimeframe("45")).toBe("45m");
    expect(intervalToTimeframe("120")).toBe("2h");
    expect(intervalToTimeframe("D")).toBe("1d");
    expect(intervalToTimeframe("1W")).toBe("1w");
    expect(intervalToTimeframe("3M")).toBe("3M");
    expect(intervalToTimeframe("5S")).toBeNull();
  });

  it("writes them back", () => {
    expect(timeframeToInterval("45m")).toBe("45");
    expect(timeframeToInterval("4h")).toBe("240");
    expect(timeframeToInterval("1d")).toBe("D");
    expect(timeframeToInterval("12M")).toBe("12M");
  });
});

describe("future bar times", () => {
  it("continues a stock's session on trading weekdays only", () => {
    const day = 86_400;
    const monday = Date.UTC(2026, 9, 19) / 1000; // Mon 19 Oct 2026
    const open = 13.5 * 3600;
    const times = [0, 1, 2, 3, 4].flatMap((d) => [0, 1, 2].map((k) => monday + d * day + open + k * 3600));
    const next = futureBarTimes(times, "1h", 4);
    // Friday's last bar is followed by Monday's session, not Saturday's.
    expect(next.map((t) => new Date(t * 1000).toISOString())).toEqual([
      "2026-10-26T13:30:00.000Z",
      "2026-10-26T14:30:00.000Z",
      "2026-10-26T15:30:00.000Z",
      "2026-10-27T13:30:00.000Z",
    ]);
  });

  it("steps months by the calendar", () => {
    const next = futureBarTimes([Date.UTC(2026, 10, 1) / 1000], "3M", 2);
    expect(next.map((t) => new Date(t * 1000).toISOString().slice(0, 10))).toEqual(["2027-02-01", "2027-05-01"]);
  });
});

describe("DST session bucketing (issue #18)", () => {
  // Fri 6 Mar 2026: NY open 09:30 EST = 14:30Z. Mon 9 Mar 2026: 09:30 EDT = 13:30Z.
  const fri = Date.UTC(2026, 2, 6) / 1000;
  const mon = Date.UTC(2026, 2, 9) / 1000;
  const dstRows = [
    ...[0, 15, 30, 45].map((m) => bar(fri + 14.5 * 3600 + m * 60, m)),
    ...[0, 15, 30, 45].map((m) => bar(mon + 13.5 * 3600 + m * 60, 100 + m)),
  ];
  it("buckets intraday bars at each day's own session open across a DST change", () => {
    const out = aggregateTimeframe(dstRows, "45m");
    // 09:30–10:15 in 15m bars is two 45m buckets per day (09:30, 10:15).
    expect(out.map((c) => c.time)).toEqual([fri + 14.5 * 3600, fri + 15.25 * 3600, mon + 13.5 * 3600, mon + 14.25 * 3600]);
    expect(out.map((c) => c.close)).toEqual([30, 45, 130, 145]);
  });
  it("liveBucket follows the post-DST open", () => {
    const byDay = sessionOpenOffsets(dstRows);
    expect(liveBucket(mon + 14 * 3600, "45m", 13.5 * 3600, byDay)).toBe(mon + 13.5 * 3600);
    expect(liveBucket(fri + 15 * 3600, "45m", 13.5 * 3600, byDay)).toBe(fri + 14.5 * 3600);
  });
  it("aggregates custom intervals from finer bars", () => {
    const rows7 = Array.from({ length: 14 }, (_, i) => bar(i * 60, i));
    const out7 = aggregateTimeframe(rows7, "7m");
    expect(out7.map((c) => [c.time, c.close, c.volume])).toEqual([[0, 6, 7], [420, 13, 7]]);
    const rows90 = [0, 30, 60, 90, 120, 150, 180].map((m) => bar(m * 60, m));
    expect(aggregateTimeframe(rows90, "90m").map((c) => [c.time, c.close])).toEqual([[0, 60], [90 * 60, 150], [180 * 60, 180]]);
    const rows3h = [0, 60, 120, 180, 240, 300, 360].map((m) => bar(m * 60, m));
    expect(aggregateTimeframe(rows3h, "3h").map((c) => [c.time, c.close])).toEqual([[0, 120], [180 * 60, 300], [360 * 60, 360]]);
  });
  it("futureBarTimes does not duplicate a session across a DST change", () => {
    const times = [
      ...[0, 45, 90].map((m) => fri + 14.5 * 3600 + m * 60),
      ...[0, 45, 90].map((m) => mon + 13.5 * 3600 + m * 60),
    ];
    const next = futureBarTimes(times, "45m", 3);
    // The recent days are Fri + Mon only, so the next trading weekday is Fri 13 Mar.
    const fri13 = Date.UTC(2026, 2, 13) / 1000;
    expect(next).toEqual([fri13 + 13.5 * 3600, fri13 + 14.25 * 3600, fri13 + 15 * 3600]);
  });
  it("calendar months: February in a leap year and 31-day months", () => {
    expect(barEndSec(Date.UTC(2024, 1, 1) / 1000, "1M")).toBe(Date.UTC(2024, 2, 1) / 1000);
    const jan = Array.from({ length: 31 }, (_, i) => bar(Date.UTC(2026, 0, 1 + i) / 1000, i));
    const janOut = aggregateTimeframe(jan, "1M");
    expect(janOut).toHaveLength(1);
    expect(janOut[0]!.time).toBe(Date.UTC(2026, 0, 1) / 1000);
    expect(janOut[0]!.close).toBe(30);
    const feb = Array.from({ length: 29 }, (_, i) => bar(Date.UTC(2024, 1, 1 + i) / 1000, i));
    const febOut = aggregateTimeframe(feb, "1M");
    expect(febOut).toHaveLength(1);
    expect(febOut[0]!.close).toBe(28);
  });
  it("Asia/Kolkata has no DST shift", () => {
    const off = 5.5 * 3600;
    const rows = [
      ...[0, 15, 30, 45].map((m) => bar(fri + off + m * 60, m)),
      ...[0, 15, 30, 45].map((m) => bar(mon + off + m * 60, 100 + m)),
    ];
    const out = aggregateTimeframe(rows, "45m");
    expect(out.map((c) => c.time)).toEqual([fri + off, fri + off + 45 * 60, mon + off, mon + off + 45 * 60]);
  });
});

describe("chart URL intervals (issue #18)", () => {
  it("reads lowercase m as minutes and uppercase M as months", () => {
    expect(intervalToTimeframe("5m")).toBe("5m");
    expect(intervalToTimeframe("5M")).toBe("5M");
    expect(intervalToTimeframe("1m")).toBe("1m");
    expect(intervalToTimeframe("1M")).toBe("1M");
    expect(intervalToTimeframe("15m")).toBe("15m");
    expect(intervalToTimeframe("3M")).toBe("3M");
    expect(intervalToTimeframe("12M")).toBe("12M");
  });
  it("reads every unit in both spellings", () => {
    expect(intervalToTimeframe("1h")).toBe("1h");
    expect(intervalToTimeframe("1H")).toBe("1h");
    expect(intervalToTimeframe("4h")).toBe("4h");
    expect(intervalToTimeframe("1d")).toBe("1d");
    expect(intervalToTimeframe("1D")).toBe("1d");
    expect(intervalToTimeframe("1w")).toBe("1w");
    expect(intervalToTimeframe("1W")).toBe("1w");
    expect(intervalToTimeframe("2D")).toBe("2d");
    expect(intervalToTimeframe("2W")).toBe("2w");
    expect(intervalToTimeframe("45")).toBe("45m");
    expect(intervalToTimeframe("60")).toBe("1h");
    expect(intervalToTimeframe("90")).toBe("90m");
    expect(intervalToTimeframe("120")).toBe("2h");
  });
  it("round-trips minutes and months through the URL", () => {
    expect(intervalToTimeframe(timeframeToInterval("5m"))).toBe("5m");
    expect(intervalToTimeframe(timeframeToInterval("5M"))).toBe("5M");
    expect(intervalToTimeframe(timeframeToInterval("15m"))).toBe("15m");
    expect(intervalToTimeframe(timeframeToInterval("1d"))).toBe("1d");
    expect(intervalToTimeframe(timeframeToInterval("1w"))).toBe("1w");
    expect(intervalToTimeframe(timeframeToInterval("1M"))).toBe("1M");
    expect(buildChartUrl("FX:EURUSD", "5m")).toContain("interval=5");
    expect(buildChartUrl("FX:EURUSD", "5M")).toContain("interval=5M");
  });
  it("rejects invalid and edge-case intervals", () => {
    expect(intervalToTimeframe(null)).toBeNull();
    expect(intervalToTimeframe(undefined)).toBeNull();
    expect(intervalToTimeframe("")).toBeNull();
    expect(intervalToTimeframe("   ")).toBeNull();
    expect(intervalToTimeframe("0")).toBeNull();
    expect(intervalToTimeframe("0m")).toBeNull();
    expect(intervalToTimeframe("0M")).toBeNull();
    expect(intervalToTimeframe("5S")).toBeNull();
    expect(intervalToTimeframe("5s")).toBeNull();
    expect(intervalToTimeframe("1.5h")).toBeNull();
    expect(intervalToTimeframe("5mm")).toBeNull();
    expect(intervalToTimeframe("m")).toBeNull();
    expect(intervalToTimeframe("d")).toBeNull();
    expect(intervalToTimeframe("w")).toBeNull();
    expect(intervalToTimeframe("61M")).toBeNull();
    expect(intervalToTimeframe("1441m")).toBeNull();
    expect(intervalToTimeframe("1441")).toBeNull();
    expect(intervalToTimeframe("abc")).toBeNull();
    expect(intervalToTimeframe("-5")).toBeNull();
    expect(intervalToTimeframe(" 5m ")).toBe("5m");
  });
  it("keeps the URL and dialog m conventions distinct by design", () => {
    // URL: 5m = 5 minutes. Dialog (market/intervalInput.ts): 5m = 5 months.
    // Both are pinned; do not unify them.
    expect(intervalToTimeframe("5m")).toBe("5m");
    expect(parseIntervalInput("5m")?.tf).toBe("5M");
  });
});

describe("barSpanSec (issue #20)", () => {
  it("is calendar-correct for months", () => {
    expect(barSpanSec(Date.UTC(2024, 0, 1) / 1000, "1M")).toBe(31 * 86_400);
    expect(barSpanSec(Date.UTC(2024, 1, 1) / 1000, "1M")).toBe(29 * 86_400);
    expect(barSpanSec(Date.UTC(2023, 1, 1) / 1000, "1M")).toBe(28 * 86_400);
    expect(barSpanSec(Date.UTC(2024, 11, 1) / 1000, "1M")).toBe(31 * 86_400);
    expect(barSpanSec(Date.UTC(2024, 3, 1) / 1000, "3M")).toBe(91 * 86_400);
    expect(barSpanSec(1_000_000, "1h")).toBe(3600);
  });
});
