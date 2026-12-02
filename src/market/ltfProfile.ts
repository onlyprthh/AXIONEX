/**
 * TradingView's lower-timeframe (LTF) volume-profile calculation
 * (FRVP / AVP help pages, "Volume Profile Indicators: basic concepts").
 *
 * A profile over a range does not have to be built from the chart's own
 * bars: TradingView walks a ladder of finer timeframes until the range
 * holds fewer than 5000 bars, and builds the profile from those bars —
 * so a 199-day range on a 1D chart is profiled from ~4,770 hourly bars
 * instead of 199 daily bars. That is the depth mechanism behind a dense
 * profile on a high timeframe.
 *
 * FRVP ladder: 1, 5, 15, 30, 60, 240, 1D. AVP ladder: 1, 3, 5, 15, 30,
 * 60, 240, 1D. If the range totals 5 minutes or less, or any
 * second-based timeframe is used, data comes from 1S regardless — 1S
 * candles are impossible via Deriv (60 s minimum granularity), so a 1S
 * selection never attempts a candle fetch (the tick path already counts
 * ticks at per-second resolution; the traded path falls back to the
 * chart bars). On futures/spread charts one step below the current
 * timeframe is used. Limited LTF history deep in history falls back to
 * the chart timeframe.
 *
 * This module is pure: ladder selection, provenance and labelling. The
 * fetch lives in useProfileTickBackfill, which hands the computed
 * profile to the primitive as a snapshot — the same shape as the tick
 * backfill (issue #20). Nothing here fabricates volume: LTF bars are
 * real provider candles, and a failed or empty fetch falls back to the
 * chart bars with an honest label, never to invented values.
 *
 * Completeness is VERIFIED, not declared (2 Dec 2026, owner's GBPUSD 1m
 * FRVP: the tooltip used to say "Lower-timeframe history completeness
 * unverified" on every LTF profile, because nothing ever checked the
 * fetched series). verifyLtfCompleteness walks the fetched bars and
 * counts a gap as missing only where the chart's own bars prove data
 * should exist there: a gap no chart bar covers is a session/weekend
 * break, not missing history. Only provably missing bars are labelled
 * partial — a complete series carries no completeness line at all.
 */

import type { VolumeProfileResult } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { barEndSec } from "./timeframes.ts";

/** TradingView's bar-count ceiling for one LTF step. */
export const LTF_MAX_BARS = 5000;

/** FRVP ladder, finest first (minutes as seconds). */
export const FRVP_LADDER_SEC = [60, 300, 900, 1800, 3600, 14400, 86400] as const;
/** AVP ladder, finest first — includes 3m, which FRVP skips. */
export const AVP_LADDER_SEC = [60, 180, 300, 900, 1800, 3600, 14400, 86400] as const;

export function ltfTimeframe(granularitySec: number): string {
  switch (granularitySec) {
    case 1: return "1s";
    case 60: return "1m";
    case 180: return "3m";
    case 300: return "5m";
    case 900: return "15m";
    case 1800: return "30m";
    case 3600: return "1h";
    case 14400: return "4h";
    case 86400: return "1d";
    default: return `${Math.round(granularitySec / 60)}m`;
  }
}

export interface LtfSelection {
  granularitySec: number;
  timeframe: string;
  estimatedBars: number;
  /** True when even 1D leaves ≥5000 bars: the fetch is capped at 5000. */
  capped: boolean;
  reason: string;
}

/**
 * Pick the LTF granularity for a profile range, or null when the chart
 * timeframe is already as fine as the ladder would choose (no LTF fetch
 * can improve the profile). `rangeEndSec` is the inclusive last second.
 */
export function selectLtfGranularity(args: {
  tool: "frvp" | "avp";
  rangeStartSec: number;
  rangeEndSec: number;
  chartIntervalSec: number;
  isSecondBased?: boolean;
  isFuturesOrSpread?: boolean;
}): LtfSelection | null {
  const { tool, chartIntervalSec } = args;
  const spanSec = args.rangeEndSec - args.rangeStartSec + 1;
  if (!(spanSec > 0) || !(chartIntervalSec > 0)) return null;
  const ladder: readonly number[] = tool === "avp" ? AVP_LADDER_SEC : FRVP_LADDER_SEC;

  // Second-based chart, or a range of 5 minutes or less: 1S regardless.
  if (args.isSecondBased || spanSec <= 300) {
    return { granularitySec: 1, timeframe: "1s", estimatedBars: spanSec, capped: false, reason: "second-based" };
  }

  // Futures / spread charts use one step below the current timeframe.
  if (args.isFuturesOrSpread) {
    const idx = ladder.indexOf(chartIntervalSec);
    const finer = idx > 0 ? ladder[idx - 1]! : null;
    if (finer == null || finer >= chartIntervalSec) return null;
    return {
      granularitySec: finer,
      timeframe: ltfTimeframe(finer),
      estimatedBars: Math.ceil(spanSec / finer),
      capped: false,
      reason: "futures/spread one step below chart timeframe",
    };
  }

  for (const g of ladder) {
    const estimatedBars = Math.ceil(spanSec / g);
    if (estimatedBars < LTF_MAX_BARS) {
      if (g >= chartIntervalSec) return null;
      return { granularitySec: g, timeframe: ltfTimeframe(g), estimatedBars, capped: false, reason: "ladder" };
    }
  }
  // Even 1D leaves ≥5000 bars: use 1D and report the cap honestly.
  if (86400 >= chartIntervalSec) return null;
  return {
    granularitySec: 86400,
    timeframe: "1d",
    estimatedBars: Math.ceil(spanSec / 86400),
    capped: true,
    reason: "range exceeds 5000 bars even at 1D",
  };
}

/** Provenance for an LTF profile, stored on the snapshot and surfaced to the renderer. */
export interface LtfProvenance {
  source: "ltf-candles";
  provider: string;
  symbol: string;
  granularitySec: number;
  timeframe: string;
  chartTimeframe: string;
  rangeStart: number;
  rangeEnd: number;
  barCount: number;
  estimatedBars: number;
  capped: boolean;
  fetchedAt: number;
  /** Result of verifyLtfCompleteness over the fetched bars: true only
   * when the series was actually checked and no bar is provably missing. */
  complete: boolean;
  /** Bars provably missing (see verifyLtfCompleteness); 0 when complete. */
  missingBars: number;
}

/** One run of provably missing LTF bars: [from, to) in epoch seconds. */
export interface LtfGap {
  from: number;
  to: number;
  missingBars: number;
}

export interface LtfCompleteness {
  complete: boolean;
  missingBars: number;
  gaps: LtfGap[];
}

/**
 * Verify a fetched lower-timeframe series against the chart's own bars.
 *
 * A gap in the LTF series is "missing" only where a chart bar proves
 * data should exist: the missing seconds are intersected with the chart
 * bars' spans, so a weekend/session break — where the chart feed itself
 * has no bar — counts as nothing, while a hole inside a covered session
 * counts its bars. The range edges are checked the same way, except the
 * trailing edge excuses exactly one bar: the range's last LTF bar may
 * still be forming when the fetch runs, so a one-bar trailing shortfall
 * is a live-edge lag, not missing history — a longer shortfall is
 * provably missing minus that one bar.
 *
 * Wall-clock `estimatedBars` is never used here: it overcounts across
 * session breaks, so comparing bar counts would cry "partial" over
 * every weekend.
 */
export function verifyLtfCompleteness(args: {
  ltfBars: readonly { time: number }[];
  chartBars: readonly { time: number }[];
  chartTimeframe: string;
  granularitySec: number;
  rangeStart: number;
  rangeEnd: number;
}): LtfCompleteness {
  const g = args.granularitySec;
  const gaps: LtfGap[] = [];
  let missingBars = 0;
  if (!(g > 0) || args.rangeEnd < args.rangeStart) return { complete: false, missingBars: 0, gaps };
  const times = [...new Set(args.ltfBars.map((b) => b.time).filter((t) => Number.isFinite(t) && t >= args.rangeStart && t <= args.rangeEnd))].sort((a, b) => a - b);
  if (times.length === 0) return { complete: false, missingBars: 0, gaps };
  // Chart-bar spans, ascending.
  const spans = [...args.chartBars.map((b) => b.time).filter((t) => Number.isFinite(t))].sort((a, b) => a - b)
    .map((t) => ({ start: t, end: barEndSec(t, args.chartTimeframe) }));
  /** Seconds of [a, b) covered by chart bars. */
  const coveredSeconds = (a: number, b: number): number => {
    if (b <= a) return 0;
    let total = 0;
    for (const s of spans) {
      if (s.start >= b) break;
      if (s.end <= a) continue;
      total += Math.min(s.end, b) - Math.max(s.start, a);
    }
    return total;
  };
  const record = (a: number, b: number, trailing: boolean): void => {
    const covered = coveredSeconds(a, b);
    // Floor, not round: a range starting mid-bar leaves a fractional
    // first bar unfetched, and that fraction is not a missing bar.
    // Trailing excuses exactly one forming bar (see the doc comment).
    const missing = Math.max(0, Math.floor(covered / g) - (trailing ? 1 : 0));
    if (missing <= 0) return;
    missingBars += missing;
    gaps.push({ from: a, to: b, missingBars: missing });
  };
  // Leading edge: range start to the first fetched bar.
  record(args.rangeStart, times[0]!, false);
  // Internal gaps between consecutive fetched bars.
  for (let i = 1; i < times.length; i++) {
    const prevEnd = times[i - 1]! + g;
    if (times[i]! > prevEnd) record(prevEnd, times[i]!, false);
  }
  // Trailing edge: end of the last fetched bar to the range end
  // (rangeEnd is the inclusive last second), excusing one forming bar.
  record(times[times.length - 1]! + g, args.rangeEnd + 1, true);
  return { complete: missingBars === 0, missingBars, gaps };
}

/** What the renderer holds per profile drawing: the LTF-computed profile plus its provenance. */
export interface LtfProfileSnapshot {
  status: "ready" | "error";
  result: VolumeProfileResult | null;
  provenance: LtfProvenance | null;
  error?: string;
}

/**
 * Resolve the snapshot to store when an LTF fetch succeeds.
 *
 * A refetch for the same-or-wider window can only gain bars over time —
 * settled history is never deleted — so a successful fetch that returns
 * FEWER bars than the snapshot it would replace is a truncated/partial
 * fetch, not new information: keep the fuller snapshot and let the next
 * refresh retry. (Owner's AVP, 2 Dec 2026: the top row flipped
 * 329×292 → 647×647 → 289×292 across refetches while the total stayed
 * ~506K — the 647×647 reading was the 15m chart-bar fallback shown
 * while the LTF snapshot was cleared, and a thinner re-fetch must never
 * displace a fuller one.) A narrower window legitimately holds fewer
 * bars, so the guard only applies when the new window contains the old
 * one.
 */
export function resolveLtfFetchSnapshot(
  prev: LtfProfileSnapshot | null,
  result: VolumeProfileResult,
  provenance: LtfProvenance,
): LtfProfileSnapshot {
  // A kept-stale snapshot (status "error" after a failed refresh) still
  // holds the good result and provenance: it counts as the previous
  // snapshot for the guard, not just a "ready" one.
  const prevProv = prev?.result?.kind === "profile" ? prev.provenance : null;
  if (
    prev?.result?.kind === "profile" &&
    prevProv != null &&
    provenance.rangeStart <= prevProv.rangeStart &&
    provenance.rangeEnd >= prevProv.rangeEnd &&
    provenance.barCount < prevProv.barCount
  ) {
    return prev;
  }
  return { status: "ready", result, provenance };
}

/**
 * Resolve the snapshot to store when an LTF fetch fails or returns no
 * bars. A previous good snapshot stays visible, flagged as stale, so a
 * failed refresh never drops the chart to the coarser chart-bar profile
 * (the 647×647 flip in the owner's AVP). With no previous snapshot the
 * error stands on its own and the renderer falls back to chart bars.
 */
export function ltfErrorSnapshot(
  prev: LtfProfileSnapshot | null,
  provenance: LtfProvenance,
  error: string,
): LtfProfileSnapshot {
  if (prev?.result?.kind === "profile" && prev.provenance != null) {
    return { status: "error", result: prev.result, provenance: prev.provenance, error };
  }
  return { status: "error", result: null, provenance, error };
}

/** Exact labels. An LTF profile says which timeframe fed it — never just "Volume". */
export function ltfTitle(provenance: LtfProvenance): string {
  return `Lower timeframe · ${provenance.timeframe} · ${provenance.barCount.toLocaleString("en-US")} bars`;
}

export function ltfCappedLine(provenance: LtfProvenance): string | null {
  if (!provenance.capped) return null;
  return "Range exceeds 5,000 bars even at 1D — oldest bars omitted";
}

/**
 * The completeness line for an LTF profile: null when the fetched
 * series was verified complete — a complete profile carries no
 * completeness qualifier at all. Only provably missing bars (see
 * verifyLtfCompleteness) are labelled partial, with the count.
 */
export function ltfCompletenessLine(provenance: LtfProvenance): string | null {
  if (provenance.missingBars <= 0) return null;
  const n = provenance.missingBars;
  return `Partial lower-timeframe history · ${n.toLocaleString("en-US")} bar${n === 1 ? "" : "s"} missing`;
}
