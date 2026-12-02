import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { futureBarTimes, secondsToTimeframe } from "../market/timeframes.ts";
import {
  SessionBreaks,
  futureBreakLogicalIndex,
} from "../lib/chart-plugins/session-breaks/session-breaks.ts";
import { ruleForSymbol } from "../lib/chart-plugins/session-breaks/session-calendar.ts";
import { setChartTimeShift, setChartTimezone, toChartTime } from "../lib/chart-time.ts";

// A-011: the future time-axis projection repeated only the elapsed hours
// of the live partial day, and future session-break lines landed
// days/weeks from their true position.
//
// Fixture: real 1h bars for FX:GBPUSD from the live relay
// (tv-relay-server /history, fetched 2 Dec 2026): 389 bars, Tue 10 Nov
// 00:00 UTC → Wed 2 Dec 04:00 UTC. The last day is partial (5 bars),
// Fridays end 21:00, Sundays open 22:00, Saturdays are absent — the
// shape a live chart has every morning.
const RELAY_1H_TIMES: readonly number[] = [
  1794268800, 1794272400, 1794276000, 1794279600, 1794283200, 1794286800, 1794290400, 1794294000, 1794297600, 1794301200,
  1794304800, 1794308400, 1794312000, 1794315600, 1794319200, 1794322800, 1794326400, 1794330000, 1794333600, 1794337200,
  1794340800, 1794344400, 1794348000, 1794351600, 1794355200, 1794358800, 1794362400, 1794366000, 1794369600, 1794373200,
  1794376800, 1794380400, 1794384000, 1794387600, 1794391200, 1794394800, 1794398400, 1794402000, 1794405600, 1794409200,
  1794412800, 1794416400, 1794420000, 1794423600, 1794427200, 1794430800, 1794434400, 1794438000, 1794441600, 1794445200,
  1794448800, 1794452400, 1794456000, 1794459600, 1794463200, 1794466800, 1794470400, 1794474000, 1794477600, 1794481200,
  1794484800, 1794488400, 1794492000, 1794495600, 1794499200, 1794502800, 1794506400, 1794510000, 1794513600, 1794517200,
  1794520800, 1794524400, 1794528000, 1794531600, 1794535200, 1794538800, 1794542400, 1794546000, 1794549600, 1794553200,
  1794556800, 1794560400, 1794564000, 1794567600, 1794571200, 1794574800, 1794578400, 1794582000, 1794585600, 1794589200,
  1794592800, 1794596400, 1794600000, 1794603600, 1794780000, 1794783600, 1794787200, 1794790800, 1794794400, 1794798000,
  1794801600, 1794805200, 1794808800, 1794812400, 1794816000, 1794819600, 1794823200, 1794826800, 1794830400, 1794834000,
  1794837600, 1794841200, 1794844800, 1794848400, 1794852000, 1794855600, 1794859200, 1794862800, 1794866400, 1794870000,
  1794873600, 1794877200, 1794880800, 1794884400, 1794888000, 1794891600, 1794895200, 1794898800, 1794902400, 1794906000,
  1794909600, 1794913200, 1794916800, 1794920400, 1794924000, 1794927600, 1794931200, 1794934800, 1794938400, 1794942000,
  1794945600, 1794949200, 1794952800, 1794956400, 1794960000, 1794963600, 1794967200, 1794970800, 1794974400, 1794978000,
  1794981600, 1794985200, 1794988800, 1794992400, 1794996000, 1794999600, 1795003200, 1795006800, 1795010400, 1795014000,
  1795017600, 1795021200, 1795024800, 1795028400, 1795032000, 1795035600, 1795039200, 1795042800, 1795046400, 1795050000,
  1795053600, 1795057200, 1795060800, 1795064400, 1795068000, 1795071600, 1795075200, 1795078800, 1795082400, 1795086000,
  1795089600, 1795093200, 1795096800, 1795100400, 1795104000, 1795107600, 1795111200, 1795114800, 1795118400, 1795122000,
  1795125600, 1795129200, 1795132800, 1795136400, 1795140000, 1795143600, 1795147200, 1795150800, 1795154400, 1795158000,
  1795161600, 1795165200, 1795168800, 1795172400, 1795176000, 1795179600, 1795183200, 1795186800, 1795190400, 1795194000,
  1795197600, 1795201200, 1795204800, 1795208400, 1795384800, 1795388400, 1795392000, 1795395600, 1795399200, 1795402800,
  1795406400, 1795410000, 1795413600, 1795417200, 1795420800, 1795424400, 1795428000, 1795431600, 1795435200, 1795438800,
  1795442400, 1795446000, 1795449600, 1795453200, 1795456800, 1795460400, 1795464000, 1795467600, 1795471200, 1795474800,
  1795478400, 1795482000, 1795485600, 1795489200, 1795492800, 1795496400, 1795500000, 1795503600, 1795507200, 1795510800,
  1795514400, 1795518000, 1795521600, 1795525200, 1795528800, 1795532400, 1795536000, 1795539600, 1795543200, 1795546800,
  1795550400, 1795554000, 1795557600, 1795561200, 1795564800, 1795568400, 1795572000, 1795575600, 1795579200, 1795582800,
  1795586400, 1795590000, 1795593600, 1795597200, 1795600800, 1795604400, 1795608000, 1795611600, 1795615200, 1795618800,
  1795622400, 1795626000, 1795629600, 1795633200, 1795636800, 1795640400, 1795644000, 1795647600, 1795651200, 1795654800,
  1795658400, 1795662000, 1795665600, 1795669200, 1795672800, 1795676400, 1795680000, 1795683600, 1795687200, 1795690800,
  1795694400, 1795698000, 1795701600, 1795705200, 1795708800, 1795712400, 1795716000, 1795719600, 1795723200, 1795726800,
  1795730400, 1795734000, 1795737600, 1795741200, 1795744800, 1795748400, 1795752000, 1795755600, 1795759200, 1795762800,
  1795766400, 1795770000, 1795773600, 1795777200, 1795780800, 1795784400, 1795788000, 1795791600, 1795795200, 1795798800,
  1795802400, 1795806000, 1795809600, 1795813200, 1795989600, 1795993200, 1795996800, 1796000400, 1796004000, 1796007600,
  1796011200, 1796014800, 1796018400, 1796022000, 1796025600, 1796029200, 1796032800, 1796036400, 1796040000, 1796043600,
  1796047200, 1796050800, 1796054400, 1796058000, 1796061600, 1796065200, 1796068800, 1796072400, 1796076000, 1796079600,
  1796083200, 1796086800, 1796090400, 1796094000, 1796097600, 1796101200, 1796104800, 1796108400, 1796112000, 1796115600,
  1796119200, 1796122800, 1796126400, 1796130000, 1796133600, 1796137200, 1796140800, 1796144400, 1796148000, 1796151600,
  1796155200, 1796158800, 1796162400, 1796166000, 1796169600, 1796173200, 1796176800, 1796180400, 1796184000,
];

const DAY = 86_400;
const utc = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m, d, h) / 1000;

/** Bars per UTC day in a list of times (base = whatever the times are in). */
function perDayCounts(times: readonly number[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of times) {
    const key = new Date(Math.floor(t / DAY) * DAY * 1000).toISOString().slice(0, 10);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

describe("A-011 future projection (real relay 1h bars)", () => {
  it("projects full sessions after a partial last day (UTC base)", () => {
    const next = futureBarTimes(RELAY_1H_TIMES, "1h", 120);
    expect(next).toHaveLength(120);
    // The old code projected exactly 5 bars/day (00:00–04:00) forever.
    // Full sessions: the partial day's remainder, then 24/22/2-bar days.
    expect(perDayCounts(next)).toEqual(
      new Map([
        ["2026-12-02", 19], // remainder of the partial day: 05:00–23:00
        ["2026-12-03", 24],
        ["2026-12-04", 22], // Friday stops at 21:00
        ["2026-12-06", 2], // Sunday opens 22:00 — and nothing before it
        ["2026-12-07", 24],
        ["2026-12-08", 24],
        ["2026-12-09", 5], // the 120th bar lands here
      ]),
    );
    expect(next[0]).toBe(utc(2026, 11, 2, 5)); // first bar after the last: Dec 2 05:00
    expect(next[119]).toBe(utc(2026, 11, 9, 4));
    // No Saturday bars at all, and no Sunday early-morning bars.
    expect(next.some((t) => new Date(t * 1000).getUTCDay() === 6)).toBe(false);
    expect(next.filter((t) => new Date(t * 1000).getUTCDay() === 0)).toEqual([
      utc(2026, 11, 6, 22),
      utc(2026, 11, 6, 23),
    ]);
  });

  it("projects full sessions in the chart-shifted (Asia/Kolkata) base too", () => {
    // Production passes chart times (IST = UTC+5:30) to futureBarTimes,
    // so the projection must be full in that base as well — same data,
    // same full-session shape, different day boundaries (IST Monday has
    // 21 bars, IST Saturday has 3, IST Sunday has none).
    const shifted = RELAY_1H_TIMES.map((t) => t + 5.5 * 3600);
    const next = futureBarTimes(shifted, "1h", 120);
    expect(next).toHaveLength(120);
    expect(perDayCounts(next)).toEqual(
      new Map([
        ["2026-12-02", 14], // remainder: 10:30–23:30 IST
        ["2026-12-03", 24],
        ["2026-12-04", 24],
        ["2026-12-05", 3], // Friday's late bars, 00:30–02:30 IST
        ["2026-12-07", 21], // Monday's session, 03:30–23:30 IST
        ["2026-12-08", 24],
        ["2026-12-09", 10], // the 120th bar lands here
      ]),
    );
    expect(next[0]).toBe(utc(2026, 11, 2, 5) + 5.5 * 3600); // Dec 2 10:30 IST
    expect(next[119]).toBe(utc(2026, 11, 9, 4) + 5.5 * 3600); // Dec 9 09:30 IST
    expect(next.some((t) => new Date(t * 1000).getUTCDay() === 0)).toBe(false);
  });

  it("secondsToTimeframe round-trips interval seconds", () => {
    expect(secondsToTimeframe(3600)).toBe("1h");
    expect(secondsToTimeframe(900)).toBe("15m");
    expect(secondsToTimeframe(2700)).toBe("45m");
    expect(secondsToTimeframe(5400)).toBe("90m");
    expect(secondsToTimeframe(60)).toBe("1m");
    expect(secondsToTimeframe(86_400)).toBe("1d");
    expect(secondsToTimeframe(604_800)).toBe("1w");
    expect(secondsToTimeframe(30)).toBeNull();
    expect(secondsToTimeframe(0)).toBeNull();
  });
});

describe("futureBreakLogicalIndex", () => {
  const LAST = 9;
  const LAST_TIME = 0;
  const SEC = 1000;
  it("sits exactly on the projected bar at the break time", () => {
    expect(futureBreakLogicalIndex(2000, [1000, 2000, 3000], LAST, LAST_TIME, SEC)).toBe(11);
  });
  it("sits time-proportionally between two adjacent projected bars", () => {
    // Break halfway between the 1000 and 2000 bars.
    expect(futureBreakLogicalIndex(1500, [1000, 2000, 3000], LAST, LAST_TIME, SEC)).toBe(10.5);
  });
  it("sits between the last real bar and the first projected bar", () => {
    expect(futureBreakLogicalIndex(500, [1000, 2000, 3000], LAST, LAST_TIME, SEC)).toBe(9.5);
  });
  it("crosses a weekend gap by projected bars, not by elapsed hours", () => {
    // Projected bars 1000, 2000, then a gap to 5000, 6000 (the weekend).
    // A break at 5000 is the third projected bar (index 12); the old
    // continuous-time arithmetic would have put it at 9 + 5 = 14.
    expect(futureBreakLogicalIndex(5000, [1000, 2000, 5000, 6000], LAST, LAST_TIME, SEC)).toBe(12);
    // A break mid-gap sits halfway between the bars either side of it.
    expect(futureBreakLogicalIndex(3500, [1000, 2000, 5000, 6000], LAST, LAST_TIME, SEC)).toBe(11.5);
  });
  it("falls back to continuous time beyond the projection and when empty", () => {
    expect(futureBreakLogicalIndex(5000, [1000, 2000, 3000], LAST, LAST_TIME, SEC)).toBe(14);
    expect(futureBreakLogicalIndex(5000, [], LAST, LAST_TIME, SEC)).toBe(14);
  });
});

describe("A-011 session breaks on the real relay window", () => {
  beforeEach(() => {
    setChartTimeShift(true);
    setChartTimezone("Asia/Kolkata");
  });
  afterEach(() => {
    setChartTimezone(null);
    setChartTimeShift(true);
  });

  it("places future breaks on their true projected bars, and leaves history alone", () => {
    const bars = RELAY_1H_TIMES.map((t) => ({
      time: toChartTime(t),
      open: 1.3,
      high: 1.301,
      low: 1.299,
      close: 1.3005,
    }));
    const timeScale = {
      timeToCoordinate: () => null,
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
      subscribeDataChanged: () => undefined,
      unsubscribeDataChanged: () => undefined,
    };
    const primitive = new SessionBreaks({ rule: ruleForSymbol("forex"), intervalSec: 3600 });
    primitive.attached({ chart, series, requestUpdate: () => undefined } as never);

    const historical = primitive.breaks().filter((b) => !b.future);
    // History is untouched by the future-mapping change: 16 session
    // starts at 22:00 UTC, Mon–Fri, no Saturday break.
    expect(historical).toHaveLength(16);
    expect(historical.every((b) => new Date(b.utc * 1000).getUTCHours() === 22)).toBe(true);
    expect(historical.some((b) => new Date(b.utc * 1000).getUTCDay() === 6)).toBe(false);

    const future = primitive.breaks().filter((b) => b.future);
    expect(future.length).toBeGreaterThan(0);
    const first5 = future.slice(0, 5);
    expect(first5.map((b) => b.utc)).toEqual([
      utc(2026, 11, 2, 22), // tonight, Wednesday's session
      utc(2026, 11, 3, 22),
      utc(2026, 11, 6, 22), // Monday's session — Friday 22:00 is skipped
      utc(2026, 11, 7, 22),
      utc(2026, 11, 8, 22),
    ]);
    // Last bar index 388. The Monday break (Dec 6 22:00 UTC) is the 66th
    // projected bar (index 454) — the old arithmetic put it at 388 + 114
    // = 502, where the Dec 8 break now correctly sits.
    expect(first5.map((b) => b.logical)).toEqual([406, 430, 454, 478, 502]);
    const monday = future.find((b) => b.utc === utc(2026, 11, 6, 22))!;
    expect(monday.logical).toBe(454);
    expect(monday.logical).not.toBe(502);
  });
});
