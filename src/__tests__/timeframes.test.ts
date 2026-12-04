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
import { ruleForSessionSpec } from "../lib/session-calendar.ts";
import { buildChartUrl, intervalToTimeframe, timeframeToInterval, writeChartInterval } from "../routing.ts";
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
    // No-rule fallback only: without a session rule the epoch grid
    // applies. With a rule, 7D is the session week (see the A-010 tests).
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

describe("session-anchored multi-day buckets (A-010)", () => {
  // Real FX:GBPUSD 1d bars from the relay (live fetch, 2 Dec 2026): every
  // bar opens at the FX session open, 22:00 UTC (21:00 UTC before the
  // 1 Nov DST change). Times are the session opens; a Sunday 22:00 bar is
  // MONDAY's session. [time, open, high, low, close, volume].
  const fxDaily: Array<[number, number, number, number, number, number]> = [
    [1794175200, 1.33413, 1.34438, 1.33399, 1.34405, 206418], // Sun 8 Nov — Mon session
    [1794261600, 1.34405, 1.34593, 1.3312, 1.33431, 232475], // Mon 9 Nov — Tue
    [1794348000, 1.33431, 1.33556, 1.32663, 1.32727, 198918], // Tue 10 Nov — Wed
    [1794434400, 1.32727, 1.32824, 1.32212, 1.32339, 494536], // Wed 11 Nov — Thu
    [1794520800, 1.32339, 1.3251, 1.32009, 1.32028, 240669], // Thu 12 Nov — Fri
    [1794780000, 1.32106, 1.32245, 1.31771, 1.31845, 234382], // Sun 15 Nov — Mon
    [1794866400, 1.31845, 1.3228, 1.31687, 1.32069, 254609], // Mon 16 Nov — Tue
    [1794952800, 1.32069, 1.32086, 1.31358, 1.31473, 244251], // Tue 17 Nov — Wed
    [1795039200, 1.31473, 1.31729, 1.30809, 1.3087, 537904], // Wed 18 Nov — Thu
    [1795125600, 1.3087, 1.31293, 1.30727, 1.30814, 323802], // Thu 19 Nov — Fri
    [1795384800, 1.30896, 1.31437, 1.30104, 1.30301, 340810], // Sun 22 Nov — Mon
    [1795471200, 1.30301, 1.3124, 1.30242, 1.31141, 282593], // Mon 23 Nov — Tue
    [1795557600, 1.31141, 1.31292, 1.30459, 1.31127, 357462], // Tue 24 Nov — Wed
    [1795644000, 1.31127, 1.31232, 1.30956, 1.3105, 402252], // Wed 25 Nov — Thu
    [1795730400, 1.3105, 1.31349, 1.30891, 1.30926, 278462], // Thu 26 Nov — Fri
    [1795989600, 1.30989, 1.31021, 1.30148, 1.30398, 292785], // Sun 29 Nov — Mon
  ];
  const fxRows: Candle[] = fxDaily.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
  const fxRule = ruleForSessionSpec({ session: "1700-1700", timezone: "America/New_York" });
  const ohlcv = (c: Candle): [number, number, number, number, number, number | undefined] => [c.time, c.open, c.high, c.low, c.close, c.volume];

  it("2D groups sessions in week-anchored pairs at the session open", () => {
    const out = aggregateTimeframe(fxRows, "2d", fxRule);
    expect(out.map(ohlcv)).toEqual([
      [1794175200, 1.33413, 1.34593, 1.3312, 1.33431, 438893], // Mon+Tue, opens Sun 22:00
      [1794348000, 1.33431, 1.33556, 1.32212, 1.32339, 693454], // Wed+Thu, opens Tue 22:00
      [1794520800, 1.32339, 1.3251, 1.32009, 1.32028, 240669], // Fri alone, opens Thu 22:00
      [1794780000, 1.32106, 1.3228, 1.31687, 1.32069, 488991],
      [1794952800, 1.32069, 1.32086, 1.30809, 1.3087, 782155],
      [1795125600, 1.3087, 1.31293, 1.30727, 1.30814, 323802],
      [1795384800, 1.30896, 1.31437, 1.30104, 1.31141, 623403],
      [1795557600, 1.31141, 1.31292, 1.30459, 1.3105, 759714],
      [1795730400, 1.3105, 1.31349, 1.30891, 1.30926, 278462],
      [1795989600, 1.30989, 1.31021, 1.30148, 1.30398, 292785], // Mon alone (next week)
    ]);
  });

  it("3D groups (Mon,Tue,Wed) and (Thu,Fri) at the session open", () => {
    const out = aggregateTimeframe(fxRows, "3d", fxRule);
    expect(out.map(ohlcv)).toEqual([
      [1794175200, 1.33413, 1.34593, 1.32663, 1.32727, 637811],
      [1794434400, 1.32727, 1.32824, 1.32009, 1.32028, 735205],
      [1794780000, 1.32106, 1.3228, 1.31358, 1.31473, 733242],
      [1795039200, 1.31473, 1.31729, 1.30727, 1.30814, 861706],
      [1795384800, 1.30896, 1.31437, 1.30104, 1.31127, 980865],
      [1795644000, 1.31127, 1.31349, 1.30891, 1.30926, 680714],
      [1795989600, 1.30989, 1.31021, 1.30148, 1.30398, 292785],
    ]);
  });

  it("5D is the week: one bar per session-week, stamped at the Monday session open", () => {
    const out = aggregateTimeframe(fxRows, "5d", fxRule);
    expect(out.map(ohlcv)).toEqual([
      [1794175200, 1.33413, 1.34593, 1.32009, 1.32028, 1373016],
      [1794780000, 1.32106, 1.3228, 1.30727, 1.30814, 1594948],
      [1795384800, 1.30896, 1.31437, 1.30104, 1.30926, 1661579],
      [1795989600, 1.30989, 1.31021, 1.30148, 1.30398, 292785],
    ]);
    // The first two weeks reproduce TradingView's own 1W bars exactly
    // (relay /history?timeframe=1w): same open, high, low, close, volume.
    // The Nov 23 week is the exception that proves the weekly series is
    // tick-built, not daily-derived — TV's own 1W bar there reads
    // H 1.31435 / L 1.30107 / V 1,859,317 against the daily aggregation's
    // H 1.31437 / L 1.30104 / V 1,661,579 — so only the first two weeks
    // are asserted against the relay's weekly bars.
  });

  it("7D is the week too", () => {
    const out = aggregateTimeframe(fxRows, "7d", fxRule);
    expect(out.map((c) => c.time)).toEqual([1794175200, 1794780000, 1795384800, 1795989600]);
    expect(out.map((c) => c.close)).toEqual([1.32028, 1.30814, 1.30926, 1.30398]);
  });

  it("1D with a rule is the session bar itself", () => {
    const out = aggregateTimeframe(fxRows, "1d", fxRule);
    expect(out.map((c) => c.time)).toEqual(fxRows.map((c) => c.time));
    expect(out.map(ohlcv)).toEqual(fxRows.map(ohlcv));
  });

  it("2W groups consecutive weeks at the session-week start", () => {
    // Real relay 1W bars (live fetch, 2 Dec 2026), each opening Sunday
    // 22:00 UTC — the Monday session open.
    const weekly: Candle[] = [
      { time: 1792962000, open: 1.33658, high: 1.34339, low: 1.32724, close: 1.33869, volume: 1683463 },
      { time: 1793570400, open: 1.33862, high: 1.35031, low: 1.33408, close: 1.33425, volume: 1824787 },
      { time: 1794175200, open: 1.33413, high: 1.34593, low: 1.32009, close: 1.32028, volume: 1373016 },
      { time: 1794780000, open: 1.32106, high: 1.3228, low: 1.30727, close: 1.30814, volume: 1594948 },
      { time: 1795384800, open: 1.30896, high: 1.31435, low: 1.30107, close: 1.30926, volume: 1859317 },
      { time: 1795989600, open: 1.30989, high: 1.31021, low: 1.30099, close: 1.3021, volume: 642735 },
    ];
    const out = aggregateTimeframe(weekly, "2w", fxRule);
    expect(out.map(ohlcv)).toEqual([
      [1792962000, 1.33658, 1.35031, 1.32724, 1.33425, 3508250],
      [1794175200, 1.33413, 1.34593, 1.30727, 1.30814, 2967964],
      [1795384800, 1.30896, 1.31435, 1.30099, 1.3021, 2502052],
    ]);
    // The same 2W buckets from the daily bars carry the same timestamps
    // (two groups in this window: Nov 9+16 and Nov 23+30).
    const fromDaily = aggregateTimeframe(fxRows, "2w", fxRule);
    expect(fromDaily.map((c) => c.time)).toEqual([1794175200, 1795384800]);
    expect(fromDaily[0]!.open).toBe(1.33413);
  });

  it("the session open moves 21:00 to 22:00 UTC across the autumn DST change", () => {
    // Real relay 1d bars spanning the 1 Nov 2026 EDT→EST change: opens
    // 21:00 UTC before, 22:00 UTC after.
    const dst: Candle[] = [
      { time: 1792962000, open: 1.33658, high: 1.33875, low: 1.3327, close: 1.33412, volume: 248644 },
      { time: 1793048400, open: 1.33412, high: 1.3349, low: 1.33029, close: 1.33047, volume: 208634 },
      { time: 1793134800, open: 1.33047, high: 1.33387, low: 1.32724, close: 1.33257, volume: 262091 },
      { time: 1793221200, open: 1.33257, high: 1.33844, low: 1.32959, close: 1.3375, volume: 637454 },
      { time: 1793307600, open: 1.3375, high: 1.34339, low: 1.33688, close: 1.33869, volume: 326640 },
      { time: 1793570400, open: 1.33862, high: 1.34482, low: 1.33792, close: 1.34055, volume: 259744 },
      { time: 1793656800, open: 1.34055, high: 1.34327, low: 1.33961, close: 1.34137, volume: 249335 },
    ];
    const out = aggregateTimeframe(dst, "2d", fxRule);
    expect(out.map((c) => c.time)).toEqual([
      1792962000, // Sun 25 Oct 21:00 UTC (EDT)
      1793134800, // Tue 27 Oct 21:00 UTC
      1793307600, // Thu 29 Oct 21:00 UTC
      1793570400, // Sun 1 Nov 22:00 UTC (EST) — the open moved, the group did not
    ]);
  });

  it("an 18:00 New York open (XAUUSD) stamps 2D at 23:00 UTC", () => {
    const xauRule = ruleForSessionSpec({ session: "1800-1700", timezone: "America/New_York" });
    const day = 86_400;
    const sun = Date.UTC(2026, 10, 8, 23) / 1000; // Sun 8 Nov 23:00 UTC
    const rows = [0, 1, 2, 3, 4].map((i) => bar(sun + i * day, 10 + i));
    const out = aggregateTimeframe(rows, "2d", xauRule);
    expect(out.map((c) => c.time)).toEqual([sun, sun + 2 * day, sun + 4 * day]);
    expect(out[0]!.close).toBe(11);
  });

  it("crypto 24x7 groups calendar days from Monday 00:00 UTC", () => {
    const cryptoRule = ruleForSessionSpec({ session: "24x7" });
    const mon = Date.UTC(2026, 10, 9) / 1000; // Mon 9 Nov 2026
    const rows = Array.from({ length: 7 }, (_, i) => bar(mon + i * 86_400, i));
    const out = aggregateTimeframe(rows, "2d", cryptoRule);
    expect(out.map((c) => [c.time, c.close])).toEqual([
      [mon, 1],
      [mon + 2 * 86_400, 3],
      [mon + 4 * 86_400, 5],
      [mon + 6 * 86_400, 6],
    ]);
  });

  it("without a rule the epoch grid is kept (old behaviour)", () => {
    const out = aggregateTimeframe(fxRows, "2d");
    // First bucket is the epoch 2-day floor, Saturday 7 Nov 00:00 UTC —
    // not the 22:00 session open.
    expect(out[0]!.time).toBe(Date.UTC(2026, 10, 7) / 1000);
  });

  it("liveBucket puts a tick in the session bucket for 2D and 1W", () => {
    // Wednesday 11 Nov 12:00 UTC is inside the (Wed,Thu) 2D group.
    const wed = Date.UTC(2026, 10, 11, 12) / 1000;
    expect(liveBucket(wed, "2d", 0, undefined, fxRule)).toBe(1794348000);
    expect(liveBucket(wed, "1w", 0, undefined, fxRule)).toBe(1794175200);
    // Without the rule the tick lands in the epoch bucket instead.
    expect(liveBucket(wed, "2d")).toBe(Math.floor(wed / (2 * 86_400)) * 2 * 86_400);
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
  it("keeps ?interval= in step with the chart without adding history entries", () => {
    window.history.replaceState(null, "", "/chart/?symbol=FX%3AEURUSD&interval=15m");
    const len = window.history.length;
    writeChartInterval("4h");
    const params = new URLSearchParams(window.location.search);
    expect(params.get("interval")).toBe("240");
    expect(params.get("symbol")).toBe("FX:EURUSD");
    expect(window.history.length).toBe(len);
    // No-op when the interval already matches.
    writeChartInterval("4h");
    expect(new URLSearchParams(window.location.search).get("interval")).toBe("240");
  });
  it("adds ?interval= when the URL has none, keeping other parameters", () => {
    window.history.replaceState(null, "", "/chart/?symbol=FX%3AEURUSD&foo=bar");
    writeChartInterval("1d");
    const params = new URLSearchParams(window.location.search);
    expect(params.get("interval")).toBe("D");
    expect(params.get("symbol")).toBe("FX:EURUSD");
    expect(params.get("foo")).toBe("bar");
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
