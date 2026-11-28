import type { DrawingLine } from "../../../pages/trading/constants";
import type { DataPoint } from "./types";

export const VOLUME_PROFILE_DEFAULTS = { rows: 24, valueArea: 70 };

/**
 * TradingView's Number-of-Rows rule (FRVP help page): ticks per row is
 * the range in ticks divided by the requested rows, rounded to a whole
 * number of ticks; additional rows cover the remainder, so the total may
 * exceed the request (100 ticks, Rows 30 → 3 ticks/row → 34 rows). The
 * row height is the rounded ticks-per-row in price units, so rows are
 * tick-aligned instead of exact equal slices. Returns null when the tick
 * size is unknown — the caller then keeps exact equal slices.
 */
export function tickAlignedRows(
  hi: number,
  lo: number,
  rows: number,
  tickSize: number,
): { rows: number; rowH: number } | null {
  if (!(Number.isFinite(tickSize) && tickSize > 0) || !(hi > lo) || !(rows > 0)) return null;
  const totalTicks = (hi - lo) / tickSize;
  const ticksPerRow = Math.max(1, Math.round(totalTicks / rows));
  const aligned = Math.max(1, Math.min(500, Math.ceil(totalTicks / ticksPerRow - 1e-9)));
  return { rows: aligned, rowH: ticksPerRow * tickSize };
}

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
  /** Top of the vaHigh row / bottom of the vaLow row (VAH / VAL prices). */
  vaHighPrice: number;
  vaLowPrice: number;
  coveredBars: number;
  rangeBars: number;
}

export interface VolumeProfileOptions {
  /** "total": rows carry one combined volume instead of an up/down split. */
  volumeMode?: "upDown" | "total";
  /** "ticksPerRow": equal rows of `rowSize` price units from the range low. */
  rowLayout?: "rows" | "ticksPerRow";
  rowSize?: number;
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
  opts: VolumeProfileOptions = {},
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
  // Ticks-per-row layout: rows of `rowSize` price units from the range
  // low, instead of `rows` equal slices. Defaults keep the old layout.
  // Number-of-rows mode uses TradingView's tick-rounding rule above, so
  // rows are tick-aligned and the total may exceed the request.
  let rowH: number;
  if (opts.rowLayout === "ticksPerRow" && Number.isFinite(opts.rowSize) && opts.rowSize! > 0) {
    rows = Math.max(1, Math.min(500, Math.ceil((hi - lo) / opts.rowSize! - 1e-9)));
    rowH = (hi - lo) / rows;
  } else {
    const aligned = tickAlignedRows(hi, lo, rows, tickSize);
    if (aligned != null) {
      rows = aligned.rows;
      rowH = aligned.rowH;
    } else {
      rowH = (hi - lo) / rows;
    }
  }
  if (!(rowH > 0) || !Number.isFinite(rowH)) return { kind: "unavailable" };

  const up = new Array<number>(rows).fill(0);
  const down = new Array<number>(rows).fill(0);
  const index = (price: number) => Math.max(0, Math.min(rows - 1, Math.floor((price - lo) / rowH)));
  // LonesomeTheBlue's body/wick split (MPL-2.0, "Volume Profile / Fixed
  // Range"): a bar's volume is split between its body and its two wicks
  // by weight (body 1×, each wick 2×); body volume goes entirely to the
  // candle's direction, wick volume splits 50/50. Each segment is
  // allocated overlap-proportionally across the rows it spans, so the bar
  // total is conserved exactly. A bar with no wicks allocates exactly as
  // before; ticks are unaffected (they are counted by exact price).
  const addSegment = (amount: number, segLow: number, segHigh: number, upShare: number) => {
    if (!(amount > 0) || !(segHigh > segLow)) return;
    const first = index(segLow);
    const last = Math.max(first, Math.min(rows - 1, Math.ceil((segHigh - lo) / rowH) - 1));
    let remaining = amount;
    for (let row = first; row <= last; row++) {
      const lower = Math.max(segLow, lo + row * rowH);
      const upper = Math.min(segHigh, lo + (row + 1) * rowH);
      const overlap = Math.max(0, upper - lower);
      const share = row === last ? remaining : Math.min(remaining, amount * (overlap / (segHigh - segLow)));
      up[row]! += share * upShare;
      down[row]! += share * (1 - upShare);
      remaining -= share;
    }
  };
  for (const bar of valid) {
    if (bar.volume === 0) continue;
    const bodyLow = Math.min(bar.open, bar.close);
    const bodyHigh = Math.max(bar.open, bar.close);
    const body = bodyHigh - bodyLow;
    const topWick = bar.high - bodyHigh;
    const bottomWick = bodyLow - bar.low;
    const weight = body + 2 * topWick + 2 * bottomWick;
    const isUp = bar.close > bar.open;
    if (!(weight > 0)) {
      // Zero-range bar: the whole volume lands in its single row.
      (isUp ? up : down)[index(bar.low)]! += bar.volume;
      continue;
    }
    if (body === 0) {
      // Zero-body bar (doji): there is no body to direct, so the split
      // would put half the volume each way. Keep the pre-existing
      // directional rule (close > open ? up : down) for the whole volume
      // instead — TradingView's own pages conflict on dojis (basic
      // concepts says close >= open is up, the tool pages say close <=
      // open is down), and the split must not silently reclassify them.
      addSegment(bar.volume, bar.low, bar.high, isUp ? 1 : 0);
      continue;
    }
    addSegment((bar.volume * body) / weight, bodyLow, bodyHigh, isUp ? 1 : 0);
    addSegment((bar.volume * 2 * topWick) / weight, bodyHigh, bar.high, 0.5);
    addSegment((bar.volume * 2 * bottomWick) / weight, bar.low, bodyLow, 0.5);
  }

  const totals = up.map((value, i) => value + down[i]!);
  const sum = totals.reduce((a, b) => a + b, 0);
  if (!(sum > 0) || !Number.isFinite(sum)) return { kind: "unavailable" };
  const maxRowVolume = Math.max(...totals);
  // TradingView's value-area rule ("Volume Profile Indicators: basic
  // concepts", help center): start at the POC, subtract its volume from
  // the target, then repeatedly take the larger of the next row above /
  // below — but STOP before adding a row that would exceed the remaining
  // target (never overshoot it). Ties choose the row closer to the POC;
  // equidistant ties choose the row above the POC.
  const poc = totals.indexOf(maxRowVolume);
  const target = sum * (vaPercent / 100);
  let remaining = target - maxRowVolume;
  let vaLow = poc;
  let vaHigh = poc;
  for (;;) {
    const above = vaHigh < rows - 1 ? totals[vaHigh + 1]! : -1;
    const below = vaLow > 0 ? totals[vaLow - 1]! : -1;
    if (above < 0 && below < 0) break;
    let takeAbove: boolean;
    if (above === below) {
      // Equal volumes: the row closer to the POC wins; equidistant ties
      // go above. Distances are measured from the POC row.
      const distAbove = vaHigh + 1 - poc;
      const distBelow = poc - (vaLow - 1);
      takeAbove = distAbove <= distBelow;
    } else {
      takeAbove = above > below;
    }
    const candidate = takeAbove ? above : below;
    if (candidate > remaining) break;
    remaining -= candidate;
    if (takeAbove) vaHigh++;
    else vaLow--;
  }
  return {
    kind: "profile",
    profile: {
      hi, lo, rowH, up, down, maxRowVolume, poc, pocPrice: lo + (poc + 0.5) * rowH,
      vaLow, vaHigh,
      vaHighPrice: lo + (vaHigh + 1) * rowH,
      vaLowPrice: lo + vaLow * rowH,
      coveredBars: valid.length, rangeBars: bars.length,
    },
  };
}

/**
 * Per-row display values for a computed profile, shared by the renderer
 * and its tests. `mode` is TradingView's Volume input: "upDown" splits
 * each row into up/down, "total" shows the combined volume, "delta"
 * shows only the difference (up − down). `scale` is the denominator bar
 * lengths are measured against: the largest row total for upDown/total,
 * the largest absolute delta for delta (so the longest delta row fills
 * the width). POC / value-area membership never depends on the mode.
 */
export interface ProfileRowValue {
  row: number;
  up: number;
  down: number;
  total: number;
  delta: number;
  inValueArea: boolean;
}

export function profileRowValues(
  profile: VolumeProfile,
  mode: "upDown" | "total" | "delta" = "upDown",
): { rows: ProfileRowValue[]; scale: number } {
  const rows: ProfileRowValue[] = profile.up.map((u, i) => {
    const d = profile.down[i]!;
    return { row: i, up: u, down: d, total: u + d, delta: u - d, inValueArea: i >= profile.vaLow && i <= profile.vaHigh };
  });
  const scale =
    mode === "delta"
      ? Math.max(0, ...rows.map((r) => Math.abs(r.delta)))
      : profile.maxRowVolume;
  return { rows, scale };
}
