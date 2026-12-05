import { useEffect, useState } from "react";
import type { CursorMode, MagnetMode } from "../pages/trading/constants.ts";
import { isTimeframe } from "../market/timeframes.ts";
import { useAuthStore } from "../services/store.tsx";
import { dispatchSyncStatus } from "../services/supabase.ts";
import { toast } from "../services/toast.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import { CHART_PREFS_UPDATED_EVENT, makeBlobPatchTracker } from "../lib/syncedPrefs.ts";
import { workspaceKey, workspaceScope } from "../services/workspace-scope.ts";

export { CHART_PREFS_UPDATED_EVENT };
import { jsonContentEqual } from "../lib/drawing-equals.ts";
import { parseDetailSections, type DetailSectionVisibility } from "../pages/chart/detailSections.ts";
import { parseVolumeVisibility } from "../pages/trading/volume-settings.ts";
import {
  getEffectiveTraderPrefs,
  getTraderPrefsStorageKey,
  readTraderPrefs as readScopedTraderPrefs,
  setMemoryTraderPrefs,
  writeTraderPrefs as writeScopedTraderPrefs,
} from "./useTraderPreferences.ts";

export interface ChartPreferences {
  /** Serialized per-tool defaults and templates, synced with the account. */
  drawingDefaults: string;
  drawingTemplates: string;
  /** Ordered tool and chart-style favourites, scoped to the workspace owner. */
  favoriteDrawingTools: string[];
  favoriteChartStyles: string[];
  showBidLine: boolean;
  showAskLine: boolean;
  overlayPositionsOnChart: boolean;
  /** Snap drawing anchors to nearby candle O/H/L/C values. */
  drawingMagnet: boolean;
  /** Magnet mode: off / weak (snap near) / strong (always snap to OHLC). */
  magnetMode: MagnetMode;
  /** The cursor tool (Cross / Dot / Arrow / Demonstration), kept like TradingView's. */
  cursorMode: CursorMode;
  /** Keep the drawing tool armed after each placement. */
  stayInDrawingMode: boolean;
  /** Plugin IDs that are currently active (persisted across page loads). */
  activePlugins: string[];
  // ── Intervals (Phase 4: synced via the global prefs row) ──
  /** Intervals added with "Add custom interval…" (was `tv_custom_intervals`). */
  customIntervals: string[];
  /** Intervals pinned to the toolbar (was `opencharts_pinned_intervals`). */
  pinnedIntervals: string[];
  // ── Appearance (Chart Settings dialog) ──
  /** Hex override for up candles; empty string = theme default. */
  candleUpColor: string;
  /** Hex override for down candles; empty string = theme default. */
  candleDownColor: string;
  candleBorderUpColor: string;
  candleBorderDownColor: string;
  candleWickUpColor: string;
  candleWickDownColor: string;
  showCandleBody: boolean;
  colorByPreviousClose: boolean;
  // ── Chart type ──────────────────────────────────────────────────────────
  // The active series type (Candles, Line, Bars, Area, Baseline, Hollow
  // candles, Heikin Ashi). The TopToolbar writes it; ChartPanel reads it to
  // swap the visible series; the Symbol tab shows the LINE section for Line.
  chartType: string;
  // Line-chart options (Settings > Symbol, LINE section, live on real TV).
  linePriceSource: string; // Open | High | Low | Close
  lineStyle: string; // Solid | Gradient
  lineColor: string; // "" = black (the real TradingView default)
  lineWidth: string; // "1".."4"
  pricePrecision: string;
  /** IANA timezone for the chart ("", i.e. the viewer's zone, is TradingView's default). */
  chartTimezone: string;
  /** "12-hours" (Prtha's preset) or "24-hours", for the time-axis labels. */
  timeHoursFormat: string;
  /** "29 Sep '97" | "29 Sep 1997" | "1997-09-29", for the time-axis labels. */
  dateFormat: string;
  /** Show the weekday ("Mon") on time-axis labels. */
  showDayOfWeek: boolean;
  /** Status-line indicator legend: show the indicator title. */
  showIndicatorTitles: boolean;
  /** Status-line indicator legend: show the indicator inputs (parameters). */
  showIndicatorInputs: boolean;
  /** Status-line indicator legend: show the indicator values (parameters). */
  showIndicatorValues: boolean;
  /** Status-line indicator legend: shaded background behind each row. */
  showIndicatorBackground: boolean;
  // ── Color overrides (Chart Settings → Colors; empty = theme default) ──
  colorBackground: string;
  colorGrid: string;
  colorScaleText: string;
  colorCrosshair: string;
  colorToolActive: string;
  /** Theme-colour preset id (Settings → Canvas → Theme color); "" = theme default. */
  themeColor: string;
  colorBidLine: string;
  colorAskLine: string;
  colorPositionLong: string;
  colorPositionShort: string;
  colorOrderLine: string;
  colorTpLine: string;
  colorSlLine: string;
  // ── Chart templates ──
  /** Name of the template the chart currently tracks ("" = none). */
  activeChartTemplate: string;
  /** Auto-save settings changes back to the active template. */
  chartTemplateAutosave: boolean;
  showWicks: boolean;
  showCandleBorders: boolean;
  showVolume: boolean;
  /** Volume indicator settings (A-031, live-TV capture). Number fields are
   * stored as strings, like every other numeric pref. */
  volumeMaLength: string;
  volumeColorPrevClose: boolean;
  volumeGrowingColor: string;
  volumeGrowingOpacity: string;
  volumeGrowingWidth: string;
  volumeGrowingStyle: string;
  volumePlotStyle: string;
  volumeFallingColor: string;
  volumeFallingOpacity: string;
  volumeFallingWidth: string;
  volumeFallingStyle: string;
  volumeMaEnabled: boolean;
  volumeMaColor: string;
  volumeMaOpacity: string;
  volumeMaWidth: string;
  volumeMaStyle: string;
  volumePrecision: string;
  volumeLabelsOnPriceScale: boolean;
  volumeInputsInStatusLine: boolean;
  volumeHeight: string;
  volumeVisibility: string;
  showGrid: boolean;
  showVerticalGrid: boolean;
  showHorizontalGrid: boolean;
  showAxisBorders: boolean;
  scaleFontSize: string;
  topMargin: string;
  bottomMargin: string;
  rightMargin: string;
  showWatermark: boolean;
  showCountdown: boolean;
  showOhlcLegend: boolean;
  showSymbolTitle: boolean;
  showSymbolLogo: boolean;
  showMarketStatus: boolean;
  showQuoteButtons: boolean;
  showBarChange: boolean;
  showLegendVolume: boolean;
  /** Status line: show the change since the previous day's close. */
  showLastDayChange: boolean;
  /** Status line Title dropdown: "Name" | "Ticker" | "Description". */
  titleMode: string;
  /** Status line Indicators → Background slider (0–100 opacity). */
  indicatorBackgroundOpacity: string;
  alignPriceLabels: boolean;
  showAlertToasts: boolean;
  playAlertSound: boolean;
  // ── Scales and lines (TradingView Settings → Scales and lines) ──
  /** Price scale: "Always visible" | "Visible on mouse over" | "Hidden". */
  currencyUnitVisibility: string;
  /** Scale modes (A and L): "Always visible" | "Visible on mouse over" | "Hidden". */
  scaleModesVisibility: string;
  /** Lock the price-to-bar ratio to the value below. */
  lockPriceToBarRatio: boolean;
  /** Price units per bar when the ratio is locked (e.g. "0.000299"). */
  priceToBarRatio: string;
  /** Scales placement: "Auto" | "Left" | "Right". */
  scalesPlacement: string;
  /** Show the + button on the price scale. */
  showPlusButton: boolean;
  /** Symbol price label: "Hidden" | "Value" | "Value, line" | "Line". */
  symbolPriceLabelMode: string;
  /** Symbol price label scale: "Value according to scale" | "Value". */
  symbolPriceLabelScale: string;
  /** Colour for the Symbol price label (empty = theme default). */
  colorSymbolLabel: string;
  /** Previous day close line: "Hidden" | "Value" | "Value, line" | "Line". */
  prevDayCloseMode: string;
  /** Colour for the previous-day-close line (empty = theme default). */
  colorPrevDayClose: string;
  /** Indicators and financials price label: "Hidden" | "Value" | "Value, line". */
  indicatorsPriceLabelMode: string;
  /** High and low lines: "Hidden" | "Value" | "Value, line" | "Line". */
  highLowMode: string;
  /** High line colour (empty = #6fc7b4). */
  colorHighLowUp: string;
  /** Low line colour (empty = #f2a3ae). */
  colorHighLowDown: string;
  /** Bid and ask lines + axis labels: the on/off switch (Settings → Scales
   * and lines). Off by default — the old Hidden/Line combobox is gone, so a
   * stale stored bidAskMode can never turn them on. */
  showBidAsk: boolean;
  // ── Canvas (TradingView Settings → Canvas) ──
  /** Chart background style: "Solid" | "Gradient". */
  backgroundStyle: string;
  /** Watermark colour (empty = theme default). */
  colorWatermark: string;
  /** Watermark content: "Ticker, Interval" | "Ticker" | "Hidden". */
  watermarkMode: string;
  /** Center watermark font size in CSS pixels. */
  watermarkFontSize: string;
  /** Scale lines (axis border) colour (empty = theme default). */
  colorScaleLines: string;
  /** Cursor menu: show the values tooltip on a long press (touch). */
  showLongPressValuesTooltip: boolean;
  // ── Trading (TradingView Settings → Trading) ──
  /** Trading → General: show buy/sell buttons on the chart. */
  tradingBuySellButtons: boolean;
  oneClickTrading: boolean;
  executionSound: boolean;
  /** Execution sound name: "Alarm Clock" | "Beep-beep" | … */
  executionSoundName: string;
  /** Execution sound volume (0–100). */
  executionSoundVolume: string;
  showOnlyRejectionNotifications: boolean;
  /** Trading → Appearance: show positions and orders. */
  showPositionsAndOrders: boolean;
  reversePositionButton: boolean;
  /** Trading controls: "Visible on mouse over" | "Always visible". */
  tradingControlsVisibility: string;
  projectOrderForMarketOrders: boolean;
  profitLossValue: boolean;
  /** Profit and loss value rows: show the value for positions / brackets. */
  showProfitLossPositions: boolean;
  showProfitLossBrackets: boolean;
  /** Profit and loss value units: "Money" | "Ticks" | "%". */
  positionsMode: string;
  bracketsMode: string;
  executionMarks: boolean;
  executionLabels: boolean;
  extendedPriceLines: boolean;
  /** Order and position alignment: "Left" | "Center" | "Right". */
  orderPositionAlignment: string;
  /** Last Trading row: show trades in chart snapshots. */
  snapshotTrades: boolean;
  // ── Alerts (TradingView Settings → Alerts) ──
  showAlertLines: boolean;
  /** Alert line colour (empty = theme default). */
  alertLineColor: string;
  onlyActiveAlerts: boolean;
  /** Alert volume checkbox (enables the volume slider). */
  alertVolumeEnabled: boolean;
  /** Alert volume (0–100). */
  alertVolume: string;
  autoHideToasts: boolean;
  // ── Events (TradingView Settings → Events) ──
  showIdeas: boolean;
  /** Ideas filter: "All ideas" | "Ideas of followed users" | "My ideas only". */
  ideasMode: string;
  sessionBreaks: boolean;
  sessionBreaksColor: string;
  sessionBreaksLineWidth: string;
  sessionBreaksLineStyle: string;
  /** Weekly separators (off by default — TradingView shows daily breaks only). */
  sessionBreaksWeekly: boolean;
  /** Project separators into the empty right margin (on by default). */
  sessionBreaksFuture: boolean;
  /** Line opacity, 0–100 percent. */
  sessionBreaksOpacity: string;
  sessionBreaksWeeklyColor: string;
  sessionBreaksWeeklyLineWidth: string;
  sessionBreaksWeeklyLineStyle: string;
  showEconomicEvents: boolean;
  onlyFutureEvents: boolean;
  eventsBreaks: boolean;
  eventsBreaksColor: string;
  eventsBreaksLineWidth: string;
  eventsBreaksLineStyle: string;
  showLatestNews: boolean;
  newsNotification: boolean;
  // ── Scales and lines, below the fold ──
  /** Save chart left edge position when changing interval. */
  saveLeftEdgePosition: boolean;
  /** Allow extended zoom out. */
  allowExtendedZoomOut: boolean;
  // ── Line thickness / style (TradingView colour pickers) ──
  symbolLabelLineWidth: string;
  symbolLabelLineStyle: string;
  prevDayCloseLineWidth: string;
  prevDayCloseLineStyle: string;
  highLowLineWidth: string;
  highLowLineStyle: string;
  bidAskLineWidth: string;
  bidAskLineStyle: string;
  gridLineWidth: string;
  gridLineStyle: string;
  crosshairLineWidth: string;
  crosshairLineStyle: string;
  // ── Challenge-aware overlays ──
  /** Master switch for rule-derived price lines (daily loss / max DD / target). */
  challengeOverlay: boolean;
  challengeDailyLossLine: boolean;
  challengeMaxDrawdownLine: boolean;
  challengeProfitTargetLine: boolean;
  /**
   * Symbol-detail "..." menu toggles (TradingView's section checkboxes).
   * Only the user's overrides are stored; a missing key reads as
   * TradingView's default for that section. Null = never saved.
   */
  detailSections: DetailSectionVisibility | null;
  /**
   * Details-panel height share of the right sidebar, as a string
   * fraction 0.12–0.85 (like sideWidth). Dragging the watchlist/details
   * divider writes it; the panel reads it back. Default "0.48".
   */
  detailSplit: string;
  /**
   * Floating drawing-toolbar position (A-038): JSON '{"left":n,"top":n}'
   * in pane pixels, written when the owner drags the toolbar by its
   * grip. "" = never dragged — the toolbar anchors to the selected
   * drawing (A-032). Like sideWidth, a layout pref, not a template key.
   */
  drawingToolbarPosition: string;
  /**
   * Per-symbol notes (JSON-encoded map symbol → note text), written by
   * the details card's "Add note" control and shown in the Notes
   * section. Synced like every other chart preference.
   */
  symbolNotes: string;
  // ── Cloud-synced device settings ──────────────────────────────────────
  // Settings that used to live under their own localStorage key and so
  // stayed on one browser. They ride the same chart_preferences row as
  // everything above (the row is a JSON blob — no schema change), so a
  // fresh browser restores them after sign-in. See LEGACY_PREF_FALLBACK
  // below for the one-time adoption of the old per-device keys.
  /** "light" | "dark"; "" = follow the operating system. */
  theme: string;
  /** Backup-servers toggle (Market Monitor / Infrastructure). */
  backupServers: boolean;
  /** Trade execution sound muted. */
  tradeSoundMuted: boolean;
  /** Last charted symbol (a bare /chart/ reopens it). */
  lastSymbol: string;
  /** Right-sidebar page: "watchlist" | "objtree" | "none". */
  sidePage: string;
  /** Right-sidebar width in px (string, like the other numeric prefs). */
  sideWidth: string;
  /** Bottom-panel height in px. */
  bottomHeight: string;
  /** Workspace mode: "analysis" | "focus" | "overview". */
  workspaceMode: string;
  /** Chart-pane layout/symbols/intervals/active/sync, JSON-encoded. */
  chartPanes: string;
  /** Watchlist display prefs (columns, grouping, logos), JSON-encoded. */
  watchlistDisplay: string;
  /** Starred indicators in the Indicators dialog. */
  indicatorFavorites: string[];
  /** Recently used colours in Chart Settings. */
  recentColors: string[];
  /** Custom colours in the colour picker. */
  customColors: string[];
  /** Replay playback speed (bar updates per second). */
  replaySpeed: string;
  /** News-overlay (economic calendar) config, JSON-encoded. */
  newsOverlay: string;
  /** Recent symbols for Symbol Search, JSON-encoded. */
  recentSymbols: string;
  /** One-click trading armed in the terminal. */
  terminalOneClick: boolean;
  /** Active paper-trading account id. */
  activeAccountId: string;
  /** Economic calendar source: TradingView Live (true) or Sim Data. */
  econCalendarLive: boolean;
  /** Icons picker tab: "emojis" | "icons" ("stickers" is not a real tab). */
  iconsTab: string;
  /** Recently picked emojis in the Icons picker. */
  recentEmojis: string[];
  /** Recently picked icons (FontAwesome code points) in the Icons picker. */
  recentIcons: number[];
}

type TraderPrefs = Record<string, string>;

export const DEFAULT_CHART_PREFS: ChartPreferences = {
  drawingDefaults: "{}",
  drawingTemplates: "[]",
  favoriteDrawingTools: [],
  favoriteChartStyles: [],
  // TradingView shows one last-price label, not bid/ask lines.
  showBidLine: false,
  showAskLine: false,
  overlayPositionsOnChart: true,
  drawingMagnet: false,
  magnetMode: "none",
  cursorMode: "cross",
  stayInDrawingMode: false,
  activePlugins: [],
  customIntervals: [],
  pinnedIntervals: ["1m", "3m", "5m", "15m", "45m", "1h", "2h", "4h", "1d", "1w"],
  candleUpColor: "",
  candleDownColor: "",
  candleBorderUpColor: "",
  candleBorderDownColor: "",
  candleWickUpColor: "",
  candleWickDownColor: "",
  showCandleBody: true,
  colorByPreviousClose: false,
  chartType: "Candles",
  linePriceSource: "Close",
  lineStyle: "Solid",
  lineColor: "",
  lineWidth: "1",
  pricePrecision: "",
  // TradingView's Settings screenshot for Prtha: Kolkata is the selected zone.
  chartTimezone: "Asia/Kolkata",
  timeHoursFormat: "12-hours",
  dateFormat: "29 Sep '97",
  showDayOfWeek: false,
  showIndicatorTitles: true,
  showIndicatorInputs: false,
  showIndicatorValues: false,
  showIndicatorBackground: false,
  indicatorBackgroundOpacity: "0",
  colorBackground: "",
  colorGrid: "",
  colorScaleText: "",
  colorCrosshair: "",
  colorToolActive: "",
  themeColor: "",
  colorBidLine: "",
  colorAskLine: "",
  colorPositionLong: "",
  colorPositionShort: "",
  colorOrderLine: "",
  colorTpLine: "",
  colorSlLine: "",
  activeChartTemplate: "",
  chartTemplateAutosave: false,
  showWicks: true,
  showCandleBorders: true,
  showVolume: false,
  // Volume indicator (A-031): TradingView's fresh defaults from the live
  // capture — Growing #6fc7b4 50%, Falling #f2a3ae 50%, MA #6a93f0 off,
  // pane height ~16% of the chart.
  volumeMaLength: "20",
  volumeColorPrevClose: false,
  volumeGrowingColor: "#6fc7b4",
  volumeGrowingOpacity: "50",
  volumeGrowingWidth: "1",
  volumeGrowingStyle: "solid",
  volumePlotStyle: "Columns",
  volumeFallingColor: "#f2a3ae",
  volumeFallingOpacity: "50",
  volumeFallingWidth: "1",
  volumeFallingStyle: "solid",
  volumeMaEnabled: false,
  volumeMaColor: "#6a93f0",
  volumeMaOpacity: "100",
  volumeMaWidth: "1",
  volumeMaStyle: "Line",
  volumePrecision: "Default",
  volumeLabelsOnPriceScale: true,
  volumeInputsInStatusLine: true,
  volumeHeight: "16",
  volumeVisibility: "",
  showGrid: true,
  showVerticalGrid: true,
  showHorizontalGrid: true,
  showAxisBorders: false,
  scaleFontSize: "12",
  // TradingView's scale margins, measured live 26 Nov 2026: 7% empty above
  // the highs, 4% below the lows.
  topMargin: "7",
  bottomMargin: "4",
  rightMargin: "10",
  showWatermark: true,
  // TradingView's "Countdown to bar close" is on by default.
  showCountdown: true,
  // Status line: Prtha's TradingView screenshot has every instrument row
  // unchecked except Indicators → Titles.
  showOhlcLegend: false,
  showSymbolTitle: false,
  showSymbolLogo: false,
  showMarketStatus: false,
  showQuoteButtons: false,
  showBarChange: false,
  showLegendVolume: false,
  showLastDayChange: false,
  titleMode: "Name",
  alignPriceLabels: true,
  showAlertToasts: true,
  playAlertSound: true,
  currencyUnitVisibility: "Always visible",
  scaleModesVisibility: "Visible on mouse over",
  lockPriceToBarRatio: false,
  priceToBarRatio: "0.000299",
  scalesPlacement: "Auto",
  showPlusButton: false,
  symbolPriceLabelMode: "Value, line",
  symbolPriceLabelScale: "Value according to scale",
  colorSymbolLabel: "",
  prevDayCloseMode: "Hidden",
  colorPrevDayClose: "",
  indicatorsPriceLabelMode: "Value",
  highLowMode: "Hidden",
  colorHighLowUp: "",
  colorHighLowDown: "",
  showBidAsk: false,
  backgroundStyle: "Solid",
  colorWatermark: "",
  watermarkMode: "Ticker, Interval",
  watermarkFontSize: "64",
  colorScaleLines: "",
  showLongPressValuesTooltip: true,
  // Trading defaults match Prtha's TradingView screenshots (all unchecked
  // in General; Appearance rows as shown there).
  tradingBuySellButtons: false,
  oneClickTrading: false,
  executionSound: false,
  executionSoundName: "Alarm Clock",
  executionSoundVolume: "50",
  showOnlyRejectionNotifications: false,
  showPositionsAndOrders: true,
  reversePositionButton: true,
  tradingControlsVisibility: "Visible on mouse over",
  projectOrderForMarketOrders: true,
  profitLossValue: true,
  showProfitLossPositions: true,
  showProfitLossBrackets: true,
  positionsMode: "Money",
  bracketsMode: "Money",
  executionMarks: true,
  executionLabels: false,
  extendedPriceLines: true,
  orderPositionAlignment: "Right",
  snapshotTrades: false,
  showAlertLines: false,
  alertLineColor: "",
  onlyActiveAlerts: false,
  alertVolumeEnabled: false,
  alertVolume: "50",
  autoHideToasts: false,
  showIdeas: false,
  ideasMode: "All ideas",
  sessionBreaks: true,
  sessionBreaksColor: "",
  sessionBreaksLineWidth: "1",
  // TradingView's session-break lines render SOLID (decisive live-TV check,
  // 2 Dec 2026: 1px solid black, Settings preview shows a solid line).
  sessionBreaksLineStyle: "solid",
  sessionBreaksWeekly: false,
  sessionBreaksFuture: true,
  sessionBreaksOpacity: "50",
  sessionBreaksWeeklyColor: "",
  sessionBreaksWeeklyLineWidth: "1",
  sessionBreaksWeeklyLineStyle: "solid",
  showEconomicEvents: true,
  onlyFutureEvents: false,
  eventsBreaks: true,
  eventsBreaksColor: "",
  eventsBreaksLineWidth: "1",
  eventsBreaksLineStyle: "dashed",
  showLatestNews: true,
  newsNotification: false,
  saveLeftEdgePosition: false,
  allowExtendedZoomOut: false,
  symbolLabelLineWidth: "1",
  // The last-price line is TradingView's dotted line by default.
  symbolLabelLineStyle: "dotted",
  prevDayCloseLineWidth: "1",
  // The previous-day-close and high/low lines are dashed by default.
  prevDayCloseLineStyle: "dashed",
  highLowLineWidth: "1",
  highLowLineStyle: "dashed",
  // Bid/ask lines are 2px dashed by default.
  bidAskLineWidth: "2",
  bidAskLineStyle: "dashed",
  gridLineWidth: "1",
  gridLineStyle: "solid",
  crosshairLineWidth: "1",
  crosshairLineStyle: "solid",
  challengeOverlay: false,
  challengeDailyLossLine: false,
  challengeMaxDrawdownLine: false,
  challengeProfitTargetLine: false,
  detailSections: null,
  detailSplit: "0.48",
  drawingToolbarPosition: "",
  symbolNotes: "{}",
  theme: "",
  backupServers: false,
  tradeSoundMuted: false,
  lastSymbol: "",
  sidePage: "watchlist",
  sideWidth: "260",
  bottomHeight: "260",
  workspaceMode: "analysis",
  chartPanes: "{}",
  watchlistDisplay: "",
  indicatorFavorites: [],
  recentColors: [],
  customColors: [],
  replaySpeed: "1",
  newsOverlay: "",
  recentSymbols: "[]",
  terminalOneClick: false,
  activeAccountId: "",
  econCalendarLive: true,
  iconsTab: "emojis",
  recentEmojis: [],
  recentIcons: [],
};

/** Boolean preference keys read straight through `toBool` with their default. */
const BOOL_PREF_KEYS = [
  "showBidLine",
  "showAskLine",
  "showBidAsk",
  "overlayPositionsOnChart",
  "drawingMagnet",
  "stayInDrawingMode",
  "showWicks",
  "showCandleBorders",
  "showCandleBody",
  "colorByPreviousClose",
  "showVolume",
  "volumeColorPrevClose",
  "volumeMaEnabled",
  "volumeLabelsOnPriceScale",
  "volumeInputsInStatusLine",
  "showGrid",
  "showAxisBorders",
  "showWatermark",
  "showCountdown",
  "showOhlcLegend",
  "showSymbolTitle",
  "showMarketStatus",
  "showQuoteButtons",
  "showBarChange",
  "showLegendVolume",
  "alignPriceLabels",
  "showAlertToasts",
  "playAlertSound",
  "challengeOverlay",
  "challengeDailyLossLine",
  "challengeMaxDrawdownLine",
  "challengeProfitTargetLine",
  "chartTemplateAutosave",
  "showDayOfWeek",
  "showIndicatorTitles",
  "showIndicatorInputs",
  "showIndicatorValues",
  "showIndicatorBackground",
  "showLastDayChange",
  "lockPriceToBarRatio",
  "showPlusButton",
  "showLongPressValuesTooltip",
  "tradingBuySellButtons",
  "oneClickTrading",
  "executionSound",
  "showOnlyRejectionNotifications",
  "showPositionsAndOrders",
  "reversePositionButton",
  "projectOrderForMarketOrders",
  "profitLossValue",
  "showProfitLossPositions",
  "showProfitLossBrackets",
  "executionMarks",
  "executionLabels",
  "extendedPriceLines",
  "snapshotTrades",
  "showAlertLines",
  "onlyActiveAlerts",
  "alertVolumeEnabled",
  "autoHideToasts",
  "showIdeas",
  "sessionBreaks",
  "sessionBreaksWeekly",
  "sessionBreaksFuture",
  "showEconomicEvents",
  "onlyFutureEvents",
  "eventsBreaks",
  "showLatestNews",
  "newsNotification",
  "saveLeftEdgePosition",
  "allowExtendedZoomOut",
  "backupServers",
  "tradeSoundMuted",
  "terminalOneClick",
  "econCalendarLive",
] as const;

/** String preference keys stored raw (empty string allowed). */
const STRING_PREF_KEYS = [
  "drawingDefaults",
  "drawingTemplates",
  "chartType",
  "linePriceSource",
  "lineStyle",
  "lineColor",
  "lineWidth",
  "candleUpColor",
  "candleDownColor",
  "candleBorderUpColor",
  "candleBorderDownColor",
  "candleWickUpColor",
  "candleWickDownColor",
  "pricePrecision",
  "chartTimezone",
  "timeHoursFormat",
  "dateFormat",
  "colorBackground",
  "colorGrid",
  "colorScaleText",
  "colorCrosshair",
  "colorToolActive",
  "themeColor",
  "colorBidLine",
  "colorAskLine",
  "colorPositionLong",
  "colorPositionShort",
  "colorOrderLine",
  "colorTpLine",
  "colorSlLine",
  "activeChartTemplate",
  "scaleFontSize",
  "topMargin",
  "bottomMargin",
  "rightMargin",
  "volumeMaLength",
  "volumeGrowingColor",
  "volumeGrowingOpacity",
  "volumeGrowingWidth",
  "volumeGrowingStyle",
  "volumePlotStyle",
  "volumeFallingColor",
  "volumeFallingOpacity",
  "volumeFallingWidth",
  "volumeFallingStyle",
  "volumeMaColor",
  "volumeMaOpacity",
  "volumeMaWidth",
  "volumeMaStyle",
  "volumePrecision",
  "volumeHeight",
  "volumeVisibility",
  "indicatorBackgroundOpacity",
  "titleMode",
  "currencyUnitVisibility",
  "scaleModesVisibility",
  "priceToBarRatio",
  "scalesPlacement",
  "symbolPriceLabelMode",
  "symbolPriceLabelScale",
  "colorSymbolLabel",
  "prevDayCloseMode",
  "colorPrevDayClose",
  "indicatorsPriceLabelMode",
  "highLowMode",
  "colorHighLowUp",
  "colorHighLowDown",
  "backgroundStyle",
  "colorWatermark",
  "watermarkMode",
  "watermarkFontSize",
  "colorScaleLines",
  "executionSoundName",
  "executionSoundVolume",
  "tradingControlsVisibility",
  "positionsMode",
  "bracketsMode",
  "orderPositionAlignment",
  "alertVolume",
  "alertLineColor",
  "ideasMode",
  "sessionBreaksColor",
  "sessionBreaksLineWidth",
  "sessionBreaksLineStyle",
  "sessionBreaksOpacity",
  "sessionBreaksWeeklyColor",
  "sessionBreaksWeeklyLineWidth",
  "sessionBreaksWeeklyLineStyle",
  "eventsBreaksColor",
  "eventsBreaksLineWidth",
  "eventsBreaksLineStyle",
  "symbolLabelLineWidth",
  "symbolLabelLineStyle",
  "prevDayCloseLineWidth",
  "prevDayCloseLineStyle",
  "highLowLineWidth",
  "highLowLineStyle",
  "bidAskLineWidth",
  "bidAskLineStyle",
  "gridLineWidth",
  "gridLineStyle",
  "crosshairLineWidth",
  "crosshairLineStyle",
  "theme",
  "lastSymbol",
  "sidePage",
  "sideWidth",
  "bottomHeight",
  "workspaceMode",
  "chartPanes",
  "watchlistDisplay",
  "replaySpeed",
  "detailSplit",
  "drawingToolbarPosition",
  "symbolNotes",
  "newsOverlay",
  "recentSymbols",
  "activeAccountId",
  "iconsTab",
] as const;

/**
 * Preference keys captured in a chart template snapshot — appearance, colors
 * and overlay choices. Deliberately excludes input behavior (magnet, stay-in-
 * drawing-mode) and the template bookkeeping keys themselves.
 */
export const TEMPLATE_PREF_KEYS = [
  "showBidLine",
  "showAskLine",
  "showBidAsk",
  "overlayPositionsOnChart",
  "showWicks",
  "showCandleBorders",
  "showCandleBody",
  "colorByPreviousClose",
  "showVolume",
  "volumeColorPrevClose",
  "volumeMaEnabled",
  // Volume colours: a layout snapshot must carry every chart colour key,
  // or a copy/load silently keeps the old volume colours instead of the
  // source chart's.
  "volumeGrowingColor",
  "volumeFallingColor",
  "volumeMaColor",
  "volumeLabelsOnPriceScale",
  "volumeInputsInStatusLine",
  "showGrid",
  "showVerticalGrid",
  "showHorizontalGrid",
  "showAxisBorders",
  "scaleFontSize",
  "topMargin",
  "bottomMargin",
  "rightMargin",
  "showWatermark",
  "showCountdown",
  "showOhlcLegend",
  "showSymbolTitle",
  "showSymbolLogo",
  "showMarketStatus",
  "showQuoteButtons",
  "showBarChange",
  "showLegendVolume",
  "alignPriceLabels",
  "showAlertToasts",
  "playAlertSound",
  "challengeOverlay",
  "challengeDailyLossLine",
  "challengeMaxDrawdownLine",
  "challengeProfitTargetLine",
  "candleUpColor",
  "candleDownColor",
  "candleBorderUpColor",
  "candleBorderDownColor",
  "candleWickUpColor",
  "candleWickDownColor",
  "pricePrecision",
  "chartTimezone",
  "timeHoursFormat",
  "dateFormat",
  "showDayOfWeek",
  "showIndicatorTitles",
  "showIndicatorInputs",
  "showIndicatorValues",
  "showIndicatorBackground",
  "indicatorBackgroundOpacity",
  "showLastDayChange",
  "titleMode",
  "currencyUnitVisibility",
  "scaleModesVisibility",
  "lockPriceToBarRatio",
  "priceToBarRatio",
  "scalesPlacement",
  "showPlusButton",
  "symbolPriceLabelMode",
  "symbolPriceLabelScale",
  "colorSymbolLabel",
  "prevDayCloseMode",
  "colorPrevDayClose",
  "indicatorsPriceLabelMode",
  "highLowMode",
  "colorHighLowUp",
  "colorHighLowDown",
  "backgroundStyle",
  "colorWatermark",
  "watermarkMode",
  "watermarkFontSize",
  "colorScaleLines",
  "showLongPressValuesTooltip",
  "tradingBuySellButtons",
  "oneClickTrading",
  "executionSound",
  "executionSoundName",
  "executionSoundVolume",
  "showOnlyRejectionNotifications",
  "showPositionsAndOrders",
  "reversePositionButton",
  "tradingControlsVisibility",
  "projectOrderForMarketOrders",
  "profitLossValue",
  "showProfitLossPositions",
  "showProfitLossBrackets",
  "positionsMode",
  "bracketsMode",
  "executionMarks",
  "executionLabels",
  "extendedPriceLines",
  "orderPositionAlignment",
  "snapshotTrades",
  "showAlertLines",
  "alertLineColor",
  "onlyActiveAlerts",
  "alertVolumeEnabled",
  "alertVolume",
  "autoHideToasts",
  "showIdeas",
  "ideasMode",
  "sessionBreaks",
  "sessionBreaksColor",
  "sessionBreaksLineWidth",
  "sessionBreaksLineStyle",
  "sessionBreaksWeekly",
  "sessionBreaksFuture",
  "sessionBreaksOpacity",
  "sessionBreaksWeeklyColor",
  "sessionBreaksWeeklyLineWidth",
  "sessionBreaksWeeklyLineStyle",
  "showEconomicEvents",
  "onlyFutureEvents",
  "eventsBreaks",
  "eventsBreaksColor",
  "eventsBreaksLineWidth",
  "eventsBreaksLineStyle",
  "showLatestNews",
  "newsNotification",
  "saveLeftEdgePosition",
  "allowExtendedZoomOut",
  "symbolLabelLineWidth",
  "symbolLabelLineStyle",
  "prevDayCloseLineWidth",
  "prevDayCloseLineStyle",
  "highLowLineWidth",
  "highLowLineStyle",
  "bidAskLineWidth",
  "bidAskLineStyle",
  "gridLineWidth",
  "gridLineStyle",
  "crosshairLineWidth",
  "crosshairLineStyle",
  "colorBackground",
  "colorGrid",
  "colorScaleText",
  "colorCrosshair",
  // Line-chart colour — same rule as the volume colours above.
  "lineColor",
  "colorToolActive",
  "themeColor",
  "colorBidLine",
  "colorAskLine",
  "colorPositionLong",
  "colorPositionShort",
  "colorOrderLine",
  "colorTpLine",
  "colorSlLine",
] as const;

export type TemplatePrefKey = (typeof TEMPLATE_PREF_KEYS)[number];

export const CHART_NUMBER_LIMITS = {
  // Precision is not a plain number: "" (Default), "integer", "0"–"15" or a
  // fraction ("1/2" … "1/320") — validated by isValidPrecision below.
  scaleFontSize: { min: 8, max: 40 },
  watermarkFontSize: { min: 24, max: 160 },
  topMargin: { min: 0, max: 45 },
  bottomMargin: { min: 0, max: 45 },
  rightMargin: { min: 0, max: 40 },
  indicatorBackgroundOpacity: { min: 0, max: 100 },
  sessionBreaksOpacity: { min: 0, max: 100 },
} as const;

/** TradingView's 20 date formats (Settings → Scales and lines → Time scale). */
export const DATE_FORMAT_OPTIONS = [
  "Q3 '97",
  "Q3 1997",
  "29 Sep '97",
  "Sep '97",
  "Sep 29, 1997",
  "Sep 29 1997",
  "Sep 1997",
  "Sep 29",
  "29 Sep",
  "1997-09-29",
  "97-09-29",
  "97/09/29",
  "1997/09/29",
  "29-09-1997",
  "29-09-97",
  "29/09/97",
  "29/09/1997",
  "09/29/97",
  "09/29/1997",
] as const;

/** Precision values TradingView offers: Default, Integer, 0–15 decimals, fractions. */
export function isValidPrecision(value: string): boolean {
  if (value === "" || value === "integer") return true;
  if (/^(0|[1-9]|1[0-5])$/.test(value)) return true;
  return ["1/2", "1/4", "1/8", "1/16", "1/32", "1/64", "1/128", "1/320"].includes(value);
}

function toMagnetMode(input: string | undefined): MagnetMode | undefined {
  return input === "weak" || input === "strong" || input === "none" ? input : undefined;
}

function readTraderPrefs(): TraderPrefs {
  const userId = useAuthStore.getState().user?.id;
  return readScopedTraderPrefs(userId);
}

function dispatchChartPrefsUpdated(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CHART_PREFS_UPDATED_EVENT));
}

function toBool(input: string | undefined, fallback: boolean): boolean {
  if (input == null) return fallback;
  if (input === "true") return true;
  if (input === "false") return false;
  return fallback;
}

function toStringArray(input: string | undefined, fallback: string[]): string[] {
  if (input == null) return fallback;
  try {
    const parsed = JSON.parse(input);
    return Array.isArray(parsed) ? (parsed as string[]) : fallback;
  } catch {
    return fallback;
  }
}

export const FAVORITE_PREF_KEYS = {
  opencharts_favorite_drawing_tools: "favoriteDrawingTools",
  opencharts_favorite_chart_styles: "favoriteChartStyles",
} as const;
export type FavoriteStorageKey = keyof typeof FAVORITE_PREF_KEYS;
export type FavoritePreferenceKey = (typeof FAVORITE_PREF_KEYS)[FavoriteStorageKey];

function cleanFavorites(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string" && v.length > 0))] : [];
}

export function storedFavorites(key: FavoritePreferenceKey): string[] | undefined {
  const raw = readTraderPrefs()[key];
  return raw === undefined ? undefined : cleanFavorites(toStringArray(raw, []));
}

export function legacyFavorites(key: FavoriteStorageKey): string[] {
  return cleanFavorites(safeStorage.getJSON<unknown>(key, []));
}

/** No implicit migration until the cloud row has been inspected. An explicitly
 * empty cloud or local array is authoritative and must never resurrect stars. */
export function legacyFavoritePatch(remote: Record<string, unknown>): Partial<ChartPreferences> {
  const patch: Partial<ChartPreferences> = {};
  for (const key of Object.keys(FAVORITE_PREF_KEYS) as FavoriteStorageKey[]) {
    const pref = FAVORITE_PREF_KEYS[key];
    if (pref in remote || storedFavorites(pref) !== undefined) continue;
    const values = legacyFavorites(key);
    if (values.length) patch[pref] = values;
  }
  return patch;
}

/** A fresh browser's defaults are not evidence of a competing local edit. */
export function hasStoredPreferenceDifference(local: ChartPreferences, remote: Record<string, unknown>): boolean {
  const stored = readTraderPrefs();
  return Object.keys(remote).some(key => key in stored && key in local &&
    !jsonContentEqual(local[key as keyof ChartPreferences], remote[key]));
}

// ── Legacy per-device keys for the cloud-synced settings ───────────────
// Each setting in the "Cloud-synced device settings" block above used to
// live under its own localStorage key. `legacyPrefRaw` reads that key for
// one-time adoption; for a signed-in owner it returns undefined — the old
// key could belong to whoever used this browser before, so adoption for a
// signed-in owner goes through `legacyCloudSettingsPatch` only, after the
// cloud row has been inspected (mirroring `legacyFavoritePatch`). The one
// exception is `terminalOneClick`, whose legacy key is already
// owner-scoped, so it is safe to read whenever it exists.

function legacyLayoutJson(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(safeStorage.getItem("nexus_workspace_layout_v1") ?? "null");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function jsonString(raw: string | null, validate: (value: unknown) => boolean): string | undefined {
  if (raw === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return validate(parsed) ? raw : undefined;
  } catch {
    return undefined;
  }
}

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === "string");

/** The legacy localStorage key for a cloud-synced setting ("" = none). */
function legacyPrefRaw(key: string, allowSignedIn: boolean): string | undefined {
  if (!allowSignedIn && workspaceScope() !== null && key !== "terminalOneClick") return undefined;
  try {
    switch (key) {
      case "theme": {
        const v = safeStorage.getItem("tv_theme");
        return v === "light" || v === "dark" ? v : undefined;
      }
      case "backupServers": {
        const v = safeStorage.getItem("tvBackupServers");
        return v === "1" ? "true" : v === "0" ? "false" : undefined;
      }
      case "tradeSoundMuted": {
        const v = safeStorage.getItem("tradeSoundMuted");
        return v === "true" || v === "false" ? v : undefined;
      }
      case "lastSymbol": {
        const v = safeStorage.getItem("last_symbol");
        return v ? v : undefined;
      }
      case "sidePage": {
        const v = safeStorage.getItem("tv_side_page");
        return v === "watchlist" || v === "objtree" || v === "none" ? v : undefined;
      }
      case "sideWidth": {
        const layout = legacyLayoutJson().sideWidth;
        if (typeof layout === "number" && Number.isFinite(layout) && layout > 0) return String(Math.round(layout));
        const v = safeStorage.getItem("tv_side_width");
        return v !== null && v !== "" && Number.isFinite(Number(v)) && Number(v) > 0 ? String(Math.round(Number(v))) : undefined;
      }
      case "bottomHeight": {
        const layout = legacyLayoutJson().bottomHeight;
        if (typeof layout === "number" && Number.isFinite(layout) && layout > 0) return String(Math.round(layout));
        const v = safeStorage.getItem("bottomPanelHeight");
        return v !== null && v !== "" && Number.isFinite(Number(v)) && Number(v) > 0 ? String(Math.round(Number(v))) : undefined;
      }
      case "workspaceMode": {
        const mode = legacyLayoutJson().mode;
        if (mode === "analysis" || mode === "focus" || mode === "overview") return mode;
        return safeStorage.getItem("nexus_fx_overview") === "1" ? "overview" : undefined;
      }
      case "chartPanes":
        return jsonString(safeStorage.getItem("axionex_chart_panes_v1"), (v) => !!v && typeof v === "object" && !Array.isArray(v));
      case "watchlistDisplay":
        return jsonString(safeStorage.getItem("tv_watchlist_display_v1"), (v) => !!v && typeof v === "object" && !Array.isArray(v));
      case "indicatorFavorites":
        return jsonString(safeStorage.getItem("opencharts_indicator_favorites"), isStringArray);
      case "recentColors":
        return jsonString(safeStorage.getItem("opencharts_recent_colors"), isStringArray);
      case "customColors":
        return jsonString(safeStorage.getItem("pickerCustomColors"), isStringArray);
      case "replaySpeed": {
        const v = safeStorage.getItem("replay_speed");
        return v !== null && v !== "" && Number.isFinite(Number(v)) ? v : undefined;
      }
      case "newsOverlay":
        return jsonString(safeStorage.getItem("newsOverlayConfig"), (v) => !!v && typeof v === "object" && !Array.isArray(v));
      case "recentSymbols":
        return jsonString(safeStorage.getItem("tvRecentSymbols"), (v) =>
          Array.isArray(v) && v.every((x) => !!x && typeof x === "object" && typeof (x as { key?: unknown }).key === "string" && typeof (x as { id?: unknown }).id === "string"),
        );
      case "terminalOneClick": {
        const v = safeStorage.getItem(workspaceKey("oneClickTrading"));
        return v === "true" || v === "false" ? v : undefined;
      }
      case "activeAccountId": {
        const v = safeStorage.getItem("active_account");
        return v ? v : undefined;
      }
      case "econCalendarLive": {
        const v = safeStorage.getItem("tvEconCalendar");
        return v === "false" ? "false" : v === "true" ? "true" : undefined;
      }
      case "iconsTab": {
        const v = safeStorage.getItem("tv_icons_tab");
        return v === "icons" || v === "emojis" ? v : undefined;
      }
      case "recentEmojis":
        return jsonString(safeStorage.getItem("tv_recent_emojis"), isStringArray);
      case "recentIcons":
        return jsonString(safeStorage.getItem("tv_recent_icons"), (v) =>
          Array.isArray(v) && v.every((n) => typeof n === "number" && Number.isFinite(n)),
        );
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}

const LEGACY_PREF_KEYS = [
  "theme",
  "backupServers",
  "tradeSoundMuted",
  "lastSymbol",
  "sidePage",
  "sideWidth",
  "bottomHeight",
  "workspaceMode",
  "chartPanes",
  "watchlistDisplay",
  "indicatorFavorites",
  "recentColors",
  "customColors",
  "replaySpeed",
  "newsOverlay",
  "recentSymbols",
  "terminalOneClick",
  "activeAccountId",
  "econCalendarLive",
  "iconsTab",
  "recentEmojis",
  "recentIcons",
] as const;

/** Convert a legacy raw string into the ChartPreferences-typed patch value. */
function legacyPatchValue(key: string, raw: string): unknown {
  if (["backupServers", "tradeSoundMuted", "terminalOneClick", "econCalendarLive"].includes(key)) {
    return raw === "true";
  }
  if (key === "recentIcons") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.every((n) => typeof n === "number" && Number.isFinite(n))
        ? parsed
        : undefined;
    } catch {
      return undefined;
    }
  }
  if (["indicatorFavorites", "recentColors", "customColors", "recentEmojis"].includes(key)) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? cleanFavorites(parsed) : undefined;
    } catch {
      return undefined;
    }
  }
  return raw;
}

/**
 * Legacy per-device values for the cloud-synced settings, for adoption on
 * sign-in. Mirrors `legacyFavoritePatch`: only keys neither the cloud row
 * nor the local prefs store yet are adopted — an explicitly empty cloud or
 * local value is authoritative and never resurrects an old device value.
 */
export function legacyCloudSettingsPatch(remote: Record<string, unknown>): Partial<ChartPreferences> {
  const stored = readTraderPrefs();
  const patch: Partial<ChartPreferences> = {};
  for (const key of LEGACY_PREF_KEYS) {
    if (key in remote || key in stored) continue;
    const raw = legacyPrefRaw(key, true);
    if (raw === undefined) continue;
    const value = legacyPatchValue(key, raw);
    if (value !== undefined) (patch as Record<string, unknown>)[key] = value;
  }
  return patch;
}

/** Clamp a stored details-split fraction into [0.12, 0.85]; anything else reads as the default. */
export function parseDetailSplit(value: unknown): string {
  const n = typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0.12 && n <= 0.85 ? String(n) : DEFAULT_CHART_PREFS.detailSplit;
}

const MAX_NOTE_CHARS = 1000;
const MAX_NOTES = 50;

/** Parse the stored per-symbol notes map (JSON object of symbol → text). Invalid input reads as no notes; over-long notes are truncated, non-string values dropped. */
export function parseSymbolNotes(value: unknown): Record<string, string> {
  let parsed: unknown = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof val !== "string" || !key.trim() || !val.trim()) continue;
    out[key] = val.slice(0, MAX_NOTE_CHARS);
    if (Object.keys(out).length >= MAX_NOTES) break;
  }
  return out;
}

export function getChartPreferencesFromStorage(storedInput?: TraderPrefs): ChartPreferences {
  // A-018 live-failures: with no explicit input, read the effective local
  // state — the in-memory copy while a rejected write is unpersisted — so
  // the server preset reaches the chart even when storage rejects writes.
  const prefs: TraderPrefs = { ...(storedInput ?? getEffectiveTraderPrefs()) };
  // A signed-out browser keeps reading its own legacy keys (the guard in
  // legacyPrefRaw); a signed-in owner adopts them only via
  // legacyCloudSettingsPatch, after the cloud row has been inspected.
  for (const key of LEGACY_PREF_KEYS) {
    if (prefs[key] === undefined) {
      const legacy = legacyPrefRaw(key, false);
      if (legacy !== undefined) prefs[key] = legacy;
    }
  }
  const result = { ...DEFAULT_CHART_PREFS };
  for (const key of BOOL_PREF_KEYS) {
    result[key] = toBool(prefs[key], DEFAULT_CHART_PREFS[key]);
  }
  for (const key of STRING_PREF_KEYS) {
    result[key] = prefs[key] ?? DEFAULT_CHART_PREFS[key];
  }
  for (const key of Object.keys(CHART_NUMBER_LIMITS) as (keyof typeof CHART_NUMBER_LIMITS)[]) {
    const { min, max } = CHART_NUMBER_LIMITS[key];
    const raw = result[key];
    const value = Number(raw);
    if (typeof raw !== "string" || !raw.trim() || !Number.isInteger(value) || value < min || value > max) {
      result[key] = DEFAULT_CHART_PREFS[key];
    } else {
      result[key] = String(value);
    }
  }
  result.showVerticalGrid = toBool(prefs.showVerticalGrid, result.showGrid);
  result.showHorizontalGrid = toBool(prefs.showHorizontalGrid, result.showGrid);
  result.showSymbolLogo = toBool(prefs.showSymbolLogo, result.showSymbolTitle);
  result.candleBorderUpColor = prefs.candleBorderUpColor ?? result.candleUpColor;
  result.candleBorderDownColor = prefs.candleBorderDownColor ?? result.candleDownColor;
  result.candleWickUpColor = prefs.candleWickUpColor ?? result.candleUpColor;
  result.candleWickDownColor = prefs.candleWickDownColor ?? result.candleDownColor;
  // Migrate the old boolean magnet flag to the tri-state when unset.
  result.magnetMode =
    toMagnetMode(prefs.magnetMode) ?? (toBool(prefs.drawingMagnet, false) ? "weak" : "none");
  const cursor = prefs.cursorMode;
  result.cursorMode = cursor === "dot" || cursor === "arrow" || cursor === "demonstration" ? cursor : "cross";
  result.timeHoursFormat = result.timeHoursFormat === "24-hours" ? "24-hours" : "12-hours";
  result.dateFormat = (DATE_FORMAT_OPTIONS as readonly string[]).includes(result.dateFormat)
    ? result.dateFormat
    : "29 Sep '97";
  result.pricePrecision = isValidPrecision(result.pricePrecision) ? result.pricePrecision : "";
  result.activePlugins = toStringArray(prefs.activePlugins, DEFAULT_CHART_PREFS.activePlugins);
  result.favoriteDrawingTools = cleanFavorites(toStringArray(prefs.favoriteDrawingTools, []));
  result.favoriteChartStyles = cleanFavorites(toStringArray(prefs.favoriteChartStyles, []));
  // Intervals (Phase 4): stored as JSON arrays in the prefs row, so they
  // sync with everything else. Only valid timeframes survive.
  result.customIntervals = toStringArray(prefs.customIntervals, DEFAULT_CHART_PREFS.customIntervals).filter(isTimeframe);
  result.pinnedIntervals = toStringArray(prefs.pinnedIntervals, DEFAULT_CHART_PREFS.pinnedIntervals).filter(isTimeframe);
  // Symbol-detail toggles: stored as a JSON object in the prefs row;
  // invalid values ignored (null = TradingView defaults).
  result.detailSections = parseDetailSections(prefs.detailSections);
  // Cloud-synced device settings: arrays parse from their JSON strings;
  // the rest were read raw above — validate them here.
  result.indicatorFavorites = cleanFavorites(toStringArray(prefs.indicatorFavorites, []));
  result.recentColors = cleanFavorites(toStringArray(prefs.recentColors, []));
  result.customColors = cleanFavorites(toStringArray(prefs.customColors, []));
  result.recentEmojis = cleanFavorites(toStringArray(prefs.recentEmojis, []));
  result.recentIcons = toStringArray(prefs.recentIcons, []).map(Number).filter((n) => Number.isFinite(n));
  result.iconsTab = prefs.iconsTab === "icons" ? "icons" : "emojis";
  result.theme = prefs.theme === "light" || prefs.theme === "dark" ? prefs.theme : "";
  result.workspaceMode =
    prefs.workspaceMode === "focus" || prefs.workspaceMode === "overview" ? prefs.workspaceMode : "analysis";
  result.sidePage =
    prefs.sidePage === "objtree" || prefs.sidePage === "none" ? prefs.sidePage : "watchlist";
  for (const key of ["sideWidth", "bottomHeight"] as const) {
    const n = Number(result[key]);
    result[key] = Number.isFinite(n) && n > 0 ? String(Math.round(n)) : DEFAULT_CHART_PREFS[key];
  }
  for (const key of ["chartPanes", "newsOverlay", "watchlistDisplay"] as const) {
    try {
      const parsed: unknown = JSON.parse(result[key]);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) result[key] = DEFAULT_CHART_PREFS[key];
    } catch {
      result[key] = DEFAULT_CHART_PREFS[key];
    }
  }
  // Volume visibility rows: any invalid or missing value falls back to the
  // all-checked TV defaults, and the stored value is normalized to JSON.
  result.volumeVisibility = JSON.stringify(parseVolumeVisibility(result.volumeVisibility));
  try {
    if (!Array.isArray(JSON.parse(result.recentSymbols))) result.recentSymbols = DEFAULT_CHART_PREFS.recentSymbols;
  } catch {
    result.recentSymbols = DEFAULT_CHART_PREFS.recentSymbols;
  }
  result.detailSplit = parseDetailSplit(result.detailSplit);
  result.symbolNotes = JSON.stringify(parseSymbolNotes(result.symbolNotes));
  return result;
}

export function updateChartPreferences(patch: Partial<ChartPreferences>): TraderPrefs {
  const stored = readTraderPrefs();
  // A-018 live-failures: build on the effective state — when an earlier
  // write was rejected by storage, the in-memory copy holds the latest
  // values and a fresh write from the stale blob would clobber them.
  const before = getEffectiveTraderPrefs();
  const next: TraderPrefs = { ...before };
  // Materialize older derived colors before a body color changes independently.
  next.candleBorderUpColor ??= next.candleUpColor ?? "";
  next.candleBorderDownColor ??= next.candleDownColor ?? "";
  next.candleWickUpColor ??= next.candleUpColor ?? "";
  next.candleWickDownColor ??= next.candleDownColor ?? "";
  next.showSymbolLogo ??= next.showSymbolTitle ?? "true";
  for (const [key, value] of Object.entries(patch)) {
    if (value == null) continue;
    // Strings store raw; booleans/arrays serialise to "true"/"false"/JSON —
    // the exact formats toBool/toStringArray parse back.
    next[key] = typeof value === "string" ? value : JSON.stringify(value);
  }

  const userId = useAuthStore.getState().user?.id;
  if (!writeScopedTraderPrefs(next, userId)) {
    // A-018 live-failures: storage rejected the write (quota, private
    // mode, blocked site data). The chart must still render the new
    // prefs — keep them in memory and refresh React state from there.
    // The persisted blob stays stale, so the next successful write
    // re-persists the full effective row (see getChartPreferencesFromStorage).
    setMemoryTraderPrefs(next, userId);
    prefsRevision++;
    dispatchSyncStatus("offline", "Chart preferences could not be saved to browser storage");
    toast.warning("Chart settings could not be saved", "Browser storage rejected the change.");
    dispatchChartPrefsUpdated();
    return next;
  }
  // The blob now holds the values — drop the in-memory copy.
  setMemoryTraderPrefs(null, userId);
  // Two-tab repair (see makeBlobPatchTracker): this function must stay
  // synchronous — callers and tests read the result and the blob back in
  // the same tick — so the async Web Locks API cannot wrap the
  // read-modify-write. Instead the keys this write actually changed are
  // tracked, and a concurrent tab that clobbers one back to its previous
  // value gets the change re-applied once on top of the new blob.
  const changed: Record<string, string> = {};
  for (const [k, v] of Object.entries(next)) {
    // Compare against the persisted blob (not the effective state): the
    // tracker repairs disk clobbers, and the in-memory keys are disk
    // changes too while a rejected write is unpersisted.
    if (stored[k] !== v) changed[k] = v;
  }
  if (Object.keys(changed).length > 0) chartPrefsTracker.track(stored, changed);
  prefsRevision++;
  dispatchChartPrefsUpdated();
  return next;
}

// Bumped on every successful persisted write. The settings-preview
// overlay is stamped with the revision it was opened against and drops
// the moment a persisted write moves it, so a concurrent write can never
// leave a stale preview on screen.
let prefsRevision = 0;

// Tracks this tab's recent persisted writes for two-tab lost-update
// repair (see makeBlobPatchTracker in syncedPrefs.ts).
const chartPrefsTracker = makeBlobPatchTracker({
  key: () => getTraderPrefsStorageKey(useAuthStore.getState().user?.id),
  read: () => readTraderPrefs(),
  write: (next) => writeScopedTraderPrefs(next, useAuthStore.getState().user?.id),
  dispatch: () => dispatchChartPrefsUpdated(),
});

// A temporary, account-scoped preview is independent of persistent settings.
let chartPreview: { owner: symbol; storageKey: string; patch: Partial<ChartPreferences>; revision: number } | null = null;

export function previewChartPreferences(owner: symbol, patch: Partial<ChartPreferences>): void {
  const storageKey = getTraderPrefsStorageKey(useAuthStore.getState().user?.id);
  const previous = chartPreview?.owner === owner && chartPreview.storageKey === storageKey ? chartPreview.patch : {};
  chartPreview = { owner, storageKey, patch: { ...previous, ...patch }, revision: prefsRevision };
  dispatchChartPrefsUpdated();
}

export function clearChartPreferencesPreview(owner: symbol): void {
  if (chartPreview?.owner !== owner) return;
  chartPreview = null;
  dispatchChartPrefsUpdated();
}

function getEffectiveChartPreferences(): ChartPreferences {
  const persisted = getChartPreferencesFromStorage();
  // The preview applies only while no persisted write has moved past the
  // revision it was stamped with — a concurrent write drops it instead
  // of letting a stale overlay outlive the settings it previews.
  const preview = chartPreview;
  const previewApplies =
    preview !== null &&
    preview.revision === prefsRevision &&
    preview.storageKey === getTraderPrefsStorageKey(useAuthStore.getState().user?.id);
  return previewApplies ? { ...persisted, ...preview.patch } : persisted;
}

export function useChartPreferences(): ChartPreferences {
  const userId = useAuthStore((s) => s.user?.id);
  const [prefs, setPrefs] = useState<ChartPreferences>(() => getEffectiveChartPreferences());

  useEffect(() => {
    const refresh = () => setPrefs(getEffectiveChartPreferences());
    refresh();
    window.addEventListener("storage", refresh);
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    };
  }, [userId]);

  return prefs;
}
