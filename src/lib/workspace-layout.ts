/** Workspace-only state. Never store account data or credentials here. */
export const WORKSPACE_LAYOUT_KEY = "nexus_workspace_layout_v1";
export type WorkspaceMode = "analysis" | "focus" | "overview";
export interface WorkspaceLayout {
  mode: WorkspaceMode;
  sideWidth: number;
  bottomHeight: number;
}
export const DEFAULT_LAYOUT: WorkspaceLayout = { mode: "analysis", sideWidth: 260, bottomHeight: 260 };

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
export function clampSideWidth(value: unknown, viewportWidth: number): number {
  const max = Math.max(202, finite(viewportWidth, 1200) - 600);
  return Math.round(Math.max(202, Math.min(max, finite(value, DEFAULT_LAYOUT.sideWidth))));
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
