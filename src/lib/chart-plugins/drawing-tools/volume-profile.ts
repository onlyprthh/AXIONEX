import type { DrawingLine } from "../../../pages/trading/constants";
import type { DataPoint } from "./types";

export const VOLUME_PROFILE_DEFAULTS = { rows: 24, valueArea: 70 };

interface VolumeBar {
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export type TimedVolumeBar = VolumeBar & { time: number };

interface VolumeProfile {
  hi: number;
  lo: number;
  rowH: number;
  up: number[];
  down: number[];
  maxRowVolume: number;
  poc: number;
  pocPrice: number;
  vaLow: number;
  vaHigh: number;
  coveredBars: number;
  rangeBars: number;
}

export type VolumeProfileResult =
  | { kind: "profile"; profile: VolumeProfile }
  | { kind: "empty" | "unavailable" | "zero" };

export function isVolumeProfile(drawing: DrawingLine): boolean {
  return drawing.type === "frvp" || drawing.type === "avp";
}

/** Keep time anchors compatible with drawings saved before point-list storage. */
export function profilePoints(drawing: DrawingLine): readonly DataPoint[] {
  if (drawing.points?.length) return drawing.points;
  if (drawing.time == null) return [];
  const start = { time: drawing.time, price: drawing.price };
  if (drawing.type === "avp" || drawing.time2 == null) return [start];
  return [start, { time: drawing.time2, price: drawing.price2 ?? drawing.price }];
}

/**
 * Select each loaded candle containing either endpoint or opening inside
 * the range. Use whole candles, even when an anchor falls inside a coarser
 * candle after a timeframe switch. Never bridge a session gap.
 */
export function profileRange(
  bars: readonly TimedVolumeBar[],
  start: number,
  end: number | undefined,
  intervalSec: number,
  months = 0,
): { bars: TimedVolumeBar[]; partialHistory: boolean } {
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (!first || !last) return { bars: [], partialHistory: false };
  const closeTime = (time: number) => {
    if (!months) return time + intervalSec;
    const date = new Date(time * 1000);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1) / 1000;
  };
  const from = Math.min(start, end ?? start);
  const to = end == null ? closeTime(last.time) : Math.max(start, end);
  if (end == null && from >= to) return { bars: [], partialHistory: false };

  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (closeTime(bars[mid]!.time) <= from) lo = mid + 1;
    else hi = mid;
  }
  let stop = lo;
  while (stop < bars.length && bars[stop]!.time <= to) stop++;
  return {
    bars: bars.slice(lo, stop),
    partialHistory: from < first.time || (end != null && to >= closeTime(last.time)),
  };
}

/**
 * Approximate volume at price from OHLCV candles by allocating each candle's
 * volume in proportion to its overlapping price ranges. Up/down means
 * close above open versus close at/below open, as in existing drawings.
 */
export function calculateVolumeProfile(
  bars: readonly VolumeBar[],
  rows = VOLUME_PROFILE_DEFAULTS.rows,
  vaPercent = VOLUME_PROFILE_DEFAULTS.valueArea,
  tickSize = 0.01,
): VolumeProfileResult {
  if (!bars.length) return { kind: "empty" };
  rows = Number.isFinite(rows) ? Math.max(1, Math.min(500, Math.round(rows))) : VOLUME_PROFILE_DEFAULTS.rows;
  vaPercent = Number.isFinite(vaPercent) ? Math.max(1, Math.min(100, vaPercent)) : VOLUME_PROFILE_DEFAULTS.valueArea;
  const valid: Array<VolumeBar & { volume: number }> = [];
  let hi = -Infinity;
  let lo = Infinity;
  let hasVolume = false;
  for (const bar of bars) {
    const { open, close, high, low, volume } = bar;
    if (![open, close, high, low].every(Number.isFinite) || low > Math.min(open, close) || high < Math.max(open, close)) continue;
    if (volume == null || !Number.isFinite(volume) || volume < 0) continue;
    valid.push({ ...bar, volume });
    hi = Math.max(hi, high);
    lo = Math.min(lo, low);
    hasVolume ||= volume > 0;
  }
  if (!valid.length) return { kind: "unavailable" };
  if (!hasVolume) return { kind: "zero" };

  if (hi === lo) {
    const fallback = Math.max(Math.abs(lo) * 1e-8, 1e-8);
    const step = Number.isFinite(tickSize) && tickSize > 0 ? Math.max(tickSize, Math.abs(lo) * Number.EPSILON * 4) : fallback;
    lo -= step / 2;
    hi += step / 2;
    rows = 1;
  }
  const rowH = (hi - lo) / rows;
  if (!(rowH > 0) || !Number.isFinite(rowH)) return { kind: "unavailable" };

  const up = new Array<number>(rows).fill(0);
  const down = new Array<number>(rows).fill(0);
  const index = (price: number) => Math.max(0, Math.min(rows - 1, Math.floor((price - lo) / rowH)));
  for (const bar of valid) {
    if (bar.volume === 0) continue;
    const target = bar.close > bar.open ? up : down;
    const first = index(bar.low);
    // The high endpoint belongs to the last row with positive overlap.
    const last = Math.max(first, Math.min(rows - 1, Math.ceil((bar.high - lo) / rowH) - 1));
    if (first === last) {
      target[first]! += bar.volume;
      continue;
    }
    let remaining = bar.volume;
    for (let row = first; row < last; row++) {
      const lower = Math.max(bar.low, lo + row * rowH);
      const upper = Math.min(bar.high, lo + (row + 1) * rowH);
      const share = Math.min(remaining, bar.volume * (Math.max(0, upper - lower) / (bar.high - bar.low)));
      target[row]! += share;
      remaining -= share;
    }
    target[last]! += remaining;
  }

  const totals = up.map((value, i) => value + down[i]!);
  const sum = totals.reduce((a, b) => a + b, 0);
  if (!(sum > 0) || !Number.isFinite(sum)) return { kind: "unavailable" };
  const maxRowVolume = Math.max(...totals);
  // Ties choose the lower POC and expand the value area toward the higher row.
  const poc = totals.indexOf(maxRowVolume);
  const target = sum * (vaPercent / 100);
  let va = maxRowVolume;
  let vaLow = poc;
  let vaHigh = poc;
  while (va < target && (vaLow > 0 || vaHigh < rows - 1)) {
    const below = vaLow > 0 ? totals[vaLow - 1]! : -1;
    const above = vaHigh < rows - 1 ? totals[vaHigh + 1]! : -1;
    if (above >= below) va += totals[++vaHigh]!;
    else va += totals[--vaLow]!;
  }
  return {
    kind: "profile",
    profile: {
      hi, lo, rowH, up, down, maxRowVolume, poc, pocPrice: lo + (poc + 0.5) * rowH,
      vaLow, vaHigh, coveredBars: valid.length, rangeBars: bars.length,
    },
  };
}
