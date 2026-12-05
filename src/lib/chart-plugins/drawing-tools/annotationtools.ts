/**
 * Shared text infrastructure for the kept drawing tools' inline text
 * (trendline / rectangle / arrow / range labels): the in-place editor's
 * state, the recorded text-box rectangles, and the label painter.
 * The text / note / image tools themselves are removed.
 */

/** Drawings whose text is being edited in place: their text is left to the editor. */
export const editingText = new Set<string>();

/** The table cell being edited, per table. */
export const tableEdit = new Map<string, [number, number]>();

/** Where each drawing's editable text box was last drawn (pane CSS px —
 * label placement is computed from CSS-px anchors; InlineTextEditor and
 * inTextBox both consume CSS px). */
export interface TextEditorGeometry {
  /** Unrotated box origin transformed into chart coordinates. */
  x: number; y: number; w: number; h: number; angle: number;
}
export const textBoxes = new Map<string, { x: number; y: number; w: number; h: number; fontSize: number; editor?: TextEditorGeometry }>();
/** Ephemeral inline text, never sent to persistence or the undo stack. */
export const inlineTextDrafts = new Map<string, string>();

/** Drop one drawing's stale text box (on remove / hide). */
export function pruneTextBox(id: string): void {
  textBoxes.delete(id);
}

/** Drop text boxes for drawings no longer in the set. */
export function pruneTextBoxes(ids: ReadonlySet<string>): void {
  for (const id of [...textBoxes.keys()]) if (!ids.has(id)) textBoxes.delete(id);
}

const FONT = "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";
type P = { x: number; y: number };

function measureLines(ctx: CanvasRenderingContext2D, text: string): { lines: string[]; width: number } {
  const lines = (text || " ").split("\n");
  return { lines, width: Math.max(...lines.map((l) => ctx.measureText(l).width)) };
}

/** A padded, rounded text label placed by alignment around `at`. */
export function textLabel(
  ctx: CanvasRenderingContext2D,
  at: P,
  text: string,
  o: {
    size: number;
    color: string;
    bg?: string;
    border?: string;
    padX: number;
    padY: number;
    radius: number;
    h: "left" | "center" | "right";
    v: "top" | "middle" | "bottom";
    shadow?: string;
    bold?: boolean;
    italic?: boolean;
    lineSpacing?: number;
    hideText?: boolean;
  },
): { x: number; y: number; w: number; h: number } {
  ctx.font = `${o.italic ? "italic " : ""}${o.bold ? "bold " : ""}${o.size}px ${FONT}`;
  const { lines, width } = measureLines(ctx, text);
  const gap = o.lineSpacing ?? 0;
  const w = Math.ceil(width) + o.padX * 2;
  const h = lines.length * o.size + (lines.length - 1) * gap + o.padY * 2;
  const x = o.h === "left" ? at.x : o.h === "right" ? at.x - w : at.x - w / 2;
  const y = o.v === "top" ? at.y : o.v === "bottom" ? at.y - h : at.y - h / 2;
  if (o.bg || o.border) {
    ctx.save();
    if (o.shadow) {
      ctx.shadowColor = o.shadow;
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 2;
    }
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, o.radius);
    if (o.bg) {
      ctx.fillStyle = o.bg;
      ctx.fill();
    }
    ctx.restore();
    if (o.border) {
      ctx.beginPath();
      ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, o.radius);
      ctx.strokeStyle = o.border;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
  if (!o.hideText) {
    ctx.fillStyle = o.color;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    lines.forEach((l, i) => ctx.fillText(l, x + o.padX, y + o.padY + i * (o.size + gap) + o.size / 2));
  }
  return { x, y, w, h };
}
