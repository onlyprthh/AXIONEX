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
 *
 * Two stability rules, matching technicalSummary in the same file:
 * the still-forming current daily bar is dropped (its close is live
 * price, so the 1W value wobbled intraday as the forming close moved),
 * and the window starts are anchored to the latest *complete* bar's
 * date (start of day, UTC) instead of wall-clock Date.now() — so the
 * reference close is the same all day instead of sliding with the
 * clock.
 */
export function performancePct(
  bars: readonly DailyBarLike[],
  nowMs = Date.now(),
): Record<PerfKey, number | null> {
  const sorted = sortedBars(bars);
  // Drop the still-forming current daily bar: its period ends at bar
  // time + 24h, and until then it is live price, not a completed daily
  // close. A bar stamped exactly at a period boundary (time + 24h ===
  // now) is complete and kept.
  const complete =
    sorted.length > 0 && sorted[sorted.length - 1]!.time + DAY_MS > nowMs ? sorted.slice(0, -1) : sorted;
  const latest = complete.length ? complete[complete.length - 1]!.close : null;
  const out = { "1W": null, "1M": null, "3M": null, "6M": null, YTD: null, "1Y": null } as Record<
    PerfKey,
    number | null
  >;
  if (latest == null || !Number.isFinite(latest) || latest === 0) return out;
  // Anchor: start of day (UTC) of the latest complete bar's date.
  const latestDate = new Date(complete[complete.length - 1]!.time);
  const anchor = Date.UTC(latestDate.getUTCFullYear(), latestDate.getUTCMonth(), latestDate.getUTCDate());
  const days: Record<Exclude<PerfKey, "YTD">, number> = { "1W": 7, "1M": 30, "3M": 90, "6M": 180, "1Y": 365 };
  for (const [key, d] of Object.entries(days) as [Exclude<PerfKey, "YTD">, number][]) {
    const ref = closeAtOrBefore(complete, anchor - d * DAY_MS);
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
    // UTC year boundaries: daily bars are UTC dates, so a local-time
    // year start would shift every point by the viewer's UTC offset
    // (e.g. +5:30 in IST moves Jan 1 to x ≈ +0.0006 instead of 0).
    const year = date.getUTCFullYear();
    const startOfYear = Date.UTC(year, 0, 1);
    const startOfNext = Date.UTC(year + 1, 0, 1);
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

// ── TradingView's own Technicals breakdown (26 signals) ───────────────────
// Source: TradingView's "Technical Ratings" indicator
// (tradingview.com/script/Jdw7wW2g-Technical-Ratings/) and the live
// Technicals pages — 11 oscillators + 15 moving averages. Every vote rule
// below is the one that indicator uses (go-tradingview-ta documents the
// same rules); the two live pages checked (OTC:CBYDF, NYSE:SGHC) agree
// with the rating formula: per-group score = (buy − sell) / (buy + sell
// + neutral), summary = 0.5 × oscillator score + 0.5 × MA score,
// thresholds >0.5 Strong buy, >0.1 Buy, [−0.1, 0.1] Neutral, <−0.1 Sell,
// <−0.5 Strong sell. A signal that cannot be computed from the bars is
// skipped (na) and never counted — like TV's array.avg ignoring na.
// One rule is deliberately NOT the script's: the Ultimate Oscillator
// votes buy iff UO > 70 / sell iff UO < 30 in the script, which
// contradicts the conventional reading (and the live pages) — it is
// left as buy iff UO < 30 / sell iff UO > 70 until a live-TV check
// settles it (see the fix report, 1 Dec 2026).

/** EMA series, seeded with the first value (like the old ema helper). */
function emaSeries(values: number[], period: number): (number | null)[] {
  const k = 2 / (period + 1);
  const out: (number | null)[] = [];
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

/** SMA of a series that may contain nulls — null if any window value is null. */
function smaOfNullable(series: readonly (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < series.length; i++) {
    const w = series.slice(Math.max(0, i - period + 1), i + 1);
    out.push(w.length < period || w.some((v) => v == null) ? null : w.reduce<number>((a, b) => a + b!, 0) / period);
  }
  return out;
}

function wmaSeries(values: number[], period: number): (number | null)[] {
  const wsum = (period * (period + 1)) / 2;
  const out: (number | null)[] = [];
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      out.push(null);
      continue;
    }
    let sum = 0;
    for (let j = 0; j < period; j++) sum += values[i - period + 1 + j]! * (j + 1);
    out.push(sum / wsum);
  }
  return out;
}

function wmaOfNullable(series: readonly (number | null)[], period: number): (number | null)[] {
  const wsum = (period * (period + 1)) / 2;
  const out: (number | null)[] = [];
  for (let i = 0; i < series.length; i++) {
    const w = series.slice(Math.max(0, i - period + 1), i + 1);
    if (w.length < period || w.some((v) => v == null)) {
      out.push(null);
      continue;
    }
    let sum = 0;
    for (let j = 0; j < period; j++) sum += w[j]! * (j + 1);
    out.push(sum / wsum);
  }
  return out;
}

/** Wilder's RSI series (TV's RSI is Wilder-smoothed, not a simple average). */
function rsiSeries(closes: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d > 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const val = () => (avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss));
  out[period] = val();
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = val();
  }
  return out;
}

function stochSeries(
  highs: number[],
  lows: number[],
  closes: number[],
  kPeriod = 14,
  dPeriod = 3,
): { k: (number | null)[]; d: (number | null)[] } {
  // The script smooths %K itself: kStoch = sma(ta.stoch(...), 3) and
  // dStoch = sma(kStoch, 3) — the displayed %K is the SMA3-smoothed
  // value, not the raw stochastic. (The raw %K used to be displayed
  // and voted on, which pinned the wrong value.)
  const rawK: (number | null)[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < kPeriod - 1) {
      rawK.push(null);
      continue;
    }
    const hh = Math.max(...highs.slice(i - kPeriod + 1, i + 1));
    const ll = Math.min(...lows.slice(i - kPeriod + 1, i + 1));
    rawK.push(hh === ll ? null : (100 * (closes[i]! - ll)) / (hh - ll));
  }
  const k = smaOfNullable(rawK, dPeriod);
  return { k, d: smaOfNullable(k, dPeriod) };
}

function cciSeries(highs: number[], lows: number[], closes: number[], period = 20): (number | null)[] {
  const tp = closes.map((c, i) => (highs[i]! + lows[i]! + c) / 3);
  return tp.map((_, i) => {
    if (i < period - 1) return null;
    const w = tp.slice(i - period + 1, i + 1);
    const mean = w.reduce((a, b) => a + b, 0) / period;
    const md = w.reduce((a, b) => a + Math.abs(b - mean), 0) / period;
    return md === 0 ? null : (tp[i]! - mean) / (0.015 * md);
  });
}

/** Wilder's RMA (used by ADX): seeded with the SMA of the first `period` values. */
function rmaSeries(values: readonly (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let prev: number | null = null;
  let seen = 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (prev == null) {
      sum += v;
      seen++;
      if (seen === period) {
        prev = sum / period;
        out[i] = prev;
      }
      continue;
    }
    prev = prev + (v - prev) / period;
    out[i] = prev;
  }
  return out;
}

function adxSeries(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 14,
): { adx: (number | null)[]; plusDi: (number | null)[]; minusDi: (number | null)[] } {
  const n = closes.length;
  const tr: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      tr.push(highs[0]! - lows[0]!);
      plusDm.push(0);
      minusDm.push(0);
      continue;
    }
    const up = highs[i]! - highs[i - 1]!;
    const down = lows[i - 1]! - lows[i]!;
    tr.push(
      Math.max(highs[i]! - lows[i]!, Math.abs(highs[i]! - closes[i - 1]!), Math.abs(lows[i]! - closes[i - 1]!)),
    );
    plusDm.push(up > down && up > 0 ? up : 0);
    minusDm.push(down > up && down > 0 ? down : 0);
  }
  const trS = rmaSeries(tr, period);
  const plusS = rmaSeries(plusDm, period);
  const minusS = rmaSeries(minusDm, period);
  const plusDi: (number | null)[] = trS.map((t, i) => (t == null || t === 0 ? null : (100 * plusS[i]!) / t));
  const minusDi: (number | null)[] = trS.map((t, i) => (t == null || t === 0 ? null : (100 * minusS[i]!) / t));
  const dx: (number | null)[] = plusDi.map((p, i) => {
    const m = minusDi[i];
    if (p == null || m == null || p + m === 0) return null;
    return (100 * Math.abs(p - m)) / (p + m);
  });
  return { adx: rmaSeries(dx, period), plusDi, minusDi };
}

function smaSeriesOf(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      out.push(null);
      continue;
    }
    let sum = 0;
    for (let j = 0; j < period; j++) sum += values[i - j]!;
    out.push(sum / period);
  }
  return out;
}

function aoSeries(highs: number[], lows: number[]): (number | null)[] {
  const med = highs.map((h, i) => (h + lows[i]!) / 2);
  const s5 = smaSeriesOf(med, 5);
  const s34 = smaSeriesOf(med, 34);
  return med.map((_, i) => (s5[i] == null || s34[i] == null ? null : s5[i]! - s34[i]!));
}

function momentumSeries(closes: number[], period = 10): (number | null)[] {
  return closes.map((c, i) => (i < period ? null : c - closes[i - period]!));
}

function macdSeries(closes: number[]): { macd: (number | null)[]; signal: (number | null)[] } {
  const e12 = emaSeries(closes, 12);
  const e26 = emaSeries(closes, 26);
  const macd: (number | null)[] = e12.map((v, i) => (v == null || e26[i] == null ? null : v - e26[i]!));
  const signal = emaSeries(macd.map((v) => v ?? 0), 9);
  return { macd, signal };
}

function stochRsiSeries(closes: number[]): { k: (number | null)[]; d: (number | null)[] } {
  // The script's StochRSI(): K = sma(ta.stoch(rsi, rsi, rsi, 14), 3),
  // D = sma(K, 3) — %K is itself SMA3-smoothed, so the displayed K is
  // the smoothed value and D is the SMA3 of that. (The raw Stoch RSI
  // used to be displayed as K, which pinned the wrong value.)
  const rsi = rsiSeries(closes, 14);
  const rawK: (number | null)[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < 13) {
      rawK.push(null);
      continue;
    }
    const w = rsi.slice(i - 13, i + 1);
    if (w.some((v) => v == null)) {
      rawK.push(null);
      continue;
    }
    const nums = w as number[];
    const mn = Math.min(...nums);
    const mx = Math.max(...nums);
    rawK.push(mx === mn ? null : (100 * (rsi[i]! - mn)) / (mx - mn));
  }
  const k = smaOfNullable(rawK, 3);
  return { k, d: smaOfNullable(k, 3) };
}

function williamsSeries(highs: number[], lows: number[], closes: number[], period = 14): (number | null)[] {
  return closes.map((c, i) => {
    if (i < period - 1) return null;
    const hh = Math.max(...highs.slice(i - period + 1, i + 1));
    const ll = Math.min(...lows.slice(i - period + 1, i + 1));
    return hh === ll ? null : (-100 * (hh - c)) / (hh - ll);
  });
}

function bullBearSeries(
  highs: number[],
  lows: number[],
  closes: number[],
): { bull: (number | null)[]; bear: (number | null)[] } {
  const e13 = emaSeries(closes, 13);
  return {
    bull: highs.map((h, i) => (e13[i] == null ? null : h - e13[i]!)),
    bear: lows.map((l, i) => (e13[i] == null ? null : l - e13[i]!)),
  };
}

function uoSeries(highs: number[], lows: number[], closes: number[]): (number | null)[] {
  const bp: number[] = [];
  const tr: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    bp.push(closes[i]! - lows[i]!);
    tr.push(
      i === 0
        ? highs[0]! - lows[0]!
        : Math.max(highs[i]! - lows[i]!, Math.abs(highs[i]! - closes[i - 1]!), Math.abs(lows[i]! - closes[i - 1]!)),
    );
  }
  const avg = (values: number[], period: number, i: number): number | null => {
    if (i < period - 1) return null;
    let s = 0;
    for (let j = 0; j < period; j++) s += values[i - j]!;
    return s / period;
  };
  return closes.map((_, i) => {
    if (i < 27) return null;
    const a7 = avg(bp, 7, i)! / avg(tr, 7, i)!;
    const a14 = avg(bp, 14, i)! / avg(tr, 14, i)!;
    const a28 = avg(bp, 28, i)! / avg(tr, 28, i)!;
    return (100 * (4 * a7 + 2 * a14 + a28)) / 7;
  });
}

function ichimokuBase(highs: number[], lows: number[], period = 26): number | null {
  if (highs.length < period) return null;
  return (Math.max(...highs.slice(-period)) + Math.min(...lows.slice(-period))) / 2;
}

function vwma(closes: number[], volumes: readonly (number | null)[], period = 20): number | null {
  if (closes.length < period) return null;
  let pv = 0;
  let v = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const vol = volumes[i];
    if (vol == null || !Number.isFinite(vol)) return null;
    pv += closes[i]! * vol;
    v += vol;
  }
  return v === 0 ? null : pv / v;
}

function hullMA(closes: number[], period = 9): number | null {
  const half = Math.trunc(period / 2);
  const wHalf = wmaSeries(closes, half);
  const wFull = wmaSeries(closes, period);
  const raw: (number | null)[] = closes.map((_, i) =>
    wHalf[i] == null || wFull[i] == null ? null : 2 * wHalf[i]! - wFull[i]!,
  );
  const hull = wmaOfNullable(raw, Math.trunc(Math.sqrt(period)));
  return hull[hull.length - 1] ?? null;
}

/** Last two non-null values of a series: [previous, last]. */
function lastTwo(series: readonly (number | null)[]): [number | null, number | null] {
  let last: number | null = null;
  let prev: number | null = null;
  for (const v of series) {
    if (v == null) continue;
    prev = last;
    last = v;
  }
  return [prev, last];
}

const sig = (n: number): string => Number(n.toPrecision(4)).toString();

/**
 * Technicals summary from real daily bars — TradingView's full 26-signal
 * breakdown (11 oscillators + 15 moving averages), voted with TV's own
 * rules and rolled into TV's five-step rating via the group-weighted
 * formula (0.5 × oscillator score + 0.5 × MA score). Null when the
 * history is too short to vote (under 35 closes) — the panel shows an
 * honest empty state instead of a guessed rating.
 *
 * The trailing bar is dropped when its 24h period has not ended yet:
 * the relay returns the still-forming current daily bar as the last
 * bar, and its close/high/low move with live price, so the votes it
 * drives are unstable — on 1 Dec 2026 the live card read "Sell"
 * (oscillators 3 buy · 3 sell · 5 neutral) and the same computation
 * re-run 5 minutes later read 4 buy · 3 sell · 4 neutral, while the
 * forming bar's volume was 876 against ~100–140k for a full day.
 * TradingView's daily Technicals are computed from completed daily
 * bars: dropping the forming bar reproduces TV's "Strong sell" rating
 * on the same live bars. The oscillator SPLIT is symbol-dependent —
 * the card computes from the app's own symbol id (FX:EURUSD), whose
 * daily OHLC differ slightly from the OANDA:EURUSD variant the first
 * re-run used (1 buy · 3 sell · 7 neutral there). On FX:EURUSD bars
 * the same computation reads 1 buy · 4 sell · 6 neutral: the only
 * differing vote is Awesome Oscillator, a knife-edge local-peak test
 * (OANDA aoLast −0.0164361 vs ao1 −0.0164429 → neutral; FX aoLast
 * −0.0164333 vs ao1 −0.0164168 → sell — a ~1e-5 difference in the
 * median-price SMAs). The rating — what TradingView shows — is
 * "Strong sell" either way.
 */
export function technicalSummary(bars: readonly DailyBarLike[], nowMs = Date.now()): TechnicalSummary | null {
  const sorted = sortedBars(bars);
  // Aligned OHLCV — a bar only counts when open/high/low/close are all
  // finite, so every signal reads the same bars (the relay returns full
  // OHLCV; a bar missing a leg is dropped, never patched with a guess).
  const aligned = sorted.filter((b) =>
    [b.open, b.high, b.low, b.close].every((v) => v != null && Number.isFinite(v)),
  );
  // Drop the still-forming current daily bar (see above): its period
  // ends at bar time + 24h, and until then it is live price, not a
  // completed daily close. A bar stamped exactly at a period boundary
  // (time + 24h === now) is complete and kept.
  const complete = aligned.length > 0 && aligned[aligned.length - 1]!.time + DAY_MS > nowMs
    ? aligned.slice(0, -1)
    : aligned;
  const closes = complete.map((b) => b.close!);
  if (closes.length < 35) return null;
  const highs = complete.map((b) => b.high!);
  const lows = complete.map((b) => b.low!);
  const volumes = complete.map((b) => b.volume ?? null);
  const last = closes[closes.length - 1]!;
  // The script's trend filter for the Stochastic RSI and Bull Bear
  // votes: PriceAvg = ta.ema(close, 50); UpTrend = close > PriceAvg;
  // DownTrend = close < PriceAvg.
  const ema50 = emaSeries(closes, 50);
  const ema50Last = ema50[ema50.length - 1] ?? null;
  const upTrend = ema50Last != null && last > ema50Last;
  const downTrend = ema50Last != null && last < ema50Last;
  const signals: TechnicalSignal[] = [];
  const osc = { buy: 0, sell: 0, neutral: 0 };
  const ma = { buy: 0, sell: 0, neutral: 0 };
  const add = (bucket: typeof osc, name: string, display: string, signal: TechnicalVote): void => {
    signals.push({ name, display, signal });
    bucket[signal]++;
  };

  // ── Oscillators (11) ──────────────────────────────────────────────────
  const rsi = rsiSeries(closes, 14);
  const [rsi1, rsiLast] = lastTwo(rsi);
  if (rsiLast != null) {
    const s: TechnicalVote =
      rsiLast < 30 && rsi1 != null && rsi1 < rsiLast
        ? "buy"
        : rsiLast > 70 && rsi1 != null && rsi1 > rsiLast
          ? "sell"
          : "neutral";
    add(osc, "RSI (14)", rsiLast.toFixed(1), s);
  }

  const stoch = stochSeries(highs, lows, closes, 14, 3);
  const [k1, k] = lastTwo(stoch.k);
  const [d1, d] = lastTwo(stoch.d);
  if (k != null && d != null) {
    const s: TechnicalVote =
      k < 20 && d < 20 && k > d && k1 != null && d1 != null && k1 < d1
        ? "buy"
        : k > 80 && d > 80 && k < d && k1 != null && d1 != null && k1 > d1
          ? "sell"
          : "neutral";
    add(osc, "Stochastic %K (14, 3, 3)", k.toFixed(1), s);
  }

  const cci = cciSeries(highs, lows, closes, 20);
  const [cci1, cciLast] = lastTwo(cci);
  if (cciLast != null) {
    const s: TechnicalVote =
      cciLast < -100 && cci1 != null && cciLast > cci1
        ? "buy"
        : cciLast > 100 && cci1 != null && cciLast < cci1
          ? "sell"
          : "neutral";
    add(osc, "Commodity Channel Index (20)", sig(cciLast), s);
  }

  const adx = adxSeries(highs, lows, closes, 14);
  const [, adxLast] = lastTwo(adx.adx);
  const [plusDi1, plusDi] = lastTwo(adx.plusDi);
  const [minusDi1, minusDi] = lastTwo(adx.minusDi);
  if (adxLast != null && plusDi != null && minusDi != null) {
    const s: TechnicalVote =
      adxLast > 20 && plusDi1 != null && minusDi1 != null && plusDi1 < minusDi1 && plusDi > minusDi
        ? "buy"
        : adxLast > 20 && plusDi1 != null && minusDi1 != null && plusDi1 > minusDi1 && plusDi < minusDi
          ? "sell"
          : "neutral";
    add(osc, "Average Directional Index (14)", adxLast.toFixed(1), s);
  }

  const ao = aoSeries(highs, lows);
  const aoVals = ao.filter((v): v is number => v != null);
  const aoLast = aoVals[aoVals.length - 1];
  const ao1 = aoVals[aoVals.length - 2];
  const ao2 = aoVals[aoVals.length - 3];
  if (aoLast != null) {
    const s: TechnicalVote =
      (aoLast > 0 && ao1 != null && ao1 < 0) ||
      (aoLast > 0 && ao1 != null && ao2 != null && ao1 > 0 && aoLast > ao1 && ao2 > ao1)
        ? "buy"
        : (aoLast < 0 && ao1 != null && ao1 > 0) ||
            (aoLast < 0 && ao1 != null && ao2 != null && ao1 < 0 && aoLast < ao1 && ao2 < ao1)
          ? "sell"
          : "neutral";
    add(osc, "Awesome Oscillator", sig(aoLast), s);
  }

  const mom = momentumSeries(closes, 10);
  const [mom1, momLast] = lastTwo(mom);
  if (momLast != null) {
    const s: TechnicalVote =
      mom1 != null && momLast > mom1 ? "buy" : mom1 != null && momLast < mom1 ? "sell" : "neutral";
    add(osc, "Momentum (10)", sig(momLast), s);
  }

  const macd = macdSeries(closes);
  const [, macdLast] = lastTwo(macd.macd);
  const [, macdSig] = lastTwo(macd.signal);
  if (macdLast != null && macdSig != null) {
    const s: TechnicalVote = macdLast > macdSig ? "buy" : macdLast < macdSig ? "sell" : "neutral";
    add(osc, "MACD Level (12, 26)", sig(macdLast), s);
  }

  const stochRsi = stochRsiSeries(closes);
  const [srk1, srk] = lastTwo(stochRsi.k);
  const [srd1, srd] = lastTwo(stochRsi.d);
  if (srk != null && srd != null) {
    // The script's rule, verbatim: buy only in a downtrend with both
    // lines oversold and K crossing up through D; sell only in an
    // uptrend with both lines overbought and K crossing down through D.
    const s: TechnicalVote =
      downTrend && srk < 20 && srd < 20 && srk > srd && srk1 != null && srd1 != null && srk1 < srd1
        ? "buy"
        : upTrend && srk > 80 && srd > 80 && srk < srd && srk1 != null && srd1 != null && srk1 > srd1
          ? "sell"
          : "neutral";
    add(osc, "Stochastic RSI Fast (3, 3, 14, 14)", srk.toFixed(1), s);
  }

  const wr = williamsSeries(highs, lows, closes, 14);
  const [wr1, wrLast] = lastTwo(wr);
  if (wrLast != null) {
    // The script's rule, verbatim: WR < −80 and rising buys, WR > −20
    // and falling sells — the WR[1] direction condition, not the level
    // alone (a flat −85 used to vote buy forever).
    const s: TechnicalVote =
      wrLast < -80 && wr1 != null && wrLast > wr1
        ? "buy"
        : wrLast > -20 && wr1 != null && wrLast < wr1
          ? "sell"
          : "neutral";
    add(osc, "Williams Percent Range (14)", wrLast.toFixed(1), s);
  }

  const bb = bullBearSeries(highs, lows, closes);
  const [bull1, bull] = lastTwo(bb.bull);
  const [bear1, bear] = lastTwo(bb.bear);
  if (bull != null && bear != null) {
    // The script's rule, verbatim (BullPower = high − EMA13,
    // BearPower = low − EMA13): buy only in an uptrend while bear
    // power is negative and rising; sell only in a downtrend while
    // bull power is positive and falling. This replaces the old
    // both-signs rule, which voted sell whenever both powers were
    // negative — the wrong behaviour the old fixture pinned.
    const s: TechnicalVote =
      upTrend && bear < 0 && bear1 != null && bear > bear1
        ? "buy"
        : downTrend && bull > 0 && bull1 != null && bull < bull1
          ? "sell"
          : "neutral";
    add(osc, "Bull Bear Power", sig(bull + bear), s);
  }

  const uo = uoSeries(highs, lows, closes);
  const [, uoLast] = lastTwo(uo);
  if (uoLast != null) {
    // Deliberately NOT the script's rule: the script votes buy iff
    // UO > 70 / sell iff UO < 30, which contradicts the conventional
    // reading (oversold < 30 buys, overbought > 70 sells) — left as-is
    // until a live-TV check settles which one the Technicals gauge uses.
    const s: TechnicalVote = uoLast < 30 ? "buy" : uoLast > 70 ? "sell" : "neutral";
    add(osc, "Ultimate Oscillator (7, 14, 28)", uoLast.toFixed(1), s);
  }

  // ── Moving averages (15) ──────────────────────────────────────────────
  const maVote = (value: number | null, name: string): void => {
    if (value == null) return;
    const s: TechnicalVote = value < last ? "buy" : value > last ? "sell" : "neutral";
    add(ma, name, sig(value), s);
  };
  for (const period of [10, 20, 30, 50, 100, 200]) {
    const e = emaSeries(closes, period);
    maVote(e[e.length - 1] ?? null, `Exponential Moving Average (${period})`);
    maVote(sma(closes, period), `Simple Moving Average (${period})`);
  }
  maVote(ichimokuBase(highs, lows, 26), "Ichimoku Base Line (9, 26, 52, 26)");
  maVote(vwma(closes, volumes, 20), "Volume Weighted Moving Average (20)");
  maVote(hullMA(closes, 9), "Hull Moving Average (9)");

  const total = osc.buy + osc.sell + osc.neutral + ma.buy + ma.sell + ma.neutral;
  if (total === 0 || signals.length === 0) return null;
  // TradingView's rating: per-group score, then the 50/50 summary.
  const oscTotal = osc.buy + osc.sell + osc.neutral;
  const maTotal = ma.buy + ma.sell + ma.neutral;
  const oscScore = oscTotal === 0 ? 0 : (osc.buy - osc.sell) / oscTotal;
  const maScore = maTotal === 0 ? 0 : (ma.buy - ma.sell) / maTotal;
  const score = (oscScore + maScore) / 2;
  const rating: TechnicalRating =
    score > 0.5 ? "Strong buy" : score > 0.1 ? "Buy" : score < -0.5 ? "Strong sell" : score < -0.1 ? "Sell" : "Neutral";
  return { rating, oscillators: osc, movingAverages: ma, signals };
}
