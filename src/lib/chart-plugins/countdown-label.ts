import type { CanvasRenderingTarget2D } from "fancy-canvas";
import {
  type ISeriesApi,
  type ISeriesPrimitivePaneRenderer,
  type ISeriesPrimitivePaneView,
  MismatchDirection,
  type SeriesType,
} from "lightweight-charts";
import { PluginBase } from "./plugin-base";

/**
 * TradingView's price-scale labels for a series, drawn in place of
 * lightweight-charts' own last-value label (that one follows the last
 * *visible* bar, so the current price vanished while viewing history):
 *
 * - the current value, in a theme-colored 58x31 pill at the scale's right edge and
 *   always shown, with the "Countdown to bar close" as a high-contrast second line
 *   when there is one (a plain bar-coloured pill when no label colour is
 *   set, as the volume label needs);
 * - while the newest bar is off screen, the last visible bar's value too,
 *   outlined (background fill, border and text in that bar's colour) and
 *   moved clear of the filled label when they would overlap.
 */
export interface CountdownLabelState {
  text: string;
}

/** Real TradingView's last-price pill: 58 px wide, 31 px tall with countdown. */
export const LAST_PRICE_PILL_WIDTH = 58;
export const LAST_PRICE_PILL_HEIGHT = 31;
/** Pick the higher-contrast ink for the actual opaque label fill. */
export function priceLabelInk(fill: string): "dark" | "light" {
  const hex = solid(fill);
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return "light";
  const value = Number.parseInt(match[1]!, 16);
  const linear = (channel: number): number => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear((value >> 16) & 255) + 0.7152 * linear((value >> 8) & 255) + 0.0722 * linear(value & 255);
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? "dark" : "light";
}

function labelInk(fill: string, opts: SeriesLabelOptions): string {
  return priceLabelInk(fill) === "dark"
    ? opts.darkInk ?? "black"
    : opts.lightInk ?? "white";
}

export interface SeriesLabelOptions {
  fontFamily: string;
  /** Bar colours for OHLC series; histogram bars carry their own. */
  upColor?: string;
  downColor?: string;
  /**
   * Fill of the last-price pill (and the dotted price line's colour, set by
   * the caller): TradingView's Symbol-row "Value, line" colour — black by
   * default. When unset the pill keeps the newest bar's colour, as the
   * volume label does (its bars carry their own colours).
   */
  labelColor?: string;
  /** Resolved opaque foreground tokens, injected by the chart owner. */
  darkInk?: string;
  lightInk?: string;
  /** Chart background, the fill of the outlined label. */
  background: string;
  alignLabels?: boolean;
  /**
   * Label another series on this one's price scale: an overlay such as
   * volume has no scale of its own, and TradingView shows its labels here.
   */
  dataSeries?: ISeriesApi<SeriesType>;
  /**
   * Text drawn instead of the series value when the newest bar has none —
   * the volume label shows this ("N/A") when the feed carries no volume,
   * never a 0. The pill sits where a zero value would: the pane's bottom.
   */
  emptyText?: string;
  /**
   * Draw ONLY the empty-text pill above, and nothing when the newest bar
   * has a value. The volume label sets this: real TradingView shows no
   * volume label on the price axis, and a valued volume label lands on
   * the volume scale wherever the volume happens to sit — which can be
   * right on top of the black price pill, covering its price and
   * countdown (EURUSD 1h: a teal "9.44" over the "1.08778" pill). The
   * volume value itself is still shown in the Data window and the legend.
   */
  onlyEmpty?: boolean;
}

// lightweight-charts' label: 12px text with 3px above and below; TradingView
// adds a second 12px line for the countdown and keeps the 3px under it, so
// the pill is 31px tall. Measured on real TradingView (26 Nov 2026): the
// price line sits in the pill's TOP THIRD — 7px below the pill top, 23px
// above its bottom — with the price text centred 9px down from the top and
// the countdown 23px down; both lines left-aligned with 12px padding
// (top padding 5px, 6px between the lines, 4px at the bottom).
const FONT_SIZE = 12;
const HALF_LINE = 9;
const LINE_BOX = 18;
const COUNTDOWN_BOX = LAST_PRICE_PILL_HEIGHT;
/** The price line's distance below the countdown pill's top (TradingView). */
export const PILL_TOP_OFFSET = 7;
/** Price text centre below the pill top (5px padding + half the 8px line). */
const PRICE_TEXT_DY = 9;
const COUNTDOWN_DY = 2 * HALF_LINE + 5;
/** TradingView's left padding inside the pill (was 12; live re-measurement 26 Nov 2026: price text AA edge at +10, countdown at +9). */
const TEXT_LEFT = 10;

/** Geometry of a price pill for a price at `y` (CSS px, pane coordinates). */
export function pillBox(
  y: number,
  hasCountdown: boolean,
): { top: number; height: number; anchor: number; priceTextY: number; countdownTextY: number } {
  if (!hasCountdown) {
    // Single-line label: centred on the price, like the outlined
    // last-visible-bar label and the library's own last-value label.
    return { top: y - HALF_LINE, height: LINE_BOX, anchor: y, priceTextY: y, countdownTextY: y };
  }
  const top = y - PILL_TOP_OFFSET;
  return { top, height: COUNTDOWN_BOX, anchor: y, priceTextY: top + PRICE_TEXT_DY, countdownTextY: top + COUNTDOWN_DY };
}

interface Bar {
  time: unknown;
  open?: number;
  close?: number;
  value?: number;
  color?: string;
}

/** Remove alpha from supported picker colors so the contrast is predictable. */
function solid(color: string): string {
  const value = color.trim();
  const hex = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(value);
  if (hex) return "#" + hex[1];
  const short = /^#([0-9a-f]{3})(?:[0-9a-f])?$/i.exec(value);
  if (short) return "#" + short[1]!.split("").map((c) => c + c).join("");
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/i.exec(value);
  if (rgb) return "#" + rgb.slice(1, 4).map((c) => Math.min(255, Number(c)).toString(16).padStart(2, "0")).join("");
  if (value.toLowerCase() === "black") return "#000000";
  if (value.toLowerCase() === "white") return "#ffffff";
  return value;
}

interface LabelBox {
  /** Box top; the text line is centred HALF_LINE below it. */
  top: number;
  height: number;
  /**
   * The price the box marks (its anchor for the centre split and the
   * stacking order). Defaults to the text line's centre (top + HALF_LINE);
   * the countdown pill passes the price itself, which sits 7px below its
   * top rather than at the text centre.
   */
  anchor?: number;
  /** Absolute y of the price text centre (defaults to top + HALF_LINE). */
  priceTextY?: number;
  /** Absolute y of the countdown text centre (countdown pill only). */
  countdownTextY?: number;
}

/**
 * The price axis's label alignment (TradingView's, kept by lightweight-charts
 * as _fixLabelOverlap / recalculateOverlapping), on box tops: labels hugging
 * an edge are pulled inside; then the labels above the centre are stacked
 * upwards and those below downwards, nearest the centre first, each pushed
 * just clear of the one before, shifting a group back when it would run off
 * the scale and there is room behind it.
 */
export function alignLabels(boxes: LabelBox[], scaleHeight: number): void {
  for (const b of boxes) {
    if (b.top < 0 && b.top > -b.height) b.top = 0;
    if (b.top + b.height > scaleHeight && b.top < scaleHeight) b.top = scaleHeight - b.height;
  }
  const center = scaleHeight / 2;
  const anchor = (b: LabelBox) => b.anchor ?? b.top + HALF_LINE;
  const up = boxes.filter((b) => anchor(b) <= center).sort((a, b) => b.top - a.top);
  const down = boxes.filter((b) => anchor(b) > center).sort((a, b) => a.top - b.top);
  stack(up, 1, center, scaleHeight);
  stack(down, -1, center, scaleHeight);
}

function stack(boxes: LabelBox[], direction: 1 | -1, center: number, scaleHeight: number): void {
  if (boxes.length === 0) return;
  let groupStart = 0;
  let space = Math.max(0, direction === 1 ? center - boxes[0]!.top : boxes[0]!.top + boxes[0]!.height - center);
  for (let i = 1; i < boxes.length; i++) {
    const cur = boxes[i]!;
    const prev = boxes[i - 1]!;
    const overlap = direction === 1 ? cur.top + cur.height > prev.top : cur.top < prev.top + prev.height;
    if (!overlap) {
      groupStart = i;
      space = direction === 1 ? prev.top - (cur.top + cur.height) : cur.top - (prev.top + prev.height);
      continue;
    }
    cur.top = direction === 1 ? prev.top - cur.height : prev.top + prev.height;
    const out = direction === 1 ? -cur.top : cur.top + cur.height - scaleHeight;
    if (out > 0 && space > 0) {
      const shift = Math.min(out, space);
      for (let k = groupStart; k < boxes.length; k++) boxes[k]!.top += direction * shift;
      space -= shift;
    }
  }
}

class SeriesLabelsView implements ISeriesPrimitivePaneView {
  constructor(private readonly _source: CountdownLabel) {}

  // After the tick labels, before anything lightweight-charts labels itself.
  zOrder(): "normal" {
    return "normal";
  }

  renderer(): ISeriesPrimitivePaneRenderer {
    const src = this._source;
    const series = src.opts.dataSeries ?? src.series;
    const value = (b: Bar) => (b.close ?? b.value)!;
    const colorOf = (b: Bar) =>
      solid(b.color ?? ((b.close ?? 0) >= (b.open ?? 0) ? (src.opts.upColor ?? "#089981") : (src.opts.downColor ?? "#f23645")));
    const barAt = (index: number) => {
      const b = series.dataByIndex(index, MismatchDirection.NearestLeft) as Bar | null;
      return b && (b.close != null || b.value != null) ? b : null;
    };
    // Read at draw time so the labels move with every tick.
    const last = src.visible ? barAt(Number.MAX_SAFE_INTEGER) : null;
    const range = src.chart.timeScale().getVisibleLogicalRange();
    const edge = range ? barAt(Math.floor(range.to)) : null;
    const shown = last && edge && edge.time !== last.time ? edge : null;
    const format = series.priceFormatter();
    const countdown = src.state?.text ?? null;
    // No value for the newest bar (the volume label on a feed with no
    // volume): a pill with the empty text at the pane's bottom, where a
    // zero value would sit — never a fabricated 0. This takes precedence
    // over older bars in the series, so a stale volume never shows once
    // the current bar has none. Colour follows the attached series'
    // newest bar, as the volume pill's colour does.
    if (src.empty && src.opts.emptyText && src.visible) {
      const anchor = src.series.dataByIndex(Number.MAX_SAFE_INTEGER, MismatchDirection.NearestLeft) as Bar | null;
      const up = anchor == null || (anchor.close ?? 0) >= (anchor.open ?? 0);
      const fill = solid(up ? (src.opts.upColor ?? "#089981") : (src.opts.downColor ?? "#f23645"));
      const text = src.opts.emptyText;
      return {
        draw: (target: CanvasRenderingTarget2D) => {
          target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: h, verticalPixelRatio: v }) => {
            ctx.font = `${Math.round(FONT_SIZE * v)}px ${src.opts.fontFamily}`;
            ctx.textBaseline = "middle";
            const pillW = LAST_PRICE_PILL_WIDTH * h;
            const pillLeft = bitmapSize.width - pillW;
            const top = bitmapSize.height / v - LINE_BOX;
            const textX = Math.round(pillLeft + TEXT_LEFT * h);
            ctx.fillStyle = fill;
            ctx.fillRect(pillLeft, Math.round(top * v), pillW, Math.round(LINE_BOX * v));
            ctx.fillStyle = labelInk(fill, src.opts);
            ctx.fillText(text, textX, Math.round((top + HALF_LINE) * v));
          });
        },
      };
    }
    // A label with onlyEmpty draws nothing when the newest bar has a
    // value — see the option's comment (the volume label must not cover
    // the price pill). The empty pill above already returned.
    if (src.opts.onlyEmpty) return { draw: () => {} };
    return {
      draw: (target: CanvasRenderingTarget2D) => {
        if (!last) return;
        const yLast = series.priceToCoordinate(value(last));
        if (yLast === null) return;
        target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: h, verticalPixelRatio: v }) => {
          ctx.font = `${Math.round(FONT_SIZE * v)}px ${src.opts.fontFamily}`;
          ctx.textBaseline = "middle";
          const lastBox: LabelBox = pillBox(yLast, !!countdown);
          const yShown = shown ? series.priceToCoordinate(value(shown)) : null;
          const shownBox: LabelBox | null = yShown !== null ? pillBox(yShown, false) : null;
          // The pill is fixed-width and right-aligned at the scale's right
          // edge — never full-width, whatever the scale width is.
          // Fill the entire price scale, including the former left gap.
          const pillW = bitmapSize.width;
          const pillLeft = 0;
          const textX = Math.round(TEXT_LEFT * h);

          // ONE label only (TradingView, Phase 4 issue 5): when the newest
          // bar is off-screen the last visible bar's price is the label;
          // the live pill (price + countdown) belongs to the newest bar
          // only. Drawing both stacks two dark labels on nearly the same
          // y when the prices are close (the "1.09627 over 542" overlap
          // in Prtha's screenshot). So when the newest bar is off-screen,
          // draw only the outlined last-visible label.
          if (shown && shownBox) {
            if (src.opts.alignLabels !== false) alignLabels([shownBox], bitmapSize.height / v);
            const top = shownBox.top;
            const c = colorOf(shown);
            const y0 = Math.round(top * v);
            const boxH = Math.round(LINE_BOX * v);
            const lw = Math.max(1, Math.floor(h));
            ctx.fillStyle = src.opts.background;
            ctx.fillRect(pillLeft, y0, pillW, boxH);
            ctx.strokeStyle = c;
            ctx.lineWidth = lw;
            ctx.strokeRect(pillLeft + lw / 2, y0 + lw / 2, pillW - lw, boxH - lw);
            ctx.fillStyle = c;
            ctx.fillText(format.format(value(shown)), textX, Math.round((top + HALF_LINE) * v));
            return;
          }

          if (src.opts.alignLabels !== false) alignLabels([lastBox], bitmapSize.height / v);
          const shift = lastBox.top - pillBox(yLast, !!countdown).top;
          const lastTop = lastBox.top;
          const lastH = lastBox.height;
          // The filled pill: the Symbol-row label colour (theme accent by default),
          // never the bar's up/down colour — a down bar must not paint the
          // pill, or the row around it, red.
          const labelColor = src.opts.labelColor;
          const fill = labelColor ? solid(labelColor) : colorOf(last);
          ctx.fillStyle = fill;
          ctx.fillRect(pillLeft, Math.round(lastTop * v), pillW, Math.round(lastH * v));
          // Canvas does not inherit CSS text colors. Use the actual fill, including
          // user-selected colors, to keep both price and countdown readable.
          ctx.fillStyle = labelInk(fill, src.opts);
          ctx.fillText(format.format(value(last)), textX, Math.round(((lastBox.priceTextY ?? lastTop + HALF_LINE) + shift) * v));
          if (countdown) {
            ctx.fillText(countdown, textX, Math.round(((lastBox.countdownTextY ?? lastTop + COUNTDOWN_DY) + shift) * v));
          }
        });
      },
    };
  }
}

export class CountdownLabel extends PluginBase {
  state: CountdownLabelState | null = null;
  /** Off while bid / ask lines stand in for the last price. */
  visible = true;
  /** The newest bar has no value for this label (volume with no feed volume). */
  empty = false;
  private readonly _views = [new SeriesLabelsView(this)];

  constructor(readonly opts: SeriesLabelOptions) {
    super();
  }

  setState(state: CountdownLabelState | null): void {
    this.state = state;
    this.requestUpdate();
  }

  /** The newest bar has (or has not) a value: flips the label to the empty text. */
  setEmpty(empty: boolean): void {
    if (this.empty === empty) return;
    this.empty = empty;
    this.requestUpdate();
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.requestUpdate();
  }

  setAlignLabels(align: boolean): void {
    this.opts.alignLabels = align;
    this.requestUpdate();
  }

  /** A theme change recolours the labels in place. */
  setColors(colors: Partial<Pick<SeriesLabelOptions, "upColor" | "downColor" | "background" | "labelColor">>): void {
    Object.assign(this.opts, colors);
    this.requestUpdate();
  }

  priceAxisPaneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._views;
  }
}

/** TradingView's countdown text: "00:37", "12:05", "01:23:45", "2d 05h", "2M 5d". */
export function countdownText(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const pad = (n: number) => String(n).padStart(2, "0");
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d >= 30) return `${Math.floor(d / 30)}M ${d % 30}d`;
  if (d > 0) return `${d}d ${pad(h)}h`;
  if (h > 0) return `${pad(h)}:${pad(m)}:${pad(s % 60)}`;
  return `${pad(m)}:${pad(s % 60)}`;
}
