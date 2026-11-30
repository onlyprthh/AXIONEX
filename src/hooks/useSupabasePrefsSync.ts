import { useEffect, useRef } from "react";
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
  hasStoredPreferenceDifference,
  legacyFavoritePatch,
  legacyCloudSettingsPatch,
  storedFavorites,
  type FavoritePreferenceKey,
  type ChartPreferences,
} from "./useChartPreferences.ts";
import {
  dispatchSyncStatus,
  atomicPrefsEnabled,
  getStoredSupabaseUserId,
  queueAtomicMutationsSync,
  type AtomicMutation,
  startSyncRetryLoop,
  supabasePrefs,
} from "../services/supabase.ts";
import { bumpRevision, currentRevision, getPending, getWritten, observeRevision, prefsScope, recordPending, recordWritten } from "../services/revisions.ts";
import { recordConflict, reconcileConfirmedConflict, SYNC_RESOLVED_EVENT } from "../services/persistence.ts";
import { jsonContentEqual } from "../lib/drawing-equals.ts";
import { WORKSPACE_FLUSH_EVENT, workspaceScope } from "../services/workspace-scope.ts";
import { markWorkspaceDirty, registerWorkspaceFlush } from "../lib/workspace-flush.ts";
import { uid } from "../lib/uid.ts";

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

/** Key-order-independent shallow equality for prefs objects. */
const FAVORITE_FIELDS = ["favoriteDrawingTools", "favoriteChartStyles"] as const;

function normalizeFavoriteFields(prefs: Record<string, unknown>): Record<string, unknown> {
  return { favoriteDrawingTools: [], favoriteChartStyles: [], ...prefs };
}

function matchesPrefsBaseline(value: unknown, hash: string): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    const base: unknown = JSON.parse(hash);
    return !!base && typeof base === "object" && !Array.isArray(base) &&
      prefsEqual(normalizeFavoriteFields(value as Record<string, unknown>), normalizeFavoriteFields(base as Record<string, unknown>));
  } catch { return false; }
}

function prefsEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (!jsonContentEqual(a[k], b[k])) return false;
  }
  return true;
}

/** Merge independent preference changes against the last acknowledged snapshot.
 * Arrays and each drawing tool's complete configuration remain atomic. */
export function mergePreferenceSnapshots(base: Record<string,unknown>,local:Record<string,unknown>,remote:Record<string,unknown>) {
  const merged={...local};
  const conflicts:string[]=[];
  let upload=false;
  const merge=(key:string,b:unknown,l:unknown,r:unknown)=>{
    if(jsonContentEqual(l,r))return l;
    if(jsonContentEqual(l,b))return r;
    if(jsonContentEqual(r,b)){upload=true;return l;}
    conflicts.push(key);return r;
  };
  const object=(value:unknown):Record<string,unknown>|null=>{
    try{const v=typeof value==="string"?JSON.parse(value):value;return v&&typeof v==="object"&&!Array.isArray(v)?v:null;}catch{return null;}
  };
  for(const key of new Set([...Object.keys(remote), ...FAVORITE_FIELDS])){
    if(!(key in local))continue;
    if ((FAVORITE_FIELDS as readonly string[]).includes(key)) {
      merged[key] = merge(key, base[key] ?? [], local[key] ?? [], remote[key] ?? []);
      continue;
    }
    if(key==="drawingDefaults"){
      const b=object(base[key]),l=object(local[key]),r=object(remote[key]);
      if(b&&l&&r){
        const result:Record<string,unknown>={};
        for(const tool of new Set([...Object.keys(b),...Object.keys(l),...Object.keys(r)])){
          const value=merge(key+"."+tool,b[tool],l[tool],r[tool]);
          if(value!==undefined)result[tool]=value;
        }
        merged[key]=JSON.stringify(result);
        continue;
      }
    }
    merged[key]=merge(key,base[key],local[key],remote[key]);
  }
  return {merged,conflicts,upload};
}

interface ObservedPrefsBase {
  owner:string;
  revision:number;
  prefs:Record<string,unknown>;
}
export function preferenceEditBase(owner:string, before:Record<string,unknown>, observed:ObservedPrefsBase|null):number|null {
  return observed?.owner===owner && Number.isSafeInteger(observed.revision) && observed.revision>=0 && prefsEqual(before,observed.prefs)
    ? observed.revision : null;
}
interface PendingPrefs {
  owner:string|null;
  prefs:Record<string,unknown>;
  atomic?:{id:string;mutation:AtomicMutation|null};
}
function snapshotPrefs(prefs:Record<string,unknown>):Record<string,unknown>{
  return JSON.parse(JSON.stringify(prefs)) as Record<string,unknown>;
}
export function useSupabasePrefsSync(enabled=true): void {
  const applyingRemoteRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPrefsRef = useRef<PendingPrefs | null>(null);
  const observedPrefs = useRef<ObservedPrefsBase|null>(null);

  // Retry durable queued mutations while this browser is open. The loop
  // lives in supabase.ts: exponential backoff with jitter, capped, and a
  // stuck state after 10 consecutive failures (a manual retry, a new
  // write, or the browser coming back online resets it).
  useEffect(() => {
    if(!enabled)return;
    const stop = startSyncRetryLoop();
    return stop;
  }, [enabled]);

  // Start the Realtime client (lazy) once the owner is signed in. It
  // subscribes drawings, preferences and collections to postgres_changes and falls back to
  // a 45 s poll when the socket cannot connect (see services/realtime.ts).
  useEffect(() => {
    if(!enabled)return;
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
  }, [enabled]);

  // Restore remote prefs on mount and reconcile subsequent remote changes.
  useEffect(() => {
    if(!enabled)return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const owner = workspaceScope();
    let inFlight = false;
    let again = false;
    const attempt = (isRetry: boolean) => {
      if (cancelled || !owner || workspaceScope() !== owner || pendingPrefsRef.current) return;
      if (inFlight) { again = true; return; }
      inFlight = true;
      const before = JSON.stringify(getChartPreferencesFromStorage());
      void (async () => {
        const atomic=atomicPrefsEnabled();
        const remote = atomic ? await supabasePrefs.lookup("") : await supabasePrefs.load("");
        if (cancelled || owner !== workspaceScope()) return;
        if (atomic && remote === null && !pendingPrefsRef.current && before === JSON.stringify(getChartPreferencesFromStorage())) {
          observedPrefs.current={owner,revision:0,prefs:snapshotPrefs(getChartPreferencesFromStorage() as unknown as Record<string,unknown>)};
          const migration = legacyFavoritePatch({});
          if (Object.keys(migration).length) updateChartPreferences(migration);
          const settingsMigration = legacyCloudSettingsPatch({});
          if (Object.keys(settingsMigration).length) updateChartPreferences(settingsMigration);
          return;
        }
        if (pendingPrefsRef.current || before !== JSON.stringify(getChartPreferencesFromStorage()) || !remote) {
          // No cloud row yet (a fresh account, or the row was never
          // written): there is nothing to conflict with, so adopt the
          // legacy per-device settings now — the next local change (or
          // this adoption itself) uploads them.
          if (!remote && !pendingPrefsRef.current && before === JSON.stringify(getChartPreferencesFromStorage())) {
            const settingsMigration = legacyCloudSettingsPatch({});
            if (Object.keys(settingsMigration).length) updateChartPreferences(settingsMigration);
          }
          // L6: the local prefs changed mid-load, so the snapshot is
          // stale — retry the merge once after the change settles
          // instead of aborting with no retry.
          if (!isRetry) { if (retryTimer) clearTimeout(retryTimer); retryTimer = setTimeout(() => attempt(true), 500); }
          return;
        }
        if (remote.revision < currentRevision(prefsScope(""))) return;
        // A tombstoned cloud row means the prefs were deleted on another
        // device: keep the local copy (it re-uploads on the next change).
        if (remote.deleted_at) {
          if(atomic)observedPrefs.current={owner,revision:remote.revision,prefs:snapshotPrefs(getChartPreferencesFromStorage() as unknown as Record<string,unknown>)};
          return;
        }
        observeRevision(prefsScope(""), remote.revision);
        reconcileConfirmedConflict("chart_preferences", "global", remote.prefs, remote.revision, "");
        const local = getChartPreferencesFromStorage();
        const patch: Partial<ChartPreferences> = {};
        for (const [key, value] of Object.entries(remote.prefs)) {
          const hydrateFavorite = (FAVORITE_FIELDS as readonly string[]).includes(key) &&
            Array.isArray(value) && storedFavorites(key as FavoritePreferenceKey) === undefined;
          if (key in local && (hydrateFavorite || !jsonContentEqual(local[key as keyof ChartPreferences], value))) {
            (patch as Record<string, unknown>)[key] = value;
          }
        }
        const migrateFavorites = () => {
          if (getPending(prefsScope("")) || pendingPrefsRef.current) return;
          const migration = legacyFavoritePatch(remote.prefs);
          if (Object.keys(migration).length) updateChartPreferences(migration);
        };
        // Adopt the legacy per-device settings (theme, backup toggle,
        // layout, recent colours, …) into the cloud row, same guard as
        // favorites: only keys neither the cloud row nor the local store
        // has yet. Runs wherever the favorites migration runs.
        const migrateLegacySettings = () => {
          if (getPending(prefsScope("")) || pendingPrefsRef.current) return;
          const migration = legacyCloudSettingsPatch(remote.prefs);
          if (Object.keys(migration).length) updateChartPreferences(migration);
        };
        if (Object.keys(patch).length === 0) {
          if (!getPending(prefsScope(""))) {
            recordWritten(prefsScope(""), remote.revision, local);
            if(atomic)observedPrefs.current={owner,revision:remote.revision,prefs:snapshotPrefs(local as unknown as Record<string,unknown>)};
          }
          migrateFavorites();
          migrateLegacySettings();
          return;
        }
        // Conflict: the local prefs were edited since this device last
        // wrote them AND the cloud moved past that write too. Record it
        // (the local version is preserved for "Keep mine") and show the
        // cloud version — never silently overwrite. With no last-written
        // baseline (never wrote from this browser), only explicitly stored
        // settings are evidence of local edits, not built-in defaults.
        // A pending (unacked) write is the baseline
        // when one is queued (M6-sync).
        const pending = getPending(prefsScope(""));
        const written = getWritten(prefsScope(""));
        const baseline = pending ?? written;
        const localChanged = !!pending || (written
          ? !matchesPrefsBaseline(local, written.hash)
          : hasStoredPreferenceDifference(local, remote.prefs));
        const cloudChanged = pending ? remote.revision >= pending.revision : !written ||
          remote.revision > written.revision || !matchesPrefsBaseline(remote.prefs, written.hash);
        if (!cloudChanged) return;
        // When both devices edited different settings, merge without forcing
        // the owner to choose an entire settings snapshot.
        if (!atomic && localChanged && cloudChanged && written && !pending) {
          let base:Record<string,unknown>|null=null;
          try {base=JSON.parse(written.hash) as Record<string,unknown>;} catch { /* retain conservative conflict handling */ }
          if(base && typeof base==="object" && !Array.isArray(base)){
            const outcome=mergePreferenceSnapshots(base,local as unknown as Record<string,unknown>,remote.prefs);
            if(!outcome.conflicts.length){
              applyingRemoteRef.current=true;
              try{
                updateChartPreferences(outcome.merged as Partial<ChartPreferences>);
                const current=getChartPreferencesFromStorage() as unknown as Record<string,unknown>;
                if(outcome.upload){
                  const revision=bumpRevision(prefsScope(""));
                  if(!supabasePrefs.saveSync("",current,revision)){
                    pendingPrefsRef.current={owner,prefs:current};
                    markWorkspaceDirty();
                    dispatchSyncStatus("offline","Merged preferences saved locally — will retry");
                  }
                }else recordWritten(prefsScope(""),remote.revision,current);
              }finally{applyingRemoteRef.current=false;}
              return;
            }
          }
        }
        if (localChanged && cloudChanged) {
          if (!recordConflict("chart_preferences", "global", local, remote.prefs, baseline?.revision ?? 0, remote.revision, { symbol: "" })) return;
          dispatchSyncStatus("conflict", "Chart preferences conflict — resolve in the sync panel");
        }
        applyingRemoteRef.current = true;
        try{
          updateChartPreferences(patch);
          const applied=getChartPreferencesFromStorage() as unknown as Record<string,unknown>;
          const confirmed=Object.entries(patch).every(([key,value])=>jsonContentEqual(applied[key],value));
          if (confirmed && !getPending(prefsScope(""))) {
            recordWritten(prefsScope(""), remote.revision, applied);
            if(atomic)observedPrefs.current={owner,revision:remote.revision,prefs:snapshotPrefs(applied)};
          }
        }finally{applyingRemoteRef.current=false;}
        if (!localChanged || !cloudChanged) migrateFavorites();
        if (!localChanged || !cloudChanged) migrateLegacySettings();
      })().catch(() => undefined).finally(() => {
        inFlight = false;
        if (again && !cancelled) { again = false; attempt(false); }
      });
    };
    const onRemote = (ev: Event) => {
      const detail = (ev as CustomEvent<{ table?: string | null; poll?: boolean }>).detail;
      if (detail?.table === "chart_preferences" || detail?.poll) attempt(false);
    };
    window.addEventListener("nexus-sync-remote", onRemote);
    attempt(false);
    return () => {
      cancelled = true;
      window.removeEventListener("nexus-sync-remote", onRemote);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [enabled]);

  // L7: a "Keep mine" conflict resolution re-saved the preserved local
  // prefs — apply them instead of leaving the cloud version on screen.
  useEffect(() => {
    if(!enabled)return;
    const onResolved = (ev: Event) => {
      const detail = (ev as CustomEvent<{ table?: string; local?: unknown; scope?: string | null }>).detail;
      if (detail?.table !== "chart_preferences" || detail.scope !== workspaceScope()) return;
      const prefs = detail.local as Record<string, unknown> | undefined;
      if (!prefs || typeof prefs !== "object") return;
      applyingRemoteRef.current = true;
      try{updateChartPreferences(prefs as Partial<ChartPreferences>);}
      finally{applyingRemoteRef.current=false;}
    };
    window.addEventListener(SYNC_RESOLVED_EVENT, onResolved);
    return () => window.removeEventListener(SYNC_RESOLVED_EVENT, onResolved);
  }, [enabled]);

  // Debounce-save every local preference change.
  useEffect(() => {
    if(!enabled)return;
    // Flush a pending debounced write immediately (G4): the 350 ms timer
    // is lost on close/reload — without this the change never reaches
    // the cloud, and the next mount's remote-prefs restore would revert
    // it. A reload does not run React unmount cleanups, so pagehide /
    // beforeunload flush too (same as the drawings flush). Synchronous
    // (see `enqueueWriteSync`): the async save awaits
    // `navigator.locks.request` before it persists, and a fast reload
    // can discard the page first. "Saved" here means durably queued —
    // the reloaded page's retry loop drains it — not cloud-acked.
    let lastStored = getChartPreferencesFromStorage() as unknown as Record<string, unknown>;
    const flushPending = () => {
      if (!pendingPrefsRef.current) return true;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      const pending = pendingPrefsRef.current;
      if (!pending || pending.owner !== workspaceScope()) return false;
      if (atomicPrefsEnabled()) {
        if (!pending.atomic?.mutation) {
          dispatchSyncStatus("conflict","Preferences have no verified edit origin; local changes retained.");
          return false;
        }
        const ok=queueAtomicMutationsSync(pending.atomic.id,[pending.atomic.mutation]);
        if(ok)pendingPrefsRef.current=null;
        else dispatchSyncStatus("offline","Preferences checkpoint is local; atomic delivery will retry.");
        return ok;
      }
      const revision = bumpRevision(prefsScope(""));
      // Same-origin tabs share this persisted snapshot: never upload an older
      // snapshot captured before another tab changed a different setting.
      const latest = getChartPreferencesFromStorage() as unknown as Record<string, unknown>;
      const ok = supabasePrefs.saveSync("", latest, revision);
      // M6-sync: a sync enqueue is not a database ack — record a pending
      // baseline (the drain promotes it on ack) instead of a written one.
      if (ok) { recordPending(prefsScope(""), revision, latest); pendingPrefsRef.current = null; }
      else dispatchSyncStatus("offline", "Saved locally — preferences will retry");
      return ok;
    };
    const unregisterFlush = registerWorkspaceFlush(flushPending);
    const onPrefsUpdated = () => {
      const prefs = getChartPreferencesFromStorage() as unknown as Record<string, unknown>;
      const before=lastStored;
      const changed=!prefsEqual(prefs,before);
      lastStored=prefs;
      if (applyingRemoteRef.current || !changed) return;
      const owner=workspaceScope();
      if (!owner) return;
      if(atomicPrefsEnabled()){
        const previous=pendingPrefsRef.current;
        const expected=previous?.owner===owner && prefsEqual(previous.prefs,before)
          ? previous.atomic?.mutation?.expected_revision??null
          : preferenceEditBase(owner,before,observedPrefs.current);
        const user=getStoredSupabaseUserId();
        const frozen=snapshotPrefs(prefs);
        pendingPrefsRef.current={owner,prefs:frozen,atomic:{id:uid(),mutation:expected===null||!user?null:{
          table:"chart_preferences",expected_revision:expected,row:{user_id:user,symbol:"",prefs:frozen,deleted_at:null,updated_at:new Date().toISOString()}
        }}};
      }else pendingPrefsRef.current={owner,prefs};
      markWorkspaceDirty();
      dispatchSyncStatus("saving","Saving…");
      if (!timerRef.current) timerRef.current=setTimeout(flushPending,PREFS_DEBOUNCE_MS);
    };
    const onVisibility=()=>{if(document.visibilityState==="hidden")flushPending();};
    const retry=setInterval(()=>{if(!timerRef.current&&pendingPrefsRef.current)flushPending();},2000);
    const onStorage=()=>{lastStored=getChartPreferencesFromStorage() as unknown as Record<string,unknown>;};
    window.addEventListener("storage",onStorage);
    window.addEventListener("online",flushPending);
    document.addEventListener("visibilitychange",onVisibility);
    const onPageHide = () => flushPending();
    window.addEventListener("chart-preferences-updated", onPrefsUpdated);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);
    window.addEventListener(WORKSPACE_FLUSH_EVENT, onPageHide);
    return () => {
      clearInterval(retry);
      window.removeEventListener("storage",onStorage);
      window.removeEventListener("online",flushPending);
      document.removeEventListener("visibilitychange",onVisibility);
      window.removeEventListener("chart-preferences-updated", onPrefsUpdated);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);
      window.removeEventListener(WORKSPACE_FLUSH_EVENT, onPageHide);
      flushPending();
      unregisterFlush();
    };
  }, [enabled]);
}
