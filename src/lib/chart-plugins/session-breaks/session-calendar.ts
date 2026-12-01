/**
 * Session calendar — TradingView-level session boundary math in real UTC.
 *
 * The chart's series times are "chart time" (intraday bars shifted by the
 * viewer's UTC offset — see `chart-time.ts`), so every function here works in
 * REAL UTC seconds and the primitive converts at the chart boundary. That is
 * the whole point: TradingView session breaks follow the EXCHANGE session,
 * never the device's local midnight (Pine docs: calendar values use the
 * exchange time zone; the chart time zone only changes the *display* of
 * dates). The previous primitive keyed bars by their chart-shifted times,
 * which put FX breaks at chart-timezone midnight instead of 00:00 UTC.
 *
 * Rules (verified against TradingView's own behaviour and the community
 * separators — see `docs/session-breaks.md`):
 * - Forex, metals, indices: the trading day starts at 00:00 UTC; the week
 *   starts Monday 00:00 UTC. (TV's forex daily bars and session breaks are
 *   UTC-midnight aligned. The 17:00 New York "rollover" used by MT4-style
 *   day separators is a broker convention, not TV's session definition.)
 * - US equities / ETFs / indices: the regular session opens 09:30
 *   America/New_York, DST-aware via Intl; bars before 09:30 belong to the
 *   previous session (pre-market / overnight).
 * - Crypto: 00:00 UTC every calendar day — it trades weekends too.
 * - Weekends: no session opens on Saturday or Sunday for FX/metals/
 *   equities. The FX week opens Sunday 22:00 UTC; those evening bars
 *   belong to Sunday's stub session (the app's own aggregation anchors
 *   buckets at each UTC day's first bar), and the next break is Monday
 *   00:00 UTC. Exchange holidays are not in the local calendar:
 *   a holiday simply has no bars, so no break is detected from data, and
 *   future projection follows the scheduled weekly pattern.
 */
import { zoneOffsetSec } from "../../chart-time.ts";

export type SessionStartRule = "utc-midnight" | "ny-0930";

export interface SessionRule {
  kind: SessionStartRule;
  /** True for markets that trade weekends (crypto). */
  tradesWeekends: boolean;
}

const EQUITY_CATEGORY = /stock|equit|share|etf|index|indices/i;
const CRYPTO_CATEGORY = /crypto|coin/i;

/** The session rule for a symbol, from its resolved category. */
export function ruleForSymbol(category: string | undefined): SessionRule {
  if (EQUITY_CATEGORY.test(category ?? "")) return { kind: "ny-0930", tradesWeekends: false };
  if (CRYPTO_CATEGORY.test(category ?? "")) return { kind: "utc-midnight", tradesWeekends: true };
  return { kind: "utc-midnight", tradesWeekends: false };
}

const RTH_OPEN_MINUTES = 9 * 60 + 30; // 09:30 New York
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

/**
 * The session a UTC instant belongs to, as a day ordinal. Bars with the same
 * key belong to the same trading session. For NY, bars before 09:30 belong
 * to the previous session's NY date.
 */
export function sessionKey(utcSec: number, rule: SessionRule): number {
  if (rule.kind === "utc-midnight") return Math.floor(utcSec / DAY_SEC);
  const p = nyParts(utcSec);
  let dayOrdinal = Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 1000 / DAY_SEC);
  if (p.minutesOfDay < RTH_OPEN_MINUTES) dayOrdinal -= 1;
  // The session belongs to the last trading day that opened: step back past
  // weekends, so a Monday pre-open bar belongs to Friday's session (not a
  // Sunday session that never trades) — and weekend bars do too.
  while (!rule.tradesWeekends && isWeekendDayOrdinal(dayOrdinal)) dayOrdinal -= 1;
  return dayOrdinal;
}

/** Start (real UTC seconds) of the session containing `utcSec`. */
export function sessionStartUtc(utcSec: number, rule: SessionRule): number {
  if (rule.kind === "utc-midnight") return Math.floor(utcSec / DAY_SEC) * DAY_SEC;
  const key = sessionKey(utcSec, rule);
  const d = new Date(key * DAY_SEC * 1000);
  return nyWallToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 9, 30);
}

/** Whether a session starting at `dayStartUtc` (a UTC midnight / NY 09:30) trades. */
function tradesOn(startUtc: number, rule: SessionRule): boolean {
  if (rule.tradesWeekends) return true;
  if (rule.kind === "utc-midnight") {
    const dow = weekdayOfDayOrdinal(Math.floor(startUtc / DAY_SEC));
    return dow !== 0 && dow !== 6;
  }
  const p = nyParts(startUtc);
  const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return dow !== 0 && dow !== 6;
}

/** Start of the next session after `utcSec` (strictly later), skipping non-trading days. */
export function nextSessionStartUtc(utcSec: number, rule: SessionRule): number {
  let candidate = sessionStartUtc(utcSec, rule);
  for (let guard = 0; guard < 10; guard++) {
    candidate = rule.kind === "utc-midnight" ? candidate + DAY_SEC : nextNyDayOpen(candidate);
    if (candidate > utcSec && tradesOn(candidate, rule)) return candidate;
  }
  // Unreachable for a weekly calendar; fall back to the next calendar day.
  return candidate;
}

/** 09:30 New York on the NY day after the one containing `utcSec`. */
function nextNyDayOpen(utcSec: number): number {
  const p = nyParts(utcSec);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day) + DAY_SEC * 1000);
  return nyWallToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 9, 30);
}

/** Monday session start (real UTC) of the week containing `utcSec`'s session. */
export function weekStartUtc(utcSec: number, rule: SessionRule): number {
  const key = sessionKey(utcSec, rule);
  const dow = rule.kind === "utc-midnight"
    ? weekdayOfDayOrdinal(key)
    : new Date(key * DAY_SEC * 1000).getUTCDay();
  const mondayKey = key - ((dow + 6) % 7);
  if (rule.kind === "utc-midnight") return mondayKey * DAY_SEC;
  const d = new Date(mondayKey * DAY_SEC * 1000);
  return nyWallToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 9, 30);
}

/** Weekday name ("Monday" … "Sunday") of the session containing `utcSec`, in the rule's zone. */
export function weekdayName(utcSec: number, rule: SessionRule): string {
  if (rule.kind === "utc-midnight") {
    return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][
      new Date(utcSec * 1000).getUTCDay()
    ]!;
  }
  const p = nyParts(utcSec);
  return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][
    new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
  ]!;
}
