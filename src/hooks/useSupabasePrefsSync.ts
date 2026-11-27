import { useEffect, useRef } from "react";
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
  type ChartPreferences,
} from "./useChartPreferences.ts";
import {
  dispatchSyncStatus,
  startSyncRetryLoop,
  supabasePrefs,
} from "../services/supabase.ts";
import { bumpRevision, getWritten, observeRevision, prefsScope, recordWritten } from "../services/revisions.ts";
import { recordConflict } from "../services/persistence.ts";
import { WORKSPACE_FLUSH_EVENT, workspaceScope } from "../services/workspace-scope.ts";

/**
 * Chart-preference autosave to Supabase (table `chart_preferences`).
 *
 * Preferences in this repo are per user, not per symbol, so they sync under
 * one row per user (symbol ""). On mount, remote prefs — when a Supabase
 * session exists — win over the local copy; every later change is
 * debounce-saved (350ms) after the local write. While there is no session
 * the local store stays the store of record and nothing is sent.
 *
 * Phase 4: the retry is the exponential-backoff loop in supabase.ts
 * (replacing the fixed 30 s interval), every write carries a revision
 * (optimistic concurrency), and a local-vs-cloud disagreement is
 * recorded as a conflict instead of silently overwriting. This hook also
 * starts the Realtime client (lazy-loaded, so it adds nothing to the
 * first-load payload) once the owner is signed in.
 */
const PREFS_DEBOUNCE_MS = 350;

export function useSupabasePrefsSync(): void {
  const applyingRemoteRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPrefsRef = useRef<{ scope: string | null; prefs: Record<string, unknown> } | null>(null);

  // Retry durable queued mutations while this browser is open. The loop
  // lives in supabase.ts: exponential backoff with jitter, capped, and a
  // stuck state after 10 consecutive failures (a manual retry, a new
  // write, or the browser coming back online resets it).
  useEffect(() => {
    const stop = startSyncRetryLoop();
    return stop;
  }, []);

  // Start the Realtime client (lazy) once the owner is signed in. It
  // subscribes the 13 collections to postgres_changes and falls back to
  // a 45 s poll when the socket cannot connect (see services/realtime.ts).
  useEffect(() => {
    if (!workspaceScope()) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    void import("../services/realtime.ts").then((mod) => {
      if (cancelled) return;
      stop = mod.startRealtime();
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  // Restore remote prefs once, on mount.
  useEffect(() => {
    let cancelled = false;
    const scope = workspaceScope();
    const before = JSON.stringify(getChartPreferencesFromStorage());
    void (async () => {
      const remote = await supabasePrefs.load("");
      if (cancelled || !remote || scope !== workspaceScope() || before !== JSON.stringify(getChartPreferencesFromStorage())) return;
      // A tombstoned cloud row means the prefs were deleted on another
      // device: keep the local copy (it re-uploads on the next change).
      if (remote.deleted_at) return;
      observeRevision(prefsScope(""), remote.revision);
      const local = getChartPreferencesFromStorage();
      const patch: Partial<ChartPreferences> = {};
      for (const [key, value] of Object.entries(remote.prefs)) {
        if (key in local && local[key as keyof ChartPreferences] !== value) {
          (patch as Record<string, unknown>)[key] = value;
        }
      }
      if (Object.keys(patch).length === 0) return;
      // Conflict: the local prefs were edited since this device last
      // wrote them AND the cloud moved past that write too. Record it
      // (the local version is preserved for "Keep mine") and show the
      // cloud version — never silently overwrite.
      const written = getWritten(prefsScope(""));
      const localChanged = written ? JSON.stringify(local) !== written.hash : false;
      const cloudChanged = written ? remote.revision > written.revision : true;
      if (written && localChanged && cloudChanged) {
        recordConflict("chart_preferences", "global", local, remote.prefs, written.revision, remote.revision, { symbol: "" });
        dispatchSyncStatus("conflict", "Chart preferences conflict — resolve in the sync panel");
      }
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
    // Flush a pending debounced write immediately (G4): the 350 ms timer
    // is lost on close/reload — without this the change never reaches
    // the cloud, and the next mount's remote-prefs restore would revert
    // it. A reload does not run React unmount cleanups, so pagehide /
    // beforeunload flush too (same as the drawings flush). Synchronous
    // (see `enqueueWriteSync`): the async save awaits
    // `navigator.locks.request` before it persists, and a fast reload
    // can discard the page first. "Saved" here means durably queued —
    // the reloaded page's retry loop drains it — not cloud-acked.
    const flushPending = () => {
      if (!timerRef.current) return;
      clearTimeout(timerRef.current);
      timerRef.current = null;
      const pending = pendingPrefsRef.current;
      pendingPrefsRef.current = null;
      if (!pending || pending.scope !== workspaceScope()) return;
      const revision = bumpRevision(prefsScope(""));
      const ok = supabasePrefs.saveSync("", pending.prefs, revision);
      if (ok) recordWritten(prefsScope(""), revision, pending.prefs);
      dispatchSyncStatus("offline", ok ? "Saved locally — syncs on next load" : "Saved locally — Supabase sync failed");
    };
    const onPrefsUpdated = () => {
      if (applyingRemoteRef.current) return;
      const scope = workspaceScope();
      if (!scope) return;
      if (timerRef.current) clearTimeout(timerRef.current);
      const prefs = getChartPreferencesFromStorage() as unknown as Record<string, unknown>;
      pendingPrefsRef.current = { scope, prefs };
      dispatchSyncStatus("saving", "Saving…");
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        pendingPrefsRef.current = null;
        if (scope !== workspaceScope()) return;
        const revision = bumpRevision(prefsScope(""));
        void supabasePrefs.save("", prefs, revision).then((ok) => {
          if (scope !== workspaceScope()) return;
          if (ok) recordWritten(prefsScope(""), revision, prefs);
          dispatchSyncStatus(ok ? "supabase" : "offline", ok ? "Saved to Supabase" : "Saved locally — Supabase sync failed");
        });
      }, PREFS_DEBOUNCE_MS);
    };
    const onPageHide = () => flushPending();
    window.addEventListener("chart-preferences-updated", onPrefsUpdated);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);
    window.addEventListener(WORKSPACE_FLUSH_EVENT, onPageHide);
    return () => {
      window.removeEventListener("chart-preferences-updated", onPrefsUpdated);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);
      window.removeEventListener(WORKSPACE_FLUSH_EVENT, onPageHide);
      flushPending();
    };
  }, []);
}
