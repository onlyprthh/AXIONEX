import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../services/api.ts";
import { useAuthStore } from "../services/store.tsx";
import { safeStorage } from "../lib/safe-storage.ts";
import { toast } from "../services/toast.ts";
import { workspaceKey, workspaceScope } from "../services/workspace-scope.ts";

export type TraderPrefs = Record<string, string>;

const LEGACY_TRADER_PREFS_KEY = "trader_prefs";
const CHART_PREFS_UPDATED_EVENT = "chart-preferences-updated";

export function getTraderPrefsStorageKey(userId?: string | null): string {
  const scope = workspaceScope();
  if (scope) return workspaceKey(LEGACY_TRADER_PREFS_KEY, scope);
  return userId ? `${LEGACY_TRADER_PREFS_KEY}:${userId}` : LEGACY_TRADER_PREFS_KEY;
}

function normalizePrefs(value: unknown): TraderPrefs {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key, entry]) =>
    typeof entry === "string" && !["__proto__", "constructor", "prototype"].includes(key)));
}

function parsePrefs(raw: string | null): TraderPrefs {
  if (!raw) return {};
  try {
    return normalizePrefs(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function readTraderPrefs(userId?: string | null): TraderPrefs {
  return parsePrefs(safeStorage.getItem(getTraderPrefsStorageKey(userId)));
}

// A-018 live-failures: an in-memory copy of the prefs blob, used when the
// browser rejects a write (quota, private mode, blocked site data). The
// chart must still render the new prefs — the persisted blob stays stale
// until a write succeeds, so the effective local state is the memory copy
// while one exists. Scoped by storage key, so an account switch never
// leaks one user's prefs into another's.
let memoryTraderPrefs: { key: string; prefs: TraderPrefs } | null = null;

/** The effective local prefs: the in-memory copy while a rejected write is unpersisted, else the stored blob. */
export function getEffectiveTraderPrefs(userId?: string | null): TraderPrefs {
  // No explicit user: resolve the current session's user (the signed-out
  // local session is "local-user"). Without this, the no-arg callers —
  // getChartPreferencesFromStorage() and updateChartPreferences()'s
  // baseline — read the unscoped "trader_prefs" key while every write
  // lands in the user-scoped blob ("trader_prefs:local-user"), so a pref
  // change was persisted yet never read back: removing Session Breaks
  // wrote sessionBreaks:false to the blob and the legend row stayed on
  // screen and on reload. An explicit null still means "no user" and
  // keeps the unscoped key.
  const id = userId === undefined ? useAuthStore.getState().user?.id : userId;
  const key = getTraderPrefsStorageKey(id);
  return memoryTraderPrefs?.key === key ? memoryTraderPrefs.prefs : readTraderPrefs(id);
}

/** Keep (or clear, with null) the in-memory copy for the current scope. */
export function setMemoryTraderPrefs(next: TraderPrefs | null, userId?: string | null): void {
  memoryTraderPrefs = next ? { key: getTraderPrefsStorageKey(userId), prefs: { ...next } } : null;
}

export function writeTraderPrefs(prefs: TraderPrefs, userId?: string | null): boolean {
  return safeStorage.setJSON(getTraderPrefsStorageKey(userId), prefs);
}

export function applyAccentColorFromPrefs(prefs: TraderPrefs): void {
  const accent = prefs.accentColor;
  if (!accent) return;
  document.documentElement.style.setProperty("--accent", accent);
}

function dispatchChartPrefsUpdated(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CHART_PREFS_UPDATED_EVENT));
}

export function useTraderPreferences() {
  const userId = useAuthStore((s) => s.user?.id);
  const storageKey = getTraderPrefsStorageKey(userId);
  // Tagged by user so a change of account needs no reset effect: preferences
  // belonging to the previous user stop matching and the local set is read
  // fresh instead.
  const [stored, setStored] = useState<{ storageKey: string; prefs: TraderPrefs }>(() => ({
    storageKey,
    prefs: readTraderPrefs(userId),
  }));
  const prefs = stored.storageKey === storageKey ? stored.prefs : readTraderPrefs(userId);
  const setPrefs = useCallback(
    (next: TraderPrefs) => setStored({ storageKey, prefs: next }),
    [storageKey],
  );
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    const local = readTraderPrefs(userId);
    applyAccentColorFromPrefs(local);

    api
      .getPreferences()
      .then((serverPrefs: TraderPrefs | null) => {
        if (!active || getTraderPrefsStorageKey(useAuthStore.getState().user?.id) !== storageKey) return;
        if (serverPrefs && typeof serverPrefs === "object") {
          const merged = { ...normalizePrefs(serverPrefs), ...readTraderPrefs(userId) };
          setStored({ storageKey, prefs: merged });
          writeTraderPrefs(merged, userId);
          applyAccentColorFromPrefs(merged);
        }
        setLoaded(true);
      })
      .catch(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, [storageKey, userId]);

  const savePreferences = useMemo(
    () => (next: TraderPrefs) => {
      if (getTraderPrefsStorageKey(useAuthStore.getState().user?.id) !== storageKey) return;
      if (!writeTraderPrefs(next, userId)) {
        // A-018 live-failures: storage rejected the write — the edit must
        // still render (in memory) instead of silently showing stale prefs.
        setMemoryTraderPrefs(next, userId);
        setPrefs(next);
        applyAccentColorFromPrefs(next);
        dispatchChartPrefsUpdated();
        toast.warning("Settings could not be saved", "Browser storage rejected the change.");
        return;
      }
      setMemoryTraderPrefs(null, userId);
      setPrefs(next);
      applyAccentColorFromPrefs(next);
      dispatchChartPrefsUpdated();
      api.savePreferences(next).catch(() => {});
    },
    [storageKey, userId, setPrefs],
  );

  const savePreference = useMemo(
    () => (key: string, value: string) => {
      // Other dialogs and hook instances can write the same store; merge
      // against the latest persisted snapshot rather than a render closure.
      // A-018: build on the effective state, so an edit made while a
      // rejected write is unpersisted does not clobber it.
      if (getTraderPrefsStorageKey(useAuthStore.getState().user?.id) !== storageKey) return;
      const next = { ...getEffectiveTraderPrefs(userId), [key]: value };
      savePreferences(next);
    },
    [storageKey, userId, savePreferences],
  );

  return {
    prefs,
    loaded,
    savePreference,
    savePreferences,
  };
}
