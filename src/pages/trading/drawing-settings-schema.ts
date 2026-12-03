import { DEFAULT_FILL_OPACITY, TEXT_TOOLS, minimumDrawingWidth, maximumDrawingWidth, sharpDrawingWidth, DEFAULT_DRAWING_STROKE, MAX_DRAWING_STROKE, type DrawingLine, type DrawingLineStyle, type DrawingType } from "./constants.ts";
import { POSITION_STATS_TV_DEFAULT } from "../../lib/chart-plugins/drawing-tools/position-math.ts";

/** TradingView's account-currency list for the position Inputs tab (live-TV
 * capture, 3 Dec 2026): "Default" plus these codes, in TV's order. The
 * currency is display-only — no conversion is applied. */
export const POSITION_CURRENCIES = [
  "Default", "USD", "EUR", "AUD", "GBP", "NZD", "CAD", "CHF", "HKD", "JPY",
  "NOK", "RUB", "SEK", "SGD", "TRY", "ZAR", "BTC", "ETH", "MYR", "KRW", "USDT", "INR",
] as const;

/** Line-style samples for the dialog's style buttons. */
export const LINE_STYLES: Array<{ style: DrawingLineStyle; dash: string }> = [
  { style: "solid", dash: "" },
  { style: "dashed", dash: "6 4" },
  { style: "dotted", dash: "2 3" },
];

/** Font sizes offered in the Text tab — TradingView's list, verified live
 * 28 Nov 2026 (8–40, including 22; there is no 48). */
export const FONT_SIZES = [8, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 32, 40];

/**
 * Per-tool settings schemas (drawings-recon 01 §6). One schema per tool,
 * one shared dialog shell. A field is exposed only if the renderer
 * consumes it — every field names its consumer. This file is the single
 * capability table replacing TEXT_TOOLS (dialog Text tab),
 * TEXT_COLORED + FILLABLE (floating toolbar) as separate lists.
 */
export { DEFAULT_FILL_OPACITY };
export const SCHEMA_VERSION = 1;

export type SettingsTab = "inputs" | "style" | "text" | "coordinates" | "visibility";
export type FieldKind =
  | "color"
  | "opacity"
  | "width"
  | "lineStyle"
  | "toggle"
  | "select"
  | "number"
  | "text"
  | "fontSize"
  | "fibLevels"
  | "fibLevelOpacities"
  | "fibLevelTexts"
  | "positionStats"
  | "statsChecklist";

export interface SettingsField {
  key: string;
  kind: FieldKind;
  label: string;
  tab: SettingsTab;
  section?: string;
  default: unknown;
  /** Inclusive numeric range, when the field is a number / opacity. */
  clamp?: [number, number];
  /** Only render when this holds (e.g. border rows only when Border is on). */
  visibleWhen?: (d: DrawingLine) => boolean;
  /** Renderer consumer, e.g. "renderers.ts:renderTrendline". */
  consumes: string;
}

export interface ToolSettingsSchema {
  tool: DrawingType;
  title: (d: DrawingLine) => string;
  tabs: SettingsTab[];
  defaultTab: SettingsTab;
  fields: SettingsField[];
  /** Inline "+ Add text" on the chart. False for trendline: real
   * TradingView has no inline trendline text (verified live 28 Nov 2026) —
   * its text lives only in the Text tab. The owner's brief asks for inline
   * trendline text; that divergence is recorded in the Trendline report
   * and NOT built. Rectangle keeps it (TV shows "+ Add text" there). */
  inlineText: boolean;
  templateScope: "tool";
}

export interface ToolCapabilities {
  hasTextTab: boolean;
  inlineText: boolean;
  fillable: boolean;
  alertable: boolean;
  /** Floating-toolbar background button for tools whose fill lives in a
   *  dedicated Style section rather than FillControls (the range tools:
   *  their Background + opacity rows stay in RangeSettings). */
  toolbarFill: boolean;
}

const cap = (partial: Partial<ToolCapabilities>): ToolCapabilities => ({
  hasTextTab: false,
  inlineText: false,
  fillable: false,
  alertable: false,
  toolbarFill: false,
  ...partial,
});

/** One capability record per tool — consumed by dialog, toolbar and label renderer. */
export const TOOL_CAPABILITIES: Record<string, ToolCapabilities> = {
  trendline: cap({ hasTextTab: true, alertable: true }),
  // TradingView's Arrow is a trendline sibling: Text tab + inline text
  // (its own help page, read 28 Nov 2026) and alerts (same page).
  arrow: cap({ hasTextTab: true, inlineText: true, alertable: true }),
  horizontal: cap({ hasTextTab: true, alertable: true }),
  horzray: cap({ hasTextTab: true }),
  vertical: cap({ hasTextTab: true }),
  crossline: cap({ hasTextTab: true }),
  rectangle: cap({ hasTextTab: true, inlineText: true, fillable: true }),
  rotatedrect: cap({ hasTextTab: true, fillable: true }),
  ellipse: cap({ hasTextTab: true, fillable: true }),
  triangle: cap({ hasTextTab: true, fillable: true }),
  channel: cap({ hasTextTab: true, fillable: true }),
  flatbottom: cap({ hasTextTab: true }),
  disjointchannel: cap({ hasTextTab: true }),
  fibonacci: cap({}),
  fibextension: cap({}),
  position: cap({}),
  datepricerange: cap({ toolbarFill: true }),
  daterange: cap({ toolbarFill: true }),
  pricerange: cap({ toolbarFill: true }),
  // Volume profiles have no fill: the histogram box was removed by
  // owner order (A-044), so there is no floating-toolbar fill button
  // for them — their bars are coloured from the Style tab.
  frvp: cap({}),
  avp: cap({}),
  curve: cap({ toolbarFill: true }),
  doublecurve: cap({ toolbarFill: true }),
  // Path has no text label on TradingView (TEXT_TOOLS excludes it) and
  // no fill — its only Style controls are the line and the end markers.
  path: cap({}),
  // Patterns fill (toolbar fill button) — dialog FILLABLE never had them.
  xabcd: cap({ fillable: true }),
  cypher: cap({ fillable: true }),
  headshoulders: cap({ fillable: true }),
  trianglepattern: cap({ fillable: true }),
  text: cap({ hasTextTab: true }),
};

export function capabilitiesFor(type: string): ToolCapabilities {
  return TOOL_CAPABILITIES[type] ?? cap({ hasTextTab: TEXT_TOOLS.has(type as DrawingType) });
}

/** The one FILLABLE set (dialog + toolbar) — derived from the table. */
export const FILLABLE_TYPES: ReadonlySet<string> = new Set(
  Object.entries(TOOL_CAPABILITIES)
    .filter(([, c]) => c.fillable)
    .map(([t]) => t),
);

/** The one text-colour set for the floating toolbar — derived from the table. */
export const TEXT_COLORED_TYPES: ReadonlySet<string> = new Set(
  ["trendline", "arrow", "horizontal", "vertical", "rectangle"],
);

export const ALERTABLE_TYPES: ReadonlySet<string> = new Set(["horizontal", "trendline", "arrow"]);

const lineFields = (color: string, width: number, consumes: string, lineStyle: import("./constants").DrawingLineStyle = "solid"): SettingsField[] => [
  { key: "color", kind: "color", label: "Line", tab: "style", default: color, consumes },
  { key: "width", kind: "width", label: "Width", tab: "style", default: Math.min(width, DEFAULT_DRAWING_STROKE), clamp: [0.5, MAX_DRAWING_STROKE], consumes },
  { key: "lineStyle", kind: "lineStyle", label: "Style", tab: "style", default: lineStyle, consumes },
];

const textFields = (
  consumes: string,
  alignH?: import("./constants").DrawingLine["textAlignH"],
  alignV?: import("./constants").DrawingLine["textAlignV"],
  // The Text tab's colour input shows `textColor ?? color`, so a factory
  // text colour is the tool's line colour — "Apply defaults" then resets
  // the label to the same colour the renderer used all along.
  textColor?: string,
  // Trendline / Arrow have no Background / Border rows on TV (their Text
  // tabs omit them, verified live 28 Nov 2026) — the colour fields stay
  // out of their schemas so defaults/templates never carry them.
  withBgBorder = true,
): SettingsField[] => [
  { key: "textColor", kind: "color", label: "Text color", tab: "text", default: textColor, consumes },
  { key: "fontSize", kind: "fontSize", label: "Font size", tab: "text", default: 12, clamp: [8, 40], consumes },
  { key: "text", kind: "text", label: "Add text", tab: "text", default: "", consumes },
  { key: "bold", kind: "toggle", label: "Bold", tab: "text", default: false, consumes },
  { key: "italic", kind: "toggle", label: "Italic", tab: "text", default: false, consumes },
  { key: "textAlignH", kind: "select", label: "Text alignment (horizontal)", tab: "text", default: alignH, consumes },
  { key: "textAlignV", kind: "select", label: "Text alignment (vertical)", tab: "text", default: alignV, consumes },
  { key: "textBg", kind: "toggle", label: "Background", tab: "text", default: false, consumes },
  ...(withBgBorder
    ? [{ key: "textBgColor", kind: "color", label: "Background color", tab: "text", default: "#1e222d", consumes, visibleWhen: (d: DrawingLine) => Boolean(d.textBg) } as SettingsField]
    : []),
  { key: "textBorder", kind: "toggle", label: "Border", tab: "text", default: false, consumes },
  ...(withBgBorder
    ? [{ key: "textBorderColor", kind: "color", label: "Border color", tab: "text", default: undefined, consumes, visibleWhen: (d: DrawingLine) => Boolean(d.textBorder) } as SettingsField]
    : []),
];

function schema(tool: DrawingType, fields: SettingsField[], opts: Partial<ToolSettingsSchema> & { tabs: SettingsTab[]; defaultTab: SettingsTab }): ToolSettingsSchema {
  const { tabs, defaultTab, ...rest } = opts;
  return {
    tool,
    title: (d) => d.type.charAt(0).toUpperCase() + d.type.slice(1),
    tabs,
    defaultTab,
    fields: fields.map(f => f.key === "width" ? { ...f, default: tool === "highlighter" ? 20 : f.default, clamp: numericClampFor(tool, "width")! } : f),
    inlineText: false,
    templateScope: "tool",
    ...rest,
  };
}

const R = "renderers.ts:renderTrendline";
const RECT = "renderers.ts:renderRectangle";
const CURVE = "shapetools.ts:renderShapeTool (curve)";
const PATH = "shapetools.ts:renderShapeTool (path)";
const LABEL = "drawingtext.ts:renderDrawingLabel";

const MEASURE = "measuretools.ts:renderMeasureTool";

/** Shared Style fields of the range tools (date / price / date+price):
 * the line colour/width/style drive the mid arrows and the border; the
 * rest is the statistics label. `extend` is the TV Extend row — Date
 * range only extends vertically, Price range only horizontally, and the
 * combined tool has no Extend row on TV (live-TV settings test,
 * 29 Nov 2026). */
const rangeFields = (extend: "vertical" | "horizontal" | "none"): SettingsField[] => [
  ...lineFields("#2962ff", 2, MEASURE),
  { key: "fillColor", kind: "color", label: "Background", tab: "style", default: undefined, consumes: MEASURE },
  { key: "fillOpacity", kind: "opacity", label: "Background opacity", tab: "style", default: 0.2, clamp: [0, 1], consumes: MEASURE },
  { key: "rangeShowBorder", kind: "toggle", label: "Border", tab: "style", default: false, consumes: MEASURE },
  { key: "rangeBorderColor", kind: "color", label: "Border color", tab: "style", default: undefined, consumes: MEASURE },
  { key: "rangeBorderWidth", kind: "width", label: "Border thickness", tab: "style", default: undefined, clamp: [0.5, MAX_DRAWING_STROKE], consumes: MEASURE },
  { key: "rangeShowBackground", kind: "toggle", label: "Background enabled", tab: "style", default: true, consumes: MEASURE },
  ...(extend === "vertical"
    ? [{ key: "rangeExtendVertical", kind: "toggle", label: "Extend vertically", tab: "style", default: false, consumes: MEASURE } as SettingsField]
    : extend === "horizontal"
      ? [{ key: "rangeExtendHorizontal", kind: "toggle", label: "Extend horizontally", tab: "style", default: false, consumes: MEASURE } as SettingsField]
      : []),
  // TV's Info section is a Stats dropdown checklist (live-TV settings
  // test, 29 Nov 2026): Price range, Percent change, Change in pips,
  // Bars range, Date/time range, Volume — no Distance/Angle for range
  // tools. All on by default, preserving the current label output.
  { key: "statsFields", kind: "statsChecklist", label: "Stats fields", tab: "style", section: "INFO", default: { price: true, pct: true, pips: true, bars: true, datetime: true, volume: true }, consumes: MEASURE },
  // TV's Label rows: "Label (text colour, opacity, font size)" and
  // "Label background (toggle + colour/opacity)". The background is on
  // unless explicitly off, so older saved drawings keep their label
  // background.
  { key: "rangeTextColor", kind: "color", label: "Label", tab: "style", default: "#e4e7ed", consumes: MEASURE },
  { key: "rangeTextOpacity", kind: "opacity", label: "Label opacity", tab: "style", default: 1, clamp: [0, 1], consumes: MEASURE },
  { key: "rangeLabelFontSize", kind: "fontSize", label: "Label font size", tab: "style", default: 12, clamp: [8, 40], consumes: MEASURE },
  { key: "rangeShowLabelBackground", kind: "toggle", label: "Label background", tab: "style", default: true, consumes: MEASURE },
  { key: "rangeLabelColor", kind: "color", label: "Label background color", tab: "style", default: "#252a34", consumes: MEASURE },
  { key: "rangeLabelBackgroundOpacity", kind: "opacity", label: "Label background opacity", tab: "style", default: 1, clamp: [0, 1], consumes: MEASURE },
  // TV's Text tab for the range tools (live-TV settings test, 29 Nov
  // 2026): text colour, font size (default 12), Bold/Italic, a text
  // box — and NO alignment controls (the help screenshot shows none)
  // and no Background/Border rows. The text renders on the chart in
  // the label area; its exact on-chart placement is unverified.
  { key: "textColor", kind: "color", label: "Text color", tab: "text", default: undefined, consumes: MEASURE },
  { key: "fontSize", kind: "fontSize", label: "Font size", tab: "text", default: 12, clamp: [8, 40], consumes: MEASURE },
  { key: "text", kind: "text", label: "Add text", tab: "text", default: "", consumes: MEASURE },
  { key: "bold", kind: "toggle", label: "Bold", tab: "text", default: false, consumes: MEASURE },
  { key: "italic", kind: "toggle", label: "Italic", tab: "text", default: false, consumes: MEASURE },
];

/** Shared Fib fields (retracement + extension): one list, so the two
 * tools cannot drift apart again. The level set itself differs
 * (FIB_LEVELS vs FIB_EXT_LEVELS, resolved in resolve.ts:fibLevelsFor),
 * so `fibLevels` stays default-undefined here for both. */
const fibFields = (): SettingsField[] => [
      // The drawing's own line IS the Trend line (TV: grey dashed diagonal
      // in the help screenshot) — dashed by default, at the global default
      // width (A-018: the owner's 2px default governs; TV's own is 1px).
      // The levels have their own shared style below (TV "Levels line" row).
      ...lineFields("#2962ff", DEFAULT_DRAWING_STROKE, "renderers.ts:renderFibonacci", "dashed"),
      { key: "fibShowConnector", kind: "toggle", label: "Trend line", tab: "style", default: true, consumes: "renderers.ts:renderFibConnector" },
      { key: "fibLevelsWidth", kind: "width", label: "Levels line width", tab: "style", default: DEFAULT_DRAWING_STROKE, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "resolve.ts:resolveFibLevels" },
      { key: "fibLevelsLineStyle", kind: "lineStyle", label: "Levels line style", tab: "style", default: "solid", consumes: "resolve.ts:resolveFibLevels" },
      { key: "extendLeft", kind: "toggle", label: "Extend left", tab: "style", default: false, consumes: "renderers.ts:renderFibonacci" },
      { key: "extendRight", kind: "toggle", label: "Extend right", tab: "style", default: false, consumes: "renderers.ts:renderFibonacci" },
      { key: "reverse", kind: "toggle", label: "Reverse", tab: "style", default: false, consumes: "resolve.ts:resolveFibLevels" },
      { key: "fibShowLevels", kind: "toggle", label: "Levels", tab: "style", default: true, consumes: "resolve.ts:resolveFibLevels" },
      { key: "fibLevelsMode", kind: "select", label: "Levels display", tab: "style", default: "values", consumes: "resolve.ts:resolveFibLevels" },
      { key: "fibShowPrices", kind: "toggle", label: "Prices", tab: "style", default: true, consumes: "resolve.ts:resolveFibLevels" },
      { key: "fibLabelSide", kind: "select", label: "Label position", tab: "style", default: "left", consumes: "renderers.ts:renderFibLevel" },
      { key: "fibLabelVertical", kind: "select", label: "Label vertical alignment", tab: "style", default: "middle", consumes: "renderers.ts:renderFibLevel" },
      { key: "fibTextVertical", kind: "select", label: "Text vertical alignment", tab: "style", default: "middle", consumes: "renderers.ts:renderFibLevel" },
      { key: "fibShowText", kind: "toggle", label: "Text", tab: "style", default: true, consumes: "renderers.ts:renderFibLevel" },
      { key: "fibTextSide", kind: "select", label: "Text position", tab: "style", default: "left", consumes: "renderers.ts:renderFibLevel" },
      { key: "fillOpacity", kind: "opacity", label: "Background opacity", tab: "style", default: 0.2, clamp: [0, 1], consumes: "renderers.ts:renderFibBands" },
      { key: "fibShowBackground", kind: "toggle", label: "Background", tab: "style", default: true, consumes: "renderers.ts:renderFibonacci" },
      { key: "fibLabelFontSize", kind: "fontSize", label: "Label font size", tab: "style", default: 12, clamp: [8, 40], consumes: "renderers.ts:renderFibLevel" },
      { key: "fibLevels", kind: "fibLevels", label: "Levels", tab: "style", default: undefined, consumes: "resolve.ts:resolveFibLevels" },
      { key: "fibLevelOrder", kind: "fibLevels", label: "Level slot order", tab: "style", default: undefined, consumes: "DrawingToolsOverlay.tsx:FibLevelsRow" },
      { key: "fibLevelColors", kind: "color", label: "Level colours", tab: "style", default: undefined, consumes: "resolve.ts:resolveFibLevels" },
      { key: "fibLevelOpacities", kind: "fibLevelOpacities", label: "Level opacities", tab: "style", default: undefined, consumes: "renderers.ts:renderFibLevel" },
      { key: "fibLevelTexts", kind: "fibLevelTexts", label: "Level texts", tab: "style", default: undefined, consumes: "renderers.ts:renderFibLevel" },
      { key: "fibLevelStyles", kind: "lineStyle", label: "Level line styles", tab: "style", default: undefined, consumes: "resolve.ts:resolveFibLevels" },
];

export const TOOL_SCHEMAS: Partial<Record<DrawingType, ToolSettingsSchema>> = {
  // Volume profiles (FRVP + AVP) share one dialog shape, rebuilt against
  // the live TradingView capture (A-034, 3 Dec 2026, EURUSD 15m) — but the
  // DEFAULTS are per-tool and differ in almost every row: VA 60 (FRVP)
  // vs 62 (AVP), width 70% vs 30%, placement Left vs Right, Values
  // unchecked vs checked, Up/Down and VA colours swapped, VAH/VAL
  // #0F0F0F 1px vs #000000 1px, Developing POC checked vs unchecked.
  // Inputs in TV order: Rows Layout / Row Size, Volume, Value Area
  // Volume, Extend Right (FRVP-only — an anchored profile always grows
  // to the last bar, so the toggle was a dead control there). Style in
  // TV order: Volume Profile, Values, Width (% of the box), Placement,
  // Up volume, Down volume, Value area up, Value area down, VAH, VAL,
  // POC, Developing POC, Developing VA. "Labels on price scale" is
  // AVP-only (checked); FRVP has no such row. NO Text tab — TV has none
  // for profiles, so no text/alignment controls, per the standing
  // alignment rule. "Row size" is one visible field: the row count in
  // rows mode, ticks per row in ticks mode (the dialog converts through
  // the symbol's tick size; storage stays the price-based profileRowSize
  // so saved drawings keep working). Row Size 100 IS a row count (A-034
  // capture: switching Rows Layout to "Ticks Per Row" changes Row Size
  // to a tick count of 5, and Row Size 24 gives fewer, taller, more
  // distinct rows) — this supersedes the A-029 claim that TV's "100"
  // carries no unit and 24 rows match TV. "Values" are the per-row
  // numbers (row total for Up/Down and Total, delta for Delta,
  // following the Volume mode). Width is stored as a fraction (renderer)
  // and shown as % in the dialog.
  // A-034 (new capture): FRVP Values colour is #0f0f0f (was #000000);
  // AVP VAH/VAL/Developing POC/Developing VA are all 1px (was 2px —
  // the A-029 widths were inferred, the capture could not read the
  // unchecked swatches; the new capture reads grey/teal lines at
  // thickness 1 for both tools). Histogram Box is documented on TV
  // (#26c6da @5%) but the box is REMOVED in this app by owner order
  // (A-044): the keys stay stored for backward compatibility, but
  // nothing renders them and the panel has no Histogram Box rows.
  frvp: schema(
    "frvp",
    [
      { key: "profileRowLayout", kind: "select", label: "Rows layout", tab: "inputs", default: "rows", consumes: "volume-profile.ts:calculateVolumeProfile" },
      { key: "profileRows", kind: "number", label: "Row size", tab: "inputs", default: 100, clamp: [1, 500], consumes: "volume-profile.ts:calculateVolumeProfile" },
      { key: "profileRowSize", kind: "number", label: "Row size", tab: "inputs", default: undefined, clamp: [0.000001, 1e6], consumes: "volume-profile.ts:calculateVolumeProfile" },
      { key: "profileVolumeMode", kind: "select", label: "Volume", tab: "inputs", default: "upDown", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileValueArea", kind: "number", label: "Value area volume", tab: "inputs", default: 60, clamp: [1, 100], consumes: "volume-profile.ts:calculateVolumeProfile" },
      { key: "profileExtendRight", kind: "toggle", label: "Extend right", tab: "inputs", default: false, consumes: "drawings-primitive.ts:resolveDrawing" },
      { key: "profileShowHistogram", kind: "toggle", label: "Volume profile", tab: "style", default: true, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowValues", kind: "toggle", label: "Values", tab: "style", default: false, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileValuesColor", kind: "color", label: "Values", tab: "style", default: "#0f0f0f", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileWidth", kind: "number", label: "Width (% of the box)", tab: "style", default: 0.7, clamp: [0.05, 1], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profilePlacement", kind: "select", label: "Placement", tab: "style", default: "left", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileUpColor", kind: "color", label: "Up volume", tab: "style", default: "#000000", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDownColor", kind: "color", label: "Down volume", tab: "style", default: "#0c3299", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileVaUpColor", kind: "color", label: "Value area up", tab: "style", default: "#222222", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileVaDownColor", kind: "color", label: "Value area down", tab: "style", default: "#0c3299", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowVah", kind: "toggle", label: "VAH", tab: "style", default: true, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileVahColor", kind: "color", label: "VAH", tab: "style", default: "#0F0F0F", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileVahWidth", kind: "number", label: "VAH width", tab: "style", default: 1, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileVahLineStyle", kind: "lineStyle", label: "VAH style", tab: "style", default: "solid", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowVal", kind: "toggle", label: "VAL", tab: "style", default: true, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileValColor", kind: "color", label: "VAL", tab: "style", default: "#0F0F0F", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileValWidth", kind: "number", label: "VAL width", tab: "style", default: 1, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileValLineStyle", kind: "lineStyle", label: "VAL style", tab: "style", default: "solid", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowPoc", kind: "toggle", label: "POC", tab: "style", default: true, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profilePocColor", kind: "color", label: "POC", tab: "style", default: "#801922", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profilePocWidth", kind: "number", label: "POC width", tab: "style", default: 2, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profilePocLineStyle", kind: "lineStyle", label: "POC style", tab: "style", default: "solid", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowDevelopingPoc", kind: "toggle", label: "Developing POC", tab: "style", default: true, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingPocColor", kind: "color", label: "Developing POC", tab: "style", default: "#0F0F0F", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingPocWidth", kind: "number", label: "Developing POC width", tab: "style", default: 1, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingPocLineStyle", kind: "lineStyle", label: "Developing POC style", tab: "style", default: "solid", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowDevelopingVa", kind: "toggle", label: "Developing VA", tab: "style", default: false, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingVaColor", kind: "color", label: "Developing VA", tab: "style", default: "#26c6da", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingVaWidth", kind: "number", label: "Developing VA width", tab: "style", default: 1, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingVaLineStyle", kind: "lineStyle", label: "Developing VA style", tab: "style", default: "solid", consumes: "measuretools.ts:renderMeasureTool" },
      // A-044 (owner order): the histogram box is REMOVED — these keys
      // stay stored for backward compatibility only; nothing renders
      // them and no settings panel shows them.
      { key: "profileBoxColor", kind: "color", label: "Histogram box", tab: "style", default: "#26c6da", consumes: "none (A-044: box removed)" },
      { key: "profileBoxOpacity", kind: "opacity", label: "Histogram box", tab: "style", default: 0.05, clamp: [0, 1], consumes: "none (A-044: box removed)" },
      // NO "Labels on price scale" here: the A-029 live capture shows no
      // such row in the FRVP dialog (AVP-only — see the avp schema).
    ],
    {
      title: () => "Fixed range volume profile",
      tabs: ["inputs", "style", "coordinates", "visibility"],
      defaultTab: "inputs",
    },
  ),
  avp: schema(
    "avp",
    [
      { key: "profileRowLayout", kind: "select", label: "Rows layout", tab: "inputs", default: "rows", consumes: "volume-profile.ts:calculateVolumeProfile" },
      { key: "profileRows", kind: "number", label: "Row size", tab: "inputs", default: 100, clamp: [1, 500], consumes: "volume-profile.ts:calculateVolumeProfile" },
      { key: "profileRowSize", kind: "number", label: "Row size", tab: "inputs", default: undefined, clamp: [0.000001, 1e6], consumes: "volume-profile.ts:calculateVolumeProfile" },
      { key: "profileVolumeMode", kind: "select", label: "Volume", tab: "inputs", default: "upDown", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileValueArea", kind: "number", label: "Value area volume", tab: "inputs", default: 62, clamp: [1, 100], consumes: "volume-profile.ts:calculateVolumeProfile" },
      { key: "profileShowHistogram", kind: "toggle", label: "Volume profile", tab: "style", default: true, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowValues", kind: "toggle", label: "Values", tab: "style", default: true, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileValuesColor", kind: "color", label: "Values", tab: "style", default: "#000000", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileWidth", kind: "number", label: "Width (% of the box)", tab: "style", default: 0.3, clamp: [0.05, 1], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profilePlacement", kind: "select", label: "Placement", tab: "style", default: "right", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileUpColor", kind: "color", label: "Up volume", tab: "style", default: "#0c3299", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDownColor", kind: "color", label: "Down volume", tab: "style", default: "#000000", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileVaUpColor", kind: "color", label: "Value area up", tab: "style", default: "#0c3299", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileVaDownColor", kind: "color", label: "Value area down", tab: "style", default: "#222222", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowVah", kind: "toggle", label: "VAH", tab: "style", default: true, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileVahColor", kind: "color", label: "VAH", tab: "style", default: "#000000", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileVahWidth", kind: "number", label: "VAH width", tab: "style", default: 1, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileVahLineStyle", kind: "lineStyle", label: "VAH style", tab: "style", default: "solid", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowVal", kind: "toggle", label: "VAL", tab: "style", default: true, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileValColor", kind: "color", label: "VAL", tab: "style", default: "#000000", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileValWidth", kind: "number", label: "VAL width", tab: "style", default: 1, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileValLineStyle", kind: "lineStyle", label: "VAL style", tab: "style", default: "solid", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowPoc", kind: "toggle", label: "POC", tab: "style", default: true, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profilePocColor", kind: "color", label: "POC", tab: "style", default: "#801922", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profilePocWidth", kind: "number", label: "POC width", tab: "style", default: 2, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profilePocLineStyle", kind: "lineStyle", label: "POC style", tab: "style", default: "solid", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowDevelopingPoc", kind: "toggle", label: "Developing POC", tab: "style", default: false, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingPocColor", kind: "color", label: "Developing POC", tab: "style", default: "#000000", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingPocWidth", kind: "number", label: "Developing POC width", tab: "style", default: 1, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingPocLineStyle", kind: "lineStyle", label: "Developing POC style", tab: "style", default: "solid", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileShowDevelopingVa", kind: "toggle", label: "Developing VA", tab: "style", default: false, consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingVaColor", kind: "color", label: "Developing VA", tab: "style", default: "#26c6da", consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingVaWidth", kind: "number", label: "Developing VA width", tab: "style", default: 1, clamp: [0.5, MAX_DRAWING_STROKE], consumes: "measuretools.ts:renderMeasureTool" },
      { key: "profileDevelopingVaLineStyle", kind: "lineStyle", label: "Developing VA style", tab: "style", default: "solid", consumes: "measuretools.ts:renderMeasureTool" },
      // A-044 (owner order): the histogram box is REMOVED — these keys
      // stay stored for backward compatibility only; nothing renders
      // them and no settings panel shows them.
      { key: "profileBoxColor", kind: "color", label: "Histogram box", tab: "style", default: "#26c6da", consumes: "none (A-044: box removed)" },
      { key: "profileBoxOpacity", kind: "opacity", label: "Histogram box", tab: "style", default: 0.05, clamp: [0, 1], consumes: "none (A-044: box removed)" },
      // AVP-ONLY (A-029 live capture): TV shows "Labels on price scale"
      // (checked) in the AVP dialog and no such row in the FRVP dialog.
      // It gates the POC/VAH/VAL axis labels (drawings-primitive
      // _rebuildAxisViews). Kept on the Inputs tab — the tab the dialog
      // opens on — so it is found, not buried at the bottom of Style.
      { key: "profileShowPriceScaleLabels", kind: "toggle", label: "Labels on price scale", tab: "inputs", default: true, consumes: "drawings-primitive.ts:_rebuildAxisViews" },
    ],
    {
      title: () => "Anchored volume profile",
      tabs: ["inputs", "style", "coordinates", "visibility"],
      defaultTab: "inputs",
    },
  ),
  horzray: schema(
    "horzray",
    [
      ...lineFields("#2962ff", DEFAULT_DRAWING_STROKE, "linetools.ts:renderLineTool"),
      { key: "showPriceLabels", kind: "toggle", label: "Price label", tab: "style", default: true, consumes: "drawings-primitive.ts:appendAxisViews" },
      ...textFields(LABEL, "right", "middle", "#2962ff"),
    ],
    { title: () => "Horizontal ray", tabs: ["style", "text", "coordinates", "visibility"], defaultTab: "style", inlineText: true },
  ),
  trendline: schema(
    "trendline",
    [
      ...lineFields("#2962ff", 2, R),
      { key: "extendLeft", kind: "toggle", label: "Extend left", tab: "style", default: false, consumes: "resolve.ts:extendSegment" },
      { key: "extendRight", kind: "toggle", label: "Extend right", tab: "style", default: false, consumes: "resolve.ts:extendSegment" },
      { key: "arrowStart", kind: "toggle", label: "Arrow start", tab: "style", default: false, consumes: R },
      { key: "arrowEnd", kind: "toggle", label: "Arrow end", tab: "style", default: false, consumes: R },
      { key: "middlePoint", kind: "toggle", label: "Middle point", tab: "style", default: false, consumes: R },
      { key: "showPriceLabels", kind: "toggle", label: "Price labels", tab: "style", default: false, consumes: "drawings-primitive.ts:appendAxisViews" },
      { key: "showStats", kind: "toggle", label: "Show statistics", tab: "style", section: "INFO", default: false, consumes: "resolve.ts:trendlineStats" },
      { key: "statsFields", kind: "statsChecklist", label: "Stats fields", tab: "style", section: "INFO", default: { price: true, pct: true, pips: true, bars: true, datetime: true, distance: true, angle: true }, consumes: "resolve.ts:trendlineStats" },
      { key: "statsPosition", kind: "select", label: "Stats position", tab: "style", section: "INFO", default: "end", consumes: "renderers.ts:drawStatsBox" },
      { key: "alwaysShowStats", kind: "toggle", label: "Always show stats", tab: "style", section: "INFO", default: false, consumes: "resolve.ts:resolveEntry" },
      ...textFields(LABEL, "right", "middle", "#2962ff", false),
    ],
    {
      title: () => "Trendline",
      tabs: ["style", "text", "coordinates", "visibility"],
      defaultTab: "style",
    },
  ),
  arrow: schema(
    "arrow",
    [
      // TradingView's own Arrow help page (read 28 Nov 2026) + its settings
      // screenshots: the Arrow is a trendline sibling — same 4 tabs, same
      // Style rows (Line with left/right end markers, Extend, Middle point,
      // Price labels, INFO Stats + position, Always show stats), same Text
      // tab (no Background/Border rows), Coordinates Price 1/2 with bars,
      // Visibility. Differences from trendline: the line is teal #07BCD4
      // (sampled from TV's help screenshot) and the right end is an arrow
      // by default (arrowEnd: true; a missing field renders the head, so
      // legacy arrows keep theirs). Text alignment defaults Top + Center
      // come from that page's Text-tab screenshot — flagged for the final
      // live-TV test, as is the Stats dropdown-vs-rows presentation.
      ...lineFields("#07BCD4", 2, R),
      { key: "extendLeft", kind: "toggle", label: "Extend left", tab: "style", default: false, consumes: "resolve.ts:extendSegment" },
      { key: "extendRight", kind: "toggle", label: "Extend right", tab: "style", default: false, consumes: "resolve.ts:extendSegment" },
      { key: "arrowStart", kind: "toggle", label: "Arrow start", tab: "style", default: false, consumes: R },
      { key: "arrowEnd", kind: "toggle", label: "Arrow end", tab: "style", default: true, consumes: R },
      { key: "middlePoint", kind: "toggle", label: "Middle point", tab: "style", default: false, consumes: R },
      { key: "showPriceLabels", kind: "toggle", label: "Price labels", tab: "style", default: false, consumes: "drawings-primitive.ts:appendAxisViews" },
      { key: "showStats", kind: "toggle", label: "Show statistics", tab: "style", section: "INFO", default: false, consumes: "resolve.ts:trendlineStats" },
      { key: "statsFields", kind: "statsChecklist", label: "Stats fields", tab: "style", section: "INFO", default: { price: true, pct: true, pips: true, bars: true, datetime: true, distance: true, angle: true }, consumes: "resolve.ts:trendlineStats" },
      { key: "statsPosition", kind: "select", label: "Stats position", tab: "style", section: "INFO", default: "end", consumes: "renderers.ts:drawStatsBox" },
      { key: "alwaysShowStats", kind: "toggle", label: "Always show stats", tab: "style", section: "INFO", default: false, consumes: "resolve.ts:resolveEntry" },
      ...textFields(LABEL, "center", "top", "#07BCD4", false),
    ],
    {
      title: () => "Arrow",
      tabs: ["style", "text", "coordinates", "visibility"],
      defaultTab: "style",
      inlineText: true,
    },
  ),
  rectangle: schema(
    "rectangle",
    [
      // Live TradingView Style-tab order, 28 Nov 2026: Extend, Border
      // (colour/width/style), Middle line, Background.
      { key: "extendLeft", kind: "toggle", label: "Extend left", tab: "style", default: false, consumes: "resolve.ts:resolveEntry" },
      { key: "extendRight", kind: "toggle", label: "Extend right", tab: "style", default: false, consumes: "resolve.ts:resolveEntry" },
      ...lineFields("#9c27b0", 2, RECT),
      { key: "showMiddleLine", kind: "toggle", label: "Middle line", tab: "style", default: false, consumes: RECT },
      { key: "middleLineWidth", kind: "width", label: "Middle line thickness", tab: "style", default: undefined, clamp: [0.5, MAX_DRAWING_STROKE], consumes: RECT },
      { key: "middleLineColor", kind: "color", label: "Middle line colour", tab: "style", default: "#9c27b0", consumes: RECT },
      { key: "middleLineStyle", kind: "lineStyle", label: "Middle line style", tab: "style", default: "dashed", consumes: RECT },
      { key: "showBackground", kind: "toggle", label: "Background", tab: "style", default: true, consumes: RECT },
      { key: "fillColor", kind: "color", label: "Fill", tab: "style", default: undefined, consumes: RECT },
      { key: "fillOpacity", kind: "opacity", label: "Fill opacity", tab: "style", default: DEFAULT_FILL_OPACITY, clamp: [0, 1], consumes: RECT },
      ...textFields(LABEL, "center", "middle", "#9c27b0"),
    ],
    {
      title: () => "Rectangle",
      tabs: ["style", "text", "coordinates", "visibility"],
      defaultTab: "style",
      inlineText: true,
    },
  ),
  curve: schema(
    "curve",
    [
      // TradingView's Curve help page, Style tab order: Line (with start /
      // end markers), Extend, Background. No Text tab on TV — the curve
      // gets no text/alignment controls, per the standing alignment rule.
      // Control points are edited in Coordinates (CoordinateInputs rows),
      // not as a schema field.
      ...lineFields("#2962ff", 2, CURVE),
      { key: "arrowStart", kind: "toggle", label: "Arrow start", tab: "style", default: false, consumes: CURVE },
      { key: "arrowEnd", kind: "toggle", label: "Arrow end", tab: "style", default: false, consumes: CURVE },
      { key: "extendLeft", kind: "toggle", label: "Extend left", tab: "style", default: false, consumes: "resolve.ts:resolveEntry" },
      { key: "extendRight", kind: "toggle", label: "Extend right", tab: "style", default: false, consumes: "resolve.ts:resolveEntry" },
      { key: "showBackground", kind: "toggle", label: "Background", tab: "style", default: false, consumes: CURVE },
      { key: "fillColor", kind: "color", label: "Fill", tab: "style", default: undefined, consumes: CURVE },
      { key: "fillOpacity", kind: "opacity", label: "Fill opacity", tab: "style", default: DEFAULT_FILL_OPACITY, clamp: [0, 1], consumes: CURVE },
    ],
    {
      title: () => "Curve",
      tabs: ["style", "coordinates", "visibility"],
      defaultTab: "style",
    },
  ),
  doublecurve: schema(
    "doublecurve",
    [
      ...lineFields("#673ab7", 2, CURVE),
      { key: "arrowStart", kind: "toggle", label: "Arrow start", tab: "style", default: false, consumes: CURVE },
      { key: "arrowEnd", kind: "toggle", label: "Arrow end", tab: "style", default: false, consumes: CURVE },
      { key: "extendLeft", kind: "toggle", label: "Extend left", tab: "style", default: false, consumes: "resolve.ts:resolveEntry" },
      { key: "extendRight", kind: "toggle", label: "Extend right", tab: "style", default: false, consumes: "resolve.ts:resolveEntry" },
      { key: "showBackground", kind: "toggle", label: "Background", tab: "style", default: false, consumes: CURVE },
      { key: "fillColor", kind: "color", label: "Fill", tab: "style", default: undefined, consumes: CURVE },
      { key: "fillOpacity", kind: "opacity", label: "Fill opacity", tab: "style", default: DEFAULT_FILL_OPACITY, clamp: [0, 1], consumes: CURVE },
    ],
    {
      title: () => "Double curve",
      tabs: ["style", "coordinates", "visibility"],
      defaultTab: "style",
    },
  ),
  path: schema(
    "path",
    [
      // TradingView's Path help page + 2020 blog post: a chain of segments
      // ending in an arrow; the arrow can mark the beginning as well as the
      // end, changeable in the settings menu or the floating toolbar. No
      // Text tab on TV (TEXT_TOOLS excludes path) — no text/alignment
      // controls, per the standing alignment rule. No Extend: an open
      // polyline has nothing to extend.
      ...lineFields("#2962ff", 2, PATH),
      { key: "arrowStart", kind: "toggle", label: "Arrow start", tab: "style", default: false, consumes: PATH },
      { key: "arrowEnd", kind: "toggle", label: "Arrow end", tab: "style", default: true, consumes: PATH },
    ],
    {
      title: () => "Path",
      tabs: ["style", "coordinates", "visibility"],
      defaultTab: "style",
    },
  ),
  fibonacci: schema(
    "fibonacci",
    [
      ...fibFields(),
    ],
    {
      title: () => "Fib retracement",
      tabs: ["style", "coordinates", "visibility"],
      defaultTab: "style",
    },
  ),
  // Fib extension mirrors the retracement schema field-for-field (same
  // dialog, same Style rows) — it used to fall back to the line-only
  // generic schema, so templates/defaults silently dropped every level
  // setting. The level set itself differs (FIB_EXT_LEVELS, resolved in
  // resolve.ts:fibLevelsFor), so `fibLevels` stays default-undefined
  // here exactly as it is for the retracement.
  fibextension: schema(
    "fibextension",
    [
      ...fibFields(),
    ],
    {
      title: () => "Fib extension",
      tabs: ["style", "coordinates", "visibility"],
      defaultTab: "style",
    },
  ),
  position: schema(
    "position",
    [
      { key: "accountSize", kind: "number", label: "Account size", tab: "inputs", default: 1000, clamp: [1, 1e12], consumes: "position-math.ts:positionSizing" },
      { key: "accountCurrency", kind: "select", label: "Currency", tab: "inputs", default: undefined, consumes: "DrawingToolsOverlay.tsx:PositionInputs" },
      { key: "lotSize", kind: "number", label: "Lot size", tab: "inputs", default: 1, clamp: [0.01, 1e6], consumes: "position-math.ts:positionSizing" },
      { key: "riskPct", kind: "number", label: "Risk %", tab: "inputs", default: 25, clamp: [0, 100], consumes: "position-math.ts:positionSizing" },
      { key: "riskMode", kind: "select", label: "Risk mode", tab: "inputs", default: "percent", consumes: "position-math.ts:positionSizing" },
      { key: "riskAmount", kind: "number", label: "Risk amount", tab: "inputs", default: undefined, clamp: [0.01, 1e12], consumes: "position-math.ts:positionSizing" },
      { key: "leverage", kind: "number", label: "Leverage", tab: "inputs", default: 10000, clamp: [1, 1e6], consumes: "position-math.ts:positionSizing" },
      { key: "qtyPrecision", kind: "select", label: "QTY precision", tab: "inputs", default: undefined, consumes: "position-math.ts:formatQty" },
      // TV's first Style row is "Lines" (live-TV capture, 3 Dec 2026):
      // #808080, 100%, solid, thinnest (1px) — the entry line and both
      // level edges. The dialog already renders the generic Color / Width /
      // Style rows for positions, but the schema used to carry the old
      // #787b86 / 2px factory values, so "Set as default" and templates
      // never captured TV's Lines row. Stored drawings keep their own
      // Lines values; only new drawings get these.
      ...lineFields("#808080", 1, "renderers.ts:renderPosition"),
      { key: "positionProfitColor", kind: "color", label: "Profit zone", tab: "style", default: "#089981", consumes: "renderers.ts:renderPosition" },
      { key: "positionProfitOpacity", kind: "opacity", label: "Profit zone opacity", tab: "style", default: 0.2, clamp: [0, 1], consumes: "renderers.ts:renderPosition" },
      { key: "positionStopColor", kind: "color", label: "Stop zone", tab: "style", default: "#f23645", consumes: "renderers.ts:renderPosition" },
      { key: "positionStopOpacity", kind: "opacity", label: "Stop zone opacity", tab: "style", default: 0.2, clamp: [0, 1], consumes: "renderers.ts:renderPosition" },
      { key: "positionTextColor", kind: "color", label: "Text color", tab: "style", default: "#ffffff", consumes: "renderers.ts:renderPosition" },
      { key: "positionFontSize", kind: "fontSize", label: "Text font size", tab: "style", default: 12, clamp: [8, 40], consumes: "renderers.ts:renderPosition" },
      { key: "showPriceLabels", kind: "toggle", label: "Price labels", tab: "style", default: true, consumes: "drawings-primitive.ts:appendAxisViews" },
      { key: "positionStats", kind: "positionStats", label: "Stats", tab: "style", default: [...POSITION_STATS_TV_DEFAULT], consumes: "renderers.ts:renderPosition" },
      { key: "compactStats", kind: "toggle", label: "Compact stats mode", tab: "style", default: false, consumes: "renderers.ts:renderPosition" },
      { key: "alwaysShowStats", kind: "toggle", label: "Always show statistics", tab: "style", default: false, consumes: "renderers.ts:renderPosition" },
    ],
    {
      title: (d) => (d.side === "short" ? "Short position" : "Long position"),
      // TradingView's position dialog has three tabs — Inputs, Style,
      // Visibility — and no Coordinates tab (verified from TV's own
      // Short/Long Position help pages, 28 Nov 2026). Levels are edited
      // in Inputs (Price/Ticks rows) and by dragging, not via coordinates.
      tabs: ["inputs", "style", "visibility"],
      defaultTab: "inputs",
    },
  ),
  datepricerange: schema(
    "datepricerange",
    rangeFields("none"),
    {
      title: () => "Date and price range",
      // Live-TV settings test (29 Nov 2026): TV's tool has 4 tabs —
      // Style, Text, Coordinates, Visibility.
      tabs: ["style", "text", "coordinates", "visibility"],
      defaultTab: "style",
    },
  ),
  daterange: schema(
    "daterange",
    rangeFields("vertical"),
    {
      title: () => "Date range",
      tabs: ["style", "text", "coordinates", "visibility"],
      defaultTab: "style",
    },
  ),
  pricerange: schema(
    "pricerange",
    rangeFields("horizontal"),
    {
      title: () => "Price range",
      tabs: ["style", "text", "coordinates", "visibility"],
      defaultTab: "style",
    },
  ),
};

/** Generic fallback schema for tools without a dedicated schema yet. */
export function getToolSchema(type: DrawingType): ToolSettingsSchema {
  const known = Object.hasOwn(TOOL_SCHEMAS, type) ? TOOL_SCHEMAS[type] : undefined;
  if (known) return known;
  const hasText = TEXT_TOOLS.has(type);
  return schema(type, [...lineFields("#2962ff", 2, "renderers.ts:renderEntry"), ...(hasText ? textFields("drawingtext.ts:renderDrawingLabel", undefined, undefined, "#2962ff") : [])], {
    tabs: ["style", ...(hasText ? ["text" as const] : []), "coordinates", "visibility"],
    defaultTab: "style",
  });
}

export function getToolTabs(type: DrawingType): SettingsTab[] {
  return getToolSchema(type).tabs;
}

/**
 * Factory defaults for a tool, as a patch: every schema field with a
 * defined default. "Apply defaults" in the dialog applies these, overlaid
 * with the stored per-type default when one exists.
 */
export function schemaDefaultsFor(type: DrawingType): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of getToolSchema(type).fields) {
    if (f.default !== undefined) out[f.key] = f.default;
  }
  return out;
}

/** Style-field keys a tool may carry in defaults/templates: the keys of
 * its schema (dedicated or generic fallback) — the single source of
 * truth, so a per-tool rebuild cannot leave `pickStyle` behind.
 * CONTENT keys are excluded: a label string is per-drawing content, not
 * style, and must never be carried into a new drawing by a saved
 * default (A-039: the owner's saved trendline default held text "MS",
 * so every new line came pre-labelled). */
export function styleFieldKeysFor(type: string): string[] {
  return getToolSchema(type as DrawingType).fields.map((f) => f.key).filter((k) => !CONTENT_FIELD_KEYS.has(k));
}

/**
 * Per-drawing CONTENT keys — the literal label strings a user types on a
 * drawing. Content is not style: it must never be carried into a new
 * drawing by a saved default, a template, or "Apply defaults". `text`
 * is the label on lines / shapes / range tools; `fibLevelTexts` are the
 * per-level labels on fib tools (the level SET — ratios, order, colours,
 * styles — stays style and still inherits). Everything else in the
 * schema is style (colours, widths, toggles, font size, alignment, …)
 * and keeps inheriting as before. The "Apply defaults" paths already
 * destructured `text` out ("Defaults never wipe the text content");
 * this makes the same rule hold at the source — the saved-defaults merge
 * in `makeNew` — so a legacy stored default that still carries text
 * (e.g. re-asserted from another browser's localStorage) is harmless.
 */
export const CONTENT_FIELD_KEYS: ReadonlySet<string> = new Set(["text", "fibLevelTexts"]);

/** A saved style patch with its content keys removed (never mutates). */
export function stripContentFields<T extends Record<string, unknown>>(patch: T): T {
  if (!Object.keys(patch).some((k) => CONTENT_FIELD_KEYS.has(k))) return patch;
  const out = { ...patch };
  for (const k of CONTENT_FIELD_KEYS) delete out[k];
  return out;
}

/** The effective clamp is tool-aware; the generic table remains the fallback. */
export function numericClampFor(tool: string, key: string): [number, number] | undefined {
  return key === "width" ? [minimumDrawingWidth(tool), maximumDrawingWidth(tool)] : NUMERIC_CLAMPS[key];
}

export const NUMERIC_CLAMPS: Record<string, [number, number]> = {
  width: [0.5, MAX_DRAWING_STROKE],
  fillOpacity: [0, 1],
  fontSize: [8, 40],
  riskPct: [0, 100],
  riskAmount: [0.01, 1e12],
  profileRows: [1, 500],
  profileValueArea: [1, 100],
  pointValue: [0.000001, 1e6],
  profileRowSize: [0.000001, 1e6],
  profileWidth: [0.05, 1],
  profilePocWidth: [0.5, MAX_DRAWING_STROKE],
  profileVahWidth: [0.5, MAX_DRAWING_STROKE],
  profileValWidth: [0.5, MAX_DRAWING_STROKE],
  profileDevelopingPocWidth: [0.5, MAX_DRAWING_STROKE],
  profileDevelopingVaWidth: [0.5, MAX_DRAWING_STROKE],
  profileBoxOpacity: [0, 1],
  fibLabelFontSize: [8, 40],
  fibLevelsWidth: [0.5, MAX_DRAWING_STROKE],
  middleLineWidth: [0.5, MAX_DRAWING_STROKE],
  rangeBorderWidth: [0.5, MAX_DRAWING_STROKE],
  rangeLabelFontSize: [8, 40],
  rangeTextOpacity: [0, 1],
  rangeLabelBackgroundOpacity: [0, 1],
  positionProfitOpacity: [0, 1],
  positionStopOpacity: [0, 1],
  positionFontSize: [8, 40],
  accountSize: [1, 1e12],
  lotSize: [0.01, 1e6],
  leverage: [1, 1e6],
};

/** Enum values a stored patch may carry (anything else is dropped). */
const ENUM_VALUES: Record<string, readonly string[]> = {
  lineStyle: ["solid", "dashed", "dotted"],
  textAlignH: ["left", "center", "right"],
  textAlignV: ["top", "middle", "bottom"],
  riskMode: ["percent", "amount"],
  accountCurrency: ["Default", "USD", "EUR", "AUD", "GBP", "NZD", "CAD", "CHF", "HKD", "JPY", "NOK", "RUB", "SEK", "SGD", "TRY", "ZAR", "BTC", "ETH", "MYR", "KRW", "USDT", "INR"],
  statsPosition: ["end", "middle", "start", "auto"],
  profileVolumeMode: ["upDown", "total", "delta"],
  profilePlacement: ["left", "right"],
  profileRowLayout: ["rows", "ticksPerRow"],
  fibLevelsMode: ["values", "percents"],
  fibTextSide: ["left", "center", "right"],
  fibLabelSide: ["left", "center", "right"],
  fibTextVertical: ["top", "middle", "bottom"],
  fibLabelVertical: ["top", "middle", "bottom"],
};

/** Plain-object values a stored patch may carry (arrays excluded). */
const OBJECT_KEYS = new Set(["fibLevelColors", "fibLevelOpacities", "fibLevelTexts", "fibLevelStyles", "statsFields"]);

/**
 * Validate a stored style patch against its tool's schema: drop keys the
 * tool does not declare, drop values of the wrong shape (a non-boolean
 * toggle, a non-numeric width, an out-of-range enum, a non-object
 * stats checklist), clamp numbers to the schema range. Templates never
 * cross tools — a patch validated for one tool is only ever applied to
 * that tool.
 */
export function validateStylePatch(
  tool: string,
  style: Record<string, unknown>,
): Record<string, unknown> {
  const allowed = new Set(styleFieldKeysFor(tool));
  const schema = getToolSchema(tool as DrawingType);
  const kindOf = new Map(schema.fields.map((f) => [f.key, f.kind]));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(style)) {
    if (!allowed.has(key)) continue;
    if (value === undefined) continue;
    const enumValues = ENUM_VALUES[key];
    if (enumValues) {
      if (typeof value === "string" && enumValues.includes(value)) out[key] = value;
      continue;
    }
    if (key === "qtyPrecision") {
      if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10) out[key] = value;
      continue;
    }
    if (key === "fibLevelOrder") {
      if (Array.isArray(value)) out[key] = [...new Set(value.filter((n): n is number => typeof n === "number" && Number.isFinite(n)))];
      continue;
    }
    if (key === "fibLevels" || key === "positionStats") {
      if (Array.isArray(value)) out[key] = value;
      continue;
    }
    if (key === "fibLevelStyles") {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const styles: Record<string, unknown> = {};
        for (const [ratio, raw] of Object.entries(value)) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Number.isFinite(Number(ratio))) continue;
          const style = raw as {width?: unknown; lineStyle?: unknown};
          const clean: {width?: number; lineStyle?: DrawingLineStyle} = {};
          if (typeof style.width === "number" && Number.isFinite(style.width)) clean.width = sharpDrawingWidth(style.width);
          if (style.lineStyle === "solid" || style.lineStyle === "dashed" || style.lineStyle === "dotted") clean.lineStyle = style.lineStyle;
          if (Object.keys(clean).length) styles[ratio] = clean;
        }
        out[key] = styles;
      }
      continue;
    }
    if (OBJECT_KEYS.has(key)) {
      if (value !== null && typeof value === "object" && !Array.isArray(value)) out[key] = value;
      continue;
    }
    const clamp = numericClampFor(tool, key);
    if (clamp && typeof value === "number") {
      if (!Number.isFinite(value)) continue;
      out[key] = Math.min(clamp[1]!, Math.max(clamp[0]!, value));
      continue;
    }
    // Kind-driven shape checks for the remaining fields.
    switch (kindOf.get(key)) {
      case "toggle":
        if (typeof value === "boolean") out[key] = value;
        break;
      case "lineStyle":
        if (typeof value === "string" && ["solid", "dashed", "dotted"].includes(value)) out[key] = value;
        break;
      case "number":
      case "opacity":
      case "width":
      case "fontSize":
        if (typeof value === "number") out[key] = value;
        break;
      case "text":
      case "color":
        if (typeof value === "string") out[key] = value;
        break;
      default:
        out[key] = value;
    }
  }
  return out;
}
