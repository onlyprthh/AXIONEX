import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../services/api.ts";
import { useAuthStore } from "../services/store.tsx";
import { safeStorage } from "../lib/safe-storage.ts";
import { toast } from "../services/toast.ts";

export type TraderPrefs = Record<string, string>;

const LEGACY_TRADER_PREFS_KEY = "trader_prefs";
const CHART_PREFS_UPDATED_EVENT = "chart-preferences-updated";

export function getTraderPrefsStorageKey(userId?: string | null): string {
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
  const scoped = parsePrefs(safeStorage.getItem(getTraderPrefsStorageKey(userId)));
  if (Object.keys(scoped).length > 0) return scoped;
  return parsePrefs(safeStorage.getItem(LEGACY_TRADER_PREFS_KEY));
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
  // Tagged by user so a change of account needs no reset effect: preferences
  // belonging to the previous user stop matching and the local set is read
  // fresh instead.
  const [stored, setStored] = useState<{ userId: string | undefined; prefs: TraderPrefs }>(() => ({
    userId,
    prefs: readTraderPrefs(userId),
  }));
  const prefs = stored.userId === userId ? stored.prefs : readTraderPrefs(userId);
  const setPrefs = useCallback(
    (next: TraderPrefs) => setStored({ userId, prefs: next }),
    [userId],
  );
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    const local = readTraderPrefs(userId);
    applyAccentColorFromPrefs(local);

    api
      .getPreferences()
      .then((serverPrefs: TraderPrefs | null) => {
        if (!active || useAuthStore.getState().user?.id !== userId) return;
        if (serverPrefs && typeof serverPrefs === "object") {
          const merged = { ...serverPrefs, ...local };
          setStored({ userId, prefs: merged });
          writeTraderPrefs(merged, userId);
          applyAccentColorFromPrefs(merged);
        }
        setLoaded(true);
      })
      .catch(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, [userId]);

  const savePreferences = useMemo(
    () => (next: TraderPrefs) => {
      if (!writeTraderPrefs(next, userId)) {
        toast.warning("Settings could not be saved", "Browser storage rejected the change.");
        return;
      }
      setPrefs(next);
      applyAccentColorFromPrefs(next);
      dispatchChartPrefsUpdated();
      api.savePreferences(next).catch(() => {});
    },
    [userId, setPrefs],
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
