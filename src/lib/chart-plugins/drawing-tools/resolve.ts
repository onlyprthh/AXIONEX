import type { IChartApi, ISeriesApi, Logical, SeriesOptionsMap, Time } from "lightweight-charts";
import type { DrawingLine } from "../../../pages/trading/constants";
import type { EntryState, ResolvedEntry, ResolvedFibLevel } from "./types";
import { chartClockFor } from "../../chart-time.ts";
import { controlPoints as defaultControlPoints, curvePath, extendedCurveSamples } from "./shapetools.ts";
import { fibLevelColor } from "./fibtools.ts";
import {
  cyclicLineXs,
  pitchforkSegments,
  regressionFit,
  sineLineSegments,
  timeCycleSegments,
  type LineSeg,
} from "./linetools.ts";

// TradingView's visible fib retracement levels and their colours (FIB_LEVELS_TV).
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236] as const;
export const FIB_EXT_LEVELS = [0, 0.618, 1, 1.618, 2.618] as const;

export type AnySeries = ISeriesApi<keyof SeriesOptionsMap>;

/**
 * Shared per-pass conversion context. Drawings store unix-second anchors that
 * may not fall on this timeframe's bar grid (drawn on another TF) or may sit
 * beyond the loaded data (future anchors) — both need interpolation /
 * extrapolation, which needs the series data and the TF interval.
 */
export interface ResolveCtx {
  chart: IChartApi;
  series: AnySeries;
  intervalSec: number;
  data: readonly { time: Time }[];
}

export function makeResolveCtx(
  chart: IChartApi,
  series: AnySeries,
  intervalSec: number,
): ResolveCtx {
  return { chart, series, intervalSec, data: series.data() };
}

// ── Time ↔ pixel conversion with interpolation/extrapolation ────────────────

/** First index whose bar time is >= time (data is time-sorted ascending). */
function lowerBound(data: readonly { time: Time }[], time: number): number {
  let lo = 0;
  let hi = data.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((data[mid]!.time as number) < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Time → x coordinate. Falls back to logical-index interpolation for times
 * between bars (cross-timeframe anchors) and extrapolation past either end of
 * the data (future anchors / unloaded history).
 */
export function timeToX(ctx: ResolveCtx, utcTime: number): number | null {
  // Drawings keep real UTC times; the chart runs on local "chart time".
  if (!Number.isFinite(utcTime)) return null;
  const time = chartClockFor(ctx.chart).to(utcTime);
  const ts = ctx.chart.timeScale();
  const direct = ts.timeToCoordinate(time as Time);
  if (direct !== null && Number.isFinite(direct)) return direct;
  const logical = timeToLogical(ctx, time);
  if (logical === null) return null;
  const x = logicalToX(ts, logical);
  return x !== null && Number.isFinite(x) ? x : null;
}

/**
 * lightweight-charts' `logicalToCoordinate` returns 0 for any *non-integer*
 * index (its internal `indexToCoordinate` bails on `!isInteger`). Cross-
 * timeframe and future anchors land between bars at fractional logicals, so we
 * can't pass those through directly — that snapped every off-grid anchor to the
 * chart's left edge. Integer logicals are always valid (and extrapolate
 * linearly even past the data), so resolve the two surrounding integer bar
 * positions and interpolate in pixel space between them.
 */
function logicalToX(ts: ReturnType<IChartApi["timeScale"]>, logical: number): number | null {
  const lo = Math.floor(logical);
  const xLo = ts.logicalToCoordinate(lo as Logical);
  if (xLo === null) return null;
  const frac = logical - lo;
  if (frac === 0) return xLo;
  const xHi = ts.logicalToCoordinate((lo + 1) as Logical);
  if (xHi === null) return null;
  return xLo + frac * (xHi - xLo);
}

function timeToLogical(ctx: ResolveCtx, time: number): number | null {
  const { data, intervalSec } = ctx;
  if (data.length === 0 || intervalSec <= 0) return null;
  const firstTime = data[0]!.time as number;
  const lastTime = data[data.length - 1]!.time as number;
  if (time <= firstTime) return (time - firstTime) / intervalSec;
  if (time >= lastTime) return data.length - 1 + (time - lastTime) / intervalSec;
  const idx = lowerBound(data, time);
  const t1 = data[idx - 1]!.time as number;
  const t2 = data[idx]!.time as number;
  return idx - 1 + (time - t1) / Math.max(t2 - t1, 1);
}

/**
 * X coordinate → time. Falls back to bar-interval extrapolation in the
 * whitespace beyond the loaded data so anchors can be placed in the future.
 */
export function xToTime(ctx: ResolveCtx, x: number): number | null {
  const t = xToChartTime(ctx, x);
  return t === null ? null : chartClockFor(ctx.chart).from(t);
}

function xToChartTime(ctx: ResolveCtx, x: number): number | null {
  const direct = ctx.chart.timeScale().coordinateToTime(x);
  if (direct !== null) return direct as number;
  const { data, intervalSec } = ctx;
  if (data.length === 0 || intervalSec <= 0) return null;
  const logical = ctx.chart.timeScale().coordinateToLogical(x);
  if (logical === null) return null;
  const lastIdx = data.length - 1;
  const lastTime = data[lastIdx]!.time as number;
  const firstTime = data[0]!.time as number;
  // Snap to whole bar offsets so future anchors stay on the bar grid.
  if (logical > lastIdx) return lastTime + Math.round(logical - lastIdx) * intervalSec;
  if (logical < 0) return firstTime + Math.round(logical) * intervalSec;
  return null;
}

// ── Drawing resolution ───────────────────────────────────────────────────────

/** Convert a drawing's data-space anchors into pane pixel coordinates. */
export function resolveEntry(d: DrawingLine, ctx: ResolveCtx, state: EntryState): ResolvedEntry {
  const entry: ResolvedEntry = {
    d,
    x1: d.time != null ? timeToX(ctx, d.time) : null,
    y1: Number.isFinite(d.price) ? ctx.series.priceToCoordinate(d.price) : null,
    x2: d.time2 != null ? timeToX(ctx, d.time2) : null,
    y2: d.price2 != null ? ctx.series.priceToCoordinate(d.price2) : null,
    state,
  };
  if (d.type === "fibonacci" || d.type === "fibextension") {
    entry.fibLevels = resolveFibLevels(d, ctx.series);
  }
  if (d.points) {
    entry.pts = [];
    for (const p of d.points) {
      const x = timeToX(ctx, p.time);
      const y = ctx.series.priceToCoordinate(p.price);
      if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
        // Never compress a point list: vertex indices are persisted anchor indices.
        // Hide until the entire geometry resolves, rather than dragging the wrong anchor.
        entry.pts = [];
        entry.unresolved = true;
        return entry;
      }
      entry.pts.push({ x, y });
    }
    // Curves: control points live in `controlPoints` (separate from the
    // anchors in `points`). Legacy curves stored them in points[2..] —
    // resolve those as control points too, so old drawings still render.
    if ((d.type === "curve" || d.type === "doublecurve") && entry.pts.length > 2 && !d.controlPoints) {
      entry.controlPts = entry.pts.slice(2);
      entry.pts = entry.pts.slice(0, 2);
    }
  }
  if (d.controlPoints) {
    entry.controlPts = [];
    for (const p of d.controlPoints) {
      const x = timeToX(ctx, p.time);
      const y = ctx.series.priceToCoordinate(p.price);
      if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
        entry.controlPts = [];
        entry.unresolved = true;
        return entry;
      }
      entry.controlPts.push({ x, y });
    }
  } else if (!entry.controlPts && (d.type === "curve" || d.type === "doublecurve") && state !== "preview" && entry.pts && entry.pts.length >= 2) {
    // C3: a curve with no stored control points (e.g. after "Reset control
    // point") re-derives TV's default curvature from its anchors at
    // resolve time. Placement previews keep the straight line.
    const [a, b] = entry.pts;
    entry.controlPts = defaultControlPoints(d.type, a!, b!);
  }
  if ((d.type === "curve" || d.type === "doublecurve") && (d.extendLeft || d.extendRight) && entry.pts && entry.pts.length >= 2 && entry.controlPts && entry.controlPts.length > 0) {
    // Extend continues the curve's own quadratic parametrisation past the
    // anchors to the pane edges (see extendedCurveSamples); the renderer
    // strokes this list and the hit test consumes it.
    const [a, b] = entry.pts;
    const path = curvePath(d.type, a!, b!, entry.controlPts[0]!, entry.controlPts[1]);
    entry.extendedCurve = extendedCurveSamples(path, ctx.chart.timeScale().width(), !!d.extendLeft, !!d.extendRight);
  }
  if (entry.pts) {
    // Sector: the third point is shown on the circle through the second.
    const [s0, s1, s2] = entry.pts;
    if (d.type === "sector" && s0 && s1 && s2) {
      const r = Math.hypot(s1.x - s0.x, s1.y - s0.y);
      const l = Math.hypot(s2.x - s0.x, s2.y - s0.y) || 1;
      entry.pts[2] = { x: s0.x + ((s2.x - s0.x) / l) * r, y: s0.y + ((s2.y - s0.y) / l) * r };
    }
    // Trend angle keeps its screen angle and length (TradingView stores both):
    // the second point is derived from the first.
    const a = entry.pts[0];
    if (d.type === "trendangle" && a && d.angle !== undefined && d.distance !== undefined) {
      entry.pts[1] = { x: a.x + Math.cos(d.angle) * d.distance, y: a.y - Math.sin(d.angle) * d.distance };
    }
  }
  // Trendline + Arrow share the drawn segment and the stats readout:
  // TradingView's Arrow is a trendline sibling (its own help page, read
  // 28 Nov 2026) with the same Middle point / Price labels / STATS rows.
  if (d.type === "trendline" || d.type === "arrow") {
    entry.seg = trendlineSegment(entry, ctx.chart.timeScale().width());
    // Off by default, like TradingView's trend line (showPriceRange,
    // showBarsRange, showAngle … all false); the settings dialog turns it on.
    if (d.showStats && (d.alwaysShowStats || state === "selected" || state === "preview")) entry.stats = trendlineStats(d, ctx);
  }
  // Trend angle: the drawn segment is the derived a→b (pts[1] was
  // re-derived from the stored angle/distance above) — hit-test it like
  // the trendline's seg, not the raw stored anchors.
  if (d.type === "trendangle" && entry.pts && entry.pts.length >= 2) {
    const [a, b] = entry.pts;
    entry.seg = { x1: a!.x, y1: a!.y, x2: b!.x, y2: b!.y };
  }
  // Extended line tools (M3): resolve the geometry actually drawn — the
  // pitchfork's rays run to the pane edge, the regression channel's lines
  // are the fitted ones, the cycles repeat across the pane — so the hit
  // test can test against it instead of the anchor polyline. Gated to
  // these types (and to a chart that reports a pane size): any other
  // point-list tool keeps the old anchor-polyline hit test.
  if (EXTENDED_SEG_TYPES.has(d.type) && entry.pts && entry.pts.length >= 2) {
    const [a, b] = entry.pts;
    if (d.type === "regression") {
      entry.extendedSegs = regressionSegments(d, ctx);
    } else {
      const pane = paneSize(ctx);
      if (pane) {
        if (
          d.type === "pitchfork" ||
          d.type === "schiffpitchfork" ||
          d.type === "modschiffpitchfork" ||
          d.type === "insidepitchfork"
        ) {
          const segs = pitchforkSegments(d.type, entry.pts, pane.w, pane.h);
          if (segs.length) entry.extendedSegs = segs;
        } else if (d.type === "cycliclines") {
          const xs = cyclicLineXs(a!, b!, pane.w);
          if (xs.length) entry.extendedSegs = xs.map((x) => ({ x1: x, y1: 0, x2: x, y2: pane.h }));
        } else if (d.type === "timecycles") {
          const segs = timeCycleSegments(a!, b!, pane.w);
          if (segs.length) entry.extendedSegs = segs;
        } else if (d.type === "sineline") {
          const segs = sineLineSegments(a!, b!, pane.w);
          if (segs.length) entry.extendedSegs = segs;
        }
      }
    }
  }
  if (d.type === "rectangle" && (d.extendLeft || d.extendRight) && entry.x1 !== null && entry.x2 !== null) {
    // A rectangle's Extend stretches the BOX to the pane edges (not a
    // slope, like the trendline's segment): the stored anchors stay put,
    // so the box re-extends as the chart scrolls, and hit-testing and
    // the handles follow the visible corners. Which anchor is the left
    // edge is captured before mutating, so both extends compose.
    const paneWidth = ctx.chart.timeScale().width();
    const leftIsFirst = entry.x1 <= entry.x2;
    if (d.extendLeft) {
      if (leftIsFirst) entry.x1 = 0;
      else entry.x2 = 0;
    }
    if (d.extendRight) {
      if (leftIsFirst) entry.x2 = paneWidth;
      else entry.x1 = paneWidth;
    }
  }
  // Date / Price range Extend (TV's "Extend — Date / Price range only"):
  // the Date range's band spans the full pane height, the Price range's
  // the full pane width. Like the rectangle's Extend this stretches the
  // resolved points only — the stored anchors never move — so the box,
  // its mid arrows, its label and the hit test all follow the visible
  // band as the chart scrolls. The combined Date and price range tool
  // has no Extend row on TV (the help text's "(Date / Price range
  // only)" + vertical-for-Date / horizontal-for-Price wording).
  if (d.type === "daterange" && d.rangeExtendVertical && entry.pts && entry.pts.length >= 2) {
    const { height } = ctx.chart.paneSize();
    const [a, b] = entry.pts;
    entry.pts = [{ ...a!, y: 0 }, { ...b!, y: height }];
  }
  if (d.type === "pricerange" && d.rangeExtendHorizontal && entry.pts && entry.pts.length >= 2) {
    const { width } = ctx.chart.paneSize();
    const [a, b] = entry.pts;
    entry.pts = [{ ...a!, x: 0 }, { ...b!, x: width }];
  }
  if (d.type === "position") {
    entry.yStop = d.stopPrice != null ? ctx.series.priceToCoordinate(d.stopPrice) : null;
    entry.yTarget = d.targetPrice != null ? ctx.series.priceToCoordinate(d.targetPrice) : null;
  }
  if (d.type === "channel") {
    entry.x3 = d.time3 != null ? timeToX(ctx, d.time3) : null;
    entry.y3 = d.price3 != null ? ctx.series.priceToCoordinate(d.price3) : null;
  }
  return entry;
}

// Δprice / % / pips / bars / date-time / distance readout (TV-style).
// Per-field toggles in `statsFields` (all on by default, preserving the
// previous output); the angle is appended by drawStatsBox, not here.
// Row order follows TradingView's Style-tab INFO list: Price range +
// Percent change (one combined line), Change in pips, Bars range,
// Date/time range, Distance.
// Pips use the forex convention pip = 10 ticks when the series moves in
// sub-cent steps (minMove < 0.01: EURUSD 0.0001, USDJPY 0.01), else one
// tick is one pip (XAUUSD 0.01, BTCUSD 0.01) — that matches TV for the
// owner's four instruments. "Distance" is the unsigned price distance
// between the anchors (|Δprice|); TV's exact Distance semantics could not
// be verified from the sources on this machine — see the Trendline report.
const STAT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatStatDate(sec: number, intraday: boolean): string {
  const d = new Date(sec * 1000);
  const date = `${d.getUTCDate()} ${STAT_MONTHS[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)}`;
  if (!intraday) return date;
  const h = String(d.getUTCHours()).padStart(2, "0");
  const m = String(d.getUTCMinutes()).padStart(2, "0");
  return `${date} ${h}:${m}`;
}

function formatPips(value: number): string {
  const rounded = Math.round(Math.abs(value) * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${value >= 0 ? "+" : "−"}${text} pips`;
}

export function trendlineStats(d: DrawingLine, ctx: ResolveCtx): string[] {
  if (d.price2 == null || d.time == null || d.time2 == null) return [];
  const f = d.statsFields ?? {};
  const out: string[] = [];
  const dp = d.price2 - d.price;
  if (f.price !== false || f.pct !== false) {
    const pct = d.price !== 0 ? (dp / d.price) * 100 : 0;
    const formatted = ctx.series.priceFormatter().format(Math.abs(dp));
    const pricePart = f.price !== false ? `${dp >= 0 ? "+" : "−"}${formatted}` : "";
    const pctPart = f.pct !== false ? `(${pct.toFixed(2)}%)` : "";
    out.push([pricePart, pctPart].filter(Boolean).join(" "));
  }
  if (f.pips !== false) {
    // Same minMove read as the measure tool (series.options().priceFormat);
    // unknown minMove means the pips row is omitted, never guessed.
    const format = ctx.series.options().priceFormat;
    const minMove = format && "minMove" in format && format.minMove ? format.minMove : 0;
    if (minMove > 0) {
      const pipSize = minMove < 0.01 ? minMove * 10 : minMove;
      out.push(formatPips(dp / pipSize));
    }
  }
  if (f.bars !== false) {
    const bars = ctx.intervalSec > 0 ? Math.round(Math.abs(d.time2 - d.time) / ctx.intervalSec) : 0;
    out.push(`${bars} bars`);
  }
  if (f.datetime !== false) {
    const intraday = ctx.intervalSec > 0 && ctx.intervalSec < 86_400;
    out.push(`${formatStatDate(d.time, intraday)} – ${formatStatDate(d.time2, intraday)}`);
  }
  if (f.distance !== false) {
    out.push(ctx.series.priceFormatter().format(Math.abs(dp)));
  }
  return out;
}

type Segment = NonNullable<ResolvedEntry["seg"]>;

/** Line tools whose hit geometry extends past their anchors (M3). */
const EXTENDED_SEG_TYPES = new Set([
  "pitchfork",
  "schiffpitchfork",
  "modschiffpitchfork",
  "insidepitchfork",
  "regression",
  "cycliclines",
  "timecycles",
  "sineline",
]);

/** Pane size in CSS px, or null when the chart does not report one
 * (minimal test doubles): extended-segment resolution is skipped then
 * and the anchor-polyline hit test stands. */
function paneSize(ctx: ResolveCtx): { w: number; h: number } | null {
  const ts = ctx.chart.timeScale();
  const w = typeof ts.width === "function" ? ts.width() : undefined;
  const pane = typeof ctx.chart.paneSize === "function" ? ctx.chart.paneSize() : undefined;
  const h = pane?.height;
  return typeof w === "number" &&
    Number.isFinite(w) &&
    typeof h === "number" &&
    Number.isFinite(h)
    ? { w, h }
    : null;
}

// The regression channel's three fitted lines, resolved to pane pixels
// (M3): the renderer draws the base line and its ±2σ parallels between
// the fitted range's ends, not the raw a→b segment the hit test used.
// Bars come from the resolve context (chart-time times, converted back
// to unix seconds like the anchors); the fit math is regressionFit's.
function regressionSegments(d: DrawingLine, ctx: ResolveCtx): LineSeg[] | undefined {
  const [t1, t2] = [d.points?.[0]?.time, d.points?.[1]?.time];
  if (t1 == null || t2 == null) return undefined;
  const bars = (ctx.data as unknown as readonly { time: Time; close?: number }[])
    .map((b) => ({ time: chartClockFor(ctx.chart).from(b.time as number), close: b.close }))
    .filter((b): b is { time: number; close: number } => typeof b.close === "number" && Number.isFinite(b.close));
  const fit = regressionFit(bars, t1, t2);
  if (!fit) return undefined;
  const x1 = timeToX(ctx, fit.from);
  const x2 = timeToX(ctx, fit.to);
  if (x1 === null || x2 === null) return undefined;
  const at = (a: number, b: number): LineSeg | null => {
    const y1 = ctx.series.priceToCoordinate(a);
    const y2 = ctx.series.priceToCoordinate(b);
    return y1 === null || y2 === null ? null : { x1, y1, x2, y2 };
  };
  const segs = [at(fit.start, fit.end), at(fit.start + fit.dev, fit.end + fit.dev), at(fit.start - fit.dev, fit.end - fit.dev)].filter(
    (s): s is LineSeg => s !== null,
  );
  return segs.length ? segs : undefined;
}

// The drawn/hit segment for a trendline: the anchors (ordered left→right),
// optionally stretched to the pane edges when extendLeft/extendRight are set.
function trendlineSegment(e: ResolvedEntry, paneWidth: number): Segment | undefined {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return undefined;
  const seg: Segment =
    e.x1 <= e.x2
      ? { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 }
      : { x1: e.x2, y1: e.y2, x2: e.x1, y2: e.y1 };
  return extendSegment(seg, e.d, paneWidth);
}

function extendSegment(seg: Segment, d: DrawingLine, paneWidth: number): Segment {
  if ((!d.extendLeft && !d.extendRight) || seg.x2 - seg.x1 < 0.5) return seg;
  const slope = (seg.y2 - seg.y1) / (seg.x2 - seg.x1);
  const out = { ...seg };
  if (d.extendLeft) {
    out.y1 -= slope * out.x1;
    out.x1 = 0;
  }
  if (d.extendRight && paneWidth > out.x2) {
    out.y2 += slope * (paneWidth - out.x2);
    out.x2 = paneWidth;
  }
  return out;
}

// Retracement convention: level 0 sits at the second anchor (p2), level 1 at
// the first (p1), matching TradingView's fib retracement direction.
function fibLevelsFor(d: DrawingLine): readonly number[] {
  if (d.fibLevels) return [...new Set(d.fibLevels.filter(Number.isFinite))].sort((a, b) => a - b);
  return d.type === "fibextension" ? FIB_EXT_LEVELS : FIB_LEVELS;
}

/** A level as a percent string: 0.618 → "61.8%", 0.5 → "50%", 1 → "100%". */
export function fibLevelPercent(level: number): string {
  const pct = level * 100;
  return `${Number.isInteger(pct) ? String(pct) : pct.toFixed(1)}%`;
}

export function resolveFibLevels(d: DrawingLine, series: AnySeries): ResolvedFibLevel[] {
  if (d.price2 == null) return [];
  const formatter = series.priceFormatter();
  const percents = d.fibLevelsMode === "percents";
  return fibLevelsFor(d).map((level) => {
    const ratio = d.reverse ? 1 - level : level;
    const price = d.price2! + (d.price - d.price2!) * ratio;
    const style = d.fibLevelStyles?.[String(level)];
    // TradingView: "0.618 (80.90)" — value, a space, then the price in
    // parentheses; "Levels" set to Percents shows "61.8% (80.90)".
    const valuePart = d.fibShowLevels === false ? "" : percents ? fibLevelPercent(level) : String(level);
    const pricePart = d.fibShowPrices === false ? "" : `(${formatter.format(price)})`;
    const label = [valuePart, pricePart].filter(Boolean).join(" ");
    return {
      level,
      price,
      y: series.priceToCoordinate(price),
      color: d.fibLevelColors?.[String(level)] ?? fibLevelColor(level) ?? "#2962ff",
      label,
      opacity: d.fibLevelOpacities?.[String(level)],
      text: d.fibLevelTexts?.[String(level)],
      // Per-level style, else the shared Levels line style — the drawing's
      // own width/lineStyle belong to the Trend line (connector), not the
      // levels, since the Style tab split them (fib recon 07).
      width: style?.width ?? d.fibLevelsWidth,
      lineStyle: style?.lineStyle ?? d.fibLevelsLineStyle,
    };
  });
}
