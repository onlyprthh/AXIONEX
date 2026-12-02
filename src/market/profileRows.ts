/**
 * TradingView's Number-of-Rows rule (FRVP help page): ticks per row is
 * the range in ticks divided by the requested rows, rounded to a whole
 * number of ticks; additional rows cover the remainder, so the total may
 * exceed the request. Whether the value is rounded up or down depends on
 * which one results in a total number of rows closer to the requested
 * "Row Size" — e.g. 100 ticks, Rows 30 → 3 ticks/row → 34 rows (3 is
 * closer to 30 than the 25 rows that 4 ticks/row would give), while
 * 825 ticks, Rows 24 → 35 ticks/row → 24 rows (24 is closer to 24 than
 * the 25 rows that 34 ticks/row would give). Returns null when the tick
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
  // Minimum ticks per row so the count never exceeds the 500-row cap.
  const cap = Math.max(1, Math.ceil(totalTicks / 500 - 1e-9));
  const base = totalTicks / rows;
  const down = Math.max(cap, Math.floor(base));
  const up = Math.max(cap, Math.ceil(base));
  const rowsFor = (ticksPerRow: number) => Math.max(1, Math.ceil(totalTicks / ticksPerRow - 1e-9));
  const downRows = rowsFor(down);
  const upRows = rowsFor(up);
  let ticksPerRow: number;
  if (Math.abs(downRows - rows) < Math.abs(upRows - rows)) ticksPerRow = down;
  else if (Math.abs(upRows - rows) < Math.abs(downRows - rows)) ticksPerRow = up;
  else ticksPerRow = Math.max(cap, Math.round(base));
  const aligned = Math.max(1, Math.min(500, rowsFor(ticksPerRow)));
  return { rows: aligned, rowH: ticksPerRow * tickSize };
}

/** Requested row size stays exact until the safety cap requires a wider,
 * whole multiple of that size. Always covers the full price range. */
export function fixedSizeRows(hi: number, lo: number, size: number): { rows: number; rowH: number } {
  const count = Math.max(1, Math.ceil((hi - lo) / size - 1e-9));
  const rowH = size * Math.max(1, Math.ceil(count / 500));
  return { rows: Math.max(1, Math.min(500, Math.ceil((hi - lo) / rowH - 1e-9))), rowH };
}

/** Shared POC / contiguous value area selection for both candle and tick grids.
 *
 * Value area (TradingView, verified live FX:GBPUSD 1 Dec 2026): starting
 * from the POC row, add the larger neighbouring row while the running
 * total is below `percent` of the profile total; the final row may
 * overshoot the target — the area never stops one row short of it. The
 * earlier stop-before-exceed rule (skip a row that would pass the
 * target) gave rows 0–12 on both windows at 70% (VAH 1.30554); the
 * overshoot rule at 60% — TV's confirmed fresh-profile
 * default — gives FRVP rows 1–13 seeded at TV's POC row 11 and AVP rows
 * 0–11 end to end. Ties take the side closer to the POC.
 *
 * `pocOverride` seeds the expansion at a known POC row instead of the
 * max row (used by tests: TV's POC is a tick-level price peak, not the
 * max row — see volume-profile-tv-rows.test.ts). Production always uses
 * the max row; the override never changes the POC selection rule. */
export function profileLevelIndices(totals: readonly number[], percent: number, pocOverride?: number) {
  let sum = 0, max = 0, poc = 0;
  for (let i = 0; i < totals.length; i++) {
    const v = totals[i]!;
    sum += v;
    if (v > max) { max = v; poc = i; }
  }
  if (!(sum > 0) || !Number.isFinite(sum)) return null;
  if (pocOverride != null && Number.isInteger(pocOverride) && pocOverride >= 0 && pocOverride < totals.length) {
    poc = pocOverride;
    max = totals[poc]!;
  }
  const target = sum * percent / 100;
  let low = poc, high = poc, total = max;
  while (total + sum * 1e-12 < target && (low > 0 || high + 1 < totals.length)) {
    const above = high + 1 < totals.length ? totals[high + 1]! : -1;
    const below = low > 0 ? totals[low - 1]! : -1;
    const takeAbove = above > below || (above === below && high + 1 - poc <= poc - low + 1);
    const next = takeAbove ? above : below;
    if (next < 0) break;
    total += next;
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
