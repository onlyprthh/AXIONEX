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
      const rightFirst = e.x2 >= e.x1;
      const ax = rightFirst ? e.x2 : e.x1;
      const ay = rightFirst ? e.y2 : e.y1;
      const bx = rightFirst ? e.x1 : e.x2;
      const by = rightFirst ? e.y1 : e.y2;
      return { x: ax, y: ay, angle: readableAngle(ax - bx, ay - by), h: h("right"), v: v("middle") };
    }
    case "horizontal":
    case "horzray": {
      if (e.y1 === null) return null;
      return { x: paneW - 8, y: e.y1, angle: 0, h: h("right"), v: v("middle") };
    }
    case "vertical": {
      if (e.x1 === null) return null;
      return { x: e.x1, y: 12, angle: -Math.PI / 2, h: h("center"), v: v("middle") };
    }
    case "crossline": {
      if (e.x1 === null || e.y1 === null) return null;
      return { x: e.x1 + 8, y: e.y1, angle: 0, h: h("left"), v: v("middle") };
    }
    case "rectangle":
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

const PLACEHOLDER_COLOR = "#787b86";

/**
 * Draw a text tool's label on the chart (called after the tool itself, so
 * the label sits on top). Nothing is drawn while the label is being edited
 * in place — the editor sits over that spot instead. A selected rectangle
 * with no text shows TradingView's grey "+ Add text" in its centre, and
 * its box is registered so a click on it opens the inline editor.
 */
export function renderDrawingLabel(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  const d: DrawingLine = e.d;
  if (!TEXT_TOOLS.has(d.type)) return;
  if (editingText.has(d.id)) return;
  const paneW = scope.mediaSize.width;
  const at = labelPlacement(e, paneW);
  if (!at) return;
  const ctx = scope.context;
  const size = d.fontSize ?? 12;
  const color = d.textColor ?? d.color;
  ctx.save();
  ctx.scale(scope.horizontalPixelRatio, scope.verticalPixelRatio);
  ctx.translate(at.x, at.y);
  if (at.angle) ctx.rotate(at.angle);
  // Offset line labels from the stroke, without moving shape-centred labels.
  const lineLabel = ["trendline", "horizontal", "horzray", "vertical", "crossline", "channel", "flatbottom", "disjointchannel"].includes(d.type);
  if (lineLabel) ctx.translate(0, at.v === "top" ? 5 : -5);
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
      v: lineLabel && at.v === "middle" ? "bottom" : at.v,
      bold: d.bold,
      italic: d.italic,
    });
    if (d.type === "rectangle") {
      // Box in pane coordinates (the label was drawn rotated by 0 for a
      // rectangle, so the returned box is already in pane space).
      textBoxes.set(d.id, { x: at.x + box.x, y: at.y + box.y, w: box.w, h: box.h, fontSize: size });
    }
  } else if (d.type === "rectangle" && (e.state === "selected" || e.state === "hovered")) {
    const box = textLabel(ctx, { x: 0, y: 0 }, "+ Add text", {
      size,
      color: PLACEHOLDER_COLOR,
      padX: 4,
      padY: 2,
      radius: 2,
      h: "center",
      v: "middle",
    });
    textBoxes.set(d.id, { x: at.x + box.x, y: at.y + box.y, w: box.w, h: box.h, fontSize: size });
  }
  ctx.restore();
}
