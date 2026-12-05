import type { CandlestickData, IChartApi, ISeriesApi, Logical, Time } from "lightweight-charts";
import { priceTicks } from "../../lib/chart-plugins/bold-price-ticks.ts";
import type { CandleData } from "../../lib/indicators.ts";
import { KNOWN_CURRENCIES } from "./constants.ts";
import { priceDigitsFor } from "../../lib/price-digits.ts";

/** Optimal candlestick body width for a bar spacing (TradingView's
 * candle geometry: narrow bars get a fixed 3px body, wider bars scale
 * with an atan falloff, clamped to the bar spacing). */
export function optimalCandlestickWidth(barSpacing: number, pixelRatio: number): number {
  if (barSpacing >= 2.5 && barSpacing <= 4) return Math.floor(3 * pixelRatio);
  const coeff = 1 - (0.2 * Math.atan(Math.max(4, barSpacing) - 4)) / (0.5 * Math.PI);
  const res = Math.floor(barSpacing * coeff * pixelRatio);
  return Math.max(Math.floor(pixelRatio), Math.min(res, Math.floor(barSpacing * pixelRatio)));
}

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

/** Derive pip (decimal) precision from symbolInfo.tickSize or symbol name.
 * Thin wrapper over the single shared rule (`priceDigitsFor`); the chart's
 * rendered digits are unchanged — every other surface now uses the same rule. */
export function getPipDigits(
  symbolInfo?: { tickSize?: number | string },
  symbolName?: string,
): number {
  return priceDigitsFor({ tickSize: symbolInfo?.tickSize, symbol: symbolName });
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
 *
 * `heightPx` (the pane height in CSS px) widens the window — never narrows
 * it — when the 21-step range would otherwise land on a coarse tick step
 * and the axis would show only ~12 labels far apart: a calm EURJPY 1h
 * window on a short pane lands on 0.100 steps, 12 labels at ~54px, while
 * TradingView's EURJPY 1h is dense (25 labels, 32.5px). The window grows
 * in 5% steps, at most doubling, until lightweight-charts' own tick grid
 * (replicated by priceTicks) draws 16–25 labels. Without a height the
 * 21-step window is returned exactly as before.
 */
export function defaultPriceRange(
  centre: number,
  minMove: number,
  margins: { top: number; bottom: number },
  dataRange?: number,
  heightPx?: number,
): { min: number; max: number } {
  const marginSpan = Math.max(0.01, 1 - margins.top - margins.bottom);
  const step = Math.max(20 * minMove, (dataRange ?? 0) / (21 * marginSpan));
  const visibleSpan = 21 * step;
  const span = visibleSpan * marginSpan;
  const base = { min: centre - span / 2, max: centre + span / 2 };
  if (heightPx == null || !Number.isFinite(heightPx) || heightPx <= 0) return base;
  const countFor = (visible: number) =>
    priceTicks(centre + visible / 2, centre - visible / 2, heightPx, Math.round(1 / minMove)).length;
  if (countFor(visibleSpan) >= 16) return base;
  let visible = visibleSpan;
  // Track the densest widening seen: the tick ladder is discrete, so the
  // count can jump from 15 straight past 25 (e.g. a calm EURJPY window on
  // a short pane) and no step lands in 16–25. In that case take the
  // densest step found rather than returning the sparse base — a dense
  // axis is what real TradingView shows.
  let bestVisible = visibleSpan;
  let bestN = countFor(visibleSpan);
  for (let v = visibleSpan * 1.05; v <= visibleSpan * 2.0001; v *= 1.05) {
    const n = countFor(v);
    if (n >= 16 && n <= 25) {
      visible = v;
      break;
    }
    if (n > bestN) {
      bestN = n;
      bestVisible = v;
    }
  }
  if (visible === visibleSpan && bestN > countFor(visibleSpan)) visible = bestVisible;
  if (visible === visibleSpan) return base;
  const widened = visible * marginSpan;
  return { min: centre - widened / 2, max: centre + widened / 2 };
}

/**
 * High−low of the bars the price fit must cover (A-037): the *visible*
 * bars, never the whole loaded history. When the visible window has no
 * bars — an empty or degenerate range, e.g. the chart had no width yet at
 * first paint so the initial view was zero-wide — the fallback covers
 * the bars the view is about to show: the last `widthPx / 6` bars at
 * TradingView's default 6px zoom, or the last 240 bars when the width is
 * not known yet. It must never fall back to all loaded bars: on a deep
 * history their extremes blow the price scale out (BTCUSD 1h fitted
 * 50,000–66,000 from the deep history instead of the visible
 * 50,700–64,500, leaving the candles small and flat in a big empty
 * lavender pane), and that blown-out fit then sticks until 50+ new bars
 * load. Returns null only when there are no bars at all.
 */
export function visibleFitRange(
  bars: CandlestickData<Time>[],
  vis: { from: number; to: number } | null,
  widthPx?: number,
): { low: number; high: number } | null {
  const win = vis ? visibleBarsRange(bars, vis.from, vis.to) : null;
  if (win) return win;
  if (bars.length === 0) return null;
  const count =
    widthPx != null && widthPx > 0 ? Math.max(1, Math.floor(widthPx / 6)) : 240;
  return visibleBarsRange(bars, bars.length - count, bars.length - 1);
}

/**
 * Bars across the pane at TradingView's default 6px zoom. A zero width
 * (the chart has not been laid out yet — first paint, hidden tab) means
 * the standard 240-bar default, never zero: a zero span set a zero-width
 * visible range, and the price fit then fell back to the whole loaded
 * history (A-037).
 */
export function defaultInitialBarSpan(widthPx: number): number {
  return widthPx > 0 ? widthPx / 6 : 240;
}

/** Short month names for the time-axis labels ("21 Oct", "Nov '26"). */
const AXIS_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * TradingView's time-axis label for one tick mark (measured live 26 Nov 2026):
 * intraday charts show day-of-month numbers at day boundaries ("21") and
 * 12-hour times ("06:00 PM", "07:00 AM", "12:00 PM") otherwise; daily and
 * longer charts show "21 Oct" at day boundaries, "Nov '26" at month
 * boundaries and the year at year boundaries. `type` is lightweight-charts'
 * TimeScaleTickMarkType (0 Year, 1 Month, 2 DayOfMonth, 3 Time,
 * 4 TimeWithSeconds). `timeSec` is the tick's time in chart seconds (already
 * shifted to the viewer's zone for intraday bars), so the UTC getters read
 * the wall clock. `hour12` is the 12-hour time-format preference.
 */
export function formatTimeAxisTick(timeSec: number, type: number, intraday: boolean, hour12: boolean): string {
  const d = new Date(timeSec * 1000);
  if (type === 2) {
    // Day boundary: just the day number on intraday charts (TradingView
    // shows "21", not "21 Nov"), "21 Oct" on daily and longer charts.
    return intraday ? String(d.getUTCDate()) : `${d.getUTCDate()} ${AXIS_MONTHS[d.getUTCMonth()]}`;
  }
  if (type === 1) return `${AXIS_MONTHS[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)}`;
  if (type === 0) return String(d.getUTCFullYear());
  // Time (3) and TimeWithSeconds (4).
  const hh = d.getUTCHours();
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  if (!hour12) {
    const t = `${String(hh).padStart(2, "0")}:${mm}`;
    return type === 4 ? `${t}:${ss}` : t;
  }
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  const ampm = hh < 12 ? "AM" : "PM";
  const t = `${String(h12).padStart(2, "0")}:${mm}`;
  return type === 4 ? `${t}:${ss} ${ampm}` : `${t} ${ampm}`;
}

/**
 * Half the crosshair time-axis pill's pixel width, plus a small margin
 * ("3 Dec 2026 3:45 PM" is ~140 px wide, so ~70 px each side). The pill
 * is drawn centred on the crosshair time, on top of the tick labels.
 */
export const CROSSHAIR_LABEL_HALF_PX = 80;

/**
 * Bughunt #7 (6 Dec 2026): the crosshair time-axis pill covers the tick
 * label nearest the crosshair. A tick whose centre falls within half the
 * pill's width of the crosshair time has its label hidden (the tick mark
 * itself stays); the label returns when the mouse leaves (crosshairTime
 * null). `secPerPx` comes from the visible range over the time-scale
 * width. Returns false when there is no crosshair or no usable scale.
 */
export function isTickHiddenByCrosshair(tickTimeSec: number, crosshairTimeSec: number | null, secPerPx: number): boolean {
  if (crosshairTimeSec == null || !(secPerPx > 0)) return false;
  return Math.abs(tickTimeSec - crosshairTimeSec) < CROSSHAIR_LABEL_HALF_PX * secPerPx;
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

/**
 * Whether a replay tick may re-anchor the view to the newest bar: only while
 * the view is anchored at the right edge — the newest bar sits at the right
 * margin, exactly where `scrollToLatest` leaves it. `showsLatest` alone is
 * true whenever the newest bar is anywhere on screen, so using it for the
 * replay follow snapped the view back to the top-right on every tick even
 * after the user had dragged the newest bar to the middle of the pane. A
 * manual pan moves the newest bar away from the edge and disengages the
 * follow; scrolling back to the edge re-engages it, as on TradingView. The
 * live tick path needs no such gate: it shifts the range by the bar growth,
 * which preserves the user's dragged offset. A null range (no view yet)
 * follows, so starting a replay still lands on the cursor bar.
 */
export function replayFollowsAtEdge(
  range: { from: number; to: number } | null,
  barCount: number,
  margin: number,
): boolean {
  if (!range || barCount === 0) return true;
  const last = barCount - 1;
  return range.to >= last - 1.5 && range.to <= last + margin + 1;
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
export function toIndicatorCandles(candles: CandlestickData<Time>[], volumeData?: readonly { time: Time; value: number }[]): CandleData[] {
  const volumes = new Map(volumeData?.map((v) => [v.time, v.value]));
  return candles.map((c) => ({
    time: c.time as number,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: volumes.get(c.time),
  }));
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

