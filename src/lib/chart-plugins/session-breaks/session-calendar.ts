/**
 * Session calendar — TradingView-level session boundary math in real UTC.
 *
 * The chart's series times are "chart time" (intraday bars shifted by the
 * viewer's UTC offset — see `chart-time.ts`), so every function here works in
 * REAL UTC seconds and the primitive converts at the chart boundary.
 *
 * The rule comes from the SYMBOL'S OWN session spec first
 * (`ruleForSessionSpec`): the relay's /symbol record carries TradingView's
 * session string + timezone for that symbol (e.g. FX:GBPUSD
 * `"1700-1700"` / `"America/New_York"` — verified live 2 Dec 2026, so the
 * 17:00 New York rollover is TV's own session definition, not a docs
 * quote). The category string (`ruleForSymbol`) is ONLY the fallback for
 * providers that carry no session spec (Deriv, Biquote): a category is
 * one async lookup away from being absent, and its absence silently fell
 * back to UTC midnight on live FX charts (2 Dec 2026) — the spec cannot
 * go missing that way, because it travels on the symbol record itself.
 *
 * Rules:
 * - Forex / spot metals: the overnight session 17:00–17:00 America/New_York.
 *   The Monday session starts Sunday 17:00 NY and ends Monday 17:00 NY, so
 *   the Sunday-evening bars belong to MONDAY's session — there is no Sunday
 *   stub session. DST-aware via Intl: the break is 22:00 UTC in winter
 *   (EST) and 21:00 UTC in summer (EDT). FX:XAUUSD's own spec opens
 *   18:00 NY ("1800-1700") — that is a `tz-open` rule at 23:00 UTC winter,
 *   not 22:00; the open comes from the spec, never from the category.
 * - US equities / ETFs / indices: the regular session opens 09:30
 *   America/New_York, DST-aware via Intl; bars before 09:30 belong to the
 *   previous session (pre-market / overnight).
 * - Crypto: 00:00 UTC every calendar day — it trades weekends too.
 * - Anything else (futures, unknown categories, unparseable specs):
 *   00:00 UTC fallback, no weekend sessions. Futures sessions (e.g.
 *   COMEX/NYMEX 18:00 ET opens) are NOT covered by the FX rule — they keep
 *   the fallback until verified.
 * - Weekends: no session opens on Saturday or Sunday for FX/metals/
 *   equities. Exchange holidays are not in the local calendar:
 *   a holiday simply has no bars, so no break is detected from data, and
 *   future projection follows the scheduled weekly pattern.
 */
import { zoneOffsetSec } from "../../chart-time.ts";

export type SessionStartRule = "utc-midnight" | "ny-0930" | "ny-1700" | "tz-open";

export interface SessionRule {
  kind: SessionStartRule;
  /**
   * Minutes after midnight in `timezone` at which the session opens
   * (tz-open only). The named kinds carry their own fixed open.
   */
  openMinutes?: number;
  /**
   * True when the session wraps midnight (close <= open): bars at/after
   * the open belong to the NEXT day's session (tz-open only; ny-1700 is
   * overnight, ny-0930 is not).
   */
  overnight?: boolean;
  /**
   * IANA timezone the session opens in (tz-open only; the named NY kinds
   * are America/New_York). Defaults to America/New_York when absent.
   */
  timezone?: string;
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

/** TradingView's session spec for one symbol, as the relay reports it. */
export interface SessionSpec {
  /** Session string, e.g. "1700-1700", "0930-1600", "24x7", "1800-1700|1800-1645:6". */
  session?: string | null;
  /** IANA timezone of the session, e.g. "America/New_York", "Etc/UTC". */
  timezone?: string | null;
}

/** "HHMM" wall time as minutes after midnight. */
function hhmmToMinutes(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + (Number(hhmm.slice(2)) || 0);
}

/**
 * The session rule for a symbol, from its own session spec — TradingView's
 * session string + timezone for that symbol. The spec wins over the
 * category: it travels on the symbol record itself, so it cannot silently
 * go missing the way the category string did on live FX charts.
 * `category` is ONLY the fallback for providers with no session spec
 * (Deriv, Biquote) or specs this parser cannot use (missing/empty session,
 * a non-midnight UTC open, a malformed string).
 *
 * - "24x7" → UTC midnight, weekends trade.
 * - "HHMM-HHMM" in America/New_York: 0930 → ny-0930, 1700 → ny-1700,
 *   any other open → tz-open at that open (e.g. FX:XAUUSD "1800-1700"
 *   opens 18:00 NY). A session whose close is at/before its open wraps
 *   midnight (overnight); otherwise it is a daytime session.
 * - "0000-0000"/"0000-2400" in Etc/UTC → UTC midnight.
 * - Any other IANA zone → tz-open at that open in that zone.
 * - Day suffixes (":12345") and later "|"-segments (day-specific
 *   overrides such as a Saturday session) are ignored: weekend skipping
 *   already comes from `tradesWeekends: false` + the calendar's
 *   step-back, and the first segment is the main session.
 */
export function ruleForSessionSpec(spec: SessionSpec, category?: string): SessionRule {
  const fallback = () => ruleForSymbol(category);
  const raw = (spec.session ?? "").trim();
  if (!raw) return fallback();
  if (/^24x7$/i.test(raw)) return { kind: "utc-midnight", tradesWeekends: true };
  // Multi-segment sessions ("1800-1700|1800-1645:6"): the first segment
  // is the main session; a ":days" suffix on it is ignored (see above).
  const first = raw.split("|")[0]!.split(":")[0]!;
  const m = /^(\d{4})-(\d{4})$/.exec(first.trim());
  if (!m) return fallback();
  const open = hhmmToMinutes(m[1]!);
  const close = hhmmToMinutes(m[2]!);
  const zone = (spec.timezone ?? "").trim();
  if (zone === "Etc/UTC" || zone === "UTC") {
    if (open === 0) return { kind: "utc-midnight", tradesWeekends: false };
    return fallback();
  }
  if (open === 9 * 60 + 30 && zone === "America/New_York") {
    return { kind: "ny-0930", tradesWeekends: false };
  }
  if (open === 17 * 60 && zone === "America/New_York") {
    return { kind: "ny-1700", tradesWeekends: false };
  }
  if (!zone) return fallback();
  return {
    kind: "tz-open",
    openMinutes: open,
    overnight: close <= open,
    timezone: zone,
    tradesWeekends: false,
  };
}

const RTH_OPEN_MINUTES = 9 * 60 + 30; // 09:30 New York
const FX_OPEN_MINUTES = 17 * 60; // 17:00 New York (FX overnight rollover)
const DAY_SEC = 86_400;

/** Cached wall-time formatters, one per zone (constructing one costs ~0.1ms; session math runs per bar). */
const tzFormatters = new Map<string, Intl.DateTimeFormat>();

function tzParts(
  utcSec: number,
  zone: string,
): { year: number; month: number; day: number; minutesOfDay: number } {
  let formatter = tzFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    });
    tzFormatters.set(zone, formatter);
  }
  const fields: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(utcSec * 1000))) {
    if (part.type !== "literal") fields[part.type] = Number(part.value);
  }
  return {
    year: fields.year ?? 1970,
    month: fields.month ?? 1,
    day: fields.day ?? 1,
    minutesOfDay: (fields.hour ?? 0) * 60 + (fields.minute ?? 0),
  };
}

/** A wall time (year/month/day hh:mm) in `zone` as real UTC seconds. */
function tzWallToUtc(year: number, month: number, day: number, hour: number, minute: number, zone: string): number {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute) / 1000;
  const off1 = zoneOffsetSec(asUtc, zone);
  const off2 = zoneOffsetSec(asUtc - off1, zone);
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

/** Open (minutes of session-zone day) for a zone-based session rule. */
function ruleOpenMinutes(rule: SessionRule): number {
  if (rule.kind === "ny-1700") return FX_OPEN_MINUTES;
  if (rule.kind === "ny-0930") return RTH_OPEN_MINUTES;
  return rule.openMinutes ?? FX_OPEN_MINUTES;
}

/**
 * Whether the session wraps midnight: bars at/after the open belong to
 * the NEXT day's session (ny-1700, and tz-open with close <= open).
 * A daytime session (ny-0930, tz-open with close > open) instead assigns
 * pre-open bars to the PREVIOUS session.
 */
function isOvernightRule(rule: SessionRule): boolean {
  if (rule.kind === "ny-1700") return true;
  if (rule.kind === "ny-0930") return false;
  return rule.overnight ?? true;
}

/** IANA timezone the session opens in (named NY kinds are New York). */
function ruleTimezone(rule: SessionRule): string {
  return rule.timezone ?? "America/New_York";
}

/** Open hour/minute of a zone-based rule, for wall-time construction. */
function ruleOpenHourMinute(rule: SessionRule): { hour: number; minute: number } {
  const open = ruleOpenMinutes(rule);
  return { hour: Math.floor(open / 60), minute: open % 60 };
}

/**
 * The session a UTC instant belongs to, as a day ordinal — the ordinal of
 * the session's NAME day (the day the session ends). Bars with the same key
 * belong to the same trading session.
 * - Overnight rules (ny-1700, tz-open with close <= open): bars at/after
 *   the open belong to the NEXT day's session (the overnight session); a
 *   Sunday-evening bar is Monday's session.
 * - Daytime rules (ny-0930, tz-open with close > open): bars before the
 *   open belong to the previous session's date.
 * In both cases the key steps back past weekends, so a Monday pre-open
 * bar belongs to Friday's session (not a Sunday session that never trades)
 * — and weekend bars do too.
 */
export function sessionKey(utcSec: number, rule: SessionRule): number {
  if (rule.kind === "utc-midnight") return Math.floor(utcSec / DAY_SEC);
  const zone = ruleTimezone(rule);
  const open = ruleOpenMinutes(rule);
  const p = tzParts(utcSec, zone);
  let dayOrdinal = Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 1000 / DAY_SEC);
  if (isOvernightRule(rule)) {
    if (p.minutesOfDay >= open) dayOrdinal += 1;
  } else if (p.minutesOfDay < open) {
    dayOrdinal -= 1;
  }
  while (!rule.tradesWeekends && isWeekendDayOrdinal(dayOrdinal)) dayOrdinal -= 1;
  return dayOrdinal;
}

/** Start (real UTC seconds) of the session containing `utcSec`. */
export function sessionStartUtc(utcSec: number, rule: SessionRule): number {
  if (rule.kind === "utc-midnight") return Math.floor(utcSec / DAY_SEC) * DAY_SEC;
  const zone = ruleTimezone(rule);
  const key = sessionKey(utcSec, rule);
  const { hour, minute } = ruleOpenHourMinute(rule);
  if (!isOvernightRule(rule)) {
    const d = new Date(key * DAY_SEC * 1000);
    return tzWallToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, minute, zone);
  }
  // The overnight session named by `key` opened at the open on the
  // previous day (Monday's session opens Sunday 17:00).
  const prev = new Date((key - 1) * DAY_SEC * 1000);
  return tzWallToUtc(prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate(), hour, minute, zone);
}

/** Whether a session starting at `dayStartUtc` (a UTC midnight / zone open) trades. */
function tradesOn(startUtc: number, rule: SessionRule): boolean {
  if (rule.tradesWeekends) return true;
  if (rule.kind === "utc-midnight") {
    const dow = weekdayOfDayOrdinal(Math.floor(startUtc / DAY_SEC));
    return dow !== 0 && dow !== 6;
  }
  const zone = ruleTimezone(rule);
  const p = tzParts(startUtc, zone);
  if (!isOvernightRule(rule)) {
    const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    return dow !== 0 && dow !== 6;
  }
  // An overnight open starts the session named by the NEXT zone day:
  // Friday 17:00 opens "Saturday", which never trades.
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day) + DAY_SEC * 1000);
  const dow = next.getUTCDay();
  return dow !== 0 && dow !== 6;
}

/** Start of the next session after `utcSec` (strictly later), skipping non-trading days. */
export function nextSessionStartUtc(utcSec: number, rule: SessionRule): number {
  let candidate = sessionStartUtc(utcSec, rule);
  for (let guard = 0; guard < 10; guard++) {
    candidate = rule.kind === "utc-midnight" ? candidate + DAY_SEC : nextZoneOpen(candidate, rule);
    if (candidate > utcSec && tradesOn(candidate, rule)) return candidate;
  }
  // Unreachable for a weekly calendar; fall back to the next calendar day.
  return candidate;
}

/** The next session-zone open (09:30 / 17:00 / the spec's open) after the zone day containing `utcSec`. */
function nextZoneOpen(utcSec: number, rule: SessionRule): number {
  const zone = ruleTimezone(rule);
  const p = tzParts(utcSec, zone);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day) + DAY_SEC * 1000);
  const { hour, minute } = ruleOpenHourMinute(rule);
  return tzWallToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), hour, minute, zone);
}

/** Monday session start (real UTC) of the week containing `utcSec`'s session. */
export function weekStartUtc(utcSec: number, rule: SessionRule): number {
  const key = sessionKey(utcSec, rule);
  const dow = new Date(key * DAY_SEC * 1000).getUTCDay();
  const mondayKey = key - ((dow + 6) % 7);
  if (rule.kind === "utc-midnight") return mondayKey * DAY_SEC;
  const zone = ruleTimezone(rule);
  const { hour, minute } = ruleOpenHourMinute(rule);
  if (!isOvernightRule(rule)) {
    const d = new Date(mondayKey * DAY_SEC * 1000);
    return tzWallToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, minute, zone);
  }
  // Monday's overnight session opened at the open on the previous day
  // (Sunday 17:00 New York).
  const prev = new Date((mondayKey - 1) * DAY_SEC * 1000);
  return tzWallToUtc(prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate(), hour, minute, zone);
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
