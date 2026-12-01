import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type {
  ISeriesApi,
  ISeriesPrimitiveAxisView,
  ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView,
  SeriesType,
} from "lightweight-charts";
import { DRAWING_SELECTION_ACCENT, type DrawingLine } from "../../../pages/trading/constants";
import { PluginBase } from "../plugin-base";
import { parseTimeframe } from "../../../market/timeframes.ts";
import { chartClockFor } from "../../chart-time.ts";
import { pruneTextBox, pruneTextBoxes } from "./annotationtools.ts";
import { renderEntry } from "./renderers";
import { makeResolveCtx, resolveEntry, timeToX, type ResolveCtx } from "./resolve";
import type { DrawCtxInfo, EntryState, ResolvedEntry } from "./types";
import { calculateVolumeProfile, isVolumeProfile, profilePoints, profileRange, type TimedVolumeBar } from "./volume-profile";
import { TICK_VOLUME_TOOLTIP, tickCoverageLine, tickCoveredSpanLine, tickPartialLine, tickVolumeTitle, type TickProfileSnapshot } from "../../../market/tickVolume.ts";
import { ltfCappedLine, ltfTitle, type LtfProfileSnapshot } from "../../../market/ltfProfile.ts";

class DrawingsPaneRenderer implements ISeriesPrimitivePaneRenderer {
  private readonly _entries: ResolvedEntry[];
  private readonly _info: DrawCtxInfo;

  constructor(entries: ResolvedEntry[], info: DrawCtxInfo) {
    this._entries = entries;
    this._info = info;
  }

  draw(target: CanvasRenderingTarget2D): void {
    target.useBitmapCoordinateSpace((scope) => {
      for (const e of this._entries) renderEntry(scope, e, this._info);
    });
  }
}

class DrawingsPaneView implements ISeriesPrimitivePaneView {
  private readonly _source: DrawingsPrimitive;
  private _entries: ResolvedEntry[] = [];

  constructor(source: DrawingsPrimitive) {
    this._source = source;
  }

  update(): void {
    this._entries = this._source.resolveEntries();
  }

  renderer(): ISeriesPrimitivePaneRenderer | null {
    if (!this._entries.length) return null;
    return new DrawingsPaneRenderer(this._entries, this._source.drawInfo());
  }
}

class PriceAxisLabelView implements ISeriesPrimitiveAxisView {
  private readonly _source: DrawingsPrimitive;
  private readonly _price: number;
  private readonly _color: string;
  private _y: number | null = null;

  constructor(source: DrawingsPrimitive, price: number, color: string) {
    this._source = source;
    this._price = price;
    this._color = color;
  }

  update(): void {
    this._y = this._source.series.priceToCoordinate(this._price);
  }

  coordinate(): number {
    return this._y ?? -1;
  }

  visible(): boolean {
    return this._y !== null;
  }

  tickVisible(): boolean {
    return true;
  }

  text(): string {
    return this._source.series.priceFormatter().format(this._price);
  }

  textColor(): string {
    return "#ffffff";
  }

  backColor(): string {
    return this._color;
  }
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Time-axis label options, driven by the Scales settings tab (date format,
 * 12/24-hour clock, weekday on labels). Defaults reproduce the previous
 * labels exactly ("Mon 19 Oct '26 18:45"); ChartPanel pushes the saved
 * preferences here so the crosshair and drawing labels match.
 */
export const axisTimeOptions: {
  hour12: boolean;
  dateFormat: string;
  showDayOfWeek: boolean;
} = { hour12: false, dateFormat: "29 Sep '97", showDayOfWeek: true };

export function setAxisTimeOptions(next: Partial<typeof axisTimeOptions>): void {
  Object.assign(axisTimeOptions, next);
}

function formatTimeOfDay(d: Date): string {
  const hours = d.getUTCHours();
  const minutes = String(d.getUTCMinutes()).padStart(2, "0");
  if (!axisTimeOptions.hour12) return `${String(hours).padStart(2, "0")}:${minutes}`;
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12}:${minutes} ${hours < 12 ? "AM" : "PM"}`;
}

/** TradingView's time-axis label: "Mon 19 Oct '26 18:45" (date only for daily bars). */
export function formatAxisTime(sec: number, intraday: boolean, fullYear = false): string {
  const d = new Date(sec * 1000);
  const yearNum = d.getUTCFullYear();
  const year = fullYear || axisTimeOptions.dateFormat === "29 Sep 1997"
    ? String(yearNum)
    : `'${String(yearNum).slice(2)}`;
  const dayMonth = axisTimeOptions.dateFormat === "1997-09-29"
    ? `${yearNum}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`
    : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${year}`;
  const date = axisTimeOptions.showDayOfWeek ? `${WEEKDAYS[d.getUTCDay()]} ${dayMonth}` : dayMonth;
  if (!intraday) return date;
  return `${date} ${formatTimeOfDay(d)}`;
}

class TimeAxisLabelView implements ISeriesPrimitiveAxisView {
  private _x: number | null = null;

  constructor(
    private readonly _source: DrawingsPrimitive,
    private readonly _time: number,
    private readonly _color: string,
  ) {}

  update(): void {
    this._x = timeToX(makeResolveCtx(this._source.chart, this._source.series, this._source.intervalSec), this._time);
  }

  coordinate(): number {
    return this._x ?? -1;
  }

  visible(): boolean {
    return this._x !== null;
  }

  tickVisible(): boolean {
    return true;
  }

  text(): string {
    return formatAxisTime(chartClockFor(this._source.chart!).to(this._time), this._source.intervalSec < 86_400);
  }

  textColor(): string {
    return "#ffffff";
  }

  backColor(): string {
    return this._color;
  }
}

/**
 * The selected drawing's span highlighted on an axis: a translucent band
 * between its two prices (price scale) or its two times (time scale), as
 * TradingView draws while a drawing is selected.
 */
class AxisBandView implements ISeriesPrimitivePaneView {
  private _range: [number, number] | null = null;

  constructor(
    private readonly _source: DrawingsPrimitive,
    private readonly _axis: "price" | "time",
  ) {}

  update(): void {
    this._range = this._source.selectedSpan(this._axis);
  }

  renderer(): ISeriesPrimitivePaneRenderer {
    const range = this._range;
    const axis = this._axis;
    const color = AXIS_SELECTION_COLOR;
    return {
      draw: (target: CanvasRenderingTarget2D) => {
        if (!range) return;
        target.useBitmapCoordinateSpace((scope) => {
          const ctx = scope.context;
          ctx.save();
          ctx.fillStyle = hexWithAlpha(color, 0.30);
          if (axis === "price") {
            const y1 = Math.round(Math.min(...range) * scope.verticalPixelRatio);
            const y2 = Math.round(Math.max(...range) * scope.verticalPixelRatio);
            ctx.fillRect(0, y1, scope.bitmapSize.width, Math.max(2 * scope.verticalPixelRatio, y2 - y1));
          } else {
            const x1 = Math.round(Math.min(...range) * scope.horizontalPixelRatio);
            const x2 = Math.round(Math.max(...range) * scope.horizontalPixelRatio);
            ctx.fillRect(x1, 0, Math.max(2 * scope.horizontalPixelRatio, x2 - x1), scope.bitmapSize.height);
          }
          ctx.restore();
        });
      },
    };
  }
}

function hexWithAlpha(hex: string, alpha: number): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})(?:[a-f\d]{2})?$/i.exec(hex);
  if (!m) return hex;
  return `rgba(${parseInt(m[1]!, 16)}, ${parseInt(m[2]!, 16)}, ${parseInt(m[3]!, 16)}, ${alpha})`;
}

// Horizontal lines always label their price on the axis; other drawings show
// their anchor prices only while selected (TradingView behavior).
function appendAxisViews(
  views: PriceAxisLabelView[],
  d: DrawingLine,
  selectedIds: ReadonlySet<string>,
  source: DrawingsPrimitive,
): void {
  // The ray's checkbox controls its price pill, including while selected.
  if (d.type === "horzray") {
    const price = d.points?.[0]?.price ?? d.price;
    if (d.showPriceLabels !== false && Number.isFinite(price)) views.push(new PriceAxisLabelView(source, price, d.color));
    return;
  }
  if (d.type === "crossline" && d.points?.[0]) {
    views.push(new PriceAxisLabelView(source, d.points[0].price, d.color));
    return;
  }
  if (d.type === "horizontal") {
    views.push(new PriceAxisLabelView(source, d.price, d.color));
    return;
  }
  // Trendline / Arrow "Price labels" (Style tab, verified live 28 Nov
  // 2026 for the trendline; the arrow's own help page lists the same
  // toggle): the anchor prices stay labelled on the price axis whether
  // the line is selected or not, in the line's own colour. Without it, a
  // trendline labels its anchors only while selected, like every other
  // line tool.
  // Price-axis pills, gated by the Style-tab "Price labels" toggle:
  // trendline / arrow label their two anchors in the line colour
  // (default off); a position labels target / entry / stop in profit /
  // grey / stop colours (default on, per TV's doc screenshot). The
  // selected-position branch below still shows the same pills when the
  // toggle is off.
  if ((d.type === "trendline" || d.type === "arrow") && d.showPriceLabels) {
    spanPrices(d).forEach((p) => views.push(new PriceAxisLabelView(source, p, d.color)));
    return;
  }
  if (d.type === "position") {
    if (d.showPriceLabels === false) return;
    const colors = [d.positionProfitColor ?? "#089981", "#787b86", d.positionStopColor ?? "#f23645"];
    spanPrices(d).forEach((p, i) => views.push(new PriceAxisLabelView(source, p, colors[i] ?? AXIS_SELECTION_COLOR)));
    return;
  }
  if (!selectedIds.has(d.id)) return;
  // Line tools label in TradingView's axisLabelBackgroundColor (tv-blue-500);
  // the position labels each level in its own colour.
  spanPrices(d).forEach(price => views.push(new PriceAxisLabelView(source, price, AXIS_SELECTION_COLOR)));
}

const AXIS_SELECTION_COLOR = DRAWING_SELECTION_ACCENT;

/** The prices a selected drawing marks on the price scale. */
function spanPrices(d: DrawingLine): number[] {
  if (d.type === "vertical" || d.type === "text") return [];
  // Curves: anchors only — a control point's price is not an anchor price
  // (C1: a selected curve used to show three pills, one for the control).
  if (d.type === "curve" || d.type === "doublecurve") {
    const anchors = (d.points ?? []).slice(0, 2);
    return [...new Set(anchors.map((p) => p.price))];
  }
  if (d.points) return [...new Set(d.points.map((p) => p.price))];
  if (d.type === "position") {
    return d.targetPrice != null && d.stopPrice != null ? [d.targetPrice, d.price, d.stopPrice] : [d.price];
  }
  return [d.price, d.price2].filter((v): v is number => v != null && Number.isFinite(v));
}

/** The times a selected drawing marks on the time scale. */
function spanTimes(d: DrawingLine): number[] {
  if (d.type === "horizontal" || d.type === "horzray") return [];
  if (d.type === "curve" || d.type === "doublecurve") {
    return [...new Set((d.points ?? []).slice(0, 2).map((p) => p.time))];
  }
  if (d.points) return [...new Set(d.points.map((p) => p.time))];
  return [d.time, d.time2].filter((v): v is number => v != null);
}

/**
 * Single series primitive that renders every user drawing (plus the in-flight
 * preview) on one canvas pass. Interaction state (hover/selection) is pushed
 * in by DrawingToolsManager.
 */
export class DrawingsPrimitive extends PluginBase {
  private _drawings: DrawingLine[] = [];
  private _preview: DrawingLine | null = null;
  private _selectedIds: Set<string> = new Set();
  private _hoveredId: string | null = null;
  private _intervalSec = 60;
  private _profileMonths = 0;
  private _seriesData: ResolveCtx["data"] | null = null;
  private _accountEquity = 0;
  /** Resolved entries cached across repaints (see resolveEntries): a drag
   * frame repaints the whole pane, and re-resolving every drawing on each
   * repaint was the stroke's second full pass (~35 resolves/frame on top
   * of the manager's own). Entries are reused while the drawing object,
   * its state and the visible scale are unchanged; the preview (a fresh
   * id every frame) is always resolved. */
  private _entriesCache = new Map<string, { drawing: DrawingLine; state: EntryState; entry: ResolvedEntry }>();
  private _entriesSig = "";
  private readonly _paneViews = [new DrawingsPaneView(this)];
  private readonly _priceBand = [new AxisBandView(this, "price")];
  private readonly _timeBand = [new AxisBandView(this, "time")];
  private _axisViews: PriceAxisLabelView[] = [];
  private _profileAxisKeys = new Map<string, string>();
  private _timeAxisViews: TimeAxisLabelView[] = [];

  get intervalSec(): number {
    return this._intervalSec;
  }

  /** The single selected drawing, when exactly one is selected. */
  private _selectedOne(): DrawingLine | null {
    if (this._selectedIds.size !== 1) return null;
    const [id] = this._selectedIds;
    return this._drawings.find((d) => d.id === id && !d.hidden) ?? null;
  }

  /** Pixel span of the selected drawing on one axis, or null. */
  selectedSpan(axis: "price" | "time"): [number, number] | null {
    const d = this._selectedOne();
    if (!d) return null;
    if (axis === "price") {
      const prices = spanPrices(d);
      if (!prices.length) return null;
      const ys = prices.map((p) => this.series.priceToCoordinate(p));
      if (ys.some((y) => y === null)) return null;
      return [Math.min(...(ys as number[])), Math.max(...(ys as number[]))];
    }
    const times = spanTimes(d);
    if (!times.length) return null;
    const ctx = this.resolveContext();
    const xs = times.map((t) => timeToX(ctx, t));
    if (xs.some((x) => x === null)) return null;
    return [Math.min(...(xs as number[])), Math.max(...(xs as number[]))];
  }

  setDrawings(drawings: DrawingLine[]): void {
    this._drawings = drawings;
    const currentIds = new Set(drawings.map(d => d.id));
    for (const id of this._profileAxisKeys.keys()) if (!currentIds.has(id)) this._profileAxisKeys.delete(id);
    // R6: drop text boxes for drawings that are gone (deleted / hidden).
    pruneTextBoxes(new Set(drawings.map((d) => d.id)));
    if (this._profiles.size) {
      const ids = new Set(drawings.map(drawing => drawing.id));
      for (const id of this._profiles.keys()) if (!ids.has(id)) this._profiles.delete(id);
    }
    this._profileAxisKeys.clear();
    this._rebuildAxisViews();
    this.requestUpdate();
  }

  setPreview(d: DrawingLine | null): void {
    if (this._preview) {
      this._profiles.delete(this._preview.id);
      // The preview is rebuilt on every mousemove with a fresh id, and a
      // rectangle/arrow preview registers a text box on each draw (L4) —
      // drop the old preview's box so they cannot accumulate.
      pruneTextBox(this._preview.id);
    }
    this._preview = d;
    this.requestUpdate();
  }

  setSelected(ids: readonly string[]): void {
    this._selectedIds = new Set(ids);
    this._rebuildAxisViews();
    this.requestUpdate();
  }

  setHovered(id: string | null): void {
    if (this._hoveredId === id) return;
    this._hoveredId = id;
    this.requestUpdate();
  }

  setAccountEquity(equity: number): void {
    if (this._accountEquity === equity) return;
    this._accountEquity = equity;
    this.requestUpdate();
  }

  /** Account context the position tool reads for its $-risk / size readout. */
  drawInfo(): DrawCtxInfo {
    const series = this.series;
    const ctx = this.resolveContext();
    return {
      accountEquity: this._accountEquity,
      priceFormat: (p: number) => series.priceFormatter().format(p),
      tickSize: this.tickSize(),
      paneWidth: this.chart.paneSize().width,
      paneHeight: this.chart.paneSize().height,
      bars: () => this.bars(),
      timeToX: (time) => timeToX(ctx, time),
      priceToY: (p: number) => series.priceToCoordinate(p),
      yToPrice: (y: number) => series.coordinateToPrice(y),
      background: backgroundOf(this.chart.options().layout.background),
    };
  }

  private _volumeSeries: ISeriesApi<SeriesType> | null = null;
  private _bars: TimedVolumeBar[] | null = null;
  private _profiles = new Map<string, {
    start: number;
    end: number | undefined;
    extendRight: boolean | undefined;
    rows: number | undefined;
    valueArea: number | undefined;
    rowLayout: string | undefined;
    rowSize: number | undefined;
    tickSize: number;
    partialHistory: boolean;
    result: ReturnType<typeof calculateVolumeProfile>;
    /** Exact "Tick volume · N ticks" lines when the profile is tick-derived (issue #20). */
    tickLines?: string[];
    /** "Lower timeframe · 1h · 4,770 bars" lines when the profile is LTF-derived (profile-depth P2). */
    ltfLines?: string[];
  }>();

  /** Tick-volume snapshots per profile drawing (issue #20). */
  private _tickProfiles = new Map<string, TickProfileSnapshot>();

  /** Lower-timeframe snapshots per profile drawing (profile-depth P2). */
  private _ltfProfiles = new Map<string, LtfProfileSnapshot>();

  /**
   * Store (or clear, with null) a drawing's lower-timeframe snapshot and
   * repaint. Snapshots are render state only: the persisted drawing keeps
   * just its points/settings, and a provider/instrument switch clears
   * them (see clearLtfProfiles) so LTF bars are never reused across
   * instruments.
   */
  setLtfProfile(id: string, snapshot: LtfProfileSnapshot | null): void {
    if (snapshot === null) {
      if (!this._ltfProfiles.has(id)) return;
      this._ltfProfiles.delete(id);
    } else {
      this._ltfProfiles.set(id, snapshot);
    }
    this._profiles.delete(id);
    this.requestUpdate();
  }

  clearLtfProfiles(): void {
    if (this._ltfProfiles.size === 0) return;
    this._ltfProfiles.clear();
    this._profiles.clear();
    this.requestUpdate();
  }

  /**
   * Store (or clear, with null) a drawing's tick-volume snapshot and
   * repaint. Snapshots are render state only: the persisted drawing keeps
   * just its points/settings, and a provider/instrument switch clears
   * them (see clearTickProfiles) so ticks are never reused across
   * instruments.
   */
  setTickProfile(id: string, snapshot: TickProfileSnapshot | null): void {
    if (snapshot === null) {
      if (!this._tickProfiles.has(id)) return;
      this._tickProfiles.delete(id);
    } else {
      this._tickProfiles.set(id, snapshot);
    }
    this._profiles.delete(id);
    this.requestUpdate();
  }

  clearTickProfiles(): void {
    if (this._tickProfiles.size === 0) return;
    this._tickProfiles.clear();
    this._profiles.clear();
    this.requestUpdate();
  }

  private tickSize(): number {
    const format = this.series.options().priceFormat;
    return "minMove" in format && format.minMove ? format.minMove : 0.01;
  }

  resolveContext(): ResolveCtx {
    if (!this._seriesData) {
      const ctx = makeResolveCtx(this.chart, this.series, this._intervalSec);
      this._seriesData = ctx.data;
      return ctx;
    }
    return { chart: this.chart, series: this.series, intervalSec: this._intervalSec, data: this._seriesData };
  }

  private bars(): readonly TimedVolumeBar[] {
    if (this._bars) return this._bars;
    const volumes = new Map<number, number>();
    for (const bar of this._volumeSeries?.data() ?? []) {
      if ("value" in bar) volumes.set(bar.time as number, bar.value as number);
    }
    const bars: TimedVolumeBar[] = [];
    for (const bar of this.resolveContext().data) {
      if (!("open" in bar && "high" in bar && "low" in bar && "close" in bar)) continue;
      const { open, high, low, close, time } = bar as unknown as TimedVolumeBar;
      bars.push({ open, high, low, close, time: chartClockFor(this.chart).from(time), volume: volumes.get(time) });
    }
    this._bars = bars;
    return bars;
  }

  protected dataUpdated(): void {
    this._seriesData = null;
    this.invalidateVolume();
  }

  private invalidateVolume = (): void => {
    this._bars = null;
    this._profiles.clear();
  };

  detached(): void {
    this.setVolumeSeries(null);
    this._seriesData = null;
    super.detached();
  }

  /** The volume histogram also carries the volume available to drawing tools. */
  setVolumeSeries(series: ISeriesApi<SeriesType> | null): void {
    if (series === this._volumeSeries) return;
    this._volumeSeries?.unsubscribeDataChanged(this.invalidateVolume);
    this._volumeSeries = series;
    series?.subscribeDataChanged(this.invalidateVolume);
    this.invalidateVolume();
  }

  resolveDrawing(drawing: DrawingLine, ctx: ResolveCtx, state: EntryState): ResolvedEntry {
    if (!isVolumeProfile(drawing) || drawing.hidden) return resolveEntry(drawing, ctx, state);

    const [start, end] = profilePoints(drawing);
    if (!start) return resolveEntry(drawing, ctx, state);
    const anchored = drawing.type === "avp";
    // TradingView's Extend Right keeps building the profile with every
    // candle to the right of the second coordinate: the data range runs
    // open to the last loaded bar (like an anchored profile), and the box
    // stretches to the pane edge. Without it the range is frozen at the
    // second anchor — only the POC/VAH/VAL lines used to stretch, which
    // was not TV's Extend Right at all.
    const extendRight = !anchored && drawing.profileExtendRight === true;
    const from = extendRight ? Math.min(start.time, end?.time ?? start.time) : start.time;
    const to = anchored || extendRight ? undefined : (end?.time ?? start.time);
    const tickSize = this.tickSize();
    let cached = this._profiles.get(drawing.id);
    if (!cached || cached.start !== from || cached.end !== to ||
        cached.extendRight !== extendRight ||
        cached.rows !== drawing.profileRows || cached.valueArea !== drawing.profileValueArea ||
        cached.rowLayout !== drawing.profileRowLayout || cached.rowSize !== drawing.profileRowSize ||
        cached.tickSize !== tickSize) {
      const range = profileRange(this.bars(), from, to, ctx.intervalSec, this._profileMonths);
      let result = calculateVolumeProfile(range.bars, drawing.profileRows, drawing.profileValueArea, tickSize, {
        rowLayout: drawing.profileRowLayout, rowSize: drawing.profileRowSize,
      });
      // A tick-count profile, counted from Deriv quote ticks (issue #20) —
      // never traded volume, never mixed with it in one profile or label.
      // Traded volume wins when both exist (the backfill never runs for a
      // range that already carries it, but defence in depth costs nothing).
      let tickLines: string[] | undefined;
      const tickSnap = this._tickProfiles.get(drawing.id) ?? null;
      if (result.kind !== "profile" && tickSnap?.profile) {
        const tp = tickSnap.profile;
        const maxRowVolume = Math.max(...tp.up.map((u, i) => u + tp.down[i]!));
        result = {
          kind: "profile",
          profile: {
            hi: tp.hi, lo: tp.lo, rowH: tp.rowH, up: tp.up, down: tp.down,
            maxRowVolume, poc: tp.poc, pocPrice: tp.pocPrice,
            vaLow: tp.vaLow, vaHigh: tp.vaHigh,
            vaHighPrice: tp.vaHighPrice, vaLowPrice: tp.vaLowPrice,
            coveredBars: tp.coveredBars, rangeBars: tp.rangeBars, developing: tp.developing,
          },
        };
        // Tick-derived: exact labelling — "Tick volume · N ticks", never
        // "Volume", with coverage and truncation/gap reporting. A stale
        // profile stays visible during a refetch, marked "updating…".
        const prov = tp.provenance;
        tickLines = [tickVolumeTitle(prov), tickCoverageLine(prov)];
        const partial = tickPartialLine(prov);
        if (partial) tickLines.push(partial);
        // Which slice the ticks actually cover, so a partial profile
        // never reads as if its ticks spanned the whole drawn range.
        const span = tickCoveredSpanLine(prov);
        if (span) tickLines.push(span);
        if (tickSnap.status === "loading") tickLines.push("updating…");
        if (tickSnap.status === "error") tickLines.push("Tick volume unavailable — showing last fetch");
      } else if (result.kind !== "profile" && tickSnap) {
        // No usable profile yet, but a fetch is in flight or failed.
        if (tickSnap.status === "loading") tickLines = ["Loading tick volume…"];
        else if (tickSnap.status === "error") tickLines = ["Tick volume unavailable", (tickSnap.error ?? "fetch failed").slice(0, 60)];
        else tickLines = ["No ticks observed in range", TICK_VOLUME_TOOLTIP];
      }
      // A lower-timeframe profile (profile-depth P2): when the range
      // carries traded volume, the hook may have fetched finer bars and
      // computed the profile from them. It refines the same instrument
      // and range — never replaces either — and only applies over a
      // chart-bar profile (a tick snapshot, when present, already won
      // above). A stale snapshot is cleared by the hook on every range
      // change before the refetch, so the chart-bar profile shows meanwhile.
      let ltfLines: string[] | undefined;
      const ltfSnap = this._ltfProfiles.get(drawing.id) ?? null;
      if (result.kind === "profile" && !tickLines && ltfSnap?.result?.kind === "profile") {
        result = ltfSnap.result;
        if (ltfSnap.provenance) {
          ltfLines = [ltfTitle(ltfSnap.provenance), "Lower-timeframe history completeness unverified"];
          const capped = ltfCappedLine(ltfSnap.provenance);
          if (capped) ltfLines.push(capped);
        }
      } else if (result.kind === "profile" && ltfSnap?.status === "error") {
        ltfLines = ["Lower timeframe unavailable — using chart bars", (ltfSnap.error ?? "fetch failed").slice(0, 60)];
      }
      cached = {
        start: from, end: to, extendRight, rows: drawing.profileRows, valueArea: drawing.profileValueArea,
        rowLayout: drawing.profileRowLayout, rowSize: drawing.profileRowSize, tickSize,
        partialHistory: range.partialHistory,
        result,
        tickLines,
        ltfLines,
      };
      this._profiles.set(drawing.id, cached);
    }

    // Only time anchors are authoritative. Derive their prices from the
    // currently displayed candles, including after replay and interval changes.
    const { result, partialHistory, tickLines, ltfLines } = cached;
    const profile = result.kind === "profile" ? result.profile : null;
    const firstIsLeft = start.time <= (end?.time ?? start.time);
    const first = { ...start, price: profile ? (anchored ? profile.pocPrice : firstIsLeft ? profile.hi : profile.lo) : start.price };
    const second = end && { ...end, price: profile ? (firstIsLeft ? profile.lo : profile.hi) : end.price };
    const entry = resolveEntry({ ...drawing, time: first.time, price: first.price,
      time2: second?.time, price2: second?.price, points: second ? [first, second] : [first] }, ctx, state);
    // Keep the original data in the interaction entry and derived prices in pixel coordinates.
    entry.d = drawing;
    if (entry.x1 === null || entry.y1 === null) return entry;

    const { width, height } = ctx.chart.paneSize();
    const otherX = entry.x2 ?? entry.x1;
    const latest = this.bars().at(-1);
    const latestX = latest ? timeToX(ctx, latest.time) : null;
    const left = Math.min(entry.x1, otherX);
    // AVP is anchored to the drawn bar, not an arbitrary right-hand rail.
    // Its histogram uses the anchor-to-last-loaded-candle range; FRVP
    // extend-right continues to the pane edge as before.
    const right = extendRight ? Math.max(left + 12, width, otherX) :
      Math.max(left + 12, entry.x1, otherX, anchored ? latestX ?? entry.x1 : -Infinity);
    // Right-placed AVP remains visible at the price scale even when
    // its last candle has scrolled left of the visible pane.
    if ((right <= 0 && !(anchored && (drawing.profilePlacement ?? "right") === "right")) || left >= width) return entry;
    const highY = profile ? ctx.series.priceToCoordinate(profile.hi) : null;
    const lowY = profile ? ctx.series.priceToCoordinate(profile.lo) : null;
    const label = {
      x: Math.max(Math.min(112, width / 2), Math.min(width - 112, (left + right) / 2)),
      y: Math.max(38, Math.min(height - 38, entry.y1 + 25)),
    };
    const top = highY === null || lowY === null ? label.y - 14 : Math.min(highY, lowY);
    const bottom = highY === null || lowY === null ? label.y + 14 : Math.max(highY, lowY);
    entry.volumeProfile = { left, right, top, bottom, label, result, partialHistory, tickLines, ltfLines };
    // POC/VAH/VAL axis labels only exist once the profile is resolved,
    // which happens after selection — rebuild them when the levels move.
    const key = profile ? `${profile.pocPrice}:${profile.vaHighPrice}:${profile.vaLowPrice}` : "";
    if (this._profileAxisKeys.get(drawing.id) !== key) {
      this._profileAxisKeys.set(drawing.id, key);
      this._rebuildAxisViews();
    }
    return entry;
  }

  setTimeframe(timeframe: string, intervalSec: number): void {
    const parsed = parseTimeframe(timeframe);
    const months = parsed?.unit === "M" ? parsed.n : 0;
    if (this._intervalSec === intervalSec && this._profileMonths === months) return;
    this._intervalSec = intervalSec;
    this._profileMonths = months;
    this._profiles.clear();
    // The interval drives whitespace extrapolation of anchors past either data
    // edge — repaint so a timeframe switch re-resolves drawings immediately
    // rather than waiting for the next unrelated chart paint.
    this.requestUpdate();
  }

  updateAllViews(): void {
    for (const v of this._paneViews) v.update();
    for (const v of this._axisViews) v.update();
    for (const v of this._timeAxisViews) v.update();
    this._priceBand[0]!.update();
    this._timeBand[0]!.update();
  }

  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this._timeAxisViews;
  }

  priceAxisPaneViews(): readonly ISeriesPrimitivePaneView[] {
    return []; // Selection marks the drawing and its labels, not a filled axis band.
  }

  timeAxisPaneViews(): readonly ISeriesPrimitivePaneView[] {
    return [];
  }

  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._paneViews;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this._axisViews;
  }

  resolveEntries(): ResolvedEntry[] {
    if (!this._drawings.length && !this._preview) return [];
    const sig = this.entriesSignature();
    if (sig === null || sig !== this._entriesSig) {
      this._entriesCache.clear();
      this._entriesSig = sig ?? "";
    }
    const ctx = this.resolveContext();
    const entries: ResolvedEntry[] = [];
    const seen = new Set<string>();
    for (const d of this._drawings) {
      const state = this._stateFor(d.id);
      const cached = sig === null ? undefined : this._entriesCache.get(d.id);
      if (cached && cached.drawing === d && cached.state === state) {
        entries.push(cached.entry);
      } else {
        const entry = this.resolveDrawing(d, ctx, state);
        if (sig !== null) this._entriesCache.set(d.id, { drawing: d, state, entry });
        entries.push(entry);
      }
      seen.add(d.id);
    }
    for (const id of [...this._entriesCache.keys()]) if (!seen.has(id)) this._entriesCache.delete(id);
    if (this._preview) entries.push(this.resolveDrawing(this._preview, ctx, "preview"));
    return entries;
  }

  /**
   * Cheap fingerprint of everything a resolved entry's geometry depends on:
   * the visible time range, pane size, visible price range, series length /
   * last bar time, and interval. The drawing data itself and its state are
   * keyed per entry in resolveEntries. Returns null when the chart is not
   * attached or the fingerprint cannot be read — callers then resolve fresh
   * and cache nothing.
   */
  private entriesSignature(): string | null {
    try {
      const chart = this.chart;
      const series = this.series;
      if (!chart || !series) return null;
      const range = chart.timeScale().getVisibleLogicalRange();
      const pane = chart.paneSize();
      const data = series.data();
      const last = data.length ? data[data.length - 1] : null;
      const top = series.coordinateToPrice(0);
      const bottom = series.coordinateToPrice(pane.height);
      return [
        range?.from ?? "",
        range?.to ?? "",
        pane.width,
        pane.height,
        top ?? "",
        bottom ?? "",
        data.length,
        last ? (last.time as number) : "",
        this._intervalSec,
      ].join("|");
    } catch {
      return null;
    }
  }

  private _stateFor(id: string): EntryState {
    if (this._selectedIds.has(id)) return "selected";
    if (id === this._hoveredId) return "hovered";
    return "normal";
  }

  private _rebuildAxisViews(): void {
    const views: PriceAxisLabelView[] = [];
    for (const d of this._drawings) if (!d.hidden && !isVolumeProfile(d)) appendAxisViews(views, d, this._selectedIds, this);
    // Selected volume profile: POC / VAH / VAL axis labels (P3 step 11),
    // in the profile's own colours. Both tools show them whenever the
    // profile is resolved, unless the user turns them off: FRVP used to
    // show them only while selected (no "Labels on price scale" setting
    // existed for it), so an unselected FRVP printed no numeric POC/VAH/
    // VAL values while AVP did — the two tools now share one gate.
    const one = this._selectedOne();
    for (const drawing of this._drawings) {
      if (drawing.hidden || !isVolumeProfile(drawing)) continue;
      if (drawing.profileShowPriceScaleLabels === false) continue;
      const cached = this._profiles.get(drawing.id);
      const profile = cached?.result.kind === "profile" ? cached.result.profile : null;
      if (!profile) continue;
      if (drawing.profileShowVah !== false) views.push(new PriceAxisLabelView(this, profile.vaHighPrice, drawing.profileVahColor ?? "#089981"));
      if (drawing.profileShowPoc !== false) views.push(new PriceAxisLabelView(this, profile.pocPrice, drawing.profilePocColor ?? "#000000"));
      if (drawing.profileShowVal !== false) views.push(new PriceAxisLabelView(this, profile.vaLowPrice, drawing.profileValColor ?? "#f23645"));
    }
    this._axisViews = views;
    const selectedTimes = one ? spanTimes(one).map((t) => new TimeAxisLabelView(this, t, AXIS_SELECTION_COLOR)) : [];
    // A crossline labels its time whether selected or not (showTime).
    const crossTimes = this._drawings
      .filter((d) => d.type === "crossline" && !d.hidden && d.points?.[0] && d.id !== one?.id)
      .map((d) => new TimeAxisLabelView(this, d.points![0]!.time, d.color));
    this._timeAxisViews = [...selectedTimes, ...crossTimes];
  }
}

function backgroundOf(bg: { type: string; color?: string; topColor?: string }): string {
  return (bg.type === "solid" ? bg.color : bg.topColor) ?? "#ffffff";
}
