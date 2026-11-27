import type { ChartPreferences } from "../hooks/useChartPreferences.ts";
import type { Theme } from "../hooks/useTheme.ts";
import { normalizeWorkspaceLayout, type WorkspaceLayout } from "./workspace-layout.ts";

const TOGGLES = ["showWicks", "showVerticalGrid", "showHorizontalGrid", "showWatermark"] as const;
const COLORS = ["colorBackground", "colorGrid", "colorScaleText", "candleUpColor", "candleDownColor"] as const;
const APPEARANCE_KEYS = [...TOGGLES, ...COLORS] as const;
type Appearance = Partial<Pick<ChartPreferences, typeof APPEARANCE_KEYS[number]>>;

export const WORKSPACE_FILE_LIMIT = 16 * 1024;
export interface WorkspaceFile {
  format: "nexus-workspace";
  version: 1;
  layout: WorkspaceLayout;
  theme: Theme;
  appearance: Appearance;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function appearanceFrom(object: Record<string, unknown>): Appearance {
  const appearance: Appearance = {};
  for (const key of TOGGLES) {
    const value = object[key];
    if (typeof value === "boolean") appearance[key] = value;
  }
  for (const key of COLORS) {
    const value = object[key];
    if (typeof value === "string" && (value === "" || /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value))) appearance[key] = value;
  }
  return appearance;
}

export function createWorkspaceFile(layout: WorkspaceLayout, theme: Theme, prefs: ChartPreferences): WorkspaceFile {
  return { format: "nexus-workspace", version: 1, layout, theme, appearance: appearanceFrom(prefs as unknown as Record<string, unknown>) };
}

/** Accept only known fields from a portable workspace file. */
export function readWorkspaceFile(text: string, width: number, height: number): WorkspaceFile | null {
  if (new TextEncoder().encode(text).byteLength > WORKSPACE_FILE_LIMIT) return null;
  try {
    const raw: unknown = JSON.parse(text);
    if (!record(raw) || raw.format !== "nexus-workspace" || raw.version !== 1) return null;
    if (!record(raw.layout) || !record(raw.appearance) || (raw.theme !== "dark" && raw.theme !== "light")) return null;
    const { mode, sideWidth, bottomHeight } = raw.layout;
    if ((mode !== "analysis" && mode !== "focus" && mode !== "overview") ||
        typeof sideWidth !== "number" || !Number.isFinite(sideWidth) ||
        typeof bottomHeight !== "number" || !Number.isFinite(bottomHeight)) return null;
    const appearance = appearanceFrom(raw.appearance);
    if (APPEARANCE_KEYS.some(key => Object.hasOwn(raw.appearance as object, key) && !Object.hasOwn(appearance, key))) return null;
    return { format: "nexus-workspace", version: 1, theme: raw.theme, layout: normalizeWorkspaceLayout(raw.layout, width, height), appearance };
  } catch {
    return null;
  }
}
