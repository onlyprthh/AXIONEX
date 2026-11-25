import type { CandlestickData, IChartApi, ISeriesApi, Logical, Time } from "lightweight-charts";
import { optimalCandlestickWidth } from "../../lib/chart-plugins/drawing-tools/ghostfeed.ts";
import type { CandleData } from "../../lib/indicators.ts";
import { KNOWN_CURRENCIES } from "./constants.ts";

/** Check the painted body or wick under a point in chart-pane coordinates. */
export function hitsCandlestick(
  chart: Pick<IChartApi, "paneSize" | "timeScale">,
  series: Pick<ISeriesApi<"Candlestick">, "dataByIndex" | "priceToCoordinate">,
  point: { x: number; y: number },
  visible: { body: boolean; borders: boolean; wicks: boolean },
  pixelRatio: number,
): boolean {
  const { width, height } = chart.paneSize();
  const { x, y } = point;
  if (x < 0 || x >= width || y < 0 || y >= height) return false;

  const scale = chart.timeScale();
  const index = scale.coordinateToLogical(x);
  if (index === null) return false;
  const candle = series.dataByIndex(index);
  if (!candle || !("close" in candle) || !Number.isFinite(candle.close)) return false;
  const center = scale.logicalToCoordinate(index);
  if (center === null) return false;
  const neighbor = scale.logicalToCoordinate((index + 1) as Logical) ??
    scale.logicalToCoordinate((index - 1) as Logical);
  const spacing = neighbor === null ? scale.options().barSpacing : Math.abs(neighbor - center);

  const fromCenter = Math.abs(x - center);
  const halfBody = optimalCandlestickWidth(spacing, pixelRatio) / pixelRatio / 2;
  const withinPriceSpan = (a: number, b: number) => {
    const first = series.priceToCoordinate(a);
    const second = series.priceToCoordinate(b);
    return first !== null && second !== null && y >= Math.min(first, second) - 1 && y <= Math.max(first, second) + 1;
  };

  return (
    ((visible.body || visible.borders) && fromCenter <= Math.max(1, halfBody) && withinPriceSpan(candle.open, candle.close)) ||
    (visible.wicks && fromCenter <= 2 && (
      withinPriceSpan(candle.high, Math.max(candle.open, candle.close)) ||
      withinPriceSpan(Math.min(candle.open, candle.close), candle.low)
    ))
  );
}

/** Derive pip (decimal) precision from symbolInfo.tickSize or symbol name */
export function getPipDigits(
  symbolInfo?: { tickSize?: number | string },
  symbolName?: string,
): number {
  const symbolDecimals = _symbolNameDecimals(symbolName);
  if (symbolInfo?.tickSize) {
    const s = String(symbolInfo.tickSize);
    const tickDecimals = s.includes(".")
      ? s.split(".")[1]!.replace(/0+$/, "").length || s.split(".")[1]!.length
      : 0;
    // Use the higher of tick-derived or symbol-name-derived so forex pairs
    // (tickSize=0.0001) still show 5 decimal places instead of 4.
    return Math.max(tickDecimals, symbolDecimals, 2);
  }
  return symbolDecimals;
}

function _symbolNameDecimals(symbolName?: string): number {
  if (!symbolName) return 5;
  const n = symbolName.toUpperCase();
  if (n.includes("JPY") || n.includes("XAU") || n.includes("GOLD")) return 3;
  if (n.includes("BTC") || n.includes("ETH")) return 2;
  if (n.includes("US30") || n.includes("SPX") || n.includes("NAS") || n.includes("DAX")) return 2;
  return 5;
}

/** Get the minMove for lightweight-charts priceFormat from pip digits */
export function getMinMove(pipDigits: number): number {
  return Number((1 / Math.pow(10, pipDigits)).toFixed(pipDigits + 1));
}

/**
 * High−low of the bars in the visible logical window [from, to]
 * (inclusive, clamped to the loaded bars). Returns null when the window
 * has no bars with a finite high/low — the caller falls back to all
 * loaded bars. Used to fit the price scale to the bars actually in view:
 * the first paint loads 400 bars, so a 1h chart's *loaded* range spans
 * ~17 days while the view shows ~10 days — fitting the loaded range
 * squashed the candles into the middle third of the pane with wide empty
 * bands above and below and sparse axis labels.
 */
export function visibleBarsRange(
  bars: CandlestickData<Time>[],
  from: number,
  to: number,
): { low: number; high: number } | null {
  const lo = Math.max(0, Math.ceil(from));
  const hi = Math.min(bars.length - 1, Math.floor(to));
  let low = Infinity;
  let high = -Infinity;
  for (let i = lo; i <= hi; i++) {
    const bar = bars[i]!;
    if (Number.isFinite(bar.low) && bar.low < low) low = bar.low;
    if (Number.isFinite(bar.high) && bar.high > high) high = bar.high;
  }
  return high > low ? { low, high } : null;
}

/**
 * TradingView's default price-scale zoom: the visible range spans 21 tick
 * steps (21 labels), each step 20x minMove — 0.00020 for 5-digit forex, so
 * the axis reads every 0.00020 with a bold label every 0.00100. The
 * returned range is the *data* range: lightweight-charts maps it onto the
 * middle of the pane and reserves the scale margins (top/bottom) as empty
 * space above and below it, so the margins are backed out here. Centred
 * on `centre` — the visible bars' midpoint, so a trending window does not
 * push the top (or bottom) bars out of view. Applied once when data first
 * loads, on a new symbol and on explicit Reset view — never on ticks, and
 * never on an interval change: TradingView carries the price scale across
 * timeframe changes, so a switch leaves the axis untouched. Never over a
 * manual zoom (a user pan/wheel replaces it with their own range).
 *
 * `dataRange` (optional) is the high−low range of the *visible* bars.
 * When a symbol moves far more than 20x minMove per bar — BTCUSD 5m bars
 * span dollars, not cents — the fixed 20x-minMove step makes the window
 * so narrow the live price (and the previous-day close) fall outside it
 * and the chart looks empty on fresh load. So the step widens to fit the
 * visible data: the *data* range equals the visible bars' range, i.e.
 * step = max(20x minMove, dataRange / (21 × (1 − top − bottom))), so the
 * candles fill the pane with the margins empty above and below — 21
 * labels across the full pane height — as on real TradingView. For forex
 * the visible range stays under 21 steps, so the step (and the axis) is
 * unchanged. The native tick calculator then picks the label step from
 * this range, so the labels stay ~40–55px apart on every symbol and
 * timeframe, as on real TradingView.
 */
export function defaultPriceRange(
  centre: number,
  minMove: number,
  margins: { top: number; bottom: number },
  dataRange?: number,
): { min: number; max: number } {
  const marginSpan = Math.max(0.01, 1 - margins.top - margins.bottom);
  const step = Math.max(20 * minMove, (dataRange ?? 0) / (21 * marginSpan));
  const visibleSpan = 21 * step;
  const span = visibleSpan * marginSpan;
  return { min: centre - span / 2, max: centre + span / 2 };
}

/**
 * TradingView carries the time-scale view across timeframe changes: the bar
 * spacing and scroll position stay exactly as they were. The visible range
 * only moves when the new history is shorter than the old view — then it
 * lands on the latest bars keeping the same span (zoom). Returns the range
 * to set, or null to leave the current range completely untouched.
 */
export function carriedVisibleRange(
  current: { from: number; to: number } | null,
  barCount: number,
  margin: number,
): { from: number; to: number } | null {
  if (!current || barCount === 0) return null;
  const last = barCount - 1;
  if (current.to <= last + margin + 1) return null;
  const span = current.to - current.from;
  return { from: last + margin - span, to: last + margin };
}

/** Parse timestamp to unix seconds */
export function toUnixSeconds(ts: number | string | Date): number {
  if (typeof ts === "number") return ts > 1e12 ? Math.floor(ts / 1000) : ts;
  return Math.floor(new Date(ts).getTime() / 1000);
}

/** Normalise a numeric timestamp to unix milliseconds (accepts seconds or ms) */
export function toUnixMs(ts: number): number {
  return ts > 1e12 ? ts : ts * 1000;
}

/** Convert candles for indicator lib */
export function toIndicatorCandles(candles: CandlestickData<Time>[]): CandleData[] {
  return candles.map((c) => ({
    time: c.time as number,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: 0,
  }));
}

/** Format seconds remaining as M:SS or H:MM:SS */
export function formatCountdown(totalSec: number): string {
  if (totalSec <= 0) return "0:00";
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = Math.floor(totalSec % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Extract currency codes from a symbol name */
export function extractCurrencies(symbol: string): string[] {
  const upper = symbol.toUpperCase().replace(/[^A-Z]/g, "");
  const found: string[] = [];
  for (const c of KNOWN_CURRENCIES) {
    if (upper.includes(c)) found.push(c);
  }
  if (found.length === 0 && upper.length >= 6) {
    found.push(upper.slice(0, 3), upper.slice(3, 6));
  }
  return [...new Set(found)];
}

