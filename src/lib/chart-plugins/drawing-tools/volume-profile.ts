import type { DrawingLine } from "../../../pages/trading/constants";
import type { DataPoint } from "./types";
import { developingProfileLevel, fixedSizeRows, profileLevelIndices, tickAlignedRows, type DevelopingProfileLevel } from "../../../market/profileRows.ts";
export { tickAlignedRows } from "../../../market/profileRows.ts";

/**
 * A-034 (live TradingView capture, 3 Dec 2026): Row Size 100 IS a row
 * count — at Row Size 100 TV renders ~100 thin, densely stacked rows.
 * This supersedes the A-029 claim that 24 rows match TV and "100"
 * carries no unit. A drawing with no stored row count computes at 100.
 */
export const VOLUME_PROFILE_DEFAULTS = { rows: 100, valueArea: 60 };

/**
 * A-029 live capture (3 Dec 2026): Value area volume default is per tool —
 * FRVP 60, AVP 62. A drawing with no stored value computes at its tool's
 * default, matching what the settings dialog shows. A stored value always
 * wins; existing stored drawings are untouched.
 */
export function profileValueAreaFor(drawing: DrawingLine): number {
  return drawing.profileValueArea ?? (drawing.type === "avp" ? 62 : 60);
}


interface VolumeBar {
  time?: number;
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
  developing?: DevelopingProfileLevel[];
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
 * Volume at price from OHLCV candles, following TradingView: each
 * candle's volume is spread uniformly across every price row its
 * [low, high] range touches, proportional to the overlap length. The
 * up/down split uses close vs open — close > open is up, close < open
 * is down — with a stateful doji rule: a doji (close == open) inherits
 * the direction of the previous non-doji bar, so a flat stretch does
 * not flip the split bar-by-bar; a leading doji defaults to down.
 *
 * Verified against live TradingView FX:GBPUSD, 1 Dec 2026 01:00–23:30
 * UTC (91 15m bars, 1,363 1m bars, total 258,554): uniform overlap +
 * stateful doji gives all 24 per-row totals within ±10 of TV's rows
 * and the per-row up split within ±15 (TV's display rounds to K).
 * The re-read (2 Dec ~07:05 IST, two reads 6 min apart, stable)
 * corrected the first reading's two misread Up values (top-down row
 * 23: 8.98K → 14.98K; row 15: 9.02K → 3.02K); the corrected rows sum
 * exactly to 258,554. See volume-profile-tv-rows.test.ts.
 *
 * POC limitation (known, honest): the POC here is the max row's
 * centre (1.301515 for this window). TV's POC is 1.30500 (row 11) —
 * a tick-level price peak, NOT the max row (TV's max row is row 1,
 * 30.55K) — and no 1m-derived rule recovers it on both windows:
 * fresh FRVPs drawn at 1h and 5m over the same window also read POC
 * 1.30500 (probe 2 Dec ~07:40 IST). The POC price needs tick data;
 * do not fake it with a fitted coincidence. The value area uses the
 * overshoot rule at TV's 60% default (see profileLevelIndices).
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
    const grid = fixedSizeRows(hi, lo, opts.rowSize!);
    rows = grid.rows;
    rowH = grid.rowH;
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
  const developing: DevelopingProfileLevel[] = [];
  const stride = Math.max(1, Math.ceil(valid.length / 256));
  const snapshot = (i: number, time: number | undefined) => {
    if (time == null || (i !== 0 && i !== valid.length - 1 && i % stride !== 0)) return;
    const level = developingProfileLevel(up, down, vaPercent, lo, rowH, time);
    if (level) developing.push(level);
  };
  // Up/down direction per bar. Dojis inherit the last non-doji direction
  // (state carried across the window in time order); a leading doji
  // defaults to down (TV's own pages conflict on dojis — basic concepts
  // says close >= open is up, the tool pages say close <= open is down —
  // and the live FX:GBPUSD row split pins the stateful rule).
  let lastDirection: "up" | "down" | null = null;
  for (const [i, bar] of valid.entries()) {
    if (bar.volume === 0) { snapshot(i, bar.time); continue; }
    const direction: "up" | "down" =
      bar.close > bar.open ? "up" : bar.close < bar.open ? "down" : (lastDirection ?? "down");
    if (bar.close !== bar.open) lastDirection = direction;
    const target = direction === "up" ? up : down;
    const barRange = bar.high - bar.low;
    if (!(barRange > 0)) {
      // Zero-range bar: the whole volume lands in its single row.
      target[index(bar.low)]! += bar.volume;
      snapshot(i, bar.time);
      continue;
    }
    // Uniform overlap: the bar's volume is spread across every row its
    // [low, high] range touches, proportional to the overlap length, so
    // the bar total is conserved exactly (the last row takes the remainder).
    const first = index(bar.low);
    const last = Math.max(first, Math.min(rows - 1, Math.ceil((bar.high - lo) / rowH) - 1));
    let remaining = bar.volume;
    for (let row = first; row <= last; row++) {
      const lower = Math.max(bar.low, lo + row * rowH);
      const upper = Math.min(bar.high, lo + (row + 1) * rowH);
      const overlap = Math.max(0, upper - lower);
      const share = row === last ? remaining : Math.min(remaining, bar.volume * (overlap / barRange));
      target[row]! += share;
      remaining -= share;
    }
    snapshot(i, bar.time);
  }

  const totals = up.map((value, i) => value + down[i]!);
  const levels = profileLevelIndices(totals, vaPercent);
  if (!levels) return { kind: "unavailable" };
  const { maxRowVolume, poc, vaLow, vaHigh } = levels;
  return {
    kind: "profile",
    profile: {
      hi, lo, rowH, up, down, maxRowVolume, poc, pocPrice: lo + (poc + 0.5) * rowH,
      vaLow, vaHigh,
      vaHighPrice: lo + (vaHigh + 1) * rowH,
      vaLowPrice: lo + vaLow * rowH,
      coveredBars: valid.length, rangeBars: bars.length, developing,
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

export interface ProfileBarSegment {
  /** Bar x (px) and length (px). */
  x: number;
  w: number;
  /** "up" = the up segment (or the single segment for Total / positive Delta); "down" = the down segment (or negative Delta). */
  kind: "up" | "down";
}

export interface ProfileBarRow {
  /** Row top (px) and height (px) — the same box the renderer paints. */
  y: number;
  h: number;
  /** Painted segments (zero-length segments omitted). Up and down segments are adjacent, so their union is the row's bar. */
  segments: ProfileBarSegment[];
  /** The row's volumes (for the Values text and colour scoping). */
  rv: ProfileRowValue;
}

/**
 * The bar geometry for one profile, shared by the renderer and the
 * resolver (A-034 fix). Hit-testing must work from resolved entries
 * alone, never from the last paint: a profile's bars move when new
 * candles arrive, and a click between the data change and the next
 * repaint must still find them — the old `profileBarRects` map (paint
 * only) made that click miss. The resolver calls this with the same
 * inputs the renderer uses (geometry, placement, width, mode, yOf),
 * so the rects hit-testing reads are exactly the rects that paint.
 * Rows whose price band projects off-screen are skipped, as in paint.
 */
export function profileBarRows(
  profile: VolumeProfile,
  drawing: DrawingLine,
  left: number,
  right: number,
  paneWidth: number,
  yOf: (price: number) => number | null,
): ProfileBarRow[] {
  const isAvp = drawing.type === "avp";
  const mode = drawing.profileVolumeMode === "delta" ? "delta" : drawing.profileVolumeMode === "total" ? "total" : "upDown";
  const { rows: rowValues, scale } = profileRowValues(profile, mode);
  const width = (right - left) * (drawing.profileWidth ?? (isAvp ? 0.3 : 0.7));
  const placeRight = (drawing.profilePlacement ?? (isAvp ? "right" : "left")) === "right";
  // Bars grow from the Placement edge: the range's edge for an FRVP;
  // an AVP's edges are the chart's edges (A-034 capture: flipping an
  // AVP to Left moves the whole histogram to the left side of the
  // chart, growing rightward from the chart's left edge, disconnected
  // from the anchor).
  const originLeft = isAvp ? 0 : left;
  const originRight = isAvp ? paneWidth : right;
  const out: ProfileBarRow[] = [];
  for (const rv of rowValues) {
    const high = yOf(profile.lo + (rv.row + 1) * profile.rowH);
    const low = yOf(profile.lo + rv.row * profile.rowH);
    if (high === null || low === null) continue;
    const y = Math.min(high, low);
    // A dense grid must not paint overlapping 1px rows. Use its actual
    // projected height and reserve a small gap only when room exists.
    const span = Math.abs(high - low);
    const h = span > 2 ? span - 1 : span;
    if (h <= 0) continue;
    const segments: ProfileBarSegment[] = [];
    if (mode === "delta") {
      // A-034 capture: Delta is a diverging presentation — bars on both
      // sides. A positive delta grows from the profile's left edge
      // toward the right; a negative delta grows from the profile's
      // right edge toward the left.
      const barLen = scale > 0 ? (Math.abs(rv.delta) / scale) * width : 0;
      if (barLen > 0) {
        segments.push(rv.delta >= 0 ? { x: originLeft, w: barLen, kind: "up" } : { x: originRight - barLen, w: barLen, kind: "down" });
      }
    } else if (mode === "total") {
      const barLen = scale > 0 ? (rv.total / scale) * width : 0;
      if (barLen > 0) segments.push({ x: placeRight ? originRight - barLen : originLeft, w: barLen, kind: "up" });
    } else {
      // The up segment touches the Placement edge; the down segment
      // sits outside it (capture: AVP Right = down left / up right;
      // FRVP Left = the reverse).
      const upLen = scale > 0 ? (rv.up / scale) * width : 0;
      const downLen = scale > 0 ? (rv.down / scale) * width : 0;
      const upX = placeRight ? originRight - upLen : originLeft;
      const downX = placeRight ? originRight - upLen - downLen : originLeft + upLen;
      if (upLen > 0) segments.push({ x: upX, w: upLen, kind: "up" });
      if (downLen > 0) segments.push({ x: downX, w: downLen, kind: "down" });
    }
    out.push({ y, h, segments, rv });
  }
  return out;
}
