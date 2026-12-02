import { describe, expect, it } from "vitest";
import {
  nextSessionStartUtc,
  ruleForSessionSpec,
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

describe("ruleForSessionSpec", () => {
  it("derives the FX rule from the symbol's own session spec, not its category", () => {
    // Live relay /symbol records, 2 Dec 2026: FX:GBPUSD and FX:EURUSD both
    // report session "1700-1700", timezone "America/New_York", type "forex".
    const gbp = ruleForSessionSpec({ session: "1700-1700", timezone: "America/New_York" }, "FOREX");
    expect(gbp).toEqual({ kind: "ny-1700", tradesWeekends: false });
    expect(ruleForSessionSpec({ session: "1700-1700", timezone: "America/New_York" }, "FOREX")).toEqual(gbp);
    // OANDA:XAUUSD reports the same 1700-1700 session.
    expect(ruleForSessionSpec({ session: "1700-1700", timezone: "America/New_York" }, "commodity")).toEqual(gbp);
  });
  it("FX:XAUUSD opens 18:00 New York — a tz-open rule, not 17:00", () => {
    // Live relay /symbol record, 2 Dec 2026: FX:XAUUSD reports session
    // "1800-1700|1800-1645:6" (the second segment is the Saturday
    // override; the first segment is the main session).
    expect(ruleForSessionSpec({ session: "1800-1700|1800-1645:6", timezone: "America/New_York" }, "commodity")).toEqual({
      kind: "tz-open",
      openMinutes: 18 * 60,
      overnight: true,
      timezone: "America/New_York",
      tradesWeekends: false,
    });
  });
  it("equities open 09:30 New York from the spec", () => {
    // Live relay /symbol record, 2 Dec 2026: NASDAQ:AAPL reports
    // session "0930-1600", timezone "America/New_York".
    expect(ruleForSessionSpec({ session: "0930-1600", timezone: "America/New_York" }, "stock")).toEqual({
      kind: "ny-0930",
      tradesWeekends: false,
    });
  });
  it("crypto 24x7 trades every UTC midnight including weekends", () => {
    // Live relay /symbol record, 2 Dec 2026: BINANCE:BTCUSDT reports
    // session "24x7", timezone "Etc/UTC", type "spot".
    expect(ruleForSessionSpec({ session: "24x7", timezone: "Etc/UTC" }, "spot")).toEqual({
      kind: "utc-midnight",
      tradesWeekends: true,
    });
    expect(ruleForSessionSpec({ session: "0000-0000", timezone: "Etc/UTC" }, "spot")).toEqual({
      kind: "utc-midnight",
      tradesWeekends: false,
    });
  });
  it("the spec wins over the category, even when they disagree", () => {
    // A spec is present, so the category is never consulted — this is the
    // point: a missing category used to silently fall back to UTC midnight.
    expect(ruleForSessionSpec({ session: "1700-1700", timezone: "America/New_York" }, "OTHER")).toEqual({
      kind: "ny-1700",
      tradesWeekends: false,
    });
    expect(ruleForSessionSpec({ session: "24x7", timezone: "Etc/UTC" }, "forex")).toEqual({
      kind: "utc-midnight",
      tradesWeekends: true,
    });
  });
  it("no spec (or an unusable one) falls back to the category rule", () => {
    // Providers with no session spec (Deriv, Biquote) resolve by category.
    expect(ruleForSessionSpec({}, "forex")).toEqual({ kind: "ny-1700", tradesWeekends: false });
    expect(ruleForSessionSpec({ session: null, timezone: null }, undefined)).toEqual({
      kind: "utc-midnight",
      tradesWeekends: false,
    });
    expect(ruleForSessionSpec({ session: "garbage", timezone: "America/New_York" }, "crypto")).toEqual({
      kind: "utc-midnight",
      tradesWeekends: true,
    });
    // A non-midnight UTC open has no rule kind yet — category fallback.
    expect(ruleForSessionSpec({ session: "0800-1600", timezone: "Etc/UTC" }, "forex")).toEqual({
      kind: "ny-1700",
      tradesWeekends: false,
    });
  });
  it("a non-New-York zone opens at its own open in its own zone", () => {
    expect(ruleForSessionSpec({ session: "0800-1630", timezone: "Europe/London" }, "stock")).toEqual({
      kind: "tz-open",
      openMinutes: 8 * 60,
      overnight: false,
      timezone: "Europe/London",
      tradesWeekends: false,
    });
  });
});

describe("tz-open sessions (FX:XAUUSD — 18:00 New York open)", () => {
  // December: EST (UTC-5) → 18:00 New York = 23:00 UTC.
  const XAU = ruleForSessionSpec({ session: "1800-1700", timezone: "America/New_York" }, "commodity");
  const MON_START = MON - 3600; // Sunday 2026-12-06 23:00 UTC
  const TUE_START = TUE - 3600; // Monday 23:00 UTC

  it("the XAUUSD Monday session starts Sunday 23:00 UTC, not 22:00", () => {
    expect(sessionKey(MON_START, XAU)).toBe(sessionKey(MON + 3600, XAU));
    expect(sessionKey(MON_START, XAU)).not.toBe(sessionKey(FRI + 12 * 3600, XAU));
    // 22:00 UTC Sunday is BEFORE gold's 23:00 UTC open, so it still
    // belongs to Friday's session — not mid-session, and not a boundary.
    expect(sessionKey(MON - 2 * 3600, XAU)).toBe(sessionKey(FRI + 12 * 3600, XAU));
    expect(sessionKey(MON - 2 * 3600, XAU)).not.toBe(sessionKey(MON + 3600, XAU));
  });
  it("sessionStartUtc is the previous day 23:00 UTC (18:00 New York)", () => {
    expect(sessionStartUtc(MON + 15 * 3600, XAU)).toBe(MON_START);
    expect(sessionStartUtc(MON_START + 3600, XAU)).toBe(MON_START);
    expect(sessionStartUtc(TUE + 3600, XAU)).toBe(TUE_START);
  });
  it("nextSessionStartUtc skips Friday 18:00 New York (no Saturday session)", () => {
    expect(nextSessionStartUtc(FRI + 12 * 3600, XAU)).toBe(MON_START);
    expect(nextSessionStartUtc(MON + 12 * 3600, XAU)).toBe(TUE_START);
  });
  it("weekStartUtc is the Sunday 23:00 UTC open of the Monday session", () => {
    expect(weekStartUtc(WED + 3600, XAU)).toBe(MON_START);
    expect(weekStartUtc(MON_START + 3600, XAU)).toBe(MON_START);
  });
  it("weekdayName names the session, so Sunday-evening bars read Monday", () => {
    expect(weekdayName(MON_START + 3600, XAU)).toBe("Monday");
  });
  it("DST: July is EDT (UTC-4) → 18:00 New York = 22:00 UTC", () => {
    const julMon = Date.UTC(2026, 6, 6, 0, 0, 0) / 1000; // Monday 2026-07-06 00:00 UTC
    const julMonStart = Date.UTC(2026, 6, 5, 22, 0, 0) / 1000; // Sunday 22:00 UTC
    expect(sessionStartUtc(julMon + 12 * 3600, XAU)).toBe(julMonStart);
    expect(sessionKey(julMonStart, XAU)).toBe(sessionKey(julMon + 3600, XAU));
  });
});

describe("tz-open daytime sessions (non-New-York zone)", () => {
  it("a London 08:00 open splits the session in winter (GMT = UTC)", () => {
    const lse = ruleForSessionSpec({ session: "0800-1630", timezone: "Europe/London" }, "stock");
    expect(sessionStartUtc(MON + 9 * 3600, lse)).toBe(MON + 8 * 3600); // Mon 08:00 UTC
    expect(sessionStartUtc(MON + 7 * 3600, lse)).toBe(FRI + 8 * 3600); // pre-open → Friday
    expect(sessionKey(MON + 7 * 3600, lse)).toBe(sessionKey(FRI + 9 * 3600, lse));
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
