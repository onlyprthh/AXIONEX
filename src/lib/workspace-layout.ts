/** Workspace-only state. Never store account data or credentials here. */
export const WORKSPACE_LAYOUT_KEY = "nexus_workspace_layout_v1";
export type WorkspaceMode = "analysis" | "focus" | "overview";
export interface WorkspaceLayout {
  mode: WorkspaceMode;
  sideWidth: number;
  bottomHeight: number;
}
export const DEFAULT_LAYOUT: WorkspaceLayout = { mode: "analysis", sideWidth: 332, bottomHeight: 260 };

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
/** The watchlist/details content minimum with default columns — below this,
 * prices clip and flag icons overlap. 332px is the measured fit minimum:
 * default value tracks (76 + 70 + 63) + 24px row actions + a 99px symbol
 * cell (12px indent + 28px dual-flag pair + 6px gap + the 53px "AUDUSD"
 * ticker) + rounding. */
export const MIN_SIDE_WIDTH = 332;
export function clampSideWidth(value: unknown, viewportWidth: number): number {
  const max = Math.max(MIN_SIDE_WIDTH, finite(viewportWidth, 1200) - 600);
  return Math.round(Math.max(MIN_SIDE_WIDTH, Math.min(max, finite(value, DEFAULT_LAYOUT.sideWidth))));
}
/**
 * The window-resize step for `sideWidth`, restore-aware: when the viewport
 * narrows, the width the viewport squeezes out is remembered as `lastWide`
 * instead of being forgotten; when the viewport widens again, that width is
 * restored (clamped to the new viewport) instead of keeping the narrow
 * value — and the narrow value must never be persisted as the user's width.
 * `lastWide` is the user's chosen width (a drag, a reset or a keyboard
 * step updates it at the call site); this helper only stashes on a shrink.
 */
export function nextSideWidthOnResize(
  current: number,
  lastWide: number,
  prevViewportWidth: number,
  viewportWidth: number,
): { width: number; lastWide: number } {
  if (viewportWidth < prevViewportWidth) {
    const clamped = clampSideWidth(current, viewportWidth);
    return { width: clamped, lastWide: clamped < current ? Math.max(lastWide, current) : lastWide };
  }
  if (viewportWidth > prevViewportWidth) {
    return { width: clampSideWidth(Math.max(current, lastWide), viewportWidth), lastWide };
  }
  return { width: clampSideWidth(current, viewportWidth), lastWide };
}
export function clampBottomHeight(value: unknown, viewportHeight: number): number {
  const max = Math.max(120, finite(viewportHeight, 800) * 0.7);
  return Math.round(Math.max(120, Math.min(max, finite(value, DEFAULT_LAYOUT.bottomHeight))));
}
export function normalizeWorkspaceLayout(value: unknown, width: number, height: number): WorkspaceLayout {
  const raw = value && typeof value === "object" ? value as Partial<WorkspaceLayout> : {};
  return {
    mode: raw.mode === "focus" || raw.mode === "overview" ? raw.mode : "analysis",
    sideWidth: clampSideWidth(raw.sideWidth, width),
    bottomHeight: clampBottomHeight(raw.bottomHeight, height),
  };
}
