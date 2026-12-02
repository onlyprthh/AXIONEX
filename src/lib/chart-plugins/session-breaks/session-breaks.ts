import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type {
  DataChangedScope,
  ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView,
  Logical,
  SeriesPrimitivePaneViewZOrder,
  Time,
} from "lightweight-charts";
import { PluginBase } from "../plugin-base";
import { futureBarTimes, secondsToTimeframe } from "../../../market/timeframes.ts";
import { chartClockFor } from "../../chart-time.ts";
import {
  nextSessionStartUtc,
  sessionKey,
  sessionStartUtc,
  weekdayName,
  weekStartUtc,
  type SessionRule,
  type SessionStartRule,
} from "../../session-calendar.ts";

export type { SessionStartRule };

/**
 * Session Breaks — TradingView-style vertical separators at the start of
 * every trading session, plus weekly separators and weekday labels.
 *
 * Architecture (see `docs/session-breaks.md` for the full write-up):
 * - Boundaries are computed in REAL UTC from the instrument's session rule
 *   (`session-calendar.ts`); the series holds chart-shifted times, so bar
 *   times are converted back with `chartClockFor(series).from()` before any
 *   session math, and break times are converted forward with `.to()` for
 *   the time scale. The previous version keyed bars by their chart-shifted
 *   times, which put FX breaks at chart-timezone midnight instead of
 *   17:00 New York.
 * - One primitive manages ALL separators (batched canvas rendering, like
 *   the official vertical-line plugin's architecture but a single primitive
 *   instead of one per line). Historical breaks sit at the session start
 *   (fractional logical index — exact on aligned intervals, mid-bar on
 *   coarse ones); future breaks are projected from the session calendar
 *   and placed by fractional logical index — no fake candles are created.
 * - Weekday labels ("Monday", …) are drawn at the bottom of the pane,
 *   centred on each day's bars, like the owner's reference image.
 */
export interface SessionBreaksOptions {
  /** Daily line colour (resolved by the caller; "" is never passed here). */
  color: string;
  /** Weekly line colour. */
  weeklyColor: string;
  /** Line width in media px. */
  width: number;
  weeklyWidth: number;
  /** Dash pattern in media px ([] = solid). */
  dash: number[];
  weeklyDash: number[];
  /** 0..1 — applied to both line colours' alpha. */
  opacity: number;
  showDaily: boolean;
  showWeekly: boolean;
  showFuture: boolean;
  showLabels: boolean;
  /** Weekday-label colour. */
  labelColor: string;
  rule: SessionRule;
  /** Bar interval in seconds (0 = unknown — future breaks disabled). */
  intervalSec: number;
}

const defaultOptions: SessionBreaksOptions = {
  color: "rgba(130, 150, 190, 0.5)",
  weeklyColor: "rgba(130, 150, 190, 0.85)",
  width: 1,
  weeklyWidth: 1,
  dash: [5, 5],
  weeklyDash: [],
  opacity: 0.5,
  showDaily: true,
  showWeekly: false,
  showFuture: true,
  showLabels: true,
  labelColor: "rgba(148, 163, 184, 0.95)",
  rule: { kind: "utc-midnight", tradesWeekends: false },
  intervalSec: 0,
};

/** Cap on projected future sessions (covers far more than the visible right margin). */
const MAX_FUTURE_BREAKS = 60;
/** A day label is drawn only when the day's visible span is at least this wide (CSS px). */
const MIN_LABEL_SPAN_PX = 56;

export interface SessionBreak {
  /** Real UTC seconds of the session start. */
  utc: number;
  /** Chart-time seconds (what the time scale knows). */
  chartTime: number;
  kind: "daily" | "weekly";
  /** Projected beyond the last bar — no bar exists at this time. */
  future: boolean;
  /**
   * Fractional logical index of the session start, time-proportional
   * between the two adjacent bars (clamped to that bar span). Set for
   * every break: historical breaks use it when the session start falls
   * inside a bar (coarse intraday intervals), so the line sits at the
   * true session start on every timeframe instead of on the first bar
   * of the new session; future breaks are placed by it.
   */
  logical?: number;
}

export interface DayLabelRange {
  text: string;
  /** Chart-time seconds of the session's first and last bars. */
  firstTime: number;
  lastTime: number;
}

/**
 * Fractional logical index of a future session start, mapped by
 * projected-bar time (all times in the same base — chart times here):
 * the break sits on the projected bar at its time (fraction 1, like a
 * historical break on the first bar of a new session), or
 * time-proportionally between the two adjacent projected bars when the
 * start falls inside a bar or a gap (weekend). Mapping by projected-bar
 * time is what keeps weekend breaks at their true position: the old
 * continuous-time arithmetic assumed one bar per interval and put them
 * days too far right once the projection went sparse (A-011). Falls back
 * to continuous-time arithmetic when the projection is empty or the
 * break lies beyond it (far off-screen).
 */
export function futureBreakLogicalIndex(
  breakTime: number,
  projectedTimes: readonly number[],
  lastIndex: number,
  lastBarTime: number,
  intervalSec: number,
): number {
  if (projectedTimes.length === 0 || intervalSec <= 0) {
    return lastIndex + (breakTime - lastBarTime) / Math.max(1, intervalSec);
  }
  let lo = 0;
  let hi = projectedTimes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (projectedTimes[mid]! < breakTime) lo = mid + 1;
    else hi = mid;
  }
  const i = lo;
  if (i < projectedTimes.length && projectedTimes[i] === breakTime) return lastIndex + 1 + i;
  if (i < projectedTimes.length) {
    const prevTime = i > 0 ? projectedTimes[i - 1]! : lastBarTime;
    const prevIndex = i > 0 ? lastIndex + i : lastIndex;
    const nextTime = projectedTimes[i]!;
    const span = nextTime - prevTime;
    const frac = span > 0 ? Math.max(0, Math.min(1, (breakTime - prevTime) / span)) : 1;
    return prevIndex + frac;
  }
  const lastProjected = projectedTimes[projectedTimes.length - 1]!;
  return lastIndex + projectedTimes.length + (breakTime - lastProjected) / intervalSec;
}
export function applyOpacity(color: string, opacity: number): string {
  const a = Math.max(0, Math.min(1, opacity));
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (hex) {
    const h = hex[1]!;
    const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
    const n = parseInt(full, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(color.trim());
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${a})`;
  return color;
}

interface PositionedBreak {
  x: number;
  kind: "daily" | "weekly";
}

class SessionBreaksLinesRenderer implements ISeriesPrimitivePaneRenderer {
  private readonly _lines: PositionedBreak[];
  private readonly _options: SessionBreaksOptions;

  constructor(lines: PositionedBreak[], options: SessionBreaksOptions) {
    this._lines = lines;
    this._options = options;
  }

  draw(target: CanvasRenderingTarget2D): void {
    if (this._lines.length === 0) return;
    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      ctx.save();
      for (const line of this._lines) {
        const isWeekly = line.kind === "weekly";
        const color = applyOpacity(isWeekly ? this._options.weeklyColor : this._options.color, this._options.opacity);
        const width = isWeekly ? this._options.weeklyWidth : this._options.width;
        const dash = isWeekly ? this._options.weeklyDash : this._options.dash;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, width * scope.horizontalPixelRatio);
        ctx.setLineDash(dash.map((v) => v * scope.horizontalPixelRatio));
        const xb = Math.round(line.x * scope.horizontalPixelRatio);
        ctx.beginPath();
        ctx.moveTo(xb, 0);
        ctx.lineTo(xb, scope.bitmapSize.height);
        ctx.stroke();
      }
      ctx.restore();
    });
  }
}

class SessionBreaksLinesView implements ISeriesPrimitivePaneView {
  private readonly _source: SessionBreaks;
  private _lines: PositionedBreak[] = [];

  constructor(source: SessionBreaks) {
    this._source = source;
  }

  update(): void {
    this._lines = this._source.positions();
  }

  renderer(): ISeriesPrimitivePaneRenderer {
    return new SessionBreaksLinesRenderer(this._lines, this._source.options());
  }

  zOrder(): SeriesPrimitivePaneViewZOrder {
    return "bottom"; // behind candles, like TradingView session breaks
  }
}

interface PositionedLabel {
  x: number;
  text: string;
}

class SessionBreaksLabelsRenderer implements ISeriesPrimitivePaneRenderer {
  private readonly _labels: PositionedLabel[];
  private readonly _options: SessionBreaksOptions;

  constructor(labels: PositionedLabel[], options: SessionBreaksOptions) {
    this._labels = labels;
    this._options = options;
  }

  draw(target: CanvasRenderingTarget2D): void {
    if (this._labels.length === 0) return;
    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      ctx.save();
      const fontPx = 12 * scope.verticalPixelRatio;
      ctx.font = `${fontPx}px -apple-system, "Segoe UI", Roboto, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = this._options.labelColor;
      const y = scope.bitmapSize.height - 6 * scope.verticalPixelRatio;
      for (const label of this._labels) {
        ctx.fillText(label.text, label.x * scope.horizontalPixelRatio, y);
      }
      ctx.restore();
    });
  }
}

class SessionBreaksLabelsView implements ISeriesPrimitivePaneView {
  private readonly _source: SessionBreaks;
  private _labels: PositionedLabel[] = [];

  constructor(source: SessionBreaks) {
    this._source = source;
  }

  update(): void {
    // Labels belong to daily sessions; with daily separators off there is
    // nothing to label.
    if (!this._source.options().showLabels || !this._source.options().showDaily) {
      this._labels = [];
      return;
    }
    const timeScale = this._source.chart.timeScale();
    const labels: PositionedLabel[] = [];
    for (const range of this._source.dayRanges()) {
      const x1 = timeScale.timeToCoordinate(range.firstTime as Time);
      const x2 = timeScale.timeToCoordinate(range.lastTime as Time);
      if (x1 === null || x2 === null) continue;
      if (x2 - x1 < MIN_LABEL_SPAN_PX) continue;
      labels.push({ x: (x1 + x2) / 2, text: range.text });
    }
    this._labels = labels;
  }

  renderer(): ISeriesPrimitivePaneRenderer {
    return new SessionBreaksLabelsRenderer(this._labels, this._source.options());
  }

  zOrder(): SeriesPrimitivePaneViewZOrder {
    return "top"; // labels stay readable above candle wicks
  }
}

export class SessionBreaks extends PluginBase {
  private readonly _options: SessionBreaksOptions;
  // Concrete view types (not the ISeriesPrimitivePaneView interface, which
  // has no update() in lightweight-charts v4) — same pattern as BandsIndicator.
  private readonly _paneViews: (SessionBreaksLinesView | SessionBreaksLabelsView)[];
  private _breaks: SessionBreak[] = [];
  private _dayRanges: DayLabelRange[] = [];
  // Incremental state so live tick updates don't rescan the whole series.
  private _lastBarChartTime = 0;
  private _lastBarUtc = 0;
  private _lastSessionKey: number | null = null;
  private _lastWeekKey: number | null = null;

  constructor(options: Partial<SessionBreaksOptions> = {}) {
    super();
    this._options = { ...defaultOptions, ...options };
    this._paneViews = [new SessionBreaksLinesView(this), new SessionBreaksLabelsView(this)];
  }

  options(): SessionBreaksOptions {
    return this._options;
  }

  /** All breaks (historical + projected future), sorted by session start. */
  breaks(): readonly SessionBreak[] {
    return this._breaks;
  }

  /** Chart times of all breaks (kept for existing callers/tests). */
  breakTimes(): readonly number[] {
    return this._breaks.map((b) => b.chartTime);
  }

  dayRanges(): readonly DayLabelRange[] {
    return this._dayRanges;
  }

  /** Visible break positions (CSS px), for the pane views. */
  positions(): PositionedBreak[] {
    const timeScale = this.chart.timeScale();
    const out: PositionedBreak[] = [];
    for (const b of this._breaks) {
      // Prefer the fractional logical index: it places the line at the
      // true session start even when that instant falls inside a bar
      // (coarse intraday intervals). Fall back to the time scale's own
      // mapping when it knows the time (the future-whitespace series
      // covers projected bar times).
      let x: number | null = null;
      if (b.logical !== undefined) {
        x = timeScale.logicalToCoordinate(b.logical as Logical) ?? timeScale.timeToCoordinate(b.chartTime as Time);
      } else {
        x = timeScale.timeToCoordinate(b.chartTime as Time);
      }
      if (x !== null) out.push({ x, kind: b.kind });
    }
    return out;
  }

  public override attached(param: Parameters<PluginBase["attached"]>[0]): void {
    super.attached(param);
    this._recomputeAll();
  }

  protected override dataUpdated(scope: DataChangedScope): void {
    if (scope === "update") this._appendLatest();
    else this._recomputeAll();
    this.requestUpdate();
  }

  updateAllViews(): void {
    for (const view of this._paneViews) view.update();
  }

  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._paneViews;
  }

  // ── Session detection (all math in real UTC) ───────────────────────

  private _clock() {
    return chartClockFor(this.series);
  }

  /**
   * Fractional logical index of a session start between two adjacent bars:
   * the previous bar's index plus the time-proportional fraction of the
   * span to the new session's first bar. Clamped to that span — missing
   * bars at the boundary fall back to the first bar of the new session.
   * For intervals whose bars align with the session start the fraction
   * is 1, so the break sits exactly on the first bar.
   */
  private _breakLogical(prevIndex: number, prevUtc: number, barUtc: number, startUtc: number): number {
    const span = barUtc - prevUtc;
    const frac = span > 0 ? Math.max(0, Math.min(1, (startUtc - prevUtc) / span)) : 1;
    return prevIndex + frac;
  }

  private _recomputeAll(): void {
    const data = this.series.data();
    const clock = this._clock();
    const rule = this._options.rule;
    const breaks: SessionBreak[] = [];
    const dayRanges: DayLabelRange[] = [];
    let prevSessionKey: number | null = null;
    let prevWeekStart: number | null = null;
    let lastTime = 0;
    let lastUtc = 0;
    let rangeStart = 0;
    let rangeText = "";
    for (let i = 0; i < data.length; i++) {
      const bar = data[i]!;
      const chartTime = bar.time as number;
      const utc = clock.from(chartTime);
      const key = sessionKey(utc, rule);
      const weekStart = weekStartUtc(utc, rule);
      if (prevSessionKey !== null && key !== prevSessionKey) {
        // New session: the break sits at the session start (fractional
        // logical index — exact on aligned intervals, time-proportional
        // inside a coarse bar); close the previous day's label range.
        const startUtc = sessionStartUtc(utc, rule);
        const logical = this._breakLogical(i - 1, clock.from(data[i - 1]!.time as number), utc, startUtc);
        if (this._options.showDaily) {
          this._pushBreak(breaks, chartTime, startUtc, "daily", false, logical);
        }
        dayRanges.push({ text: rangeText, firstTime: rangeStart, lastTime: data[i - 1]!.time as number });
        rangeStart = chartTime;
        rangeText = weekdayName(utc, rule);
        if (prevWeekStart !== null && weekStart !== prevWeekStart && this._options.showWeekly) {
          // Weekly break at the same bar; a Monday daily break at the same
          // instant is dropped in favour of the weekly line.
          this._pushBreak(breaks, chartTime, weekStart, "weekly", false, logical);
        }
      } else if (prevSessionKey === null) {
        rangeStart = chartTime;
        rangeText = weekdayName(utc, rule);
      }
      prevSessionKey = key;
      prevWeekStart = weekStart;
      lastTime = chartTime;
      lastUtc = utc;
    }
    if (data.length > 0) {
      dayRanges.push({ text: rangeText, firstTime: rangeStart, lastTime });
    }
    this._breaks = breaks;
    this._dayRanges = dayRanges;
    this._lastBarChartTime = lastTime;
    this._lastBarUtc = lastUtc;
    this._lastSessionKey = prevSessionKey;
    this._lastWeekKey = prevWeekStart;
    this._appendFuture();
  }

  /** Insert a break, dropping a daily one at the same instant when a weekly one lands there. */
  private _pushBreak(
    breaks: SessionBreak[],
    chartTime: number,
    utc: number,
    kind: "daily" | "weekly",
    future: boolean,
    logical?: number,
  ): void {
    if (kind === "weekly") {
      const idx = breaks.findIndex((b) => b.utc === utc && b.kind === "daily");
      if (idx >= 0) breaks.splice(idx, 1);
    } else if (breaks.some((b) => b.utc === utc && b.kind === "weekly")) {
      return; // a weekly break already marks this instant
    }
    breaks.push({ utc, chartTime, kind, future, logical });
    breaks.sort((a, b) => a.utc - b.utc);
  }

  /** Project future session starts beyond the last bar (no fake candles). */
  private _appendFuture(): void {
    if (!this._options.showFuture || this._options.intervalSec <= 0 || this._lastBarUtc <= 0) return;
    const clock = this._clock();
    const rule = this._options.rule;
    const data = this.series.data();
    const lastIndex = data.length - 1;
    // Projected future bar times in the same (chart-time) base as the
    // whitespace series, so each break maps to the projected bar at its
    // true time (futureBreakLogicalIndex) instead of by continuous-time
    // index arithmetic, which assumed one bar per interval and put
    // weekend breaks days too far right (A-011).
    const projected = this._futureBarChartTimes();
    let t = nextSessionStartUtc(this._lastBarUtc, rule);
    let count = 0;
    while (count < MAX_FUTURE_BREAKS) {
      const isWeekStart = t === weekStartUtc(t, rule);
      const kind = isWeekStart ? "weekly" : "daily";
      const logical = futureBreakLogicalIndex(
        clock.to(t),
        projected,
        lastIndex,
        this._lastBarChartTime,
        this._options.intervalSec,
      );
      if (kind === "weekly" && !this._options.showWeekly) {
        // Weekly off: Monday is still a daily break.
        if (this._options.showDaily) this._pushBreak(this._breaks, clock.to(t), t, "daily", true, logical);
      } else if (kind === "daily" && !this._options.showDaily) {
        // Daily off: skip (weekly Mondays are handled above).
      } else {
        this._pushBreak(this._breaks, clock.to(t), t, kind, true, logical);
      }
      count++;
      t = nextSessionStartUtc(t, rule);
    }
  }

  /** Projected future bar times (chart times), sized to cover the future breaks. */
  private _futureBarChartTimes(): number[] {
    const tf = secondsToTimeframe(this._options.intervalSec);
    if (!tf) return [];
    const data = this.series.data();
    // One session holds at most 86400/intervalSec intraday bars; cover
    // every projected break (plus margin) so the mapping never has to
    // extrapolate past the projection for a visible break.
    const perSession =
      this._options.intervalSec >= 86_400 ? 1 : Math.max(1, Math.ceil(86_400 / this._options.intervalSec));
    const count = Math.min((MAX_FUTURE_BREAKS + 2) * perSession, 250_000);
    return futureBarTimes(
      data.map((b) => b.time as number),
      tf,
      count,
    );
  }

  /** O(1) handling of live bar updates — only the newest bar can add a break. */
  private _appendLatest(): void {
    const data = this.series.data();
    const last = data[data.length - 1];
    if (!last) return;
    const chartTime = last.time as number;
    if (chartTime === this._lastBarChartTime) {
      // Same bar ticking — extend the current day's label range.
      const range = this._dayRanges[this._dayRanges.length - 1];
      if (range) range.lastTime = chartTime;
      return;
    }
    if (chartTime < this._lastBarChartTime) {
      this._recomputeAll(); // out-of-order write — fall back to a full scan
      return;
    }
    const clock = this._clock();
    const rule = this._options.rule;
    const utc = clock.from(chartTime);
    const key = sessionKey(utc, rule);
    const weekStart = weekStartUtc(utc, rule);
    if (this._lastSessionKey !== null && key !== this._lastSessionKey) {
      const startUtc = sessionStartUtc(utc, rule);
      const logical = this._breakLogical(data.length - 2, this._lastBarUtc, utc, startUtc);
      if (this._options.showDaily) {
        this._pushBreak(this._breaks, chartTime, startUtc, "daily", false, logical);
      }
      const prev = this._dayRanges[this._dayRanges.length - 1];
      if (prev) prev.lastTime = this._lastBarChartTime;
      this._dayRanges.push({ text: weekdayName(utc, rule), firstTime: chartTime, lastTime: chartTime });
      if (this._lastWeekKey !== null && weekStart !== this._lastWeekKey && this._options.showWeekly) {
        this._pushBreak(this._breaks, chartTime, weekStart, "weekly", false, logical);
      }
    } else {
      const range = this._dayRanges[this._dayRanges.length - 1];
      if (range) range.lastTime = chartTime;
    }
    if (this._lastWeekKey !== null && weekStart !== this._lastWeekKey && this._options.showWeekly) {
      this._pushBreak(this._breaks, chartTime, weekStart, "weekly", false);
    }
    this._lastSessionKey = key;
    this._lastWeekKey = weekStart;
    this._lastBarChartTime = chartTime;
    this._lastBarUtc = utc;
    this._recomputeFuture();
  }

  /** Future projection depends on the last bar — rebuild it after each new bar. */
  private _recomputeFuture(): void {
    this._breaks = this._breaks.filter((b) => !b.future);
    this._appendFuture();
  }
}
