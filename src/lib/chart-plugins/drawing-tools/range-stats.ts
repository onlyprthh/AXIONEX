import { tvTimeSpan } from "../../chart-time.ts";
import { tvVolume } from "./measure";

/**
 * Shared Date / Price Range label math (drawings-recon 03 §5d): one
 * tested helper for the `daterange` / `pricerange` / `datepricerange`
 * drawings, replacing the inline math in measuretools.ts.
 *
 * Honesty rules:
 * - Bar count is the interval count (`bars in range − 1`), the same
 *   convention as the crosshair measure — whether TradingView counts
 *   inclusive bars is a held live-TV question (plan 03 §8.5), so the
 *   count is NOT silently changed here; it is pinned by tests.
 * - Count and span are never negative: a right-to-left drag reports the
 *   same magnitudes as a left-to-right one (the price line already
 *   carries the direction).
 * - A first anchor price of 0 shows "—" for the percentage, never
 *   "Infinity%" / "NaN%".
 * - Ticks use U+2212 and thousands grouping, like the crosshair measure.
 * - Volume is one formatter (`tvVolume`, TradingView's VolumeFormatter).
 *   Bars with no volume never count as 0: a mixed range is labelled
 *   "Partial volume · n/m bars"; a range whose bars carry no volume data
 *   at all shows "Vol N/A" (never a bare "Vol 0" and never a silent
 *   omission — the owner requires unavailable volume to read N/A).
 *   Bars that explicitly report volume 0 still show no Vol line at all
 *   (a genuine zero is not "unavailable", and "Vol 0" is never printed).
 *   A range reaching past the loaded bars is labelled
 *   "Partial history · loaded bars only" — never a bare total.
 */

export interface RangeBar {
  time: number;
  volume?: number;
}

/** Row visibility for the range label: TV's 6-row Stats checklist
 * (Price range, Percent change, Change in pips, Bars range, Date/time
 * range, Volume). A missing key is ON; a missing object is all-on.
 * (Live-TV settings test, 29 Nov 2026.) */
export type RangeStatsFields = {
  price?: boolean;
  pct?: boolean;
  pips?: boolean;
  bars?: boolean;
  datetime?: boolean;
  volume?: boolean;
};

/** Resolve the checklist a range drawing actually uses. A drawing saved
 * before the checklist keeps the two legacy toggles instead: the
 * checklist wins when present, and the legacy toggles are the fallback
 * when it is absent (rangeShowStats === false turns every row off,
 * rangeShowVolume === false turns the Volume row off), so saved drawings
 * keep rendering exactly as before. */
export function resolveRangeStatsFields(d: {
  statsFields?: RangeStatsFields;
  rangeShowStats?: boolean;
  rangeShowVolume?: boolean;
}): RangeStatsFields {
  if (d.statsFields) return d.statsFields;
  if (d.rangeShowStats === false) return { price: false, pct: false, pips: false, bars: false, datetime: false, volume: false };
  if (d.rangeShowVolume === false) return { volume: false };
  return {};
}

export interface RangeStatsInput {
  prices: readonly [number, number];
  times: readonly [number, number];
  /** All loaded bars (the helper filters to the range itself). */
  bars: readonly RangeBar[];
  tickSize: number;
  priceFormat: (p: number) => string;
  /** Bar step in seconds; derived from the loaded bars when omitted. */
  intervalSec?: number;
  showPrice: boolean;
  showTime: boolean;
  /** Checklist gating: rows a user unchecked are hidden from `lines`.
   * Omitted = all rows on (the pre-checklist behaviour). */
  fields?: RangeStatsFields;
}

export interface RangeStats {
  lines: string[];
  /** Intervals between bars in range (held: see module header). */
  barCount: number;
  spanSeconds: number;
  span: string;
  dp: number;
  /** Null when the first price is 0 (percentage undefined). */
  pct: number | null;
  ticks: number;
  volume: number;
  volumeBars: number;
  volumeMissingBars: number;
  partialVolume: boolean;
  partialHistory: boolean;
  expectedBars: number | null;
  inRangeBars: number;
}

const minus = (s: string) => s.replace(/^-/, "−");

function barStep(bars: readonly RangeBar[]): number {
  for (let i = 1; i < Math.min(bars.length, 8); i++) {
    const step = bars[i]!.time - bars[i - 1]!.time;
    if (step > 0) return step;
  }
  return 0;
}

export function rangeStats(input: RangeStatsInput): RangeStats {
  const [p0, p1] = input.prices;
  const [t0, t1] = input.times;
  const lo = Math.min(t0, t1);
  const hi = Math.max(t0, t1);
  const inRange = input.bars.filter((b) => b.time >= lo && b.time <= hi);
  const dp = p1 - p0;
  const pct = p0 === 0 ? null : (100 * dp) / Math.abs(p0);
  const ticks = input.tickSize > 0 ? Math.round(dp / input.tickSize) : 0;
  const spanSeconds = Math.abs(t1 - t0);
  const span = tvTimeSpan(spanSeconds);
  const barCount = Math.max(0, inRange.length - 1);

  let volume = 0;
  let volumeBars = 0;
  let volumeMissingBars = 0;
  for (const b of inRange) {
    if (typeof b.volume === "number" && Number.isFinite(b.volume) && b.volume >= 0) {
      volume += b.volume;
      volumeBars++;
    } else {
      volumeMissingBars++;
    }
  }
  const partialVolume = volumeMissingBars > 0 && volume > 0;

  const step = input.intervalSec && input.intervalSec > 0 ? input.intervalSec : barStep(input.bars);
  const expectedBars = step > 0 ? Math.round(spanSeconds / step) + 1 : null;
  const first = input.bars[0];
  const last = input.bars[input.bars.length - 1];
  // Edge-based only: a wall-clock expected count overcounts across
  // session gaps (a weekend range has fewer bars than its span implies),
  // so a shortfall is claimed only when an anchor sits outside the
  // loaded window — the same rule FRVP's partialHistory uses.
  const partialHistory =
    !!first && !!last && (lo < first.time || hi > last.time + step);

  // The checklist gates each row's parts: Price range / Percent change /
  // Change in pips are parts of the price line, Bars range / Date/time
  // range are parts of the time line, Volume gates the Vol lines. A line
  // whose every part is unchecked is dropped entirely. The numeric fields
  // (dp, pct, ticks, volume, …) are computed regardless — only the
  // visibility changes, so re-checking a row restores it.
  const fields = input.fields ?? {};
  const lines: string[] = [];
  if (input.showPrice) {
    const parts: string[] = [];
    if (fields.price !== false) parts.push(`${dp < 0 ? "−" : ""}${input.priceFormat(Math.abs(dp))}`);
    if (fields.pct !== false) parts.push(`(${pct === null ? "—" : `${minus(pct.toFixed(2))}%`})`);
    if (fields.pips !== false) parts.push(minus(ticks.toLocaleString("en-US")));
    if (parts.length) lines.push(parts.join(" "));
  }
  if (input.showTime) {
    const parts: string[] = [];
    if (fields.bars !== false) parts.push(`${barCount} bars`);
    if (fields.datetime !== false) parts.push(span);
    if (parts.length) lines.push(parts.join(", "));
  }
  if (fields.volume !== false) {
    if (volume > 0) lines.push(`Vol ${tvVolume(volume)}`);
    else if (volumeBars === 0) lines.push("Vol N/A");
    if (partialVolume)
      lines.push(`Partial volume · ${volumeBars}/${volumeBars + volumeMissingBars} bars`);
  }
  if (partialHistory) lines.push("Partial history · loaded bars only");

  return {
    lines,
    barCount,
    spanSeconds,
    span,
    dp,
    pct,
    ticks,
    volume,
    volumeBars,
    volumeMissingBars,
    partialVolume,
    partialHistory,
    expectedBars,
    inRangeBars: inRange.length,
  };
}
