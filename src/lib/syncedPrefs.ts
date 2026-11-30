/**
 * Cloud-synced preference store (leaf module).
 *
 * The chart-preferences row (`chart_preferences`, one row per owner) is a
 * JSON blob; its browser-local cache is the `trader_prefs` blob in
 * localStorage, and `useSupabasePrefsSync` uploads the whole blob (debounced)
 * and restores it on a fresh client. The helpers here read/write single keys
 * of that blob, so a setting that used to live under its own localStorage
 * key can join the cloud row without touching the schema or the
 * `useChartPreferences` parse layer — a write dispatches
 * `chart-preferences-updated`, which is exactly the event the sync hook
 * already listens for.
 *
 * Signed-in owners only: when there is no workspace scope (demo / signed
 * out) every helper is a no-op and callers keep their legacy per-device
 * key, so nothing is ever adopted into another account's row and the
 * signed-out experience is unchanged. A signed-in owner adopts legacy
 * values only through the inspected migration in `useSupabasePrefsSync`
 * (see `legacyCloudSettingsPatch` in `useChartPreferences.ts`), never by
 * silently reading another browser-local key into the cloud row.
 *
 * This module is deliberately a leaf (safe-storage + workspace-scope only)
 * so low-level code that `useChartPreferences` cannot import — routing,
 * the backup toggle, the market recent-symbols list — can use it without
 * an import cycle.
 */

import { safeStorage } from "./safe-storage.ts";
import { workspaceKey, workspaceScope } from "../services/workspace-scope.ts";

/** Dispatched whenever the synced prefs blob changes (local or remote). */
export const CHART_PREFS_UPDATED_EVENT = "chart-preferences-updated";

const TRADER_PREFS_KEY = "trader_prefs";

/** The workspace-scoped blob key for the signed-in owner, or null. */
export function syncedPrefsKey(): string | null {
  const scope = workspaceScope();
  return scope ? workspaceKey(TRADER_PREFS_KEY, scope) : null;
}

function readBlob(): Record<string, string> {
  const key = syncedPrefsKey();
  if (!key) return {};
  try {
    const parsed: unknown = JSON.parse(safeStorage.getItem(key) ?? "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === "string"),
    ) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Raw string value of one synced preference key, or undefined. */
export function readSyncedPref(key: string): string | undefined {
  return readBlob()[key];
}

/**
 * Write one key into the synced prefs blob and notify listeners (the sync
 * hook uploads it on its debounce). False when nobody is signed in — the
 * caller keeps the legacy per-device key in that case.
 */
export function writeSyncedPref(key: string, value: string): boolean {
  const storageKey = syncedPrefsKey();
  if (!storageKey) return false;
  if (!safeStorage.setJSON(storageKey, { ...readBlob(), [key]: value })) return false;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHART_PREFS_UPDATED_EVENT));
  return true;
}

/**
 * Synced value first; the legacy per-device key only when nobody is signed
 * in. A signed-in owner never falls back to a browser-local key here — see
 * the module docstring.
 */
export function readSyncedPrefWithLegacy(key: string, legacyKey: string): string | undefined {
  const synced = readSyncedPref(key);
  if (synced !== undefined) return synced;
  if (workspaceScope() !== null) return undefined;
  const legacy = safeStorage.getItem(legacyKey);
  return legacy === null ? undefined : legacy;
}

/** Parse a JSON-encoded synced pref (array/object), with a fallback. */
export function readSyncedPrefJson<T>(key: string, legacyKey: string, fallback: T): T {
  const raw = readSyncedPrefWithLegacy(key, legacyKey);
  if (raw === undefined) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
