/**
 * A-032: the floating toolbar is anchored to the SELECTED drawing, not to
 * the cursor — TradingView-like, just above the drawing, clamped inside
 * the chart pane so it never leaves the visible area. The position is a
 * pure function of the drawing's screen bounds and the pane size.
 *
 * Lives in its own module (not DrawingToolbar.tsx) so the component file
 * only exports components — react-refresh/only-export-components.
 */
export interface DrawingScreenBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const TOOLBAR_GAP_PX = 8;
export const TOOLBAR_HEIGHT_PX = 38;

/**
 * A-038: the owner's dragged toolbar position, in pane pixels. Null =
 * never dragged — the toolbar anchors to the selected drawing (A-032).
 * Stored as a JSON string in the chart_preferences row
 * (`drawingToolbarPosition`), so it survives reloads and sign-ins.
 */
export interface ToolbarPosition {
  left: number;
  top: number;
}

/** Parse a stored toolbar position; anything malformed reads as never-dragged. */
export function parseToolbarPosition(value: string | undefined): ToolbarPosition | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const { left, top } = parsed as Record<string, unknown>;
    if (typeof left !== "number" || typeof top !== "number" || !Number.isFinite(left) || !Number.isFinite(top)) return null;
    return { left, top };
  } catch {
    return null;
  }
}

/** Serialize a toolbar position for the prefs row (whole pixels). */
export function serializeToolbarPosition(pos: ToolbarPosition): string {
  return JSON.stringify({ left: Math.round(pos.left), top: Math.round(pos.top) });
}

/** Clamp an explicit position inside the pane (same margins as the anchor). */
export function clampToolbarPosition(
  pos: ToolbarPosition,
  paneWidth: number,
  paneHeight: number,
  barWidth: number,
  barHeight: number = TOOLBAR_HEIGHT_PX,
): ToolbarPosition {
  const margin = TOOLBAR_GAP_PX;
  const maxLeft = Math.max(margin, paneWidth - barWidth - margin);
  const maxTop = Math.max(margin, paneHeight - barHeight - margin);
  return {
    left: Math.max(margin, Math.min(maxLeft, pos.left)),
    top: Math.max(margin, Math.min(maxTop, pos.top)),
  };
}

/** Top-left of the toolbar for the given drawing bounds, clamped in-pane. */
export function anchorToolbarWithin(
  bounds: DrawingScreenBounds | null,
  paneWidth: number,
  paneHeight: number,
  barWidth: number,
  barHeight: number = TOOLBAR_HEIGHT_PX,
): { left: number; top: number } {
  const margin = TOOLBAR_GAP_PX;
  const maxLeft = Math.max(margin, paneWidth - barWidth - margin);
  const maxTop = Math.max(margin, paneHeight - barHeight - margin);
  if (!bounds) return { left: maxLeft, top: 11 };
  const centerX = (bounds.left + bounds.right) / 2;
  const left = Math.max(margin, Math.min(maxLeft, centerX - barWidth / 2));
  // Above the drawing; below it when there is no room above; clamped so
  // the bar never leaves the pane even for a drawing at the very edge.
  const above = bounds.top - barHeight - TOOLBAR_GAP_PX;
  const top = above >= margin ? above : Math.min(bounds.bottom + TOOLBAR_GAP_PX, maxTop);
  return { left, top: Math.max(margin, Math.min(maxTop, top)) };
}
