import { PanelBoundary } from "../../components/PanelBoundary.tsx";
import { warmPanels } from "../../lib/warm-panels.ts";
import type { SettingsTab } from "./drawing-settings-schema.ts";
import type { MultiSettingsTab } from "./DrawingToolsOverlay.tsx";
import { type HistoricalExtra } from "../../replay/useReplay.ts";
import { displayTicker } from "../../market/symbols.ts";
import { type DraftExits, DRAFT_POSITION_ID } from "./draft-exits.ts";
import { useQueryClient } from "@tanstack/react-query";
import {
  type AreaData,
  type BarData,
  type BaselineData,
  type CandlestickData,
  ColorType,
  CrosshairMode,
  createChart,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type AutoscaleInfo,
  type ISeriesApi,
  type ISeriesPrimitive,
  type LineData,
  type LineWidth,
  LineStyle,
  type LogicalRange,
  type MouseEventParams,
  type SeriesMarker,
  type Time,
} from "lightweight-charts";
import { Scissors } from "lucide-react";
import {
  lazy,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type ChartPreferences, updateChartPreferences, useChartPreferences } from "../../hooks/useChartPreferences.ts";
import { BandsIndicator } from "../../lib/chart-plugins/bands-indicator/bands-indicator.ts";
import { DeltaTooltipPrimitive } from "../../lib/chart-plugins/delta-tooltip/delta-tooltip.ts";
import {
  detectCrossings,
  playAlertBeep,
} from "../../lib/chart-plugins/drawing-tools/line-alerts.ts";
import { DrawingToolsManager } from "../../lib/chart-plugins/drawing-tools/manager.ts";
import { isDrawingVisibleOn } from "../../lib/chart-plugins/drawing-tools/visibility.ts";
import { CrosshairHighlightPrimitive } from "../../lib/chart-plugins/highlight-bar-crosshair/highlight-bar-crosshair.ts";
import { buildSessionBreaks, type PluginBuildCtx } from "../../lib/chart-plugins/session-breaks/build-session-breaks.ts";
import { ruleForSessionSpec, type SessionRule } from "../../lib/session-calendar.ts";
import { SessionHighlighting } from "../../lib/chart-plugins/session-highlighting/session-highlighting.ts";
import { TooltipPrimitive } from "../../lib/chart-plugins/tooltip/tooltip.ts";
import { INDICATOR_REGISTRY, type ActiveIndicator, type IndicatorSettings, type IndicatorType } from "../../lib/indicators.ts";
import { cn } from "../../lib/utils.ts";
import { api } from "../../services/api.ts";
import { recordAlertFired } from "../../services/persistence.ts";
import { queryKeys } from "../../services/queries.ts";
import type { Candle, Order, Position, Symbol } from "../../services/schemas.ts";
import { toast } from "../../services/toast.ts";
import { getThemeToken, resolveThemeColorPreset, withAlpha } from "../../lib/theme-tokens.ts";
import {
  CHART_COLORS,
  type CursorMode,
  type DrawingLine,
  type DrawingTool,
  type MagnetMode,
  mergeChartColors,
  resolveThemeColors,
  timeframeMs,
  type Timeframe,
} from "./constants.ts";
import type { ChartSettingsSection } from "./ChartSettingsDialog.tsx";
import { createPriceLineSafe, removeChartSafe, removePriceLineSafe } from "./price-lines.ts";
// Lazy: the right-click menu only mounts on a right-click, so it stays out
// of the first-load bundle (chunk-size budget).
const ChartContextMenu = lazy(() => import("./ChartContextMenu.tsx").then((m) => ({ default: m.ChartContextMenu })));
import { createRafCoalescedSetter } from "../../lib/raf-coalesce.ts";
import { useSupabasePrefsSync } from "../../hooks/useSupabasePrefsSync.ts";
import { useDataMigration } from "../../hooks/useDataMigration.ts";
// Lazy: the migration panel (and the migration engine it loads) is only
// needed when the owner opens it, so it stays out of the first-load bundle.
const loadMigrationPanel = () => import("../../components/MigrationPanel.tsx");
const loadSyncPanel = () => import("../../components/SyncDiagnosticsPanel.tsx");
const MigrationPanel = lazy(() => loadMigrationPanel().then(m=>({default:m.MigrationPanel})));
const SyncDiagnosticsPanel = lazy(() => loadSyncPanel().then(m=>({default:m.SyncDiagnosticsPanel})));
import { baseHex, hexAlpha, withOpacity } from "../chart/colors.ts";
import { DrawingToolbar } from "../chart/DrawingToolbar.tsx";
import { parseToolbarPosition, serializeToolbarPosition, type ToolbarPosition } from "../chart/drawingToolbarAnchor.ts";
import { SymbolFlags } from "../chart/ui.tsx";
import { axisTimeOptions, formatAxisTime, setAxisTimeOptions } from "../../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import { barEndSec, futureBarTimes, isIntraday, liveBucket, sessionOpenOffset, sessionOpenOffsets, timeframeSeconds } from "../../market/timeframes.ts";
import { chartClockFor, createChartClock, registerChartClock, setChartTimeShift, setChartTimezone, toWallClockSec, type ChartClock } from "../../lib/chart-time.ts";
import { CountdownLabel, countdownText } from "../../lib/chart-plugins/countdown-label.ts";
import { setBarCountdown } from "../../lib/bar-countdown.ts";
import { axisVolume, compactVolume } from "../../lib/volume-format.ts";
// Lazy: the inline text editor only mounts while a drawing label is being
// edited, so it stays out of the first-load bundle (chunk-size budget).
const InlineTextEditor = lazy(() => import("./InlineTextEditor.tsx").then((m) => ({ default: m.InlineTextEditor })));
import { MarketStatusPill, StatusIcon } from "./MarketStatusPill.tsx";
import { TONE } from "./market-status-style.ts";
import { useSymbolSessions } from "../../market/index.ts";
import { useActiveProvider } from "../../market/hooks.ts";
import { useMarketClosure } from "../../hooks/useMarketClosure.ts";
import { diagnostics as marketDiagnostics } from "../../market/diagnostics.ts";
import { activeCandleRemainingSeconds, isFreshServerStamp, quoteAgeMs, resolveMarketClosure, scheduledClosure, serverNowMs } from "../../lib/workspace-health.ts";
import type { LegendLine } from "../../lib/chart-snapshot.ts";
import { BoldPriceTicks } from "../../lib/chart-plugins/bold-price-ticks.ts";
import { syncSeries, type SeriesSink } from "../../lib/series-sync.ts";
import { shouldRefitOnWidthChange, shouldRefitPaneHistory } from "../../lib/chart-panes.ts";

const loadChartSettings = () => import("./ChartSettingsDialog.tsx");
const ChartSettingsDialog = lazy(() => loadChartSettings().then((m) => ({ default: m.ChartSettingsDialog })));

/**
 * Settings "Line style" strings ("solid"/"dashed"/"dotted") to
 * lightweight-charts LineStyle. TradingView's grid default is solid — the
 * chart used to hardcode SparseDotted here instead.
 */
function toGridLineStyle(style: string): LineStyle {
  if (style === "dashed") return LineStyle.Dashed;
  if (style === "dotted") return LineStyle.Dotted;
  return LineStyle.Solid;
}

/** Chart types that render through an alternate series (the CandlestickSeries stays as the data backbone, rendered transparent). */
const ALT_SERIES_TYPES = ["Line", "Bars", "Area", "Baseline", "Heikin Ashi"] as const;

/** The LINE section's "Price source" — which OHLC field the line follows. */
function linePriceSourceValue(bar: CandlestickData<Time>, source: string): number {
  if (source === "Open") return bar.open;
  if (source === "High") return bar.high;
  if (source === "Low") return bar.low;
  return bar.close;
}

/** Heikin Ashi candles computed from the real candles (as TradingView does). */
function toHeikinAshi(bars: CandlestickData<Time>[]): CandlestickData<Time>[] {
  let prev: { open: number; close: number } | null = null;
  return bars.map((bar) => {
    const haClose = (bar.open + bar.high + bar.low + bar.close) / 4;
    const haOpen = prev ? (prev.open + prev.close) / 2 : (bar.open + bar.close) / 2;
    const haHigh = Math.max(bar.high, haOpen, haClose);
    const haLow = Math.min(bar.low, haOpen, haClose);
    prev = { open: haOpen, close: haClose };
    return { time: bar.time, open: haOpen, high: haHigh, low: haLow, close: haClose };
  });
}

/** How far the time scale runs past the newest bar. */
const FUTURE_BARS = 1000;

// Feel Pass: the old stack landed on a dry Windows fallback font —
// Inter-first (system-ui/Segoe UI when Inter is absent), the same stack
// as TheFreeChart.
const CHART_FONT = "Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const loadDrawingSettings = () => import("./DrawingToolsOverlay.tsx");
const DrawingContextMenu = lazy(() => loadDrawingSettings().then((m) => ({ default: m.DrawingContextMenu })));
const DrawingSettingsDialog = lazy(() => loadDrawingSettings().then((m) => ({ default: m.DrawingSettingsDialog })));
const MultiDrawingSettingsDialog = lazy(() => loadDrawingSettings().then((m) => ({ default: m.MultiDrawingSettingsDialog })));
import { DRAWING_STYLES_EVENT, getStyleDefaults, rememberDrawingStyle } from "./drawingStyles.ts";
import { NewsOverlay } from "./NewsOverlay.tsx";
import { useChallengeLevels } from "./useChallengeLevels.ts";
import { useIndicators } from "./useIndicators.ts";
import { useProfileTickBackfill } from "./useProfileTickBackfill.ts";
import { ChartIndicatorRow, ChartIndicatorSettings } from "./ChartIndicatorControls.tsx";
import { VolumeIndicatorSettings } from "./VolumeIndicatorSettings.tsx";
import {
  isVolumeVisibleOn,
  maPlotStyleSeries,
  plotStyleSeries,
  priceScaleMarginsForVolume,
  volumeBarColor,
  volumeHistogramColors,
  volumeLinePoints,
  volumeMaAreaPoints,
  volumeMaPoints,
  volumeScaleMargins,
  volumeSettingsFromPrefs,
  type VolumeSettings,
} from "./volume-settings.ts";
import { FIELDS } from "../../lib/indicator-fields.ts";
import { useNewsOverlay } from "./useNewsOverlay.ts";
import { useSlTpDrag } from "./useSlTpDrag.ts";
import {
  carriedVisibleRange,
  defaultInitialBarSpan,
  defaultPriceRange,
  formatTimeAxisTick,
  getMinMove,
  hitsCandlestick,
  isTickHiddenByCrosshair,
  replayFollowsAtEdge,
  toUnixMs,
  toUnixSeconds,
  visibleFitRange,
} from "./utils.ts";
import { uid } from "../../lib/uid.ts";

// ── Staleness recovery ─────────────────────────────────────────────────────
// Shared by the live-candle and tick-smoothing effects so either path can
// trigger a REST refetch when the chart falls more than 1.5 intervals behind
// wall-clock. Throttled to ≤1 refetch per 3 s across both callers.
function requestGapRefetch(
  refAtRef: { current: number },
  qc: ReturnType<typeof useQueryClient>,
  symbol: string,
  timeframe: string,
): void {
  const now = Date.now();
  if (now - refAtRef.current <= 3_000) return;
  refAtRef.current = now;
  qc.invalidateQueries({ queryKey: queryKeys.market.candles(symbol, timeframe) });
}

// ── Scroll-triggered history loading ─────────────────────────
// When the user scrolls to the left edge of loaded data, fetch the preceding
// window from the candle API and prepend it so the chart extends seamlessly.

const LOAD_MORE_THRESHOLD = 20; // trigger when fewer than N bars remain on the left
const LOAD_MORE_WINDOW = 500; // how many interval-widths to fetch per extension

type LoadMoreState = {
  loading: boolean;
  noMoreData: boolean;
  lastFetchedBeforeMs: number;
  // When > 0, use this as toMs for the next fetch instead of getSeriesOldestMs.
  // Set after an empty-range response so we skip over gaps (e.g. Forex weekends)
  // rather than permanently locking noMoreData on the first empty window.
  fetchFromMs: number;
  /** Consecutive empty windows; bounded so we stop probing past the dataset. */
  emptyWindows: number;
};

// A Forex weekend spans at most ~3 days, so a handful of empty windows in a row
// means the history really has ended rather than a gap. Without this bound the
// loader kept walking backwards one window per scroll forever.
const MAX_EMPTY_WINDOWS = 4;

function getSeriesOldestMs(series: ISeriesApi<"Candlestick">): number {
  const data = series.data();
  return data.length === 0 ? 0 : chartClockFor(series).from(data[0]!.time as number) * 1_000;
}

function isLoadMoreEligible(
  state: LoadMoreState,
  series: ISeriesApi<"Candlestick">,
  range: LogicalRange,
): boolean {
  if (state.loading || state.noMoreData) return false;
  const barsInfo = series.barsInLogicalRange(range);
  if ((barsInfo?.barsBefore ?? Number.POSITIVE_INFINITY) > LOAD_MORE_THRESHOLD) return false;
  // A shifted window from a previous empty-range response is always eligible —
  // we need to try the window before the gap (e.g. before a Forex weekend).
  if (state.fetchFromMs > 0) return true;
  const oldestMs = getSeriesOldestMs(series);
  if (oldestMs === 0) return false;
  return state.lastFetchedBeforeMs === 0 || oldestMs < state.lastFetchedBeforeMs;
}

// Reuse one locale formatter for each price precision instead of constructing
// a formatter for every axis tick and drawing label during rendering.
function chartPriceFormat(digits: number, minMove: number) {
  const numberFormat = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return {
    type: "custom",
    minMove,
    formatter: (price: number) => numberFormat.format(price).replace("-", "−"),
  } as const;
}

function fetchOlderRange(
  symbol: string,
  timeframe: string,
  toMs: number,
  state: LoadMoreState,
  onLoaded: (bars: Candle[]) => void,
): void {
  const windowMs = LOAD_MORE_WINDOW * (timeframeMs(timeframe as Timeframe) || 60_000);
  api
    .getCandles(symbol, timeframe, undefined, { fromMs: toMs - windowMs, toMs })
    .then((bars) => {
      if (bars.length === 0) {
        // Empty window — could be a gap (e.g. Forex weekend) rather than true
        // end of history. Shift the fetch boundary back one more window so the
        // next scroll event tries the range before this gap instead of stopping,
        // but give up once several windows in a row come back empty.
        state.emptyWindows += 1;
        const nextToMs = toMs - windowMs;
        if (nextToMs > 0 && state.emptyWindows < MAX_EMPTY_WINDOWS) {
          state.fetchFromMs = nextToMs;
        } else {
          state.noMoreData = true;
        }
      } else {
        state.emptyWindows = 0;
        onLoaded(bars as Candle[]);
      }
    })
    .catch(() => {
      // Reset the fetch boundary so the user can retry by scrolling again.
      // Without this, a transient network error permanently blocks history
      // loading for the current view (lastFetchedBeforeMs stays set but no
      // bars were prepended, so the eligibility guard never clears).
      state.lastFetchedBeforeMs = 0;
    })
    .finally(() => {
      state.loading = false;
    });
}

function makeHistoryLoader(
  symbol: string,
  timeframeRef: { current: string },
  seriesRef: { current: ISeriesApi<"Candlestick"> | null },
  stateRef: { current: LoadMoreState },
  onLoaded: (bars: Candle[]) => void,
): (range: LogicalRange | null) => void {
  return (range) => {
    const series = seriesRef.current;
    if (!range || !series) return;
    const state = stateRef.current;
    if (!isLoadMoreEligible(state, series, range)) return;
    // Use the shifted boundary from a prior empty-range response when present,
    // otherwise fall back to the series' current oldest bar.
    const toMs = state.fetchFromMs > 0 ? state.fetchFromMs : getSeriesOldestMs(series);
    if (toMs === 0) return;
    state.loading = true;
    state.lastFetchedBeforeMs = toMs;
    state.fetchFromMs = 0;
    // Read the timeframe from a ref: the chart (and this subscription) persists
    // across TF changes, so the loader must always fetch the *current* TF.
    fetchOlderRange(symbol, timeframeRef.current, toMs, state, onLoaded);
  };
}

// ── Props ────────────────────────────────────────────────────

export interface ChartPanelProps {
  /** Disable the in-pane logo when the host displays the attribution separately. */
  showAttributionLogo?: boolean;
  /** Only the selected pane handles workspace-wide commands. */
  paneActive?: boolean;
  /** Hosted layouts run one preference writer regardless of pane count. */
  workspaceServices?: boolean;
  /** UTC viewport saved from this pane before activation. */
  initialPaneRange?: {from:number;to:number};
  /** The current history window's query error, if the host exposes it (bughunt #4). */
  historyError?: Error | null;
  /** Whether the current history window's query is still fetching, if the host exposes it (bughunt #4). */
  historyQueryLoading?: boolean;
  candles: Candle[];
  selectedSymbol: string;
  timeframe: Timeframe;
  isDark: boolean;
  indicators: ActiveIndicator[];
  onUpdateIndicator: (type: IndicatorType, settings: IndicatorSettings) => void;
  onRemoveIndicator: (type: IndicatorType) => void;
  drawingTool: DrawingTool;
  /** Cross / Dot / Arrow / Demonstration. */
  cursorMode?: CursorMode;
  drawings: DrawingLine[];
  onAddDrawing: (d: DrawingLine) => void;
  onUpdateDrawing?: (d: DrawingLine, origin?: DrawingLine) => void;
  onRemoveDrawing?: (id: string) => void;
  /** Bulk update (multi-select styling): one undo step for the whole batch. */
  onUpdateDrawings?: (ds: DrawingLine[]) => void;
  /** Delete several drawings at once — one undo step for the whole batch. */
  onRemoveDrawings?: (ids: string[]) => void;
  /** Called when a drawing completes/cancels so the parent can disarm the tool. */
  onDrawingComplete?: () => void;
  /** Alt+T/H/F/R keyboard shortcut pressed — arm the given tool. */
  onDrawingToolSelect?: (t: DrawingTool) => void;
  onUndoDrawing?: () => void;
  onRedoDrawing?: () => void;
  /** Record one Settings change as an undo step (one dialog Ok). */
  onRecordPrefsChange?: (before: Partial<ChartPreferences>, after: Partial<ChartPreferences>) => void;
  /** Snap drawing anchors to candle O/H/L/C — off / weak (near) / strong (always). */
  magnetMode?: MagnetMode;
  /** Keep the drawing tool armed after each placement. */
  stayInDrawingMode?: boolean;
  positions: Position[];
  orders: Order[];
  draftExits?: DraftExits;
  onDraftExitDrag?: (field: "takeProfit" | "stopLoss", value: number) => void;
  tick?: { bid: number; ask: number; timestamp: number; source?: string; serverTime?: number; last?: number };
  liveCandle?: {
    open: number;
    high: number;
    low: number;
    close: number;
    /** Absent when the feed carries no volume — never 0 by default. */
    volume?: number;
    timestamp: number;
  };
  pipDigits: number;
  symbolInfo?: Symbol;
  onModifyPosition?: (
    positionId: string,
    mods: { takeProfit?: number | null; stopLoss?: number | null },
  ) => void;
  replayTradeEvents?: Array<{
    id: string;
    type: "entry" | "exit" | "violation";
    timestamp: string;
    symbolName: string | null;
    side: string | null;
    price: number | null;
    pnl: number | null;
    ruleCode?: string;
  }>;
  activePlugins?: string[];
  /** Toggle a chart plugin (session breaks etc.) — used by the settings dialog. */
  onTogglePlugin?: (id: string) => void;
  /** Account equity — feeds the position tool's $-risk / size readout. */
  accountEquity?: number;
  /** Active account — enables the challenge-aware level overlay. */
  accountId?: string | null;
  /** Context-menu quick order at the clicked price (opens the confirm dialog). */
  onQuickOrder?: (side: "BUY" | "SELL", type: "LIMIT" | "STOP", price: number) => void;
  /** Open the shared workspace price-alert panel at the clicked price. */
  onAddAlert?: (price:number) => void;
  /** Context-menu "Remove N drawings". */
  onClearDrawings?: (includeLocked?: boolean) => void;
  /** Context-menu "Remove N indicators". */
  onClearIndicators?: () => void;
  /**
   * Session replay is active — candles are a historical slice, so the
   * staleness watchdog must not treat the old last-bar as a data gap.
   */
  isReplaying?: boolean;
  replayMarkPrice?: number;
  /**
   * Bar replay is choosing its start: a blue line follows the cursor and the
   * bars right of it fade; a click hands the bar's time to `onReplayPick`.
   */
  replayPicking?: boolean;
  onReplayPick?: (timeSec: number) => void;
  /**
   * Scroll-triggered historical extension — older bars prepended as the user
   * scrolls left past what the initial deep-fetch already loaded. When the
   * host owns it (terminal context / TradingPage), the replay reads the
   * same bars (see mergeReplayCandles), so picking a scroll-loaded bar
   * starts the replay on that bar instead of clamping to the oldest loaded
   * bar. When absent, the panel keeps its own local copy.
   */
  historicalExtra?: HistoricalExtra;
  setHistoricalExtra?: Dispatch<SetStateAction<HistoricalExtra>>;
  /** Market order from the legend's SELL / BUY boxes. */
  onMarketOrder?: (side: "BUY" | "SELL") => void;
  /** The chart instance, for the layout's range bar, snapshot and zoom. */
  onChartApi?: (chart: IChartApi | null) => void;
  /** Filled with a function giving the legend's lines, for chart snapshots. */
  snapshotLegendRef?: { current: (() => LegendLine[]) | null };
  /** The layout's chart-settings open state (a real boolean, not a
      counter: the gear toggles it; every close path clears it). */
  settingsOpen?: boolean;
  onSettingsOpenChange?: (open: boolean) => void;
  /** The bar under the crosshair (the last bar when it leaves), for the Data window. */
  onCrosshairBar?: (bar: CrosshairBar | null) => void;
  /** The chart menu's "Object tree" item: the layout opens its side panel. */
  onOpenObjectTree?: () => void;
  /** A trading account is connected (TradingView fills the legend's SELL / BUY). */
  tradingConnected?: boolean;
}

export interface CrosshairBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** null when the feed carries no volume for this bar — never 0. */
  volume: number | null;
  /** Close of the bar before it (TradingView's "Change" is against this). */
  prevClose: number | null;
}

/** Window event (detail: drawing id) that selects a drawing on the chart. */
export const SELECT_DRAWING_EVENT = "tvclone:select-drawing";

function lowerBoundTime(data: readonly { time: Time }[], t: number): number {
  let lo = 0;
  let hi = data.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Number(data[mid]!.time) < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function barAt(data: CandlestickData<Time>[], volume: HistogramData<Time>[], i: number): CrosshairBar {
  const c = data[i]!;
  // Volume is looked up by time, not by index: bars with no volume get no
  // histogram entry, so the volume array is shorter than the candle array
  // and an index lookup would read a neighbour's volume as this bar's.
  const t = Number(c.time);
  const vi = lowerBoundTime(volume, t);
  const vol = vi < volume.length && Number(volume[vi]!.time) === t ? volume[vi]!.value : null;
  return {
    time: t,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: vol,
    prevClose: i > 0 ? data[i - 1]!.close : null,
  };
}

/** The tick-built live bar, which is not in the historical arrays. */
function liveBarAt(last: CandlestickData<Time>, prevClose: number | null, volume: number | null): CrosshairBar {
  return {
    time: Number(last.time),
    open: last.open,
    high: last.high,
    low: last.low,
    close: last.close,
    volume,
    prevClose,
  };
}

/**
 * The bar the Data window reports when the crosshair is not hovering an
 * older bar. The tick-built live bar counts whenever it is at least as new
 * as the last history bar — a continuation of the current bar as well as a
 * fresh bucket. (A-017: the old `live.time > last.time` test hid the live
 * bar behind the frozen history snapshot, so the Data window's OHLC never
 * moved while ticks flowed, even though the series and legend updated.)
 * Returns null when there is no live bar at least as new as history, so
 * the caller falls back to the last history bar.
 */
// eslint-disable-next-line react-refresh/only-export-components -- exported for the A-017 tests
export function pickLiveBarForDataWindow(
  lastHist: CandlestickData<Time> | undefined,
  live: CandlestickData<Time> | null,
  legendVol: number | null,
): CrosshairBar | null {
  if (!lastHist || !live) return null;
  if (Number(live.time) < Number(lastHist.time)) return null;
  return liveBarAt(live, lastHist.close, legendVol);
}

/** Window event that resets the chart view (Alt + R). */
export const RESET_VIEW_EVENT = "tvclone:reset-view";

/**
 * Window event that opens the Change interval dialog, prefilled with the
 * typed digit: `new CustomEvent(CHANGE_INTERVAL_EVENT, { detail: { initialValue: "4" } })`.
 * Dispatched by TradingPage when a bare digit is typed while the chart is
 * focused (TradingView); ChangeIntervalBox opens the dialog.
 */
export const CHANGE_INTERVAL_EVENT = "tvclone:change-interval";

/** Window event that hands keyboard focus back to the chart (after the Change interval dialog confirms). */
export const FOCUS_CHART_EVENT = "tvclone:focus-chart";

// ── Chart plugin overlays ─────────────────────────────────────────────────────

function getForexSessionColor(utcHour: number): string {
  if (utcHour >= 22 || utcHour < 8) return withAlpha(getThemeToken("--session-asia", "#F4CB78"), 0.04);
  if (utcHour >= 8 && utcHour < 16) return withAlpha(getThemeToken("--session-london", "#D4D4D4"), 0.04);
  if (utcHour >= 13) return withAlpha(getThemeToken("--session-newyork", "#F4A0A8"), 0.04);
  return "transparent";
}

const forexSessionHighlighter = (date: Time): string =>
  getForexSessionColor(new Date((date as number) * 1000).getUTCHours());

const PLUGIN_FACTORIES: Record<string, (ctx: PluginBuildCtx) => ISeriesPrimitive<Time> | null> = {
  crosshair: ({ isDark }) =>
    new CrosshairHighlightPrimitive({
      color: getThemeToken("--chart-crosshair-highlight", isDark ? "rgba(255, 255, 255, 0.05)" : "rgba(0, 0, 0, 0.05)"),
    }),
  session: () => new SessionHighlighting(forexSessionHighlighter),
  "session-breaks": buildSessionBreaks,
  bands: () => new BandsIndicator(),
  tooltip: () => new TooltipPrimitive({}),
  "delta-tooltip": () => new DeltaTooltipPrimitive({}),
};

function buildPlugin(id: string, ctx: PluginBuildCtx): ISeriesPrimitive<Time> | null {
  return PLUGIN_FACTORIES[id]?.(ctx) ?? null;
}

// Shared OHLCV legend shape — derive the percent change once at the call site
// so the crosshair, candle, and tick paths all produce identical legend objects.
interface OhlcvLegend {
  o: number;
  h: number;
  l: number;
  c: number;
  /** null when the feed carries no volume — the legend shows N/A, never 0. */
  v: number | null;
  change: number;
}

function candleToLegend(c: CandlestickData<Time>, volume: number | null): OhlcvLegend {
  const change = c.open ? ((c.close - c.open) / c.open) * 100 : 0;
  return { o: c.open, h: c.high, l: c.low, c: c.close, v: volume, change };
}

// ── Real-time series update helpers ──────────────────────────────────────────
// Extracted from the live-candle / tick / bid-ask effects so each effect body
// stays under the cognitive-complexity limit. Behaviour is unchanged — these are
// pure relocations that operate on a shared context handed in by the effect.

type ChartColors = (typeof CHART_COLORS)["dark"];
type Ref<T> = { current: T };
type LiveCandleData = {
  open: number;
  high: number;
  low: number;
  close: number;
  /** Absent when the feed carries no volume — never 0 by default. */
  volume?: number;
  timestamp: number;
};
type TickData = { bid: number; ask: number; timestamp: number; last?: number };

interface RtCtx {
  series: ISeriesApi<"Candlestick">;
  volume: ISeriesApi<"Histogram"> | null;
  lastCandle: Ref<CandlestickData<Time> | null>;
  previousClose: Ref<number | undefined>;
  colorByPreviousClose: boolean;
  sessionOffset: Ref<number>;
  sessionOpenByDay?: Ref<Map<number, number>>;
  /** The symbol's session rule, for live multi-day / multi-week bucketing. */
  sessionRule: Ref<SessionRule | undefined>;
  liveCandleTs: Ref<number>;
  legendVol: Ref<number | null>;
  /** The volume axis label: flipped to its empty text when the newest bar has no volume. */
  volumeLabel: Ref<CountdownLabel | null>;
  gapAt: Ref<number>;
  bidLine: Ref<IPriceLine | null>;
  askLine: Ref<IPriceLine | null>;
  midLine: Ref<IPriceLine | null>;
  colors: ChartColors;
  /** Volume indicator settings (A-031) — the live paths colour volume
   * bars from these, not from the theme's volumeUp/volumeDown. */
  volumeSettings: VolumeSettings;
  timeframe: Timeframe;
  symbol: string;
  /**
   * F5: the load key (`symbol:timeframe`) of the bars currently in the
   * series — the merge functions refuse to paint when it doesn't match
   * the requested load, so a tick or server candle for a new timeframe
   * can't land in the old timeframe's bars while its history is in
   * flight. Read from lastLoadKeyRef when the ctx is built.
   */
  displayedLoadKey: string;
  qc: ReturnType<typeof useQueryClient>;
  setLegend: Dispatch<SetStateAction<OhlcvLegend | null>>;
}

function intervalSecOf(tf: Timeframe): number {
  return (timeframeMs(tf) || 60_000) / 1000;
}

function colorCandle(bar: CandlestickData<Time>, previousClose: number | undefined, colors: ChartColors["candles"]) {
  const rising = bar.close >= (previousClose ?? bar.open);
  return {
    ...bar,
    color: rising ? colors.upColor : colors.downColor,
    borderColor: rising ? colors.borderUpColor : colors.borderDownColor,
    wickColor: rising ? colors.wickUpColor : colors.wickDownColor,
  };
}

function liveCandleStyle(bar: CandlestickData<Time>, ctx: RtCtx) {
  const last = ctx.lastCandle.current;
  if (last && (bar.time as number) > (last.time as number)) ctx.previousClose.current = last.close;
  return ctx.colorByPreviousClose ? colorCandle(bar, ctx.previousClose.current, ctx.colors.candles) : bar;
}

// Paint the authoritative server volume bar for the current candle.
// A feed with no volume leaves the bar — and the legend and axis label —
// without one: the label shows N/A, never a 0.
function paintServerVolume(live: LiveCandleData, barTime: Time, ctx: RtCtx): void {
  if (!ctx.volume) return;
  if (live.volume == null) {
    ctx.legendVol.current = null;
    ctx.volumeLabel.current?.setEmpty(true);
    return;
  }
  ctx.legendVol.current = live.volume;
  ctx.volumeLabel.current?.setEmpty(false);
  try {
    ctx.volume.update({
      time: barTime,
      value: live.volume,
      color: volumeBarColor(live.close, live.open, ctx.previousClose.current, ctx.volumeSettings),
    });
  } catch {
    /* safe to ignore */
  }
}

// Primary: server-aggregated CandleUpdate (authoritative OHLCV).
// Exported for the A-017 live-candle tests (the tick path is verified
// against the same fake series/ctx).
// eslint-disable-next-line react-refresh/only-export-components -- exported for the A-017 tests
export function applyServerCandle(live: LiveCandleData, ctx: RtCtx): void {
  // F5: the series only holds the displayed load's bars. While a
  // timeframe switch is in flight the series still shows the OLD
  // timeframe's bars, and a server candle for the new resolution is
  // NEWER than the old last bar — so the timestamp guard below would
  // let it paint a new-resolution bar into the old series. The
  // displayed-load gate blocks it; the data effect replays the buffered
  // live candle once the new history lands.
  if (ctx.displayedLoadKey !== `${ctx.symbol}:${ctx.timeframe}`) return;
  const ts = toUnixSeconds(live.timestamp);
  if (!Number.isFinite(ts) || ts <= 0 || !ctx.lastCandle.current) return;
  if (ts < chartClockFor(ctx.series).from(ctx.lastCandle.current.time as number)) return;
  if (![live.open, live.high, live.low, live.close].every(Number.isFinite) || live.low > Math.min(live.open, live.close) || live.high < Math.max(live.open, live.close)) return;
  if (ts - chartClockFor(ctx.series).from(ctx.lastCandle.current.time as number) > intervalSecOf(ctx.timeframe) * 1.5) {
    requestGapRefetch(ctx.gapAt, ctx.qc, ctx.symbol, ctx.timeframe);
  }
  const bar: CandlestickData<Time> = {
    time: chartClockFor(ctx.series).to(ts) as Time,
    open: live.open,
    high: live.high,
    low: live.low,
    close: live.close,
  };
  const previousClose = ctx.previousClose.current;
  try {
    ctx.series.update(liveCandleStyle(bar, ctx));
  } catch {
    ctx.previousClose.current = previousClose;
    return;
  }
  ctx.liveCandleTs.current = toUnixMs(live.timestamp);
  ctx.lastCandle.current = bar;
  paintServerVolume(live, bar.time, ctx);
  ctx.setLegend(candleToLegend(bar, live.volume ?? null));
}

// Build the tick-smoothed bar for the current bucket (continuation or fresh).
function buildTickBar(
  prev: CandlestickData<Time>,
  isContinuation: boolean,
  bucketTime: Time,
  price: number,
  ctx: RtCtx,
): CandlestickData<Time> | null {
  if (isContinuation) {
    return {
      time: bucketTime,
      open: prev.open,
      high: Math.max(prev.high, price),
      low: Math.min(prev.low, price),
      close: price,
    };
  }
  if ((bucketTime as number) <= (prev.time as number)) return null;
  // A tick more than one bar past the last bar (a closed session, or a gap)
  // does not invent a candle: the bars in between come from a refetch.
  if ((bucketTime as number) - (prev.time as number) > intervalSecOf(ctx.timeframe) * 1.5) {
    requestGapRefetch(ctx.gapAt, ctx.qc, ctx.symbol, ctx.timeframe);
    return null;
  }
  // First observed quote is the open of this provisional candle.
  const seedOpen = price;
  return {
    time: bucketTime,
    open: seedOpen,
    high: Math.max(seedOpen, price),
    low: Math.min(seedOpen, price),
    close: price,
  };
}

// A new bucket has no aggregated volume yet — it stays unknown (null), so
// a fresh candle never inherits the previous bar's full-height volume and
// never shows a fabricated 0: the axis label reads N/A until a server
// candle with volume arrives. Ticks carry no volume, so a tick-built bar
// keeps whatever the last server candle said (null on a no-volume feed).
function paintTickVolume(
  bar: CandlestickData<Time>,
  isContinuation: boolean,
  bucketTime: Time,
  ctx: RtCtx,
): void {
  if (!ctx.volume) return;
  if (!isContinuation) ctx.legendVol.current = null;
  if (ctx.legendVol.current == null) {
    ctx.volumeLabel.current?.setEmpty(true);
    return;
  }
  ctx.volumeLabel.current?.setEmpty(false);
  try {
    ctx.volume.update({
      time: bucketTime,
      value: ctx.legendVol.current,
      color: volumeBarColor(bar.close, bar.open, ctx.previousClose.current, ctx.volumeSettings),
    });
  } catch {
    /* safe to ignore */
  }
}

// Secondary: tick smoothing between server CandleUpdate pulses.
// Exported for the A-017 live-candle tests.
// eslint-disable-next-line react-refresh/only-export-components -- exported for the A-017 tests
export function applyTick(tick: TickData, ctx: RtCtx): void {
  // F5: same displayed-load gate as applyServerCandle — a tick is
  // bucketed by the CURRENT timeframe, so without it a tick after a
  // switch would seed a new-resolution bar into the old series (the
  // bucket is newer than the old last bar whenever the old series ends
  // before the new bucket starts).
  if (ctx.displayedLoadKey !== `${ctx.symbol}:${ctx.timeframe}`) return;
  if (!Number.isFinite(tick.timestamp) || tick.timestamp <= 0) return;
  const tickMs = toUnixMs(tick.timestamp);
  if (ctx.liveCandleTs.current && tickMs <= ctx.liveCandleTs.current) return;
  const prev = ctx.lastCandle.current;
  if (!prev) return;
  // A quote with no price (0 / 0, or not a number) is no trade: never paint it.
  if (!Number.isFinite(tick.bid) || !Number.isFinite(tick.ask) || tick.bid <= 0 || tick.ask < tick.bid) return;
  const mid = (tick.bid + tick.ask) / 2;
  // The live bar's price is the last trade price when the feed carries
  // it (fix/live-candle) — like tradingview.com, whose candle close is
  // the last price, not the mid. The last price changes ~2x as often as
  // the mid (it prints inside the spread), which is what makes the live
  // candle look alive. Without `last` (other providers) the mid stands,
  // as before. Bar OHLC from the server stays authoritative on gap-fill.
  const price = Number.isFinite(tick.last) && (tick.last as number) > 0 ? (tick.last as number) : mid;
  const bucketTime = chartClockFor(ctx.series).to(liveBucket(Math.floor(tickMs / 1000), ctx.timeframe, ctx.sessionOffset.current, ctx.sessionOpenByDay?.current, ctx.sessionRule.current)) as Time;
  const isContinuation = prev.time === bucketTime;
  const bar = buildTickBar(prev, isContinuation, bucketTime, price, ctx);
  if (!bar) return;
  const previousClose = ctx.previousClose.current;
  try {
    ctx.series.update(liveCandleStyle(bar, ctx));
  } catch {
    ctx.previousClose.current = previousClose;
    return;
  }
  ctx.lastCandle.current = bar;
  paintTickVolume(bar, isContinuation, bucketTime, ctx);
  ctx.setLegend((prevLegend) => candleToLegend(bar, isContinuation ? (prevLegend?.v ?? null) : null));
}

// Move an existing price line in place (applyOptions) or create it — avoids the
// remove+create churn that flickers the chart at tick rate.
function upsertPriceLine(
  ref: Ref<IPriceLine | null>,
  series: ISeriesApi<"Candlestick">,
  enabled: boolean,
  opts: Parameters<ISeriesApi<"Candlestick">["createPriceLine"]>[0],
): void {
  if (!enabled) {
    removePriceLineSafe(ref, series);
    return;
  }
  if (ref.current) {
    try {
      ref.current.applyOptions(opts);
      return;
    } catch {
      ref.current = null;
    }
  }
  ref.current = createPriceLineSafe(series, opts);
}

function applyBidAskLines(
  tick: TickData | undefined,
  prefs: { showBidLine: boolean; showAskLine: boolean; lineWidth: number; lineStyle: LineStyle },
  ctx: RtCtx,
): void {
  const series = ctx.series;
  if (!tick) {
    removePriceLineSafe(ctx.bidLine, series);
    removePriceLineSafe(ctx.askLine, series);
    removePriceLineSafe(ctx.midLine, series);
    return;
  }
  upsertPriceLine(ctx.bidLine, series, prefs.showBidLine, {
    price: tick.bid,
    color: ctx.colors.bidLine,
    // Settings → Scales and lines → Bid and ask: the line picker (width/
    // style) used to be ignored — the lines were always 2px dashed.
    lineWidth: Math.max(1, Math.min(4, prefs.lineWidth || 2)) as LineWidth,
    lineStyle: prefs.lineStyle,
    axisLabelVisible: true,
    // No title: the axis label shows the price only — the colour alone
    // identifies it (green = bid, red = ask).
    axisLabelColor: ctx.colors.bidLabelBg,
    axisLabelTextColor: getThemeToken("--text-on-accent", "#ffffff"),
  });
  upsertPriceLine(ctx.askLine, series, prefs.showAskLine, {
    price: tick.ask,
    color: ctx.colors.askLine,
    lineWidth: Math.max(1, Math.min(4, prefs.lineWidth || 2)) as LineWidth,
    lineStyle: prefs.lineStyle,
    axisLabelVisible: true,
    // No title: price only, colour identifies it.
    axisLabelColor: ctx.colors.askLabelBg,
    axisLabelTextColor: getThemeToken("--text-on-accent", "#ffffff"),
  });
  // With both lines hidden the candle series shows its own last-price label
  // (TradingView's look), so no separate mid line is drawn.
  removePriceLineSafe(ctx.midLine, series);
}

function detachPlugins(series: ISeriesApi<"Candlestick">, list: ISeriesPrimitive<Time>[]): void {
  for (const p of list) {
    try {
      series.detachPrimitive(p);
    } catch {
      /* stale ref */
    }
  }
}

function attachPlugins(
  series: ISeriesApi<"Candlestick">,
  ids: string[],
  ctx: PluginBuildCtx,
  list: ISeriesPrimitive<Time>[],
): void {
  for (const id of ids) {
    const p = buildPlugin(id, ctx);
    if (p) {
      try {
        series.attachPrimitive(p);
        list.push(p);
      } catch {
        /* ignore */
      }
    }
  }
}

// ── Server-data (setData) helpers ────────────────────────────────────────────
// Extracted from the historical-fetch / periodic-sync effect so its body stays
// under the complexity limit. Pure relocations — behaviour is unchanged.

function liveBarFrom(live: LiveCandleData, clock:ChartClock): CandlestickData<Time> | null {
  const ts = toUnixSeconds(live.timestamp);
  if (Number.isNaN(ts) || ts <= 0) return null;
  return { time: clock.to(ts) as Time, open: live.open, high: live.high, low: live.low, close: live.close };
}

function legendFromSeries(
  chartData: CandlestickData<Time>[],
  lastVolume: number | null,
): OhlcvLegend | null {
  const last = chartData[chartData.length - 1];
  if (!last) return null;
  return candleToLegend(last, lastVolume);
}

// The time scale runs on into the future (see futureBarTimes), so "latest"
// is the last real bar, not the end of the scale: these helpers place the
// view relative to it instead of using scrollToRealTime / scrollPosition.

/** Right margin in bars after the newest bar. */
function rightMarginBars(tf: string, override: string): number {
  if (override) return Number(override);
  return tf === "1m" ? 10 : 6;
}

/** Put the newest bar `margin` bars from the right edge, keeping the zoom (or `bars` wide). */
function scrollToLatest(chart: IChartApi | null, barCount: number, margin: number, bars?: number): { from: number; to: number } | null {
  const ts = chart?.timeScale();
  if (!ts || barCount === 0) return null;
  const r = ts.getVisibleLogicalRange();
  const span = bars ?? (r ? r.to - r.from : ts.width() / 6);
  const last = barCount - 1;
  const range = { from: last + margin - span, to: last + margin };
  ts.setVisibleLogicalRange(range);
  return range;
}

/** Whether the newest bar is on screen (the view follows new bars). */
function showsLatest(chart: IChartApi | null, barCount: number): boolean {
  const r = chart?.timeScale().getVisibleLogicalRange();
  return !r || r.to >= barCount - 1.5;
}

/** A new chart: TradingView's default 6px bars, or every bar when there are few. Returns the range it set. */
function initialView(chart: IChartApi | null, barCount: number, margin: number): { from: number; to: number } | null {
  const ts = chart?.timeScale();
  if (!ts) return null;
  // TradingView's default time zoom is 6px bars (~240 at 1h on a 1920px
  // screen, day labels ~144px apart — measured live 26 Nov 2026 from
  // real TradingView EURUSD 1h: day-label centres 144px apart, 24 bars/day
  // => 6px/bar). The quarter-pane zoom (~360 bars) widened the visible price
  // range so far that the EURUSD axis step coarsened to 0.002 while real TV
  // shows 0.001 (Phase 7 issue 1: Deriv EURUSD 1h range is 0.037 over 360
  // bars but 0.022 over 240, matching real TV's 1.087–1.109 window).
  // A-037: a zero width (not laid out yet) means the 240-bar default,
  // never a zero span — a zero-width range made the price fit fall back
  // to the whole loaded history.
  const fit = defaultInitialBarSpan(ts.width());
  return scrollToLatest(chart, barCount, margin, barCount > fit ? fit : barCount + margin);
}

// Re-apply the latest live bar after a periodic refetch (viewport preserved).
function reapplyLive(live: LiveCandleData | undefined, ctx: RtCtx): void {
  if (!live) return;
  const bar = liveBarFrom(live,chartClockFor(ctx.series));
  if (!bar) return;
  if (ctx.lastCandle.current && Number(bar.time) < Number(ctx.lastCandle.current.time)) return;
  const previousClose = ctx.previousClose.current;
  try {
    ctx.series.update(liveCandleStyle(bar, ctx));
    ctx.lastCandle.current = bar;
  } catch {
    ctx.previousClose.current = previousClose;
  }
}

// Replay the buffered live candle immediately after history is painted so the
// last bar isn't stuck at the final historical close until the next tick.
function replayBufferedLive(
  buffered: LiveCandleData | undefined,
  chartData: CandlestickData<Time>[],
  ctx: RtCtx,
): void {
  if (!buffered) return;
  const liveTs = toUnixSeconds(buffered.timestamp);
  const lastHistBarSec = chartClockFor(ctx.series).from((chartData[chartData.length - 1]?.time as number) ?? 0);
  if (Number.isNaN(liveTs) || liveTs <= 0 || liveTs < lastHistBarSec) return;
  const liveBar = liveBarFrom(buffered,chartClockFor(ctx.series));
  if (!liveBar) return;
  try {
    ctx.series.update(liveCandleStyle(liveBar, ctx));
    ctx.lastCandle.current = liveBar;
    ctx.liveCandleTs.current = toUnixMs(buffered.timestamp);
  } catch {
    /* safe to ignore — timestamp may be older than series */
  }
}

// If the freshest bar is >2 intervals stale, schedule one delayed refetch to
// close the gap before any live CandleUpdate paints over it. Throttled to 3 s.
function scheduleStaleRefetch(
  chartData: CandlestickData<Time>[],
  ctx: RtCtx,
): (() => void) | undefined {
  const lastBarSec = chartClockFor(ctx.series).from((chartData[chartData.length - 1]?.time as number) ?? 0);
  const nowSec = Math.floor(Date.now() / 1000);
  if (lastBarSec <= 0 || nowSec - lastBarSec <= intervalSecOf(ctx.timeframe) * 2) return undefined;
  const now = Date.now();
  if (now - ctx.gapAt.current <= 3_000) return undefined;
  ctx.gapAt.current = now;
  const { symbol, timeframe, qc } = ctx;
  const timer = window.setTimeout(() => {
    qc.invalidateQueries({ queryKey: queryKeys.market.candles(symbol, timeframe) });
  }, 1_500);
  return () => window.clearTimeout(timer);
}

// ── Position / order overlay helpers ─────────────────────────────────────────

type SlTpField = "takeProfit" | "stopLoss";
interface SlTpEntry {
  line: IPriceLine;
  price: number;
  positionId: string;
  field: SlTpField;
  side: string;
  entryPrice: number;
  quantity: number;
}
type SlTpMap = Map<string, SlTpEntry>;
interface OverlayOpts {
  symbol: string;
  colors: ChartColors;
  contractSize: number;
}

function clearPriceLines(series: ISeriesApi<"Candlestick">, list: IPriceLine[]): void {
  for (const pl of list) {
    try {
      series.removePriceLine(pl);
    } catch {
      /* ignore */
    }
  }
}

// One SL or TP line for a position, registered in the drag-to-edit map.
function addSlTpLine(
  series: ISeriesApi<"Candlestick">,
  pos: Position,
  field: SlTpField,
  price: number,
  pnl: number,
  out: IPriceLine[],
  map: SlTpMap,
  colors: ChartColors,
): void {
  const isTp = field === "takeProfit";
  const line = createPriceLineSafe(series, {
    price,
    color: isTp ? colors.tpLine : colors.slLine,
    lineWidth: 2,
    lineStyle: LineStyle.Dashed,
    axisLabelVisible: true,
    title: `${isTp ? "TP" : "SL"}  ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)}`,
  });
  if (!line) return;
  out.push(line);
  map.set(`${pos.id}:${isTp ? "tp" : "sl"}`, {
    line,
    price,
    positionId: pos.id,
    field,
    side: pos.side,
    entryPrice: pos.entryPrice,
    quantity: pos.quantity,
  });
}

function addPositionOverlay(
  series: ISeriesApi<"Candlestick">,
  pos: Position,
  opts: OverlayOpts,
  out: IPriceLine[],
  map: SlTpMap,
): void {
  if (pos.symbolName !== opts.symbol || !Number.isFinite(pos.entryPrice)) return;
  const entryLine = createPriceLineSafe(series, {
    price: pos.entryPrice,
    color: pos.side === "LONG" ? opts.colors.up : opts.colors.down,
    lineWidth: 1,
    lineStyle: LineStyle.Dotted,
    axisLabelVisible: true,
    title: `${pos.side === "LONG" ? "buy" : "sell"} ${pos.quantity.toFixed(2)}`,
  });
  if (entryLine) out.push(entryLine);
  const direction = pos.side === "LONG" ? 1 : -1;
  const pnlAt = (target: number) =>
    parseFloat(
      ((target - pos.entryPrice) * direction * pos.quantity * opts.contractSize).toFixed(2),
    );
  if (typeof pos.takeProfit === "number" && Number.isFinite(pos.takeProfit)) {
    addSlTpLine(
      series,
      pos,
      "takeProfit",
      pos.takeProfit,
      pnlAt(pos.takeProfit),
      out,
      map,
      opts.colors,
    );
  }
  if (typeof pos.stopLoss === "number" && Number.isFinite(pos.stopLoss)) {
    addSlTpLine(series, pos, "stopLoss", pos.stopLoss, pnlAt(pos.stopLoss), out, map, opts.colors);
  }
}

function addOrderOverlay(
  series: ISeriesApi<"Candlestick">,
  ord: Order,
  symbol: string,
  orderColor: string,
  out: IPriceLine[],
): void {
  if (
    ord.symbolName !== symbol ||
    ord.status !== "PENDING" ||
    !Number.isFinite(ord.price as number)
  ) {
    return;
  }
  const line = createPriceLineSafe(series, {
    price: ord.price as number,
    color: orderColor,
    lineWidth: 1,
    lineStyle: LineStyle.Dashed,
    axisLabelVisible: true,
    title: `[P] ${ord.side} ${ord.type} ${ord.quantity}`,
  });
  if (line) out.push(line);
}

// ── Chart interaction handlers ───────────────────────────────────────────────

// Crosshair left the series — restore the legend to the latest live bar exactly
// once so it doesn't stay frozen on the last hovered candle.
function restoreLegendOnLeave(
  restored: Ref<boolean>,
  lastCandle: Ref<CandlestickData<Time> | null>,
  legendVol: Ref<number | null>,
  setLegend: Dispatch<SetStateAction<OhlcvLegend | null>>,
): void {
  if (!restored.current && lastCandle.current) {
    setLegend(candleToLegend(lastCandle.current, legendVol.current));
  }
  restored.current = true;
}

// ── Replay trade-event marker helpers ────────────────────────────────────────

type ReplayTradeEvent = NonNullable<ChartPanelProps["replayTradeEvents"]>[number];

function entryMarker(ev: ReplayTradeEvent, time: Time): SeriesMarker<Time> {
  const isBuy = ev.side === "BUY";
  return {
    time,
    position: isBuy ? "belowBar" : "aboveBar",
    color: isBuy ? getThemeToken("--replay-buy", "#86D09A") : getThemeToken("--replay-sell", "#F4A0A8"),
    shape: isBuy ? "arrowUp" : "arrowDown",
    text: isBuy ? "B" : "S",
  };
}

function exitMarker(ev: ReplayTradeEvent, time: Time): SeriesMarker<Time> {
  const profit = ev.pnl != null && ev.pnl >= 0;
  const text = ev.pnl != null ? `${ev.pnl >= 0 ? "+" : ""}$${Math.abs(ev.pnl).toFixed(0)}` : "Exit";
  return {
    time,
    position: profit ? "aboveBar" : "belowBar",
    color: profit ? getThemeToken("--market-bull", "#86D09A") : getThemeToken("--market-bear", "#F4A0A8"),
    shape: "circle",
    text,
  };
}

function buildReplayMarker(ev: ReplayTradeEvent, timeframe: Timeframe, clock:ChartClock): SeriesMarker<Time> | null {
  const evMs = new Date(ev.timestamp).getTime();
  if (Number.isNaN(evMs)) return null;
  const time = clock.to(liveBucket(Math.floor(evMs / 1000), timeframe)) as Time;
  if (ev.type === "entry") return entryMarker(ev, time);
  if (ev.type === "exit") return exitMarker(ev, time);
  return {
    time,
    position: "aboveBar",
    color: getThemeToken("--replay-rule", "#F4CB78"),
    shape: "square",
    text: ev.ruleCode ?? "Rule",
  };
}

// ── HUD presentational sub-components ────────────────────────────────────────
// Extracted so the legend's per-value colour ternaries live here instead of
// inflating the ChartPanel render function's cognitive complexity.

interface PickLine {
  x: number;
  /** Cursor y, where the scissors sit. */
  y: number;
  /** Time of the bar under the cursor, for the "Re:" label on the time axis. */
  time: number;
  intraday: boolean;
  /** Price-scale width and time-scale height: the overlay stays off the axes. */
  right: number;
  bottom: number;
}

/**
 * Replay's select-bar step, as TradingView draws it: a blue line through the
 * hovered bar down across the time axis, scissors at the cursor, the bars to
 * the right faded, and a blue "Re: <date>" label on the time axis.
 */
function ReplayPickOverlay({ x }: { x: PickLine }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-[5]">
      <div className="absolute top-0 bg-card/65" style={{ left: x.x + 1, right: x.right, bottom: x.bottom }} />
      <div className="absolute bottom-0 top-0 w-px bg-[var(--accent-primary)]" style={{ left: x.x }} />
      <Scissors
        className="absolute h-[18px] w-[18px] -translate-x-1/2 -translate-y-1/2 -rotate-90 text-foreground"
        strokeWidth={1.5}
        style={{ left: x.x + 1, top: x.y }}
      />
      <div
        className="absolute flex -translate-x-1/2 items-center whitespace-nowrap bg-[var(--accent-primary)] px-1.5 text-[12px] text-[var(--text-on-accent)]"
        style={{ left: x.x, bottom: 0, height: x.bottom - 2 }}
      >
        Re: {formatAxisTime(x.time, x.intraday)}
      </div>
    </div>
  );
}

const TF_LABEL: Record<string, string> = {
  "1m": "1", "2m": "2", "3m": "3", "5m": "5", "10m": "10", "15m": "15", "30m": "30", "45m": "45", "67m": "67", "90m": "90",
  "1h": "1h", "2h": "2h", "3h": "3h", "4h": "4h",
  "1d": "1D", "2d": "2D", "7d": "7D",
  "1w": "1W", "2w": "2W",
  "1M": "1M", "3M": "3M", "6M": "6M", "12M": "12M",
};

type LegendPreferences = Pick<ChartPreferences,
  "showOhlcLegend" | "showSymbolTitle" | "showSymbolLogo" | "showMarketStatus" | "showQuoteButtons" | "tradingBuySellButtons" | "showBarChange" | "showLegendVolume" | "showLastDayChange" | "titleMode"
>;

/** UTC/local day key for a bar timestamp (seconds), in the chart's timezone. */
function dayKey(timeSec: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(timeSec * 1000));
}

/** The previous day's close and the current day's high/low, from the loaded bars. */
export interface DayLevels {
  prevDayClose: number;
  dayHigh: number;
  dayLow: number;
}

function computeDayLevels(bars: CandlestickData<Time>[], timeZone: string): DayLevels | null {
  if (bars.length === 0) return null;
  const last = bars[bars.length - 1]!;
  const lastKey = dayKey(Number(last.time), timeZone);
  let dayStart = bars.length - 1;
  while (dayStart > 0 && dayKey(Number(bars[dayStart - 1]!.time), timeZone) === lastKey) dayStart--;
  if (dayStart === 0) return null;
  const dayBars = bars.slice(dayStart);
  return {
    prevDayClose: bars[dayStart - 1]!.close,
    dayHigh: Math.max(...dayBars.map((b) => b.high)),
    dayLow: Math.min(...dayBars.map((b) => b.low)),
  };
}

/** Darken a #rrggbb colour by a factor (1 = unchanged); anything else passes through. */
function shadeHex(hex: string, factor: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1]!, 16);
  const r = Math.round(((n >> 16) & 255) * factor);
  const g = Math.round(((n >> 8) & 255) * factor);
  const b = Math.round((n & 255) * factor);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

/** The legend's lines for a snapshot: the series with O / H / L / C and change, then Vol. */
/** Legend value text for an indicator row, from the Status-line settings. */
function indicatorParamsText(
  params: Record<string, number> | undefined,
  showInputs: boolean,
  showValues: boolean,
): string | undefined {
  const entries = Object.entries(params ?? {});
  if (entries.length === 0 || (!showInputs && !showValues)) return undefined;
  return entries
    .map(([name, value]) => {
      const label = FIELDS[name]?.label ?? name;
      if (showInputs && showValues) return `${label} ${value}`;
      if (showValues) return `${value}`;
      return label;
    })
    .join(", ");
}

function snapshotLegendLines(
  selectedSymbol: string,
  description: string | null,
  timeframe: Timeframe,
  legend: OhlcvLegend | null,
  digits: number,
  showVolume: boolean,
  prefs: LegendPreferences,
  prevDayClose: number | null,
): LegendLine[] {
  const colon = selectedSymbol.indexOf(":");
  const exchange = colon > 0 ? selectedSymbol.slice(0, colon) : null;
  const ticker = displayTicker(selectedSymbol);
  const titleText = prefs.titleMode === "Ticker" ? ticker : prefs.titleMode === "Description" ? (description ?? ticker) : (description || ticker);
  const text = prefs.showSymbolTitle
    ? [titleText, TF_LABEL[timeframe] ?? timeframe, exchange].filter(Boolean).join(" · ")
    : "";
  if (!legend) return text ? [{ text, values: [] }] : [];
  const color = legend.c >= legend.o ? getThemeToken("--market-bull", "#86D09A") : getThemeToken("--market-bear", "#F4A0A8");
  const change = legend.c - legend.o;
  const sign = (v: number) => (v >= 0 ? "+" : "−");
  const dayChange = prevDayClose != null ? legend.c - prevDayClose : null;
  const dayPct = dayChange != null && prevDayClose !== 0 ? (dayChange / prevDayClose!) * 100 : null;
  return [
    {
      text,
      values: [
        ...(prefs.showOhlcLegend ? [
          { title: "O", value: legend.o.toFixed(digits), color },
          { title: "H", value: legend.h.toFixed(digits), color },
          { title: "L", value: legend.l.toFixed(digits), color },
          { title: "C", value: legend.c.toFixed(digits), color },
        ] : []),
        ...(prefs.showBarChange ? [{
          value: `${sign(change)}${Math.abs(change).toFixed(digits)} (${sign(legend.change)}${Math.abs(legend.change).toFixed(2)}%)`, color,
        }] : []),
        ...(prefs.showLastDayChange && dayChange != null && dayPct != null ? [{
          value: `${sign(dayChange)}${Math.abs(dayChange).toFixed(digits)} (${sign(dayPct)}${Math.abs(dayPct).toFixed(2)}%)`,
          color: dayChange >= 0 ? getThemeToken("--market-bull", "#86D09A") : getThemeToken("--market-bear", "#F4A0A8"),
        }] : []),
      ],
    },
    ...(showVolume && prefs.showLegendVolume ? [{ text: "Vol", values: [{ value: compactVolume(legend.v, volumeSettingsFromPrefs(prefs).precision), color }] }] : []),
  ].filter((line) => line.text || line.values.length);
}

function OhlcValue({ label, value, digits, tone, flash }: { label: string; value: number; digits: number; tone: string; flash?: "up" | "down" | null }) {
  return (
    <span className="whitespace-nowrap">
      <span className="text-foreground">{label}</span>
      <span className={cn(tone, flash === "up" ? "ax-flash-up" : flash === "down" ? "ax-flash-down" : undefined)}>{value.toFixed(digits)}</span>
    </span>
  );
}

/** A TradingView-style SELL / BUY quote box under the legend title. */
function QuoteBox({
  side,
  price,
  digits,
  onClick,
  solid,
}: {
  side: "SELL" | "BUY";
  price: number;
  digits: number;
  onClick?: () => void;
  /** Filled boxes, as TradingView shows them once a broker is connected. */
  solid?: boolean;
}) {
  const sell = side === "SELL";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      title={onClick ? `${sell ? "Sell" : "Buy"} at market` : undefined}
      className={cn(
        // TradingView: 59 × 34, 0 10px 2px padding, 6px corners, 13px regular text.
        "pointer-events-auto flex h-[34px] min-w-[59px] flex-col items-center justify-center rounded-[6px] border bg-card px-[10px] pb-[2px] leading-none transition-colors",
        solid
          ? sell
            ? "ax-quote-solid-sell"
            : "ax-quote-solid-buy"
          : sell
            ? "ax-quote-outline-sell"
            : "ax-quote-outline-buy",
        !onClick && "pointer-events-none",
      )}
    >
      <span className="text-[13px] tabular-nums">
        {price.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}
      </span>
      <span className="mt-0.5 text-[10px] tracking-wide">{side}</span>
    </button>
  );
}

/**
 * Which legend rows exist, and whether any of them is a real indicator.
 * Session breaks is a legend ROW (it renders with eye / gear / trash like
 * Vol) but it is not an indicator: the "^" collapse toggle is the
 * indicators' toggle, so it shows only for Vol or a library indicator.
 * Counting Session breaks as an indicator left a lone "^" under a
 * Session-breaks-only legend (owner report, 4 Dec 2026) — the same lone
 * arrow A-040 removed for the empty legend, one row up.
 */
export function legendRowVisibility(
  chartPrefs: ChartPreferences,
  indicators: ActiveIndicator[],
): { hasLegendRows: boolean; hasIndicatorRows: boolean } {
  const hasLibraryIndicator = indicators.some(({ type }) =>
    INDICATOR_REGISTRY.some((config) => config.type === type),
  );
  return {
    hasLegendRows: chartPrefs.showVolume || chartPrefs.sessionBreaks || hasLibraryIndicator,
    hasIndicatorRows: chartPrefs.showVolume || hasLibraryIndicator,
  };
}

// Symbol / interval / exchange and OHLC header in the chart's top-left corner,
// laid out like TradingView's legend.
export function ChartLegendHeader({
  selectedSymbol,
  description,
  timeframe,
  legend,
  tick,
  pipDigits,
  prefs,
  prevDayClose,
  isReplaying,
  replayPrice,
  onMarketOrder,
  tradingConnected,
  availableWidth,
  symbolCategory,
  children,
  hasLegendRows,
  hasIndicatorRows,
}: {
  /** The legend's available width (px), which picks its layout as TradingView's does. */
  availableWidth: number;
  selectedSymbol: string;
  description?: string | null;
  timeframe: Timeframe;
  legend: OhlcvLegend | null;
  tick?: TickData;
  pipDigits: number;
  prefs: LegendPreferences;
  /** Close of the previous day, for the "Last day change values" row. */
  prevDayClose?: number | null;
  isReplaying: boolean;
  /** Close of the bar under the replay cursor: what replay orders fill at. */
  replayPrice?: number;
  onMarketOrder?: (side: "BUY" | "SELL") => void;
  tradingConnected?: boolean;
  /** Instrument category ("forex", "commodity", …) for the closure fallback when sessions are unavailable. */
  symbolCategory?: string;
  children?: React.ReactNode;
  /**
   * Whether the legend has at least one row at all (Vol, Session breaks,
   * or a library indicator) — gates the rows container. Passed by the
   * caller, which knows the real rows. A-040: this must NOT be derived
   * from Children.toArray(children): production passes a single
   * <ChartLegendRows> element, so that count was always 1 and the "^"
   * toggle always rendered, even with zero rows.
   */
  hasLegendRows: boolean;
  /**
   * Whether the legend has at least one REAL indicator row (Vol or a
   * library indicator) — gates the "^" collapse toggle only. Session
   * breaks is a row, not an indicator, so a Session-breaks-only legend
   * has rows but no toggle.
   */
  hasIndicatorRows: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  // With no indicator the toggle unmounts, so a legend collapsed while
  // its last indicator was present must expand again — the rows show
  // whenever there is no indicator to collapse, instead of staying
  // hidden with no way to bring the Session breaks row back.
  // The market status pill needs the symbol's sessions (TradingView's symbol info).
  const sessions = useSymbolSessions(selectedSymbol);
  // Sessions are unavailable in cloud mode (TradingView/Yahoo disabled), so
  // the null-sessions fallback must not claim "Live data" during a closure:
  // the same useMarketClosure the removed banner used decides it instead —
  // closed → the grey-ring pill with the closure detail; otherwise the
  // green dot, and only with a fresh quote behind it.
  const closureProvider = useActiveProvider(selectedSymbol);
  const { closure, age, online } = useMarketClosure(selectedSymbol, closureProvider, symbolCategory, tick?.timestamp);
  const freshQuote = online && age !== null && age <= 60_000;
  const quoteStatus = !online ? "Network offline" : age === null ? "Waiting for quote" : "Quote is stale";
  const colon = selectedSymbol.indexOf(":");
  const exchange = colon > 0 ? selectedSymbol.slice(0, colon) : null;
  const ticker = displayTicker(selectedSymbol);
  const title = prefs.titleMode === "Ticker" ? ticker : prefs.titleMode === "Description" ? (description ?? ticker) : (description || ticker);
  const up = legend ? legend.c >= legend.o : true;
  // Feel Pass — live price flash: the close value tints up/down on each
  // tick and fades (ax-flash-up/down), so the legend breathes with the
  // feed instead of swapping numbers silently. Subtle, 600ms, and off
  // entirely under prefers-reduced-motion (tokens.css).
  const prevCloseRef = useRef<number | null>(null);
  const [closeFlash, setCloseFlash] = useState<"up" | "down" | null>(null);
  useEffect(() => {
    if (!legend) return;
    const prev = prevCloseRef.current;
    prevCloseRef.current = legend.c;
    if (prev == null || prev === legend.c) return;
    setCloseFlash(legend.c > prev ? "up" : "down");
    const timer = setTimeout(() => setCloseFlash(null), 600);
    return () => clearTimeout(timer);
  }, [legend]);
  const tone = up ? "text-[var(--market-bull)]" : "text-[var(--market-bear)]";
  const absChange = legend ? legend.c - legend.o : 0;
  const dayChange = legend && prevDayClose != null ? legend.c - prevDayClose : null;
  const dayPct = dayChange != null && prevDayClose !== 0 ? (dayChange / prevDayClose!) * 100 : null;
  const dayTone = dayChange != null && dayChange >= 0 ? "text-[var(--market-bull)]" : "text-[var(--market-bear)]";
  // In replay the quote boxes trade the close of the bar under the cursor.
  const bid = isReplaying ? replayPrice : tick?.bid;
  const ask = isReplaying ? replayPrice : tick?.ask;
  const hasValues = legend !== null && (prefs.showOhlcLegend || prefs.showBarChange || prefs.showLastDayChange);
  // Buy/sell quote buttons: Settings → Status line → "Buy/sell buttons"
  // (showQuoteButtons) and Settings → Trading → General → "Buy/sell
  // buttons" (tradingBuySellButtons) are the same buttons surfaced in two
  // tabs — either one turns them on. The Trading one used to be ignored.
  const hasQuotes = (prefs.showQuoteButtons || prefs.tradingBuySellButtons) && bid != null && ask != null;
  // The legend's width modes (LegendRenderer.updateMode).
  const stacked = availableWidth < 542;
  const hideUnimportant = availableWidth <= 272;
  const showIntervalAndExchange = availableWidth >= 442;

  return (
    <div className="ax-legend ax-numeric absolute top-1.5 left-2 z-10 select-none pointer-events-none text-[13px] leading-[20px]">
      {/* TradingView's series row: the title block (it never wraps; its titles
          shrink, the exchange three times faster) then the values, which wrap
          onto their own line when they don't fit. Under 542px they always go
          below; at 272px and under O / H / L are dropped; under 442px the
          interval and exchange titles are. */}
      <div
        className={cn("flex max-w-full", stacked ? "flex-col items-start" : "flex-wrap items-center")}
        style={{ maxWidth: availableWidth }}
      >
        <div className="flex min-w-0 max-w-full flex-nowrap items-center gap-1.5">
          {prefs.showSymbolLogo && <SymbolFlags symbol={selectedSymbol} size={18} />}
          {prefs.showSymbolTitle && (
          <span className="flex min-w-0 items-center overflow-hidden whitespace-nowrap text-[16px] text-foreground">
            <span className="min-w-[23px] truncate" style={{ flex: "0 1 auto" }}>{title}</span>
            {showIntervalAndExchange && (
              <span className="min-w-[23px] shrink-0">
                <span className="mx-1 text-muted-foreground">·</span>
                {TF_LABEL[timeframe] ?? timeframe}
              </span>
            )}
            {showIntervalAndExchange && exchange && (
              <span className="min-w-[23px] truncate" style={{ flex: "0 3 auto" }}>
                <span className="mx-1 text-muted-foreground">·</span>
                {exchange}
              </span>
            )}
          </span>
          )}
          {prefs.showMarketStatus && !isReplaying && sessions && <MarketStatusPill sessions={sessions} />}
          {prefs.showMarketStatus && !isReplaying && !sessions && closure && (
            <span
              title={`Market closed · ${closure}`}
              aria-label="Market closed"
              className={cn(
                "relative flex h-[18px] w-[18px] shrink-0 items-center justify-center overflow-hidden rounded-[9px]",
                "bg-[var(--pill)]",
                TONE.close,
              )}
            >
              <StatusIcon status="close" />
            </span>
          )}
          {prefs.showMarketStatus && !isReplaying && !sessions && !closure && (
            <span
              title={freshQuote ? "Live data" : quoteStatus}
              aria-label={freshQuote ? "Live data" : quoteStatus}
              className={cn("flex h-[20px] shrink-0 items-center rounded-[10px] px-[7px]", freshQuote ? "bg-[color-mix(in_srgb,var(--market-bull)_15%,transparent)]" : "bg-pill")}
            >
              <span className={cn("h-[7px] w-[7px] rounded-full", freshQuote ? "bg-[var(--market-bull)] ax-live-dot" : "bg-muted-foreground")} />
            </span>
          )}
          {isReplaying && (
            <span
              title="Bar replay is on"
              className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[var(--text-on-accent)]"
            >
              <svg viewBox="0 0 16 16" className="h-2.5 w-2.5" fill="currentColor" aria-hidden="true">
                <path d="M8 3v10L1.5 8zM15 3v10L8.5 8z" />
              </svg>
            </span>
          )}
        </div>
        {hasValues && !collapsed && (
          // A values row too long for the legend is cut off with an ellipsis.
          <span className={cn("block max-w-full overflow-hidden text-ellipsis whitespace-nowrap tabular-nums [&>span]:mr-2", !stacked && "ml-1")}>
            {prefs.showOhlcLegend && (
              <>
                {!hideUnimportant && <OhlcValue label="O" value={legend.o} digits={pipDigits} tone={tone} />}
                {!hideUnimportant && <OhlcValue label="H" value={legend.h} digits={pipDigits} tone={tone} />}
                {!hideUnimportant && <OhlcValue label="L" value={legend.l} digits={pipDigits} tone={tone} />}
                <OhlcValue label="C" value={legend.c} digits={pipDigits} tone={tone} flash={closeFlash} />
              </>
            )}
            {prefs.showBarChange && <span className={cn("whitespace-nowrap", tone)}>
              {absChange >= 0 ? "+" : "−"}
              {Math.abs(absChange).toFixed(pipDigits)} ({legend.change >= 0 ? "+" : "−"}
              {Math.abs(legend.change).toFixed(2)}%)
            </span>}
            {prefs.showLastDayChange && dayChange != null && dayPct != null && <span className={cn("whitespace-nowrap", dayTone)}>
              {dayChange >= 0 ? "+" : "−"}
              {Math.abs(dayChange).toFixed(pipDigits)} ({dayPct >= 0 ? "+" : "−"}
              {Math.abs(dayPct).toFixed(2)}%)
            </span>}
          </span>
        )}
      </div>

      {!collapsed && hasQuotes && (
        // TradingView's strip: 4px 5px padding on half-transparent white, the
        // spread in 10px between the two boxes.
        <div className="-ml-[4px] mt-[2px] flex w-fit items-center bg-card/50 px-[5px] py-1">
          <QuoteBox side="SELL" price={bid} digits={pipDigits} solid={tradingConnected} onClick={onMarketOrder && (() => onMarketOrder("SELL"))} />
          <span className="w-[35px] text-center text-[10px] tabular-nums text-foreground">
            {(ask - bid).toFixed(Math.min(pipDigits, 2))}
          </span>
          <QuoteBox side="BUY" price={ask} digits={pipDigits} solid={tradingConnected} onClick={onMarketOrder && (() => onMarketOrder("BUY"))} />
        </div>
      )}

      {(!collapsed || !hasIndicatorRows) && hasLegendRows && (
        <div className="pointer-events-auto flex max-h-[min(40vh,260px)] w-fit flex-col items-start gap-0.5 overflow-auto empty:hidden" style={{ maxWidth: availableWidth }}>
          {children}
        </div>
      )}

      {hasIndicatorRows && <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        title={collapsed ? "Show legend" : "Hide legend"}
        aria-label={collapsed ? "Show legend" : "Hide legend"}
        aria-expanded={!collapsed}
        className="pointer-events-auto mt-1 flex h-[22px] w-[26px] items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
      >
        <svg viewBox="0 0 12 12" className={cn("h-3 w-3 transition-transform", collapsed && "rotate-180")} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M3 7.5l3-3 3 3" />
        </svg>
      </button>}
    </div>
  );
}

// Floating toolbar / settings dialog for the currently selected drawing.
// Extracted so the selection branching doesn't inflate ChartPanel's CC.
export function DrawingOverlays({
  drawing,
  drawings,
  anchorBounds,
  savedPosition,
  onPositionChange,
  showSettings,
  settingsInitialTab,
  settingsTabRequest,
  currentTf,
  tickSize,
  barIndexOf,
  barTimeAt,
  onUpdate,
  onUpdateMany,
  onClone,
  onCloneMany,
  onRemove,
  onRemoveMany,
  onOpenSettings,
  onOpenVisibilitySettings,
  onCloseSettings,
  onPreview,
  onPreviewMany,
}: {
  drawing: DrawingLine | null;
  /** Multi-selection (2+): the bulk toolbar / dialog take over. */
  drawings?: DrawingLine[];
  /** A-032: screen bbox of the selected drawing(s) in pane pixels — the
   * floating toolbar anchors just above it. Null keeps the top-right
   * fallback (no selection, or the drawing is off-screen). */
  anchorBounds?: { left: number; top: number; right: number; bottom: number } | null;
  /**
   * A-038: the owner's dragged toolbar position (pane pixels), or null
   * when he never dragged it — a saved position wins over the anchor.
   */
  savedPosition?: ToolbarPosition | null;
  /** A-038: called once per drag (on release) with the final position. */
  onPositionChange?: (pos: ToolbarPosition) => void;
  showSettings: boolean;
  /** Tab the multi-select dialog opens on. */
  settingsInitialTab?: MultiSettingsTab;
  /** A-039: one-shot tab for the single-drawing settings dialog —
    a trendline double-click opens it on the Text tab. */
  settingsTabRequest?: { id: string; tab: SettingsTab } | null;
  currentTf: string;
  tickSize?: number;
  barIndexOf?: (time: number) => number | null;
  barTimeAt?: (index: number) => number | null;
  onUpdate: (d: DrawingLine) => void;
  onUpdateMany?: (ds: DrawingLine[]) => void;
  onClone: () => void;
  onCloneMany?: () => void;
  onRemove: () => void;
  onRemoveMany?: (ids: string[]) => void;
  onOpenSettings: () => void;
  onOpenVisibilitySettings?: () => void;
  onCloseSettings: () => void;
  /** Live-preview the settings draft on the chart (never persists). */
  onPreview?: (d: DrawingLine | null) => void;
  /** Live-preview the multi-select drafts on the chart (never persists). */
  onPreviewMany?: (ds: DrawingLine[] | null) => void;
}) {
  // UI-only, bounded per drawing ID; reopening must not alter drawing data.
  const [lastTabs, setLastTabs] = useState<Record<string, SettingsTab>>({});
  const multi = (drawings?.length ?? 0) > 1;
  if (multi) {
    const selected = drawings!;
    // Bulk edits remember each tool's style default, as the single
    // toolbar does — so the next drawing the owner draws starts with
    // the bulk-applied style instead of resetting to default blue.
    const rememberMany = (next: DrawingLine[]) => {
      for (const d of next) {
        const before = selected.find((x) => x.id === d.id);
        if (before) rememberDrawingStyle(before, d);
      }
    };
    if (showSettings) {
      return (
        <PanelBoundary fallback={null}><MultiDrawingSettingsDialog
          key={selected.map((d) => d.id).join(",")}
          initialTab={settingsInitialTab}
          drawings={selected}
          currentTf={currentTf}
          barIndexOf={barIndexOf}
          barTimeAt={barTimeAt}
          onUpdateMany={(next) => { rememberMany(next); onUpdateMany?.(next); }}
          onClose={onCloseSettings}
          onPreview={onPreviewMany}
        /></PanelBoundary>
      );
    }
    return (
      <DrawingToolbar
        drawing={selected[0]!}
        drawings={selected}
        anchorBounds={anchorBounds}
        savedPosition={savedPosition}
        onPositionChange={onPositionChange}
        onUpdate={(next) => { rememberDrawingStyle(selected[0]!, next); onUpdate(next); }}
        onUpdateMany={(next) => { rememberMany(next); onUpdateMany?.(next); }}
        onClone={onClone}
        onCloneMany={onCloneMany}
        onRemove={onRemove}
        onRemoveMany={onRemoveMany}
        onOpenSettings={onOpenSettings}
        onOpenVisibilitySettings={onOpenVisibilitySettings}
      />
    );
  }
  if (!drawing) return null;
  const tabKey = `${drawing.type}:${drawing.id}`;
  if (showSettings) {
    return (
      <PanelBoundary fallback={null}><DrawingSettingsDialog
        key={drawing.id}
        initialTab={settingsTabRequest?.id === drawing.id ? settingsTabRequest.tab : lastTabs[tabKey]}
        onTabChange={(tab) => setLastTabs(previous => {
          const next = { ...previous };
          delete next[tabKey];
          next[tabKey] = tab;
          const keys = Object.keys(next);
          if (keys.length > 256) delete next[keys[0]!];
          return next;
        })}
        drawing={drawing}
        currentTf={currentTf}
        tickSize={tickSize}
        barIndexOf={barIndexOf}
        barTimeAt={barTimeAt}
        onUpdate={onUpdate}
        onRemove={onRemove}
        onClose={onCloseSettings}
        onPreview={onPreview}
      /></PanelBoundary>
    );
  }
  return (
    <DrawingToolbar
      drawing={drawing}
      anchorBounds={anchorBounds}
      savedPosition={savedPosition}
      onPositionChange={onPositionChange}
      onUpdate={(next) => { rememberDrawingStyle(drawing, next); onUpdate(next); }}
      onClone={onClone}
      onRemove={onRemove}
      onOpenSettings={onOpenSettings}
    />
  );
}


// ═══════════════════════════════════════════════════════════
// CHART PANEL (lightweight-charts)
// ═══════════════════════════════════════════════════════════

export interface ChartLegendRowsProps {
  chartPrefs: ChartPreferences;
  legend: OhlcvLegend | null;
  volumeHidden: boolean;
  sessionBreaksHidden: boolean;
  indicators: ActiveIndicator[];
  onUpdateIndicator: (type: IndicatorType, settings: IndicatorSettings) => void;
  onRemoveIndicator: (type: IndicatorType) => void;
  setVolumeHidden: Dispatch<SetStateAction<boolean>>;
  setSessionBreaksHidden: Dispatch<SetStateAction<boolean>>;
  setIndicatorEditor: Dispatch<SetStateAction<{ kind: "indicator"; type: IndicatorType } | { kind: "volume" } | null>>;
  setSettingsInitialSection: Dispatch<SetStateAction<ChartSettingsSection | undefined>>;
  setShowChartSettings: (open: boolean) => void;
}

/**
 * The chart legend's indicator rows: Vol, Session breaks, and the library
 * indicators. Volume profiles (FRVP / AVP) are deliberately NOT rendered
 * here — they are DRAWINGS, not indicators, and the legend must not list
 * them (A-020). They stay visible on the chart and remain manageable via
 * the drawing toolbar, the Object Tree (which does list them), and canvas
 * double-click.
 */
export function ChartLegendRows({
  chartPrefs,
  legend,
  volumeHidden,
  sessionBreaksHidden,
  indicators,
  onUpdateIndicator,
  onRemoveIndicator,
  setVolumeHidden,
  setSessionBreaksHidden,
  setIndicatorEditor,
  setSettingsInitialSection,
  setShowChartSettings,
}: ChartLegendRowsProps) {
  // Volume's settings (A-031): the legend label gains the MA length when
  // the MA is on and "Inputs in status line" is checked — TV shows
  // "Vol · Ticks 20" — and the value uses the Precision setting.
  const volumeSettings = useMemo(() => volumeSettingsFromPrefs(chartPrefs), [chartPrefs]);
  const volumeLabel = volumeSettings.maEnabled && volumeSettings.inputsInStatusLine
    ? `Vol ${volumeSettings.maLength}`
    : "Vol";
  return (
    <>
      {chartPrefs.showVolume && (
        <ChartIndicatorRow
          label={volumeLabel}
          hidden={volumeHidden}
          showTitle={chartPrefs.showIndicatorTitles}
          showBackground={chartPrefs.showIndicatorBackground}
          backgroundOpacity={Number(chartPrefs.indicatorBackgroundOpacity) || 0}
          value={legend && !volumeHidden && chartPrefs.showLegendVolume && (
            <span className="tabular-nums" style={{ color: volumeBarColor(legend.c, legend.o, undefined, volumeSettings) }}>
              {compactVolume(legend.v, volumeSettings.precision)}
            </span>
          )}
          onToggle={() => setVolumeHidden((hidden) => !hidden)}
          onSettings={() => setIndicatorEditor({ kind: "volume" })}
          onRemove={() => {
            setVolumeHidden(false);
            updateChartPreferences({ showVolume: false });
          }}
          showMore
        />
      )}
      {chartPrefs.sessionBreaks && (
        <ChartIndicatorRow
          label="Session breaks"
          hidden={sessionBreaksHidden}
          showTitle={chartPrefs.showIndicatorTitles}
          showBackground={chartPrefs.showIndicatorBackground}
          backgroundOpacity={Number(chartPrefs.indicatorBackgroundOpacity) || 0}
          onToggle={() => setSessionBreaksHidden((hidden) => !hidden)}
          onSettings={() => {
            setSettingsInitialSection("session-breaks");
            setShowChartSettings(true);
          }}
          onRemove={() => {
            setSessionBreaksHidden(false);
            updateChartPreferences({ sessionBreaks: false });
          }}
        />
      )}
      {indicators.map(({ type, settings }) => {
        const config = INDICATOR_REGISTRY.find((indicator) => indicator.type === type);
        if (!config) return null;
        return (
          <ChartIndicatorRow
            key={type}
            label={config.label}
            hidden={settings.hidden}
            showTitle={chartPrefs.showIndicatorTitles}
            showBackground={chartPrefs.showIndicatorBackground}
            backgroundOpacity={Number(chartPrefs.indicatorBackgroundOpacity) || 0}
            value={(() => {
              const text = indicatorParamsText(settings.params, chartPrefs.showIndicatorInputs, chartPrefs.showIndicatorValues);
              return text ? <span className="tabular-nums text-muted-foreground">{text}</span> : undefined;
            })()}
            onToggle={() => onUpdateIndicator(type, { hidden: !settings.hidden })}
            onSettings={() => setIndicatorEditor({ kind: "indicator", type })}
            onRemove={() => onRemoveIndicator(type)}
          />
        );
      })}
    </>
  );
}

export function ChartPanel({
  showAttributionLogo = true,
  paneActive = true,
  workspaceServices = true,
  initialPaneRange,
  historyError,
  historyQueryLoading,
  candles,
  selectedSymbol,
  timeframe,
  isDark,
  indicators,
  onUpdateIndicator,
  onRemoveIndicator,
  drawingTool,
  cursorMode = "cross",
  drawings,
  onAddDrawing,
  onUpdateDrawing,
  onRemoveDrawing,
  onUpdateDrawings,
  onRemoveDrawings,
  onDrawingComplete,
  onDrawingToolSelect,
  onUndoDrawing,
  onRedoDrawing,
  onRecordPrefsChange,
  magnetMode = "none",
  stayInDrawingMode = false,
  positions,
  orders,
  draftExits,
  onDraftExitDrag,
  tick,
  liveCandle,
  pipDigits,
  symbolInfo,
  onModifyPosition,
  replayTradeEvents,
  activePlugins = [],
  onTogglePlugin,
  accountEquity = 0,
  accountId,
  onQuickOrder,
  onAddAlert,
  onClearDrawings,
  onClearIndicators,
  isReplaying = false,
  replayMarkPrice,
  replayPicking = false,
  onReplayPick,
  historicalExtra: historicalExtraProp,
  setHistoricalExtra: setHistoricalExtraProp,
  onMarketOrder,
  onChartApi,
  snapshotLegendRef,
  settingsOpen = false,
  onSettingsOpenChange,
  onCrosshairBar,
  tradingConnected = false,
}: ChartPanelProps) {
  const queryClient = useQueryClient();
  const lastGapRefetchAtRef = useRef<number>(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);

  // Scroll-triggered historical extension — older bars prepended as the user
  // scrolls left past what the initial deep-fetch already loaded. When the
  // host passes its own state (terminal context), scroll-loaded bars live
  // there so the replay can start on them too (D1); otherwise the panel
  // keeps a local copy, as before.
  const [localHistoricalExtra, setLocalHistoricalExtra] = useState<{ view: string; bars: Candle[] }>({
    view: `${selectedSymbol}:${timeframe}`,
    bars: [],
  });
  const historicalExtra = historicalExtraProp ?? localHistoricalExtra;
  const setHistoricalExtra = setHistoricalExtraProp ?? setLocalHistoricalExtra;
  const loadMoreRef = useRef<LoadMoreState>({
    loading: false,
    noMoreData: false,
    lastFetchedBeforeMs: 0,
    fetchFromMs: 0,
    emptyWindows: 0,
  });
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  // A-031: the Volume plot style switches series — histogram for
  // Columns/Histogram, line for the line variants, area for the Area
  // variants — and the Volume MA has its own line/area series.
  const volumeLineSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const volumeAreaSeriesRef = useRef<ISeriesApi<"Area"> | null>(null);
  const volumeMaLineSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const volumeMaAreaSeriesRef = useRef<ISeriesApi<"Area"> | null>(null);
  const futureSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  // Alternate series for the non-candle chart types (Step 1): one series per
  // type, created once and toggled with `visible`. The CandlestickSeries
  // stays the data backbone (primitives, drawings, price lines, legend all
  // attach to it); its candles are rendered transparent while an alternate
  // series is active, so the countdown pill, dotted price line and drawings
  // keep working in every chart type.
  const lineSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const areaSeriesRef = useRef<ISeriesApi<"Area"> | null>(null);
  const barSeriesRef = useRef<ISeriesApi<"Bar"> | null>(null);
  const baselineSeriesRef = useRef<ISeriesApi<"Baseline"> | null>(null);
  const haSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  // Latest alternate-series data sync (assigned each render; the chart's
  // data-changed subscription calls it so live ticks land on the visible
  // alternate series without touching the tick call sites).
  const altSyncRef = useRef<(() => void) | null>(null);
  const priceLineRef = useRef<IPriceLine[]>([]);
  const drawingManagerRef = useRef<DrawingToolsManager | null>(null);
  // Current timeframe mirrored in a ref so the persistent chart's history
  // loader always fetches the active TF (the chart is no longer recreated on
  // TF change — see the TF-change effect below).
  const timeframeRef = useRef(timeframe);
  const chartPluginsRef = useRef<ISeriesPrimitive<Time>[]>([]);
  const bidLineRef = useRef<IPriceLine | null>(null);
  const askLineRef = useRef<IPriceLine | null>(null);
  const midLineRef = useRef<IPriceLine | null>(null);

  // ── SL/TP drag-to-edit state ──
  const slTpLinesRef = useRef<SlTpMap>(new Map());
  const draftLinesRef = useRef<SlTpMap>(new Map());

  // Increments every time the chart instance is (re)created. Hooks that bind
  // DOM/series listeners (SL/TP drag, challenge levels) depend on this so they
  // re-bind against the live chart — without it they'd capture null refs on
  // mount (the create-effect runs after them) and never attach.
  const [chartEpoch, setChartEpoch] = useState(0);
  // The theme-coloured plugins (recoloured in place on a theme change).
  const boldTicksRef = useRef<BoldPriceTicks | null>(null);
  const volumeLabelRef = useRef<CountdownLabel | null>(null);

  // OHLCV legend state
  const [legend, setLegend] = useState<OhlcvLegend | null>(null);
  // High-frequency legend updates (live ticks, crosshair moves) are coalesced
  // to one React render per animation frame (lib/raf-coalesce.ts). The chart
  // series itself is still updated synchronously per tick, so candles stay
  // live; only the React legend state is deferred. One-off resets below
  // keep the direct setter so they apply immediately.
  const setLegendCoalesced = useMemo(() => createRafCoalescedSetter(setLegend), []);
  // Chart-preference autosave to Supabase (restores remote prefs on mount,
  // debounce-saves local changes). No-ops without a Supabase session.
  useSupabasePrefsSync(workspaceServices);
  // Phase 3 browser-data migration (anonymous drawings -> Supabase, with a
  // backup first). Runs once on first sign-in; no-ops without a session.
  useDataMigration();
  const [showMigration, setShowMigration] = useState(false);
  const [showSync, setShowSync] = useState(false);
  useEffect(()=>warmPanels([loadDrawingSettings,loadChartSettings,loadSyncPanel,loadMigrationPanel]),[]);
  useEffect(() => {
    if(!paneActive)return;
    const diagnostics = () => {setShowMigration(false);setShowSync(true);};
    const migration = () => {setShowSync(false);setShowMigration(true);};
    window.addEventListener("nexus-open-sync", diagnostics);
    window.addEventListener("nexus-open-migration", migration);
    return () => { window.removeEventListener("nexus-open-sync", diagnostics); window.removeEventListener("nexus-open-migration", migration); };
  }, [paneActive]);
  const [volumeHidden, setVolumeHidden] = useState(false);
  const chartPrefs = useChartPreferences();
  // A-038: the owner's dragged toolbar position — saved in the prefs row,
  // it wins over the A-032 anchor until he drags it somewhere new.
  const toolbarPosition = useMemo(() => parseToolbarPosition(chartPrefs.drawingToolbarPosition), [chartPrefs.drawingToolbarPosition]);
  // Volume's settings come from the server-synced prefs (A-031): the pane
  // height is a pref now, not local state, so it survives a reload — and
  // the saved height never resets when Volume is hidden or removed.
  const volumeSettings = useMemo(() => volumeSettingsFromPrefs(chartPrefs), [chartPrefs]);
  const volumeHeight = volumeSettings.height;
  // Session breaks is a LISTED indicator (legend row, like Vol): the eye
  // hides it per pane without touching the pref, so it can be shown again
  // from the legend. Like an indicator's hidden flag, the eye state
  // persists until shown again or the indicator is removed.
  const [sessionBreaksHidden, setSessionBreaksHidden] = useState(false);
  const clock=useMemo(()=>createChartClock(isIntraday(timeframe),chartPrefs.chartTimezone||null),[timeframe,chartPrefs.chartTimezone]);
  const clockRef=useRef(clock);
  useEffect(()=>{clockRef.current=clock;if(chartRef.current)registerChartClock(chartRef.current,clock);if(candleSeriesRef.current)registerChartClock(candleSeriesRef.current,clock);},[clock]);
  useEffect(()=>{if(paneActive){setChartTimezone(chartPrefs.chartTimezone||null);setChartTimeShift(isIntraday(timeframe));}},[paneActive,timeframe,chartPrefs.chartTimezone]);
  const configuredDigits = chartPrefs.pricePrecision === "integer" ? 0 : Number(chartPrefs.pricePrecision);
  const displayDigits = chartPrefs.pricePrecision !== "" && Number.isInteger(configuredDigits) && configuredDigits >= 0 && configuredDigits <= 15 ? configuredDigits : pipDigits;
  const rightMargin = rightMarginBars(timeframe, chartPrefs.rightMargin);
  const rightMarginRef = useRef(rightMargin);
  // Volume shows when the pref is on, the legend eye has not hidden it,
  // and the current interval is inside its Visibility-tab rows.
  const showVolume = chartPrefs.showVolume && !volumeHidden && isVolumeVisibleOn(timeframe, volumeSettings.visibility);
  // True once the legend has been restored to the latest bar after the crosshair
  // left the series — prevents re-setting (and re-rendering) on every off-series
  // mouse move while the cursor sits outside the plotted data.
  const legendRestoredRef = useRef(true);

  // Theme palette with the user's Chart Settings color overrides applied.
  // Everything downstream (chart options, bid/ask lines, position overlays,
  // volume bars) reads from this merged object. A theme-colour preset
  // supplies the chart background (its --surface-canvas) unless the user
  // set an explicit Background color, which always wins.
  const colors = useMemo(() => {
    const merged = mergeChartColors(resolveThemeColors(isDark), chartPrefs);
    const preset = resolveThemeColorPreset(chartPrefs.themeColor);
    if (preset && !chartPrefs.colorBackground) {
      const canvas = preset.vars["--surface-canvas"];
      if (canvas) merged.background = canvas;
    }
    return merged;
  }, [isDark, chartPrefs]);
  // The theme the chart is (re)created with.
  const themeRef = useRef({ colors, isDark });

  // Scroll-loaded history is tagged with the view it belongs to, so a symbol
  // or timeframe change drops it during render rather than from a reset effect
  // — stale out-of-range candles can never be mixed into the new view, not even
  // for one frame. The imperative loader state is reset in the same effect that
  // rebuilds the loader (below).
  useEffect(() => {
    // Async so the mutation happens after commit rather than in the body.
    const id = setTimeout(() => {
      // The local (non-host) scroll history belongs to the old view too.
      setLocalHistoricalExtra({ view: `${selectedSymbol}:${timeframe}`, bars: [] });
      loadMoreRef.current = {
        loading: false,
        noMoreData: false,
        lastFetchedBeforeMs: 0,
        fetchFromMs: 0,
        emptyWindows: 0,
      };
      lastGapRefetchAtRef.current = 0;
    }, 0);
    return () => clearTimeout(id);
  }, [selectedSymbol, timeframe]);

  // ── Drawing selection (floating toolbar / settings dialog / object tree) ──
  const [selectedDrawingIds, setSelectedDrawingIds] = useState<string[]>([]);
  // A-039: the drawing under the cursor. The floating toolbar shows for
  // it while nothing is selected (TradingView) — hover never selects.
  const [hoveredDrawingId, setHoveredDrawingId] = useState<string | null>(null);
  const [showDrawingSettings, setShowDrawingSettings] = useState(false);
  /** Tab the multi-select ("Selected Drawings") dialog opens on. */
  const [multiSettingsTab, setMultiSettingsTab] = useState<MultiSettingsTab>("style");
  /** A-039: one-shot tab for the single-drawing settings dialog — a
    trendline double-click opens it on the Text tab. The request is
    id-scoped (a stale one can only ever affect its own drawing) and
    cleared when the dialog closes. */
  const [settingsTabRequest, setSettingsTabRequest] = useState<{ id: string; tab: SettingsTab } | null>(null);
  const [indicatorEditor, setIndicatorEditor] = useState<
    { kind: "indicator"; type: IndicatorType } | { kind: "volume" } | null
  >(null);
  const [contextMenu, setContextMenu] = useState<{ id: string; x: number; y: number } | null>(null);

  // ── Chart-wide context menu + settings dialog ──
  // canPaste is captured when the menu opens (event handler, not render):
  // the clipboard cannot change while the menu is open — the drawing
  // layer ignores copy/paste shortcuts while any menu is mounted.
  const [chartMenu, setChartMenu] = useState<{ x: number; y: number; price: number | null; canPaste: boolean } | null>(
    null,
  );
  // The dialog is driven by the layout's open state, not a local flag:
  // the gear toggles it and every close path clears it. Derived, not
  // stored, so the dialog can never disagree with the layout about
  // being open — a second gear click closes instead of re-opening on
  // the Symbol tab. Local openers (context menu, double-click, the
  // time-scale gear, legend rows) go through the same state.
  const showChartSettings = !!settingsOpen && paneActive;
  const setShowChartSettings = useCallback((open: boolean) => { onSettingsOpenChange?.(open); }, [onSettingsOpenChange]);
  /** Section the settings dialog opens on; the time-scale gear sets "scales". */
  const [settingsInitialSection, setSettingsInitialSection] = useState<ChartSettingsSection | undefined>(undefined);
  const [legendWidth, setLegendWidth] = useState(1000);
  /** The drawing whose text is being typed in place, and the table cell. */
  const [textEdit, setTextEdit] = useState<{ id: string; cell?: [number, number] } | null>(null);

  useEffect(()=>{
    if(paneActive){drawingManagerRef.current?.focusForCommands();return;}
    drawingManagerRef.current?.cancelContextGesture();
  },[paneActive,chartEpoch]);

  // ── Bar replay: choosing the start bar ──
  const [pickX, setPickX] = useState<PickLine | null>(null);
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !replayPicking) return;
    const onMove = (param: MouseEventParams<Time>) => {
      if (!param.point || param.time == null) {
        setPickX(null);
        return;
      }
      // Snap to the hovered bar's centre, as TradingView does.
      const x = chart.timeScale().timeToCoordinate(param.time) ?? param.point.x;
      setPickX({
        x,
        y: param.point.y,
        time: Number(param.time),
        intraday: (timeframeMs(timeframeRef.current) || 60_000) < 86_400_000,
        right: chart.priceScale("right").width(),
        bottom: chart.timeScale().height(),
      });
    };
    const onClick = (param: MouseEventParams<Time>) => {
      if (param.time != null) onReplayPick?.(chartClockFor(chart).from(Number(param.time)));
    };
    chart.subscribeCrosshairMove(onMove);
    chart.subscribeClick(onClick);
    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      chart.unsubscribeClick(onClick);
      setPickX(null);
    };
  }, [replayPicking, chartEpoch, onReplayPick]);

  // Without bid/ask lines (TradingView's default, and always in replay) the
  // series shows its last-price line and labels. The labels are ours
  // (CountdownLabel): lightweight-charts' own follows the last visible bar.
  // The series' own last-price label/pill shows unless the bid/ask lines
  // are up — on TradingView the bid/ask labels replace it. The bid/ask
  // checkbox (Settings → Scales and lines → showBidAsk, off by default) is
  // the control; the old bidAskMode is gone, so a stale stored "Line" can
  // never turn them on.
  const showSeriesLast = isReplaying || !chartPrefs.showBidAsk;
  const countdownRef = useRef<CountdownLabel | null>(null);
  // Settings → Scales and lines → Symbol: which of the candle series' own
  // last-value label and price line to show ("Value, line" is TradingView's
  // default). The native label stays OFF in every mode: the label is ours
  // (CountdownLabel) — lightweight-charts' own follows the last visible bar
  // and paints a full-width band in the bar's colour around our pill (red
  // on a down bar). The mode still controls the dotted price line, whose
  // colour is the Symbol-row label colour (black by default). Our pill can
  // still sit close to the Ask label when the spread rounds to the same
  // displayed price — that is the screenshot's default, kept as-is.
  const symbolLabelMode = chartPrefs.symbolPriceLabelMode;
  const symbolLabelColor = chartPrefs.colorSymbolLabel || getThemeToken("--chart-price-line", isDark ? "#A3A3A3" : "#646464");
  const symbolPillColor = chartPrefs.colorSymbolLabel || getThemeToken("--accent-primary", isDark ? "#E5E5E5" : "#303030");
  useEffect(() => {
    candleSeriesRef.current?.applyOptions({
      lastValueVisible: false,
      priceLineVisible: symbolLabelMode === "Value, line" || symbolLabelMode === "Line",
      // Settings → Scales and lines → Symbol: the line picker (width/style)
      // used to be ignored — the line was always 1px dotted. Wire it.
      priceLineWidth: Math.max(1, Math.min(4, Number(chartPrefs.symbolLabelLineWidth) || 1)) as LineWidth,
      priceLineStyle: toGridLineStyle(chartPrefs.symbolLabelLineStyle),
      priceLineColor: symbolLabelColor,
    });
    countdownRef.current?.setColors({ labelColor: symbolPillColor });
    countdownRef.current?.setVisible(showSeriesLast);
  }, [symbolLabelMode, symbolLabelColor, symbolPillColor, showSeriesLast, chartEpoch, chartPrefs.symbolLabelLineWidth, chartPrefs.symbolLabelLineStyle]);
  // Single selection drives the single-drawing toolbar / dialog; a
  // multi-selection drives the bulk toolbar / "Selected Drawings" dialog.
  const selectedDrawing = useMemo(
    () =>
      selectedDrawingIds.length === 1
        ? (drawings.find((d) => d.id === selectedDrawingIds[0]) ?? null)
        : null,
    [drawings, selectedDrawingIds],
  );

  // Multi-select: every selected drawing, in selection order, for the
  // bulk toolbar and the "Selected Drawings" dialog.
  const selectedDrawings = useMemo(
    () =>
      selectedDrawingIds
        .map((id) => drawings.find((d) => d.id === id))
        .filter((d): d is DrawingLine => d !== undefined),
    [drawings, selectedDrawingIds],
  );

  // A-039: the hovered drawing feeds the floating toolbar while nothing
  // is selected (TradingView: hovering a drawing shows its toolbar).
  // Suppressed while a selection exists or the settings dialog is open,
  // so a hover can never steal or swap the dialog's drawing.
  const hoveredDrawing = useMemo(
    () =>
      selectedDrawingIds.length === 0 && !showDrawingSettings
        ? (drawings.find((d) => d.id === hoveredDrawingId) ?? null)
        : null,
    [drawings, hoveredDrawingId, selectedDrawingIds, showDrawingSettings],
  );

  // The drawings the floating toolbar anchors to and acts on: the
  // selection when there is one, else the hovered drawing, else none.
  const toolbarDrawing = selectedDrawing ?? hoveredDrawing;
  const toolbarDrawings = selectedDrawings.length > 0 ? selectedDrawings : hoveredDrawing ? [hoveredDrawing] : [];
  const toolbarDrawingIds = useMemo(
    () =>
      selectedDrawingIds.length > 0
        ? selectedDrawingIds
        : hoveredDrawingId
          ? [hoveredDrawingId]
          : [],
    [selectedDrawingIds, hoveredDrawingId],
  );

  // A-032: the floating toolbar anchors to the selected drawing's screen
  // bbox (just above it, clamped in-pane by DrawingToolbar). Recomputed
  // whenever the selection, the drawings, or the view changes — the
  // manager resolves the current pixel geometry, so pan / zoom / edit
  // moves the toolbar with the drawing instead of leaving it stranded
  // at the top-right. The visible-range subscription in the chart-create
  // effect below calls the ref so scrolling re-anchors it too.
  const [toolbarBounds, setToolbarBounds] = useState<{ left: number; top: number; right: number; bottom: number } | null>(null);
  const recomputeToolbarAnchorRef = useRef<() => void>(() => {});
  useEffect(() => {
    const recompute = () => setToolbarBounds(drawingManagerRef.current?.drawingScreenBounds(toolbarDrawingIds) ?? null);
    recomputeToolbarAnchorRef.current = recompute;
    recompute();
  }, [toolbarDrawingIds, drawings, timeframe, chartEpoch, showDrawingSettings]);

  // Drawings actually shown on this chart: not hidden, and visible on this
  // timeframe (scope + the Visibility tab's per-interval ranges).
  const visibleDrawings = useMemo(
    () => drawings.filter((d) => !d.hidden && isDrawingVisibleOn(d, timeframe)),
    [drawings, timeframe],
  );

  // Stable refs so the chart-create effect doesn't re-run on every parent render
  // when these props are unstable (e.g. inline onAddDrawing).
  const drawingToolRef = useRef(drawingTool);
  const drawingsRef = useRef(visibleDrawings);
  const magnetRef = useRef(magnetMode);
  const stayInModeRef = useRef(stayInDrawingMode);
  const accountEquityRef = useRef(accountEquity);
  const styleDefaultsRef = useRef(getStyleDefaults());
  const onAddDrawingRef = useRef(onAddDrawing);
  const onUpdateDrawingRef = useRef(onUpdateDrawing);
  const onRemoveDrawingRef = useRef(onRemoveDrawing);
  const onUpdateDrawingsRef = useRef(onUpdateDrawings);
  const onRemoveDrawingsRef = useRef(onRemoveDrawings);
  const onDrawingCompleteRef = useRef(onDrawingComplete);
  const onDrawingToolSelectRef = useRef(onDrawingToolSelect);
  const onUndoDrawingRef = useRef(onUndoDrawing);
  const onRedoDrawingRef = useRef(onRedoDrawing);
  const onChartApiRef = useRef(onChartApi);
  /** Manually panned price range (TradingView's auto-scale off), or null. */
  const priceOverrideRef = useRef<{ min: number; max: number } | null>(null);
  /**
   * The default fit applyDefaultRange last computed, and how many bars the
   * series held (and how wide the chart was) when it was fitted. The
   * first-paint fit runs while the chart has not reached its final width
   * yet, so initialView's fit covers a different bar count than the final
   * view; when the deep history lands — or the layout settles to its
   * final width — the window must be re-fitted, but only while the
   * override is still this default fit (a pan/wheel/dbl-click replaces
   * it, and then the range is the user's). See the load effect's
   * deep-load branch.
   */
  const fittedRangeRef = useRef<{ min: number; max: number; bars: number; width: number } | null>(null);
  const resetPriceOverrideRef = useRef<(() => void) | null>(null);
  /** TradingView's default price-scale zoom (21 labels), applied on load/reset. Takes an explicit range when the caller just set one (Reset). */
  const applyDefaultRangeRef = useRef<((range?: { from: number; to: number } | null) => void) | null>(null);
  useEffect(() => {
    drawingToolRef.current = drawingTool;
    drawingManagerRef.current?.setTool(drawingTool);
  }, [drawingTool]);
  const cursorModeRef = useRef(cursorMode);
  useEffect(() => {
    cursorModeRef.current = cursorMode;
    drawingManagerRef.current?.setCursorMode(cursorMode);
    // The Arrow cursor hides the crosshair lines; their axis labels stay.
    chartRef.current?.applyOptions({
      crosshair: { vertLine: { visible: cursorMode !== "arrow" }, horzLine: { visible: cursorMode !== "arrow" } },
    });
  }, [cursorMode]);
  useEffect(() => {
    drawingsRef.current = visibleDrawings;
    drawingManagerRef.current?.setDrawings(visibleDrawings);
  }, [visibleDrawings]);

  useEffect(() => {
    magnetRef.current = magnetMode;
    drawingManagerRef.current?.setMagnetMode(magnetMode);
  }, [magnetMode]);
  useEffect(() => {
    accountEquityRef.current = accountEquity;
    drawingManagerRef.current?.setAccountEquity(accountEquity);
  }, [accountEquity]);
  useEffect(() => {
    const refresh = () => {
      styleDefaultsRef.current = getStyleDefaults();
      drawingManagerRef.current?.setStyleDefaults(styleDefaultsRef.current);
    };
    refresh();
    window.addEventListener(DRAWING_STYLES_EVENT, refresh);
    window.addEventListener("chart-preferences-updated", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(DRAWING_STYLES_EVENT, refresh);
      window.removeEventListener("chart-preferences-updated", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  useEffect(() => {
    stayInModeRef.current = stayInDrawingMode;
    drawingManagerRef.current?.setStayInDrawingMode(stayInDrawingMode);
  }, [stayInDrawingMode]);
  useEffect(() => {
    onAddDrawingRef.current = onAddDrawing;
    onUpdateDrawingRef.current = onUpdateDrawing;
    onRemoveDrawingRef.current = onRemoveDrawing;
    onUpdateDrawingsRef.current = onUpdateDrawings;
    onRemoveDrawingsRef.current = onRemoveDrawings;
    onDrawingCompleteRef.current = onDrawingComplete;
    onDrawingToolSelectRef.current = onDrawingToolSelect;
    onUndoDrawingRef.current = onUndoDrawing;
    onRedoDrawingRef.current = onRedoDrawing;
    onChartApiRef.current = onChartApi;
  });

  // Clone the selected drawing(s), offset 5 bars right so the copy is visible.
  const handleCloneDrawing = useCallback(() => {
    const offsetSec = ((timeframeMs(timeframe) || 60_000) / 1000) * 5;
    // A-039: the hover toolbar's clone works on the hovered drawing too.
    const targets = selectedDrawings.length > 1 ? selectedDrawings : selectedDrawing ? [selectedDrawing] : hoveredDrawing ? [hoveredDrawing] : [];
    for (const d of targets) {
      onAddDrawing({
        ...d,
        id: uid(),
        time: d.time != null ? d.time + offsetSec : undefined,
        time2: d.time2 != null ? d.time2 + offsetSec : undefined,
      });
    }
  }, [selectedDrawing, selectedDrawings, hoveredDrawing, timeframe, onAddDrawing]);

  // Z-order: bring to front = above the current max, send to back = below min.
  const handleReorderDrawing = useCallback(
    (d: DrawingLine, dir: "front" | "back") => {
      const zs = drawings.map((x) => x.zIndex ?? 0);
      const zIndex = dir === "front" ? Math.max(...zs, 0) + 1 : Math.min(...zs, 0) - 1;
      onUpdateDrawing?.({ ...d, zIndex });
    },
    [drawings, onUpdateDrawing],
  );

  // Object-tree row click → select on the chart (no-op for drawings that are
  // hidden or scoped off this timeframe, since the manager doesn't know them).
  const handleObjectTreeSelect = useCallback((d: DrawingLine) => {
    drawingManagerRef.current?.setSelection([d.id]);
  }, []);

  // ── Extracted hooks ────────────────────────────────────────
  // Merge scroll-loaded historical extension (older) with the live data (newer).
  // useChartData deduplicates by timestamp, so overlap is safe.
  const allCandles = useMemo(() => {
    // Bars loaded for a different symbol/timeframe are discarded during render,
    // so a view switch can never mix stale out-of-range candles into the chart.
    const extra =
      historicalExtra.view === `${selectedSymbol}:${timeframe}` ? historicalExtra.bars : [];
    return extra.length === 0 ? candles : [...extra, ...candles];
  }, [historicalExtra, candles, selectedSymbol, timeframe]);
  // Bar-index resolvers for the drawing Coordinates tab — TradingView
  // shows price + bar per anchor. Bar 0 is the oldest loaded bar; the
  // index shifts as more history loads, exactly as on TradingView.
  const barIndexOf = useCallback(
    (time: number): number | null => {
      if (allCandles.length === 0) return null;
      let lo = 0;
      let hi = allCandles.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (allCandles[mid]!.time < time) lo = mid + 1;
        else hi = mid;
      }
      if (lo >= allCandles.length) return allCandles.length - 1;
      if (lo === 0) return 0;
      const prev = allCandles[lo - 1]!;
      const next = allCandles[lo]!;
      return time - prev.time <= next.time - time ? lo - 1 : lo;
    },
    [allCandles],
  );
  const barTimeAt = useCallback(
    (index: number): number | null => {
      const bar = allCandles[Math.round(index)];
      return bar ? bar.time : null;
    },
    [allCandles],
  );
  const { chartData, volumeData, lastVolume } = useChartData(
    allCandles,
    volumeSettings,
    clock,
    chartPrefs.timeHoursFormat === "12-hours",
    chartPrefs.dateFormat,
    chartPrefs.showDayOfWeek,
  );

  // Volume profiles over Deriv ranges count Deriv quote ticks (issue #20):
  // on demand only — when a profile is created, dragged, or loaded and its
  // range carries no traded volume. Never when Bybit/crypto already
  // supplies real volume, and never on chart load or interval change.
  // Replay cursor end, inclusive seconds: the close of the last visible bar.
  // allCandles is already the replay-truncated series while replaying
  // (panels.tsx passes replayCandles as `candles`), so this is the cursor
  // bar's calendar close — never a later bar. Null when not replaying.
  const replayCursorEnd = useMemo(() => {
    if (!isReplaying || allCandles.length === 0) return null;
    const last = allCandles[allCandles.length - 1]!;
    const lastTime = typeof last.time === "number" && last.time > 1e11 ? Math.floor(last.time / 1000) : last.time;
    return barEndSec(lastTime, timeframe) - 1;
  }, [isReplaying, allCandles, timeframe]);
  const activeProvider = useActiveProvider(selectedSymbol);
  useProfileTickBackfill({
    drawings,
    candles: allCandles,
    selectedSymbol,
    timeframe,
    // The symbol resolve is async and can fail (the relay's /symbol
    // endpoint 502s); the profile grid must never fall back to a
    // two-decimal tick on a five-decimal symbol — that collapsed every
    // forex profile to a single row. Fall back to the chart's own
    // minMove (the same value the price scale uses).
    tickSize: symbolInfo?.tickSize ?? getMinMove(pipDigits),
    managerRef: drawingManagerRef,
    chartEpoch,
    activeProvider,
    replayEnd: replayCursorEnd,
  });

  // Previous-day close and today's high/low, for the legend's last-day-change
  // row and the Scales-and-lines price lines. Day boundaries follow the
  // chart's timezone (the browser's zone when "Local (auto-detect)" is set).
  const dayLevels = useMemo(
    () => computeDayLevels(chartData, chartPrefs.chartTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone),
    [chartData, chartPrefs.chartTimezone],
  );

  // Chart snapshots draw the legend as it reads now.
  useEffect(() => {
    if (!snapshotLegendRef) return;
    snapshotLegendRef.current = () =>
      snapshotLegendLines(selectedSymbol, symbolInfo?.displayName ?? null, timeframe, legend, displayDigits, showVolume, chartPrefs, dayLevels?.prevDayClose ?? null);
  });

  const {
    newsConfig,
    setNewsConfig,
    showNewsConfigDialog,
    setShowNewsConfigDialog,
    newsPopup,
    setNewsPopup,
  } = useNewsOverlay(containerRef, chartRef, selectedSymbol, isDark, chartData, {
    enabled: chartPrefs.eventsBreaks,
    color: chartPrefs.eventsBreaksColor,
    width: Number(chartPrefs.eventsBreaksLineWidth) || 1,
    style: chartPrefs.eventsBreaksLineStyle,
  });

  // Settings → Events mirrors into the news/economic-events overlay, which
  // has its own local config: "Latest news" and "Economic events" together
  // are the overlay's master switch, "Only future events" hides past ones.
  // (The overlay's own dialog can still change these afterwards.) On load
  // only the "off" direction is applied, so a saved overlay-off is not
  // overridden; later Settings changes apply in both directions.
  const newsSyncFirstRef = useRef(true);
  useEffect(() => {
    const first = newsSyncFirstRef.current;
    newsSyncFirstRef.current = false;
    const enabled = chartPrefs.showLatestNews && chartPrefs.showEconomicEvents;
    const showPast = !chartPrefs.onlyFutureEvents;
    setNewsConfig((c) => ({
      ...c,
      enabled: first ? c.enabled && enabled : enabled,
      showPast: first ? c.showPast && showPast : showPast,
    }));
  }, [chartPrefs.showLatestNews, chartPrefs.showEconomicEvents, chartPrefs.onlyFutureEvents, setNewsConfig]);

  const dragPrice = useSlTpDrag(
    containerRef,
    chartRef,
    candleSeriesRef,
    slTpLinesRef,
    draftLinesRef,
    drawingTool,
    (id, mods) => {
      if (id === DRAFT_POSITION_ID) {
        if (typeof mods.takeProfit === "number") onDraftExitDrag?.("takeProfit", mods.takeProfit);
        if (typeof mods.stopLoss === "number") onDraftExitDrag?.("stopLoss", mods.stopLoss);
      } else onModifyPosition?.(id, mods);
    },
    pipDigits,
    symbolInfo,
    chartEpoch,
  );

  // ── Challenge-aware rule levels (daily loss / max DD / profit target) ──
  const challengeFlags = useMemo(
    () => ({
      enabled: chartPrefs.challengeOverlay && !!accountId,
      dailyLoss: chartPrefs.challengeDailyLossLine,
      maxDrawdown: chartPrefs.challengeMaxDrawdownLine,
      profitTarget: chartPrefs.challengeProfitTargetLine,
    }),
    [
      chartPrefs.challengeOverlay,
      chartPrefs.challengeDailyLossLine,
      chartPrefs.challengeMaxDrawdownLine,
      chartPrefs.challengeProfitTargetLine,
      accountId,
    ],
  );
  useChallengeLevels({
    accountId,
    selectedSymbol,
    positions,
    tick,
    contractSize: symbolInfo?.contractSize || 100000,
    accountEquity,
    candleSeriesRef,
    flags: challengeFlags,
    chartEpoch,
  });

  // ── Chart context-menu actions ──
  const handleChartContextMenu = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    // The drawing manager normally handles this at the native container.
    // Also guard React's delegated route when it receives a secondary click.
    if (drawingManagerRef.current?.cancelContextGesture() || drawingToolRef.current !== "none") {
      if (drawingToolRef.current !== "none") onDrawingCompleteRef.current?.();
      setChartMenu(null);
      setContextMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const raw = candleSeriesRef.current?.coordinateToPrice(e.clientY - rect.top);
    const price = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
    setChartMenu({ x: e.clientX, y: e.clientY, price, canPaste: drawingManagerRef.current?.hasClipboard() ?? false });
  }, []);

  const handleCandleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.button !== 0 || drawingTool !== "none" || replayPicking) return;
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    if (!chart || !series) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (hitsCandlestick(
      chart,
      series,
      { x: event.clientX - rect.left, y: event.clientY - rect.top },
      { body: chartPrefs.showCandleBody, borders: chartPrefs.showCandleBorders, wicks: chartPrefs.showWicks },
      window.devicePixelRatio || 1,
    )) {
      setShowChartSettings(true);
    }
  };

  const handleResetView = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    candleSeriesRef.current?.priceScale().applyOptions({ autoScale: true });
    resetPriceOverrideRef.current?.();
    const range = initialView(chart, candleSeriesRef.current?.data().length ?? 0, rightMarginRef.current);
    // Back to TradingView's default price-scale zoom (21 labels). Fit the
    // range initialView just set: reading the time scale back in the same
    // tick still reports the pre-reset (panned) range, so a single Reset
    // after a drag centred the price window on the old bars — candles
    // squashed to the bottom of the pane (44.8% empty top) — and only a
    // second Reset restored the fresh view.
    applyDefaultRangeRef.current?.(range);
  }, []);

  // The Object tree selects drawings on the chart through a window event.
  useEffect(() => {
    if(!paneActive)return;
    const onSelect = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id) handleObjectTreeSelect({ id } as DrawingLine);
    };
    window.addEventListener(SELECT_DRAWING_EVENT, onSelect);
    return () => window.removeEventListener(SELECT_DRAWING_EVENT, onSelect);
  }, [handleObjectTreeSelect,paneActive]);

  // Report the bar under the crosshair (the last bar when it leaves) for the
  // Data window — and keep reporting the live bar as ticks arrive, so the
  // Data window's OHLC moves with the price like real TradingView. (A-017:
  // this used to run only on history loads and only reported the live bar
  // for a fresh bucket, so a tick-updated current bar showed the frozen
  // history snapshot.) While the crosshair hovers an older bar the Data
  // window stays on it — the hover handler below reports on every move.
  // The callback is only wired while the Object Tree / Data window panel
  // is open, so this costs nothing otherwise.
  const crosshairHoverTimeRef = useRef<number | null>(null);
  const onCrosshairBarRef = useRef(onCrosshairBar);
  useEffect(() => {
    onCrosshairBarRef.current = onCrosshairBar;
  });
  const chartDataRef = useRef<{ data: CandlestickData<Time>[]; volume: HistogramData<Time>[] }>({ data: [], volume: [] });
  useEffect(() => {
    chartDataRef.current = { data: chartData, volume: volumeData };
    if (!onCrosshairBar) return;
    const last = chartData.at(-1);
    const live = lastCandleRef.current;
    const hovered = crosshairHoverTimeRef.current;
    if (hovered != null && (live == null || hovered < Number(live.time))) return;
    onCrosshairBar(
      pickLiveBarForDataWindow(last, live, legendVolRef.current) ??
        (last ? barAt(chartData, volumeData, chartData.length - 1) : null),
    );
  }, [chartData, volumeData, onCrosshairBar, tick]);
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const onMove = (param: MouseEventParams<Time>) => {
      crosshairHoverTimeRef.current = param.time != null ? Number(param.time) : null;
      const { data, volume } = chartDataRef.current;
      if (data.length === 0) return;
      const lastHist = data[data.length - 1]!;
      // The tick-built live bar is newer than the last historical bar and
      // is not in `data` — hovering it (or leaving the chart, or hovering
      // the empty future space right of it, while it exists) must report
      // it, with its volume (null when the feed carries none, so the Data
      // window shows N/A instead of the last closed bar's volume).
      // A continuation of the current bar counts too (A-017): hovering the
      // last bar must report the live bar, not the frozen history snapshot.
      const live = lastCandleRef.current;
      if (live && Number(live.time) >= Number(lastHist.time)) {
        const t = param.time != null ? Number(param.time) : Number(live.time);
        if (t >= Number(live.time)) {
          onCrosshairBarRef.current?.(liveBarAt(live, lastHist.close, legendVolRef.current));
          return;
        }
      }
      let idx = data.length - 1;
      if (param.time != null) {
        const t = Number(param.time);
        const i = lowerBoundTime(data, t);
        if (i < data.length && Number(data[i]!.time) === t) idx = i;
      }
      onCrosshairBarRef.current?.(barAt(data, volume, idx));
    };
    chart.subscribeCrosshairMove(onMove);
    return () => chart.unsubscribeCrosshairMove(onMove);
  }, [chartEpoch]);

  // Alt + R from anywhere on the page resets the view (see TradingPage).
  useEffect(() => {
    if(!paneActive)return;
    window.addEventListener(RESET_VIEW_EVENT, handleResetView);
    return () => window.removeEventListener(RESET_VIEW_EVENT, handleResetView);
  }, [handleResetView,paneActive]);

  const handleCopyPrice = useCallback(
    (price: number) => {
      const text = price.toFixed(pipDigits);
      void navigator.clipboard
        ?.writeText(text)
        .then(() => toast.success("Copied", text))
        .catch(() => toast.error("Copy failed", "Clipboard unavailable"));
    },
    [pipDigits],
  );

  useIndicators(chartRef, candleSeriesRef, chartData, indicators, isDark, chartEpoch, chartPrefs.indicatorsPriceLabelMode, volumeData);

  // ── Replay trade event markers ─────────────────────────────
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;
    if (!replayTradeEvents || replayTradeEvents.length === 0) {
      series.setMarkers([]);
      return;
    }
    const markers: SeriesMarker<Time>[] = [];
    for (const ev of replayTradeEvents) {
      const marker = buildReplayMarker(ev, timeframe, clock);
      if (marker) markers.push(marker);
    }
    // lightweight-charts requires markers sorted by time ascending
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    series.setMarkers(markers);
    return () => {
      series.setMarkers([]);
    };
  }, [replayTradeEvents, timeframe,clock]);

  // ── Countdown to bar close, on the last-price label ─────────
  // TradingView's default; shown while the current bar is still open, so a
  // closed market shows none.
  const showBarCountdown = chartPrefs.showCountdown && showSeriesLast && !isReplaying;
  const countdownSessions = useSymbolSessions(selectedSymbol);
  const countdownCategory = symbolInfo?.category;
  const countdownQuoteTime = useRef<number | undefined>(undefined);
  /**
   * TradingView server time of the latest tick + when it arrived locally.
   * The countdown extrapolates "now" from this pair (serverNowMs) instead
   * of the laptop clock: a laptop clock 1–2 s fast reads the countdown
   * 1–2 s short vs tradingview.com. Cleared when a tick carries no server
   * time (non-relay feed), and the countdown falls back to the laptop.
   */
  const countdownServerTime = useRef<{ serverMs: number; localMs: number } | null>(null);
  useEffect(() => {
    const useTick = !tick?.source || tick.source === activeProvider;
    countdownQuoteTime.current = useTick ? tick?.timestamp : undefined;
    countdownServerTime.current =
      useTick && tick?.serverTime != null && Number.isFinite(tick.serverTime) && tick.serverTime > 0 && tick?.timestamp != null
        ? { serverMs: tick.serverTime, localMs: tick.timestamp }
        : null;
  }, [selectedSymbol, activeProvider, tick?.source, tick?.timestamp, tick?.serverTime]);
  const lastLoadKeyRef = useRef<string>("");
  useEffect(() => {
    const label = countdownRef.current;
    if (!label) return;
    if (!showBarCountdown || !timeframeSeconds(timeframe)) {
      label.setState(null);
      if (paneActive) setBarCountdown(null);
      return;
    }
    let scheduleMinute = -1;
    let schedule: string | null = null;
    const update = () => {
      if (countdownRef.current !== label) return;
      // "Now" on TradingView's clock when the latest tick carried one —
      // otherwise the laptop clock, as before. The event timestamp must be
      // on the same clock, or the age / in-bar guards compare across clocks.
      const server = countdownServerTime.current;
      const onServerClock = server != null && isFreshServerStamp(server.serverMs, server.localMs);
      const now = onServerClock ? serverNowMs(server.serverMs, server.localMs, Date.now()) : Date.now();
      const minute = Math.floor(now / 60_000);
      if (minute !== scheduleMinute) {
        scheduleMinute = minute;
        schedule = scheduledClosure(countdownSessions, countdownCategory, minute * 60_000);
      }
      const notice = marketDiagnostics.getMarketClosed(selectedSymbol, activeProvider, now);
      const timestamp = onServerClock ? server.serverMs : countdownQuoteTime.current;
      const closure = resolveMarketClosure(notice, schedule, quoteAgeMs(timestamp, now));
      const last = lastCandleRef.current;
      const left = last && lastLoadKeyRef.current === `${selectedSymbol}:${timeframe}`
        ? activeCandleRemainingSeconds({ barStart: chartClockFor(candleSeriesRef.current!).from(last.time as number), timeframe, timestamp, now, closure, online: navigator.onLine })
        : null;
      if (left === null) {
        if (label.state !== null) label.setState(null);
        if (paneActive) setBarCountdown(null);
        return;
      }
      const text = countdownText(left);
      if (label.state?.text !== text) label.setState({ text });
      // The top row's countdown readout publishes the pill's own value
      // (same computation, same server clock) so the two can never
      // disagree — only the active pane publishes.
      if (paneActive) setBarCountdown({ seconds: left, timeframe });
    };
    update();
    const id = setInterval(update, 1000);
    return () => { clearInterval(id); if (paneActive) setBarCountdown(null); };
  }, [timeframe, showBarCountdown, chartEpoch, selectedSymbol, activeProvider, countdownSessions, countdownCategory, paneActive]);

  // After the Change interval dialog confirms, hand keyboard focus back to
  // the chart so typing another interval (or any shortcut) works at once.
  useEffect(() => {
    if(!paneActive)return;
    const onFocusChart = () => containerRef.current?.focus();
    window.addEventListener(FOCUS_CHART_EVENT, onFocusChart);
    return () => window.removeEventListener(FOCUS_CHART_EVENT, onFocusChart);
  }, [paneActive]);

  // ── Create / destroy the chart instance ────────────────────
  useEffect(() => {
    if (!containerRef.current) return;

    const minMove = getMinMove(pipDigits);
    const priceFormat = chartPriceFormat(pipDigits, minMove);
    // The theme at creation; later theme changes are applied in place (below),
    // so switching theme never resets the chart's position or scale.
    const colors = themeRef.current.colors;
    const isDark = themeRef.current.isDark;

    const chart = createChart(containerRef.current, {
      // The crosshair's time label reads like TradingView's: "Thu 22 Oct '26 15:00".
      localization: {
        // The crosshair's label writes the year out ("2026"), so it is never
        // read as a day of the month.
        timeFormatter: (t: Time) => {
          // Daily+ bars carry raw UTC; the crosshair label must read in the
          // chart zone, like the Data window and the axis ticks below.
          const subDaily = (timeframeMs(timeframeRef.current) || 60_000) < 86_400_000;
          return formatAxisTime(toWallClockSec(t as number, subDaily), subDaily, true);
        },
      },
      layout: {
        attributionLogo: showAttributionLogo,
        background: { type: ColorType.Solid, color: colors.background },
        textColor: colors.text,
        fontFamily: CHART_FONT,
        fontSize: 12,
      },
      // Grid lines follow the Settings > Canvas prefs (colour, solid/dashed/
      // dotted); the prefs effect below re-applies them live on every change.
      // Note: lightweight-charts grid lines have no width option, so the
      // gridLineWidth pref has nothing to apply here.
      grid: {
        vertLines: { color: colors.grid, style: toGridLineStyle(chartPrefs.gridLineStyle) },
        horzLines: { color: colors.grid, style: toGridLineStyle(chartPrefs.gridLineStyle) },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: colors.crosshair,
          width: 1,
          // Real TradingView's default crosshair is a thin solid line; the
          // width/style come from Settings > Canvas and are applied live by
          // the theme effect below (they used to be hardcoded LargeDashed).
          style: LineStyle.Solid,
          labelBackgroundColor: getThemeToken("--chart-crosshair-label", isDark ? "#424242" : "#646464"),
          labelVisible: true,
        },
        horzLine: {
          color: colors.crosshair,
          width: 1,
          style: LineStyle.Solid,
          labelBackgroundColor: getThemeToken("--chart-crosshair-label", isDark ? "#424242" : "#646464"),
          labelVisible: true,
        },
      },
      rightPriceScale: {
        // Keep the plot/price-axis divider visible, including on first paint.
        borderVisible: true,
        borderColor: chartPrefs.colorScaleLines || colors.text,
        // Measured on TradingView (26 Nov 2026): 7% empty above the highs,
        // 4% below the lows.
        scaleMargins: { top: 0.07, bottom: 0.04 },
        autoScale: true,
        alignLabels: true,
        entireTextOnly: false,
        ticksVisible: true,
        // Phase 6 issue 4: the price-axis column was forced 80px wide by
        // this floor, leaving ~22px of empty lavender on its left side
        // (real TradingView's axis is 62px). 62 is the measured TV width;
        // wider labels (BTCUSD) still auto-grow past the floor.
        minimumWidth: 62,
      },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: rightMarginRef.current,
        minBarSpacing: 0.5,
        // TradingView's time-axis labels: day-of-month numbers at day
        // boundaries and 12-hour times on intraday charts ("21", "06:00 PM"),
        // "21 Oct" on daily and longer charts — not lightweight-charts'
        // default "21 Nov" / 24-hour times. Reads the live timeframe and
        // the 12-hour preference on every call, so a timeframe or format
        // switch re-labels without recreating the chart.
        tickMarkFormatter: (time: Time, tickMarkType: number) => {
          // Bughunt #7 (6 Dec 2026): the crosshair time-axis pill sits
          // on top of the tick label nearest the crosshair. Suppress
          // that label while the crosshair is up; it returns when the
          // mouse leaves (crosshairHoverTimeRef clears to null). The
          // time scale repaints on crosshair move, so the formatter
          // re-runs with the updated hovered time.
          const hovered = crosshairHoverTimeRef.current;
          if (hovered != null) {
            const ts = chartRef.current?.timeScale();
            const range = ts?.getVisibleRange();
            const width = ts?.width() ?? 0;
            if (range && width > 0) {
              const secPerPx = (Number(range.to) - Number(range.from)) / width;
              if (isTickHiddenByCrosshair(Number(time), hovered, secPerPx)) return "";
            }
          }
          const subDaily = (timeframeMs(timeframeRef.current) || 60_000) < 86_400_000;
          return formatTimeAxisTick(
            // Daily+ ticks carry raw UTC; the label must read in the chart
            // zone ("2 Dec" for a 2D bar opening 22:00 UTC, in Kolkata).
            // Intraday ticks arrive already shifted and pass through.
            toWallClockSec(time as number, subDaily),
            tickMarkType,
            subDaily,
            axisTimeOptions.hour12,
          );
        },
        // TradingView's time scale keeps the newest bar in place while the
        // wheel zooms (its rightBarStaysOnScroll default).
        rightBarStaysOnScroll: true,
        fixLeftEdge: false,
        fixRightEdge: false,
      },
      watermark: {
        visible: true,
        text: selectedSymbol,
        fontSize: Number(chartPrefs.watermarkFontSize) || 64,
        color: colors.watermark,
        horzAlign: "center",
        vertAlign: "center",
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: { time: true, price: true },
        // The time scale's reset is ours (it must ignore the future bars).
        // The time scale's reset is ours (it must ignore the future bars).
        axisDoubleClickReset: { time: false, price: true },
      },
    });

    chartRef.current = chart;
    registerChartClock(chart,clockRef.current);
    onChartApiRef.current?.(chart);

    const candleSeries = chart.addCandlestickSeries({
      // While the user has panned the chart vertically the price range is
      // theirs, as on TradingView (auto-scale off); otherwise auto-fit.
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const o = priceOverrideRef.current;
        return o ? { priceRange: { minValue: o.min, maxValue: o.max } } : original();
      },
      ...colors.candles,
      // TradingView groups thousands on the scale and labels: 80,021.85.
      priceFormat,
      // Hide the candle's own last-value label and default close price-line.
      // Candle close is the mid price ((bid+ask)/2) — with a 1-pip spread that
      // sits half a pip below Ask, so the mid label stacks visually next to
      // the Ask label and rounds to the same 5-decimal string. The explicit
      // Bid/Ask price lines below are the authoritative right-edge prices for
      // trading; the mid label is redundant and creates the "misaligned" look.
      lastValueVisible: false,
      priceLineVisible: false,
      priceLineWidth: 1,
      priceLineColor: chartPrefs.colorSymbolLabel || getThemeToken("--chart-price-line", isDark ? "#A3A3A3" : "#646464"),
      priceLineStyle: LineStyle.Dotted,
    });
    registerChartClock(candleSeries,clockRef.current);
    const boldTicks = new BoldPriceTicks(CHART_FONT, colors.text, colors.background, Math.round(1 / minMove));
    candleSeries.attachPrimitive(boldTicks);
    boldTicksRef.current = boldTicks;
    const countdownLabel = new CountdownLabel({
      fontFamily: CHART_FONT,
      upColor: colors.up,
      downColor: colors.down,
      labelColor: chartPrefs.colorSymbolLabel || getThemeToken("--accent-primary", isDark ? "#E5E5E5" : "#303030"),
      darkInk: getThemeToken("--price-pill-ink-dark", "black"),
      lightInk: getThemeToken("--price-pill-ink-light", "white"),
      background: colors.background,
    });
    candleSeries.attachPrimitive(countdownLabel);
    countdownRef.current = countdownLabel;
    candleSeriesRef.current = candleSeries;

    // Volume histogram at the bottom of the chart
    const volumeSeries = chart.addHistogramSeries({
      // TradingView's volume labels: whole units, then 253.86K / 1.2M / 3.4B.
      priceFormat: { type: "custom", minMove: 1, formatter: axisVolume },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("volume").applyOptions({
      // TradingView's volume overlay fills the lowest quarter of the pane.
      scaleMargins: { top: 0.75, bottom: 0 },
    });
    volumeSeriesRef.current = volumeSeries;
    // A-031: the Volume plot style switches series — histogram for
    // Columns/Histogram, a line for the line variants (per-point colours
    // from the bar colours), an area for the Area variants — and the
    // Volume MA has its own line/area series. All share the "volume"
    // scale; visibility and colours are applied by the volume effect.
    volumeLineSeriesRef.current = chart.addLineSeries({
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
      color: getThemeToken("--market-volume-line", "#86D09A"),
      lineWidth: 1,
    });
    volumeAreaSeriesRef.current = chart.addAreaSeries({
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
      topColor: withAlpha(getThemeToken("--market-volume-line", "#86D09A"), 0.5),
      bottomColor: withAlpha(getThemeToken("--market-volume-line", "#86D09A"), 0),
      lineColor: getThemeToken("--market-volume-line", "#86D09A"),
      lineWidth: 1,
    });
    volumeMaLineSeriesRef.current = chart.addLineSeries({
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
      color: getThemeToken("--accent-primary", "#E5E5E5"),
      lineWidth: 1,
    });
    volumeMaAreaSeriesRef.current = chart.addAreaSeries({
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
      topColor: getThemeToken("--accent-primary", "#E5E5E5"),
      bottomColor: withAlpha(getThemeToken("--accent-primary", "#E5E5E5"), 0),
      lineColor: getThemeToken("--accent-primary", "#E5E5E5"),
      lineWidth: 1,
    });
    // Volume gets the same current / last-visible labels as TradingView's.
    // emptyText: a feed with no volume shows N/A on the axis, never 0.
    // Volume remains available in the legend/data window when enabled.
    // Missing volume must never draw a badge over the price scale.
    volumeLabelRef.current = null;

    // Whitespace-only series of future bar times: lightweight-charts labels
    // only times that have points, and TradingView's time scale keeps going
    // past the newest bar.
    const futureSeries = chart.addLineSeries({
      priceScaleId: "future",
      color: "transparent",
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    });
    futureSeriesRef.current = futureSeries;

    // Alternate series for the non-candle chart types (Line, Area, Bars,
    // Baseline, Heikin Ashi). Created once, hidden until their type is
    // active; the type-switch effect below applies their options and the
    // data sync keeps them fed from the CandlestickSeries.
    const lineSeries = chart.addLineSeries({
      // The transparent OHLC backbone alone controls the shared price viewport.
      autoscaleInfoProvider: () => null,
      priceFormat,
      color: colors.text,
      lineWidth: 1,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 4,
      visible: false,
    });
    lineSeriesRef.current = lineSeries;
    const areaSeries = chart.addAreaSeries({
      // The transparent OHLC backbone alone controls the shared price viewport.
      autoscaleInfoProvider: () => null,
      priceFormat,
      lineColor: colors.text,
      topColor: withOpacity(colors.text, 0.25),
      bottomColor: withOpacity(colors.text, 0),
      lineWidth: 1,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      visible: false,
    });
    areaSeriesRef.current = areaSeries;
    const barSeries = chart.addBarSeries({
      // The transparent OHLC backbone alone controls the shared price viewport.
      autoscaleInfoProvider: () => null,
      priceFormat,
      upColor: colors.candles.upColor,
      downColor: colors.candles.downColor,
      lastValueVisible: false,
      priceLineVisible: false,
      visible: false,
    });
    barSeriesRef.current = barSeries;
    const baselineSeries = chart.addBaselineSeries({
      // The transparent OHLC backbone alone controls the shared price viewport.
      autoscaleInfoProvider: () => null,
      priceFormat,
      baseValue: { type: "price", price: 0 },
      topLineColor: colors.up,
      topFillColor1: withAlpha(colors.up, 0.25),
      topFillColor2: withAlpha(colors.up, 0),
      bottomLineColor: colors.down,
      bottomFillColor1: withAlpha(colors.down, 0),
      bottomFillColor2: withAlpha(colors.down, 0.25),
      lineWidth: 1,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      visible: false,
    });
    baselineSeriesRef.current = baselineSeries;
    const haSeries = chart.addCandlestickSeries({
      // The transparent OHLC backbone alone controls the shared price viewport.
      autoscaleInfoProvider: () => null,
      priceFormat,
      ...colors.candles,
      lastValueVisible: false,
      priceLineVisible: false,
      visible: false,
    });
    haSeriesRef.current = haSeries;
    // Live-tick sync: whenever the candle series' data changes (history
    // load or a live tick update), re-feed the visible alternate series.
    candleSeries.subscribeDataChanged(() => {
      altSyncRef.current?.();
    });

    // Follow new bars while the newest one is on screen, as TradingView does
    // (lightweight-charts would not: the bar lands on an existing future time).
    let barCount = 0;
    let following = true;
    const onRange = () => {
      following = showsLatest(chart, barCount);
    };
    const onData = () => {
      const n = candleSeries.data().length;
      const grew = n - barCount;
      const wasFollowing = following;
      barCount = n;
      if (grew > 0 && grew < 5 && wasFollowing) {
        const r = chart.timeScale().getVisibleLogicalRange();
        if (r) chart.timeScale().setVisibleLogicalRange({ from: r.from + grew, to: r.to + grew });
      }
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    candleSeries.subscribeDataChanged(onData);

    // Subscribe to crosshair move for OHLCV legend
    chart.subscribeCrosshairMove((param) => {
      if (!param?.time) {
        restoreLegendOnLeave(legendRestoredRef, lastCandleRef, legendVolRef, setLegendCoalesced);
        return;
      }
      legendRestoredRef.current = false;
      const data = param.seriesData.get(candleSeries) as CandlestickData<Time> | undefined;
      if (data) {
        const vol = param.seriesData.get(volumeSeries) as HistogramData<Time> | undefined;
        setLegendCoalesced(candleToLegend(data, vol?.value ?? null));
      }
    });

    // Resize once per distinct pixel geometry. Panel toggles commit their
    // dimensions immediately; the panel's compositor animation never drives
    // the chart size. Do not reset time/price zoom merely because chrome opens.
    let lastResizeWidth = -1;
    let lastResizeHeight = -1;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const width = Math.floor(entry.contentRect.width);
      const height = Math.floor(entry.contentRect.height);
      if (width <= 0 || height <= 0 || (width === lastResizeWidth && height === lastResizeHeight)) return;
      lastResizeWidth = width;
      lastResizeHeight = height;
      chart.resize(width, height);
      const scaleWidth = chart.timeScale().width();
      setLegendWidth(Math.max(0, scaleWidth - 4));
      // The existing fit remains valid as a price range; acknowledge the
      // geometry so a later data tick cannot mistake panel resize for a
      // fresh history load and reset the visible logical range.
      const fitted = fittedRangeRef.current;
      // A-037: a fit computed at a transient width (first paint before the
      // layout settled, a tab return) goes stale — the visible bars moved
      // but the price window still fits the old ones, so the candles sit
      // small and off-centre in a blown-out window. Re-fit the DEFAULT
      // window (never a manual pan/zoom) once the width has moved
      // materially since the fit; the width is recorded first so the
      // refit itself does not re-trigger.
      const fittedWidth = fitted?.width ?? 0;
      if (fitted && scaleWidth > 0) fittedRangeRef.current = { ...fitted, width: scaleWidth };
      if (fitted && shouldRefitOnWidthChange({ ...fitted, width: fittedWidth }, priceOverrideRef.current, scaleWidth)) {
        applyDefaultRangeRef.current?.();
      }
    });
    ro.observe(containerRef.current);

    // Interactive drawing layer (place / preview / select / drag / delete) —
    // callbacks go through refs so the create-effect doesn't depend on them.
    const drawingManager = new DrawingToolsManager({
      chart,
      series: candleSeries,
      container: containerRef.current,
      intervalSec: (timeframeMs(timeframeRef.current) || 60_000) / 1000,
      timeframe: timeframeRef.current,
      accountEquity: accountEquityRef.current,
      callbacks: {
        onAdd: (d) => onAddDrawingRef.current(d),
        onUpdate: (d, origin) => onUpdateDrawingRef.current?.(d, origin),
        onConcurrentEdit: () => toast.warning("Drawing changed", "Another pane or device changed this drawing during the gesture. The newer drawing was preserved; retry the edit."),
        onRemove: (id) => onRemoveDrawingRef.current?.(id),
        onRemoveMany: (ids) => onRemoveDrawingsRef.current?.(ids),
        onToolFinished: () => onDrawingCompleteRef.current?.(),
        onSelectionChange: (ids) => {
          setSelectedDrawingIds(ids);
          setShowDrawingSettings(false);
          if (!ids.length) { setContextMenu(null); setChartMenu(null); }
        },
        // A-039: hover drives the floating toolbar only — never the
        // selection, and never while the settings dialog is open.
        onHover: (id) => setHoveredDrawingId(id),
        onRequestSettings: (id) => {
          setSelectedDrawingIds([id]);
          setTextEdit(null);
          // A-039: double-clicking a trendline opens its settings on
          // the Text tab — the label lives there (no inline editing
          // for trendlines). Other tools open on their remembered tab.
          const d = drawingsRef.current.find((x) => x.id === id);
          setSettingsTabRequest(d?.type === "trendline" ? { id, tab: "text" } : null);
          setShowDrawingSettings(true);
        },
        onEditText: (id, cell) => setTextEdit({ id, cell }),
        onContextMenu: (id, clientX, clientY) => {
          setSelectedDrawingIds([id]);
          setContextMenu({ id, x: clientX, y: clientY });
        },
        onSelectTool: (t) => onDrawingToolSelectRef.current?.(t),
        onUndo: () => onUndoDrawingRef.current?.(),
        onRedo: () => onRedoDrawingRef.current?.(),
      },
    });
    drawingManager.setDrawings(drawingsRef.current);
    drawingManager.setTool(drawingToolRef.current);
    drawingManager.setCursorMode(cursorModeRef.current);
    const linesShown = cursorModeRef.current !== "arrow";
    chart.applyOptions({ crosshair: { vertLine: { visible: linesShown }, horzLine: { visible: linesShown } } });
    drawingManager.setMagnetMode(magnetRef.current);
    drawingManager.setStyleDefaults(styleDefaultsRef.current);
    drawingManager.setVolumeSeries(volumeSeries);
    drawingManager.setStayInDrawingMode(stayInModeRef.current);
    drawingManagerRef.current = drawingManager;

    // ── Free panning, TradingView-style: dragging the pane moves the chart
    // both ways. Horizontal panning is lightweight-charts' own; the vertical
    // part holds the price range manually (auto-scale off) until it is reset
    // by double-clicking the price scale or Alt + R.
    const paneEl = containerRef.current;
    const priceAxisAt = (x: number) => {
      const left = candleSeries.options().priceScaleId === "left";
      const leftWidth = left ? chart.priceScale("left").width() : 0;
      return left ? x < leftWidth : x > chart.timeScale().width();
    };
    let pan: { x: number; y: number; min: number; max: number; perPx: number } | null = null;
    const applyOverride = () => candleSeries.applyOptions({ autoscaleInfoProvider: candleSeries.options().autoscaleInfoProvider });
    // TradingView's default price-scale zoom: fit the bars actually in
    // view (21 labels, step 20x minMove as the floor), centred on the
    // visible bars' midpoint. Called once when data first loads, on a
    // new symbol and on explicit Reset view — never on ticks, never on
    // an interval change (TradingView carries the price scale across
    // timeframe changes), and never over a range the user panned or
    // wheeled to (those set the override themselves and this is not
    // re-run for them). The window is
    // the *visible* bars' range, not the loaded bars': the first paint
    // loads 400 bars, so a 1h chart's loaded range spans ~17 days while
    // the view shows ~10 days — fitting the loaded range squashed the
    // candles into the middle third of the pane with wide empty bands
    // above and below, and the native tick calculator then picked a coarse
    // step, so the axis showed only a few labels far apart.
    const applyDefaultRange = (range?: { from: number; to: number } | null) => {
      const last = lastCandleRef.current;
      const data = candleSeries.data() as CandlestickData<Time>[];
      const close = last?.close ?? data[data.length - 1]?.close;
      if (close == null || data.length === 0) return;
      const margins = candleSeries.priceScale().options().scaleMargins;
      // Widen the step to the visible bars' range when a volatile symbol
      // (BTCUSD, gold) moves further than 20x minMove — otherwise the
      // window is so narrow the live price falls outside it on fresh load.
      // Forex visible ranges stay under 21 steps, so the axis is unchanged.
      // An explicit range (Reset) wins over a live read: the time scale can
      // still report the pre-reset range in the same tick it was set.
      const vis = range ?? chart.timeScale().getVisibleLogicalRange();
      // A-037: fit the visible bars only. When the view has no bars yet
      // the fallback covers the bars the view is about to show — never
      // the whole loaded (deep) history, whose extremes blow the price
      // scale out and leave the candles flat in an empty pane.
      const win = visibleFitRange(data, vis, chart.timeScale().width());
      if (!win) return;
      // The last price is inside the visible bars by definition (the view
      // is scrolled to latest), so centring on the visible midpoint keeps
      // it and the previous-day close in the window. The pane height lets
      // the range widen until the axis draws at least 16 labels (see
      // defaultPriceRange) instead of landing on a coarse tick step.
      priceOverrideRef.current = defaultPriceRange(
        (win.low + win.high) / 2,
        minMove,
        margins,
        win.high - win.low,
        chart.paneSize().height,
      );
      fittedRangeRef.current = { ...priceOverrideRef.current, bars: data.length, width: chart.timeScale().width() };
      applyOverride();
    };
    applyDefaultRangeRef.current = applyDefaultRange;
    const onPaneDown = (e: MouseEvent) => {
      // Ctrl/Cmd held: the marquee owns the gesture (TradingView: hold
      // Ctrl and drag to select). The c37fff8 lock only covers
      // lightweight-charts' own pan — this free pan runs beside it, so
      // it must refuse to arm under Ctrl too, or the chart still moves
      // on Ctrl+drag (the live bug in the owner's video).
      if (e.button !== 0 || e.ctrlKey || e.metaKey || !["none", "eraser", "measure"].includes(drawingToolRef.current)) return;
      const rect = paneEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const paneH = rect.height - chart.timeScale().height();
      if (x < 0 || x > rect.width || priceAxisAt(x) || y < 0 || y > paneH) return;
      const top = candleSeries.coordinateToPrice(0);
      const bottom = candleSeries.coordinateToPrice(paneH);
      if (top === null || bottom === null) return;
      // Undo the scale margins lightweight-charts adds around the range.
      const m = candleSeries.priceScale().options().scaleMargins;
      const span = top - bottom;
      pan = {
        x: e.clientX,
        y: e.clientY,
        max: priceOverrideRef.current?.max ?? top - span * m.top,
        min: priceOverrideRef.current?.min ?? bottom + span * m.bottom,
        perPx: span / paneH,
      };
    };
    const onPaneMove = (e: MouseEvent) => {
      if (!pan || (e.buttons & 1) === 0) return;
      // Ctrl/Cmd pressed mid-drag pauses the price pan (the marquee
      // owns the gesture while Ctrl is held): rebase the anchor so
      // releasing Ctrl resumes without a jump.
      if (e.ctrlKey || e.metaKey) {
        pan = { ...pan, x: e.clientX, y: e.clientY };
        return;
      }
      const shift = (e.clientY - pan.y) * pan.perPx;
      // A drag freezes the price range while it runs, so the scale does
      // not jump under the pointer — but a sideways (time) pan must not
      // leave a stale range behind. The refit happens in onPaneUp, once
      // the drag ends (TradingView refits the price scale to the bars in
      // view as you scroll through time). Phase 4 issue 4.
      if (!priceOverrideRef.current && Math.abs(e.clientY - pan.y) < 2 && Math.abs(e.clientX - pan.x) < 2) return;
      priceOverrideRef.current = { min: pan.min + shift, max: pan.max + shift };
      candleSeries.priceScale().applyOptions({ autoScale: true });
      applyOverride();
    };
    const onPaneUp = (e: MouseEvent) => {
      const drag = pan;
      pan = null;
      if (!drag) return;
      // Sideways (time) pan: refit the price scale to the bars now in
      // view, so a wide stale range never leaves empty bands above and
      // below the candles (Phase 4 issue 4 — the "unnecessary empty
      // space" in Prtha's screenshot). Only while the range is still the
      // default fit: a manual price zoom (wheel / price-axis drag) is the
      // user's and is kept, and a mostly-vertical drag is a price pan,
      // not a time pan.
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (Math.abs(dx) < 10 || Math.abs(dx) <= Math.abs(dy)) return;
      const fitted = fittedRangeRef.current;
      const o = priceOverrideRef.current;
      if (!fitted || !o || o.min !== fitted.min || o.max !== fitted.max) return;
      applyDefaultRangeRef.current?.();
    };
    const onAxisDblClick = (e: MouseEvent) => {
      const rect = paneEl.getBoundingClientRect();
      if (e.clientY - rect.top > rect.height - chart.timeScale().height()) {
        // Time scale: default bar spacing, newest bar at the right margin.
        initialView(chart, candleSeries.data().length, rightMarginRef.current);
        return;
      }
      if (!priceAxisAt(e.clientX - rect.left)) return;
      priceOverrideRef.current = null;
      applyOverride();
    };
    // The wheel over the price scale scales prices; over the pane it stays
    // lightweight-charts' time zoom.
    const onAxisWheel = (e: WheelEvent) => {
      const rect = paneEl.getBoundingClientRect();
      const paneH = rect.height - chart.timeScale().height();
      if (!priceAxisAt(e.clientX - rect.left) || e.clientY - rect.top > paneH || e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const top = candleSeries.coordinateToPrice(0);
      const bottom = candleSeries.coordinateToPrice(paneH);
      if (top === null || bottom === null) return;
      const m = candleSeries.priceScale().options().scaleMargins;
      const span = top - bottom;
      const max = priceOverrideRef.current?.max ?? top - span * m.top;
      const min = priceOverrideRef.current?.min ?? bottom + span * m.bottom;
      // TradingView's _onMousewheel: a price-scale drag from the cursor 15px
      // per notch, i.e. scaleTo()'s coefficient around the middle.
      const localY = e.clientY - rect.top;
      const from = paneH - localY;
      // processWheel: pixels / 100, lines × 32, pages × 120.
      const unit = e.deltaMode === 2 ? 120 : e.deltaMode === 1 ? 32 : 1;
      const to = Math.max(0, paneH - (localY + 15 * ((e.deltaY / 100) * unit)));
      const k = Math.max(0.1, (from + (paneH - 1) * 0.2) / (to + (paneH - 1) * 0.2));
      const mid = (max + min) / 2;
      priceOverrideRef.current = { min: mid - (mid - min) * k, max: mid + (max - mid) * k };
      candleSeries.priceScale().applyOptions({ autoScale: true });
      applyOverride();
    };
    paneEl.addEventListener("wheel", onAxisWheel, { capture: true, passive: false });
    paneEl.addEventListener("mousedown", onPaneDown);
    window.addEventListener("mousemove", onPaneMove);
    window.addEventListener("mouseup", onPaneUp);
    paneEl.addEventListener("dblclick", onAxisDblClick);
    resetPriceOverrideRef.current = () => {
      priceOverrideRef.current = null;
      applyOverride();
    };

    // Subscribe to time-scale scrolling so we can load older bars when the
    // user scrolls past the leftmost loaded candle (infinite history pattern).
    // `historyLoadCancelled` guards against a stale fetch resolving after a
    // symbol/timeframe/theme change: the cleanup sets it to true before
    // unsubscribing so any in-flight `onLoaded` callback is silently dropped.
    let historyLoadCancelled = false;
    const handleRangeChange = makeHistoryLoader(
      selectedSymbol,
      timeframeRef,
      candleSeriesRef,
      loadMoreRef,
      (bars) => {
        if (historyLoadCancelled) return;
        const view = `${selectedSymbol}:${timeframeRef.current}`;
        setHistoricalExtra((prev) => {
          // The fetched window is [fromMs, toMs) with toMs = the oldest loaded
          // bar, so it should not overlap — but a provider that returns the
          // boundary bar anyway (or a repeated scroll event) must not duplicate
          // a timestamp in the accumulated history (issue #18): dedupe by time,
          // newer fetch wins, oldest first.
          const byTime = new Map<number, Candle>();
          const sec = (c: Candle) => (c.time > 1e12 ? Math.floor(c.time / 1000) : c.time);
          for (const c of [...(prev.view === view ? prev.bars : []), ...bars]) byTime.set(sec(c), c);
          return { view, bars: [...byTime.values()].sort((a, b) => sec(a) - sec(b)) };
        });
      },
    );
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleRangeChange);
    // A-032: scrolling / zooming moves the drawing, so the floating
    // toolbar must re-anchor with it (the ref always holds the latest
    // recompute for the current selection).
    const onToolbarRange = () => recomputeToolbarAnchorRef.current?.();
    chart.timeScale().subscribeVisibleLogicalRangeChange(onToolbarRange);

    // Signal listener-binding hooks that a live chart instance now exists.
    setChartEpoch((e) => e + 1);

    return () => {
      historyLoadCancelled = true;
      paneEl.removeEventListener("wheel", onAxisWheel, { capture: true });
      paneEl.removeEventListener("mousedown", onPaneDown);
      window.removeEventListener("mousemove", onPaneMove);
      window.removeEventListener("mouseup", onPaneUp);
      paneEl.removeEventListener("dblclick", onAxisDblClick);
      resetPriceOverrideRef.current = null;
      applyDefaultRangeRef.current = null;
      // A new symbol (or theme) starts auto-scaled again.
      priceOverrideRef.current = null;
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleRangeChange);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onToolbarRange);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
      candleSeries.unsubscribeDataChanged(onData);
      ro.disconnect();
      drawingManager.destroy();
      detachPlugins(candleSeries, [...chartPluginsRef.current, countdownLabel, boldTicks]);
      // A symbol change can run effects that read these handles before the
      // replacement chart is created. Clear them before disposing the canvas.
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      volumeLineSeriesRef.current = null;
      volumeAreaSeriesRef.current = null;
      volumeMaLineSeriesRef.current = null;
      volumeMaAreaSeriesRef.current = null;
      futureSeriesRef.current = null;
      lineSeriesRef.current = null;
      areaSeriesRef.current = null;
      barSeriesRef.current = null;
      baselineSeriesRef.current = null;
      haSeriesRef.current = null;
      countdownRef.current = null;
      boldTicksRef.current = null;
      volumeLabelRef.current = null;
      drawingManagerRef.current = null;
      bidLineRef.current = null;
      askLineRef.current = null;
      midLineRef.current = null;
      chartPluginsRef.current = [];
      setSelectedDrawingIds([]);
      setShowDrawingSettings(false);
      onChartApiRef.current?.(null);
      // lightweight-charts' remove() is not idempotent — a second remove
      // on the same instance throws "Object is disposed".
      removeChartSafe(chart);
      // Clear per-chart state so it doesn't bleed into the recreated chart
      // (theme toggle also destroys/recreates the chart instance).
      lastCandleRef.current = null;
      legendVolRef.current = null;
      liveCandleTsRef.current = 0;
      // The legend's values belonged to that chart's bars.
      setLegend(null);
      loadMoreRef.current = {
        loading: false,
        noMoreData: false,
        emptyWindows: 0,
        lastFetchedBeforeMs: 0,
        fetchFromMs: 0,
      };
      lastGapRefetchAtRef.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- gridLineStyle is read at creation only; the prefs effect below owns live grid updates, and re-creating the chart on a style change would reset the view.
  }, [pipDigits, selectedSymbol, showAttributionLogo, setLegendCoalesced]); // Re-create on precision / symbol change — NOT theme or timeframe (the
  // chart persists across both, as TradingView's does: drawings never blink
  // out and the view keeps its position and scale; the effects below update
  // the live state in place).

  // A theme change recolours the live chart in place.
  useEffect(() => {
    themeRef.current = { colors, isDark };
    const chart = chartRef.current;
    if (!chart) return;
    const label = getThemeToken("--chart-crosshair-label", isDark ? "#424242" : "#646464");
    chart.applyOptions({
      layout: {
        background: chartPrefs.backgroundStyle === "Gradient"
          ? { type: ColorType.VerticalGradient, topColor: colors.background, bottomColor: shadeHex(colors.background, 0.82) }
          : { type: ColorType.Solid, color: colors.background },
        textColor: colors.text,
      },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      crosshair: {
        // Colour, width AND style all apply live (Settings > Canvas >
        // Crosshair). Width/style used to be hardcoded at creation
        // (1px / LargeDashed), so changing them in the dialog did nothing.
        vertLine: {
          color: colors.crosshair,
          width: Math.min(4, Math.max(1, Number(chartPrefs.crosshairLineWidth) || 1)) as LineWidth,
          style: toGridLineStyle(chartPrefs.crosshairLineStyle),
          labelBackgroundColor: label,
        },
        horzLine: {
          color: colors.crosshair,
          width: Math.min(4, Math.max(1, Number(chartPrefs.crosshairLineWidth) || 1)) as LineWidth,
          style: toGridLineStyle(chartPrefs.crosshairLineStyle),
          labelBackgroundColor: label,
        },
      },
      watermark: { color: colors.watermark },
    });
    boldTicksRef.current?.setColors(colors.text, colors.background);
    countdownRef.current?.setColors({ upColor: colors.up, downColor: colors.down, background: colors.background });
    volumeLabelRef.current?.setColors({ background: colors.background });
  }, [isDark, colors, chartPrefs.backgroundStyle, chartPrefs.crosshairLineWidth, chartPrefs.crosshairLineStyle, chartEpoch]);

  // Update watermark text when symbol changes (visibility comes from settings)
  useEffect(() => {
    const ticker = displayTicker(selectedSymbol);
    const mode = chartPrefs.watermarkMode;
    const parts = new Set(mode.split(",").map(value => value.trim().toLowerCase()));
    const description = symbolInfo?.displayName ?? ticker;
    const watermarkText = [
      parts.has("ticker") ? ticker : "",
      parts.has("interval") ? TF_LABEL[timeframe] ?? timeframe : "",
      parts.has("description") && (!parts.has("ticker") || description !== ticker) ? description : "",
      parts.has("replay mode") && isReplaying ? "Replay" : "",
    ].filter(Boolean).join(" · ");
    chartRef.current?.applyOptions({
      watermark: {
        visible: chartPrefs.showWatermark && !!watermarkText,
        text: watermarkText,
        fontSize: Number(chartPrefs.watermarkFontSize) || 64,
        color: colors.watermark,
        horzAlign: "center",
        vertAlign: "center",
      },
    });
  }, [selectedSymbol, timeframe, symbolInfo?.displayName, isReplaying, colors.watermark, chartPrefs.showWatermark, chartPrefs.watermarkMode, chartPrefs.watermarkFontSize, chartEpoch]);

  // ── Live appearance settings (no chart recreation) ──
  // The candle colours are chart-type aware: while an alternate series is
  // active (Line / Bars / Area / Baseline / Heikin Ashi) the CandlestickSeries
  // renders transparent — it stays the data backbone (pill, drawings, price
  // lines) — and Hollow candles leave the up bodies unfilled.
  useEffect(() => {
    const type = chartPrefs.chartType || "Candles";
    const altActive = (ALT_SERIES_TYPES as readonly string[]).includes(type);
    const hollow = type === "Hollow candles";
    const candleColors = altActive
      ? {
          upColor: "transparent",
          downColor: "transparent",
          borderUpColor: "transparent",
          borderDownColor: "transparent",
          wickUpColor: "transparent",
          wickDownColor: "transparent",
        }
      : hollow
        ? { ...colors.candles, upColor: "transparent" }
        : colors.candles;
    candleSeriesRef.current?.applyOptions({
      ...candleColors,
      wickVisible: chartPrefs.showWicks,
      borderVisible: chartPrefs.showCandleBorders,
    });
  }, [
    chartPrefs.chartType,
    chartPrefs.showWicks,
    chartPrefs.showCandleBorders,
    colors.candles,
    chartEpoch,
  ]);

  // ── Chart type: alternate-series data sync + visibility ──
  // Feeds the visible alternate series from the CandlestickSeries' data.
  // setData for a fresh load, update for a live tick on the last bar.
  const syncAltSeries = useCallback(() => {
    const type = chartPrefs.chartType || "Candles";
    const candles = candleSeriesRef.current?.data() as CandlestickData<Time>[] | undefined;
    if (!candles) return;
    const source = chartPrefs.linePriceSource || "Close";
    const activeSeries = type === "Line" ? (chartPrefs.lineStyle === "Gradient" ? areaSeriesRef.current : lineSeriesRef.current)
      : type === "Area" ? areaSeriesRef.current : type === "Bars" ? barSeriesRef.current
      : type === "Baseline" ? baselineSeriesRef.current : type === "Heikin Ashi" ? haSeriesRef.current : null;
    // Hidden series must never contribute stale timestamps after interval changes.
    for (const series of [lineSeriesRef.current, areaSeriesRef.current, barSeriesRef.current, baselineSeriesRef.current, haSeriesRef.current]) {
      if (series && (series !== activeSeries || candles.length === 0) && series.data().length) series.setData([]);
    }
    if (!candles.length) return;
    const setOrUpdate = <T extends { time: Time }>(
      series: ISeriesApi<"Line" | "Area" | "Bar" | "Baseline" | "Candlestick"> | null,
      data: T[],
    ) => {
      if (!series || data.length === 0) return;
      // Same helper as the candlestick series: a same-length correction in a
      // middle bar resets the series, an identical series is untouched, and
      // only a changed tail is updated one bar at a time (issue #18).
      syncSeries(series as unknown as SeriesSink<T>, data);
    };
    if (type === "Line" && chartPrefs.lineStyle === "Gradient") {
      setOrUpdate(areaSeriesRef.current, candles.map((b) => ({ time: b.time, value: linePriceSourceValue(b, source) }) as AreaData<Time>));
    } else if (type === "Line") {
      setOrUpdate(lineSeriesRef.current, candles.map((b) => ({ time: b.time, value: linePriceSourceValue(b, source) }) as LineData<Time>));
    } else if (type === "Bars") {
      setOrUpdate(barSeriesRef.current, candles.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }) as BarData<Time>));
    } else if (type === "Area") {
      setOrUpdate(areaSeriesRef.current, candles.map((b) => ({ time: b.time, value: linePriceSourceValue(b, source) }) as AreaData<Time>));
    } else if (type === "Baseline") {
      // TradingView's base is the first VISIBLE bar's close — the first bar
      // of the whole series can sit far below the visible range (a long
      // series spans 1000 bars), which would paint the entire visible line
      // one colour and hide the red/green split.
      const range = chartRef.current?.timeScale().getVisibleLogicalRange();
      const firstVisible = range ? Math.max(0, Math.floor(range.from)) : 0;
      const base = candles[Math.min(firstVisible, candles.length - 1)]?.close ?? candles[0]?.close ?? 0;
      baselineSeriesRef.current?.applyOptions({ baseValue: { type: "price", price: base } });
      setOrUpdate(baselineSeriesRef.current, candles.map((b) => ({ time: b.time, value: linePriceSourceValue(b, source) }) as BaselineData<Time>));
    } else if (type === "Heikin Ashi") {
      setOrUpdate(haSeriesRef.current, toHeikinAshi(candles));
    }
  }, [chartPrefs.chartType, chartPrefs.linePriceSource, chartPrefs.lineStyle]);
  useEffect(() => {
    altSyncRef.current = syncAltSeries;
  }, [syncAltSeries]);

  // Applies the active chart type: which alternate series is visible and its
  // live options (line colour/width, area fill, bar colours, HA colours).
  useEffect(() => {
    const type = chartPrefs.chartType || "Candles";
    const lineColor = chartPrefs.lineColor || colors.text;
    const lineWidth = Math.min(4, Math.max(1, Number(chartPrefs.lineWidth) || 1)) as LineWidth;
    const gradient = type === "Line" && chartPrefs.lineStyle === "Gradient";
    // The area fill fades from 28% of the picked opacity at the line to
    // fully transparent at the bottom (TradingView's gradient look).
    const lineAlpha = hexAlpha(lineColor);
    const timeScale = chartRef.current?.timeScale();
    const previousRange = timeScale?.getVisibleLogicalRange();
    lineSeriesRef.current?.applyOptions({
      visible: type === "Line" && !gradient,
      color: lineColor,
      lineWidth,
    });
    areaSeriesRef.current?.applyOptions({
      visible: gradient || type === "Area",
      lineColor,
      topColor: withOpacity(lineColor, lineAlpha * 0.28),
      bottomColor: withOpacity(lineColor, 0),
      lineWidth,
    });
    barSeriesRef.current?.applyOptions({
      visible: type === "Bars",
      // Bars are thin lines, so they use the candle colours at FULL opacity
      // (the candle bodies are 15% by theme — a 15% bar would be invisible).
      upColor: baseHex(colors.candles.upColor),
      downColor: baseHex(colors.candles.downColor),
    });
    baselineSeriesRef.current?.applyOptions({
      visible: type === "Baseline",
      lineWidth,
    });
    haSeriesRef.current?.applyOptions({
      visible: type === "Heikin Ashi",
      ...colors.candles,
    });
    syncAltSeries();
    const nextRange = timeScale?.getVisibleLogicalRange();
    if (timeScale && previousRange && nextRange && (Math.abs(previousRange.from - nextRange.from) > 1e-6 || Math.abs(previousRange.to - nextRange.to) > 1e-6)) {
      timeScale.setVisibleLogicalRange(previousRange);
    }
  }, [
    chartPrefs.chartType,
    chartPrefs.linePriceSource,
    chartPrefs.lineStyle,
    chartPrefs.lineColor,
    chartPrefs.lineWidth,
    colors.candles,
    colors.text,
    chartEpoch,
    syncAltSeries,
  ]);

  useEffect(() => {
    // Every series on the "right" price scale must share the symbol's
    // priceFormat: lightweight-charts derives the axis tick span from the
    // scale's series, and the alternate series used to keep the library
    // default (precision 2, minMove 0.01). On forex/gold (minMove 0.00001 /
    // 0.001) that coarsened the tick span 0.0005 -> 0.001 and halved the
    // axis labels on every chart — the original clone has no alternate
    // series, which is why its axis stays dense. Keep the alternates in
    // sync here too (precision can change without re-creating the chart).
    const format = chartPriceFormat(displayDigits, getMinMove(pipDigits));
    candleSeriesRef.current?.applyOptions({ priceFormat: format });
    lineSeriesRef.current?.applyOptions({ priceFormat: format });
    areaSeriesRef.current?.applyOptions({ priceFormat: format });
    barSeriesRef.current?.applyOptions({ priceFormat: format });
    baselineSeriesRef.current?.applyOptions({ priceFormat: format });
    haSeriesRef.current?.applyOptions({ priceFormat: format });
  }, [displayDigits, pipDigits, chartEpoch]);

  // A-031: the volume band is one price scale ("volume") shared by the
  // histogram / line / area / MA series. Exactly one plot series is
  // visible at a time (the plot style picks it); the MA series show only
  // when the MA is on. "Labels on price scale" is the histogram's
  // last-value label.
  useEffect(() => {
    const volumeSeries = volumeSeriesRef.current;
    if (!volumeSeries) return;
    const style = plotStyleSeries(volumeSettings.plotStyle);
    const maStyle = maPlotStyleSeries(volumeSettings.maStyle);
    const histColors = volumeHistogramColors(volumeSettings);
    volumeSeries.applyOptions({
      visible: showVolume && style === "histogram",
      lastValueVisible: volumeSettings.labelsOnPriceScale,
    });
    volumeSeries.priceScale().applyOptions({ scaleMargins: volumeScaleMargins(volumeHeight) });
    volumeLineSeriesRef.current?.applyOptions({
      visible: showVolume && style === "line",
      color: histColors.up,
      lineWidth: volumeSettings.growingWidth as LineWidth,
      lineStyle: toGridLineStyle(volumeSettings.growingStyle),
    });
    volumeAreaSeriesRef.current?.applyOptions({
      visible: showVolume && style === "area",
      topColor: histColors.up,
      bottomColor: withOpacity(volumeSettings.growingColor, 0),
      lineColor: histColors.up,
      lineWidth: volumeSettings.growingWidth as LineWidth,
    });
    const maVisible = showVolume && volumeSettings.maEnabled;
    const maColor = withOpacity(volumeSettings.maColor, volumeSettings.maOpacity / 100);
    volumeMaLineSeriesRef.current?.applyOptions({
      visible: maVisible && maStyle === "line",
      color: maColor,
      lineWidth: volumeSettings.maWidth as LineWidth,
    });
    volumeMaAreaSeriesRef.current?.applyOptions({
      visible: maVisible && maStyle === "area",
      topColor: maColor,
      bottomColor: withOpacity(volumeSettings.maColor, 0),
      lineColor: maColor,
      lineWidth: volumeSettings.maWidth as LineWidth,
    });
    volumeLabelRef.current?.setVisible(showVolume);
  }, [showVolume, volumeHeight, volumeSettings, chartEpoch]);

  const { showVerticalGrid, showHorizontalGrid, showAxisBorders, scaleFontSize, topMargin, bottomMargin, alignPriceLabels, colorScaleLines, scalesPlacement, gridLineStyle } = chartPrefs;
  useEffect(() => {
    const chart = chartRef.current;
    const left = scalesPlacement === "Left" || scalesPlacement === "Stack on the left";
    const timeBorderVisible = showAxisBorders || colorScaleLines !== "";
    const priceBorderColor = colorScaleLines || colors.text;
    // The price scale's bottom margin grows by the volume pane height
    // while Volume is shown, so the candles sit above the volume band
    // (no overlap, like TV's separate pane); hiding Volume drops the
    // extra margin and the chart expands into the freed space.
    const margins = priceScaleMarginsForVolume(Number(topMargin), Number(bottomMargin), volumeHeight, showVolume);
    const priceScaleId = left ? "left" : "right";
    candleSeriesRef.current?.applyOptions({ priceScaleId });
    lineSeriesRef.current?.applyOptions({ priceScaleId });
    areaSeriesRef.current?.applyOptions({ priceScaleId });
    barSeriesRef.current?.applyOptions({ priceScaleId });
    baselineSeriesRef.current?.applyOptions({ priceScaleId });
    haSeriesRef.current?.applyOptions({ priceScaleId });
    chart?.applyOptions({
      layout: { fontSize: Number(scaleFontSize) },
      // Grid colour (Settings > Canvas, or the theme fallback) and line
      // style apply live here — this effect used to set only `visible`, so
      // the grid colour/opacity/style controls did nothing on the chart.
      // (Grid lines have no width option in lightweight-charts.)
      grid: {
        vertLines: { visible: showVerticalGrid, color: colors.grid, style: toGridLineStyle(gridLineStyle) },
        horzLines: { visible: showHorizontalGrid, color: colors.grid, style: toGridLineStyle(gridLineStyle) },
      },
      leftPriceScale: {
        visible: left,
        borderVisible: true,
        borderColor: priceBorderColor,
        alignLabels: alignPriceLabels,
        scaleMargins: margins,
      },
      rightPriceScale: {
        visible: !left,
        borderVisible: true,
        borderColor: priceBorderColor,
        alignLabels: alignPriceLabels,
        scaleMargins: margins,
      },
      timeScale: { borderVisible: timeBorderVisible, borderColor: colorScaleLines || undefined },
    });
    countdownRef.current?.setAlignLabels(alignPriceLabels);
    volumeLabelRef.current?.setAlignLabels(alignPriceLabels);
  }, [showVerticalGrid, showHorizontalGrid, showAxisBorders, scaleFontSize, topMargin, bottomMargin, volumeHeight, showVolume, alignPriceLabels, colorScaleLines, scalesPlacement, gridLineStyle, colors, chartEpoch]);

  useEffect(() => {
    const previous = rightMarginRef.current;
    rightMarginRef.current = rightMargin;
    const chart = chartRef.current;
    const barCount = candleSeriesRef.current?.data().length ?? 0;
    const range = chart?.timeScale().getVisibleLogicalRange();
    if (previous !== rightMargin && timeframeRef.current === timeframe && barCount > 0 &&
        range && Math.abs(range.to - (barCount - 1 + previous)) < 2) {
      scrollToLatest(chart, barCount, rightMargin);
    }
  }, [rightMargin, timeframe]);

  // Timeframe change — the chart instance is NOT recreated (so drawings stay
  // attached); instead we update the persistent chart's options and re-point
  // the drawing manager's interval/createdTf at the new TF in place.
  useEffect(() => {
    timeframeRef.current = timeframe;
    // A timeframe switch keeps the price scale exactly as it is, as
    // TradingView does — the axis carries across intervals and only
    // re-fits on a fresh load or a symbol change. (The old comment here
    // claimed the opposite; live check #6 on real TradingView proved
    // the scale does not re-fit: EURUSD 5m/4h/1D share the 1h axis.)
    chartRef.current?.applyOptions({
      timeScale: {
        rightOffset: rightMarginRef.current,
        minBarSpacing: 0.5,
      },
    });
    drawingManagerRef.current?.updateTimeframe(
      timeframe,
      (timeframeMs(timeframe) || 60_000) / 1000,
    );
  }, [timeframe]);

  // ── Refs for smooth real-time streaming ────────────────
  const lastCandleRef = useRef<CandlestickData<Time> | null>(null);
  const previousCloseRef = useRef<number | undefined>(undefined);
  // Where the history's intraday bars start each day, for live bucketing.
  const sessionOffsetRef = useRef(0);
  const sessionOpenByDayRef = useRef<Map<number, number>>(new Map());
  // The symbol's session rule, for live multi-day / multi-week bucketing
  // (a tick on a 2D chart must land in the session bucket, not the epoch
  // one). Same source as session breaks: the symbol spec first, the
  // countdown sessions as fallback. A ref, not state: ticks read it on
  // every arrival and must not re-render the chart when it resolves.
  const sessionRuleRef = useRef<SessionRule | undefined>(undefined);
  // Symbol of the last data load that got the default range fit. The fit
  // runs only for a new symbol (or the first load) — TradingView carries
  // the price scale across timeframe changes, so an interval switch for
  // the same symbol must leave the axis untouched.
  const lastSymbolRef = useRef<string>("");
  // Phase 6 issue 4: set when a timeframe switch lands. The "deep load"
  // re-fit below must not run for it — TradingView carries the price scale
  // across timeframe changes, so an interval switch must leave the axis
  // untouched even when the new timeframe's history lands in a later
  // (stale-refetch) load. Cleared on the first data load after the switch.
  const carriedTfRef = useRef(false);
  const latestLiveCandleRef = useRef<typeof liveCandle | undefined>(undefined);
  // Authoritative server candle timestamp, normalised to unix MILLISECONDS —
  // used to ignore ticks that pre-date the latest server CandleUpdate (those can
  // pollute H/L after a WS flush delivers a buffered tick *after* its
  // corresponding aggregated candle). Stored in ms so the tick guard compares
  // like-for-like regardless of whether the server emits seconds or ms.
  const liveCandleTsRef = useRef<number>(0);
  // Last known volume — needed to keep the volume bar coloured during tick
  // smoothing without overwriting the value with 0.
  const legendVolRef = useRef<number | null>(null);
  // F5: true while a timeframe switch's history is in flight — the old
  // bars stay visible and a small spinner shows. Cleared when the new
  // history lands (data effect) or after 35 s if the fetch fails.
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyLoadingTimerRef = useRef<number | undefined>(undefined);

  // Bundle the refs/config the real-time helpers need. Memoised so the live
  // effects can depend on `makeRtCtx` directly — it changes identity exactly when
  // colors / timeframe / symbol / queryClient change, so re-run timing matches
  // listing those values individually (refs and setLegend are stable).
  const makeRtCtx = useCallback(
    (series: ISeriesApi<"Candlestick">): RtCtx => ({
      series,
      volume: volumeSeriesRef.current,
      lastCandle: lastCandleRef,
      previousClose: previousCloseRef,
      colorByPreviousClose: chartPrefs.colorByPreviousClose,
      sessionOffset: sessionOffsetRef,
      sessionOpenByDay: sessionOpenByDayRef,
      sessionRule: sessionRuleRef,
      liveCandleTs: liveCandleTsRef,
      legendVol: legendVolRef,
      volumeLabel: volumeLabelRef,
      gapAt: lastGapRefetchAtRef,
      bidLine: bidLineRef,
      askLine: askLineRef,
      midLine: midLineRef,
      colors,
      volumeSettings,
      timeframe,
      symbol: selectedSymbol,
      // F5: snapshot at ctx-build time — the live effects build a fresh
      // ctx on every tick/candle, so this is current when it matters.
      displayedLoadKey: lastLoadKeyRef.current,
      qc: queryClient,
      setLegend: setLegendCoalesced,
    }),
    [colors, volumeSettings, timeframe, selectedSymbol, queryClient, chartPrefs.colorByPreviousClose, setLegendCoalesced],
  );

  // Keep the session rule current for live multi-day bucketing: the
  // symbol spec first (symbolInfo), the countdown sessions as fallback —
  // the same source session breaks use, so a tick and the breaks agree
  // on where a session starts. Runs whenever either source resolves.
  useEffect(() => {
    sessionRuleRef.current = ruleForSessionSpec(
      {
        session: symbolInfo?.session ?? countdownSessions?.session ?? undefined,
        timezone: symbolInfo?.sessionTimezone ?? countdownSessions?.timezone ?? undefined,
      },
      symbolInfo?.category ?? countdownCategory,
    );
  }, [symbolInfo, countdownSessions, countdownCategory]);

  // Keep latest live candle in a ref (avoids stale closure in setData effect)
  useEffect(() => {
    latestLiveCandleRef.current = liveCandle;
  }, [liveCandle]);

  // F5: a timeframe switch keeps the chart (a symbol switch rebuilds it).
  // TradingView never blanks on an interval change — the old timeframe's
  // bars stay visible with a loading indicator until the new history
  // lands. The old setData([]) clear doubled as the stale-merge guard:
  // with the series emptied, lastCandleRef was null and no live price
  // could merge into it. That guard now lives in the merge functions
  // themselves (applyServerCandle / applyTick gate on the displayed load
  // key), so the clear — and the ref nulling and legend reset — go away.
  // Declared before the data effect so the indicator state is set before
  // already-cached bars land in the same commit.
  const shownTimeframeRef = useRef(timeframe);
  // Bughunt #4: the query for the new timeframe must actually be seen
  // fetching before the backstop below may clear the chip, so a switch
  // never clears it in the commit before its fetch starts.
  const sawHistoryFetchingRef = useRef(false);
  useEffect(() => {
    if (shownTimeframeRef.current === timeframe) return;
    shownTimeframeRef.current = timeframe;
    sawHistoryFetchingRef.current = false;
    setHistoryLoading(true);
    // If the fetch fails the indicator must not stick: the relay gives
    // up after HISTORY_TIMEOUT_MS (30 s), so clear just past it.
    // eslint-disable-next-line react-hooks/immutability
    historyLoadingTimerRef.current = window.setTimeout(() => setHistoryLoading(false), 35_000);
    return () => window.clearTimeout(historyLoadingTimerRef.current);
  }, [timeframe]);

  // Bughunt #4 (6 Dec 2026): the data effect below early-returns when
  // chartData is empty, so a fast failure or an empty history left the
  // "Loading …" chip up until the 35 s fallback. Clear it as soon as
  // the current timeframe's query has settled with an error or no new
  // data. The data effect still clears it first whenever bars land.
  useEffect(() => {
    if (historyQueryLoading) { sawHistoryFetchingRef.current = true; return; }
    if (!historyLoading || !sawHistoryFetchingRef.current) return;
    if (historyError || chartData.length === 0) {
      window.clearTimeout(historyLoadingTimerRef.current);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clearing the chip IS this effect's job: the chip is render state driven by the query's settlement, which only an effect can observe; the sibling data effect clears the same chip the same way when bars land.
      setHistoryLoading(false);
    }
  }, [historyLoading, historyQueryLoading, historyError, chartData.length]);

  // Update candle data from server (historical fetch / periodic sync)
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series || chartData.length === 0) return;
    const ctx = makeRtCtx(series);
    const loadKey = `${selectedSymbol}:${timeframe}`;
    // The default range fit runs only for a new symbol (or the first load):
    // TradingView carries the price scale across timeframe changes, so an
    // interval switch for the same symbol leaves the axis untouched.
    const isNewSymbol = lastSymbolRef.current !== selectedSymbol;
    const isNewTimeframe = lastLoadKeyRef.current !== loadKey;
    const followRight = showsLatest(chartRef.current, series.data().length);
    // Replay follow is stricter than "newest bar on screen": it needs the
    // view anchored at the right edge (see replayFollowsAtEdge). Computed
    // here, before the data sync, like followRight — the range is measured
    // against the series the view was set for.
    const replayAnchored = replayFollowsAtEdge(
      chartRef.current?.timeScale().getVisibleLogicalRange() ?? null,
      series.data().length,
      rightMarginRef.current,
    );

    const priorRange = !isNewSymbol && !isNewTimeframe && !followRight ? chartRef.current?.timeScale().getVisibleRange() : null;
    const seriesResult = syncSeries(series, ctx.colorByPreviousClose
      ? chartData.map((bar, index) => colorCandle(bar, chartData[index - 1]?.close, ctx.colors.candles))
      : chartData);
    if (volumeSeriesRef.current) syncSeries(volumeSeriesRef.current, volumeData);
    // A-031: the line/area plot series and the MA series sync from the same
    // bars. The line points carry each bar's histogram colour and a
    // whitespace point where a bar has no volume, so "Line with breaks"
    // actually breaks; the MA breaks on missing volume the same way.
    const volByTime = new Map(volumeData.map((d) => [d.time as number, d]));
    const volumeBars = chartData.map((c) => {
      const v = volByTime.get(c.time as number);
      return { time: c.time, volume: v?.value ?? null, color: v?.color };
    });
    const volumeLineData = volumeLinePoints(volumeBars);
    if (volumeLineSeriesRef.current) syncSeries(volumeLineSeriesRef.current, volumeLineData);
    if (volumeAreaSeriesRef.current) syncSeries(volumeAreaSeriesRef.current, volumeLineData);
    if (volumeMaLineSeriesRef.current) syncSeries(volumeMaLineSeriesRef.current, volumeMaPoints(volumeBars, volumeSettings.maLength));
    if (volumeMaAreaSeriesRef.current) syncSeries(volumeMaAreaSeriesRef.current, volumeMaAreaPoints(volumeBars, volumeSettings.maLength));
    // The axis volume label shows N/A while the newest bar has no volume.
    volumeLabelRef.current?.setEmpty(lastVolume == null);
    if (futureSeriesRef.current) syncSeries(futureSeriesRef.current,
      futureBarTimes(chartData.map((c) => c.time as number), timeframe, FUTURE_BARS).map((t) => ({ time: t as Time })),
    );
    if (seriesResult === "reset" && priorRange && chartRef.current) chartRef.current.timeScale().setVisibleRange(priorRange);
    sessionOffsetRef.current = sessionOpenOffset(chartData.map((c) => ({ time: chartClockFor(series).from(c.time as number) })));
    sessionOpenByDayRef.current = sessionOpenOffsets(chartData.map((c) => ({ time: chartClockFor(series).from(c.time as number) })));
    // These two refs are bookkeeping for the lightweight-charts instance — the
    // external system this effect synchronises — not render state. The React
    // Compiler rule cannot tell the difference, and restructuring the real-time
    // sync around it would buy nothing but risk.
    // eslint-disable-next-line react-hooks/immutability
    lastCandleRef.current = chartData[chartData.length - 1] ?? null;
    previousCloseRef.current = chartData[chartData.length - 2]?.close;
    setLegend(legendFromSeries(chartData, lastVolume));
    // The last bar is the live bar until a server candle or tick says
    // otherwise — the leave-the-crosshair restore reads this volume.
    // eslint-disable-next-line react-hooks/immutability
    legendVolRef.current = lastVolume;

    const buffered = latestLiveCandleRef.current;
    if (!isNewSymbol && isReplaying) {
      // Replay reveals bars by replacing the data. Follow only while the
      // view is anchored at the right edge: a manual pan moves the newest
      // bar away from the edge and disengages the follow, so the dragged
      // view survives the next tick. The live tick path's shift preserves
      // the dragged offset while the newest bar stays on screen, so no
      // re-anchor is needed here. The old test — newest bar anywhere on
      // screen — re-anchored to the right edge on every tick and the user's
      // drag snapped straight back.
      if (replayAnchored) scrollToLatest(chartRef.current, chartData.length, rightMarginRef.current);
      // F5: the replay-truncated series for the new timeframe landed.
      window.clearTimeout(historyLoadingTimerRef.current);
      setHistoryLoading(false);
      return;
    }
    if (!isNewSymbol) {
      // Periodic refetch — preserve viewport, re-apply latest live data.
      reapplyLive(buffered, ctx);
      if (isNewTimeframe) {
        // Timeframe switch for the same symbol: TradingView carries the
        // price scale across timeframe changes, so there is deliberately
        // no re-fit here — the axis (and the time-scale zoom) stays
        // exactly as it was. Only merge the buffered live candle, land
        // on the latest bars if the new history is shorter than the old
        // view, and schedule a stale refetch as a fresh load would.
        replayBufferedLive(buffered, chartData, ctx);
        const carried = carriedVisibleRange(
          chartRef.current?.timeScale().getVisibleLogicalRange() ?? null,
          chartData.length,
          rightMarginRef.current,
        );
        if (carried) chartRef.current?.timeScale().setVisibleLogicalRange(carried);
        // Refit an automatic range to the newly visible bars; retain an
        // explicitly panned or zoomed price range.
        const fitted = fittedRangeRef.current;
        if (!priceOverrideRef.current || (fitted && priceOverrideRef.current.min === fitted.min && priceOverrideRef.current.max === fitted.max)) {
          applyDefaultRangeRef.current?.(carried);
        }
        // Phase 6 issue 4: the new timeframe's history may land in a later
        // load (stale refetch) — that load must not re-fit the price scale.
        carriedTfRef.current = true;
        lastLoadKeyRef.current = loadKey;
        // F5: the new timeframe's history landed — old bars are replaced.
        window.clearTimeout(historyLoadingTimerRef.current);
        setHistoryLoading(false);
        return scheduleStaleRefetch(chartData, ctx);
      }
      // Deep history landed after the first paint (400 bars -> the deep
      // limit), or the layout settled to its final width: the first-paint
      // fit was computed from a different view — the chart had not
      // reached its final width yet, so initialView's fit covered a
      // different bar count than the final view — and the time view has
      // since changed without the price window following it, so the
      // candles sit small and off-centre in the pane (and a plain Reset
      // then lands on a different, denser axis than the fresh load).
      // Re-fit once, but only while the view still follows the latest
      // bar and the override is still the default fit (a pan/wheel/
      // dbl-click replaces it, and then the range is the user's). A
      // periodic refetch grows the series by at most a bar, so the
      // >50-bar growth below only ever fires for the deep load, never
      // for a live update. Layout-only changes must never reset the time view.
      const fitted = fittedRangeRef.current;
      // Phase 6 issue 4: never re-fit right after a timeframe switch — the
      // axis carries. Cleared here so a later genuine deep load can re-fit.
      const carriedTf = carriedTfRef.current;
      carriedTfRef.current = false;
      // Use the pre-update viewport; a horizontal pan must not be undone by deep history.
      if (shouldRefitPaneHistory(followRight, carriedTf, chartData.length, fitted, priceOverrideRef.current)) {
        const range = initialView(chartRef.current, chartData.length, rightMarginRef.current);
        applyDefaultRangeRef.current?.(range);
      }
      return;
    }

    // Pass the range initialView just set explicitly: reading the time
    // scale back in the same tick still reports the pre-load range (the
    // full series), so a fresh load fitted the price to ALL loaded bars
    // (~400, step 1000 on BTCUSD, 20 labels) while Reset fitted the
    // visible ~240 (step ~400, 30 labels) — the same bug v15 fixed for
    // Reset. Both now fit the visible bars, like real TradingView.
    let range = initialView(chartRef.current, chartData.length, rightMarginRef.current);
    if(initialPaneRange && chartRef.current){
      const from=chartClockFor(series).to(initialPaneRange.from),to=chartClockFor(series).to(initialPaneRange.to);
      const start=chartData.findIndex(bar=>Number(bar.time)>=from);
      let end=chartData.findIndex(bar=>Number(bar.time)>=to);
      if(end<0)end=chartData.length-1;
      if(start>=0&&end>start&&Number(chartData[0]?.time)<=to){
        range={from:start,to:end};
        chartRef.current.timeScale().setVisibleLogicalRange(range);
      }
    }
    // TradingView's default price-scale zoom: fit the visible bars (21-label floor) for the new chart.
    applyDefaultRangeRef.current?.(range);
    lastLoadKeyRef.current = loadKey;
    lastSymbolRef.current = selectedSymbol;
    // eslint-disable-next-line react-hooks/immutability
    liveCandleTsRef.current = 0;
    replayBufferedLive(buffered, chartData, ctx);
    // F5: a symbol switch also resolves any pending switch indicator.
    window.clearTimeout(historyLoadingTimerRef.current);
    setHistoryLoading(false);
    return scheduleStaleRefetch(chartData, ctx);
  }, [chartData, volumeData, lastVolume, selectedSymbol, timeframe, makeRtCtx, isReplaying, initialPaneRange, volumeSettings]);

  // ── Real-time candle updates ──────────────────────────

  // Primary: server-aggregated CandleUpdate events (OHLCV from candle aggregator).
  // No client-side throttle — the WS layer already batches at ~50ms; throttling
  // again here just adds latency without reducing render work (lightweight-charts
  // batches DOM writes internally and series.update is O(1)). The guard below
  // skips painting until history exists so a live WS candle can't render alone.
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series || !liveCandle || !lastCandleRef.current) return;
    applyServerCandle(liveCandle, makeRtCtx(series));
  }, [liveCandle, makeRtCtx]);

  // Secondary: tick-based smoothing between server CandleUpdate pulses.
  // Server CandleUpdate is authoritative — when it arrives next it will
  // overwrite this tick-merged bar via series.update.
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series || !tick) return;
    applyTick(tick, makeRtCtx(series));
  }, [tick, makeRtCtx]);

  // ── Line-cross price alerts (client-side, in-session) ──────────
  // Fire a toast + beep when the live mid price crosses an alert-enabled
  // horizontal line or trendline. Drawings are read from a ref so this runs
  // only on tick changes.
  const alertMidRef = useRef<number | null>(null);
  const alertFiredRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    alertMidRef.current = null;
    alertFiredRef.current.clear();
  }, [selectedSymbol, isReplaying,paneActive]);
  useEffect(() => {
    if (!paneActive || !tick || isReplaying || !Number.isFinite(tick.bid) || !Number.isFinite(tick.ask) || tick.bid <= 0 || tick.ask < tick.bid) return;
    const mid = (tick.bid + tick.ask) / 2;
    const prev = alertMidRef.current;
    alertMidRef.current = mid;
    if (prev === null) return;
    const nowSec = Math.floor(tick.timestamp / 1000);
    const crossed = detectCrossings(drawingsRef.current, prev, mid, nowSec, alertFiredRef.current);
    for (const d of crossed) {
      // Record the firing in the central persistence layer (Supabase
      // `alerts` when signed in, local cache otherwise) — the alert
      // definition is keyed by drawing id, so repeated crossings of the
      // same line bump one row instead of creating duplicates.
      recordAlertFired(d.id, selectedSymbol, mid, nowSec);
      if (chartPrefs.showAlertToasts) {
        toast.info(
          "Price alert",
          d.alertMessage ?? `${selectedSymbol} crossed your ${d.type} @ ${mid.toFixed(pipDigits)}`,
        );
      }
      if (chartPrefs.playAlertSound) playAlertBeep();
    }
  }, [tick, selectedSymbol, pipDigits, isReplaying, chartPrefs.showAlertToasts, chartPrefs.playAlertSound,paneActive]);

  // ── Staleness watchdog ────────────────────────────────────────
  // Guards against the case where CandleUpdates stop arriving entirely
  // (data-provider disconnect, aggregator restart). Both the live-candle and
  // tick effects only run when their props change, so this interval is the
  // only recovery path when neither prop is updating.
  useEffect(() => {
    // Replay shows a historical slice — its last bar is hours or days old by
    // design, so the staleness check would fire a refetch loop. Skip it.
    if (isReplaying) return;
    const intervalSec = (timeframeMs(timeframe) || 60_000) / 1000;
    const id = setInterval(() => {
      if (!lastCandleRef.current) return;
      const staleSec = Date.now() / 1000 - clockRef.current.from(lastCandleRef.current.time as number);
      if (staleSec < intervalSec * 2) return;
      requestGapRefetch(lastGapRefetchAtRef, queryClient, selectedSymbol, timeframe);
    }, 30_000);
    return () => clearInterval(id);
  }, [selectedSymbol, timeframe, queryClient, isReplaying]);

  // ── Chart plugin overlays ──────────────────────────────────
  // Re-runs when active plugins change or the chart is recreated (isDark /
  // symbol / timeframe), so primitives are always attached to the live series.
  // The session-breaks prefs are deps too — changing the Session breaks
  // section rebuilds the plugin live. "session-breaks" reaches activePlugins
  // only via the sessionBreaks pref (terminal context synthesises it).
  const symbolCategory = symbolInfo?.category;
  // The resolved record is the session source — but it may never arrive
  // (a resolve that timed out at startup left symbolInfo undefined and
  // breaks silently fell back to UTC midnight). Fall back to the spec the
  // app already fetches for the countdown (`useSymbolSessions`, same
  // relay /symbol, no extra fetch): symbolInfo still wins when present.
  const symbolSession = symbolInfo?.session ?? countdownSessions?.session ?? null;
  const symbolSessionTimezone = symbolInfo?.sessionTimezone ?? countdownSessions?.timezone ?? null;
  useEffect(() => {
    if (!candleSeriesRef.current) return;
    const series = candleSeriesRef.current;
    detachPlugins(series, chartPluginsRef.current);
    chartPluginsRef.current = [];
    attachPlugins(
      series,
      activePlugins,
      {
        isDark,
        timeframe,
        symbolCategory,
        symbolSession,
        symbolSessionTimezone,
        sessionBreaksDaily: chartPrefs.sessionBreaks && !sessionBreaksHidden,
        sessionBreaksWeekly: chartPrefs.sessionBreaksWeekly && !sessionBreaksHidden,
        sessionBreaksFuture: chartPrefs.sessionBreaksFuture,
        sessionBreaksOpacity: chartPrefs.sessionBreaksOpacity,
        sessionBreaksColor: chartPrefs.sessionBreaksColor,
        sessionBreaksLineWidth: chartPrefs.sessionBreaksLineWidth,
        sessionBreaksLineStyle: chartPrefs.sessionBreaksLineStyle,
        sessionBreaksWeeklyColor: chartPrefs.sessionBreaksWeeklyColor,
        sessionBreaksWeeklyLineWidth: chartPrefs.sessionBreaksWeeklyLineWidth,
        sessionBreaksWeeklyLineStyle: chartPrefs.sessionBreaksWeeklyLineStyle,
      },
      chartPluginsRef.current,
    );
  }, [activePlugins, isDark, selectedSymbol, timeframe, symbolCategory, symbolSession, symbolSessionTimezone, chartEpoch, sessionBreaksHidden, chartPrefs.sessionBreaks, chartPrefs.sessionBreaksWeekly, chartPrefs.sessionBreaksFuture, chartPrefs.sessionBreaksOpacity, chartPrefs.sessionBreaksColor, chartPrefs.sessionBreaksLineWidth, chartPrefs.sessionBreaksLineStyle, chartPrefs.sessionBreaksWeeklyColor, chartPrefs.sessionBreaksWeeklyLineWidth, chartPrefs.sessionBreaksWeeklyLineStyle]);

  // ── Live bid/ask price tracking lines ──────────────────────
  // applyBidAskLines moves the existing price lines in-place (applyOptions) or
  // creates them — remove+create would force two full chart redraws per tick.
  // The Scales-and-lines price lines (previous-day close, today's high/low)
  // are drawn the same way, from the loaded bars.
  const prevDayCloseLineRef = useRef<IPriceLine | null>(null);
  const dayHighLineRef = useRef<IPriceLine | null>(null);
  const dayLowLineRef = useRef<IPriceLine | null>(null);
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;
    applyBidAskLines(
      tick,
      {
        // Settings → Scales and lines → Bid and ask: the checkbox
        // (showBidAsk, off by default) is the control. It used to be gated
        // on bidAskMode ("Hidden" / "Line"), which the old build had
        // defaulted to "Line" and persisted — so the lines stayed on with no
        // visible switch. showBidLine / showAskLine have no UI and no longer
        // gate it either.
        showBidLine: chartPrefs.showBidAsk,
        showAskLine: chartPrefs.showBidAsk,
        lineWidth: Number(chartPrefs.bidAskLineWidth) || 2,
        lineStyle: toGridLineStyle(chartPrefs.bidAskLineStyle),
      },
      makeRtCtx(series),
    );
  }, [tick, chartPrefs.showBidAsk, chartPrefs.bidAskLineWidth, chartPrefs.bidAskLineStyle, makeRtCtx]);

  // Previous-day close and today's high/low lines (Settings → Scales and
  // lines). "Value" shows the axis label only, "Line" the line only,
  // "Value, line" both; "Hidden" removes the line.
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;
    const labelMode = (mode: string) => ({
      axisLabelVisible: mode === "Value" || mode === "Value, line",
      lineVisible: mode === "Value, line" || mode === "Line",
    });
    const pdc = chartPrefs.prevDayCloseMode;
    upsertPriceLine(prevDayCloseLineRef, series, pdc !== "Hidden" && dayLevels != null, {
      price: dayLevels?.prevDayClose ?? 0,
      color: chartPrefs.colorPrevDayClose || getThemeToken("--text-muted", "#B3B3B3"),
      // Settings → Scales and lines → Previous day close: the line picker
      // (width/style) used to be ignored — the line was always 1px dashed.
      lineWidth: Math.max(1, Math.min(4, Number(chartPrefs.prevDayCloseLineWidth) || 1)) as LineWidth,
      lineStyle: toGridLineStyle(chartPrefs.prevDayCloseLineStyle),
      title: "PDC",
      ...labelMode(pdc),
    });
    const hl = chartPrefs.highLowMode;
    upsertPriceLine(dayHighLineRef, series, hl !== "Hidden" && dayLevels != null, {
      price: dayLevels?.dayHigh ?? 0,
      color: chartPrefs.colorHighLowUp || getThemeToken("--market-bull", "#86D09A"),
      // Settings → Scales and lines → High and low: same — wire the picker.
      lineWidth: Math.max(1, Math.min(4, Number(chartPrefs.highLowLineWidth) || 1)) as LineWidth,
      lineStyle: toGridLineStyle(chartPrefs.highLowLineStyle),
      title: "H",
      ...labelMode(hl),
    });
    upsertPriceLine(dayLowLineRef, series, hl !== "Hidden" && dayLevels != null, {
      price: dayLevels?.dayLow ?? 0,
      color: chartPrefs.colorHighLowDown || getThemeToken("--market-bear", "#F4A0A8"),
      lineWidth: Math.max(1, Math.min(4, Number(chartPrefs.highLowLineWidth) || 1)) as LineWidth,
      lineStyle: toGridLineStyle(chartPrefs.highLowLineStyle),
      title: "L",
      ...labelMode(hl),
    });
  }, [
    dayLevels,
    chartPrefs.prevDayCloseMode,
    chartPrefs.colorPrevDayClose,
    chartPrefs.prevDayCloseLineWidth,
    chartPrefs.prevDayCloseLineStyle,
    chartPrefs.highLowMode,
    chartPrefs.colorHighLowUp,
    chartPrefs.colorHighLowDown,
    chartPrefs.highLowLineWidth,
    chartPrefs.highLowLineStyle,
    chartEpoch,
  ]);

  // Draft exits affect the ticket, not any submitted order or position.
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series || !draftExits || isReplaying) return;
    const map = draftLinesRef.current;
    const add = (field: SlTpField, raw: string | null) => {
      if (raw == null || raw.trim() === "") return;
      const price = Number(raw);
      if (!Number.isFinite(price) || price <= 0) return;
      const line = createPriceLineSafe(series, {price, color:field === "takeProfit" ? colors.tpLine : colors.slLine, lineWidth:2,lineStyle:LineStyle.Dashed,axisLabelVisible:true,title:field === "takeProfit" ? "Draft TP" : "Draft SL"});
      if (!line) return;
      map.set(field,{line,price,positionId:DRAFT_POSITION_ID,field,side:"LONG",entryPrice:price,quantity:0});
    };
    add("takeProfit", draftExits.takeProfit); add("stopLoss", draftExits.stopLoss);
    return () => { for (const entry of map.values()) {try {series.removePriceLine(entry.line);} catch { /* series removed */ }} map.clear(); };
  },[draftExits,colors.tpLine,colors.slLine,chartEpoch,isReplaying]);

  // ── Position/order overlays ────────────────────────────────
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;
    const lines = priceLineRef.current;
    clearPriceLines(series, lines);
    priceLineRef.current = [];
    slTpLinesRef.current.clear();
    // Settings → Trading → Appearance → "Positions and orders" used to be
    // ignored — the overlay only read overlayPositionsOnChart. Both must
    // be on for positions/orders to draw.
    if (!chartPrefs.overlayPositionsOnChart || !chartPrefs.showPositionsAndOrders) return;

    const opts: OverlayOpts = {
      symbol: selectedSymbol,
      colors,
      contractSize: symbolInfo?.contractSize || 100000,
    };
    for (const pos of positions) {
      addPositionOverlay(series, pos, opts, priceLineRef.current, slTpLinesRef.current);
    }
    for (const ord of orders) {
      addOrderOverlay(series, ord, selectedSymbol, colors.orderLine, priceLineRef.current);
    }
  }, [
    positions,
    orders,
    selectedSymbol,
    chartEpoch,
    symbolInfo,
    colors,
    chartPrefs.overlayPositionsOnChart,
    chartPrefs.showPositionsAndOrders,
  ]);

  const editedIndicator = indicatorEditor?.kind === "indicator"
    ? indicators.find(({ type }) => type === indicatorEditor.type)
    : undefined;
  const editedConfig = INDICATOR_REGISTRY.find(({ type }) => type === editedIndicator?.type);

  return (
    <div className="relative w-full h-full">
      {/* OHLCV Legend Overlay */}
      <ChartLegendHeader
        selectedSymbol={selectedSymbol}
        description={symbolInfo?.displayName}
        symbolCategory={symbolInfo?.category}
        isReplaying={isReplaying}
        replayPrice={isReplaying ? replayMarkPrice ?? chartData[chartData.length - 1]?.close : undefined}
        tradingConnected={tradingConnected}
        onMarketOrder={onMarketOrder}
        timeframe={timeframe}
        legend={legend}
        tick={tick}
        pipDigits={displayDigits}
        prefs={chartPrefs}
        prevDayClose={dayLevels?.prevDayClose ?? null}
        availableWidth={legendWidth}
        {...legendRowVisibility(chartPrefs, indicators)}
      >
        <ChartLegendRows
          chartPrefs={chartPrefs}
          legend={legend}
          volumeHidden={volumeHidden}
          sessionBreaksHidden={sessionBreaksHidden}
          indicators={indicators}
          onUpdateIndicator={onUpdateIndicator}
          onRemoveIndicator={onRemoveIndicator}
          setVolumeHidden={setVolumeHidden}
          setSessionBreaksHidden={setSessionBreaksHidden}
          setIndicatorEditor={setIndicatorEditor}
          setSettingsInitialSection={setSettingsInitialSection}
          setShowChartSettings={setShowChartSettings}
        />
      </ChartLegendHeader>

      {/* Sync diagnostics (Phase 4) — per-table sync state, outbox, Realtime,
          conflicts, and the migration summary. Opens the diagnostics panel. */}
      <button
        type="button"
        onClick={() => {setShowMigration(false);setShowSync(v=>!v);}}
        aria-label="Sync diagnostics"
        aria-expanded={showSync}
        className="nexus-chart-sync-overlay absolute top-1.5 right-[104px] z-10 text-[10px] text-muted-foreground hover:text-foreground"
        title="Sync diagnostics — per-table sync state, outbox, conflicts"
      >
        Sync
      </button>
      {showMigration && (
        <PanelBoundary fallback={null}>
          <MigrationPanel onClose={() => setShowMigration(false)} />
        </PanelBoundary>
      )}
      {showSync && (
        <PanelBoundary fallback={null}>
          <SyncDiagnosticsPanel onClose={() => setShowSync(false)} symbol={selectedSymbol} drawings={drawings} />
        </PanelBoundary>
      )}

      {indicatorEditor?.kind === "volume" && chartPrefs.showVolume && (
        <VolumeIndicatorSettings open onClose={() => setIndicatorEditor(null)} />
      )}
      {editedIndicator && editedConfig && (
        <ChartIndicatorSettings
          key={editedIndicator.type}
          label={editedConfig.label}
          values={{ ...editedConfig.defaultParams, ...editedIndicator.settings.params }}
          onSave={(params) => onUpdateIndicator(editedIndicator.type, { params })}
          onClose={() => setIndicatorEditor(null)}
        />
      )}

      {/* Drag-to-edit tooltip */}
      {dragPrice && (
        <div
          className="absolute left-1/2 -translate-x-1/2 z-20 pointer-events-none"
          style={{ top: dragPrice.y - 32 }}
        >
          <div
            className={cn(
              "px-2 py-1 rounded text-[11px] font-mono font-bold shadow-lg border",
              dragPrice.field === "TP"
                ? "bg-[color-mix(in_srgb,var(--market-bull)_20%,transparent)] text-[var(--market-bull)] border-[color-mix(in_srgb,var(--market-bull)_40%,transparent)]"
                : "bg-[color-mix(in_srgb,var(--market-bear)_20%,transparent)] text-[var(--market-bear)] border-[color-mix(in_srgb,var(--market-bear)_40%,transparent)]",
            )}
          >
            {dragPrice.field} → {dragPrice.price.toFixed(pipDigits)}
            <span
              className={dragPrice.pnlUsd >= 0 ? "ml-1.5 text-[var(--market-bull)]" : "ml-1.5 text-[var(--market-bear)]"}
            >
              {dragPrice.pnlUsd >= 0 ? "+" : ""}${dragPrice.pnlUsd.toFixed(2)}
            </span>
          </div>
        </div>
      )}

      {/* Selected-drawing floating toolbar / settings dialog — A-039:
        the toolbar also shows for the hovered drawing while nothing is
        selected (TradingView). Opening settings from the hover toolbar
        selects the drawing first, so the dialog stays mounted on it
        once the hover is gone. */}
      <DrawingOverlays
        drawing={toolbarDrawing}
        drawings={toolbarDrawings}
        anchorBounds={toolbarBounds}
        savedPosition={toolbarPosition}
        onPositionChange={(pos: ToolbarPosition) => updateChartPreferences({ drawingToolbarPosition: serializeToolbarPosition(pos) })}
        showSettings={showDrawingSettings}
        settingsInitialTab={multiSettingsTab}
        settingsTabRequest={settingsTabRequest}
        currentTf={timeframe}
        tickSize={symbolInfo?.tickSize}
        barIndexOf={barIndexOf}
        barTimeAt={barTimeAt}
        onUpdate={(d) => onUpdateDrawing?.(d)}
        onUpdateMany={(ds) => onUpdateDrawingsRef.current?.(ds)}
        onClone={handleCloneDrawing}
        onCloneMany={handleCloneDrawing}
        onRemove={() => toolbarDrawing && onRemoveDrawing?.(toolbarDrawing.id)}
        onRemoveMany={(ids) => onRemoveDrawingsRef.current?.(ids)}
        onOpenSettings={() => { setSettingsTabRequest(null); if (!selectedDrawing && hoveredDrawing) drawingManagerRef.current?.setSelection([hoveredDrawing.id]); setMultiSettingsTab("style"); setShowDrawingSettings(true); }}
        onOpenVisibilitySettings={() => { setSettingsTabRequest(null); if (!selectedDrawing && hoveredDrawing) drawingManagerRef.current?.setSelection([hoveredDrawing.id]); setMultiSettingsTab("visibility"); setShowDrawingSettings(true); }}
        onCloseSettings={() => { setSettingsTabRequest(null); setShowDrawingSettings(false); }}
        onPreview={(d) => {
          // Live preview only: swap the draft into the manager's local
          // copy so the chart renders it; nothing is persisted, and
          // null restores the committed drawings. (Ok commits via
          // onUpdateDrawing, which re-syncs through visibleDrawings.)
          const mgr = drawingManagerRef.current;
          if (!mgr) return;
          mgr.setDrawings(d ? drawingsRef.current.map((x) => (x.id === d.id ? d : x)).filter(x => !x.hidden && isDrawingVisibleOn(x, timeframe)) : drawingsRef.current);
        }}
        onPreviewMany={(ds) => {
          // Live preview only, for the whole multi-selection draft.
          const mgr = drawingManagerRef.current;
          if (!mgr) return;
          mgr.setDrawings(ds ? drawingsRef.current.map((x) => ds.find((y) => y.id === x.id) ?? x).filter(x => !x.hidden && isDrawingVisibleOn(x, timeframe)) : drawingsRef.current);
        }}
      />

      {contextMenu && selectedDrawing && (
        <PanelBoundary fallback={null}><DrawingContextMenu
          drawing={selectedDrawing}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          onSettings={() => setShowDrawingSettings(true)}
          onDuplicate={handleCloneDrawing}
          onReorder={(dir) => handleReorderDrawing(selectedDrawing, dir)}
          onToggleLock={() =>
            onUpdateDrawing?.({ ...selectedDrawing, locked: !selectedDrawing.locked })
          }
          onToggleAlert={selectedDrawing.alertEnabled ? () => onUpdateDrawing?.({ ...selectedDrawing, alertEnabled: false }) : undefined}
          onRemove={() => onRemoveDrawing?.(selectedDrawing.id)}
        /></PanelBoundary>
      )}

      {/* Object tree: toggle button + panel listing every drawing on the symbol */}

      {/* News overlay (popup, config dialog, button) */}
      <NewsOverlay
        newsConfig={newsConfig}
        setNewsConfig={setNewsConfig}
        showNewsConfigDialog={showNewsConfigDialog}
        setShowNewsConfigDialog={setShowNewsConfigDialog}
        newsPopup={newsPopup}
        setNewsPopup={setNewsPopup}
        isDark={isDark}
        pipDigits={pipDigits}
        containerRef={containerRef}
      />

      {/* Chart-wide right-click menu (TradingView-style) */}
      {chartMenu && (
        <PanelBoundary fallback={null}><ChartContextMenu
          x={chartMenu.x}
          y={chartMenu.y}
          price={chartMenu.price}
          pipDigits={pipDigits}
          symbol={selectedSymbol}
          tick={tick}
          drawingsCount={drawings.length}
          lockedDrawingsCount={drawings.filter(d=>d.locked).length}
          indicatorsCount={indicators.length}
          canPaste={chartMenu.canPaste}
          onPaste={() => drawingManagerRef.current?.paste()}
          onClose={() => setChartMenu(null)}
          onResetView={handleResetView}
          onCopyPrice={handleCopyPrice}
          onAddAlert={onAddAlert}
          onQuickOrder={onQuickOrder}
          onRemoveAllDrawings={onClearDrawings}
          onClearIndicators={onClearIndicators}
          onOpenSettings={() => setShowChartSettings(true)}
        /></PanelBoundary>
      )}

      {showChartSettings && <PanelBoundary fallback={null}><ChartSettingsDialog
        open={showChartSettings}
        onClose={() => {
          setShowChartSettings(false);
          setSettingsInitialSection(undefined);
        }}
        prefs={chartPrefs}
        isDark={isDark}
        activePlugins={activePlugins}
        onTogglePlugin={onTogglePlugin}
        onRecordPrefsChange={onRecordPrefsChange}
        onOpenNewsConfig={() => setShowNewsConfigDialog(true)}
        hasAccount={!!accountId}
        initialSection={settingsInitialSection}
      /></PanelBoundary>}

      {/* Chart container — cursor is managed imperatively by DrawingToolsManager.
          Focusable (but not in the tab order) so the chart can hold keyboard
          focus: clicking the chart focuses it, and the Change interval dialog
          hands focus back here after confirming. */}
      <div
        ref={containerRef}
        tabIndex={-1}
        aria-label="Chart"
        data-chart-engine="full"
        data-drawing-count={visibleDrawings.length}
        data-chart-epoch={chartEpoch}
        className="w-full h-full outline-none"
        onMouseDown={() => containerRef.current?.focus()}
        onContextMenu={handleChartContextMenu}
        onDoubleClick={handleCandleDoubleClick}
      />

      {/* F5: a timeframe switch keeps the old bars visible — this small
          spinner is the only sign the new history is on its way, like
          TradingView's interval-change spinner. No overlay, no dim, and
          pointer-events-none so it never blocks the chart. */}
      {historyLoading && (
        <div
          role="status"
          aria-label={`Loading ${timeframe} history`}
          className="pointer-events-none absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-dialog)] px-3 py-1 text-xs text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
        >
          <span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--text-muted)] border-t-transparent" />
          Loading {timeframe}…
        </div>
      )}

      {/* TradingView's time-scale settings gear: a hexagon outline with a
          circular centre, at the far right of the time axis (15x13px,
          vertically centred in the 27px strip, ~21px left of the
          chart/watchlist divider). Opens Settings at Scales and lines. */}
      <button
        type="button"
        aria-label="Time scale settings"
        title="Time scale settings"
        onClick={() => {
          setSettingsInitialSection("scales");
          setShowChartSettings(true);
        }}
        className="absolute right-[14px] bottom-[7px] z-10 flex h-[15px] w-[15px] items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
      >
        <svg width="15" height="13" viewBox="0 0 15 13" fill="none" aria-hidden="true">
          <path d="M7.5 1 13 4v5l-5.5 3L2 9V4l5.5-3Z" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="7.5" cy="6.5" r="2.2" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      </button>
      {textEdit && drawings.find((d) => d.id === textEdit.id) && (
        <PanelBoundary fallback={null}><InlineTextEditor
          key={`${textEdit.id}:${textEdit.cell?.join(",") ?? ""}`}
          drawing={drawings.find((d) => d.id === textEdit.id)!}
          cell={textEdit.cell}
          onChange={(d) => onUpdateDrawing?.(d)}
          onRepaint={() => drawingManagerRef.current?.setDrawings(drawingsRef.current)}
          onDoubleClick={() => {
            // Same as the manager's onRequestSettings: a double-click is a
            // settings gesture even on the text area. The editor's textarea
            // stole the second click, so this is the only path that opens
            // settings from the label.
            setTextEdit(null);
            setSelectedDrawingIds([textEdit.id]);
            setShowDrawingSettings(true);
          }}
          onClose={() => {
            setTextEdit(null);
          }}
        /></PanelBoundary>
      )}

      {replayPicking && pickX != null && <ReplayPickOverlay x={pickX} />}
    </div>
  );
}

// ── Local helper: Build chart data (candles + volume) ────────

type CandleRow = CandlestickData<Time> & { volume: number | null };

// Treat values below 1e12 as seconds, at/above as milliseconds.
function secOrMsToMs(v: number): number {
  return v < 1_000_000_000_000 ? v * 1000 : v;
}

// Normalise a raw candle's timestamp (seconds, ms, or ISO string) to unix seconds.
function candleTimeSec(c: Candle): number {
  let tMs = NaN;
  if (typeof c.time === "number" && c.time > 0) tMs = secOrMsToMs(c.time);
  else if (typeof c.timestamp === "number" && c.timestamp > 0) tMs = secOrMsToMs(c.timestamp);
  else if (typeof c.timestamp === "string") tMs = Date.parse(c.timestamp);
  return Number.isNaN(tMs) ? NaN : Math.floor(tMs / 1000);
}

function toCandleRow(c: Candle,clock:ChartClock): CandleRow {
  return {
    time: clock.to(candleTimeSec(c)) as Time,
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
    // A missing volume stays missing (null) — never 0.
    volume: typeof c.volume === "number" && Number.isFinite(c.volume) && c.volume >= 0 ? c.volume : null,
  };
}

// Keep the last row for each timestamp (input must be time-sorted ascending).
function dedupeByTime(sorted: CandleRow[]): CandleRow[] {
  const out: CandleRow[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]!;
    const next = sorted[i + 1];
    if (!next || (cur.time as number) !== (next.time as number)) out.push(cur);
  }
  return out;
}

function useChartData(
  candles: Candle[],
  volume: VolumeSettings,
  clock: ChartClock,
  hour12: boolean,
  dateFormat: string,
  showDayOfWeek: boolean,
) {
  return useMemo(() => {
    // Intraday bars are drawn in the viewer's timezone (see chart-time.ts),
    // or the timezone picked in Symbol settings; the axis labels follow the
    // Scales settings (12/24-hour clock, date format, weekday).
    setAxisTimeOptions({ hour12, dateFormat, showDayOfWeek });
    const sorted = candles
      .map(c=>toCandleRow(c,clock))
      .filter((c) => !Number.isNaN(c.time as number) && (c.time as number) > 0)
      .sort((a, b) => (a.time as number) - (b.time as number));
    const deduped = dedupeByTime(sorted);

    const chartData: CandlestickData<Time>[] = deduped.map(({ volume: _v, ...rest }) => rest);
    // Bars with no volume get no histogram bar at all — a zero-height bar
    // would still feed a "0" into the axis label. The newest bar's volume
    // (null when missing) drives the legend and the label's empty state.
    const volumeData: HistogramData<Time>[] = deduped
      .map((c, i) => ({ c, prevClose: i > 0 ? deduped[i - 1]!.close : undefined }))
      .filter(({ c }) => c.volume != null)
      .map(({ c, prevClose }) => ({
        time: c.time,
        value: c.volume!,
        // A-031: TV's Volume colours — Growing #26a69a / Falling #ef5350
        // at 50% by default, by the bar's own close vs open (or the
        // previous bar's close when "Color based on previous close" is on).
        color: volumeBarColor(c.close, c.open, prevClose, volume),
      }));
    const lastVolume = deduped.length > 0 ? deduped[deduped.length - 1]!.volume : null;

    return { chartData, volumeData, lastVolume };
  }, [candles, volume, clock, hour12, dateFormat, showDayOfWeek]);
}
