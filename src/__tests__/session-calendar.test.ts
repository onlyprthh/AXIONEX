import { describe, expect, it } from "vitest";
import {
  nextSessionStartUtc,
  ruleForSymbol,
  sessionKey,
  sessionStartUtc,
  weekdayName,
  weekStartUtc,
} from "../lib/chart-plugins/session-breaks/session-calendar.ts";

const DAY = 86_400;
// Monday 2026-12-07 00:00 UTC (verified with `date`: a Monday).
const MON = Date.UTC(2026, 11, 7, 0, 0, 0) / 1000;
const FRI = MON - 3 * DAY; // Friday 2026-12-04 00:00 UTC
const TUE = MON + DAY;
const WED = MON + 2 * DAY;
const SAT = MON + 5 * DAY; // Saturday 2026-12-12
const SUN = MON + 6 * DAY; // Sunday 2026-12-13

const FX = ruleForSymbol("forex");
const CRYPTO = ruleForSymbol("crypto");
const EQUITY = ruleForSymbol("stocks");

describe("ruleForSymbol", () => {
  it("forex/metals use the 17:00 New York overnight session, not UTC midnight", () => {
    expect(FX).toEqual({ kind: "ny-1700", tradesWeekends: false });
    expect(ruleForSymbol("FOREX")).toEqual(FX);
    expect(ruleForSymbol("metals")).toEqual(FX);
    // Deriv reports its spot metals (XAUUSD/XAGUSD) as "commodity".
    expect(ruleForSymbol("commodity")).toEqual(FX);
  });
  it("unknown categories keep the UTC-midnight fallback", () => {
    expect(ruleForSymbol(undefined)).toEqual({ kind: "utc-midnight", tradesWeekends: false });
    expect(ruleForSymbol("futures")).toEqual({ kind: "utc-midnight", tradesWeekends: false });
  });
  it("crypto trades every UTC midnight including weekends", () => {
    expect(CRYPTO).toEqual({ kind: "utc-midnight", tradesWeekends: true });
  });
  it("equities open 09:30 New York", () => {
    expect(EQUITY).toEqual({ kind: "ny-0930", tradesWeekends: false });
  });
});

describe("utc-midnight sessions (crypto / fallback)", () => {
  it("bars in the same UTC day share a session key; midnight splits it", () => {
    expect(sessionKey(MON + 3600, CRYPTO)).toBe(sessionKey(MON + 23 * 3600, CRYPTO));
    expect(sessionKey(MON + 23 * 3600, CRYPTO)).not.toBe(sessionKey(TUE, CRYPTO));
  });
  it("sessionStartUtc is 00:00 UTC of the bar's day", () => {
    expect(sessionStartUtc(WED + 15 * 3600, CRYPTO)).toBe(WED);
    expect(sessionStartUtc(SUN + 23 * 3600, CRYPTO)).toBe(SUN);
  });
  it("crypto does not skip the weekend", () => {
    expect(nextSessionStartUtc(SAT + 12 * 3600, CRYPTO)).toBe(SUN);
  });
  it("weekStartUtc is the Monday 00:00 UTC of the bar's week", () => {
    expect(weekStartUtc(WED + 3600, CRYPTO)).toBe(MON);
    expect(weekStartUtc(SUN + 3600, CRYPTO)).toBe(MON);
    expect(weekStartUtc(MON, CRYPTO)).toBe(MON);
  });
  it("weekdayName names the session's day", () => {
    expect(weekdayName(MON, CRYPTO)).toBe("Monday");
    expect(weekdayName(WED, CRYPTO)).toBe("Wednesday");
    expect(weekdayName(SUN, CRYPTO)).toBe("Sunday");
  });
});

describe("ny-1700 sessions (FX/metals — TradingView's 1700-1700 session)", () => {
  // December: EST (UTC-5) → 17:00 New York = 22:00 UTC.
  // The Monday session starts Sunday 22:00 UTC and ends Monday 22:00 UTC.
  const MON_START = MON - 2 * 3600; // Sunday 2026-12-06 22:00 UTC
  const TUE_START = TUE - 2 * 3600; // Monday 22:00 UTC

  it("the GBPUSD Monday session starts Sunday 22:00 UTC, not Monday 00:00 UTC", () => {
    // Sunday-evening bars belong to Monday's session; there is no Sunday stub.
    expect(sessionKey(MON_START, FX)).toBe(sessionKey(MON + 3600, FX));
    expect(sessionKey(MON_START, FX)).not.toBe(sessionKey(FRI + 12 * 3600, FX));
    // The 00:00 UTC "midnight" is mid-session, not a boundary.
    expect(sessionKey(MON, FX)).toBe(sessionKey(MON + 3600, FX));
  });
  it("a bar at the 22:00 UTC rollover opens the next day's session", () => {
    expect(sessionKey(TUE_START, FX)).not.toBe(sessionKey(TUE_START - 3600, FX));
    expect(sessionKey(TUE_START, FX)).toBe(sessionKey(TUE_START + 3600, FX));
  });
  it("sessionStartUtc is the previous day 22:00 UTC (17:00 New York)", () => {
    expect(sessionStartUtc(MON + 15 * 3600, FX)).toBe(MON_START);
    expect(sessionStartUtc(MON_START + 3600, FX)).toBe(MON_START); // Sunday 23:00 UTC bar
    expect(sessionStartUtc(TUE + 3600, FX)).toBe(TUE_START);
  });
  it("nextSessionStartUtc skips Friday 17:00 New York (no Saturday session)", () => {
    expect(nextSessionStartUtc(FRI + 12 * 3600, FX)).toBe(MON_START);
    expect(nextSessionStartUtc(MON + 12 * 3600, FX)).toBe(TUE_START);
    expect(nextSessionStartUtc(SAT + 12 * 3600, FX)).toBe(MON_START + 7 * DAY); // Sat Dec 12 → Sun Dec 13 22:00 UTC
  });
  it("weekStartUtc is the Sunday 22:00 UTC open of the Monday session", () => {
    expect(weekStartUtc(WED + 3600, FX)).toBe(MON_START);
    expect(weekStartUtc(MON_START + 3600, FX)).toBe(MON_START);
    expect(weekStartUtc(MON, FX)).toBe(MON_START);
    // Friday of the same week (Dec 11) shares the week start; the Friday
    // before (Dec 4) belongs to the previous week.
    const friSameWeek = MON + 4 * DAY; // Friday 2026-12-11 00:00 UTC
    expect(weekStartUtc(friSameWeek - 3600, FX)).toBe(MON_START);
  });
  it("weekdayName names the session, so Sunday-evening bars read Monday", () => {
    expect(weekdayName(MON_START + 3600, FX)).toBe("Monday");
    expect(weekdayName(MON + 3600, FX)).toBe("Monday");
    expect(weekdayName(WED, FX)).toBe("Wednesday");
    expect(weekdayName(FRI + 12 * 3600, FX)).toBe("Friday");
  });
  it("DST: July is EDT (UTC-4) → 17:00 New York = 21:00 UTC", () => {
    const julMon = Date.UTC(2026, 6, 6, 0, 0, 0) / 1000; // Monday 2026-07-06 00:00 UTC
    const julMonStart = Date.UTC(2026, 6, 5, 21, 0, 0) / 1000; // Sunday 21:00 UTC
    expect(sessionStartUtc(julMon + 12 * 3600, FX)).toBe(julMonStart);
    expect(sessionKey(julMonStart, FX)).toBe(sessionKey(julMon + 3600, FX));
    expect(weekStartUtc(julMon + 3600, FX)).toBe(julMonStart);
    expect(weekdayName(julMonStart + 3600, FX)).toBe("Monday");
  });
  it("weekend bars belong to Friday's session", () => {
    const friSameWeek = MON + 4 * DAY; // Friday 2026-12-11 00:00 UTC
    expect(sessionKey(SAT + 12 * 3600, FX)).toBe(sessionKey(friSameWeek + 12 * 3600, FX));
    expect(sessionKey(SUN + 12 * 3600, FX)).toBe(sessionKey(friSameWeek + 12 * 3600, FX));
  });
});

describe("ny-0930 sessions (US equities)", () => {
  // December: EST (UTC-5) → 09:30 New York = 14:30 UTC.
  it("the 09:30 open splits the session; pre-open bars belong to the previous session", () => {
    expect(sessionStartUtc(MON + 15 * 3600, EQUITY)).toBe(MON + 14 * 3600 + 1800); // Mon 14:30 UTC
    expect(sessionStartUtc(MON + 14 * 3600, EQUITY)).toBe(FRI + 14 * 3600 + 1800); // Fri 14:30 UTC, not Sunday
  });
  it("a Monday pre-open bar shares Friday's session key", () => {
    expect(sessionKey(MON + 14 * 3600, EQUITY)).toBe(sessionKey(FRI + 15 * 3600, EQUITY));
    expect(sessionKey(MON + 15 * 3600, EQUITY)).not.toBe(sessionKey(FRI + 15 * 3600, EQUITY));
  });
  it("next session after Friday is Monday's open (weekend skipped)", () => {
    expect(nextSessionStartUtc(FRI + 15 * 3600, EQUITY)).toBe(MON + 14 * 3600 + 1800);
  });
  it("DST: July is EDT (UTC-4) → 09:30 New York = 13:30 UTC", () => {
    const julMon = Date.UTC(2026, 6, 6, 14, 0, 0) / 1000; // Monday 2026-07-06 14:00 UTC
    expect(sessionStartUtc(julMon, EQUITY)).toBe(Date.UTC(2026, 6, 6, 13, 30, 0) / 1000);
  });
  it("weekStartUtc is Monday's 09:30 open", () => {
    expect(weekStartUtc(WED + 15 * 3600, EQUITY)).toBe(MON + 14 * 3600 + 1800);
  });
});
