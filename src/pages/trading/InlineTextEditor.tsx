import { useEffect, useRef, useState } from "react";
import { editingText, tableEdit, textBoxes } from "../../lib/chart-plugins/drawing-tools/annotationtools.ts";
import type { DrawingLine } from "./constants.ts";

const FONT = "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";

// Each tool's default text colour (its factory textColor / color).
const TEXT_COLOR: Record<string, string> = {
  textnote: "#000000",
  pin: "#000000",
  table: "#000000",
  signpost: "#000000",
  callout: "#ffffff",
  comment: "#ffffff",
};

/**
 * TradingView's in-place text editing: the text is typed right where it is
 * drawn. The canvas leaves the drawing's text out while this transparent
 * text area sits exactly over the box the renderer last drew, in the same
 * font, and follows it as the chart moves. Esc or clicking away finishes.
 *
 * Keystrokes stay LOCAL (draft state): committing on every keystroke used
 * to push one undo op + one local + cloud write per character, so typing
 * "Hello" cost 5 history ops, 5 rewrites and 5 upserts. The drawing is
 * updated exactly once, on close, with the pre-edit text as the undo
 * `before`.
 */
export function InlineTextEditor({
  drawing,
  cell,
  onChange,
  onClose,
  onRepaint,
  onDoubleClick,
}: {
  drawing: DrawingLine;
  cell?: [number, number];
  onChange: (d: DrawingLine) => void;
  /** Called with the committed drawing (or the unchanged one) on close. */
  onClose: (final?: DrawingLine) => void;
  /** Ask the chart to redraw (the canvas must drop / restore the text). */
  onRepaint: () => void;
  /** Double-click is a settings gesture even on the text area
   * (TradingView): the editor's textarea sits over the label and steals
   * the second click, so the manager's container never sees that
   * dblclick — the editor forwards it instead. */
  onDoubleClick?: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // The click that placed the drawing ends after the editor opens; its
  // mouseup must not count as clicking away.
  const [openedAt] = useState(() => performance.now());
  const [box, setBox] = useState(() => textBoxes.get(drawing.id) ?? null);
  const id = drawing.id;
  const [row, col] = cell ?? [-1, -1];

  const cells = drawing.cells ?? [["", "", ""], ["", "", ""], ["", "", ""]];
  const initialValue = row >= 0 ? (cells[row]?.[col] ?? "") : (drawing.text ?? "");
  const [draft, setDraft] = useState(initialValue);
  // Committed at most once: blur, Escape and double-click all funnel
  // through `finish`, and the parent unmounts the editor on close.
  const committedRef = useRef(false);
  const finish = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    if (draft !== initialValue) {
      let final: DrawingLine;
      if (row >= 0) {
        const next = cells.map((r) => [...r]);
        next[row]![col] = draft;
        final = { ...drawing, cells: next };
      } else {
        final = { ...drawing, text: draft };
      }
      onChange(final);
      onClose(final);
    } else {
      onClose(drawing);
    }
  };

  useEffect(() => {
    editingText.add(id);
    if (row >= 0) tableEdit.set(id, [row, col]);
    onRepaint();
    let raf = 0;
    const follow = () => {
      const b = textBoxes.get(id) ?? null;
      setBox((prev) => (prev && b && prev.x === b.x && prev.y === b.y && prev.w === b.w && prev.h === b.h ? prev : b));
      raf = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(raf);
      editingText.delete(id);
      tableEdit.delete(id);
      onRepaint();
    };
    // The editor lives for one drawing / cell; onRepaint is stable enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, row, col]);

  const value = draft;
  const setValue = (text: string) => setDraft(text);
  // The box is known only once the canvas has drawn the new text drawing.
  if (!box) return null;
  const size = box.fontSize;
  const lines = Math.max(1, value.split("\n").length);
  return (
    <textarea
      ref={ref}
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") finish();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        finish();
        onDoubleClick?.();
      }}
      onBlur={(e) => {
        if (performance.now() - openedAt < 400) {
          const el = e.currentTarget;
          requestAnimationFrame(() => el.focus());
          return;
        }
        finish();
      }}
      spellCheck={false}
      className="absolute z-20 resize-none overflow-hidden border-0 bg-transparent p-0 outline-none"
      style={{
        left: box.x,
        top: box.y,
        width: Math.max(box.w, 8) + size,
        height: Math.max(box.h, lines * size),
        font: `${drawing.italic ? "italic " : ""}${drawing.bold ? "bold " : ""}${size}px ${FONT}`,
        lineHeight: `${size}px`,
        // R5: fall back to the drawing's own colour (the renderer's
        // `textColor ?? color`) — a rectangle used to edit in black while
        // its canvas label rendered purple.
        color: drawing.textColor ?? TEXT_COLOR[drawing.type] ?? drawing.color ?? "#000000",
        caretColor: drawing.textColor ?? TEXT_COLOR[drawing.type] ?? drawing.color ?? "#000000",
      }}
    />
  );
}
