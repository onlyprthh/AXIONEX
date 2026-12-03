import { readTraderPrefs, writeTraderPrefs } from "../../hooks/useTraderPreferences.ts";
import { toast } from "../../services/toast.ts";
import { drawingsEqual } from "../../lib/drawing-equals.ts";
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
  const current = readTraderPrefs(id);
  const encoded = JSON.stringify(value);
  if (current[key] === encoded) return;
  if (!writeTraderPrefs({ ...current, [key]: encoded }, id)) {
    toast.warning("Drawing settings could not be saved", "Browser storage rejected the change.");
    return;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(DRAWING_STYLES_EVENT));
    window.dispatchEvent(new Event("chart-preferences-updated"));
  }
}

/** Style-only fields of a drawing, pruned to its tool's schema keys.
 * Derived from the schema (`styleFieldKeysFor`), never hand-listed: the
 * allow-list is the schema itself, so a per-tool rebuild that adds a
 * field automatically carries it into defaults and templates. Content
 * keys (`text`, `fibLevelTexts`) are excluded by `styleFieldKeysFor`
 * (A-039): a label is per-drawing content, not style, and a saved
 * default must never carry one into a new drawing. */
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
  const raw = parse<unknown>(readTraderPrefs(userId())[DEFAULTS_KEY], {});
  const out: Record<string, StylePatch> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [tool, style] of Object.entries(raw)) {
    if (["__proto__", "constructor", "prototype"].includes(tool)) continue;
    if (!style || typeof style !== "object" || Array.isArray(style)) continue;
    const validated = validateStylePatch(tool === "position:long" || tool === "position:short" ? "position" : tool, style as Record<string, unknown>);
    if (Object.keys(validated).length) out[tool] = validated as StylePatch;
  }
  return out;
}

export function setTypeDefault(type: string, d: DrawingLine): void {
  const key = type === "position" ? `position:${d.side === "short" ? "short" : "long"}` : type;
  persist(DEFAULTS_KEY, { ...getStyleDefaults(), [key]: pickStyle(d) });
}

/** Only explicit style edits update the reusable default. Moving/deleting a
 * drawing, opening settings, Cancel, and unchanged OK never write defaults.
 * A change to an older drawing only updates the fields actually edited. */
export function rememberDrawingStyle(before: DrawingLine, after: DrawingLine): void {
  if (before.type !== after.type) return;
  const a = pickStyle(before) as Record<string, unknown>;
  const b = pickStyle(after) as Record<string, unknown>;
  const changed = Object.keys({...a,...b}).filter(key => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
  if (!changed.length) return;
  const defaults = getStyleDefaults();
  const key = after.type === "position" ? `position:${after.side === "short" ? "short" : "long"}` : after.type;
  const previous = defaults[key] ?? defaults[after.type];
  const next: Record<string, unknown> = {...(previous ?? b)};
  for (const key of changed) {
    if (b[key] === undefined) delete next[key];
    else next[key] = b[key];
  }
  // Ratio edits move the order, active set and ratio-keyed styling as a
  // unit; don't combine a new set of ratios with an older default's maps.
  if (changed.some(key => key === "fibLevels" || key === "fibLevelOrder")) {
    for (const key of ["fibLevels","fibLevelOrder","fibLevelColors","fibLevelStyles","fibLevelOpacities","fibLevelTexts"]) {
      if (b[key] === undefined) delete next[key]; else next[key] = b[key];
    }
  }
  if (previous && drawingsEqual(previous as DrawingLine, next as unknown as DrawingLine)) return;
  persist(DEFAULTS_KEY, {...defaults,[key]:next});
}

export function getTemplates(): DrawingTemplate[] {
  const raw = parse<unknown[]>(readTraderPrefs(userId())[TEMPLATES_KEY], []);
  if (!Array.isArray(raw)) return [];
  const out: DrawingTemplate[] = [];
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const rec = t as Partial<DrawingTemplate>;
    if (typeof rec.name !== "string" || !rec.name) continue;
    if (!rec.style || typeof rec.style !== "object" || Array.isArray(rec.style)) continue;
    // Templates saved before tool scoping have no tool: they cannot be
    // trusted to a tool, so they are dropped rather than applied anywhere.
    if (typeof rec.tool !== "string" || !rec.tool || ["__proto__", "constructor", "prototype"].includes(rec.tool)) continue;
    if (rec.side !== undefined && rec.side !== "long" && rec.side !== "short") continue;
    const style = validateStylePatch(rec.tool, rec.style as Record<string, unknown>) as StylePatch;
    out.push({ name: rec.name, style, tool: rec.tool, side: rec.side, schemaVersion: rec.schemaVersion ?? SCHEMA_VERSION });
  }
  return out;
}

/** Templates for one tool only (position templates also match side). */
export function getTemplatesFor(type: string, side?: "long" | "short"): DrawingTemplate[] {
  const matches = getTemplates().filter((t) => t.tool === type && (type !== "position" || !t.side || !side || t.side === side));
  if (type !== "position" || !side) return matches;
  // A legacy shared template is a fallback; a side-specific template wins.
  const byName = new Map<string, DrawingTemplate>();
  for (const t of matches) {
    if (!byName.has(t.name) || t.side === side) byName.set(t.name, t);
  }
  return [...byName.values()];
}

export function saveTemplate(name: string, d: DrawingLine): void {
  const side = d.type === "position" ? (d.side === "short" ? "short" : "long") : undefined;
  const templates = getTemplates().filter((t) => !(t.name === name && t.tool === d.type && (d.type !== "position" || t.side === side)));
  templates.push({
    name,
    style: pickStyle(d),
    tool: d.type,
    side,
    schemaVersion: SCHEMA_VERSION,
  });
  persist(TEMPLATES_KEY, templates);
}

export function deleteTemplate(name: string, tool?: string, side?: "long" | "short" | null): void {
  persist(
    TEMPLATES_KEY,
    getTemplates().filter((t) => !(t.name === name && (tool === undefined || t.tool === tool) &&
      (side === undefined || (t.side ?? null) === side))),
  );
}

