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

function parsePrefs(raw: string | null): TraderPrefs {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as TraderPrefs;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function readTraderPrefs(userId?: string | null): TraderPrefs {
  return parsePrefs(safeStorage.getItem(getTraderPrefsStorageKey(userId)));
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
          const merged = { ...serverPrefs, ...local };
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
        toast.warning("Settings could not be saved", "Browser storage rejected the change.");
        return;
      }
      setPrefs(next);
      applyAccentColorFromPrefs(next);
      dispatchChartPrefsUpdated();
      api.savePreferences(next).catch(() => {});
    },
    [storageKey, userId, setPrefs],
  );

  const savePreference = useMemo(
    () => (key: string, value: string) => {
      const next = { ...prefs, [key]: value };
      savePreferences(next);
    },
    [prefs, savePreferences],
  );

  return {
    prefs,
    loaded,
    savePreference,
    savePreferences,
  };
}
