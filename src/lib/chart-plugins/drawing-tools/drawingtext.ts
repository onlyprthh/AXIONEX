import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { TEXT_TOOLS, type DrawingLine } from "../../../pages/trading/constants.ts";
import { editingText, inlineTextDrafts, textBoxes, textLabel } from "./annotationtools.ts";
import type { ResolvedEntry } from "./types";

export interface LabelPlacement {
  /** Anchor point in pane CSS px. */
  x: number;
  y: number;
  /** Rotation in radians (0 = horizontal). Kept readable: never upside down. */
  angle: number;
  h: "left" | "center" | "right";
  v: "top" | "middle" | "bottom";
}

type HAlign = "left" | "center" | "right";
type VAlign = "top" | "middle" | "bottom";

/** A line's angle, flipped so text along it always reads left-to-right. */
function readableAngle(dx: number, dy: number): number {
  let a = Math.atan2(dy, dx);
  if (a > Math.PI / 2) a -= Math.PI;
  if (a < -Math.PI / 2) a += Math.PI;
  return a;
}

/**
 * Where a text tool's label sits, in pane CSS px. Defaults follow live
 * TradingView (27 Nov 2026): a trendline's label sits at its right end,
 * right-aligned; a rectangle's is centred in the box; a horizontal line's
 * at the pane's right edge; a vertical line's runs up the line near the
 * top; a cross line's sits right of the cross; a channel's rides the
 * middle of its upper line. The drawing's own Text-tab alignment
 * (textAlignH/V) overrides the default where the tool honours it.
 */
export function labelPlacement(e: ResolvedEntry, paneW: number): LabelPlacement | null {
  const d = e.d;
  const h = (def: HAlign): HAlign => d.textAlignH ?? def;
  const v = (def: VAlign): VAlign => d.textAlignV ?? def;
  switch (d.type) {
    case "trendline": {
      const segment = trendlineLabelSegment(e, paneW);
      if (!segment) return null;
      const hh = h("right");
      const distance = hh === "left" ? 0 : hh === "center" ? segment.length / 2 : segment.length;
      return { x: segment.x + distance * segment.ux, y: segment.y + distance * segment.uy, angle: segment.angle, h: hh, v: v("middle") };
    }
    case "arrow": {
      if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return null;
      // TradingView's Arrow help-page Text screenshot: the text sits along
      // the line near its middle, angled with it (defaults Top + Center).
      // When extended, anchor to the drawn segment's midpoint, clamped to
      // the pane — an anchor that scrolled off-pane must not take the
      // label with it (same rule as the trendline's right-end anchor).
      const sx1 = (d.extendLeft || d.extendRight) && e.seg ? e.seg.x1 : e.x1;
      const sy1 = (d.extendLeft || d.extendRight) && e.seg ? e.seg.y1 : e.y1;
      const sx2 = (d.extendLeft || d.extendRight) && e.seg ? e.seg.x2 : e.x2;
      const sy2 = (d.extendLeft || d.extendRight) && e.seg ? e.seg.y2 : e.y2;
      const mx = Math.min(Math.max((sx1 + sx2) / 2, 8), paneW - 8);
      const t = sx2 !== sx1 ? (mx - sx1) / (sx2 - sx1) : 0.5;
      const my = sy1 + (sy2 - sy1) * Math.min(1, Math.max(0, t));
      return { x: mx, y: my, angle: readableAngle(sx2 - sx1, sy2 - sy1), h: h("center"), v: v("top") };
    }
    case "horizontal":
    case "horzray": {
      if (e.y1 === null) return null;
      const start = d.type === "horzray" ? e.pts?.[0]?.x ?? e.x1 : 0;
      if (start == null || start >= paneW) return null;
      const left = Math.max(0, start);
      const hh = h("right");
      return { x: hh === "left" ? left + 8 : hh === "right" ? paneW - 8 : (left + paneW) / 2, y: e.y1, angle: 0, h: hh, v: v("middle") };
    }
    case "vertical": {
      if (e.x1 === null) return null;
      return { x: e.x1, y: 12, angle: -Math.PI / 2, h: h("center"), v: v("middle") };
    }
    case "crossline": {
      if (e.x1 === null || e.y1 === null) return null;
      return { x: e.x1 + 8, y: e.y1, angle: 0, h: h("left"), v: v("middle") };
    }
    case "rectangle": {
      if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return null;
      // Top and bottom sit outside the box; Inside retains the centre row.
      const left = Math.min(e.x1, e.x2);
      const right = Math.max(e.x1, e.x2);
      const top = Math.min(e.y1, e.y2);
      const bottom = Math.max(e.y1, e.y2);
      const hh = h("center");
      const vv = v("middle");
      return {
        x: hh === "left" ? left + 4 : hh === "right" ? right - 4 : (left + right) / 2,
        y: vv === "top" ? top - 4 - (d.width ?? 1) / 2 : vv === "bottom" ? bottom + 4 + (d.width ?? 1) / 2 : (top + bottom) / 2,
        angle: 0,
        h: hh,
        v: vv,
      };
    }
    case "ellipse": {
      if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return null;
      return { x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2, angle: 0, h: h("center"), v: v("middle") };
    }
    case "rotatedrect": {
      // The shape's points are its axis ends (a, b) plus the width point;
      // the axis midpoint is the rectangle's centre.
      const pts = e.pts ?? [];
      const a = pts[0];
      const b = pts[1];
      if (!a || !b) return null;
      return {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        angle: readableAngle(b.x - a.x, b.y - a.y),
        h: h("center"),
        v: v("middle"),
      };
    }
    case "triangle": {
      if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return null;
      return { x: (e.x1 + e.x2) / 2, y: (e.y1 + 2 * e.y2) / 3, angle: 0, h: h("center"), v: v("middle") };
    }
    case "channel": {
      if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return null;
      return {
        x: (e.x1 + e.x2) / 2,
        y: (e.y1 + e.y2) / 2,
        angle: readableAngle(e.x2 - e.x1, e.y2 - e.y1),
        h: h("center"),
        v: v("middle"),
      };
    }
    case "flatbottom":
    case "disjointchannel": {
      const pts = e.pts ?? [];
      const a = pts[0];
      const b = pts[1];
      if (!a || !b) return null;
      return {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        angle: readableAngle(b.x - a.x, b.y - a.y),
        h: h("center"),
        v: v("middle"),
      };
    }
    default:
      return null;
  }
}

/** Shared label measurement in CSS pixels, independent of device pixel ratio. */
function labelWidth(ctx: CanvasRenderingContext2D, d: DrawingLine): number {
  ctx.save();
  ctx.font = `${d.italic ? "italic " : ""}${d.bold ? "bold " : ""}${d.fontSize ?? 12}px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif`;
  const w = Math.ceil(Math.max(...(d.text ?? "").split("\n").map(l => ctx.measureText(l).width))) + 8;
  ctx.restore();
  return w;
}
function fitHorizontalLabel(at: LabelPlacement, width: number, left: number, right: number): LabelPlacement {
  const lo = left + 4 + (at.h === "right" ? width : at.h === "center" ? width / 2 : 0);
  const hi = right - 4 - (at.h === "left" ? width : at.h === "center" ? width / 2 : 0);
  return { ...at, x: lo <= hi ? Math.max(lo, Math.min(hi, at.x)) : (lo + hi) / 2 };
}
/** Use the same draft for text geometry and the gap in its underlying line. */
function withInlineDraft(e: ResolvedEntry): ResolvedEntry {
  if (!editingText.has(e.d.id) || !inlineTextDrafts.has(e.d.id)) return e;
  return { ...e, d: { ...e.d, text: inlineTextDrafts.get(e.d.id)! } };
}

function horizontalTextLayout(ctx: CanvasRenderingContext2D, e: ResolvedEntry, paneW: number) {
  e = withInlineDraft(e);
  const placed = labelPlacement(e, paneW);
  const placeholder = !e.d.text && (e.state === "selected" || editingText.has(e.d.id));
  if (!placed || (!e.d.text && !placeholder)) return null;
  const left = Math.max(0, e.d.type === "horzray" ? e.pts?.[0]?.x ?? e.x1 ?? 0 : 0);
  const width = labelWidth(ctx, placeholder ? { ...e.d, text: "+ Add text" } : e.d);
  const click = placeholder ? trendlineTextClicks.get(e.d.id) : undefined;
  const anchor: LabelPlacement = click === undefined ? placed : { ...placed, x: left + click * (paneW - left), h: "center" };
  return { at: fitHorizontalLabel(anchor, width, left, paneW), width };
}

/** Split the actual line around an inside label, not an opaque background
 * rectangle: candles remain visible beneath transparent text. */
export function horizontalTextGap(ctx: CanvasRenderingContext2D, e: ResolvedEntry, paneW: number): { left: number; right: number } | null {
  const layout = horizontalTextLayout(ctx, e, paneW);
  if (!layout || layout.at.v !== "middle") return null;
  const { at, width } = layout;
  const x = at.h === "right" ? at.x - width : at.h === "center" ? at.x - width / 2 : at.x;
  return { left: x - 3, right: x + width + 3 };
}

/** Transient click position for an empty selected line; never persisted. */
export const trendlineTextClicks = new Map<string, number>();
/** Rectangle-local selection coordinates, independent of chart zoom and resize. */
export const rectangleTextClicks = new Map<string, { u: number; v: number }>();

function rectangleBounds(e: ResolvedEntry) {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return null;
  const left = Math.min(e.x1, e.x2), right = Math.max(e.x1, e.x2);
  const top = Math.min(e.y1, e.y2), bottom = Math.max(e.y1, e.y2);
  if (![left, right, top, bottom].every(Number.isFinite)) return null;
  return { left, right, top, bottom };
}

export function rememberRectangleTextClick(e: ResolvedEntry, point: { x: number; y: number }): void {
  const box = rectangleBounds(e);
  if (!box || e.d.type !== "rectangle") return;
  const fraction = (p: number, a: number, b: number) => b > a ? Math.max(0, Math.min(1, (p - a) / (b - a))) : 0.5;
  rectangleTextClicks.set(e.d.id, { u: fraction(point.x, box.left, box.right), v: fraction(point.y, box.top, box.bottom) });
}

/** Keep a readable placeholder inside the visible box if it fits, or
 * inside the pane if the drawing is too small to contain the text. */
function rectanglePlaceholderPlacement(ctx: CanvasRenderingContext2D, e: ResolvedEntry, paneW: number, paneH: number): LabelPlacement | null {
  const box = rectangleBounds(e);
  if (!box) return null;
  const anchor = rectangleTextClicks.get(e.d.id) ?? { u: 0.5, v: 0.5 };
  const width = labelWidth(ctx, { ...e.d, text: "+ Add text" });
  const height = (e.d.fontSize ?? 12) + 4;
  const fit = (point: number, a: number, b: number, size: number, pane: number) => {
    const half = size / 2;
    const lo = Math.max(0, a) + half, hi = Math.min(pane, b) - half;
    if (lo <= hi) return Math.max(lo, Math.min(hi, point));
    return pane >= size ? Math.max(half, Math.min(pane - half, point)) : pane / 2;
  };
  return { x: fit(box.left + (box.right - box.left) * anchor.u, box.left, box.right, width, paneW), y: fit(box.top + (box.bottom - box.top) * anchor.v, box.top, box.bottom, height, paneH), angle: 0, h: "center", v: "middle" };
}

function trendlineLabelSegment(e: ResolvedEntry, paneW: number) {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return null;
  const raw = e.seg ?? { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 };
  const reverse = raw.x2 < raw.x1 || (raw.x2 === raw.x1 && raw.y2 < raw.y1);
  const ax = reverse ? raw.x2 : raw.x1, ay = reverse ? raw.y2 : raw.y1;
  const bx = reverse ? raw.x1 : raw.x2, by = reverse ? raw.y1 : raw.y2;
  const dx = bx - ax, dy = by - ay;
  const full = Math.hypot(dx, dy);
  if (!Number.isFinite(full) || full === 0 || bx < 0 || ax > paneW) return null;
  const lo = dx ? Math.max(0, (Math.min(8, paneW / 2) - ax) / dx) : 0;
  const hi = dx ? Math.min(1, (paneW - Math.min(8, paneW / 2) - ax) / dx) : 1;
  if (lo > hi) return null;
  return { x: ax + dx * lo, y: ay + dy * lo, ux: dx / full, uy: dy / full,
    length: (hi - lo) * full, angle: readableAngle(dx, dy) };
}

export function rememberTrendlineTextClick(e: ResolvedEntry, point: { x: number; y: number }, paneW: number): void {
  if (e.d.type === "horizontal" || e.d.type === "horzray") {
    const left = Math.max(0, e.d.type === "horzray" ? e.pts?.[0]?.x ?? e.x1 ?? 0 : 0);
    if (paneW > left) trendlineTextClicks.set(e.d.id, Math.max(0, Math.min(1, (point.x - left) / (paneW - left))));
    return;
  }
  const seg = trendlineLabelSegment(e, paneW);
  if (!seg || seg.length <= 0) return;
  const distance = (point.x - seg.x) * seg.ux + (point.y - seg.y) * seg.uy;
  trendlineTextClicks.set(e.d.id, Math.max(0, Math.min(1, distance / seg.length)));
}

function trendlineTextLayout(ctx: CanvasRenderingContext2D, e: ResolvedEntry, paneW: number) {
  e = withInlineDraft(e);
  const seg = trendlineLabelSegment(e, paneW);
  const placed = labelPlacement(e, paneW);
  const placeholder = !e.d.text && (e.state === "selected" || editingText.has(e.d.id));
  if (!seg || !placed || (!e.d.text && !placeholder)) return null;
  const width = labelWidth(ctx, placeholder ? { ...e.d, text: "+ Add text" } : e.d);
  const alignment = placed.h;
  let h = alignment;
  let distance = h === "left" ? 0 : h === "right" ? seg.length : seg.length / 2;
  const click = placeholder ? trendlineTextClicks.get(e.d.id) : undefined;
  if (click !== undefined) {
    h = "center";
    distance = click * seg.length;
  }
  // Left/right alignment is relative to the visible stroke, not an
  // extension beyond its endpoints. Use the same fitted position for the
  // label and the transparent stroke gap, including perfectly flat lines.
  const inset = 8;
  const lo = inset + (h === "right" ? width : h === "center" ? width / 2 : 0);
  const hi = seg.length - inset - (h === "left" ? width : h === "center" ? width / 2 : 0);
  distance = lo <= hi ? Math.max(lo, Math.min(hi, distance)) : (lo + hi) / 2;
  const at: LabelPlacement = { ...placed, h, x: seg.x + distance * seg.ux, y: seg.y + distance * seg.uy };
  return { at, width, placeholder };
}

/** Parametric gap on the actual drawn segment, in its original direction. */
export function trendlineTextGap(ctx: CanvasRenderingContext2D, e: ResolvedEntry, paneW: number): { start: number; end: number } | null {
  if (e.d.type !== "trendline") return null;
  const layout = trendlineTextLayout(ctx, e, paneW);
  if (!layout || layout.at.v !== "middle") return null;
  const raw = e.seg ?? { x1: e.x1!, y1: e.y1!, x2: e.x2!, y2: e.y2! };
  const dx = raw.x2 - raw.x1, dy = raw.y2 - raw.y1;
  const len = Math.hypot(dx, dy);
  if (!Number.isFinite(len) || len === 0) return null;
  const { at, width } = layout;
  const first = at.h === "right" ? -width : at.h === "center" ? -width / 2 : 0;
  const projection = (offset: number) => ((at.x + Math.cos(at.angle) * offset - raw.x1) * dx + (at.y + Math.sin(at.angle) * offset - raw.y1) * dy) / (len * len);
  const a = projection(first - 3), b = projection(first + width + 3);
  const start = Math.max(0, Math.min(a, b)), end = Math.min(1, Math.max(a, b));
  return end > start ? { start, end } : null;
}


/**
 * Draw a text tool's label on the chart (called after the tool itself, so
 * the label sits on top). Nothing is drawn while the label is being edited
 * in place — the editor sits over that spot instead. A selected rectangle
 * with no text shows "+ Add text" in its configured text colour, and
 * its box is registered so a click on it opens the inline editor. An
 * arrow behaves the same (its own help page: "You can edit the text of
 * an arrow directly on the chart"), with the placeholder at the label's
 * mid-line anchor. Selected trendlines use the same inline text affordance.
 */
export function renderDrawingLabel(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  const inlineLine = e.d.type === "trendline" || e.d.type === "horizontal" || e.d.type === "horzray";
  const editing = editingText.has(e.d.id);
  if (!TEXT_TOOLS.has(e.d.type)) return;
  if (editing && !inlineLine) return;
  if (inlineLine) e = withInlineDraft(e);
  const d: DrawingLine = e.d;
  if (inlineLine || d.type === "rectangle") textBoxes.delete(d.id);
  const paneW = scope.mediaSize.width;
  const placed = labelPlacement(e, paneW);
  if (!placed) return;
  const ctx = scope.context;
  const size = d.fontSize ?? 12;
  const color = d.textColor ?? d.color;
  // T5/R4: clamp the label into the pane. Measure the text first so a
  // right-aligned trendline label or a long rectangle label cannot run
  // off the right edge (or a centred one off the left).
  const text = d.text ?? "";
  let at = placed;
  if (d.type === "trendline") {
    const layout = trendlineTextLayout(ctx, e, paneW);
    if (!layout) return;
    at = layout.at;
  } else if (d.type === "horizontal" || d.type === "horzray") {
    const layout = horizontalTextLayout(ctx, e, paneW);
    if (!layout) return;
    at = layout.at;
  } else if (text) {
    const w = labelWidth(ctx, d);
    if (d.type === "rectangle") {
      // Keep the whole label in the pane, honouring its alignment: a
      // left-aligned label's box starts at the anchor, a right-aligned
      // one's ends there, a centred one's straddles it.
      const lo = placed.h === "left" ? 4 : placed.h === "right" ? w + 4 : w / 2 + 4;
      const hi = placed.h === "left" ? paneW - w - 4 : placed.h === "right" ? paneW - 4 : paneW - w / 2 - 4;
      at = { ...placed, x: Math.min(Math.max(placed.x, lo), Math.max(lo, hi)) };
    } else {
      at = { ...placed, x: Math.min(Math.max(placed.x, 4), paneW - 4) };
    }
  } else if (d.type === "rectangle") {
    const anchor = rectanglePlaceholderPlacement(ctx, e, paneW, scope.mediaSize.height);
    if (!anchor) return;
    at = anchor;
  }
  ctx.save();
  ctx.scale(scope.horizontalPixelRatio, scope.verticalPixelRatio);
  ctx.translate(at.x, at.y);
  if (at.angle) ctx.rotate(at.angle);
  // Offset line labels from the stroke, without moving shape-centred labels.
  const horizontal = d.type === "horizontal" || d.type === "horzray" || d.type === "trendline";
  const lineLabel = ["trendline", "arrow", "vertical", "crossline", "channel", "flatbottom", "disjointchannel"].includes(d.type);
  const gap = 4 + (d.width ?? 1) / 2;
  const yOff = horizontal ? (at.v === "top" ? -gap : at.v === "bottom" ? gap : 0) : lineLabel ? (at.v === "top" ? 5 : -5) : 0;
  if (yOff) ctx.translate(0, yOff);
  const outside = horizontal || d.type === "rectangle";
  const boxV = outside ? (at.v === "top" ? "bottom" : at.v === "bottom" ? "top" : "middle") : lineLabel && at.v === "middle" ? "bottom" : at.v;
  // Register the label's pane-space box (axis-aligned bounding box of the
  // rotated label) so a click on it opens the inline editor.
  const registerBox = (box: { x: number; y: number; w: number; h: number }) => {
    const cos = Math.cos(at.angle);
    const sin = Math.sin(at.angle);
    const corners = [
      { x: box.x, y: box.y + yOff },
      { x: box.x + box.w, y: box.y + yOff },
      { x: box.x, y: box.y + box.h + yOff },
      { x: box.x + box.w, y: box.y + box.h + yOff },
    ].map((p) => ({ x: at.x + p.x * cos - p.y * sin, y: at.y + p.x * sin + p.y * cos }));
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    textBoxes.set(d.id, { x: minX, y: minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY, fontSize: size, ...(inlineLine ? { editor: { x: corners[0]!.x, y: corners[0]!.y, w: box.w, h: box.h, angle: at.angle } } : {}) });
  };
  if (d.text) {
    const box = textLabel(ctx, { x: 0, y: 0 }, d.text, {
      size,
      color,
      bg: d.textBg ? (d.textBgColor ?? "#1e222d") : undefined,
      border: d.textBorder ? (d.textBorderColor ?? color) : undefined,
      padX: 4,
      padY: 2,
      radius: 2,
      h: at.h,
      v: boxV,
      bold: d.bold,
      italic: d.italic,
      hideText: editing,
    });
    if (d.type === "rectangle" || d.type === "arrow" || inlineLine) registerBox(box);
  } else if ((d.type === "arrow" && (e.state === "selected" || e.state === "hovered")) || ((inlineLine || d.type === "rectangle") && (e.state === "selected" || editing))) {
    // A selected empty rectangle uses the click anchor; saved text still
    // obeys its explicit Text-tab alignment. The registered box is also
    // the inline editor target.
    const box = textLabel(ctx, { x: 0, y: 0 }, "+ Add text", {
      size,
      color,
      padX: 4,
      padY: 2,
      radius: 2,
      h: inlineLine ? at.h : "center",
      v: boxV,
      hideText: editing,
      bold: d.bold,
      italic: d.italic,
    });
    registerBox(box);
  }
  ctx.restore();
}
