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
  it("forex/metals/undefined reset at 00:00 UTC and skip weekends", () => {
    expect(FX).toEqual({ kind: "utc-midnight", tradesWeekends: false });
    expect(ruleForSymbol(undefined)).toEqual(FX);
    expect(ruleForSymbol("metals")).toEqual(FX);
  });
  it("crypto trades every UTC midnight including weekends", () => {
    expect(CRYPTO).toEqual({ kind: "utc-midnight", tradesWeekends: true });
  });
  it("equities open 09:30 New York", () => {
    expect(EQUITY).toEqual({ kind: "ny-0930", tradesWeekends: false });
  });
});

describe("utc-midnight sessions (FX)", () => {
  it("bars in the same UTC day share a session key; midnight splits it", () => {
    expect(sessionKey(MON + 3600, FX)).toBe(sessionKey(MON + 23 * 3600, FX));
    expect(sessionKey(MON + 23 * 3600, FX)).not.toBe(sessionKey(TUE, FX));
  });
  it("sessionStartUtc is 00:00 UTC of the bar's day", () => {
    expect(sessionStartUtc(WED + 15 * 3600, FX)).toBe(WED);
    expect(sessionStartUtc(SUN + 23 * 3600, FX)).toBe(SUN);
  });
  it("nextSessionStartUtc skips the weekend", () => {
    expect(nextSessionStartUtc(FRI + 12 * 3600, FX)).toBe(MON);
    expect(nextSessionStartUtc(MON + 12 * 3600, FX)).toBe(TUE);
    expect(nextSessionStartUtc(SAT + 12 * 3600, FX)).toBe(MON + 7 * DAY); // Sat Dec 12 → Mon Dec 14
  });
  it("crypto does not skip the weekend", () => {
    expect(nextSessionStartUtc(SAT + 12 * 3600, CRYPTO)).toBe(SUN);
  });
  it("weekStartUtc is the Monday 00:00 UTC of the bar's week", () => {
    expect(weekStartUtc(WED + 3600, FX)).toBe(MON);
    expect(weekStartUtc(SUN + 3600, FX)).toBe(MON);
    expect(weekStartUtc(MON, FX)).toBe(MON);
  });
  it("weekdayName names the session's day", () => {
    expect(weekdayName(MON, FX)).toBe("Monday");
    expect(weekdayName(WED, FX)).toBe("Wednesday");
    expect(weekdayName(SUN, FX)).toBe("Sunday");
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
