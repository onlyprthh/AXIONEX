import { crispStrokeCenter, tvDash } from "./geometry";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { DEFAULT_DRAWING_STROKE, DRAWING_SELECTION_ACCENT, normalizeDrawingStrokeWidths, sharpDrawingWidth, type DrawingLineStyle } from "../../../pages/trading/constants";
import { POSITION_DEFAULTS, formatQty, positionOutcome, positionSizing, positionStatEnabled, trimNumber, type PositionStatKey } from "./position-math";
import type { DrawCtxInfo, ResolvedEntry, ResolvedFibLevel } from "./types";
import { horizontalTextGap, renderDrawingLabel, trendlineTextGap } from "./drawingtext";
import { renderFibTool } from "./fibtools";
import { renderLineTool } from "./linetools";
import { renderMeasureTool } from "./measuretools";
import { renderShapeTool } from "./shapetools";
import { imageCorners, renderAnnotationTool } from "./annotationtools";
import { renderIconTool } from "./icontools";
import { renderPattern } from "./patterns";

/**
 * The one handle system for every drawing tool. Real TradingView's
 * selected-drawing handles measure 9-11px across with a ~2px bright-blue
 * outline and a muted graphite fill — measured live 26 Nov 2026 (anchor
 * at (141..149, 252..260) on real TV EURUSD 1h) and again 27 Nov 2026 on a
 * rectangle (4 corner circles + 4 edge-midpoint squares). Every handle is
 * the same blue whatever the drawing's own colour is. Hover produces no
 * visible change on real TV, so there is deliberately no hover variant.
 */
const HANDLE_RADIUS = 4.5;
const HANDLE_FILL = "#202631";
const HANDLE_COLOR = DRAWING_SELECTION_ACCENT;
const HANDLE_LINE_WIDTH = 1.25;
const LINE_WIDTH = DEFAULT_DRAWING_STROKE;
// TradingView fills fib bands at transparency 80.
const FIB_BAND_ALPHA = 0.2;
const RECT_FILL_ALPHA = 0.14;

interface BPt {
  x: number;
  y: number;
}

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})(?:[a-f\d]{2})?$/i.exec(hex);
  if (!m) return hex;
  return `rgba(${parseInt(m[1]!, 16)}, ${parseInt(m[2]!, 16)}, ${parseInt(m[3]!, 16)}, ${alpha})`;
}

function toBitmap(scope: BitmapCoordinatesRenderingScope, x: number, y: number): BPt {
  return {
    x: Math.round(x * scope.horizontalPixelRatio),
    y: Math.round(y * scope.verticalPixelRatio),
  };
}

function showHandles(e: ResolvedEntry): boolean {
  return e.state === "hovered" || e.state === "selected";
}

// Dash pattern (media px) for each drawing line style, scaled by the width as TradingView does.
function dashFor(style: DrawingLineStyle | undefined, width: number = LINE_WIDTH): readonly number[] | undefined {
  const dash = tvDash(style, width);
  return dash.length ? dash : undefined;
}

function applyDash(
  scope: BitmapCoordinatesRenderingScope,
  dash: readonly number[] | undefined,
): void {
  if (!dash) return;
  scope.context.setLineDash(dash.map((v) => v * scope.horizontalPixelRatio));
}

function strokeLine(
  scope: BitmapCoordinatesRenderingScope,
  a: BPt,
  b: BPt,
  color: string,
  widthMedia: number,
  dash?: readonly number[],
): void {
  const ctx = scope.context;
  ctx.save();
  ctx.strokeStyle = color;
  const vertical = a.x === b.x;
  const horizontal = a.y === b.y;
  ctx.lineWidth = widthMedia * (vertical ? scope.horizontalPixelRatio : scope.verticalPixelRatio);
  applyDash(scope, dash);
  ctx.beginPath();
  const x = vertical ? crispStrokeCenter(a.x, ctx.lineWidth) : null;
  const y = horizontal ? crispStrokeCenter(a.y, ctx.lineWidth) : null;
  ctx.moveTo(x ?? a.x, y ?? a.y);
  ctx.lineTo(x ?? b.x, y ?? b.y);
  ctx.stroke();
  ctx.restore();
}

function drawHandle(scope: BitmapCoordinatesRenderingScope, p: BPt): void {
  const ctx = scope.context;
  ctx.save();
  ctx.beginPath();
  ctx.arc(p.x, p.y, HANDLE_RADIUS * scope.horizontalPixelRatio, 0, Math.PI * 2);
  ctx.fillStyle = HANDLE_FILL;
  ctx.fill();
  ctx.lineWidth = HANDLE_LINE_WIDTH * scope.horizontalPixelRatio;
  ctx.strokeStyle = HANDLE_COLOR;
  ctx.stroke();
  ctx.restore();
}

export function renderEntry(
  scope: BitmapCoordinatesRenderingScope,
  e: ResolvedEntry,
  info: DrawCtxInfo,
): void {
  if (e.unresolved) return;
  const d = normalizeDrawingStrokeWidths(e.d);
  e = d === e.d ? e : {...e,d};
  switch (e.d.type) {
    case "trendline":
      renderTrendline(scope, e, info);
      break;
    case "horizontal":
      renderHorizontal(scope, e);
      break;
    case "rectangle":
      renderRectangle(scope, e);
      break;
    case "fibonacci":
      renderFibonacci(scope, e);
      break;
    case "position":
      renderPosition(scope, e, info);
      break;
    case "vertical":
      renderVertical(scope, e);
      break;
    case "channel":
      renderChannel(scope, e);
      break;
    case "ellipse":
      renderEllipse(scope, e);
      break;
    case "arrow":
      // TradingView's Arrow is a trendline sibling (its own help page,
      // read 28 Nov 2026): same line, midpoint handle, middle-point dot,
      // stats box and alert badge — only the right end defaults to an
      // arrowhead, so a legacy arrow without the field keeps its head.
      renderTrendline(scope, e, info, true);
      break;
    case "triangle":
      renderTriangle(scope, e);
      break;
    case "text":
      renderText(scope, e);
      break;
    case "fibextension":
      renderFibonacci(scope, e);
      break;
    case "brush":
    case "highlighter":
      renderBrush(scope, e);
      break;
    case "xabcd":
    case "cypher":
    case "abcd":
    case "headshoulders":
    case "trianglepattern":
    case "threedrives":
    case "elliottimpulse":
    case "elliottcorrection":
    case "elliotttriangle":
    case "elliottdouble":
    case "elliotttriple":
      renderPattern(scope, e, e.state === "preview");
      if (showHandles(e)) for (const p of e.pts ?? []) drawHandle(scope, toBitmap(scope, p.x, p.y));
      break;
    case "horzray":
    case "crossline":
    case "trendangle":
    case "flatbottom":
    case "disjointchannel":
    case "regression":
    case "pitchfork":
    case "schiffpitchfork":
    case "modschiffpitchfork":
    case "insidepitchfork":
    case "cycliclines":
    case "timecycles":
    case "sineline":
      renderLineTool(scope, e, info);
      if (showHandles(e)) for (const p of e.pts ?? []) drawHandle(scope, toBitmap(scope, p.x, p.y));
      break;
    case "fibextension3":
    case "fibchannel":
    case "fibtimezone":
    case "fibspeedfan":
    case "fibtime":
    case "fibcircles":
    case "fibspiral":
    case "fibarcs":
    case "fibwedge":
    case "pitchfan":
    case "gannbox":
    case "gannfixed":
    case "gannsquare":
    case "gannfan":
      renderFibTool(scope, e, info);
      if (showHandles(e)) {
        const pts = e.pts ?? [];
        // The Gann box also has handles on its other two corners.
        const handles = e.d.type === "gannbox" && pts.length === 2 ? [...pts, { x: pts[0]!.x, y: pts[1]!.y }, { x: pts[1]!.x, y: pts[0]!.y }] : pts;
        for (const p of handles) drawHandle(scope, toBitmap(scope, p.x, p.y));
      }
      break;
    case "forecast":
    case "barspattern":
    case "ghostfeed":
    case "sector":
    case "anchoredvwap":
    case "frvp":
    case "avp":
    case "pricerange":
    case "daterange":
    case "datepricerange":
      renderMeasureTool(scope, e, info);
      if (showHandles(e)) for (const p of e.pts ?? []) drawHandle(scope, toBitmap(scope, p.x, p.y));
      break;
    case "arrowmarker":
    case "arrowup":
    case "arrowdown":
    case "rotatedrect":
    case "path":
    case "circle":
    case "polyline":
    case "arc":
    case "curve":
    case "doublecurve":
      renderShapeTool(scope, e);
      if (showHandles(e)) {
        // Anchors are circles; control points are squares, so the handle
        // that bends the curve is visually distinct (TV glyph unverified).
        for (const p of e.pts ?? []) drawHandle(scope, toBitmap(scope, p.x, p.y));
        for (const p of e.controlPts ?? []) drawSquareHandle(scope, toBitmap(scope, p.x, p.y));
      }
      break;
    case "textnote":
    case "pricenote":
    case "pin":
    case "table":
    case "callout":
    case "comment":
    case "pricelabel":
    case "signpost":
    case "flagmark":
      renderAnnotationTool(scope, e, info);
      if (showHandles(e)) for (const p of e.pts ?? []) drawHandle(scope, toBitmap(scope, p.x, p.y));
      break;
    case "image": {
      renderAnnotationTool(scope, e, info);
      const c = e.pts?.[0];
      if (e.state === "selected" && c && e.d.cssWidth && e.d.cssHeight) {
        for (const q of imageCorners(c, e.d.cssWidth, e.d.cssHeight)) drawHandle(scope, toBitmap(scope, q.x, q.y));
      }
      break;
    }
    case "icon":
    case "emoji":
      for (const p of renderIconTool(scope, e, info)) drawHandle(scope, toBitmap(scope, p.x, p.y));
      break;
    default:
      break;
  }
  // Text tools draw their label on top (trendline at its right end,
  // rectangle centred, "+ Add text" when a selected rectangle is empty).
  renderDrawingLabel(scope, e);
}

// ── Parity tools: vertical / channel / shapes / text ─────────────────────────

// Brush: the stroke as a smooth round-jointed line, with handles at both ends
// while hovered or selected.
function renderBrush(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  const pts = e.pts ?? [];
  if (pts.length < 2) return;
  const ctx = scope.context;
  ctx.save();
  ctx.beginPath();
  const first = toBitmap(scope, pts[0]!.x, pts[0]!.y);
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < pts.length; i++) {
    const b = toBitmap(scope, pts[i]!.x, pts[i]!.y);
    ctx.lineTo(b.x, b.y);
  }
  ctx.strokeStyle = e.d.color;
  ctx.lineWidth = (e.d.width ?? 2) * scope.horizontalPixelRatio;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  applyDash(scope, dashFor(e.d.lineStyle, e.d.width ?? LINE_WIDTH));
  ctx.stroke();
  ctx.restore();
  if (showHandles(e)) {
    drawHandle(scope, first);
    const last = pts[pts.length - 1]!;
    drawHandle(scope, toBitmap(scope, last.x, last.y));
  }
}

function renderVertical(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null) return;
  const x = Math.round(e.x1 * scope.horizontalPixelRatio);
  strokeLine(
    scope,
    { x, y: 0 },
    { x, y: scope.bitmapSize.height },
    e.d.color,
    e.d.width ?? 1.5,
    dashFor(e.d.lineStyle, e.d.width ?? LINE_WIDTH),
  );
  if (showHandles(e)) {
    drawHandle(scope, { x, y: Math.round(scope.bitmapSize.height / 2) });
  }
}

// Parallel channel: the main anchor line plus a copy offset by (price3 − price1),
// with a translucent fill between them. The offset line runs through the
// offset anchor (x3, y3), parallel to the main line (M4): the old code
// started it at (x1, y3), so dragging the offset handle sideways changed
// the stored time3 without moving anything on screen. A legacy channel
// without time3 falls back to the main line's x, as before.
function renderChannel(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return;
  if (e.y3 == null) return;
  const x3 = e.x3 ?? e.x1;
  const dx = e.x2 - e.x1;
  const dy = e.y2 - e.y1;
  const a1 = toBitmap(scope, e.x1, e.y1);
  const b1 = toBitmap(scope, e.x2, e.y2);
  const a2 = toBitmap(scope, x3, e.y3);
  const b2 = toBitmap(scope, x3 + dx, e.y3 + dy);
  const ctx = scope.context;
  ctx.save();
  ctx.fillStyle = hexToRgba(e.d.fillColor ?? e.d.color, e.d.fillOpacity ?? 0.1);
  ctx.beginPath();
  ctx.moveTo(a1.x, a1.y);
  ctx.lineTo(b1.x, b1.y);
  ctx.lineTo(b2.x, b2.y);
  ctx.lineTo(a2.x, a2.y);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  const dash = dashFor(e.d.lineStyle, e.d.width ?? LINE_WIDTH);
  strokeLine(scope, a1, b1, e.d.color, e.d.width ?? LINE_WIDTH, dash);
  strokeLine(scope, a2, b2, e.d.color, e.d.width ?? LINE_WIDTH, dash);
  if (showHandles(e)) {
    drawHandle(scope, a1);
    drawHandle(scope, b1);
    drawHandle(scope, a2);
  }
}

function renderEllipse(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return;
  const a = toBitmap(scope, e.x1, e.y1);
  const b = toBitmap(scope, e.x2, e.y2);
  const ctx = scope.context;
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
  ctx.fillStyle = hexToRgba(e.d.fillColor ?? e.d.color, e.d.fillOpacity ?? RECT_FILL_ALPHA);
  ctx.fill();
  ctx.strokeStyle = e.d.color;
  ctx.lineWidth = sharpDrawingWidth(e.d.width) * scope.verticalPixelRatio;
  applyDash(scope, dashFor(e.d.lineStyle, e.d.width ?? LINE_WIDTH));
  ctx.stroke();
  ctx.restore();
  if (showHandles(e)) drawRectHandles(scope, a, b);
}

function drawArrowhead(
  scope: BitmapCoordinatesRenderingScope,
  from: BPt,
  to: BPt,
  color: string,
): void {
  const ctx = scope.context;
  const ang = Math.atan2(to.y - from.y, to.x - from.x);
  const len = 12 * scope.horizontalPixelRatio;
  const spread = Math.PI / 7;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - len * Math.cos(ang - spread), to.y - len * Math.sin(ang - spread));
  ctx.lineTo(to.x - len * Math.cos(ang + spread), to.y - len * Math.sin(ang + spread));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function renderTriangle(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return;
  const a = toBitmap(scope, e.x1, e.y1);
  const b = toBitmap(scope, e.x2, e.y2);
  const ctx = scope.context;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo((a.x + b.x) / 2, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.lineTo(a.x, b.y);
  ctx.closePath();
  ctx.fillStyle = hexToRgba(e.d.fillColor ?? e.d.color, e.d.fillOpacity ?? RECT_FILL_ALPHA);
  ctx.fill();
  ctx.strokeStyle = e.d.color;
  ctx.lineWidth = (e.d.width ?? 1.5) * scope.verticalPixelRatio;
  applyDash(scope, dashFor(e.d.lineStyle, e.d.width ?? LINE_WIDTH));
  ctx.stroke();
  ctx.restore();
  if (showHandles(e)) {
    drawHandle(scope, a);
    drawHandle(scope, b);
  }
}

function textFont(d: ResolvedEntry["d"], sizePx: number): string {
  const style = d.italic ? "italic " : "";
  const weight = d.bold ? "bold " : "";
  return `${style}${weight}${Math.round(sizePx)}px sans-serif`;
}

function renderText(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null) return;
  const ctx = scope.context;
  const hpr = scope.horizontalPixelRatio;
  const size = (e.d.fontSize ?? 14) * scope.verticalPixelRatio;
  const lines = (e.d.text ?? "Text").split("\n");
  const at = toBitmap(scope, e.x1, e.y1);
  const lineH = size * 1.3;
  const pad = 4 * hpr;

  ctx.save();
  ctx.font = textFont(e.d, size);
  ctx.textBaseline = "top";

  const textW = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const boxW = textW + pad * 2;
  const boxH = lines.length * lineH + pad * 2;
  const bx = at.x - pad;
  const by = at.y - pad;

  if (e.d.textBg) {
    ctx.fillStyle = e.d.textBgColor ?? "#1e222d";
    ctx.fillRect(bx, by, boxW, boxH);
  }
  if (e.d.textBorder) {
    ctx.strokeStyle = e.d.textBorderColor ?? e.d.color;
    ctx.lineWidth = hpr;
    ctx.strokeRect(bx, by, boxW, boxH);
  }

  ctx.fillStyle = e.d.color;
  lines.forEach((l, i) => ctx.fillText(l, at.x, at.y + i * lineH));

  if (showHandles(e)) {
    ctx.strokeStyle = e.d.color;
    ctx.lineWidth = hpr;
    ctx.setLineDash([3 * hpr, 3 * hpr]);
    ctx.strokeRect(bx, by, boxW, boxH);
  }
  ctx.restore();
}

// ── Position tool (long/short risk-reward) ───────────────────────────────────
// TradingView's look (owner's TV video, 3 Dec 2026 — measured, not the
// A-029 capture, which wrongly said there was no dotted line): two stacked
// translucent boxes (profit #089981 20%, stop #f23645 20%), thin SOLID grey
// lines (#808080, 1px) for the entry line and both level edges, solid
// price-axis tags (target teal, entry grey, stop red), stats pills only
// while selected/hovered (or "Always show stats"), and 4 handles when
// selected (white squares with a blue outline, blue circle at the entry's
// left end). The boxes are TWO-TONE: the stretch from the entry to the
// trade's mark (current price while open, target/stop once closed) is the
// zone colour at its set opacity, the rest of the zone at half opacity. A
// DASHED diagonal runs from the entry point to that same mark — the right
// edge at the current price while open, the first bar that touched the
// target/stop once closed — with no arrowhead and no title text on the
// chart. The old entry→close dashed path with its 12px arrowhead was ours
// and is gone; TV's diagonal is the one described here.

const POS_PROFIT = "#089981";
const POS_STOP = "#f23645";
const POS_LINES = "#808080";
// TV's stats pills are NOT the zone colours: the video measures a dark
// slate teal for the target / profitable-PnL pill and a dark red for the
// stop / losing-PnL pill. They are TV's fixed label colours, so they do
// not follow a customised zone colour (known limitation).
const POS_TARGET_PILL = "#3f6870";
const POS_STOP_PILL = "#680d20";
// The unplayed half of a zone renders at half its set opacity.
const POS_UNPLAYED_ALPHA = 0.5;
const POS_FONT = "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";

function renderPosition(
  scope: BitmapCoordinatesRenderingScope,
  e: ResolvedEntry,
  info: DrawCtxInfo,
): void {
  const { x1, x2, y1, d } = e;
  if (x1 === null || x2 === null || y1 === null) return;
  if (d.stopPrice == null || d.targetPrice == null) return;
  // P8: a level off the visible scale must not make the whole tool
  // vanish. A null coordinate means the price is outside the pane: place
  // it just past the edge it left through (from the visible price bounds),
  // so the entry line and the visible zone still draw.
  const paneH = info.paneHeight ?? scope.mediaSize.height;
  const yForLevel = (price: number, fallback: number | null): number => {
    const y = info.priceToY?.(price) ?? fallback;
    if (y !== null && y !== undefined) return y;
    const topPrice = info.yToPrice?.(0);
    const botPrice = info.yToPrice?.(paneH);
    if (topPrice != null && botPrice != null) {
      if (price >= Math.max(topPrice, botPrice)) return -40;
      if (price <= Math.min(topPrice, botPrice)) return paneH + 40;
    }
    return price > d.price ? -40 : paneH + 40;
  };
  const yStop = yForLevel(d.stopPrice, e.yStop ?? null);
  const yTarget = yForLevel(d.targetPrice, e.yTarget ?? null);
  const xa = Math.min(x1, x2);
  const xb = Math.max(x1, x2);
  const input = {
    side: d.side === "short" ? ("short" as const) : ("long" as const),
    entry: d.price,
    stop: d.stopPrice,
    target: d.targetPrice,
    accountSize: d.accountSize,
    lotSize: d.lotSize,
    riskPct: d.riskPct,
    riskMode: d.riskMode,
    riskAmount: d.riskAmount,
    leverage: d.leverage,
    pointValue: d.pointValue,
  };
  const bars = info.bars();
  const t1 = Math.min(d.time ?? 0, d.time2 ?? 0);
  const t2 = Math.max(d.time ?? 0, d.time2 ?? 0);
  // TradingView: Open PnL with no bars inside the box uses the close of the
  // last bar at or before the box's right edge — not the series' last close,
  // which may sit after the box (a box drawn on history would otherwise
  // show future data as its outcome).
  let lastPrice: number | null = null;
  for (const b of bars) {
    if (b.time <= t2) lastPrice = b.close;
    else break;
  }
  // A-042: the live current price is the series' latest bar close —
  // series.update() refreshes it on every tick, and the primitive repaints
  // per data change — not the last bar close inside the box, which froze
  // at the box's fixed right edge while the candles moved. The diagonal,
  // the two-tone split and the Open PnL all derive from the one outcome,
  // so they stay perfectly synced on the same live price.
  const livePrice = bars.length ? bars[bars.length - 1]!.close : null;
  const outcome = positionOutcome(input, t1, t2, bars, lastPrice, livePrice);
  // TV's Stop Color and Target Color rows each carry their own opacity
  // (live-TV settings test, 29 Nov 2026). A saved position carrying the
  // old global fillOpacity but no per-zone opacity renders identically —
  // fillOpacity is the fallback for both zones.
  const profitAlpha = d.positionProfitOpacity ?? d.fillOpacity ?? 0.2;
  const stopAlpha = d.positionStopOpacity ?? d.fillOpacity ?? 0.2;
  // Two-tone fills (owner's TV video, 3 Dec 2026): the stretch from the
  // entry to the trade's mark — the current price while open, the
  // target/stop once closed — is the zone colour at its set opacity; the
  // rest of the zone is the same colour at half opacity. A long in profit
  // has its profit box split at the current price and its stop box all
  // light; a long closed by its target has its profit box all dark.
  const yProg = yForLevel(outcome.closePrice, null);
  posFillSplit(scope, xa, xb, y1, yTarget, yProg, hexToRgba(d.positionProfitColor ?? POS_PROFIT, profitAlpha), hexToRgba(d.positionProfitColor ?? POS_PROFIT, profitAlpha * POS_UNPLAYED_ALPHA));
  posFillSplit(scope, xa, xb, y1, yStop, yProg, hexToRgba(d.positionStopColor ?? POS_STOP, stopAlpha), hexToRgba(d.positionStopColor ?? POS_STOP, stopAlpha * POS_UNPLAYED_ALPHA));

  // The three lines — entry, target edge, stop edge — are all the Style-tab
  // Lines row (TV: #808080, solid, thinnest by default), never the zone
  // colours and never dashed.
  const lineColor = d.color ?? POS_LINES;
  const lineWidth = d.width ?? 1;
  const lineDash = dashFor(d.lineStyle, lineWidth);
  strokeLine(scope, toBitmap(scope, xa, yTarget), toBitmap(scope, xb, yTarget), lineColor, lineWidth, lineDash);
  strokeLine(scope, toBitmap(scope, xa, yStop), toBitmap(scope, xb, yStop), lineColor, lineWidth, lineDash);
  strokeLine(scope, toBitmap(scope, xa, y1), toBitmap(scope, xb, y1), lineColor, lineWidth, lineDash);

  // TV's dashed progress line (owner's TV video, 3 Dec 2026): from the
  // entry point to the trade's mark — the right edge at the current price
  // while open, the first bar that touched the target/stop once closed.
  // No arrowhead. It draws under the labels and over the fills, in every
  // state (selected or not).
  const xClose = outcome.kind === "open" ? xb : (info.timeToX?.(outcome.closeTime ?? t2) ?? xb);
  strokeLine(scope, toBitmap(scope, xa, y1), toBitmap(scope, xClose, yProg), lineColor, 1, tvDash("dashed", 1));

  // Drawn in TradingView's order: lines, then the labels over them, then the
  // drag handles on top of everything.
  if (d.alwaysShowStats || e.state !== "normal") {
    // Labels stay inside the pane even when their level is off-scale.
    const clampY = (y: number) => Math.max(10, Math.min(paneH - 10, y));
    renderPositionLabels(scope, e, info, input, outcome, { xa, xb, y1, yTarget: clampY(yTarget), yStop: clampY(yStop) });
  }
  if (showHandles(e)) {
    // TV's 4 handles (live-TV capture, 3 Dec 2026): a white square with a
    // blue outline at the left end of the target line, a solid blue circle
    // at the left end of the entry line, a white square at the right end
    // of the entry line, and a white square at the left end of the stop
    // line.
    drawPositionSquareHandle(scope, toBitmap(scope, xa, yTarget));
    drawPositionSquareHandle(scope, toBitmap(scope, xa, yStop));
    drawPositionCircleHandle(scope, toBitmap(scope, xa, y1));
    drawPositionSquareHandle(scope, toBitmap(scope, xb, y1));
  }
}

function renderPositionLabels(
  scope: BitmapCoordinatesRenderingScope,
  e: ResolvedEntry,
  info: DrawCtxInfo,
  input: Parameters<typeof positionSizing>[0],
  outcome: ReturnType<typeof positionOutcome>,
  g: { xa: number; xb: number; y1: number; yTarget: number; yStop: number },
): void {
  const d = e.d;
  const { xa, xb, y1, yTarget, yStop } = g;

  const sizing = positionSizing(input);
  const xm = (xa + xb) / 2;
  const fontSize = d.positionFontSize ?? 12;
  const textColor = d.positionTextColor ?? "#ffffff";
  const compact = d.compactStats ?? false;
  const stats = d.positionStats; // undefined = all thirteen on
  const on = (k: PositionStatKey) => positionStatEnabled(stats, k);
  const account = input.accountSize ?? POSITION_DEFAULTS.accountSize;
  const pnlText = (amount: number) => {
    const p = amount - account;
    return `${p < 0 ? "−" : ""}${info.priceFormat(Math.abs(p))}`;
  };
  // TradingView's label format (Short Position help page, 28 Nov 2026):
  // "Target: 6.64 (2.399%) 664, Amount: 1250, P&L: 250.00" — offsets
  // space-separated, then Amount and P&L after commas. Each part follows
  // the Stats dropdown; a line with no enabled parts is omitted entirely.
  // Compact stats mode drops the offset triple from the level lines and
  // collapses the middle tag to "Qty: …, Risk/Reward Ratio: …".
  const levelLines = (name: "Target" | "Stop", level: number, amount: number, prefix: "tp" | "sl"): string[] => {
    if (compact) {
      const parts: string[] = [];
      if (on(`${prefix}Amount` as PositionStatKey)) parts.push(`Amount: ${trimNumber(amount)}`);
      if (on(`${prefix}Pl` as PositionStatKey)) parts.push(`P&L: ${pnlText(amount)}`);
      return parts.length ? [`${name}: ${parts.join(", ")}`] : [];
    }
    const off = Math.abs(level - d.price);
    const pct = d.price ? (off / d.price) * 100 : 0;
    const ticks = info.tickSize > 0 ? Math.round(off / info.tickSize) : 0;
    const offsets: string[] = [];
    if (on(`${prefix}Price` as PositionStatKey)) offsets.push(info.priceFormat(off));
    if (on(`${prefix}Pct` as PositionStatKey)) offsets.push(`(${pct.toFixed(3)}%)`);
    if (on(`${prefix}Ticks` as PositionStatKey)) offsets.push(String(ticks));
    const tail: string[] = [];
    if (on(`${prefix}Amount` as PositionStatKey)) tail.push(`Amount: ${trimNumber(amount)}`);
    if (on(`${prefix}Pl` as PositionStatKey)) tail.push(`P&L: ${pnlText(amount)}`);
    const body = [offsets.join(" "), tail.join(", ")].filter(Boolean).join(", ");
    return body ? [`${name}: ${body}`] : [];
  };
  const target = levelLines("Target", input.target, sizing.amountTarget, "tp");
  const stop = levelLines("Stop", input.stop, sizing.amountStop, "sl");
  const pnl = outcome.pnl;
  const pnlText2 = `${pnl < 0 ? "−" : ""}${info.priceFormat(Math.abs(pnl))}`;
  const middle: string[] = [];
  if (compact) {
    const parts: string[] = [];
    if (on("qty")) parts.push(`Qty: ${formatQty(sizing.qty, d.qtyPrecision)}`);
    if (on("rr")) parts.push(`Risk/Reward Ratio: ${trimNumber(sizing.rr)}`);
    if (parts.length) middle.push(parts.join(", "));
  } else {
    const first: string[] = [];
    if (on("openClosedPl")) first.push(`${outcome.kind === "open" ? "Open" : "Closed"} P&L: ${pnlText2}`);
    if (on("qty")) first.push(`Qty: ${formatQty(sizing.qty, d.qtyPrecision)}`);
    if (first.length) middle.push(first.join(", "));
    if (on("rr")) middle.push(`Risk/Reward Ratio: ${trimNumber(sizing.rr)}`);
  }
  if (!target.length && !stop.length && !middle.length) return;
  // TradingView's _createLabelsRenderers: when the widest label leaves no
  // more than 8px beside the anchor in the box, the level labels move out by
  // anchor radius + 8 and the middle label leaves the entry line by half its
  // height + anchor radius + 8, toward the smaller zone (stop on a tie).
  const widest = Math.max(...[target, stop, middle].filter((l) => l.length).map((l) => posLabelSize(scope, l, fontSize).w));
  const crowded = xb - xa - widest - POS_ANCHOR_RADIUS <= 8;
  const levelGap = crowded ? POS_ANCHOR_RADIUS + 8 : 0;
  let yMid = y1;
  if (crowded) {
    const side = Math.abs(input.target - input.entry) > Math.abs(input.stop - input.entry) ? -1 : 1;
    const dir = yTarget < yStop ? 1 : -1;
    yMid = y1 + dir * side * (posLabelSize(scope, middle, fontSize).h / 2 + POS_ANCHOR_RADIUS + 8);
  }
  const targetAbove = yTarget < yStop;
  if (target.length) posLabel(scope, xm, yTarget, targetAbove ? "above" : "below", target, POS_TARGET_PILL, undefined, levelGap, fontSize, textColor);
  if (stop.length) posLabel(scope, xm, yStop, targetAbove ? "below" : "above", stop, POS_STOP_PILL, undefined, levelGap, fontSize, textColor);
  // Grey at zero, else green / red, with a white border.
  if (middle.length) posLabel(scope, xm, Math.round(yMid), "center", middle, pnl > 0 ? POS_TARGET_PILL : pnl < 0 ? POS_STOP_PILL : POS_LINES, "#ffffff", 0, fontSize, textColor);
}

function posFill(
  scope: BitmapCoordinatesRenderingScope,
  xa: number,
  xb: number,
  yFrom: number,
  yTo: number,
  fill: string,
): void {
  if (xb <= xa) return;
  const a = toBitmap(scope, xa, Math.min(yFrom, yTo));
  const b = toBitmap(scope, xb, Math.max(yFrom, yTo));
  const ctx = scope.context;
  ctx.save();
  ctx.fillStyle = fill;
  ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
  ctx.restore();
}

/**
 * A position zone's two-tone fill (owner's TV video, 3 Dec 2026): the
 * stretch from the entry toward the level, up to the progress price, is
 * the zone colour at its set opacity (`fullFill`); the rest of the zone is
 * the same colour at half opacity (`halfFill`). A progress price that has
 * not entered the zone leaves it all half; one that reached the level
 * makes it all full. `yProg` is the mark's y (current price while open,
 * target/stop once closed) and may sit outside the zone.
 */
function posFillSplit(
  scope: BitmapCoordinatesRenderingScope,
  xa: number,
  xb: number,
  yEntry: number,
  yLevel: number,
  yProg: number,
  fullFill: string,
  halfFill: string,
): void {
  const lo = Math.min(yEntry, yLevel);
  const hi = Math.max(yEntry, yLevel);
  if (hi <= lo) return;
  const p = Math.max(lo, Math.min(hi, yProg));
  if (p === yEntry) {
    posFill(scope, xa, xb, yEntry, yLevel, halfFill);
  } else if (p === yLevel) {
    posFill(scope, xa, xb, yEntry, yLevel, fullFill);
  } else {
    posFill(scope, xa, xb, yEntry, p, fullFill);
    posFill(scope, xa, xb, p, yLevel, halfFill);
  }
}

function drawSquareHandle(scope: BitmapCoordinatesRenderingScope, p: BPt): void {
  const ctx = scope.context;
  const r = HANDLE_RADIUS * scope.horizontalPixelRatio;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(p.x - r, p.y - r, r * 2, r * 2, 2 * scope.horizontalPixelRatio);
  ctx.fillStyle = HANDLE_FILL;
  ctx.fill();
  ctx.lineWidth = HANDLE_LINE_WIDTH * scope.horizontalPixelRatio;
  ctx.strokeStyle = HANDLE_COLOR;
  ctx.stroke();
  ctx.restore();
}

/** Position-tool handles (TV's look, live-TV capture 3 Dec 2026): white
 * squares with a blue outline, and a solid blue circle at the entry's
 * left end — unlike the dark graphite handles of every other tool. */
function drawPositionSquareHandle(scope: BitmapCoordinatesRenderingScope, p: BPt): void {
  const ctx = scope.context;
  const r = HANDLE_RADIUS * scope.horizontalPixelRatio;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(p.x - r, p.y - r, r * 2, r * 2, 2 * scope.horizontalPixelRatio);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = HANDLE_LINE_WIDTH * scope.horizontalPixelRatio;
  ctx.strokeStyle = HANDLE_COLOR;
  ctx.stroke();
  ctx.restore();
}

function drawPositionCircleHandle(scope: BitmapCoordinatesRenderingScope, p: BPt): void {
  const ctx = scope.context;
  ctx.save();
  ctx.beginPath();
  ctx.arc(p.x, p.y, HANDLE_RADIUS * scope.horizontalPixelRatio, 0, Math.PI * 2);
  ctx.fillStyle = HANDLE_COLOR;
  ctx.fill();
  ctx.restore();
}

// TradingView's text box metrics for these labels: 12px lines with no extra
// spacing, vertical padding of a third of the line, 4px horizontal padding
// and an even total width. Anchors are 6px in radius for the mouse.
// The Style-tab Text font size scales the lines (line height = font size).
const POS_PAD_Y = 4;
const POS_PAD_X = 4;
const POS_ANCHOR_RADIUS = 6;

/** Label box size in CSS pixels, at the Style-tab text size. */
function posLabelSize(scope: BitmapCoordinatesRenderingScope, lines: string[], fontSize = 12): { w: number; h: number } {
  const ctx = scope.context;
  ctx.save();
  ctx.font = `${fontSize}px ${POS_FONT}`;
  const text = Math.max(...lines.map((l) => ctx.measureText(l).width));
  ctx.restore();
  const w = Math.round(text + POS_PAD_X * 2);
  return { w: w % 2 ? w + 1 : w, h: lines.length * fontSize + POS_PAD_Y * 2 };
}

/** Solid rounded label with Style-tab text colour/size, centred on x. */
function posLabel(
  scope: BitmapCoordinatesRenderingScope,
  x: number,
  y: number,
  place: "above" | "below" | "center",
  lines: string[],
  bg: string,
  border?: string,
  offsetY = 0,
  fontSize = 12,
  textColor = "#ffffff",
): void {
  const ctx = scope.context;
  const hpr = scope.horizontalPixelRatio;
  const vpr = scope.verticalPixelRatio;
  const size = posLabelSize(scope, lines, fontSize);
  const w = size.w * hpr;
  const h = size.h * vpr;
  const lineH = fontSize * vpr;
  const padY = POS_PAD_Y * vpr;
  const cx = x * hpr;
  const gap = offsetY * vpr;
  const top = place === "above" ? y * vpr - gap - h : place === "below" ? y * vpr + gap : y * vpr - h / 2;
  ctx.save();
  ctx.font = `${Math.round(fontSize * vpr)}px ${POS_FONT}`;
  ctx.beginPath();
  ctx.roundRect(cx - w / 2, top, w, h, 4 * hpr);
  ctx.fillStyle = bg;
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = hpr;
    ctx.stroke();
  }
  ctx.fillStyle = textColor;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((l, i) => ctx.fillText(l, cx, top + padY + lineH * (i + 0.5)));
  ctx.restore();
}

function renderTrendline(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry, info?: DrawCtxInfo, arrowEndDefault = false): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return;
  const a = toBitmap(scope, e.x1, e.y1);
  const b = toBitmap(scope, e.x2, e.y2);
  const seg = e.seg ?? { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 };
  const sa = toBitmap(scope, seg.x1, seg.y1);
  const sb = toBitmap(scope, seg.x2, seg.y2);
  const gap = trendlineTextGap(scope.context, e, scope.mediaSize.width);
  const point = (t: number) => ({ x: sa.x + (sb.x - sa.x) * t, y: sa.y + (sb.y - sa.y) * t });
  const stroke = (start: number, end: number) => {
    if (end > start) strokeLine(scope, point(start), point(end), e.d.color, e.d.width ?? LINE_WIDTH, dashFor(e.d.lineStyle, e.d.width ?? LINE_WIDTH));
  };
  if (gap) { stroke(0, gap.start); stroke(gap.end, 1); } else stroke(0, 1);
  // An arrow's right end is an arrowhead by default (TradingView's Arrow
  // tool); a missing field still renders it, so legacy arrows keep theirs.
  // A trendline's ends are plain unless the toggles say otherwise.
  if (arrowEndDefault ? e.d.arrowEnd !== false : e.d.arrowEnd) drawArrowhead(scope, sa, sb, e.d.color);
  if (e.d.arrowStart) drawArrowhead(scope, sb, sa, e.d.color);
  if (showHandles(e)) {
    drawHandle(scope, a);
    drawHandle(scope, b);
    // TradingView shows a midpoint handle on a selected trendline
    // (verified live 28 Nov 2026: round blue handles at the lower endpoint
    // and at the midpoint). It sits on the drawn segment, so with
    // extensions it is the segment midpoint, not the anchor midpoint.
    // It needs no hit region of its own: it lies on the line body, so
    // dragging it moves the whole line, as on TradingView.
    drawHandle(scope, { x: Math.round((sa.x + sb.x) / 2), y: Math.round((sa.y + sb.y) / 2) });
  }
  if (e.d.middlePoint) {
    // Style-tab "Middle point": a permanent dot at the segment midpoint,
    // in the line's own colour, whether selected or not.
    const ctx = scope.context;
    const mx = Math.round((sa.x + sb.x) / 2);
    const my = Math.round((sa.y + sb.y) / 2);
    ctx.save();
    ctx.beginPath();
    ctx.arc(mx, my, 3 * scope.horizontalPixelRatio, 0, Math.PI * 2);
    ctx.fillStyle = e.d.color;
    ctx.fill();
    ctx.restore();
  }
  if (e.d.alertEnabled) {
    // Offset off the anchor handle (it sat on the same pixel as the handle).
    const right = a.x >= b.x ? a : b;
    drawAlertBadge(scope, right.x + 14 * scope.horizontalPixelRatio, right.y - 10 * scope.verticalPixelRatio);
  }
  // e.stats may be empty when only the angle row is enabled — the box is
  // still drawn (drawStatsBox appends the angle row itself).
  if (e.stats) drawStatsBox(scope, b, e.stats, e.d, a, info?.background);
}

// Δprice / % / bars / angle readout (TV-style). Position honours
// statsPosition ("end" = second anchor, the TV "Right" default; "middle"
// = segment midpoint; "start" = first anchor; "auto" = the end anchor
// unless it crowds the right edge, then the start anchor). The angle row renders only
// when statsFields.angle is on. Background follows the pane: light on a
// dark pane, dark on a light pane (the old hardcoded dark box was unreadable
// on the light #9092aa preset).
function drawStatsBox(
  scope: BitmapCoordinatesRenderingScope,
  at: BPt,
  stats: string[],
  d: { color: string; statsFields?: { angle?: boolean }; statsPosition?: "end" | "middle" | "start" | "auto" },
  from: BPt,
  background?: string,
): void {
  const ctx = scope.context;
  const hpr = scope.horizontalPixelRatio;
  const vpr = scope.verticalPixelRatio;
  const angleDeg = Math.round((Math.atan2(from.y - at.y, at.x - from.x) * 180) / Math.PI);
  const lines = d.statsFields?.angle === false ? [...stats] : [...stats, `${angleDeg}°`];
  if (lines.length === 0) return;
  const anchor =
    d.statsPosition === "start"
      ? from
      : d.statsPosition === "middle"
        ? { x: (at.x + from.x) / 2, y: (at.y + from.y) / 2 }
        : d.statsPosition === "auto" && at.x > scope.bitmapSize.width * 0.7
          ? from
          : at;
  ctx.save();
  ctx.font = `${Math.round(10 * vpr)}px monospace`;
  const lineH = 13 * vpr;
  const pad = 6 * hpr;
  const width = Math.max(...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
  const height = lines.length * lineH + pad;
  const x = Math.max(0, Math.min(anchor.x + 10 * hpr, scope.bitmapSize.width - width));
  const y = Math.max(0, Math.min(anchor.y + 10 * vpr, scope.bitmapSize.height - height));
  const light = isLightBackground(background);
  ctx.fillStyle = light ? "rgba(255, 255, 255, 0.92)" : "rgba(20, 24, 35, 0.92)";
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, 4 * hpr);
  ctx.fill();
  ctx.strokeStyle = d.color;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = light ? "#1b1f2a" : "#e0e3ea";
  ctx.textBaseline = "top";
  lines.forEach((line, i) => {
    ctx.fillText(line, x + pad, y + pad / 2 + i * lineH);
  });
  ctx.restore();
}

/** True for light pane backgrounds (#9092aa preset, white, …). */
function isLightBackground(bg?: string): boolean {
  if (!bg) return false;
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})/i.exec(bg);
  if (!m) return false;
  const lum = 0.299 * parseInt(m[1]!, 16) + 0.587 * parseInt(m[2]!, 16) + 0.114 * parseInt(m[3]!, 16);
  return lum > 110;
}

function renderHorizontal(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.y1 === null) return;
  const y = Math.round(e.y1 * scope.verticalPixelRatio);
  const w = scope.bitmapSize.width;
  const gap = horizontalTextGap(scope.context, e, scope.mediaSize.width);
  const dpr = scope.horizontalPixelRatio;
  const stroke = (a: number, b: number) => {
    if (b > a) strokeLine(scope, { x: a, y }, { x: b, y }, e.d.color, e.d.width ?? 1.5, dashFor(e.d.lineStyle, e.d.width ?? LINE_WIDTH));
  };
  if (gap) {
    stroke(0, Math.max(0, Math.min(w, gap.left * dpr)));
    stroke(Math.max(0, Math.min(w, gap.right * dpr)), w);
  } else stroke(0, w);
  if (showHandles(e))
    drawHandle(scope, { x: Math.round(scope.bitmapSize.width / 2), y });
  if (e.d.alertEnabled) {
    drawAlertBadge(scope, scope.bitmapSize.width - 14 * scope.horizontalPixelRatio, y);
  }
}

// Amber bell dot marking a line that fires an alert when price crosses it.
function drawAlertBadge(scope: BitmapCoordinatesRenderingScope, x: number, y: number): void {
  const ctx = scope.context;
  const r = 4 * scope.horizontalPixelRatio;
  ctx.save();
  ctx.fillStyle = "#f0b90b";
  ctx.strokeStyle = "#1b1f2a";
  ctx.lineWidth = scope.horizontalPixelRatio;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

export function renderRectangle(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return;
  const a = toBitmap(scope, e.x1, e.y1);
  const b = toBitmap(scope, e.x2, e.y2);
  const ctx = scope.context;
  ctx.save();
  // Step 0 (drawings-recon 01 §3.8 / 02 R1): honour the dialog's fill
  // colour/opacity, exactly like ellipse/triangle — previously hardcoded
  // to the line colour at 0.14, so the Fill controls changed nothing.
  // Rectangle recon: Background off means border only (live TV Style tab).
  if (e.d.showBackground !== false) {
    ctx.fillStyle = hexToRgba(e.d.fillColor ?? e.d.color, e.d.fillOpacity ?? RECT_FILL_ALPHA);
    ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  }
  ctx.strokeStyle = e.d.color;
  ctx.lineWidth = (e.d.width ?? 1.5) * scope.verticalPixelRatio;
  applyDash(scope, dashFor(e.d.lineStyle, e.d.width ?? LINE_WIDTH));
  const left = crispStrokeCenter(Math.min(a.x, b.x), ctx.lineWidth);
  const right = crispStrokeCenter(Math.max(a.x, b.x), ctx.lineWidth);
  const top = crispStrokeCenter(Math.min(a.y, b.y), ctx.lineWidth);
  const bottom = crispStrokeCenter(Math.max(a.y, b.y), ctx.lineWidth);
  ctx.lineJoin = "miter";
  ctx.strokeRect(left, top, right - left, bottom - top);
  // Middle line (TV Style tab, default off): a horizontal line across the
  // box at the mid price, purple dashed unless the drawing says otherwise.
  if (e.d.showMiddleLine) {
    const midY = Math.round((a.y + b.y) / 2);
    strokeLine(
      scope,
      { x: Math.min(a.x, b.x), y: midY },
      { x: Math.max(a.x, b.x), y: midY },
      e.d.middleLineColor ?? "#9c27b0",
      sharpDrawingWidth(e.d.middleLineWidth ?? 1),
      dashFor(e.d.middleLineStyle ?? "dashed", sharpDrawingWidth(e.d.middleLineWidth ?? 1)),
    );
  }
  ctx.restore();
  if (showHandles(e)) drawRectangleHandles(scope, { x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 });
}

/**
 * The four corners of a bounding box (ellipse keeps these — its edge
 * midpoints were not verified on live TradingView, so they stay unchanged).
 */
function drawRectHandles(scope: BitmapCoordinatesRenderingScope, a: BPt, b: BPt): void {
  drawHandle(scope, a);
  drawHandle(scope, b);
  drawHandle(scope, { x: a.x, y: b.y });
  drawHandle(scope, { x: b.x, y: a.y });
}

/**
 * A rectangle's eight handles, exactly as on live TradingView (verified
 * 27 Nov 2026): four corner CIRCLES plus four edge-midpoint SQUARES, no
 * centre handle.
 *
 * One reconciled exception (rectangle recon): a midpoint handle is hidden
 * when its edge is too short for it to sit clear of the corners. A very
 * narrow rectangle on live TV (28 Nov 2026) showed SIX handles — the
 * top/bottom midpoints were gone, the side midpoints stayed — while a
 * wide one showed all eight. The threshold is two handle diameters
 * (~20 media px): below it the midpoint would overlap a corner. The
 * same rule gates hit-testing (hit-test.ts rectEdgeHit), so a hidden
 * handle cannot be grabbed either.
 */
export const RECT_HANDLE_MIN_EDGE = 20;

export interface RectHandlePosition {
  x: number;
  y: number;
  kind: "corner" | "edge";
}

export function rectHandlePositions(left: number, top: number, right: number, bottom: number): RectHandlePosition[] {
  const midX = (left + right) / 2;
  const midY = (top + bottom) / 2;
  const out: RectHandlePosition[] = [
    { x: left, y: top, kind: "corner" },
    { x: right, y: top, kind: "corner" },
    { x: left, y: bottom, kind: "corner" },
    { x: right, y: bottom, kind: "corner" },
  ];
  if (right - left >= RECT_HANDLE_MIN_EDGE) {
    out.push({ x: midX, y: top, kind: "edge" });
    out.push({ x: midX, y: bottom, kind: "edge" });
  }
  if (bottom - top >= RECT_HANDLE_MIN_EDGE) {
    out.push({ x: left, y: midY, kind: "edge" });
    out.push({ x: right, y: midY, kind: "edge" });
  }
  return out;
}

function drawRectangleHandles(scope: BitmapCoordinatesRenderingScope, a: { x: number; y: number }, b: { x: number; y: number }): void {
  // Media px in, bitmap out: rectHandlePositions works in media px (the
  // 20px edge threshold is a screen distance), handles draw in bitmap px.
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);
  for (const p of rectHandlePositions(left, top, right, bottom)) {
    const bp = toBitmap(scope, p.x, p.y);
    if (p.kind === "corner") drawHandle(scope, bp);
    else drawSquareHandle(scope, bp);
  }
}

function renderFibonacci(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.x2 === null || !e.fibLevels) return;
  const xA = Math.round((e.d.extendLeft ? 0 : Math.min(e.x1, e.x2)) * scope.horizontalPixelRatio);
  const xB = Math.round((e.d.extendRight ? scope.mediaSize.width : Math.max(e.x1, e.x2)) * scope.horizontalPixelRatio);
  if (e.d.fibShowBackground !== false) renderFibBands(scope, e.fibLevels, xA, xB, e.d.fillOpacity ?? FIB_BAND_ALPHA);
  renderFibConnector(scope, e);
  for (const lvl of e.fibLevels) renderFibLevel(scope, lvl, xA, xB, e);
}

function renderFibBands(
  scope: BitmapCoordinatesRenderingScope,
  levels: ResolvedFibLevel[],
  xA: number,
  xB: number,
  alpha: number,
): void {
  const ctx = scope.context;
  for (let i = 0; i < levels.length - 1; i++) {
    const top = levels[i]!;
    const bottom = levels[i + 1]!;
    if (top.y === null || bottom.y === null) continue;
    const yA = Math.round(top.y * scope.verticalPixelRatio);
    const yB = Math.round(bottom.y * scope.verticalPixelRatio);
    // The band takes the lower level's colour, dimmed by the background
    // opacity AND that level's own opacity (TV: colour + opacity per level).
    const bandAlpha = Math.max(0, Math.min(1, alpha)) * (bottom.opacity ?? 1);
    ctx.fillStyle = hexToRgba(bottom.color, bandAlpha);
    ctx.fillRect(xA, Math.min(yA, yB), xB - xA, Math.abs(yB - yA));
  }
}

function renderFibLevel(
  scope: BitmapCoordinatesRenderingScope,
  lvl: ResolvedFibLevel,
  xA: number,
  xB: number,
  e: ResolvedEntry,
): void {
  if (lvl.y === null) return;
  const y = Math.round(lvl.y * scope.verticalPixelRatio);
  // Per-level style, else the shared Levels line style (default 2 / solid) —
  // the drawing's own width/lineStyle belong to the Trend line, not the levels.
  const w = sharpDrawingWidth(lvl.width ?? e.d.fibLevelsWidth);
  const lineColor = hexToRgba(lvl.color, lvl.opacity ?? 1);
  strokeLine(scope, { x: xA, y }, { x: xB, y }, lineColor, w, dashFor(lvl.lineStyle ?? "solid", w));
  const ctx = scope.context;
  ctx.save();
  const fontSize = e.d.fibLabelFontSize ?? 12;
  ctx.font = `${Math.round(fontSize * scope.verticalPixelRatio)}px ${POS_FONT}`;
  const gap = 6 * scope.horizontalPixelRatio;
  const paneW = scope.bitmapSize.width;
  const drawRun = (text: string, side: "left" | "center" | "right", vertical: "top" | "middle" | "bottom") => {
    const labelW = ctx.measureText(text).width;
    const preferred = side === "right" ? xB + gap : side === "center" ? (xA + xB - labelW) / 2 : xA - gap - labelW;
    const x = Math.max(gap, Math.min(paneW - labelW - gap, preferred));
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    // Native anti-aliased glyphs in the level's own colour. A dark outline
    // makes small text look bulky, especially on light custom chart themes.
    ctx.fillStyle = lvl.color;
    const labelY = vertical === "middle" ? y : y + (vertical === "top" ? -1 : 1) * (fontSize / 2 + 3 + w / 2) * scope.verticalPixelRatio;
    ctx.fillText(text, x, labelY);
  };
  // TV's "Text": custom per-level text beside the level, at its own
  // position along the level; on the same side as the value label it
  // follows the value in one run, on the other side it is a second run.
  const text = e.d.fibShowText !== false ? (lvl.text ?? "").trim() : "";
  const labelSide = e.d.fibLabelSide ?? "left";
  const textSide = e.d.fibTextSide ?? "left";
  const labelVertical = e.d.fibLabelVertical ?? "middle";
  const textVertical = e.d.fibTextVertical ?? "middle";
  if (text && textSide === labelSide && textVertical === labelVertical) {
    if (lvl.label) drawRun(`${lvl.label} ${text}`, labelSide, labelVertical);
    else drawRun(text, labelSide, labelVertical);
  } else {
    if (lvl.label) drawRun(lvl.label, labelSide, labelVertical);
    if (text) drawRun(text, textSide, textVertical);
  }
  ctx.restore();
}

// Dashed diagonal between the two anchors, like TradingView's fib trend
// connector — also where the drag handles live. The connector is the
// drawing's own line (colour / width / style from the Trend line row);
// the levels have their own shared style (Levels line row).
function renderFibConnector(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return;
  const a = toBitmap(scope, e.x1, e.y1);
  const b = toBitmap(scope, e.x2, e.y2);
  // The trend line: the drawing's colour, 1px, dashed (TV's fib dialog).
  if (e.d.fibShowConnector !== false) {
    const w = e.d.width ?? 1;
    strokeLine(scope, a, b, e.d.color, w, dashFor(e.d.lineStyle ?? "dashed", w));
  }
  if (showHandles(e)) {
    drawHandle(scope, a);
    drawHandle(scope, b);
  }
}
