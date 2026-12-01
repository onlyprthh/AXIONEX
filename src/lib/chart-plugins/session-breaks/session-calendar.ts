/**
 * Session calendar — TradingView-level session boundary math in real UTC.
 *
 * The chart's series times are "chart time" (intraday bars shifted by the
 * viewer's UTC offset — see `chart-time.ts`), so every function here works in
 * REAL UTC seconds and the primitive converts at the chart boundary. That is
 * the whole point: TradingView session breaks follow the EXCHANGE session,
 * never the device's local midnight (Pine docs: calendar values use the
 * exchange time zone; the chart time zone only changes the *display* of
 * dates).
 *
 * Rules (TradingView's own Pine documentation — see `docs/session-breaks.md`):
 * - Forex / spot metals: the overnight session 17:00–17:00 America/New_York
 *   (`"1700-1700:23456"`). The Monday session starts Sunday 17:00 NY and
 *   ends Monday 17:00 NY, so the Sunday-evening bars belong to MONDAY's
 *   session — there is no Sunday stub session. DST-aware via Intl: the
 *   break is 22:00 UTC in winter (EST) and 21:00 UTC in summer (EDT).
 *   The earlier "00:00 UTC" rule was wrong: it put every daily break 2–3h
 *   late, the weekly break 2–3h late, and labelled the Sunday-evening bars
 *   "Sunday". The 17:00 New York rollover is TradingView's own session
 *   definition for EURUSD, not an MT4 broker convention.
 * - US equities / ETFs / indices: the regular session opens 09:30
 *   America/New_York, DST-aware via Intl; bars before 09:30 belong to the
 *   previous session (pre-market / overnight).
 * - Crypto: 00:00 UTC every calendar day — it trades weekends too.
 * - Anything else (futures, unknown categories): 00:00 UTC fallback, no
 *   weekend sessions. Futures sessions (e.g. COMEX/NYMEX 18:00 ET opens)
 *   are NOT covered by the FX rule — they keep the fallback until verified.
 * - Weekends: no session opens on Saturday or Sunday for FX/metals/
 *   equities. Exchange holidays are not in the local calendar:
 *   a holiday simply has no bars, so no break is detected from data, and
 *   future projection follows the scheduled weekly pattern.
 */
import { zoneOffsetSec } from "../../chart-time.ts";

export type SessionStartRule = "utc-midnight" | "ny-0930" | "ny-1700";

export interface SessionRule {
  kind: SessionStartRule;
  /** True for markets that trade weekends (crypto). */
  tradesWeekends: boolean;
}

const EQUITY_CATEGORY = /stock|equit|share|etf|index|indices/i;
const CRYPTO_CATEGORY = /crypto|coin/i;
/** Spot forex + spot metals (Deriv reports its metals as "commodity"). */
const FX_METAL_CATEGORY = /forex|currenc|metal|gold|silver|commodit/i;

/** The session rule for a symbol, from its resolved category. */
export function ruleForSymbol(category: string | undefined): SessionRule {
  if (EQUITY_CATEGORY.test(category ?? "")) return { kind: "ny-0930", tradesWeekends: false };
  if (CRYPTO_CATEGORY.test(category ?? "")) return { kind: "utc-midnight", tradesWeekends: true };
  if (FX_METAL_CATEGORY.test(category ?? "")) return { kind: "ny-1700", tradesWeekends: false };
  return { kind: "utc-midnight", tradesWeekends: false };
}

const RTH_OPEN_MINUTES = 9 * 60 + 30; // 09:30 New York
const FX_OPEN_MINUTES = 17 * 60; // 17:00 New York (FX overnight rollover)
const DAY_SEC = 86_400;

/** Cached NY formatter (constructing one costs ~0.1ms; session math runs per bar). */
let nyFormatter: Intl.DateTimeFormat | null = null;

function nyParts(utcSec: number): { year: number; month: number; day: number; minutesOfDay: number } {
  if (!nyFormatter) {
    nyFormatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    });
  }
  const fields: Record<string, number> = {};
  for (const part of nyFormatter.formatToParts(new Date(utcSec * 1000))) {
    if (part.type !== "literal") fields[part.type] = Number(part.value);
  }
  return {
    year: fields.year ?? 1970,
    month: fields.month ?? 1,
    day: fields.day ?? 1,
    minutesOfDay: (fields.hour ?? 0) * 60 + (fields.minute ?? 0),
  };
}

/** A New York wall time (year/month/day hh:mm) as real UTC seconds. */
function nyWallToUtc(year: number, month: number, day: number, hour: number, minute: number): number {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute) / 1000;
  const off1 = zoneOffsetSec(asUtc, "America/New_York");
  const off2 = zoneOffsetSec(asUtc - off1, "America/New_York");
  return asUtc - off2;
}

/** UTC weekday (0 = Sunday) of a UTC day-ordinal. */
function weekdayOfDayOrdinal(ordinal: number): number {
  return new Date(ordinal * DAY_SEC * 1000).getUTCDay();
}

/** Whether a UTC day-ordinal is a Saturday or Sunday. */
function isWeekendDayOrdinal(ordinal: number): boolean {
  const dow = weekdayOfDayOrdinal(ordinal);
  return dow === 0 || dow === 6;
}

/** Open (minutes of NY day) for a New York session rule. */
function nyOpenMinutes(rule: SessionRule): number {
  return rule.kind === "ny-1700" ? FX_OPEN_MINUTES : RTH_OPEN_MINUTES;
}

/**
 * The session a UTC instant belongs to, as a day ordinal — the ordinal of
 * the session's NAME day (the day the session ends). Bars with the same key
 * belong to the same trading session.
 * - ny-0930: bars before 09:30 belong to the previous session's NY date.
 * - ny-1700: bars at/after 17:00 belong to the NEXT day's session (the
 *   overnight session); a Sunday-evening bar is Monday's session.
 * In both NY rules the key steps back past weekends, so a Monday pre-open
 * bar belongs to Friday's session (not a Sunday session that never trades)
 * — and weekend bars do too.
 */
export function sessionKey(utcSec: number, rule: SessionRule): number {
  if (rule.kind === "utc-midnight") return Math.floor(utcSec / DAY_SEC);
  const p = nyParts(utcSec);
  let dayOrdinal = Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 1000 / DAY_SEC);
  if (rule.kind === "ny-1700") {
    if (p.minutesOfDay >= FX_OPEN_MINUTES) dayOrdinal += 1;
  } else if (p.minutesOfDay < RTH_OPEN_MINUTES) {
    dayOrdinal -= 1;
  }
  while (!rule.tradesWeekends && isWeekendDayOrdinal(dayOrdinal)) dayOrdinal -= 1;
  return dayOrdinal;
}

/** Start (real UTC seconds) of the session containing `utcSec`. */
export function sessionStartUtc(utcSec: number, rule: SessionRule): number {
  if (rule.kind === "utc-midnight") return Math.floor(utcSec / DAY_SEC) * DAY_SEC;
  const key = sessionKey(utcSec, rule);
  if (rule.kind === "ny-0930") {
    const d = new Date(key * DAY_SEC * 1000);
    return nyWallToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 9, 30);
  }
  // The overnight session named by `key` opened at 17:00 New York on the
  // previous day (Monday's session opens Sunday 17:00).
  const prev = new Date((key - 1) * DAY_SEC * 1000);
  return nyWallToUtc(prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate(), 17, 0);
}

/** Whether a session starting at `dayStartUtc` (a UTC midnight / NY 09:30 / NY 17:00) trades. */
function tradesOn(startUtc: number, rule: SessionRule): boolean {
  if (rule.tradesWeekends) return true;
  if (rule.kind === "utc-midnight") {
    const dow = weekdayOfDayOrdinal(Math.floor(startUtc / DAY_SEC));
    return dow !== 0 && dow !== 6;
  }
  const p = nyParts(startUtc);
  if (rule.kind === "ny-0930") {
    const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    return dow !== 0 && dow !== 6;
  }
  // A 17:00 New York start opens the session named by the NEXT New York
  // day: Friday 17:00 opens "Saturday", which never trades.
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day) + DAY_SEC * 1000);
  const dow = next.getUTCDay();
  return dow !== 0 && dow !== 6;
}

/** Start of the next session after `utcSec` (strictly later), skipping non-trading days. */
export function nextSessionStartUtc(utcSec: number, rule: SessionRule): number {
  let candidate = sessionStartUtc(utcSec, rule);
  for (let guard = 0; guard < 10; guard++) {
    candidate = rule.kind === "utc-midnight" ? candidate + DAY_SEC : nextNyOpen(candidate, rule);
    if (candidate > utcSec && tradesOn(candidate, rule)) return candidate;
  }
  // Unreachable for a weekly calendar; fall back to the next calendar day.
  return candidate;
}

/** The next New York open (09:30 / 17:00) after the NY day containing `utcSec`. */
function nextNyOpen(utcSec: number, rule: SessionRule): number {
  const p = nyParts(utcSec);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day) + DAY_SEC * 1000);
  const open = nyOpenMinutes(rule);
  const hour = Math.floor(open / 60);
  const minute = open % 60;
  return nyWallToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), hour, minute);
}

/** Monday session start (real UTC) of the week containing `utcSec`'s session. */
export function weekStartUtc(utcSec: number, rule: SessionRule): number {
  const key = sessionKey(utcSec, rule);
  const dow = new Date(key * DAY_SEC * 1000).getUTCDay();
  const mondayKey = key - ((dow + 6) % 7);
  if (rule.kind === "utc-midnight") return mondayKey * DAY_SEC;
  if (rule.kind === "ny-0930") {
    const d = new Date(mondayKey * DAY_SEC * 1000);
    return nyWallToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 9, 30);
  }
  // Monday's overnight session opened Sunday 17:00 New York.
  const prev = new Date((mondayKey - 1) * DAY_SEC * 1000);
  return nyWallToUtc(prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate(), 17, 0);
}

/** Weekday name ("Monday" … "Sunday") of the session containing `utcSec`. */
export function weekdayName(utcSec: number, rule: SessionRule): string {
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  if (rule.kind === "utc-midnight") {
    return names[new Date(utcSec * 1000).getUTCDay()]!;
  }
  // The session's name-day, not the bar's own New York date: a
  // Sunday-evening FX bar is Monday's session, and a Monday pre-open
  // equity bar is Friday's session.
  return names[new Date(sessionKey(utcSec, rule) * DAY_SEC * 1000).getUTCDay()]!;
}
