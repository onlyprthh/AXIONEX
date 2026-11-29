import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import { TEXT_TOOLS, type DrawingLine } from "../../../pages/trading/constants.ts";
import { editingText, textBoxes, textLabel } from "./annotationtools.ts";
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
      if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return null;
      // T4: when the line is extended, anchor the label to the drawn
      // segment (clamped to the pane), not the raw anchor — an anchor that
      // scrolled off-pane used to take the label with it.
      if ((d.extendLeft || d.extendRight) && e.seg) {
        const ax = Math.min(e.seg.x2, paneW - 8);
        const t = e.seg.x2 !== e.seg.x1 ? (ax - e.seg.x1) / (e.seg.x2 - e.seg.x1) : 1;
        const ay = e.seg.y1 + (e.seg.y2 - e.seg.y1) * Math.min(1, Math.max(0, t));
        return { x: ax, y: ay, angle: readableAngle(e.seg.x2 - e.seg.x1, e.seg.y2 - e.seg.y1), h: h("right"), v: v("middle") };
      }
      const rightFirst = e.x2 >= e.x1;
      const ax = Math.min(rightFirst ? e.x2 : e.x1, paneW - 8);
      const ay = rightFirst ? e.y2 : e.y1;
      const bx = rightFirst ? e.x1 : e.x2;
      const by = rightFirst ? e.y1 : e.y2;
      return { x: Math.max(8, ax), y: ay, angle: readableAngle(ax - bx, ay - by), h: h("right"), v: v("middle") };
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
/** Split the actual line around an inside label, not an opaque background
 * rectangle: candles remain visible beneath transparent text. */
export function horizontalTextGap(ctx: CanvasRenderingContext2D, e: ResolvedEntry, paneW: number): { left: number; right: number } | null {
  if (!e.d.text || (e.d.textAlignV ?? "middle") !== "middle") return null;
  const placed = labelPlacement(e, paneW);
  if (!placed) return null;
  const start = e.d.type === "horzray" ? e.pts?.[0]?.x ?? e.x1 ?? 0 : 0;
  const width = labelWidth(ctx, e.d);
  const at = fitHorizontalLabel(placed, width, Math.max(0, start), paneW);
  const x = at.h === "right" ? at.x - width : at.h === "center" ? at.x - width / 2 : at.x;
  return { left: x - 3, right: x + width + 3 };
}

const PLACEHOLDER_COLOR = "#787b86";

/**
 * Draw a text tool's label on the chart (called after the tool itself, so
 * the label sits on top). Nothing is drawn while the label is being edited
 * in place — the editor sits over that spot instead. A selected rectangle
 * with no text shows TradingView's grey "+ Add text" in its centre, and
 * its box is registered so a click on it opens the inline editor. An
 * arrow behaves the same (its own help page: "You can edit the text of
 * an arrow directly on the chart"), with the placeholder at the label's
 * mid-line anchor. A trendline shows no "+ Add text" and registers no
 * box: real TradingView has no inline trendline text (verified live
 * 28 Nov 2026) — its text lives only in the Text tab.
 */
export function renderDrawingLabel(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  const d: DrawingLine = e.d;
  if (!TEXT_TOOLS.has(d.type)) return;
  if (editingText.has(d.id)) return;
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
  if (text) {
    const w = labelWidth(ctx, d);
    if (d.type === "trendline" && placed.h === "right") {
      at = { ...placed, x: Math.min(placed.x, paneW - 4), y: placed.y };
      if (at.x - w < 4) at = { ...at, x: Math.min(paneW - 4, w + 4) };
    } else if (d.type === "horizontal" || d.type === "horzray") {
      const start = d.type === "horzray" ? e.pts?.[0]?.x ?? e.x1 ?? 0 : 0;
      at = fitHorizontalLabel(placed, w, Math.max(0, start), paneW);
    } else if (d.type === "rectangle") {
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
    // The "+ Add text" placeholder stays centred in the box on TV,
    // whatever the Text-tab alignment says for real text.
    at = { ...placed, x: (e.x1! + e.x2!) / 2, y: (e.y1! + e.y2!) / 2, h: "center", v: "middle" };
  }
  ctx.save();
  ctx.scale(scope.horizontalPixelRatio, scope.verticalPixelRatio);
  ctx.translate(at.x, at.y);
  if (at.angle) ctx.rotate(at.angle);
  // Offset line labels from the stroke, without moving shape-centred labels.
  const horizontal = d.type === "horizontal" || d.type === "horzray";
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
    textBoxes.set(d.id, { x: minX, y: minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY, fontSize: size });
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
    });
    if (d.type === "rectangle" || d.type === "arrow") registerBox(box);
  } else if ((d.type === "rectangle" || d.type === "arrow") && (e.state === "selected" || e.state === "hovered")) {
    // The placeholder sits at the label's own anchor (the rectangle's box
    // centre, the arrow's mid-line anchor) and keeps the label's vertical
    // alignment, so it lands where the real text will.
    const box = textLabel(ctx, { x: 0, y: 0 }, "+ Add text", {
      size,
      color: PLACEHOLDER_COLOR,
      padX: 4,
      padY: 2,
      radius: 2,
      h: "center",
      v: boxV,
    });
    registerBox(box);
  }
  ctx.restore();
}
