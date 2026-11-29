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
