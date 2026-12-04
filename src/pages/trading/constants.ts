// ── Trading Page Constants ────────────────────────────────────────────────────

import { STANDARD_TIMEFRAMES, timeframeSeconds, type Timeframe } from "../../market/timeframes.ts";
import { resolveChartColors } from "../../lib/theme-tokens.ts";

export type { Timeframe };
export { isTimeframe } from "../../market/timeframes.ts";

/** TradingView's standard interval menu: minutes, hours, then days and up. */
export const TIMEFRAMES = STANDARD_TIMEFRAMES;

export const CHART_COLORS = {
  "dark": {
    "background": "#171717",
    "text": "#F5F5F5",
    "candles": {
      "upColor": "#86D09A",
      "downColor": "#F4A0A8",
      "borderUpColor": "#86D09A",
      "borderDownColor": "#F4A0A8",
      "wickUpColor": "#86D09A",
      "wickDownColor": "#F4A0A8"
    },
    "grid": "rgba(255, 255, 255, 0.09)",
    "crosshair": "#A3A3A3",
    "up": "#86D09A",
    "down": "#F4A0A8",
    "volumeUp": "rgba(134, 208, 154, 0.55)",
    "volumeDown": "rgba(244, 160, 168, 0.55)",
    "bidLine": "#86D09A",
    "askLine": "#F4A0A8",
    "bidLabelBg": "#86D09A",
    "askLabelBg": "#F4A0A8",
    "watermark": "rgba(255, 255, 255, 0.04)",
    "lastPriceUp": "#86D09A",
    "lastPriceDown": "#F4A0A8",
    "orderLine": "#E5E5E5",
    "positionLong": "#86D09A",
    "positionShort": "#F4A0A8",
    "tpLine": "#86D09A",
    "slLine": "#F4A0A8"
  },
  "light": {
    "background": "#F5F5F5",
    "text": "#202020",
    "candles": {
      "upColor": "#24643A",
      "downColor": "#A52C3A",
      "borderUpColor": "#24643A",
      "borderDownColor": "#A52C3A",
      "wickUpColor": "#24643A",
      "wickDownColor": "#A52C3A"
    },
    "grid": "rgba(0, 0, 0, 0.10)",
    "crosshair": "#646464",
    "up": "#24643A",
    "down": "#A52C3A",
    "volumeUp": "rgba(36, 100, 58, 0.50)",
    "volumeDown": "rgba(165, 44, 58, 0.50)",
    "bidLine": "#24643A",
    "askLine": "#A52C3A",
    "bidLabelBg": "#24643A",
    "askLabelBg": "#A52C3A",
    "watermark": "rgba(0, 0, 0, 0.04)",
    "lastPriceUp": "#24643A",
    "lastPriceDown": "#A52C3A",
    "orderLine": "#303030",
    "positionLong": "#24643A",
    "positionShort": "#A52C3A",
    "tpLine": "#24643A",
    "slLine": "#A52C3A"
  }
};

export type ChartColors = (typeof CHART_COLORS)["dark"];

/**
 * Feel Pass: the theme's chart colours, sourced live from the semantic
 * tokens in src/styles/tokens.css (via src/lib/theme-tokens.ts), with the
 * CHART_COLORS literals above as fallbacks when CSS is unavailable.
 * CHART_COLORS itself stays as the fallback snapshot — do not delete it.
 * User chartPrefs overrides are still applied on top by mergeChartColors,
 * so a saved preset always wins over the theme tokens.
 */
export function resolveThemeColors(isDark: boolean): ChartColors {
  return resolveChartColors(isDark);
}

/**
 * Per-user color overrides (Chart Settings → Colors). Empty string = use the
 * theme default. Keys map 1:1 onto `ChartColors` fields via COLOR_OVERRIDE_MAP.
 */
export interface ChartColorOverrides {
  colorBackground: string;
  colorGrid: string;
  colorScaleText: string;
  colorCrosshair: string;
  colorWatermark: string;
  colorBidLine: string;
  colorAskLine: string;
  colorPositionLong: string;
  colorPositionShort: string;
  colorOrderLine: string;
  colorTpLine: string;
  colorSlLine: string;
  candleUpColor: string;
  candleDownColor: string;
  candleBorderUpColor: string;
  candleBorderDownColor: string;
  candleWickUpColor: string;
  candleWickDownColor: string;
  showCandleBody: boolean;
}

const COLOR_OVERRIDE_MAP: ReadonlyArray<[Exclude<keyof ChartColorOverrides, "showCandleBody">, Exclude<keyof ChartColors, "candles">]> = [
  ["colorBackground", "background"],
  ["colorGrid", "grid"],
  ["colorScaleText", "text"],
  ["colorCrosshair", "crosshair"],
  ["colorWatermark", "watermark"],
  ["colorBidLine", "bidLine"],
  ["colorAskLine", "askLine"],
  // The axis-label pills follow the line colour — a colour change recolours
  // both the line and its pill (Settings → Scales and lines → Bid and ask).
  ["colorBidLine", "bidLabelBg"],
  ["colorAskLine", "askLabelBg"],
  ["colorPositionLong", "positionLong"],
  ["colorPositionShort", "positionShort"],
  ["colorOrderLine", "orderLine"],
  ["colorTpLine", "tpLine"],
  ["colorSlLine", "slLine"],
  ["candleUpColor", "up"],
  ["candleDownColor", "down"],
];

/** Theme colors with the user's non-empty overrides applied on top. */
export function mergeChartColors(theme: ChartColors, overrides: ChartColorOverrides): ChartColors {
  const merged = { ...theme };
  for (const [overrideKey, themeKey] of COLOR_OVERRIDE_MAP) {
    const value = overrides[overrideKey];
    if (value) merged[themeKey] = value;
  }
  const { candleUpColor, candleDownColor, showCandleBody } = overrides;
  merged.candles = {
    upColor: showCandleBody ? candleUpColor || theme.candles.upColor : "transparent",
    downColor: showCandleBody ? candleDownColor || theme.candles.downColor : "transparent",
    borderUpColor: overrides.candleBorderUpColor || theme.candles.borderUpColor,
    borderDownColor: overrides.candleBorderDownColor || theme.candles.borderDownColor,
    wickUpColor: overrides.candleWickUpColor || theme.candles.wickUpColor,
    wickDownColor: overrides.candleWickDownColor || theme.candles.wickDownColor,
  };
  return merged;
}

/**
 * Armable tools. Some are placement-only aliases that commit a different stored
 * `type`: "ray"/"extended" store a "trendline" with extend flags;
 * "long-position"/"short-position" store a "position" with `side`; "measure" is
 * a transient gesture that never commits.
 */
/** TradingView's cursor tools (the cursor group's first section). */
export type CursorMode = "cross" | "dot" | "arrow" | "demonstration";

export type DrawingTool =
  | "none"
  | "eraser"
  | "trendline"
  | "horizontal"
  | "fibonacci"
  | "rectangle"
  | "vertical"
  | "ray"
  | "extended"
  | "channel"
  | "text"
  | "fibextension"
  | "ellipse"
  | "arrow"
  | "triangle"
  | "position"
  | "long-position"
  | "short-position"
  | "brush"
  | "xabcd"
  | "cypher"
  | "abcd"
  | "headshoulders"
  | "trianglepattern"
  | "threedrives"
  | "elliottimpulse"
  | "elliottcorrection"
  | "elliotttriangle"
  | "elliottdouble"
  | "elliotttriple"
  | "infoline"
  | "horzray"
  | "crossline"
  | "trendangle"
  | "flatbottom"
  | "disjointchannel"
  | "regression"
  | "pitchfork"
  | "schiffpitchfork"
  | "modschiffpitchfork"
  | "insidepitchfork"
  | "cycliclines"
  | "timecycles"
  | "sineline"
  | "forecast"
  | "barspattern"
  | "ghostfeed"
  | "sector"
  | "anchoredvwap"
  | "frvp"
  | "avp"
  | "pricerange"
  | "daterange"
  | "datepricerange"
  | "arrowmarker"
  | "arrowup"
  | "arrowdown"
  | "rotatedrect"
  | "path"
  | "circle"
  | "polyline"
  | "arc"
  | "curve"
  | "doublecurve"
  | "textnote"
  | "pricenote"
  | "pin"
  | "table"
  | "callout"
  | "comment"
  | "pricelabel"
  | "signpost"
  | "flagmark"
  | "image"
  | "icon"
  | "emoji"
  | "highlighter"
  | "fibextension3"
  | "fibchannel"
  | "fibtimezone"
  | "fibspeedfan"
  | "fibtime"
  | "fibcircles"
  | "fibspiral"
  | "fibarcs"
  | "fibwedge"
  | "pitchfan"
  | "gannbox"
  | "gannfixed"
  | "gannsquare"
  | "gannfan"
  | "measure";

/** Stored drawing kinds (excludes placement-only aliases). */
export type DrawingType = Exclude<
  DrawingTool,
  "none" | "ray" | "extended" | "infoline" | "long-position" | "short-position" | "measure" | "eraser"
>;

export type DrawingLineStyle = "solid" | "dashed" | "dotted";

/** Magnet snapping mode: off, weak (snap within a few px), or strong (always). */
export type MagnetMode = "none" | "weak" | "strong";

/** Per-interval visibility ranges (TradingView's Visibility tab). */
export interface VisibilityRanges {
  ticks?: boolean;
  /** Seconds row enabled (TV default off — the range is shown disabled). */
  secondsOn?: boolean;
  seconds?: [number, number];
  minutesOn?: boolean;
  hoursOn?: boolean;
  daysOn?: boolean;
  weeksOn?: boolean;
  monthsOn?: boolean;
  minutes?: [number, number];
  hours?: [number, number];
  days?: [number, number];
  weeks?: [number, number];
  months?: [number, number];
  ranges?: boolean;
}

/**
 * Drawing tools that genuinely support a text label on TradingView — a
 * settings Text tab plus a label drawn on the chart. Grounded in the live
 * inspection of 27 Nov 2026 (trendline: Text tab only, no inline editing;
 * rectangle: Text tab plus inline "+ Add text") and the reference
 * platform's tool settings for the rest. Ray / extended line store as
 * "trendline", so they are covered by it. Everything else — position
 * tools, fibonacci tools, patterns, gann, measure, brush/path,
 * icons/images — has no free-text label on TradingView and stays
 * unchanged; annotation tools already edit text their own way.
 * Arrow DOES have a Text tab on TradingView (its own help page,
 * "Arrow drawing tool", read 28 Nov 2026): colour, font size, bold /
 * italic, text box, Text alignment dropdowns, AND inline editing on the
 * chart ("You can edit the text of an arrow directly on the chart").
 * Its Text-tab alignment defaults (Top + Center) come from that page's
 * own settings screenshot — flagged for the final live-TV test.
 *
 * Settled 28 Nov 2026 (owner decision, superseding the brief's inline-text
 * ask): real TradingView has NO inline on-chart text editing for
 * trendlines — text lives only in the settings Text tab (confirmed live
 * 27 Nov 2026) — so NEXUS renders no "+ Add text" placeholder for a
 * trendline and never opens the inline editor on one. The rectangle keeps
 * Text tab plus inline "+ Add text"; the arrow has both per its help page.
 */
export const TEXT_TOOLS: ReadonlySet<DrawingType> = new Set([
  "trendline",
  "arrow",
  "horizontal",
  "horzray",
  "vertical",
  "crossline",
  "rectangle",
  "rotatedrect",
  "ellipse",
  "triangle",
  "channel",
  "flatbottom",
  "disjointchannel",
]);

export interface DrawingLine {
  id: string;
  type: DrawingType;
  price: number;
  price2?: number;
  time?: number;
  time2?: number;
  /** Third anchor — parallel-channel offset line. */
  price3?: number;
  time3?: number;
  /**
   * Brush, patterns and waves: every anchor, oldest first (time / price
   * mirror the first, time2 / price2 the last).
   */
  points?: { time: number; price: number }[];
  color: string;
  // v2 style/behavior fields — all optional so v1 drawings load unchanged
  /** Line width in px (default 2). */
  width?: number;
  lineStyle?: DrawingLineStyle;
  /** Locked drawings can be selected but not moved or resized. */
  locked?: boolean;
  /** Signpost: the label's height, percent of the way from the bar to the pane edge (negative: below). */
  signpostPos?: number;
  /** Image: the picture (a data URL) and its size on the chart in CSS px. */
  imageUrl?: string;
  cssWidth?: number;
  cssHeight?: number;
  /** Image: the picture's natural size (resizing keeps its aspect). */
  naturalWidth?: number;
  naturalHeight?: number;
  /** Icon (a Font Awesome code point) / Emoji (the character), its size in px and angle (rad, π/2 upright). */
  icon?: number;
  emoji?: string;
  iconSize?: number;
  angle?: number;
  /** Ghost feed: each leg's generated bars (price offsets), their average high−low and variance (%). */
  ghostBars?: [number, number, number, number][][];
  averageHL?: number;
  variance?: number;
  /** Bars pattern: the copied bars [open, high, low, close], how they draw, mirrored / flipped. */
  pattern?: [number, number, number, number][];
  barsMode?: "bars" | "openclose" | "line" | "lineopen" | "linehigh" | "linelow" | "linehl2";
  mirrored?: boolean;
  flipped?: boolean;
  /** Trend angle: its length on screen (px); its angle is `angle`. */
  distance?: number;
  /** Gann square: the price-per-bar ratio its box keeps. */
  scaleRatio?: number;
  /** Gann box: measure the levels from the second point. */
  reverse?: boolean;
  /** Fib spiral: turn counterclockwise. */
  counterclockwise?: boolean;
  /** Table: cell texts, row by row. */
  cells?: string[][];
  /** Info line: the trend line's stats stay shown, not just while selected. */
  alwaysShowStats?: boolean;
  /** Trendline / rectangle: extend the shape to the pane edges. */
  extendLeft?: boolean;
  extendRight?: boolean;
  /** Rectangle only: draw the horizontal middle line (TV Style tab,
   * default off; its colour/style preset is purple dashed). */
  showMiddleLine?: boolean;
  middleLineColor?: string;
  middleLineWidth?: number;
  middleLineStyle?: DrawingLineStyle;
  /** Rectangle only: fill the background (TV Style tab, default on).
   * Off means border only; the fill colour/opacity are still stored. */
  showBackground?: boolean;
  /** Trendline only: show a marker dot at the line's midpoint (TV Style tab, default off). */
  middlePoint?: boolean;
  /** Label the anchor prices on the price axis (Style tab "Price labels").
   * Trendline: default off. Position: default on, per TV's doc screenshot. */
  showPriceLabels?: boolean;
  /** Hidden drawings stay in the object tree but don't render or hit-test. */
  hidden?: boolean;
  /** Volume profile resolution and percentage of volume used for the value area. */
  profileRows?: number;
  profileValueArea?: number;
  /** Volume mode: TradingView's Volume input — up/down split (default),
   * one total per row, or the delta (up − down) per row. */
  profileVolumeMode?: "upDown" | "total" | "delta";
  /** Row layout: `rows` equal slices (default) or rows of `profileRowSize` price units. */
  profileRowLayout?: "rows" | "ticksPerRow";
  profileRowSize?: number;
  /** Profile width as a fraction of the range width (FRVP default 0.3, AVP 0.96).
   * TradingView's Style tab shows this as "Width (% of the box)". */
  profileWidth?: number;
  profileUpColor?: string;
  profileDownColor?: string;
  /** TradingView's "Value area up / down" colours: rows inside the value
   * area use these; rows outside use the up/down colours. Default to the
   * up/down colours, so a fresh profile looks exactly as before. */
  profileVaUpColor?: string;
  profileVaDownColor?: string;
  profilePocColor?: string;
  profilePocWidth?: number;
  profilePocLineStyle?: DrawingLineStyle;
  profileVahColor?: string;
  profileVahWidth?: number;
  profileVahLineStyle?: DrawingLineStyle;
  profileValColor?: string;
  profileValWidth?: number;
  profileValLineStyle?: DrawingLineStyle;
  profileShowPoc?: boolean;
  profileShowVah?: boolean;
  profileShowVal?: boolean;
  profileShowDevelopingPoc?: boolean;
  profileDevelopingPocColor?: string;
  profileDevelopingPocWidth?: number;
  profileDevelopingPocLineStyle?: DrawingLineStyle;
  profileShowDevelopingVa?: boolean;
  profileDevelopingVaColor?: string;
  profileDevelopingVaWidth?: number;
  profileDevelopingVaLineStyle?: DrawingLineStyle;
  profileShowPriceScaleLabels?: boolean;
  /** Always show the provenance label (default true); previously only on hover/select. */
  profileShowLabels?: boolean;
  profileShowHistogram?: boolean;
  /** TradingView's Style "Values": the per-row volume numbers on the
   * histogram (total / "up, down" / delta, following the Volume mode). */
  profileShowValues?: boolean;
  profileValuesColor?: string;
  /** TradingView's "Placement": which side of the range the histogram
   * anchors to. "left" (default) grows right from the left border. */
  profilePlacement?: "left" | "right";
  /** TradingView's "Histogram Box": background colour + opacity of the
   * profile area. Defaults keep the old look (#37a6ef at 6%). */
  profileBoxColor?: string;
  profileBoxOpacity?: number;
  profileExtendRight?: boolean;
  /** Date/price range stats label font size in px; default 12. */
  rangeLabelFontSize?: number;
  /** Render order — higher draws on top. Defaults to creation order. */
  zIndex?: number;
  /** Timeframe the drawing was created on (used by visibility "tf"). */
  createdTf?: string;
  /** "all" (default) shows on every timeframe; "tf" only on createdTf. */
  visibility?: "all" | "tf";
  // ── Styling depth (Tier 4) ──
  /** Fill colour for shapes / channel / fib bands (defaults to `color`). */
  fillColor?: string;
  /** Fill opacity 0–1 (defaults per drawing kind). */
  fillOpacity?: number;
  /** Arrowheads on line ends (trendline / arrow). */
  arrowStart?: boolean;
  arrowEnd?: boolean;
  /** Text content + size for text/callout drawings and attachable labels. */
  text?: string;
  fontSize?: number;
  /** Bold / italic styling for text drawings. */
  bold?: boolean;
  italic?: boolean;
  /** Optional text-box background (text drawings). */
  /** Colour of a line tool's text label (defaults to the line colour). */
  textColor?: string;
  textBg?: boolean;
  textBgColor?: string;
  /** Optional text-box border (text drawings). */
  textBorder?: boolean;
  textBorderColor?: string;
  /** Label alignment for tools in TEXT_TOOLS (Text tab). */
  textAlignH?: "left" | "center" | "right";
  textAlignV?: "top" | "middle" | "bottom";
  /** Per-interval visibility ranges (Visibility tab). A range [min, max] is
   * the interval counts on which the drawing shows; absent = TV's defaults
   * (visible everywhere). Seconds/ticks/ranges have no chart in this
   * terminal, so they are stored but never hide anything here. */
  visibilityRanges?: VisibilityRanges;
  /** Trend line Δprice / % / bars / angle readout (TradingView default off). */
  showStats?: boolean;
  /** Which trendline stats rows render (all on by default, preserving output).
   * The seven rows are TradingView's Style-tab INFO list, in its order:
   * Price range, Percent change, Change in pips, Bars range, Date/time
   * range, Distance, Angle. The same field is the date-and-price-range
   * tools' 6-row Stats checklist (TV's Info section): price, percent,
   * pips, bars, date/time, volume — no Distance/Angle for range tools.
   * A missing key is ON; a missing object is all-on. */
  statsFields?: { price?: boolean; pct?: boolean; pips?: boolean; bars?: boolean; datetime?: boolean; distance?: boolean; angle?: boolean; volume?: boolean };
  /** Where the trendline stats box sits: "end" (second anchor, TV "Right"),
   * "middle" (TV "Center"), "start" (TV "Left") or "auto" (TV "Auto": the
   * end anchor unless it crowds the right edge, then the start anchor). */
  statsPosition?: "end" | "middle" | "start" | "auto";
  /** Curve / double curve: control points, kept separate from the anchors
   * in `points` (which holds only [a, b]) so time2/price2 mirror anchor b,
   * not a control point. Legacy curves stored controls in points[2..];
   * see migrateCurveDrawing() in validate.ts. */
  controlPoints?: { time: number; price: number }[];
  /** Settings-schema version of this drawing (1 = per-tool schemas). */
  schemaVersion?: number;
  /** Custom fibonacci levels (fractions); defaults applied when absent. */
  fibLevels?: number[];
  /** Ordered editor slots (including disabled levels), independent of render order. */
  fibLevelOrder?: number[];
  fibLevelColors?: Record<string, string>;
  /** Per-level line width / style (F1); absent = the shared Levels line style. */
  fibLevelStyles?: Record<string, { width?: number; lineStyle?: DrawingLineStyle }>;
  /** Per-level opacity 0..1 (TV: color + opacity per level); absent = 1. */
  fibLevelOpacities?: Record<string, number>;
  /** Shared Levels line width / style (TV "Levels line" row); defaults 2 / solid. */
  fibLevelsWidth?: number;
  fibLevelsLineStyle?: DrawingLineStyle;
  /** Level-value display: "values" (0.618) or "percents" (61.8%); default values. */
  fibLevelsMode?: "values" | "percents";
  /** Per-level custom text (TV: click the text field of a level and type). */
  fibLevelTexts?: Record<string, string>;
  /** Custom level text on/off + its position along the level (TV "Text" row). */
  fibShowText?: boolean;
  fibTextSide?: "left" | "center" | "right";
  fibTextVertical?: "top" | "middle" | "bottom";
  /** Background bands on/off (F2); default true (opacity still via fillOpacity). */
  fibShowBackground?: boolean;
  /** Fib level label font size in px (F6); default 12. */
  fibLabelFontSize?: number;
  fibShowConnector?: boolean;
  fibShowLevels?: boolean;
  fibShowPrices?: boolean;
  fibLabelSide?: "left" | "center" | "right";
  fibLabelVertical?: "top" | "middle" | "bottom";
  positionProfitColor?: string;
  positionStopColor?: string;
  /** Per-zone opacity for Long/Short positions — TV's Stop Color and
   * Target Color rows each carry their own opacity. `fillOpacity` is the
   * legacy global value: a saved position carrying it but no per-zone
   * opacity renders identically (fillOpacity is the fallback for both).
   * (Live-TV settings test, 29 Nov 2026.) */
  positionProfitOpacity?: number;
  positionStopOpacity?: number;
  rangeShowBorder?: boolean;
  rangeBorderColor?: string;
  rangeBorderWidth?: number;
  rangeShowBackground?: boolean;
  /** LEGACY (range tools): the pre-checklist toggles. A drawing saved
   * before the 6-row Stats checklist keeps these fields; the checklist
   * (statsFields) wins when present, and these are the fallback when it
   * is absent — rangeShowStats === false turns every row off,
   * rangeShowVolume === false turns the Volume row off. */
  rangeShowVolume?: boolean;
  rangeShowStats?: boolean;
  rangeTextColor?: string;
  rangeLabelColor?: string;
  /** Label rows for the range tools, per TV's help page: "Label (text
   * colour, opacity, font size)" and "Label background (toggle + colour +
   * opacity)". (Live-TV settings test, 29 Nov 2026.) */
  rangeTextOpacity?: number;
  rangeShowLabelBackground?: boolean;
  rangeLabelBackgroundOpacity?: number;
  /** Date-range-only extend (TV's "Extend — Date range": the band spans
   * the full pane height) and Price-range-only extend (TV's "Extend —
   * Price range": the band spans the full pane width). Resolve-time
   * stretching — the stored anchors never move. (Live-TV settings test,
   * 29 Nov 2026.) */
  rangeExtendVertical?: boolean;
  rangeExtendHorizontal?: boolean;
  // ── Position tool (long/short risk-reward) ──
  side?: "long" | "short";
  /** Stop-loss price (position tool). */
  stopPrice?: number;
  /** Take-profit price (position tool). */
  targetPrice?: number;
  /** % of the account risked (TradingView default 25). */
  riskPct?: number;
  /** Position tool account size (TradingView default 1000). */
  accountSize?: number;
  /** Position tool lot size (default 1). */
  lotSize?: number;
  /** Position tool leverage cap on quantity (default 10 000). */
  leverage?: number;
  /** Position tool point value: currency per price unit per lot (default 1). */
  pointValue?: number;
  /** Position Risk mode: % of the account (TV default) or an absolute amount. */
  riskMode?: "percent" | "amount";
  /** Position absolute risk amount in account currency (riskMode "amount"). */
  riskAmount?: number;
  /** Position account currency (Inputs-tab dropdown; undefined = Default).
   * Display only — no conversion is applied. */
  accountCurrency?: string;
  /** Position quantity display precision in decimals (undefined = Default). */
  qtyPrecision?: number;
  /** Position label text colour (Style tab Text; TV default white). */
  positionTextColor?: string;
  /** Position label font size in px (Style tab Text; TV default 12). */
  positionFontSize?: number;
  /** Position compact stats mode (Style tab; shortens the performance tags). */
  compactStats?: boolean;
  /** Position stats shown (Style tab Stats dropdown; undefined = all 13). */
  positionStats?: string[];
  // ── Price alerts on lines ──
  /** When set, the platform alerts when price crosses this line. */
  alertEnabled?: boolean;
  alertMessage?: string;
}

/** Owner order (2 Dec 2026): the drawing line-width range runs 0.75–2
 * INCLUDING the intermediate steps 1 and 1.5 — not just the endpoints.
 * 0.5 stays a valid option (9 existing drawings sit at 0.5); the default
 * stroke is still DEFAULT_DRAWING_STROKE = 2. Pinned by tests (see
 * drawing-settings-schema.test.ts). */
export const DRAWING_WIDTHS = [0.5, 0.75, 1, 1.5, 2] as const;
export const DEFAULT_DRAWING_STROKE = 2;
/** A-022: a new drawing's line colour — black. The owner's drawings are
 * black; TradingView's blue (#2962ff) must never come back as the
 * default. One central literal, pinned by tests (see
 * engine-core-fixes.test.ts), never a scattered hex. A saved per-type
 * style default still wins over this factory default (see
 * DrawingToolsManager.makeNew). */
export const DEFAULT_DRAWING_COLOR = "#000000";
export const MAX_DRAWING_STROKE = DEFAULT_DRAWING_STROKE;
export const DRAWING_SELECTION_ACCENT = "#527d89";
export function drawingWidthsFor(type: string): readonly number[] {
  return type === "highlighter" ? [2, 5, 10, 20, 30] : DRAWING_WIDTHS;
}
export function maximumDrawingWidth(type: string): number {
  return type === "highlighter" ? 30 : MAX_DRAWING_STROKE;
}
export function sharpDrawingWidth(width: number | undefined, type = ""): number {
  return Math.max(0.5, Math.min(maximumDrawingWidth(type), typeof width === "number" && Number.isFinite(width) ? width : type === "highlighter" ? 20 : DEFAULT_DRAWING_STROKE));
}
const AUX_STROKES = ["middleLineWidth","rangeBorderWidth","fibLevelsWidth","profilePocWidth","profileVahWidth","profileValWidth","profileDevelopingPocWidth","profileDevelopingVaWidth"] as const;
/** Pure width normalization: never changes anchors, ratios, fills or colours. */
export function normalizeDrawingStrokeWidths(d: DrawingLine): DrawingLine {
  let next = d;
  const width = sharpDrawingWidth(d.width, d.type);
  if (d.width !== width) next = {...next,width};
  for (const key of AUX_STROKES) {
    if (d[key] !== undefined && d[key] !== sharpDrawingWidth(d[key])) next = {...next,[key]:sharpDrawingWidth(d[key])};
  }
  if (d.fibLevelStyles) {
    let styles = d.fibLevelStyles;
    for (const [ratio,style] of Object.entries(styles)) {
      if (style?.width !== undefined && style.width !== sharpDrawingWidth(style.width)) styles = {...styles,[ratio]:{...style,width:sharpDrawingWidth(style.width)}};
    }
    if (styles !== d.fibLevelStyles) next = {...next,fibLevelStyles:styles};
  }
  return next;
}
export function minimumDrawingWidth(_type: string): number { return 0.5; }

/**
 * Single source of truth for a shape's default fill opacity (rectangle /
 * ellipse / triangle renderer fallback, dialog Fill slider, floating
 * toolbar). Creation, dialog and renderer must all agree on this value.
 */
export const DEFAULT_FILL_OPACITY = 0.14;

/** One bar of `tf` in milliseconds (months count as 30 days). */
export function timeframeMs(tf: string): number {
  return timeframeSeconds(tf) * 1000;
}

export const KNOWN_CURRENCIES = [
  "EUR",
  "USD",
  "GBP",
  "JPY",
  "AUD",
  "NZD",
  "CAD",
  "CHF",
  "CNY",
  "HKD",
  "SGD",
  "SEK",
  "NOK",
  "MXN",
  "ZAR",
  "TRY",
  "PLN",
  "CZK",
  "HUF",
  "DKK",
];

export interface NewsOverlayConfig {
  enabled: boolean;
  lineColor: string;
  showPast: boolean;
  showFuture: boolean;
  showHigh: boolean;
  showMedium: boolean;
  showLow: boolean;
}

export interface EconomicEvent {
  time: string;
  currency: string;
  impact: "low" | "medium" | "high";
  event: string;
  forecast?: string;
  previous?: string;
  actual?: string;
}

export interface NewsItem {
  time: string;
  title: string;
  source: string;
  impact: "bullish" | "bearish" | "neutral";
}
