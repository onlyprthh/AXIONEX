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
  // Increase the row step before capping the count, otherwise the final
  // bin silently swallows all prices beyond the grid's upper boundary.
  const ticksPerRow = Math.max(1, Math.round(totalTicks / rows), Math.ceil(totalTicks / 500 - 1e-9));
  const aligned = Math.max(1, Math.min(500, Math.ceil(totalTicks / ticksPerRow - 1e-9)));
  return { rows: aligned, rowH: ticksPerRow * tickSize };
}

/** Requested row size stays exact until the safety cap requires a wider,
 * whole multiple of that size. Always covers the full price range. */
export function fixedSizeRows(hi: number, lo: number, size: number): { rows: number; rowH: number } {
  const count = Math.max(1, Math.ceil((hi - lo) / size - 1e-9));
  const rowH = size * Math.max(1, Math.ceil(count / 500));
  return { rows: Math.max(1, Math.min(500, Math.ceil((hi - lo) / rowH - 1e-9))), rowH };
}

/** Shared POC / contiguous value area selection for both candle and tick grids. */
export function profileLevelIndices(totals: readonly number[], percent: number) {
  let sum = 0, max = 0, poc = 0;
  for (let i = 0; i < totals.length; i++) {
    const v = totals[i]!;
    sum += v;
    if (v > max) { max = v; poc = i; }
  }
  if (!(sum > 0) || !Number.isFinite(sum)) return null;
  let low = poc, high = poc, remaining = sum * percent / 100 - max;
  while (low > 0 || high + 1 < totals.length) {
    const above = high + 1 < totals.length ? totals[high + 1]! : -1;
    const below = low > 0 ? totals[low - 1]! : -1;
    const takeAbove = above > below || (above === below && high + 1 - poc <= poc - low + 1);
    const next = takeAbove ? above : below;
    if (next < 0 || next > remaining + sum * 1e-12) break;
    remaining -= next;
    if (takeAbove) high++; else low--;
  }
  return { poc, vaLow: low, vaHigh: high, maxRowVolume: max };
}

export interface DevelopingProfileLevel {
  time: number;
  pocPrice: number;
  vaHighPrice: number;
  vaLowPrice: number;
}

/** Cumulative observed volume on the final price grid. No future volume
 * enters an earlier point. Bounded snapshots keep long profiles inexpensive. */
export function developingProfileLevel(up: readonly number[], down: readonly number[], percent: number, lo: number, rowH: number, time: number): DevelopingProfileLevel | null {
  const levels = profileLevelIndices(up.map((v, i) => v + down[i]!), percent);
  if (!levels || !Number.isFinite(time)) return null;
  return { time, pocPrice: lo + (levels.poc + 0.5) * rowH, vaHighPrice: lo + (levels.vaHigh + 1) * rowH, vaLowPrice: lo + levels.vaLow * rowH };
}
