/** A minimal series interface shared by candlesticks, volume and overlays. */
export interface SeriesSink<T> {
  data(): readonly T[];
  setData(rows: T[]): void;
  update(row: T): void;
}

function same<T extends object>(a: T, b: T): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const k of keys) if (left[k] !== right[k]) return false;
  return true;
}

/** Update only the changed tail if all older bars match. Corrected historical
 * bars, prepended history and series truncation deliberately use setData.
 * Comparing the complete prefix ensures a historical correction is never lost.
 */
export function syncSeries<T extends { time: unknown }>(series: SeriesSink<T>, rows: T[]): "unchanged" | "tail" | "reset" {
  const current = series.data();
  if (!current.length || rows.length < current.length || rows.length - current.length > 8) {
    if (!current.length && !rows.length) return "unchanged";
    series.setData(rows);
    return "reset";
  }
  for (let i = 0; i < current.length - 1; i++) {
    if (!same(current[i]!, rows[i]!)) {
      series.setData(rows);
      return "reset";
    }
  }
  const last = current.length - 1;
  if (current[last]!.time !== rows[last]!.time) {
    series.setData(rows);
    return "reset";
  }
  if (rows.length === current.length && same(current[last]!, rows[last]!)) return "unchanged";
  try {
    for (let i = last; i < rows.length; i++) {
      if (i === last && same(current[i]!, rows[i]!)) continue;
      series.update(rows[i]!);
    }
    return "tail";
  } catch {
    series.setData(rows);
    return "reset";
  }
}
