import type { Candle } from "../services/schemas.ts";
import {
  sessionKey,
  sessionStartForKey,
  weekMondayKey,
  type SessionRule,
} from "../lib/session-calendar.ts";

/**
 * Bar intervals, TradingView's way: any count of minutes, hours, days, weeks
 * or months (`"45m"`, `"3h"`, `"1d"`, `"1w"`, `"3M"`). A provider serves the
 * ones it has natively; the rest are built here by merging its nearest finer
 * bars, the way TradingView builds custom intervals.
 */

export type TimeframeUnit = "m" | "h" | "d" | "w" | "M";
export type Timeframe = `${number}${TimeframeUnit}`;

/** TradingView's standard intervals, as its interval menu lists them. */
export const STANDARD_TIMEFRAMES = [
  "1m", "2m", "3m", "5m", "10m", "15m", "30m", "45m",
  "1h", "2h", "3h", "4h",
  "1d", "1w", "1M", "3M", "6M", "12M",
] as const satisfies readonly Timeframe[];

const UNIT_SECONDS: Record<TimeframeUnit, number> = {
  m: 60,
  h: 3600,
  d: 86_400,
  w: 604_800,
  // Nominal; month bars are bucketed by calendar month.
  M: 30 * 86_400,
};

export function parseTimeframe(tf: string): { n: number; unit: TimeframeUnit } | null {
  const m = /^(\d+)(m|h|d|w|M)$/.exec(tf);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] as TimeframeUnit;
  const limits: Record<TimeframeUnit, number> = { m: 1440, h: 168, d: 366, w: 104, M: 60 };
  return Number.isSafeInteger(n) && n > 0 && n <= limits[unit] ? { n, unit } : null;
}

export function isTimeframe(tf: unknown): tf is Timeframe {
  return typeof tf === "string" && parseTimeframe(tf) !== null;
}

/** Seconds in one bar (months count as 30 days). 0 for anything else. */
export function timeframeSeconds(tf: string): number {
  const p = parseTimeframe(tf);
  return p ? p.n * UNIT_SECONDS[p.unit] : 0;
}

/**
 * Epoch second at which the bar starting at `barTime` closes. Monthly bars
 * close at the calendar month end, not after a nominal 30 days — the
 * countdown to bar close (and any bar-lifetime check) must use this, or a
 * 1M bar "closes" days early in short months and days late in long ones.
 */
export function barEndSec(barTime: number, tf: string): number {
  const p = parseTimeframe(tf);
  if (!p) return barTime;
  if (p.unit === "M") {
    const d = new Date(barTime * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + p.n, 1) / 1000;
  }
  return barTime + timeframeSeconds(tf);
}

/** Length in seconds of the bar starting at `barTime` (calendar-correct for months). */
export function barSpanSec(barTime: number, tf: string): number {
  return barEndSec(barTime, tf) - barTime;
}

export function isIntraday(tf: string): boolean {
  const s = timeframeSeconds(tf);
  return s > 0 && s < 86_400;
}

/**
 * The native interval to fetch for `tf`: `tf` itself when the provider has
 * it (or takes anything), else the coarsest native interval that divides it.
 * Months build from months, else days; nothing builds below a day from days.
 */
export function baseTimeframe(tf: string, native: readonly string[] | undefined): string | null {
  const p = parseTimeframe(tf);
  if (!p) return null;
  if (!native || native.includes(tf)) return tf;
  const candidates = native
    .map((b) => ({ b, p: parseTimeframe(b) }))
    .filter((c): c is { b: string; p: { n: number; unit: TimeframeUnit } } => c.p !== null)
    .filter(({ p: q }) => {
      if (p.unit === "M") return q.unit === "M" ? p.n % q.n === 0 : q.unit === "d" && q.n === 1;
      if (q.unit === "M") return false;
      // A day-multiple target must never build from week bars: weeks are
      // Monday-anchored while day buckets are epoch-aligned (Thursdays), so
      // a whole week bar would land in the wrong 7D bucket and mix days
      // from two different weeks. 7D builds from 1D instead.
      if (p.unit === "d" && q.unit === "w") return false;
      const s = timeframeSeconds(tf);
      const qs = q.n * UNIT_SECONDS[q.unit];
      return qs <= s && s % qs === 0;
    })
    .sort((a, b) => timeframeSeconds(b.b) - timeframeSeconds(a.b));
  return candidates[0]?.b ?? null;
}

/**
 * Merge finer bars into `tf` bars. Intraday buckets restart at each day's
 * session open (the usual first bar of the day), as TradingView's do, so a
 * 45-minute NASDAQ chart runs 09:30, 10:15, …; months group by calendar
 * month. Multi-day / multi-week bars need the symbol's session rule
 * (`rule`, from the symbol's own session spec — the same source session
 * breaks use): with it, day groups start at the week's first session and
 * never cross a week boundary (so 5D is the week and 7D is the week), and
 * week groups start at the session-week start (Sunday 22:00 UTC for FX),
 * so a 2D bar opens at the 22:00 UTC session start and carries that
 * timestamp. Without a rule the old epoch grid applies (days from the
 * epoch, weeks from Monday) — callers that aggregate without a resolved
 * symbol keep the previous behaviour.
 */
export function aggregateTimeframe(rows: Candle[], tf: string, rule?: SessionRule): Candle[] {
  const p = parseTimeframe(tf);
  if (!p || rows.length === 0) return rows;
  const bucketOf = bucketer(rows, p, rule);
  const out: Candle[] = [];
  let cur: Candle | null = null;
  for (const c of rows) {
    const t = bucketOf(c.time);
    if (!cur || cur.time !== t) {
      if (cur) out.push(cur);
      cur = { time: t, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume };
    } else {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      // A subtotal cannot be presented as the whole candle’s volume.
      cur.volume = cur.volume == null || c.volume == null ? undefined : cur.volume + c.volume;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function bucketer(rows: Candle[], p: { n: number; unit: TimeframeUnit }, rule?: SessionRule): (t: number) => number {
  if (p.unit === "M") {
    return (t) => {
      const d = new Date(t * 1000);
      const idx = Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / p.n) * p.n;
      return Date.UTC(Math.floor(idx / 12), idx % 12, 1) / 1000;
    };
  }
  const size = p.n * UNIT_SECONDS[p.unit];
  if (p.unit === "d" || p.unit === "w") {
    if (rule) return (t) => sessionBucket(t, p, rule);
    if (p.unit === "w") {
      const monday = 4 * 86_400; // 1970-01-05 was a Monday
      return (t) => monday + Math.floor((t - monday) / size) * size;
    }
    return (t) => Math.floor(t / size) * size;
  }
  const fallbackOpen = sessionOpenOffset(rows);
  // First-bar UTC offset per UTC day: the session open in local time is a
  // fixed wall-clock time, but its UTC offset moves by 1h at a DST change,
  // so one offset for the whole series mis-buckets every bar after the
  // change (issue #18). A day with no anchor bar falls back to the modal
  // offset, exactly as before.
  const openByDay = sessionOpenOffsets(rows);
  return (t) => {
    const day = Math.floor(t / 86_400);
    const open = openByDay.get(day) ?? fallbackOpen;
    const dayStart = day * 86_400 + open;
    // A bar before its day's anchor (a pre-market bar on a day whose first
    // bar is the open) belongs to the previous day's buckets.
    const anchor = t < dayStart ? dayStart - 86_400 : dayStart;
    return anchor + Math.floor((t - anchor) / size) * size;
  };
}

/**
 * Session-anchored bucket start for a multi-day / multi-week bar: the
 * session open of the first session in the bar's group.
 *
 * Days group N consecutive sessions starting at the week's first session,
 * so a group never crosses a week boundary (a Friday never pairs with the
 * following Monday) and the last group of a week may be short — 5D is the
 * week, 7D is the week. The timestamp is the group's first session open
 * (22:00 UTC for FX), never a UTC-midnight epoch floor. A holiday Monday
 * still stamps the group at Monday's session open even when the group's
 * first bar is Tuesday's, because the stamp is the period start.
 *
 * Weeks group N consecutive session-weeks, anchored at the epoch's Monday
 * (day ordinals ≡ 4 mod 7), so the grouping never depends on the loaded
 * window — the first week of a group is a fixed calendar week.
 */
function sessionBucket(t: number, p: { n: number; unit: TimeframeUnit }, rule: SessionRule): number {
  const key = sessionKey(t, rule);
  const monday = weekMondayKey(key);
  if (p.unit === "d") {
    const pos = key - monday; // 0 = Monday session … 6 = Sunday session
    return sessionStartForKey(monday + Math.floor(pos / p.n) * p.n, rule);
  }
  // Monday ordinals are ≡ 4 (mod 7): the week index counts Mondays from
  // the epoch, so consecutive weeks differ by exactly 1.
  const weekIndex = Math.floor(monday / 7);
  return sessionStartForKey(Math.floor(weekIndex / p.n) * p.n * 7 + 4, rule);
}

/** Per-UTC-day session-open offset (first bar of the day), accepted only
 *  when it equals the modal offset or differs from it by exactly ±3600 s
 *  (a DST shift); any other first-bar offset is a mid-session start and
 *  falls back to the modal offset for that day. */
export function sessionOpenOffsets(rows: readonly { time: number }[]): Map<number, number> {
  const modal = sessionOpenOffset(rows);
  const byDay = new Map<number, number>();
  for (const r of rows) {
    const day = Math.floor(r.time / 86_400);
    if (byDay.has(day)) continue;
    const off = r.time - day * 86_400;
    if (off === modal || Math.abs(off - modal) === 3600) byDay.set(day, off);
  }
  return byDay;
}

/** Seconds after UTC midnight the session usually opens: the most common first-bar time of a day. */
export function sessionOpenOffset(rows: readonly { time: number }[]): number {
  const firsts = new Map<number, number>();
  for (const r of rows) {
    const day = Math.floor(r.time / 86_400);
    if (!firsts.has(day)) firsts.set(day, r.time - day * 86_400);
  }
  const counts = new Map<number, number>();
  for (const off of firsts.values()) counts.set(off, (counts.get(off) ?? 0) + 1);
  let best = 0;
  let bestCount = 0;
  for (const [off, n] of counts) if (n > bestCount || (n === bestCount && off < best)) [best, bestCount] = [off, n];
  return best;
}

/**
 * The bar a live tick at `sec` falls in. `openOffset` is the history's
 * sessionOpenOffset, so live buckets line up with the session-anchored ones.
 * For multi-day / multi-week bars the tick needs the same session rule as
 * the historical aggregation, or it lands in an epoch bucket while the
 * history sits in session buckets (a stray live bar on 2D charts).
 */
export function liveBucket(sec: number, tf: string, openOffset = 0, openByDay?: Map<number, number>, rule?: SessionRule): number {
  const p = parseTimeframe(tf);
  if (!p) return sec;
  if (rule && (p.unit === "d" || p.unit === "w")) return sessionBucket(sec, p, rule);
  if (openByDay && p.unit !== "M" && p.unit !== "w" && p.unit !== "d") {
    const day = Math.floor(sec / 86_400);
    const open = openByDay.get(day) ?? openOffset;
    const size = p.n * UNIT_SECONDS[p.unit];
    const dayStart = day * 86_400 + open;
    const anchor = sec < dayStart ? dayStart - 86_400 : dayStart;
    return anchor + Math.floor((sec - anchor) / size) * size;
  }
  return bucketer([{ time: openOffset, open: 0, high: 0, low: 0, close: 0, volume: 0 }], p)(sec);
}

/**
 * Times of the next `count` bars after `times` (ascending), following the
 * instrument's own calendar: intraday bars repeat the recent days' bar
 * times-of-day on the weekdays that trade; days skip non-trading weekdays;
 * weeks and months step by the calendar. TradingView's time scale runs on
 * into the future this way.
 */
export function futureBarTimes(times: readonly number[], tf: string, count: number): number[] {
  const p = parseTimeframe(tf);
  const last = times[times.length - 1];
  if (!p || last == null || count <= 0) return [];
  const out: number[] = [];
  const recent = times.slice(-5000);
  const weekdays = new Set(recent.map((t) => new Date(t * 1000).getUTCDay()));
  if (weekdays.size === 0) for (let d = 0; d < 7; d++) weekdays.add(d);
  const trades = (dayStart: number) => weekdays.has(new Date(dayStart * 1000).getUTCDay());

  if (p.unit === "M") {
    const d = new Date(last * 1000);
    for (let i = 1; out.length < count; i++) out.push(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + i * p.n, 1) / 1000);
    return out;
  }
  if (p.unit === "w" || p.unit === "d") {
    const step = timeframeSeconds(tf);
    for (let t = last + step; out.length < count; t += step) {
      if (p.unit === "w" || trades(Math.floor(t / 86_400) * 86_400)) out.push(t);
    }
    return out;
  }
  // Intraday: project FULL sessions, not the partial last day. On a live
  // chart the most recent day is always partial (bars only up to now), so
  // taking its offsets projected the same few morning hours forever
  // (A-011). The template is the most recent day with the modal (usual
  // full-session) bar count; each weekday projects only the hours that
  // weekday actually trades — its own most recent full day's offsets —
  // so Sunday gets its 22:00/23:00 bars and nothing before the open, and
  // Friday stops at 21:00. A mask is shifted by the DST delta between its
  // source day and the most recent day (the session open moves ±1h at a
  // DST change — issue #18); the shift applies only for an exact ±3600 s
  // difference between first-bar offsets. (Limitation: a weekday whose
  // session open itself differs by exactly 1h from the most recent day's
  // open for a non-DST reason would be shifted too; no such instrument
  // is known. A Friday mask can also be off by one hour for the week
  // after a DST change, when its most recent full Friday is pre-change —
  // it self-heals as new full Fridays arrive.)
  const byDay = new Map<number, number[]>();
  for (const t of recent) {
    const day = Math.floor(t / 86_400);
    const list = byDay.get(day);
    if (list) list.push(t % 86_400);
    else byDay.set(day, [t % 86_400]);
  }
  const dayList = [...byDay.entries()].sort((a, b) => a[0] - b[0]);
  if (dayList.length === 0) return out;
  // Most common bar count (ties prefer the fuller day): the usual
  // full-session size. A partial day can only win this when the window
  // is too short to contain a full day, in which case the old behaviour
  // (project that day's offsets) is the best available.
  const modalCount = (days: number[][]): number => {
    const freq = new Map<number, number>();
    for (const l of days) freq.set(l.length, (freq.get(l.length) ?? 0) + 1);
    let best = 0;
    let bestFreq = 0;
    for (const [n, f] of freq) {
      if (f > bestFreq || (f === bestFreq && n > best)) [best, bestFreq] = [n, f];
    }
    return best;
  };
  const fullCount = modalCount(dayList.map(([, l]) => l));
  const templateDay = [...dayList].reverse().find(([, l]) => l.length === fullCount);
  if (!templateDay) return out;
  const templateOffsets = [...new Set(templateDay[1])].sort((a, b) => a - b);
  if (templateOffsets.length === 0) return out;
  // First-bar offset of the most recent day: the current side of any DST
  // change (the most recent day is always post-change).
  const currentOpen = dayList[dayList.length - 1]![1][0]!;
  const masks = new Map<number, number[]>();
  for (let w = 0; w < 7; w++) {
    const wdDays = dayList.filter(([d]) => new Date(d * 86_400 * 1000).getUTCDay() === w);
    if (wdDays.length === 0) continue;
    const wc = modalCount(wdDays.map(([, l]) => l));
    const src = [...wdDays].reverse().find(([, l]) => l.length === wc);
    if (!src) continue;
    let offs = [...new Set(src[1])].sort((a, b) => a - b);
    const delta = currentOpen - offs[0]!;
    if (delta === 3600 || delta === -3600) {
      offs = offs.map((o) => (((o + delta) % 86_400) + 86_400) % 86_400).sort((a, b) => a - b);
    }
    masks.set(w, offs);
  }
  for (let day = Math.floor(last / 86_400); out.length < count; day++) {
    const start = day * 86_400;
    if (!trades(start)) continue;
    const offsets = masks.get(new Date(start * 1000).getUTCDay()) ?? templateOffsets;
    for (const off of offsets) {
      const t = start + off;
      if (t > last && out.length < count) out.push(t);
    }
  }
  return out;
}

/**
 * Canonical timeframe string for an interval in seconds ("1h", "45m",
 * "1d", "1w"), or null when no valid timeframe has that length. Prefers
 * the largest unit that divides evenly, so 3600 is "1h" (not "60m") and
 * 604800 is "1w" (not "7d").
 */
export function secondsToTimeframe(sec: number): Timeframe | null {
  if (!Number.isSafeInteger(sec) || sec <= 0) return null;
  const units: [number, TimeframeUnit, number][] = [
    [604_800, "w", 104],
    [86_400, "d", 366],
    [3600, "h", 168],
    [60, "m", 1440],
  ];
  for (const [size, unit, limit] of units) {
    if (sec % size === 0) {
      const n = sec / size;
      if (n >= 1 && n <= limit) return `${n}${unit}` as Timeframe;
    }
  }
  return null;
}
