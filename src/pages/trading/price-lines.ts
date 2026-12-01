import type { IChartApi, IPriceLine, ISeriesApi } from "lightweight-charts";

/** Minimal ref shape (same as ChartPanel's local Ref type). */
type Ref<T> = { current: T };

/**
 * Price-line helpers shared by the chart panel and the challenge-levels
 * sync. lightweight-charts throws "Object is disposed" when a price line
 * is created/moved/removed on a series whose chart was removed (and
 * chart.remove() itself throws if called twice), so both directions are
 * guarded: removal was already guarded everywhere, creation was not — a
 * tick or overlay effect racing the chart cleanup threw an uncaught page
 * error instead of no-op'ing like the removal side. A null return from
 * createPriceLineSafe means "series gone, skip this line"; the next
 * tick/effect retries on the live series.
 */

/** chart.remove() is not idempotent — a second remove on the same instance throws. */
export function removeChartSafe(chart: IChartApi | null): void {
  if (!chart) return;
  try {
    chart.remove();
  } catch {
    /* chart already removed */
  }
}

export function removePriceLineSafe(ref: Ref<IPriceLine | null>, series: ISeriesApi<"Candlestick">): void {
  if (!ref.current) return;
  try {
    series.removePriceLine(ref.current);
  } catch {
    /* ignore */
  }
  ref.current = null;
}

export function createPriceLineSafe(
  series: ISeriesApi<"Candlestick">,
  opts: Parameters<ISeriesApi<"Candlestick">["createPriceLine"]>[0],
): IPriceLine | null {
  try {
    return series.createPriceLine(opts);
  } catch {
    return null;
  }
}
