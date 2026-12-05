import { useEffect, useRef } from "react";
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
  legacyFavoritePatch,
  legacyCloudSettingsPatch,
  storedFavorites,
  type FavoritePreferenceKey,
  type ChartPreferences,
} from "./useChartPreferences.ts";
import {
  dispatchSyncStatus,
  getStoredSupabaseUserId,
  isPrefsHydrated,
  markPrefsHydrated,
  pendingOpsForScope,
  queueAtomicMutationsSync,
  registerPrefsSnapshotProvider,
  type AtomicMutation,
  startSyncRetryLoop,
  supabasePrefs,
} from "../services/supabase.ts";
import { getBaseline, getBaselineRevision, prefsScope, recordBaseline, recordWritten } from "../services/revisions.ts";
import { recordPreserved } from "../services/sync/preserved.ts";
import { isStaleBase } from "../services/sync/merge.ts";
import { runSyncV2Cutover, reconcileLivePrefsConflict } from "../services/sync/cutover.ts";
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
 * Sync v2: the retry is the unbounded exponential-backoff loop in
 * supabase.ts, every write goes through the v2 journal as an idempotent
 * op with the last server-acked baseline as its base, and the server
 * merges a stale base instead of 409ing. A local-vs-cloud disagreement
 * is merged per key (the server decides the winner deterministically
 * by HLC); the losing key is archived for review, never silently
 * overwritten and never a forced Keep mine / Keep cloud. This hook also
 * starts the Realtime client (lazy-loaded, so it adds nothing to the
 * first-load payload) once the owner is signed in, and runs the one-time
 * v2 cutover (journal + dead-letter + legacy registry migration).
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

/**
 * Confirm a prefs apply landed in local state (bughunt #6, corrected
 * 6 Dec 2026): the read path NORMALIZES some keys on read — volumeVisibility
 * "" reads back as the all-checked default object, invalid values fall
 * back to their defaults — so a written row never reads back
 * byte-identical, and a naive comparison spuriously fails (the mount-pull
 * merge always carries volumeVisibility "", so the gate never opened and
 * the debounced upload never fired — cloud-sync-all-settings). Compare
 * the read-back against the row AS THE READ PATH WOULD PRESENT IT:
 * serialize the row into store form and run it through
 * getChartPreferencesFromStorage. A null value is never written
 * (updateChartPreferences skips nulls), so it is left out of the store
 * form: the read path then supplies the default it means, and the key
 * confirms only if local state already equals that meaning.
 */
function applyConfirmed(applied: Record<string, unknown>, row: Record<string, unknown>): boolean {
  // A null value is never written (updateChartPreferences skips nulls), so
  // it is left out of the store form: the read path then supplies the
  // default it means (cursorMode "cross", detailSections null), and the
  // key confirms only if local state already equals that meaning — a
  // local "dot" against a remote null stays unconfirmed, as it should.
  const storedForm: Record<string, string> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value == null) continue;
    storedForm[key] = typeof value === "string" ? value : JSON.stringify(value);
  }
  let expected: Record<string, unknown>;
  try {
    expected = getChartPreferencesFromStorage(storedForm) as unknown as Record<string, unknown>;
  } catch {
    return false;
  }
  return Object.keys(row).every((key) => jsonContentEqual(applied[key], expected[key]));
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
  // Iterate the union of base/local/remote keys (plus the favorite
  // fields, which are always present): a key added only on the remote
  // side must reach the merged row, and a key the remote side deleted
  // must not resurrect. The old loop skipped any key absent from
  // local, so a remote-only addition was silently dropped from the
  // merged row — and the merged row is uploaded, so the key was lost
  // from the cloud too.
  for(const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote), ...FAVORITE_FIELDS])){
    if ((FAVORITE_FIELDS as readonly string[]).includes(key)) {
      // Don't invent an empty list for a favorite field nobody has.
      if (!(key in base) && !(key in local) && !(key in remote)) continue;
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
    const value=merge(key,base[key],local[key],remote[key]);
    if(value===undefined) delete merged[key];
    else merged[key]=value;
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
  // A-021: the mount pull sets the module-level hydration flag (see
  // markPrefsHydrated in services/supabase.ts) once it has seen the
  // server row (or confirmed there is none). Until then this browser
  // has no observed base, so a prefs upload would go out
  // base-uncertain — and the server's per-key LWW would let a fresh
  // browser's all-defaults snapshot blank a stored preset it never
  // saw (proven 2 Dec 2026 ~23:05 IST: the fresh profile's first op,
  // base NULL, blanked colorBackground #9092aa / candleUpColor
  // #90bff926). The flag is set once and never cleared on unmount,
  // so the drain gate stays armed across the pre-mount and
  // post-unmount gaps (see services/supabase.ts).

  // Retry durable queued mutations while this browser is open. The loop
  // lives in supabase.ts: unbounded exponential backoff with jitter,
  // capped at 5 minutes. The first run also migrates the v1 journal,
  // dead letters and legacy conflict registry into the v2 journal /
  // preserved store (one-time, guarded — see services/sync/cutover.ts).
  useEffect(() => {
    if(!enabled)return;
    // A-018: let the journal drain refresh a queued prefs op from the
    // latest local state before sending it (see `refreshPrefsOp` in
    // services/supabase.ts) — a stuck queue must not drain a stale
    // all-defaults snapshot over the stored preset. The store is
    // localStorage-backed, so the provider stays valid after unmount.
    registerPrefsSnapshotProvider(() => snapshotPrefs(getChartPreferencesFromStorage() as unknown as Record<string, unknown>));
    void runSyncV2Cutover().catch(() => undefined);
    // The live chart_preferences conflict (local rev123 vs cloud rev228)
    // reconciles by per-key merge — no owner pick, no whole-row overwrite.
    void reconcileLivePrefsConflict(getChartPreferencesFromStorage() as unknown as Record<string, unknown>).catch(() => undefined);
    const stop = startSyncRetryLoop();
    return () => {
      stop();
    };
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
  // Sync v2 pull-merge: the server row is merged against the per-scope
  // baseline (last server ack). Remote-only changes apply; local-only
  // changes stay (their journal op uploads them); both-changed keys are
  // merged per key with the remote value live and the local key archived
  // for review when no journal op is queued (a queued op's loser is
  // archived by the server on drain and mirrored from the receipt).
  useEffect(() => {
    if(!enabled)return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // A-025: backoff counter for the early-return retry (below).
    // Consecutive stale-snapshot retries double the delay (500 ms …
    // 10 s cap); it resets once an attempt proceeds past the
    // staleness check, i.e. a merge is about to land.
    let retryCount = 0;
    let inFlight = false;
    let again = false;
    const attempt = () => {
      // S2 pull watchdog (5 Dec 2026): re-read the workspace scope
      // inside attempt() on EVERY call — the owner captured at effect
      // setup is stale when the page loaded signed out and the user
      // signs in later (or the session restores). A stale null owner
      // used to return early forever with no retry scheduled.
      const owner = workspaceScope();
      // A-021: a staged local edit must never block the mount pull —
      // the pull is what opens the upload gate (markPrefsHydrated),
      // and a pre-pull edit used to deadlock the load (pending set →
      // attempt returned early forever) while its op went out
      // base-uncertain. The merge below already accounts for a staged
      // edit via the local-vs-baseline comparison.
      if (cancelled || !owner || workspaceScope() !== owner) return;
      if (inFlight) { again = true; return; }
      inFlight = true;
      const before = JSON.stringify(getChartPreferencesFromStorage());
      void (async () => {
        const remote = await supabasePrefs.lookup("");
        if (cancelled || owner !== workspaceScope()) return;
        // A-025: the hydration flag is NOT set here. The old code set
        // it as soon as the lookup returned — before the pull merged
        // anything — so a fresh boot whose local prefs kept changing
        // left the pull early-returning forever while the flag was
        // already true, and base-uncertain all-defaults ops drained
        // (proven live 3 Dec 2026 ~01:39 IST: the gate-fix build
        // still flipped sessionBreaks/showVolume/style/margins).
        // The flag is set only in the completing branches below,
        // after the merge has actually landed in local state (or
        // the cloud row was confirmed absent / tombstoned). A failed
        // lookup (undefined) leaves the gate closed. The flag is
        // module-level and never cleared on unmount, so the drain
        // gate stays armed across the pre-mount and post-unmount
        // gaps (see supabase.ts).
        if (remote === null && before === JSON.stringify(getChartPreferencesFromStorage())) {
          observedPrefs.current={owner,revision:0,prefs:snapshotPrefs(getChartPreferencesFromStorage() as unknown as Record<string,unknown>)};
          const migration = legacyFavoritePatch({});
          if (Object.keys(migration).length) updateChartPreferences(migration);
          const settingsMigration = legacyCloudSettingsPatch({});
          if (Object.keys(settingsMigration).length) updateChartPreferences(settingsMigration);
          // The cloud holds no row, so there is nothing this upload
          // could blank — the local prefs ARE the first row. The
          // baseline is established; the gate may open.
          markPrefsHydrated();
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
          // L6/A-025: the local prefs changed mid-load, so the
          // snapshot is stale — retry the merge after the change
          // settles instead of aborting. The old code retried ONCE
          // (only when !isRetry): a retry that also early-returned
          // scheduled nothing further, so a fresh boot whose local
          // prefs kept changing left the pull unlanded forever while
          // the (then early-set) flag was already true. The retry
          // now RESCHEDULES until the merge lands, with bounded
          // backoff (500 ms, doubling to a 10 s cap) — persistent,
          // never a silent stall, and the timer is cleared on
          // unmount. The hydration flag is NOT set on this path.
          if (retryTimer) clearTimeout(retryTimer);
          const delay = Math.min(500 * 2 ** retryCount, 10000);
          retryCount += 1;
          retryTimer = setTimeout(() => attempt(), delay);
          return;
        }
        // The snapshot is fresh: this attempt will land a merge (or
        // a no-change / tombstone resolution) — reset the retry
        // backoff for any later stall.
        retryCount = 0;
        // A tombstoned cloud row means the prefs were deleted on another
        // device: keep the local copy (it re-uploads on the next change).
        if (remote.deleted_at) {
          observedPrefs.current={owner,revision:remote.revision,prefs:snapshotPrefs(getChartPreferencesFromStorage() as unknown as Record<string,unknown>)};
          // A-025: the pull resolved — the row was seen and the
          // decision (keep local) is made. Without the flag, a
          // tombstoned row would leave the gate closed forever and
          // the local re-upload could never drain.
          markPrefsHydrated();
          return;
        }
        const scope = prefsScope("");
        const baseline = getBaseline(scope);
        const baseContent = (baseline?.content ?? {}) as Record<string, unknown>;
        const baseRevision = baseline?.server_revision ?? 0;
        const hasPendingOp = pendingOpsForScope(scope).length > 0;
        const local = getChartPreferencesFromStorage();
        const localPrefs = local as unknown as Record<string, unknown>;
        const baseHash = JSON.stringify(baseContent);
        const localChanged = hasPendingOp || !baseline || !matchesPrefsBaseline(local, baseHash);
        const cloudChanged = remote.revision > baseRevision || !matchesPrefsBaseline(remote.prefs, baseHash);
        if (!cloudChanged && !localChanged) {
          recordBaseline(scope, {
            server_revision: remote.revision,
            hlc_ms: remote.hlc_ms ?? 0,
            hlc_counter: remote.hlc_counter ?? 0,
            hlc_node: remote.hlc_node ?? "",
            content: remote.prefs,
          });
          observedPrefs.current={owner,revision:remote.revision,prefs:snapshotPrefs(remote.prefs)};
          // A-025: the baseline is recorded — the merge landed
          // (nothing to apply). The gate may open.
          markPrefsHydrated();
          return;
        }
        // Only the local side changed: keep it — the journal op uploads
        // it and the server merges on ack. Never revert it here.
        if (!cloudChanged) {
          // A-025: the cloud row equals the known base, so the local
          // state has already seen the server row (via the base) —
          // the baseline is established even though nothing merged.
          markPrefsHydrated();
          return;
        }
        const patch: Partial<ChartPreferences> = {};
        for (const [key, value] of Object.entries(remote.prefs)) {
          const hydrateFavorite = (FAVORITE_FIELDS as readonly string[]).includes(key) &&
            Array.isArray(value) && storedFavorites(key as FavoritePreferenceKey) === undefined;
          if (key in local && (hydrateFavorite || !jsonContentEqual(local[key as keyof ChartPreferences], value))) {
            (patch as Record<string, unknown>)[key] = value;
          }
        }
        const migrateFavorites = () => {
          if (hasPendingOp || pendingPrefsRef.current) return;
          const migration = legacyFavoritePatch(remote.prefs);
          if (Object.keys(migration).length) updateChartPreferences(migration);
        };
        // Adopt the legacy per-device settings (theme, backup toggle,
        // layout, recent colours, …) into the cloud row, same guard as
        // favorites: only keys neither the cloud row nor the local store
        // has yet. Runs wherever the favorites migration runs.
        const migrateLegacySettings = () => {
          if (hasPendingOp || pendingPrefsRef.current) return;
          const migration = legacyCloudSettingsPatch(remote.prefs);
          if (Object.keys(migration).length) updateChartPreferences(migration);
        };
        if (Object.keys(patch).length === 0) {
          if (!hasPendingOp) {
            recordWritten(scope, remote.revision, local);
            observedPrefs.current={owner,revision:remote.revision,prefs:snapshotPrefs(localPrefs)};
          }
          migrateFavorites();
          migrateLegacySettings();
          // A-025: the pull resolved — local and remote agree on every
          // applicable key. The gate may open.
          markPrefsHydrated();
          return;
        }
        // Both sides changed: per-key 3-way merge against the base.
        // Conflicted keys take the remote value live (the server merge
        // decides the same winner when the queued op drains); the local
        // key value is archived for review when no journal op is queued.
        if (localChanged && cloudChanged) {
          // Stale-base backstop (server guard 5 Dec 2026): the local
          // baseline is too far behind the live row to trust a per-key
          // merge — the local prefs are a zombie replay. Take the live
          // row wholesale; differing local keys are archived for review
          // when no journal op is queued (a queued op's loser is
          // archived by the server on drain and mirrored from the
          // receipt — the drain rebase then re-applies the user's keys
          // onto the live row).
          if (isStaleBase("chart_preferences", baseRevision, remote.revision)) {
            if (!hasPendingOp) {
              for (const key of Object.keys(localPrefs)) {
                if (key in remote.prefs && !jsonContentEqual(localPrefs[key], remote.prefs[key])) {
                  recordPreserved({
                    id: `prefs-stale-base-${key}-${Date.now()}`,
                    table: "chart_preferences",
                    row_key: "prefs:",
                    field_key: key,
                    local_content: { [key]: localPrefs[key] },
                    remote_content: { [key]: remote.prefs[key] },
                    base_content: { [key]: baseContent[key] },
                    local_revision: baseRevision,
                    remote_revision: remote.revision,
                    reason: "stale-base",
                    created_at: new Date().toISOString(),
                  });
                }
              }
            }
            applyingRemoteRef.current = true;
            try {
              updateChartPreferences(remote.prefs as Partial<ChartPreferences>);
              const applied = getChartPreferencesFromStorage() as unknown as Record<string, unknown>;
              const confirmed = applyConfirmed(applied, remote.prefs as Record<string, unknown>);
              if (confirmed && !hasPendingOp) {
                recordWritten(scope, remote.revision, applied);
                observedPrefs.current = { owner, revision: remote.revision, prefs: snapshotPrefs(applied) };
              }
              if (confirmed) markPrefsHydrated();
              else {
                // S2 (5 Dec 2026): the patch apply is unconfirmed — a
                // concurrent local edit raced the apply. Schedule a
                // retry instead of leaving the gate closed with no
                // later attempt (the old code set nothing and the pull
                // only re-ran on a remote event).
                if (retryTimer) clearTimeout(retryTimer);
                const delay = Math.min(500 * 2 ** retryCount, 10000);
                retryCount += 1;
                retryTimer = setTimeout(() => attempt(), delay);
              }
            } finally { applyingRemoteRef.current = false; }
            return;
          }
          const outcome = mergePreferenceSnapshots(baseContent, localPrefs, remote.prefs);
          if (outcome.conflicts.length && !hasPendingOp) {
            for (const key of outcome.conflicts) {
              recordPreserved({
                id: `prefs-${key}-${Date.now()}`,
                table: "chart_preferences",
                row_key: "prefs:",
                field_key: key,
                local_content: { [key]: localPrefs[key] },
                remote_content: { [key]: remote.prefs[key] },
                base_content: { [key]: baseContent[key] },
                local_revision: baseRevision,
                remote_revision: remote.revision,
                reason: "same-prefs-key-both-edited",
                created_at: new Date().toISOString(),
              });
            }
          }
          applyingRemoteRef.current = true;
          try {
            updateChartPreferences(outcome.merged as Partial<ChartPreferences>);
            const applied = getChartPreferencesFromStorage() as unknown as Record<string, unknown>;
            // Bughunt #6 (6 Dec 2026): this branch used to mark the gate
            // hydrated unconditionally — the A-025 hazard the sibling
            // branches guard against. Confirm the merged row actually
            // landed in local state first (a concurrent local edit can
            // race the apply); only then do the bookkeeping and open the
            // gate, and on an unconfirmed apply schedule a retry like
            // the stale-base and only-cloud branches do.
            const confirmed = applyConfirmed(applied, outcome.merged);
            if (confirmed && outcome.upload && !hasPendingOp) {
              if (!supabasePrefs.saveSync("", applied)) {
                pendingPrefsRef.current = { owner, prefs: applied };
                markWorkspaceDirty();
                dispatchSyncStatus("offline", "Merged preferences saved locally — will retry");
              }
            } else if (confirmed && !hasPendingOp) {
              recordWritten(scope, remote.revision, applied);
              observedPrefs.current = { owner, revision: remote.revision, prefs: snapshotPrefs(applied) };
            }
            if (confirmed) {
              // A-025: the merged row is confirmed in local state — the
              // merge landed. The gate may open (the merged upload, if
              // any, drains from the converged snapshot).
              markPrefsHydrated();
            } else {
              // S2 (5 Dec 2026): the merged apply is unconfirmed — a
              // concurrent local edit raced it. Schedule a retry instead
              // of opening the gate on an unlanded merge.
              if (retryTimer) clearTimeout(retryTimer);
              const delay = Math.min(500 * 2 ** retryCount, 10000);
              retryCount += 1;
              retryTimer = setTimeout(() => attempt(), delay);
            }
          } finally { applyingRemoteRef.current = false; }
          return;
        }
        // Only the cloud changed: apply the patch.
        applyingRemoteRef.current = true;
        try {
          updateChartPreferences(patch);
          const applied = getChartPreferencesFromStorage() as unknown as Record<string, unknown>;
          const confirmed = applyConfirmed(applied, patch as Record<string, unknown>);
          if (confirmed && !hasPendingOp) {
            recordWritten(scope, remote.revision, applied);
            observedPrefs.current = { owner, revision: remote.revision, prefs: snapshotPrefs(applied) };
          }
          // A-025: the patch is confirmed in local state — the merge
          // landed. (When unconfirmed, a concurrent local edit raced
          // the apply; the flag stays closed until a later attempt
          // lands the merge.)
          if (confirmed) markPrefsHydrated();
          else {
            // S2 (5 Dec 2026): schedule that later attempt — the old
            // code left no retry scheduled on this path, so an
            // unconfirmed apply stalled the gate until the next
            // remote event (if any).
            if (retryTimer) clearTimeout(retryTimer);
            const delay = Math.min(500 * 2 ** retryCount, 10000);
            retryCount += 1;
            retryTimer = setTimeout(() => attempt(), delay);
          }
        } finally { applyingRemoteRef.current = false; }
        migrateFavorites();
        migrateLegacySettings();
      })().catch(() => undefined).finally(() => {
        inFlight = false;
        if (again && !cancelled) { again = false; attempt(); }
      });
    };
    const onRemote = (ev: Event) => {
      const detail = (ev as CustomEvent<{ table?: string | null; poll?: boolean }>).detail;
      if (detail?.table === "chart_preferences" || detail?.poll) attempt();
    };
    window.addEventListener("nexus-sync-remote", onRemote);
    attempt();
    // S2 pull watchdog (5 Dec 2026): re-run the pull on focus, online,
    // and every 10 s until the gate opens. The stale-branch retry
    // above covers failed lookups, but a pull that never ran (signed
    // out at mount, or an unconfirmed apply with no remote event after
    // it) had no trigger at all — the gate stayed closed and the 291
    // queued writes never drained. The interval clears itself once
    // the gate opens, so a healthy page pays nothing after mount.
    const watchdog = () => { if (!isPrefsHydrated()) attempt(); };
    const watchdogTimer = setInterval(() => {
      if (isPrefsHydrated()) { clearInterval(watchdogTimer); return; }
      attempt();
    }, 10_000);
    window.addEventListener("focus", watchdog);
    window.addEventListener("online", watchdog);
    return () => {
      cancelled = true;
      window.removeEventListener("nexus-sync-remote", onRemote);
      window.removeEventListener("focus", watchdog);
      window.removeEventListener("online", watchdog);
      clearInterval(watchdogTimer);
      if (retryTimer) clearTimeout(retryTimer);
    };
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
      // Sync v2: every prefs write is one idempotent op carrying the
      // observed base; the server merges a stale base instead of 409ing.
      // Same-origin tabs share this persisted snapshot: never upload an
      // older snapshot captured before another tab changed a different
      // setting — the mutation is rebuilt from the latest store below
      // when the observed base is stale.
      if (!pending.atomic?.mutation) {
        dispatchSyncStatus("attention", "Preferences have no verified edit origin; local changes retained.");
        return false;
      }
      const latest = getChartPreferencesFromStorage() as unknown as Record<string, unknown>;
      const mutation: AtomicMutation = {
        ...pending.atomic.mutation,
        row: { ...pending.atomic.mutation.row, prefs: latest },
      };
      const ok = queueAtomicMutationsSync(pending.atomic.id, [mutation]);
      if (ok) pendingPrefsRef.current = null;
      else dispatchSyncStatus("offline", "Preferences checkpoint is local; atomic delivery will retry.");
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
      const previous=pendingPrefsRef.current;
      const expected=previous?.owner===owner && prefsEqual(previous.prefs,before)
        ? previous.atomic?.mutation?.expected_revision??null
        : preferenceEditBase(owner,before,observedPrefs.current);
      // Sync v2: no observed base yet (e.g. an edit before the first
      // load completes) must not leave the mutation unverified forever.
      // The server merges a stale/uncertain base instead of 409ing, so
      // fall back to the last server-acked baseline revision (0 for a
      // new row). Without this, flushPending refuses the write and
      // pendingPrefsRef stays set, which also blocks the load effect's
      // retry — a first-load deadlock.
      const baseRevision = expected ?? getBaselineRevision(prefsScope(""));
      const user=getStoredSupabaseUserId();
      const frozen=snapshotPrefs(prefs);
      pendingPrefsRef.current={owner,prefs:frozen,atomic:{id:uid(),mutation:!user?null:{
        table:"chart_preferences",expected_revision:baseRevision,row:{user_id:user,symbol:"",prefs:frozen,deleted_at:null,updated_at:new Date().toISOString()}
      }}};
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
