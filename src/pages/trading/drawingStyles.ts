import { readTraderPrefs, writeTraderPrefs } from "../../hooks/useTraderPreferences.ts";
import { useAuthStore } from "../../services/store.tsx";
import type { DrawingLine } from "./constants.ts";
import { SCHEMA_VERSION, styleFieldKeysFor, validateStylePatch } from "./drawing-settings-schema.ts";

// Per-user, persisted drawing style defaults (new drawings inherit the default
// for their type) and named style templates (apply a saved look to a drawing).
// Per-tool typed: a template records its tool (+ side for positions) and is
// only ever offered/applied to that tool; stored values are validated
// against the tool's schema on read (unknown keys dropped, numbers clamped).

// A style patch is any subset of a drawing's fields; which keys a tool
// may actually carry is decided at runtime by its schema
// (`styleFieldKeysFor`) in `validateStylePatch` / `pickStyle` — the type
// stays wide so a per-tool rebuild never needs a second hand-maintained
// field list here (the drift that used to drop position/fib/text fields
// from defaults and templates).
export type StylePatch = Partial<DrawingLine>;

export interface DrawingTemplate {
  name: string;
  style: StylePatch;
  /** Tool this template belongs to; templates never cross tools. */
  tool: string;
  /** Position side, so a long template is never offered on a short. */
  side?: "long" | "short";
  schemaVersion?: number;
}

export const DRAWING_STYLES_EVENT = "drawing-styles-updated";
const DEFAULTS_KEY = "drawingDefaults";
const TEMPLATES_KEY = "drawingTemplates";

function userId(): string | undefined {
  return useAuthStore.getState().user?.id;
}

function parse<T>(raw: string | undefined, fallback: T): T {
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function persist(key: string, value: unknown): void {
  const id = userId();
  writeTraderPrefs({ ...readTraderPrefs(id), [key]: JSON.stringify(value) }, id);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(DRAWING_STYLES_EVENT));
}

/** Style-only fields of a drawing, pruned to its tool's schema keys.
 * Derived from the schema (`styleFieldKeysFor`), never hand-listed: the
 * allow-list is the schema itself, so a per-tool rebuild that adds a
 * field automatically carries it into defaults and templates. */
export function pickStyle(d: DrawingLine): StylePatch {
  const out: Record<string, unknown> = {};
  const rec = d as unknown as Record<string, unknown>;
  for (const key of styleFieldKeysFor(d.type)) {
    const v = rec[key];
    if (v !== undefined) out[key] = v;
  }
  return validateStylePatch(d.type, out) as StylePatch;
}

export function getStyleDefaults(): Record<string, StylePatch> {
  const raw = parse<Record<string, unknown>>(readTraderPrefs(userId())[DEFAULTS_KEY], {});
  const out: Record<string, StylePatch> = {};
  for (const [tool, style] of Object.entries(raw)) {
    if (!style || typeof style !== "object") continue;
    const validated = validateStylePatch(tool, style as Record<string, unknown>);
    if (Object.keys(validated).length) out[tool] = validated as StylePatch;
  }
  return out;
}

export function setTypeDefault(type: string, d: DrawingLine): void {
  persist(DEFAULTS_KEY, { ...getStyleDefaults(), [type]: pickStyle(d) });
}

export function getTemplates(): DrawingTemplate[] {
  const raw = parse<unknown[]>(readTraderPrefs(userId())[TEMPLATES_KEY], []);
  if (!Array.isArray(raw)) return [];
  const out: DrawingTemplate[] = [];
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const rec = t as Partial<DrawingTemplate>;
    if (typeof rec.name !== "string" || !rec.name) continue;
    if (!rec.style || typeof rec.style !== "object") continue;
    // Templates saved before tool scoping have no tool: they cannot be
    // trusted to a tool, so they are dropped rather than applied anywhere.
    if (typeof rec.tool !== "string" || !rec.tool) continue;
    const style = validateStylePatch(rec.tool, rec.style as Record<string, unknown>) as StylePatch;
    out.push({ name: rec.name, style, tool: rec.tool, side: rec.side, schemaVersion: rec.schemaVersion ?? SCHEMA_VERSION });
  }
  return out;
}

/** Templates for one tool only (position templates also match side). */
export function getTemplatesFor(type: string, side?: "long" | "short"): DrawingTemplate[] {
  return getTemplates().filter((t) => t.tool === type && (type !== "position" || !t.side || !side || t.side === side));
}

export function saveTemplate(name: string, d: DrawingLine): void {
  const templates = getTemplates().filter((t) => !(t.name === name && t.tool === d.type));
  templates.push({
    name,
    style: pickStyle(d),
    tool: d.type,
    side: d.type === "position" ? d.side : undefined,
    schemaVersion: SCHEMA_VERSION,
  });
  persist(TEMPLATES_KEY, templates);
}

export function deleteTemplate(name: string, tool?: string): void {
  persist(
    TEMPLATES_KEY,
    getTemplates().filter((t) => !(t.name === name && (tool === undefined || t.tool === tool))),
  );
}

/** Alias with the drawing-template name (the chart-template delete is separate). */
export const deleteDrawingTemplate = deleteTemplate;
