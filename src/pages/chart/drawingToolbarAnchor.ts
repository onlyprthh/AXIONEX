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
