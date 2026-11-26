import type { Candle } from "../services/schemas.ts";
/** Align actual timestamps and normalize both series to the same first
 * overlapping close. No interpolation or fabricated bars. */
export function compareReturns(a: Candle[], b: Candle[]) {
  const second = new Map(b.map((row) => [row.time, row.close]));
  const rows = a.filter((row) => Number.isFinite(row.close) && row.close > 0 && Number.isFinite(second.get(row.time)) && second.get(row.time)! > 0).sort((x,y) => x.time-y.time);
  const base = rows[0];
  if (!base) return [];
  const baseB = second.get(base.time)!;
  return rows.map((row) => ({ time: row.time, a: (row.close / base.close - 1) * 100, b: (second.get(row.time)! / baseB - 1) * 100 }));
}
