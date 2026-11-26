import { useEffect, useRef } from "react";
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
  type ChartPreferences,
} from "./useChartPreferences.ts";
import {
  canSyncToSupabase,
  dispatchSyncStatus,
  getSupabaseUserId,
  pendingSupabaseWrites,
  retrySupabaseWrites,
  supabasePrefs,
} from "../services/supabase.ts";

/**
 * Chart-preference autosave to Supabase (table `chart_preferences`).
 *
 * Preferences in this repo are per user, not per symbol, so they sync under
 * one row per user (symbol ""). On mount, remote prefs — when a Supabase
 * session exists — win over the local copy; every later change is
 * debounce-saved (~800ms) after the local write. While there is no session
 * the local store stays the store of record and nothing is sent.
 */
const PREFS_DEBOUNCE_MS = 800;

export function useSupabasePrefsSync(): void {
  const applyingRemoteRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Retry durable queued mutations while this browser is open. Account
  // changes are checked before every request; no background server is used.
  useEffect(() => {
    let running = false;
    const retry = async () => {
      if (running || !pendingSupabaseWrites()) return;
      running = true;
      try {
        const owner = getSupabaseUserId();
        const ok = await retrySupabaseWrites();
        if (owner === getSupabaseUserId()) dispatchSyncStatus(ok ? "supabase" : "offline", ok ? "Pending changes synchronized" : "Saved locally — synchronization pending");
      } finally { running = false; }
    };
    const run = () => { void retry(); };
    run();
    const timer = window.setInterval(run, 30_000);
    window.addEventListener("online", run);
    return () => { window.clearInterval(timer); window.removeEventListener("online",run); };
  }, []);

  // Restore remote prefs once, on mount.
  useEffect(() => {
    let cancelled = false;
    const owner = getSupabaseUserId();
    const before = JSON.stringify(getChartPreferencesFromStorage());
    void (async () => {
      const remote = await supabasePrefs.load("");
      if (cancelled || !remote || owner !== getSupabaseUserId() || before !== JSON.stringify(getChartPreferencesFromStorage())) return;
      const local = getChartPreferencesFromStorage();
      const patch: Partial<ChartPreferences> = {};
      for (const [key, value] of Object.entries(remote)) {
        if (key in local && local[key as keyof ChartPreferences] !== value) {
          (patch as Record<string, unknown>)[key] = value;
        }
      }
      if (Object.keys(patch).length === 0) return;
      applyingRemoteRef.current = true;
      updateChartPreferences(patch);
      // The update above fires the same event this hook listens to; the
      // flag keeps that echo from writing the identical prefs straight back.
      window.setTimeout(() => {
        applyingRemoteRef.current = false;
      }, 0);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounce-save every local preference change.
  useEffect(() => {
    const onPrefsUpdated = () => {
      if (applyingRemoteRef.current) return;
      if (!canSyncToSupabase()) return;
      if (timerRef.current) clearTimeout(timerRef.current);
      const owner = getSupabaseUserId();
      const prefs = getChartPreferencesFromStorage() as unknown as Record<string, unknown>;
      dispatchSyncStatus("saving", "Saving…");
      timerRef.current = setTimeout(() => {
        if (owner !== getSupabaseUserId()) return;
        void supabasePrefs.save("", prefs).then((ok) => {
          dispatchSyncStatus(ok ? "supabase" : "offline", ok ? "Saved to Supabase" : "Saved locally — Supabase sync failed");
        });
      }, PREFS_DEBOUNCE_MS);
    };
    window.addEventListener("chart-preferences-updated", onPrefsUpdated);
    return () => {
      window.removeEventListener("chart-preferences-updated", onPrefsUpdated);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);
}
