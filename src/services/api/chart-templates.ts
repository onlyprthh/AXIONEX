import { uid } from "../../lib/uid.ts";
import {
  templatesCollection,
  type ChartTemplateRow,
} from "../persistence.ts";
// Chart templates persist through the central persistence layer (Supabase
// `chart_templates` when signed in, local cache otherwise). The old
// localStorage key `oc_chart_templates` is imported once by the layer.

export interface ChartTemplateContent {
  version: 1;
  /** Snapshot of the TEMPLATE_PREF_KEYS subset of ChartPreferences. */
  prefs: Record<string, string | boolean>;
  indicators: string[];
  plugins: string[];
}

export interface ChartTemplate {
  id: string;
  name: string;
  layoutType: string;
  isDefault: boolean;
  panels: ChartTemplateContent[];
  updatedAt: string;
}

function rowToTemplate(row: ChartTemplateRow): ChartTemplate {
  return {
    id: row.id,
    name: row.name,
    layoutType: row.layout_type,
    isDefault: row.is_default,
    panels: (row.content ?? []) as ChartTemplateContent[],
    updatedAt: row.updated_at,
  };
}

function templateToRow(t: ChartTemplate): ChartTemplateRow {
  return {
    id: t.id,
    user_id: "",
    name: t.name,
    layout_type: t.layoutType,
    content: t.panels,
    is_default: t.isDefault,
    revision: 1,
    deleted_at: null,
    created_at: t.updatedAt,
    updated_at: t.updatedAt,
  };
}

/**
 * The layout to restore when the stored active name is empty or names no
 * template: the default, else the most recently updated. Null when there
 * is nothing to adopt (no templates, or the active name already names
 * one) — the caller then leaves the active layout alone.
 */
export function pickAdoptedTemplate(templates: ChartTemplate[], activeName: string): ChartTemplate | null {
  if (templates.length === 0) return null;
  if (activeName && templates.some((t) => t.name === activeName)) return null;
  const fallback = [...templates].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))[0];
  return templates.find((t) => t.isDefault) ?? fallback ?? null;
}

export const chartTemplatesApi = {
  list: async (): Promise<ChartTemplate[]> => {
    await templatesCollection.load();
    // Dialog presets share this table (layout_type "SETTINGS") — they are
    // appearance snapshots, not chart-layout templates, so they are
    // filtered out here and served by loadDialogPresets() instead.
    return templatesCollection
      .getAll()
      .filter((r) => r.layout_type !== "SETTINGS")
      .map(rowToTemplate);
  },

  /** Upserts by name (unique per user). */
  save: async (name: string, content: ChartTemplateContent, isDefault = false): Promise<ChartTemplate> => {
    const at = new Date().toISOString();
    // A re-save never clears the default flag: the collection overwrites
    // the whole row, so an autosave of the default template (which does
    // not ask to be default) would otherwise un-default it on every tick.
    const existing = templatesCollection.getAll().find((r) => r.name === name);
    const template: ChartTemplate = {
      id: uid(),
      name,
      layoutType: "SINGLE",
      isDefault: isDefault || existing?.is_default === true,
      panels: [content],
      updatedAt: at,
    };
    await templatesCollection.save(templateToRow(template));
    // The collection dedups by name and reuses the existing row's id.
    const saved = templatesCollection.getAll().find((r) => r.name === name);
    return saved ? rowToTemplate(saved) : template;
  },

  remove: async (id: string): Promise<{ deleted: boolean }> => {
    const row = templatesCollection.getAll().find((r) => r.id === id);
    if (row) await templatesCollection.remove(`name:${row.name}`);
    return { deleted: true };
  },
};
