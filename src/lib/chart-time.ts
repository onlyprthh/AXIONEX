/**
 * The chart shows times in the viewer's own timezone, as TradingView does by
 * default. lightweight-charts has no timezone option and reads every time as
 * UTC, so intraday bar times are shifted by the local UTC offset on the way
 * into the chart ("chart time") and back on the way out. Daily and longer
 * bars are dates and are never shifted at the chart boundary — but their
 * DISPLAYED date/time still has to read in the chart zone (a 2D bar opening
 * 22:00 UTC is 03:30 the next day in Asia/Calcutta), so the display
 * formatters shift them with `toWallClockSec` below. Everything outside the
 * chart (data, drawings, orders, replay) stays in real UTC seconds; only
 * the chart boundary converts.
 */

let shifting = true;

/** Turn the shift on for intraday intervals, off for daily and longer. */
export function setChartTimeShift(intraday: boolean): void {
  shifting = intraday;
}

/**
 * IANA timezone the chart renders in, or null for the viewer's own zone
 * (TradingView's default, "local"). Set from the Symbol settings tab; an
 * unknown zone falls back to local rather than throwing.
 */
let chartTimezone: string | null = null;

/** Render the chart in `zone` (IANA name, "UTC") or the viewer's zone (null). */
export function setChartTimezone(zone: string | null): void {
  if (!zone) {
    chartTimezone = null;
    return;
  }
  try {
    // Throws for unknown zones — fall back to local instead of breaking the chart.
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    chartTimezone = zone;
  } catch {
    chartTimezone = null;
  }
}

/**
 * UTC offset in seconds of `zone` at a UTC instant (DST-aware), via
 * Intl.DateTimeFormat — the same parts-based computation browsers use.
 * The formatter is cached per zone: constructing one per call showed up as
 * a hotspot (creating it costs ~0.1ms, and time conversions run on every
 * pointer move and tick), so it is built once and reused.
 */
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();
export function zoneOffsetSec(utcSec: number, zone: string): number {
  let fmt = zoneFormatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    zoneFormatters.set(zone, fmt);
  }
  const date = new Date(utcSec * 1000);
  const parts = fmt.formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  // The wall-clock reading in the zone, interpreted as UTC, minus the instant.
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) / 1000;
  return asUtc - utcSec;
}

/** The viewer's UTC offset in seconds at a UTC instant (DST-aware). */
export function localOffsetSec(utcSec: number): number {
  if (chartTimezone) return zoneOffsetSec(utcSec, chartTimezone);
  return -new Date(utcSec * 1000).getTimezoneOffset() * 60;
}

/** Real UTC seconds → the time handed to lightweight-charts. */
export function toChartTime(utcSec: number): number {
  return shifting ? utcSec + localOffsetSec(utcSec) : utcSec;
}

/** A time from lightweight-charts → real UTC seconds. */
export function fromChartTime(chartSec: number): number {
  if (!shifting) return chartSec;
  const guess = chartSec - localOffsetSec(chartSec);
  return chartSec - localOffsetSec(guess);
}

/**
 * Chart seconds → seconds whose UTC fields read the chart-zone wall clock,
 * for DISPLAY formatting only (Data window, time-axis labels, crosshair).
 * Intraday chart seconds arrive already shifted by the pane clock, so they
 * pass through untouched; daily and longer bars carry raw UTC (the pane
 * clock returns offset 0 for them), so shift them by the chart zone here.
 * DST-aware: the offset is taken at the bar's own instant, not now. The
 * value is only ever fed to UTC-getter formatters — never back into the
 * chart, the aggregation, or a `from()` conversion.
 */
export function toWallClockSec(chartSec: number, subDaily: boolean): number {
  return subDaily ? chartSec : chartSec + localOffsetSec(chartSec);
}

/** The viewer's offset as TradingView writes it: "UTC+8", "UTC−5:30", "UTC". */
export function utcOffsetLabel(at = Date.now() / 1000): string {
  // Round to whole minutes: callers pass millisecond-precision instants
  // (Date.now() / 1000), and the zone path subtracts the fractional instant,
  // which used to leak a fractional minute ("UTC+5:29.99…") into the label.
  const off = Math.round(localOffsetSec(at) / 60);
  if (off === 0) return "UTC";
  const sign = off > 0 ? "+" : "−";
  const h = Math.floor(Math.abs(off) / 60);
  const m = Math.abs(off) % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

/** Independent chart clock. Persistent drawings use UTC; each pane owns its
 * display-time conversion, including when another pane changes interval. */
export type ChartClock={to:(utc:number)=>number;from:(time:number)=>number};
export function createChartClock(intraday:boolean,zone:string|null):ChartClock{
  const offset=(utc:number)=>{if(!intraday)return 0;try{return zone?zoneOffsetSec(utc,zone):-new Date(utc*1000).getTimezoneOffset()*60;}catch{return -new Date(utc*1000).getTimezoneOffset()*60;}};
  return {to:utc=>utc+offset(utc),from:time=>{const guess=time-offset(time);return time-offset(guess);}};
}
const clocks=new WeakMap<object,ChartClock>();
export function registerChartClock(owner:object,clock:ChartClock):void{clocks.set(owner,clock);}
export function chartClockFor(owner:object|null|undefined):ChartClock{return (owner?clocks.get(owner):undefined)??{to:toChartTime,from:fromChartTime};}

/** TimeSpanFormatter: every non-zero unit, "1d 2h 5m 3s". */
export function tvTimeSpan(seconds: number): string {
  const neg = seconds < 0;
  let e = Math.abs(seconds);
  const d = Math.floor(e / 86400);
  e -= 86400 * d;
  const h = Math.floor(e / 3600);
  e -= 3600 * h;
  const m = Math.floor(e / 60);
  e -= 60 * m;
  let out = "";
  if (d) out += `${d}d `;
  if (h) out += `${h}h `;
  if (m) out += `${m}m `;
  if (e) out += `${Math.round(e)}s `;
  if (!out) out = "0s ";
  if (neg) out = `-${out}`;
  return out.trim();
}
