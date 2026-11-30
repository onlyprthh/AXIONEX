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
 */export function seasonalLines(bars: readonly DailyBarLike[]): SeasonalYear[] | null {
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

export type TechnicalVote = "buy" | "sell" | "neutral";

export interface TechnicalSignal {
  name: string;
  /** Display value, 4 significant digits — never a fabricated precision. */
  display: string;
  signal: TechnicalVote;
}

export type TechnicalRating = "Strong buy" | "Buy" | "Neutral" | "Sell" | "Strong sell";

export interface TechnicalSummary {
  rating: TechnicalRating;
  oscillators: { buy: number; sell: number; neutral: number };
  movingAverages: { buy: number; sell: number; neutral: number };
  signals: TechnicalSignal[];
}

function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev: number | null = null;
  for (const v of values) {
    prev = prev == null ? v : v * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function sma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / period;
}

function rsi(closes: number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d > 0) gain += d;
    else loss -= d;
  }
  const rs = loss === 0 ? Infinity : gain / loss;
  return 100 - 100 / (1 + rs);
}

const sig = (n: number): string => Number(n.toPrecision(4)).toString();

/**
 * Technicals summary from real daily bars — the same oscillators and
 * moving averages TradingView's Technicals gauge counts (RSI, MACD,
 * Stochastic, SMA 10/20/50/100/200), voted buy/sell/neutral and rolled
 * into TradingView's five-step rating. Null when the history is too
 * short to vote (under 35 closes) — the panel shows an honest empty
 * state instead of a guessed rating.
 */
export function technicalSummary(bars: readonly DailyBarLike[]): TechnicalSummary | null {
  const sorted = sortedBars(bars);
  const closes = sorted.map((b) => b.close).filter((c): c is number => c != null && Number.isFinite(c));
  if (closes.length < 35) return null;
  const last = closes[closes.length - 1]!;
  const signals: TechnicalSignal[] = [];
  const osc = { buy: 0, sell: 0, neutral: 0 };
  const ma = { buy: 0, sell: 0, neutral: 0 };
  const vote = (bucket: typeof osc, s: TechnicalVote) => {
    bucket[s]++;
  };

  const rsiValue = rsi(closes);
  if (rsiValue != null) {
    const s: TechnicalVote = rsiValue < 30 ? "buy" : rsiValue > 70 ? "sell" : "neutral";
    signals.push({ name: "RSI (14)", display: rsiValue.toFixed(1), signal: s });
    vote(osc, s);
  }
  const ema12 = ema(closes, 12);
  const ema26 = ema(closes, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]!);
  const signalLine = ema(macdLine.slice(26), 9);
  const macd = macdLine[macdLine.length - 1]!;
  const macdSignal = signalLine[signalLine.length - 1]!;
  const macdVote: TechnicalVote = macd > macdSignal ? "buy" : macd < macdSignal ? "sell" : "neutral";
  signals.push({ name: "MACD (12, 26, 9)", display: sig(macd), signal: macdVote });
  vote(osc, macdVote);

  const highs = sorted.map((b) => b.high).filter((v): v is number => v != null && Number.isFinite(v));
  const lows = sorted.map((b) => b.low).filter((v): v is number => v != null && Number.isFinite(v));
  if (highs.length >= 16 && lows.length >= 16 && highs.length === closes.length && lows.length === closes.length) {
    const windowHigh = Math.max(...highs.slice(-14));
    const windowLow = Math.min(...lows.slice(-14));
    const span = windowHigh - windowLow;
    if (span > 0) {
      const stoch = ((last - windowLow) / span) * 100;
      const s: TechnicalVote = stoch < 20 ? "buy" : stoch > 80 ? "sell" : "neutral";
      signals.push({ name: "Stochastic %K (14)", display: stoch.toFixed(1), signal: s });
      vote(osc, s);
    }
  }

  for (const period of [10, 20, 50, 100, 200]) {
    const avg = sma(closes, period);
    if (avg == null) continue;
    const s: TechnicalVote = last > avg ? "buy" : last < avg ? "sell" : "neutral";
    signals.push({ name: `SMA (${period})`, display: sig(avg), signal: s });
    vote(ma, s);
  }

  const total = osc.buy + osc.sell + osc.neutral + ma.buy + ma.sell + ma.neutral;
  if (total === 0 || signals.length === 0) return null;
  const buys = osc.buy + ma.buy;
  const sells = osc.sell + ma.sell;
  const score = (buys - sells) / total;
  const rating: TechnicalRating =
    score >= 0.6 ? "Strong buy" : score >= 0.2 ? "Buy" : score <= -0.6 ? "Strong sell" : score <= -0.2 ? "Sell" : "Neutral";
  return { rating, oscillators: osc, movingAverages: ma, signals };
}
