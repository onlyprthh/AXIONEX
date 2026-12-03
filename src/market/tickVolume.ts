/**
 * Genuine historical FX tick volume for fixed-range and anchored volume
 * profiles (GitHub issue #20).
 *
 * Deriv's candle responses carry OHLC but no volume, so a volume profile
 * over Deriv FX / metals has nothing to draw. Deriv's `ticks_history`
 * with `style: "ticks"` returns the quote ticks themselves — one record
 * per price change, irregular, no fixed sampling — and a tick count per
 * price bin is a genuine observed quantity, unlike a fabricated volume.
 *
 * This module is pure: counting, coverage, provenance and labelling, plus
 * the bounded backwards paging over an injected page fetcher. It never
 * touches a socket, never writes into `Candle.volume` or the volume
 * histogram, and never invents a value for a bar with no ticks — such a
 * bar contributes nothing and is counted as uncovered.
 *
 * A "tick" here is a Deriv quote tick. Tick volume is a count of observed
 * price changes, NOT traded volume: it must never be labelled "Volume"
 * and must never be mixed with traded volume in one profile or one label.
 */

import { barEndSec } from "./timeframes.ts";
import { developingProfileLevel, fixedSizeRows, profileLevelIndices, tickAlignedRows, type DevelopingProfileLevel } from "./profileRows.ts";
import { TICK_PAGE_COUNT, TICK_MAX_PAGES, TICK_MAX_TICKS, type DerivTick, type TickPageFetcher } from "./tickHistory.ts";
export { TICK_PAGE_COUNT, TICK_MAX_PAGES, TICK_MAX_TICKS } from "./tickHistory.ts";
export type { DerivTick, DerivTickPage, TickHistoryRequest, TickPageFetcher } from "./tickHistory.ts";

export interface TickGap {
  from: number;
  to: number;
  reason: string;
}

/**
 * Provenance for a tick backfill, stored on the tick-cache entry and
 * surfaced to the renderer. The persisted drawing keeps only its
 * points/settings, per the existing model — provenance lives here.
 */
export interface TickVolumeProvenance {
  source: "deriv-ticks";
  /** Provider that served the ticks (always "deriv" today — the only tick source). */
  provider: string;
  derivSymbol: string;
  rangeStart: number;
  rangeEnd: number;
  tickCount: number;
  firstTickTime: number | null;
  lastTickTime: number | null;
  coveredBars: number;
  rangeBars: number;
  coveredSeconds: number;
  rangeSeconds: number;
  gaps: TickGap[];
  requestsUsed: number;
  truncated: boolean;
  /** Full pages may omit ticks sharing their oldest second. */
  uncertainBoundarySeconds?: readonly number[];
  fetchedAt: number;
  /** True when the drawn range extends beyond the loaded bars (the
   *  effective range was narrowed to what is loaded). */
  drawnRangeTruncated: boolean;
}

/** One price row of a volume profile. */
export interface VolumeProfileShape {
  hi: number;
  lo: number;
  rowH: number;
  up: number[];
  down: number[];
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

/** A profile built from Deriv quote ticks. `up`/`down` hold tick counts. */
export interface TickVolumeProfile extends VolumeProfileShape {
  kind: "tick";
  /** Ticks counted per chart-timeframe bar, same order as `bars`. */
  perBarTicks: number[];
  provenance: TickVolumeProvenance;
}

/**
 * What the renderer holds per profile drawing: the last good profile
 * (kept stale while a refetch is in flight) plus the fetch state.
 */
export interface TickProfileSnapshot {
  calculationKey?: string;
  status: "loading" | "ready" | "error";
  profile: TickVolumeProfile | null;
  provenance: TickVolumeProvenance | null;
  error?: string;
}

/** Exact labels. Tick-derived profiles say "Tick volume" — never "Volume". */
export const TICK_VOLUME_TOOLTIP =
  "Tick count from Deriv quote ticks — not traded volume.";

export function tickVolumeTitle(provenance: TickVolumeProvenance): string {
  return `Tick volume · ${provenance.tickCount} ticks`;
}

export function tickCoverageLine(provenance: TickVolumeProvenance): string {
  // A floored % could still print 100% while a full page silently lost
  // ticks sharing its oldest second (see backfillTicks), so the line no
  // longer claims a percentage at all.
  return `· ${provenance.coveredBars}/${provenance.rangeBars} bars with ticks · history completeness unverified`;
}

export function tickPartialLine(provenance: TickVolumeProvenance): string | null {
  const boundaries = provenance.uncertainBoundarySeconds?.length ?? 0;
  if (boundaries) return `Partial — ticks may be missing at ${boundaries} page boundaries`;
  if (!provenance.truncated && provenance.gaps.length === 0 && !provenance.drawnRangeTruncated) return null;
  const tail = provenance.drawnRangeTruncated ? " · drawn range extends beyond loaded bars" : "";
  return `Partial — ${provenance.tickCount} ticks, ${provenance.gaps.length} gaps${tail}`;
}

const SPAN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Which slice of the drawn range the ticks actually cover, e.g.
 * "Covers 22 Oct 2026 23:26 → 23 Oct 2026 00:00 UTC". Null when the
 * profile covers every bar (nothing is partial) or no tick was observed
 * at all — the line exists so a partial profile never reads as if its
 * ticks spanned the whole drawn range.
 */
export function tickCoveredSpanLine(provenance: TickVolumeProvenance): string | null {
  const { firstTickTime, lastTickTime, coveredBars, rangeBars } = provenance;
  if (firstTickTime == null || lastTickTime == null) return null;
  if (coveredBars >= rangeBars && !provenance.truncated) return null;
  const fmt = (sec: number): string => {
    const d = new Date(sec * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getUTCDate()} ${SPAN_MONTHS[d.getUTCMonth()]!} ${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  };
  return `Covers ${fmt(firstTickTime)} → ${fmt(lastTickTime)} UTC`;
}

export interface ProfileBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/**
 * The time range a profile drawing covers, in unix seconds. Fixed-range
 * profiles use their two points; anchored profiles run from their anchor
 * to the last loaded bar. Null when the drawing has no usable points.
 */
export function profileRange(
  drawing: { type: string; points?: { time: number }[]; time?: number; time2?: number; profileExtendRight?: boolean },
  lastBarTime: number | null,
): { start: number; end: number } | null {
  const pts = drawing.points?.length ? drawing.points : drawing.time == null ? [] :
    [{ time: drawing.time }, ...(drawing.time2 == null ? [] : [{ time: drawing.time2 }])];
  if (drawing.type === "avp") {
    const anchor = pts[0]?.time;
    if (anchor == null || lastBarTime == null || !Number.isFinite(anchor)) return null;
    // A saved anchor after the replay's last bar is still the start. Reversing
    // it includes observed data before the anchor and defeats the cutoff.
    return { start: anchor, end: Math.max(anchor, lastBarTime) };
  }
  if (drawing.type === "frvp") {
    const a = pts[0]?.time;
    const b = pts[1]?.time;
    if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) return null;
    // TradingView's Extend Right keeps building the profile with every
    // candle to the right of the second coordinate — the tick range runs
    // to the last loaded bar, matching the traded range in resolveDrawing.
    const end = drawing.profileExtendRight && lastBarTime != null ? Math.max(a, b, lastBarTime) : Math.max(a, b);
    return { start: Math.min(a, b), end };
  }
  return null;
}

/**
 * The effective tick range for a drawn range: the bars it covers and the
 * inclusive end second. A drawn end is a bar's open time (an avp ends at
 * the last bar's open), but the traded profile covers that whole bar, so
 * the tick range runs to the close of the last bar in range — otherwise
 * the last bar could only ever be covered by a tick in its first second.
 * The first bar is the one containing the drawn start, so a mid-bar
 * start still counts that bar's in-range ticks.
 */
export function effectiveTickRange<B extends ProfileBar>(
  range: { start: number; end: number },
  bars: readonly B[],
  timeframe: string,
): { start: number; end: number; rangeBars: B[] } {
  // Bar ends are calendar-correct (barEndSec): a nominal 30-day month span
  // drops Jan 31 ticks and leaks Mar 1 ticks into February (issue #20).
  const barEnd = (b: B): number => barEndSec(b.time, timeframe);
  const rangeBars = bars.filter((b) => barEnd(b) > range.start && b.time <= range.end);
  const last = rangeBars[rangeBars.length - 1];
  return {
    start: rangeBars[0] ? Math.max(range.start, rangeBars[0].time) : range.start,
    end: last ? barEnd(last) - 1 : range.end,
    rangeBars,
  };
}

/**
 * True when at least one bar in the range carries real traded volume.
 * A bar with volume 0 still counts: the provider supplied a value, so
 * the range is a traded-volume range and tick backfill must never run
 * for it — the two must never be mixed in one profile.
 */
export function rangeHasTradedVolume(
  bars: readonly { volume?: number }[],
): boolean {
  return bars.some(
    (b) =>
      typeof b.volume === "number" &&
      Number.isFinite(b.volume) &&
      b.volume >= 0,
  );
}

export interface BackfillDecision {
  fetch: boolean;
  reason: string;
}
/**
 * The no-fetch gate, kept pure so it is unit-testable: fetch ticks only
 * when the range bars carry no traded volume and the chart can actually
 * fetch ticks. The tick source is chosen per symbol (Deriv serves the
 * frx* tick history), NOT per candle provider: a volume profile is a
 * drawing tool, and like every other drawing tool it must keep working
 * when the candle feed fails over to another provider (e.g. Biquote
 * serving the bars while Deriv still serves the ticks). Gating on the
 * candle provider left the drawing permanently "Volume data unavailable"
 * on a failover chart even though its own data source was reachable.
 * Never on chart load, interval change, symbol change or a watchlist
 * tick when no profile is active — the caller only invokes this for a
 * profile drawing.
 */
export function decideProfileBackfill(args: {
  canFetchTicks: boolean;
  rangeBarsHaveVolume: boolean;
}): BackfillDecision {
  if (args.rangeBarsHaveVolume)
    return { fetch: false, reason: "range already carries traded volume" };
  if (!args.canFetchTicks)
    return { fetch: false, reason: "no tick-history fetcher for this feed" };
  return { fetch: true, reason: "range without traded volume" };
}

export interface BackfillResult {
  /** All observed ticks in [start, end], ascending by time. */
  ticks: DerivTick[];
  requestsUsed: number;
  /** True when the tick/page budget ran out before `start` was reached. */
  truncated: boolean;
  /** Provider id that served the ticks (from the first page's stamp),
   * so the profile provenance names the tick source, not the candle
   * provider. Undefined when the fetcher did not stamp a page. */
  tickProvider?: string;
  uncertainBoundarySeconds?: readonly number[];
}

/**
 * Walk a [start, end] range backwards in pages of TICK_PAGE_COUNT,
 * chaining `end = oldestTick − 1` until `start` is reached or the budget
 * (TICK_MAX_PAGES pages / TICK_MAX_TICKS ticks) is hit. Requests are
 * serial, so a >60-day-old range stays inside Deriv's 30 req/min bucket.
 *
 * No `adjust_start_time`: the window is requested exactly as given, so a
 * closed-market stretch comes back empty and is recorded as uncovered
 * instead of silently shifting the window.
 *
 * A short page is NEVER proof the window is exhausted. Deriv's new API
 * silently caps a `ticks_history` response at 2,000 ticks and returns
 * the latest ticks before `end` (verified live 29 Nov 2026: count=5000
 * and count=2000 over a 31-day GBPUSD window both returned the latest
 * 2,000 ticks, spanning only the last 33 minutes). The old code stopped
 * after that first short page, so every long-range profile was built
 * from ~2,000 ticks in the newest few bars and rendered 0 on every
 * other row. Only a page that returns NO ticks proves there is nothing
 * older in the window — so paging continues past short pages until an
 * empty page, `start` is reached, or the budget runs out. Any
 * unreturned sub-range is missing coverage, never zero.
 */
export async function backfillTicks(
  fetchPage: TickPageFetcher,
  args: {
    symbol: string;
    start: number;
    end: number;
    signal?: AbortSignal;
    /**
     * Called after each page lands, with the ticks accumulated so far.
     * Lets the caller paint a partial profile after the first page
     * instead of waiting for a 25-page walk on a slow feed — the
     * profile densifies as pages arrive. A throwing callback must never
     * kill the walk, so it is invoked defensively.
     */
    onProgress?: (partial: BackfillResult) => void;
  },
): Promise<BackfillResult> {
  const all: DerivTick[] = [];
  let pageEnd = args.end;
  let requestsUsed = 0;
  let truncated = false;
  let tickProvider: string | undefined;
  const uncertainBoundarySeconds: number[] = [];
  for (let page = 0; page < TICK_MAX_PAGES; page++) {
    if (pageEnd < args.start) break;
    args.signal?.throwIfAborted();
    let received: DerivTick[];
    requestsUsed++;
    try {
      const result = await fetchPage(
        { symbol: args.symbol, start: args.start, end: pageEnd, count: TICK_PAGE_COUNT },
        args.signal,
      );
      received = result.ticks;
      // The tick source is stamped on the first page; every page of one
      // walk comes from the same fetcher.
      if (tickProvider === undefined) tickProvider = result.provider;
    } catch (error) {
      args.signal?.throwIfAborted();
      if (!all.length) throw error;
      // Keep genuine observations from completed pages, but never present
      // a failed older request as complete coverage.
      truncated = true;
      break;
    }
    args.signal?.throwIfAborted();
    const ticks = received.filter(t => Number.isFinite(t.time) && Number.isFinite(t.price) &&
      t.price > 0 && t.time >= args.start && t.time <= pageEnd);
    if (ticks.length !== received.length) {
      all.push(...ticks);
      truncated = true;
      break;
    }
    if (ticks.length === 0) break; // empty page: nothing older in the window
    // The server returns the latest ticks in the window; keep the walk
    // moving to strictly older ticks only. A short page does NOT end the
    // walk (see the doc comment): Deriv caps responses at 2,000 ticks,
    // so a 2,000-tick page is a full page at the server cap.
    const oldest = Math.min(...ticks.map((t) => t.time));
    all.push(...ticks);
    // Seconds are the finest cursor provided by this feed. Continuing at
    // oldest - 1 cannot recover further ticks at the boundary second.
    uncertainBoundarySeconds.push(oldest);
    // Stream the partial result: the first page already paints a real
    // (if thin) profile instead of a "Loading…" box for the whole walk.
    if (args.onProgress) {
      try {
        args.onProgress({
          ticks: [...all].sort((a, b) => a.time - b.time),
          requestsUsed,
          truncated: false,
          ...(tickProvider !== undefined ? { tickProvider } : {}),
          ...(uncertainBoundarySeconds.length ? { uncertainBoundarySeconds: [...uncertainBoundarySeconds] } : {}),
        });
      } catch {
        // A progress callback must never kill the walk.
      }
    }
    if (oldest <= args.start) break; // start reached: complete, even at exactly 50,000 ticks
    if (all.length >= TICK_MAX_TICKS) {
      truncated = true;
      break;
    }
    pageEnd = oldest - 1;
    if (page === TICK_MAX_PAGES - 1) truncated = true;
  }
  // Chronological order for the direction convention; Array.sort is
  // stable, so ticks sharing one epoch second keep the server's order.
  // Never dedupe by second: several ticks can share one second and each
  // one counts.
  all.sort((a, b) => a.time - b.time);
  return {
    ticks: all.slice(0, TICK_MAX_TICKS), requestsUsed, truncated,
    ...(tickProvider !== undefined ? { tickProvider } : {}),
    ...(uncertainBoundarySeconds.length ? { uncertainBoundarySeconds } : {}),
  };
}

export interface TickProfileInput {
  ticks: readonly DerivTick[];
  /** Chart-timeframe bars covering the range, oldest first. */
  bars: readonly ProfileBar[];
  /** Chart timeframe (string): bar spans are calendar bars, not nominal seconds. */
  timeframe: string;
  rows?: number;
  valueArea?: number;
  tickSize?: number;
  derivSymbol: string;
  /** Provider that served the ticks. */
  provider: string;
  rangeStart: number;
  rangeEnd: number;
  /** Drawn range before narrowing to the loaded bars (for the Partial label). */
  drawnRange?: { start: number; end: number };
  /** Inclusive last usable second (replay cursor): ticks after it are excluded. */
  cutoff?: number;
  requestsUsed: number;
  truncated: boolean;
  uncertainBoundarySeconds?: readonly number[];
  /** Ticks-per-row layout (rows of `rowSize` price units from the range low). */
  rowLayout?: "rows" | "ticksPerRow";
  rowSize?: number;
  fetchedAt: number;
}

/**
 * Count ticks into the profile's price rows over the chart-timeframe bars.
 *
 * Two levels: (1) time coverage — a bar is covered iff ≥ 1 tick falls in
 * [barTime, barTime + tf); (2) price bins — each tick adds 1 to the row
 * containing its price. Up/down follows the tick direction against the
 * previous observed tick (up if the price rose, down if it fell; an
 * unchanged price inherits the previous direction, and the first observed
 * tick counts as up — a tick-count convention, not order flow). Ticks
 * outside [rangeStart, rangeEnd] are excluded: they belong to the next
 * fetch, not this profile (replay cutoff). Bars with zero ticks
 * contribute nothing and are counted as uncovered.
 *
 * Returns a null profile (with full provenance) when no tick falls in the
 * range, so the renderer can say so instead of fabricating a POC.
 */
export function tickVolumeProfile(input: TickProfileInput): {
  profile: TickVolumeProfile | null;
  provenance: TickVolumeProvenance;
} {
  const rows =
    Number.isFinite(input.rows) && input.rows != null
      ? Math.max(1, Math.min(500, Math.round(input.rows)))
      : 24;
  const vaPercent =
    Number.isFinite(input.valueArea) && input.valueArea != null
      ? Math.max(1, Math.min(100, input.valueArea))
      : 60;
  const valid = input.bars.filter(
    (b) =>
      [b.open, b.high, b.low, b.close].every(Number.isFinite) &&
      b.high >= b.low &&
      b.open >= b.low &&
      b.open <= b.high &&
      b.close >= b.low &&
      b.close <= b.high,
  );
  const rangeBars = input.bars.length;
  // Inclusive seconds: rangeEnd is the last covered second, so a fully
  // covered range has coveredSeconds === rangeSeconds (never rangeSeconds + 1).
  const rangeSeconds = Math.max(0, input.rangeEnd - input.rangeStart + 1);
  const perBarTicks = new Array<number>(rangeBars).fill(0);
  const gaps: TickGap[] = [];
  let coveredBars = 0;

  // Time coverage first, from the bar grid alone: a bar is covered iff
  // at least one in-range tick lands in its span. Bar spans are calendar
  // bars (barEndSec), not nominal seconds.
  const inRange = input.ticks.filter(
    (t) =>
      Number.isFinite(t.time) &&
      Number.isFinite(t.price) &&
      t.time >= input.rangeStart &&
      t.time <= input.rangeEnd &&
      t.time <= (input.cutoff ?? input.rangeEnd),
  );
  const barIndex = (time: number): number => {
    // Bars are ascending; find the bar whose [time, barEnd) holds it.
    let lo = 0;
    let hi = input.bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const start = input.bars[mid]!.time;
      if (time < start) hi = mid - 1;
      else if (time >= barEndSec(start, input.timeframe)) lo = mid + 1;
      else return mid;
    }
    return -1;
  };
  for (const t of inRange) {
    const i = barIndex(t.time);
    if (i >= 0) perBarTicks[i]!++;
  }
  // Covered time is the overlap of each covered bar's span with the
  // range ([rangeStart, rangeEnd + 1) in continuous time — rangeEnd is
  // the inclusive last second), so a partially covered edge bar only
  // contributes its in-range seconds. Maximal runs of uncovered bars
  // become the reported gaps, clipped to the range. A gap is "no ticks
  // observed" — never a claim the market was closed.
  let coveredSeconds = 0;
  for (let i = 0; i < rangeBars; i++) {
    if (perBarTicks[i]! <= 0) continue;
    coveredBars++;
    const spanStart = input.bars[i]!.time;
    coveredSeconds +=
      Math.min(barEndSec(spanStart, input.timeframe), input.rangeEnd + 1) - Math.max(spanStart, input.rangeStart);
  }
  let runStart = -1;
  for (let i = 0; i < rangeBars; i++) {
    if (perBarTicks[i]! > 0) {
      if (runStart >= 0) {
        gaps.push({
          from: Math.max(input.bars[runStart]!.time, input.rangeStart),
          to: Math.min(barEndSec(input.bars[i - 1]!.time, input.timeframe), input.rangeEnd + 1),
          reason: "no ticks observed",
        });
        runStart = -1;
      }
    } else if (runStart < 0) {
      runStart = i;
    }
  }
  if (runStart >= 0) {
    gaps.push({
      from: Math.max(input.bars[runStart]!.time, input.rangeStart),
      to: Math.min(barEndSec(input.bars[rangeBars - 1]!.time, input.timeframe), input.rangeEnd + 1),
      reason: "no ticks observed",
    });
  }
  const provenance: TickVolumeProvenance = {
    source: "deriv-ticks",
    provider: input.provider,
    derivSymbol: input.derivSymbol,
    rangeStart: input.rangeStart,
    rangeEnd: input.rangeEnd,
    tickCount: inRange.length,
    firstTickTime: inRange.length ? inRange[0]!.time : null,
    lastTickTime: inRange.length ? inRange[inRange.length - 1]!.time : null,
    coveredBars,
    rangeBars,
    coveredSeconds,
    rangeSeconds,
    gaps,
    requestsUsed: input.requestsUsed,
    truncated: input.truncated,
    uncertainBoundarySeconds: input.uncertainBoundarySeconds,
    fetchedAt: input.fetchedAt,
    drawnRangeTruncated:
      input.drawnRange != null &&
      (input.drawnRange.start < input.rangeStart || input.drawnRange.end > input.rangeEnd),
  };

  if (!valid.length || inRange.length === 0) return { profile: null, provenance };

  let hi = -Infinity;
  let lo = Infinity;
  const observedThrough = Math.min(input.rangeEnd, input.cutoff ?? input.rangeEnd);
  for (const b of valid) {
    if (b.time < input.rangeStart || barEndSec(b.time, input.timeframe) - 1 > observedThrough) continue;
    hi = Math.max(hi, b.high);
    lo = Math.min(lo, b.low);
  }
  // Count each quote at its own price even when the visible candle is stale
  // or contains prices from outside the selected time window.
  for (const tick of inRange) {
    hi = Math.max(hi, tick.price);
    lo = Math.min(lo, tick.price);
  }
  let rowCount = rows;
  if (input.rowLayout === "ticksPerRow" && Number.isFinite(input.rowSize) && input.rowSize! > 0 && hi > lo) {
    rowCount = Math.max(1, Math.min(500, Math.ceil((hi - lo) / input.rowSize! - 1e-9)));
  }
  if (hi === lo) {
    const step =
      Number.isFinite(input.tickSize) && input.tickSize != null && input.tickSize > 0
        ? input.tickSize
        : Math.max(Math.abs(lo) * 1e-8, 1e-8);
    lo -= step / 2;
    hi += step / 2;
    rowCount = 1;
  }
  // Number-of-Rows tick-rounding (same rule as the traded path): rows
  // mode aligns to whole ticks and may exceed the request; ticks-per-row
  // mode is already tick-based.
  let rowH: number;
  if (input.rowLayout === "ticksPerRow" && Number.isFinite(input.rowSize) && input.rowSize! > 0) {
    const grid = fixedSizeRows(hi, lo, input.rowSize!);
    rowCount = grid.rows;
    rowH = grid.rowH;
  } else {
    const aligned = tickAlignedRows(hi, lo, rowCount, input.tickSize ?? NaN);
    if (aligned != null) {
      rowCount = aligned.rows;
      rowH = aligned.rowH;
    } else {
      rowH = (hi - lo) / rowCount;
    }
  }
  if (!(rowH > 0) || !Number.isFinite(rowH)) return { profile: null, provenance };
  const up = new Array<number>(rowCount).fill(0);
  const down = new Array<number>(rowCount).fill(0);
  const index = (price: number) =>
    Math.max(0, Math.min(rowCount - 1, Math.floor((price - lo) / rowH)));
  const developing: DevelopingProfileLevel[] = [];
  const stride = Math.max(1, Math.ceil(inRange.length / 256));
  let prevPrice: number | null = null;
  let prevUp = true;
  for (let i = 0; i < inRange.length; i++) {
    const t = inRange[i]!;
    let isUp: boolean;
    if (prevPrice === null) isUp = true; // first observed tick: no prior price
    else if (t.price > prevPrice) isUp = true;
    else if (t.price < prevPrice) isUp = false;
    else isUp = prevUp; // unchanged price inherits the previous direction
    (isUp ? up : down)[index(t.price)]!++;
    prevPrice = t.price;
    prevUp = isUp;
    if (i === 0 || i === inRange.length - 1 || i % stride === 0) {
      const level = developingProfileLevel(up, down, vaPercent, lo, rowH, t.time);
      if (level) developing.push(level);
    }
  }
  const total = up.map((u, i) => u + down[i]!);
  const levels = profileLevelIndices(total, vaPercent);
  if (!levels) return { profile: null, provenance };
  const { poc, vaLow, vaHigh } = levels;
  return {
    profile: {
      kind: "tick",
      hi,
      lo,
      rowH,
      up,
      down,
      poc,
      pocPrice: lo + (poc + 0.5) * rowH,
      vaLow,
      vaHigh,
      vaHighPrice: lo + (vaHigh + 1) * rowH,
      vaLowPrice: lo + vaLow * rowH,
      coveredBars,
      rangeBars,
      perBarTicks,
      developing,
      provenance,
    },
    provenance,
  };
}
