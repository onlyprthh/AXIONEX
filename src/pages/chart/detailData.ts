/**
 * Pure computations for the symbol-detail panel, all from real daily
 * history bars (the relay's /history, timeframe 1d). No number here is
 * invented or estimated: every result is either computed from the bars
 * the relay returned or null, and the panel shows an honest empty state
 * for null.
 *
 * Bars are `{ time, close, high, low, volume }` in any order; the helpers
 * sort ascending first. TIME UNITS: the app's Candle.time is Unix
 * SECONDS (tvRelayAdapter: "A relay bar is already in the app's candle
 * shape (time in seconds)"), while these helpers work in milliseconds —
 * every entry point normalises seconds → ms at the boundary (bars
 * already in ms pass through untouched). Without that, every bar looks
 * like it is from 1970: performance collapses to 0.00% for every window
 * (the reference close is the latest close), the 52-week window is empty
 * and seasonals see a single year.
 */

export interface DailyBarLike {
  time: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
}

export type PerfKey = "1W" | "1M" | "3M" | "6M" | "YTD" | "1Y";

export const PERF_WINDOWS: { key: PerfKey; label: string }[] = [
  { key: "1W", label: "1W" },
  { key: "1M", label: "1M" },
  { key: "3M", label: "3M" },
  { key: "6M", label: "6M" },
  { key: "YTD", label: "YTD" },
  { key: "1Y", label: "1Y" },
];

const DAY_MS = 86_400_000;

/** Normalise one bar's time to ms: seconds (< 1e12) are ×1000, ms pass through. */
function toMsBar(bar: DailyBarLike): DailyBarLike {
  return bar.time < 1e12 ? { ...bar, time: bar.time * 1000 } : bar;
}

function sortedBars(bars: readonly DailyBarLike[]): DailyBarLike[] {
  return [...bars].map(toMsBar).sort((a, b) => a.time - b.time);
}

/** The last close at or before `atMs`, or null when no bar qualifies. */
function closeAtOrBefore(bars: readonly DailyBarLike[], atMs: number): number | null {
  let ref: number | null = null;
  for (const bar of bars) {
    if (bar.time <= atMs && bar.close != null && Number.isFinite(bar.close)) ref = bar.close;
    else if (bar.time > atMs) break;
  }
  return ref;
}

/**
 * Performance % per window, from real daily closes: (latest close /
 * reference close − 1) × 100. The reference is the last close at or
 * before the window start (7/30/90/180/365 days ago, or the last close
 * of the previous calendar year for YTD). Null per window when the
 * history does not reach that far back.
 */
export function performancePct(
  bars: readonly DailyBarLike[],
  nowMs = Date.now(),
): Record<PerfKey, number | null> {
  const sorted = sortedBars(bars);
  const latest = sorted.length ? sorted[sorted.length - 1]!.close : null;
  const out = { "1W": null, "1M": null, "3M": null, "6M": null, YTD: null, "1Y": null } as Record<
    PerfKey,
    number | null
  >;
  if (latest == null || !Number.isFinite(latest) || latest === 0) return out;
  const days: Record<Exclude<PerfKey, "YTD">, number> = { "1W": 7, "1M": 30, "3M": 90, "6M": 180, "1Y": 365 };
  for (const [key, d] of Object.entries(days) as [Exclude<PerfKey, "YTD">, number][]) {
    const ref = closeAtOrBefore(sorted, nowMs - d * DAY_MS);
    out[key] = ref != null && ref !== 0 ? ((latest - ref) / ref) * 100 : null;
  }
  const yearStart = new Date(nowMs);
  yearStart.setMonth(0, 1);
  yearStart.setHours(0, 0, 0, 0);
  const ytdRef = closeAtOrBefore(sorted, yearStart.getTime() - 1);
  out.YTD = ytdRef != null && ytdRef !== 0 ? ((latest - ytdRef) / ytdRef) * 100 : null;
  return out;
}

/**
 * The 52-week range: the highest high and lowest low over the last 365
 * days of daily bars. Null when no bar in the window carries a high/low.
 */
export function fiftyTwoWeekRange(
  bars: readonly DailyBarLike[],
  nowMs = Date.now(),
): { low: number; high: number } | null {
  const from = nowMs - 365 * DAY_MS;
  let low = Infinity;
  let high = -Infinity;
  for (const bar of bars.map(toMsBar)) {
    if (bar.time < from) continue;
    if (bar.low != null && Number.isFinite(bar.low)) low = Math.min(low, bar.low);
    if (bar.high != null && Number.isFinite(bar.high)) high = Math.max(high, bar.high);
  }
  return Number.isFinite(low) && Number.isFinite(high) ? { low, high } : null;
}

/**
 * Average daily volume over the last 30 bars that carry a volume
 * (TradingView's "Avg. volume (30D)"). Null when no bar carries volume
 * — the panel shows N/A, never 0.
 */
export function averageVolume30d(bars: readonly DailyBarLike[]): number | null {
  const sorted = sortedBars(bars);
  const vols = sorted
    .slice(-30)
    .map((b) => b.volume)
    .filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
  if (!vols.length) return null;
  return vols.reduce((a, b) => a + b, 0) / vols.length;
}

export interface SeasonalYear {
  year: number;
  /** Points along the year, x = day-of-year fraction (0 = Jan 1, 1 = Dec 31), y = close. */
  points: { x: number; y: number }[];
}

/**
 * Seasonals: one close-per-day line per calendar year, for the last 3
 * years present in the history. A year needs at least 20 daily closes
 * to draw a line; fewer than 2 drawable years means no chart (the
 * panel shows an empty state instead of a fake line).
 */
export function seasonalLines(bars: readonly DailyBarLike[]): SeasonalYear[] | null {
  const byYear = new Map<number, { x: number; y: number }[]>();
  for (const bar of bars.map(toMsBar)) {
    if (bar.close == null || !Number.isFinite(bar.close)) continue;
    const date = new Date(bar.time);
    const year = date.getFullYear();
    const startOfYear = new Date(year, 0, 1).getTime();
    const startOfNext = new Date(year + 1, 0, 1).getTime();
    const x = (bar.time - startOfYear) / (startOfNext - startOfYear);
    const points = byYear.get(year) ?? [];
    points.push({ x, y: bar.close });
    byYear.set(year, points);
  }
  const years = [...byYear.entries()]
    .filter(([, points]) => points.length >= 20)
    .sort(([a], [b]) => a - b)
    .slice(-3)
    .map(([year, points]) => ({ year, points: points.sort((a, b) => a.x - b.x) }));
  return years.length >= 2 ? years : null;
}
