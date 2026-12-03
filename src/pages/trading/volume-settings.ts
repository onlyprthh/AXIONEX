// ── Volume indicator settings (A-031) ───────────────────────────────────────
// Live TradingView reference: ~/workspace/axionex-issues/A-031-tv-capture-volume.md
// (EURUSD 1h, 3 Dec 2026). Every default below is a fresh TV default from that
// capture. The module is pure: no React, no chart — every helper is unit
// tested in volume-indicator-a031.test.ts.

import type { AreaData, LineData, Time, WhitespaceData } from "lightweight-charts";
import { parseTimeframe } from "../../market/timeframes.ts";
import { withOpacity } from "../chart/colors.ts";
import type { ChartPreferences } from "../../hooks/useChartPreferences.ts";

/** TradingView's Volume plot-style list (Growing row selector). */
export const VOLUME_PLOT_STYLES = [
  "Line",
  "Line with breaks",
  "Step line",
  "Step line with breaks",
  "Step line with diamonds",
  "Histogram",
  "Cross",
  "Area",
  "Area with breaks",
  "Columns",
  "Circles",
] as const;
export type VolumePlotStyle = (typeof VOLUME_PLOT_STYLES)[number];

/** TradingView's Visibility-tab rows for Volume — all checked by default. */
export interface VolumeVisibility {
  ticks: boolean;
  secondsOn: boolean;
  seconds: [number, number];
  minutesOn: boolean;
  minutes: [number, number];
  hoursOn: boolean;
  hours: [number, number];
  daysOn: boolean;
  days: [number, number];
  weeksOn: boolean;
  weeks: [number, number];
  monthsOn: boolean;
  months: [number, number];
  ranges: boolean;
}

export const VOLUME_VISIBILITY_DEFAULTS: VolumeVisibility = {
  ticks: true,
  secondsOn: true,
  seconds: [1, 59],
  minutesOn: true,
  minutes: [1, 59],
  hoursOn: true,
  hours: [1, 24],
  daysOn: true,
  days: [1, 366],
  weeksOn: true,
  weeks: [1, 52],
  monthsOn: true,
  months: [1, 12],
  ranges: true,
};

export type VolumeLineStyle = "solid" | "dashed" | "dotted";

export interface VolumeSettings {
  /** MA Length (Inputs). */
  maLength: number;
  /** Color based on previous close (Inputs). */
  colorPrevClose: boolean;
  /** Growing bars: colour / opacity % / thickness 1–4 / line style. */
  growingColor: string;
  growingOpacity: number;
  growingWidth: number;
  growingStyle: VolumeLineStyle;
  /** Plot style (Growing row selector). */
  plotStyle: VolumePlotStyle;
  /** Falling bars: colour / opacity % / thickness 1–4 / line style. */
  fallingColor: string;
  fallingOpacity: number;
  fallingWidth: number;
  fallingStyle: VolumeLineStyle;
  /** Volume MA: on/off + line colour / opacity % / thickness 1–4 / plot style. */
  maEnabled: boolean;
  maColor: string;
  maOpacity: number;
  maWidth: number;
  maStyle: VolumePlotStyle;
  /** Precision: "Default" or "0"–"8". */
  precision: string;
  /** Labels on price scale / Values in status line (OUTPUT VALUES). */
  labelsOnPriceScale: boolean;
  valuesInStatusLine: boolean;
  /** Inputs in status line (INPUT VALUES). */
  inputsInStatusLine: boolean;
  /** Pane height, % of chart height. TV's default is ~16% (capture). */
  height: number;
  /** Visibility-tab rows. */
  visibility: VolumeVisibility;
}

/** TradingView's fresh Volume defaults (A-031 capture). */
export const VOLUME_TV_DEFAULTS: VolumeSettings = {
  maLength: 20,
  colorPrevClose: false,
  growingColor: "#26a69a",
  growingOpacity: 50,
  growingWidth: 1,
  growingStyle: "solid",
  plotStyle: "Columns",
  fallingColor: "#ef5350",
  fallingOpacity: 50,
  fallingWidth: 1,
  fallingStyle: "solid",
  maEnabled: false,
  maColor: "#2962FF",
  maOpacity: 100,
  maWidth: 1,
  maStyle: "Line",
  precision: "Default",
  labelsOnPriceScale: true,
  valuesInStatusLine: true,
  inputsInStatusLine: true,
  height: 16,
  visibility: VOLUME_VISIBILITY_DEFAULTS,
};

const clampNum = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const validHex = (value: unknown, fallback: string): string =>
  typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : fallback;

const validLineStyle = (value: unknown, fallback: VolumeLineStyle): VolumeLineStyle =>
  value === "solid" || value === "dashed" || value === "dotted" ? value : fallback;

const validPlotStyle = (value: unknown, fallback: VolumePlotStyle): VolumePlotStyle =>
  typeof value === "string" && (VOLUME_PLOT_STYLES as readonly string[]).includes(value)
    ? (value as VolumePlotStyle)
    : fallback;

const validPrecision = (value: unknown): string => {
  if (value === "Default") return "Default";
  if (typeof value === "string" && /^[0-8]$/.test(value)) return value;
  return "Default";
};

const validRange = (value: unknown, fallback: [number, number]): [number, number] => {
  if (Array.isArray(value) && value.length === 2) {
    const from = Number(value[0]);
    const to = Number(value[1]);
    if (Number.isFinite(from) && Number.isFinite(to) && from >= 0 && to >= from) {
      return [Math.floor(from), Math.floor(to)];
    }
  }
  return fallback;
};

/** Parse the stored volumeVisibility JSON; anything invalid falls back to all-on. */
export function parseVolumeVisibility(value: unknown): VolumeVisibility {
  const d = VOLUME_VISIBILITY_DEFAULTS;
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return d;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return d;
  const o = parsed as Record<string, unknown>;
  const bool = (key: string, fallback: boolean): boolean =>
    typeof o[key] === "boolean" ? (o[key] as boolean) : fallback;
  return {
    ticks: bool("ticks", d.ticks),
    secondsOn: bool("secondsOn", d.secondsOn),
    seconds: validRange(o.seconds, d.seconds),
    minutesOn: bool("minutesOn", d.minutesOn),
    minutes: validRange(o.minutes, d.minutes),
    hoursOn: bool("hoursOn", d.hoursOn),
    hours: validRange(o.hours, d.hours),
    daysOn: bool("daysOn", d.daysOn),
    days: validRange(o.days, d.days),
    weeksOn: bool("weeksOn", d.weeksOn),
    weeks: validRange(o.weeks, d.weeks),
    monthsOn: bool("monthsOn", d.monthsOn),
    months: validRange(o.months, d.months),
    ranges: bool("ranges", d.ranges),
  };
}

/** The pref fields Volume reads. All optional: a full ChartPreferences
 * supplies them, and the narrower LegendPreferences used by the status-line
 * snapshot only needs the precision — everything else falls back to the TV
 * defaults. */
export interface VolumePrefSource {
  volumeMaLength?: string;
  volumeColorPrevClose?: boolean;
  volumeGrowingColor?: string;
  volumeGrowingOpacity?: string;
  volumeGrowingWidth?: string;
  volumeGrowingStyle?: string;
  volumePlotStyle?: string;
  volumeFallingColor?: string;
  volumeFallingOpacity?: string;
  volumeFallingWidth?: string;
  volumeFallingStyle?: string;
  volumeMaEnabled?: boolean;
  volumeMaColor?: string;
  volumeMaOpacity?: string;
  volumeMaWidth?: string;
  volumeMaStyle?: string;
  volumePrecision?: string;
  volumeLabelsOnPriceScale?: boolean;
  showLegendVolume?: boolean;
  volumeInputsInStatusLine?: boolean;
  volumeHeight?: string;
  volumeVisibility?: string;
}

/**
 * Read the Volume settings from chart prefs. Missing keys fall back to the TV
 * defaults — the owner's existing saved settings are never rewritten by this
 * read. "Values in status line" reads the existing showLegendVolume pref
 * (his saved value wins over TV's on).
 */
export function volumeSettingsFromPrefs(prefs: VolumePrefSource): VolumeSettings {
  const d = VOLUME_TV_DEFAULTS;
  return {
    maLength: clampNum(prefs.volumeMaLength, 1, 500, d.maLength),
    colorPrevClose: prefs.volumeColorPrevClose ?? d.colorPrevClose,
    growingColor: validHex(prefs.volumeGrowingColor, d.growingColor),
    growingOpacity: clampNum(prefs.volumeGrowingOpacity, 0, 100, d.growingOpacity),
    growingWidth: clampNum(prefs.volumeGrowingWidth, 1, 4, d.growingWidth),
    growingStyle: validLineStyle(prefs.volumeGrowingStyle, d.growingStyle),
    plotStyle: validPlotStyle(prefs.volumePlotStyle, d.plotStyle),
    fallingColor: validHex(prefs.volumeFallingColor, d.fallingColor),
    fallingOpacity: clampNum(prefs.volumeFallingOpacity, 0, 100, d.fallingOpacity),
    fallingWidth: clampNum(prefs.volumeFallingWidth, 1, 4, d.fallingWidth),
    fallingStyle: validLineStyle(prefs.volumeFallingStyle, d.fallingStyle),
    maEnabled: prefs.volumeMaEnabled ?? d.maEnabled,
    maColor: validHex(prefs.volumeMaColor, d.maColor),
    maOpacity: clampNum(prefs.volumeMaOpacity, 0, 100, d.maOpacity),
    maWidth: clampNum(prefs.volumeMaWidth, 1, 4, d.maWidth),
    maStyle: validPlotStyle(prefs.volumeMaStyle, d.maStyle),
    precision: validPrecision(prefs.volumePrecision),
    labelsOnPriceScale: prefs.volumeLabelsOnPriceScale ?? d.labelsOnPriceScale,
    valuesInStatusLine: prefs.showLegendVolume ?? d.valuesInStatusLine,
    inputsInStatusLine: prefs.volumeInputsInStatusLine ?? d.inputsInStatusLine,
    height: clampNum(prefs.volumeHeight, 5, 75, d.height),
    visibility: parseVolumeVisibility(prefs.volumeVisibility),
  };
}

/** Write Volume settings back to chart prefs (partial patch for updateChartPreferences). */
export function volumeSettingsToPrefsPatch(
  settings: VolumeSettings,
  volumeOn: boolean,
): Partial<ChartPreferences> {
  return {
    showVolume: volumeOn,
    volumeMaLength: String(settings.maLength),
    volumeColorPrevClose: settings.colorPrevClose,
    volumeGrowingColor: settings.growingColor,
    volumeGrowingOpacity: String(settings.growingOpacity),
    volumeGrowingWidth: String(settings.growingWidth),
    volumeGrowingStyle: settings.growingStyle,
    volumePlotStyle: settings.plotStyle,
    volumeFallingColor: settings.fallingColor,
    volumeFallingOpacity: String(settings.fallingOpacity),
    volumeFallingWidth: String(settings.fallingWidth),
    volumeFallingStyle: settings.fallingStyle,
    volumeMaEnabled: settings.maEnabled,
    volumeMaColor: settings.maColor,
    volumeMaOpacity: String(settings.maOpacity),
    volumeMaWidth: String(settings.maWidth),
    volumeMaStyle: settings.maStyle,
    volumePrecision: settings.precision,
    volumeLabelsOnPriceScale: settings.labelsOnPriceScale,
    showLegendVolume: settings.valuesInStatusLine,
    volumeInputsInStatusLine: settings.inputsInStatusLine,
    volumeHeight: String(settings.height),
    volumeVisibility: JSON.stringify(settings.visibility),
  };
}

/** The histogram bar colours (opacity applied) for the current settings. */
export function volumeHistogramColors(settings: VolumeSettings): { up: string; down: string } {
  return {
    up: withOpacity(settings.growingColor, settings.growingOpacity / 100),
    down: withOpacity(settings.fallingColor, settings.fallingOpacity / 100),
  };
}

/** Whether a bar is a growing bar. With "Color based on previous close" on,
 * the bar's close is compared against the previous bar's close instead of its
 * own open. */
export function isVolumeBarGrowing(
  close: number,
  open: number,
  prevClose: number | undefined,
  colorPrevClose: boolean,
): boolean {
  return colorPrevClose ? close >= (prevClose ?? open) : close >= open;
}

/** The histogram colour for one bar under the current settings. */
export function volumeBarColor(
  close: number,
  open: number,
  prevClose: number | undefined,
  settings: VolumeSettings,
): string {
  const colors = volumeHistogramColors(settings);
  return isVolumeBarGrowing(close, open, prevClose, settings.colorPrevClose) ? colors.up : colors.down;
}

export interface VolumeBar {
  time: Time;
  volume: number | null;
}

/** SMA of volume over `length` bars. A point is emitted only when its window
 * is full of present values — a missing-volume bar breaks the line. */
export function volumeMaPoints(bars: readonly VolumeBar[], length: number): LineData<Time>[] {
  const n = Math.max(1, Math.floor(length));
  const out: LineData<Time>[] = [];
  let sum = 0;
  let count = 0;
  const window: number[] = [];
  for (const bar of bars) {
    if (bar.volume == null) {
      window.length = 0;
      sum = 0;
      count = 0;
      continue;
    }
    window.push(bar.volume);
    sum += bar.volume;
    count += 1;
    if (count > n) {
      sum -= window.shift()!;
      count = n;
    }
    if (count === n) out.push({ time: bar.time, value: sum / n });
  }
  return out;
}

/** Line/Area data for the volume values: a whitespace point where a bar has
 * no volume, so "Line with breaks" / "Area with breaks" actually break.
 * A bar's histogram colour is carried per point, so the line follows the
 * growing/falling colours like TV's line plot does. */
export function volumeLinePoints(
  bars: readonly (VolumeBar & { color?: string })[],
): (LineData<Time> | WhitespaceData<Time>)[] {
  return bars.map((bar) =>
    bar.volume == null
      ? { time: bar.time }
      : bar.color
        ? { time: bar.time, value: bar.volume, color: bar.color }
        : { time: bar.time, value: bar.volume },
  );
}

/** MA points as Area data (same values as the MA line). */
export function volumeMaAreaPoints(bars: readonly VolumeBar[], length: number): AreaData<Time>[] {
  return volumeMaPoints(bars, length).map((p) => ({ time: p.time, value: p.value }));
}

/** Which lightweight-charts series renders a plot style. lightweight-charts
 * v4 has no step lines, cross markers, diamonds or point circles, so those
 * variants render as plain lines — the selector still offers TV's full list
 * and the value is stored. */
export function plotStyleSeries(plotStyle: VolumePlotStyle): "histogram" | "line" | "area" {
  switch (plotStyle) {
    case "Area":
    case "Area with breaks":
      return "area";
    case "Columns":
    case "Histogram":
      return "histogram";
    default:
      return "line";
  }
}

/** The MA plot style maps the same way (line unless an Area variant). */
export function maPlotStyleSeries(plotStyle: VolumePlotStyle): "line" | "area" {
  return plotStyle === "Area" || plotStyle === "Area with breaks" ? "area" : "line";
}

/**
 * Whether Volume shows on a timeframe under its Visibility-tab rows — the
 * same per-interval rule as isDrawingVisibleOn. Ticks / Seconds / Ranges
 * have no chart in this terminal, so those rows never hide anything here.
 */
export function isVolumeVisibleOn(timeframe: string, visibility: VolumeVisibility): boolean {
  const p = parseTimeframe(timeframe);
  if (!p) return true;
  const enabled =
    p.unit === "m"
      ? visibility.minutesOn
      : p.unit === "h"
        ? visibility.hoursOn
        : p.unit === "d"
          ? visibility.daysOn
          : p.unit === "w"
            ? visibility.weeksOn
            : visibility.monthsOn;
  if (enabled === false) return false;
  const range =
    p.unit === "m"
      ? visibility.minutes
      : p.unit === "h"
        ? visibility.hours
        : p.unit === "d"
          ? visibility.days
          : p.unit === "w"
            ? visibility.weeks
            : visibility.months;
  return p.n >= range[0] && p.n <= range[1];
}

/**
 * The price scale's margins with the volume band reserved. When Volume is
 * shown, the bottom margin grows by the pane height, so the candles sit
 * above the volume band (no overlap, like TV's separate pane); hiding
 * Volume drops the extra margin and the chart expands into the freed space.
 */
export function priceScaleMarginsForVolume(
  topMarginPct: number,
  bottomMarginPct: number,
  volumeHeightPct: number,
  showVolume: boolean,
): { top: number; bottom: number } {
  return {
    top: topMarginPct / 100,
    bottom: (bottomMarginPct + (showVolume ? volumeHeightPct : 0)) / 100,
  };
}

/** The volume scale's own margins: the band at the bottom of the pane. */
export function volumeScaleMargins(volumeHeightPct: number): { top: number; bottom: number } {
  return { top: 1 - volumeHeightPct / 100, bottom: 0 };
}
