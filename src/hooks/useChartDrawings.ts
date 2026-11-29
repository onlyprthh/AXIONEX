import { getDrawingSnapshot, publishDrawingSnapshot } from "./usePassiveDrawingSnapshot.ts";
import { drawingBatches } from "../lib/drawing-batches.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DrawingLine } from "../pages/trading/constants";
import { api } from "../services/api";
import {
  canSyncToSupabase,
  dispatchSyncStatus,
  isSupabaseConfigured,
  supabaseDrawings,
} from "../services/supabase";
import { bumpRevision, bumpRevisions, currentRevision, drawingScope, getPending, getWritten, observeRevision, recordWritten } from "../services/revisions";
import { recordConflict, reconcileConfirmedConflict, SYNC_RESOLVED_EVENT } from "../services/persistence";
import { drawingsEqual, matchesWrittenContent } from "../lib/drawing-equals.ts";
import { validateDrawing } from "../lib/chart-plugins/drawing-tools/validate.ts";
import { toast } from "../services/toast.ts";
import { WORKSPACE_FLUSH_EVENT, workspaceDrawingKey, workspaceScope } from "../services/workspace-scope.ts";

// One reversible mutation for the undo/redo stacks.
type HistoryOp =
  | { kind: "add"; drawing: DrawingLine }
  | { kind: "update"; before: DrawingLine; after: DrawingLine }
  | { kind: "updateMany"; before: DrawingLine[]; after: DrawingLine[] }
  | { kind: "remove"; drawing: DrawingLine }
  | { kind: "clear"; drawings: DrawingLine[] };

// Bound memory, not the number of drawings or undo actions. Retain at least the newest action.
const HISTORY_BUDGET_BYTES = 8 * 1024 * 1024;
const historyCosts = new WeakMap<HistoryOp,number>();
function historyCost(op:HistoryOp):number { let cost=historyCosts.get(op);if(cost===undefined){cost=JSON.stringify(op).length*2;historyCosts.set(op,cost);}return cost;}
function trimHistory(stack:HistoryOp[]):void {let bytes=0;let keep=stack.length;while(keep>0){const cost=historyCost(stack[keep-1]!);if(bytes+cost>HISTORY_BUDGET_BYTES&&keep<stack.length)break;bytes+=cost;keep--;}if(keep)stack.splice(0,keep);}

/**
 * Coalescing windows for `pushHistory`. Rapid-fire updates for one
 * drawing (a committed inline-text edit, drag ticks) fold into a single
 * undo step instead of exhausting the 100-op history; updates for
 * different drawings arriving in one synchronous burst (a multi-select
 * drag end, one arrow-key nudge) fold into one `updateMany` op.
 */
const COALESCE_SAME_ID_MS = 500;
const COALESCE_BURST_MS = 100;

/** Debounce for Supabase drawing writes: drags fire many updates per second. */
const SUPABASE_DEBOUNCE_MS = 350;

// Render order: lower zIndex first (drawn underneath). Stable for ties, so
// drawings without an explicit zIndex keep creation order.
function sortByZ(list: DrawingLine[]): DrawingLine[] {
  return [...list].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
}

const NO_DRAWINGS: DrawingLine[] = [];

function reportLocalWrite(write: Promise<boolean>): void {
  const scope = workspaceScope();
  const report = () => { if (workspaceScope() === scope) dispatchSyncStatus("offline", "Drawing change could not be saved to browser storage"); };
  void write.then((saved) => { if (!saved) report(); }, report);
}

/**
 * Merge cloud drawing rows (with revision + deleted_at) with a local set.
 * Rules:
 *  - a tombstone (deleted on another device) drops the local drawing,
 *    unless the local content differs from the tombstoned content — an
 *    edit after the delete resurrects it on the next save;
 *  - a live cloud row wins when the local drawing is unchanged since
 *    this device last wrote it; when BOTH sides changed (local edit +
 *    a higher cloud revision) with different content, it is a conflict
 *    — recorded, cloud shown, local preserved for "Keep mine" — never
 *    silently overwritten;
 *  - a local-only drawing is preserved and NOT uploaded automatically
 *    (do not push device-local data into whichever account happens to
 *    sign in).
 *
 * The "last wrote" baseline is the pending (unacked) write when one is
 * queued, else the last database-acked write. When NEITHER exists (never
 * wrote from this browser: edits made while signed out, then sign-in; or
 * a fresh browser), the baseline is the cloud row itself — a local
 * drawing whose content differs from it counts as locally changed, so a
 * differing cloud row is a conflict, not a silent overwrite.
 */
export function mergeRemoteDrawings(
  local: DrawingLine[],
  remote: Array<{ drawing_id: string; drawing: DrawingLine; revision: number; deleted_at: string | null }>,
  symbol: string,
  timeframe: string,
  staging: ReadonlySet<string> = new Set(),
): { merged: DrawingLine[]; localOnly: DrawingLine[]; conflicts: number } {
  const byId = new Map<string, DrawingLine>();
  for (const d of local) byId.set(d.id, d);
  let conflicts = 0;
  for (const row of remote) {
    // A completed gesture still in the local batch must never be replaced
    // by an incoming poll before its revision is queued.
    if (staging.has(row.drawing_id)) continue;
    const scope = drawingScope(symbol, row.drawing_id);
    const known = currentRevision(scope);
    const pending = getPending(scope);
    if (row.revision < known || (pending && row.revision < pending.revision)) continue;
    observeRevision(scope, row.revision);
    if (!row.deleted_at) reconcileConfirmedConflict("drawings", row.drawing_id, row.drawing, row.revision, symbol);
    const localDrawing = byId.get(row.drawing_id);
    if (row.deleted_at) {
      if (!localDrawing) continue;
      if (!pending && (drawingsEqual(localDrawing, row.drawing) || matchesWrittenContent(localDrawing, getWritten(scope)?.hash))) byId.delete(row.drawing_id);
      continue;
    }
    if (!localDrawing) {
      if (pending) continue; // Do not resurrect a locally queued deletion.
      byId.set(row.drawing_id, row.drawing);
      recordWritten(scope, row.revision, row.drawing);
      continue;
    }
    if (drawingsEqual(localDrawing, row.drawing)) {
      if (!pending) recordWritten(scope, row.revision, localDrawing);
      continue;
    }
    const written = getWritten(scope);
    const baseline = pending ?? written;
    // A queued mutation is not proof that the remote holds it. Preserve
    // a differing unacknowledged local edit on a revision collision.
    const localChanged = !!pending || !written || !matchesWrittenContent(localDrawing, written.hash);
    // An unchanged acknowledged cloud row is not a concurrent edit. Equal
    // revisions still require a content check (notably on a pending collision).
    const cloudChanged = pending ? row.revision >= pending.revision : !written ||
      row.revision > written.revision || !matchesWrittenContent(row.drawing, written.hash);
    if (localChanged && cloudChanged) {
      conflicts += 1;
      if (!recordConflict("drawings", row.drawing_id, localDrawing, row.drawing, baseline?.revision ?? 0, row.revision, { symbol, timeframe })) continue;
      byId.set(row.drawing_id, row.drawing); // cloud shown, local preserved in the registry
      if (!pending) recordWritten(scope, row.revision, row.drawing);
    } else if (cloudChanged) {
      byId.set(row.drawing_id, row.drawing); // only the cloud changed: take it
      if (!pending) recordWritten(scope, row.revision, row.drawing);
    }
    // Otherwise only the local side changed: keep the local drawing — it
    // will upload on the next save with a higher revision. (Overwriting
    // it with the older cloud version here would silently revert the edit.)
  }
  const merged = sortByZ([...byId.values()]);
  const activeRemoteIds=new Set(remote.filter(r=>!r.deleted_at).map(r=>r.drawing_id));
  const localOnly=merged.filter(d=>!activeRemoteIds.has(d.id));
  return { merged, localOnly, conflicts };
}

export function useChartDrawings(symbol: string, timeframe: string) {
  // State is tagged with the symbol it belongs to. Switching symbols therefore
  // needs no reset: drawings loaded for the previous symbol simply stop
  // matching and render as empty until the new set arrives. (The old code
  // cleared state from an effect, which cost an extra render and briefly
  // showed the wrong symbol's drawings.)
  const [loaded, setLoaded] = useState<{ symbol: string; scope: string | null; list: DrawingLine[] }>({
    symbol,
    scope: workspaceScope(),
    list: getDrawingSnapshot(symbol)??NO_DRAWINGS,
  });
  // Bumped when the Phase 3 data migration finishes (it writes the merged
  // drawings into the signed-in local key), so the load effect below
  // re-reads and the rescued drawings appear without a symbol switch.
  const [reloadToken, setReloadToken] = useState(0);
  // L9: the local store key is owner-scoped — snapshot the owner at mount
  // so a sign-out mid-session cannot silently redirect later saves to the
  // anonymous key. The migration re-snapshots it (it just wrote the
  // merged set under the new owner).
  const ownerRef = useRef<string | null>(workspaceScope());
  const drawings = loaded.symbol === symbol && loaded.scope === workspaceScope() ? loaded.list : getDrawingSnapshot(symbol)??NO_DRAWINGS;
  const setDrawings = useCallback(
    (list: DrawingLine[]) => {setLoaded({ symbol, scope: workspaceScope(), list });publishDrawingSnapshot(symbol,list);},
    [symbol],
  );
  // Mirror of `drawings` so mutators can read current state synchronously
  // (needed to capture `before` snapshots for undo without stale closures).
  // Only ever touched from event handlers and async callbacks, never render.
  const drawingsRef = useRef<DrawingLine[]>([]);
  const localReadyRef = useRef(false);
  const localReadFailedRef = useRef(false);
  // M1: one undo/redo stack per symbol — switching symbols used to wipe
  // both stacks, so coming back lost the whole history for the first
  // symbol. The live refs always point at the current symbol's stacks.
  const stacksBySymbolRef = useRef(new Map<string, { undo: HistoryOp[]; redo: HistoryOp[] }>());
  const currentSymbolRef = useRef(symbol);
  const undoStackRef = useRef<HistoryOp[]>([]);
  const redoStackRef = useRef<HistoryOp[]>([]);
  /** Epoch ms of the last `pushHistory` call (coalescing windows). */
  const lastPushRef = useRef<number | null>(null);
  // The current timeframe, for the conflict meta only. Kept in a ref so
  // the load effect below does not re-run (and reset undo/redo) when the
  // timeframe changes — the merge does not depend on it.
  const timeframeRef = useRef(timeframe);
  useEffect(() => {
    timeframeRef.current = timeframe;
  }, [timeframe]);
  // Pending Supabase upserts, flushed on a debounce after the last mutation.
  const pendingSupabaseRef = useRef(new Map<string, DrawingLine>());
  const stagedBySymbolRef = useRef(new Map<string, Map<string, DrawingLine>>());
  const pendingOwnerRef = useRef<string | null>(null);
  const mutationRef = useRef(0);
  const supabaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onMigrated = () => {
      const scope = workspaceScope();
      if (ownerRef.current !== scope) {
        stacksBySymbolRef.current.clear();
        undoStackRef.current = [];
        redoStackRef.current = [];
        pendingSupabaseRef.current.clear();
        stagedBySymbolRef.current.clear();
        drawingsRef.current = [];
        localReadyRef.current = false;
      localReadFailedRef.current = false;
        lastPushRef.current = null;
      }
      ownerRef.current = scope;
      setReloadToken((t) => t + 1);
    };
    window.addEventListener("nexus-drawings-migrated", onMigrated);
    return () => window.removeEventListener("nexus-drawings-migrated", onMigrated);
  }, []);

  // Persist the batch before allowing the drain to start. Do not clear the
  // staging map if the outbox rejects it (quota, full queue, etc.).
  const flushSupabaseSync = useCallback((): boolean => {
    if (supabaseTimerRef.current) clearTimeout(supabaseTimerRef.current);
    supabaseTimerRef.current = null;
    const pending = [...pendingSupabaseRef.current.values()];
    if (!pending.length) return true;
    const scope = workspaceScope();
    if (!scope || pendingOwnerRef.current !== scope) return false;
    // Batch by serialized payload size; the drawing count is not capped.
    const revisions=bumpRevisions(pending.map(d=>drawingScope(symbol,d.id)));
    for (const batch of drawingBatches(pending)) {
      const rows=batch.map(d=>({drawing:d,revision:revisions[drawingScope(symbol,d.id)]!}));
      if (!supabaseDrawings.upsertManySync(symbol,timeframe,rows)) {
        dispatchSyncStatus("offline","Drawings saved locally — queued batch could not be stored; will retry");
        return false;
      }
      for (const {drawing} of rows) {
        if (pendingSupabaseRef.current.get(drawing.id)===drawing) pendingSupabaseRef.current.delete(drawing.id);
      }
    }
    return true;
  }, [symbol,timeframe]);

  const queueSupabaseUpsert = useCallback((d:DrawingLine)=>{
    const owner=workspaceScope();
    if (!owner || ownerRef.current!==owner) return;
    if (pendingOwnerRef.current!==owner) pendingSupabaseRef.current.clear();
    pendingOwnerRef.current=owner;
    pendingSupabaseRef.current.set(d.id,d);
    dispatchSyncStatus("saving","Saving…");
    // Fixed batching window, not an endlessly postponed trailing debounce.
    if (!supabaseTimerRef.current) supabaseTimerRef.current=setTimeout(flushSupabaseSync,SUPABASE_DEBOUNCE_MS);
  },[flushSupabaseSync]);

  // Flush any pending Supabase write when the symbol changes or on unmount,
  // so a drag that ends right before a switch is not lost. Synchronous:
  // an unmount during navigation has the same discard race as pagehide.
  useEffect(() => {
    const flush=()=>{flushSupabaseSync();};
    const onVisibility=()=>{if(document.visibilityState==="hidden")flush();};
    // Retry only staged edits that could not enter the durable queue.
    const retry=setInterval(()=>{if(!supabaseTimerRef.current&&pendingSupabaseRef.current.size)flush();},2000);
    window.addEventListener("pagehide",flush);
    window.addEventListener("beforeunload",flush);
    window.addEventListener("online",flush);
    window.addEventListener(WORKSPACE_FLUSH_EVENT,flush);
    document.addEventListener("visibilitychange",onVisibility);
    return ()=>{
      clearInterval(retry);
      window.removeEventListener("pagehide",flush);
      window.removeEventListener("beforeunload",flush);
      window.removeEventListener("online",flush);
      window.removeEventListener(WORKSPACE_FLUSH_EVENT,flush);
      document.removeEventListener("visibilitychange",onVisibility);
      flush();
    };
  },[flushSupabaseSync]);

  /**
   * M2: drop (or strip) undo/redo entries whose `before` snapshot a
   * remote merge has superseded — undoing one would resurrect the
   * pre-merge local state over the cloud version.
   */
  const invalidateHistoryForIds = useCallback((ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    const strip = (op: HistoryOp): HistoryOp | null => {
      if (op.kind === "clear") {
        const kept = op.drawings.filter((d) => !ids.has(d.id));
        return kept.length === op.drawings.length ? op : kept.length === 0 ? null : { kind: "clear", drawings: kept };
      }
      if (op.kind === "updateMany") {
        const pairs = op.before.map((b, i) => [b, op.after[i]!] as const).filter(([b]) => !ids.has(b.id));
        return pairs.length === op.before.length ? op : pairs.length === 0 ? null : { kind: "updateMany", before: pairs.map(([b]) => b), after: pairs.map(([, a]) => a) };
      }
      if (op.kind === "add" || op.kind === "remove") return ids.has(op.drawing.id) ? null : op;
      return ids.has(op.before.id) ? null : op;
    };
    undoStackRef.current = undoStackRef.current.map(strip).filter((o): o is HistoryOp => o !== null);
    redoStackRef.current = redoStackRef.current.map(strip).filter((o): o is HistoryOp => o !== null);
  }, []);

  // Drawings load per symbol and are shared across timeframes (TradingView
  // behavior) — switching TF keeps them in place with no refetch.
  //
  // Autosave order: the local store paints instantly (it is the offline
  // fallback), then Supabase — the primary store when a session exists —
  // is loaded and wins for any drawing it holds. Drawings that exist only
  // locally remain on the device until explicitly edited while signed in.
  useEffect(() => {
    // M1: stash the outgoing symbol's undo/redo stacks and restore the
    // incoming symbol's (a migration reload for the same symbol keeps
    // its stacks — only a symbol switch swaps them).
    if (currentSymbolRef.current !== symbol) {
      stacksBySymbolRef.current.set(currentSymbolRef.current, { undo: undoStackRef.current, redo: redoStackRef.current });
      const next = stacksBySymbolRef.current.get(symbol) ?? { undo: [], redo: [] };
      undoStackRef.current = next.undo;
      redoStackRef.current = next.redo;
      if (pendingSupabaseRef.current.size) stagedBySymbolRef.current.set(currentSymbolRef.current,pendingSupabaseRef.current);
      else stagedBySymbolRef.current.delete(currentSymbolRef.current);
      pendingSupabaseRef.current = stagedBySymbolRef.current.get(symbol) ?? new Map();
      currentSymbolRef.current = symbol;
      drawingsRef.current = [];
      localReadyRef.current = false;
      localReadFailedRef.current = false;
      lastPushRef.current = null;
    }
    let cancelled = false;
    let version = mutationRef.current;
    const owner = workspaceScope();
    void (async () => {
      const local = await api.chartDrawings.list(symbol).catch(() => null);
      if (local === null) {
        if (!cancelled && owner === workspaceScope() && ownerRef.current === owner) {
          localReadyRef.current = false;
          localReadFailedRef.current = true;
          dispatchSyncStatus("offline", "Drawing storage unavailable or damaged; existing data preserved");
        }
        return;
      }
      if (cancelled || owner !== workspaceScope() || ownerRef.current !== owner) return;
      if (version !== mutationRef.current && localReadyRef.current) return;
      // A drawing can be added while the local snapshot is loading.
      // Preserve both the persisted incoming symbol and its new additions.
      // Destructive edits are guarded until that first snapshot arrives.
      const mergedLocal = new Map((local ?? []).map(d => [d.id, d]));
      if (!localReadyRef.current) for (const d of drawingsRef.current) mergedLocal.set(d.id, d);
      const sortedLocal = sortByZ([...mergedLocal.values()]);
      drawingsRef.current = sortedLocal;
      localReadyRef.current = true;
      localReadFailedRef.current = false;
      version = mutationRef.current;
      setLoaded({ symbol, scope: workspaceScope(), list: sortedLocal });publishDrawingSnapshot(symbol,sortedLocal);

      const remote = await supabaseDrawings.list(symbol);
      if (cancelled || version !== mutationRef.current || owner !== workspaceScope()) return;
      if (remote === null) {
        dispatchSyncStatus(
          isSupabaseConfigured() ? "offline" : "local",
          isSupabaseConfigured()
            ? "Saved locally — sign in to sync drawings"
            : "Saved locally",
        );
        return;
      }
      const { merged, localOnly, conflicts } = mergeRemoteDrawings(sortedLocal, remote, symbol, timeframeRef.current, new Set(pendingSupabaseRef.current.keys()));
      const mergedById = new Map(merged.map(d => [d.id, d]));
      invalidateHistoryForIds(new Set(sortedLocal.filter(d => !mergedById.has(d.id) || !drawingsEqual(d, mergedById.get(d.id)!)).map(d => d.id)));
      drawingsRef.current = merged;
      setLoaded({ symbol, scope: workspaceScope(), list: merged });publishDrawingSnapshot(symbol,merged);
      if (JSON.stringify(merged) !== JSON.stringify(sortedLocal)) void api.chartDrawings.reconcileRemote(symbol, sortedLocal, merged).catch(() => undefined);
      if (conflicts > 0) {
        dispatchSyncStatus("conflict", `${conflicts} drawing${conflicts === 1 ? "" : "s"} conflict${conflicts === 1 ? "" : "s"} — resolve in the sync panel`);
      } else {
        dispatchSyncStatus(localOnly.length ? "local" : "supabase", localOnly.length ? "Local-only drawings preserved; not uploaded automatically" : "Loaded from Supabase");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol, reloadToken, invalidateHistoryForIds]);

  // Same-browser tabs share an owner-scoped drawing cache. Apply only the
  // changed drawing IDs, not a full snapshot that could discard a cloud-only
  // drawing or an in-progress local edit. Never enqueue an echo write.
  useEffect(() => {
    const scope = workspaceScope();
    const key = workspaceDrawingKey(symbol, scope);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key || !event.newValue || workspaceScope() !== scope || ownerRef.current !== scope || currentSymbolRef.current !== symbol || !localReadyRef.current) return;
      try {
        const previous: unknown = JSON.parse(event.oldValue ?? "[]");
        const next: unknown = JSON.parse(event.newValue);
        if (!Array.isArray(previous) || !Array.isArray(next)) return;
        const valid = (d: unknown): d is DrawingLine => !!d && typeof d === "object" && typeof (d as DrawingLine).id === "string" && typeof (d as DrawingLine).type === "string";
        if (!previous.every(valid) || !next.every(valid)) return;
        const oldById = new Map(previous.map(d => [d.id, d]));
        const newById = new Map(next.map(d => [d.id, d]));
        const current = new Map(drawingsRef.current.map(d => [d.id, d]));
        const changed = new Set<string>();
        for (const [id, old] of oldById) {
          if (!newById.has(id) && !pendingSupabaseRef.current.has(id) && current.has(id) && drawingsEqual(current.get(id)!, old)) { current.delete(id); changed.add(id); }
        }
        for (const [id, drawing] of newById) {
          const old = oldById.get(id);
          if (pendingSupabaseRef.current.has(id) || (old && drawingsEqual(old, drawing))) continue;
          const existing = current.get(id);
          if (existing && drawingsEqual(existing, drawing)) continue;
          if (existing && old && !drawingsEqual(existing, old)) continue;
          current.set(id, drawing); changed.add(id);
        }
        if (!changed.size) return;
        mutationRef.current++;
        invalidateHistoryForIds(changed);
        drawingsRef.current = sortByZ([...current.values()]);
        setLoaded({ symbol, scope, list: drawingsRef.current });publishDrawingSnapshot(symbol,drawingsRef.current);
      } catch { /* Ignore malformed or unrelated cache notifications. */ }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [symbol, reloadToken, invalidateHistoryForIds]);

  // Remote refresh (Realtime / poll): when a change arrives on another
  // device, re-merge the cloud rows into the current set WITHOUT
  // resetting the undo/redo stacks (the load effect above does that, and
  // wiping undo history on every poll would be a regression). Both
  // Realtime and fallback polling invalidate this symbol-scoped view.
  useEffect(() => {
    let active = true;
    let refreshing = false;
    let again = false;
    const onRemote = (ev: Event) => {
      const detail = (ev as CustomEvent<{ table?: string | null; poll?: boolean }>).detail;
      if (detail?.table !== "drawings" && !detail?.poll) return;
      if (!canSyncToSupabase()) return;
      const scope = workspaceScope();
      const version = mutationRef.current;
      if (ownerRef.current !== scope || !localReadyRef.current) return;
      if (refreshing) { again = true; return; }
      refreshing = true;
      void supabaseDrawings.list(symbol).then((remote) => {
        if (!active || !remote || workspaceScope() !== scope || currentSymbolRef.current !== symbol) return;
        if (mutationRef.current !== version) { again = true; return; }
        const before = drawingsRef.current;
        if (pendingSupabaseRef.current.size) flushSupabaseSync();
        const { merged, conflicts } = mergeRemoteDrawings(before, remote, symbol, timeframe, new Set(pendingSupabaseRef.current.keys()));
        if (JSON.stringify(merged) === JSON.stringify(before)) return;
        // M2: a later undo must not resurrect the pre-merge local state
        // over the cloud version — drop the stale snapshots for every
        // drawing the merge changed.
        const mergedById = new Map(merged.map((d) => [d.id, d]));
        const changed = new Set<string>();
        for (const d of before) {
          const m = mergedById.get(d.id);
          if (!m || !drawingsEqual(d, m)) changed.add(d.id);
        }
        invalidateHistoryForIds(changed);
        for (const id of changed) pendingSupabaseRef.current.delete(id);
        mutationRef.current++;
        drawingsRef.current = merged;
        setLoaded({ symbol, scope: workspaceScope(), list: merged });publishDrawingSnapshot(symbol,merged);
        void api.chartDrawings.reconcileRemote(symbol, before, merged).catch(() => undefined);
        if (conflicts > 0) {
          dispatchSyncStatus("conflict", `${conflicts} drawing${conflicts === 1 ? "" : "s"} conflict${conflicts === 1 ? "" : "s"} — resolve in the sync panel`);
        }
      }).catch(() => undefined).finally(() => {
        refreshing = false;
        if (active && again) { again = false; onRemote(new CustomEvent("nexus-sync-remote", { detail: { table: "drawings" } })); }
      });
    };
    const onFocus = () => { if (document.visibilityState === "visible") onRemote(new CustomEvent("nexus-sync-remote", { detail: { table: "drawings" } })); };
    window.addEventListener("nexus-sync-remote", onRemote);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("online", onFocus);
    return () => { active = false; window.removeEventListener("nexus-sync-remote", onRemote); window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus); window.removeEventListener("online", onFocus); };
  }, [symbol, timeframe, reloadToken, invalidateHistoryForIds, flushSupabaseSync]);

  // L7: a "Keep mine" conflict resolution re-saved the preserved local
  // version to the cloud — show it instead of leaving the cloud version
  // on screen until the next reload.
  useEffect(() => {
    const onResolved = (ev: Event) => {
      const detail = (ev as CustomEvent<{ table?: string; local?: unknown; meta?: { symbol?: unknown }; scope?: string | null }>).detail;
      if (detail?.table !== "drawings" || detail.scope !== workspaceScope() || ownerRef.current !== detail.scope) return;
      if (typeof detail.meta?.symbol !== "string" || detail.meta.symbol !== symbol) return;
      const drawing = detail.local as DrawingLine | undefined;
      if (!drawing || typeof drawing !== "object" || typeof drawing.id !== "string") return;
      if (!drawingsRef.current.some((d) => d.id === drawing.id)) return;
      mutationRef.current++;
      invalidateHistoryForIds(new Set([drawing.id]));
      pendingSupabaseRef.current.delete(drawing.id);
      drawingsRef.current = sortByZ(drawingsRef.current.map((x) => (x.id === drawing.id ? drawing : x)));
      reportLocalWrite(api.chartDrawings.save(symbol, timeframe, drawing).then(({ saved }) => saved));
      setLoaded({ symbol, scope: workspaceScope(), list: drawingsRef.current });publishDrawingSnapshot(symbol,drawingsRef.current);
    };
    window.addEventListener(SYNC_RESOLVED_EVENT, onResolved);
    return () => window.removeEventListener(SYNC_RESOLVED_EVENT, onResolved);
  }, [symbol, timeframe, invalidateHistoryForIds]);

  // ── Primitive applies (state + ref mirror + server, no history) ──

  const applyAdd = useCallback((d: DrawingLine) => {
    mutationRef.current++;
    drawingsRef.current = sortByZ([...drawingsRef.current, d]);
    setDrawings(drawingsRef.current);
    reportLocalWrite(api.chartDrawings.save(symbol, timeframe, d).then(({ saved }) => saved));
    queueSupabaseUpsert(d);
  }, [setDrawings, symbol, timeframe, queueSupabaseUpsert]);

  const applyAddMany=useCallback((rows:DrawingLine[])=>{
    const existing=new Set(drawingsRef.current.map(x=>x.id));
    const fresh=rows.filter(x=>!existing.has(x.id));
    if(!fresh.length)return;
    mutationRef.current++;
    drawingsRef.current=sortByZ([...drawingsRef.current,...fresh]);
    setDrawings(drawingsRef.current);
    reportLocalWrite(api.chartDrawings.saveMany(symbol,timeframe,fresh).then(({saved})=>saved));
    for(const row of fresh)queueSupabaseUpsert(row);
  },[setDrawings,symbol,timeframe,queueSupabaseUpsert]);

  // The drawings POST endpoint upserts by drawingId, so edits reuse save().
  const applyUpdate = useCallback((d: DrawingLine) => {
    mutationRef.current++;
    drawingsRef.current = sortByZ(drawingsRef.current.map((x) => (x.id === d.id ? d : x)));
    setDrawings(drawingsRef.current);
    reportLocalWrite(api.chartDrawings.save(symbol, timeframe, d).then(({ saved }) => saved));
    queueSupabaseUpsert(d);
  }, [setDrawings, symbol, timeframe, queueSupabaseUpsert]);

  /** M4: apply several updates in one state pass (one batched history op). */
  const applyUpdateMany = useCallback((ds: DrawingLine[]) => {
    const ids=new Set(drawingsRef.current.map(x=>x.id));
    const present=ds.filter(d=>ids.has(d.id));
    if (present.length === 0) return;
    mutationRef.current++;
    const byId = new Map(present.map((d) => [d.id, d]));
    drawingsRef.current = sortByZ(drawingsRef.current.map((x) => byId.get(x.id) ?? x));
    setDrawings(drawingsRef.current);
    reportLocalWrite(api.chartDrawings.saveMany(symbol,timeframe,present).then(({saved})=>saved));
    for(const d of present)queueSupabaseUpsert(d);
  }, [setDrawings, symbol, timeframe, queueSupabaseUpsert]);

  const applyRemove = useCallback((id: string) => {
    mutationRef.current++;
    // A queued drag-save must not recreate a deleted drawing.
    pendingSupabaseRef.current.delete(id);
    const removed = drawingsRef.current.find((x) => x.id === id);
    drawingsRef.current = drawingsRef.current.filter((x) => x.id !== id);
    setDrawings(drawingsRef.current);
    reportLocalWrite(api.chartDrawings.remove(id, symbol).then(({ deleted }) => deleted));
    const scope = workspaceScope();
    if (scope && ownerRef.current === scope) {
      dispatchSyncStatus("saving", "Saving…");
      // A tombstone, not a hard delete: the row is upserted with
      // deleted_at set and the revision bumped, so the deletion
      // propagates to other devices and a stale queued save cannot
      // resurrect the drawing.
      void supabaseDrawings.remove(symbol, id, bumpRevision(drawingScope(symbol, id)), removed, timeframe).then((ok) => {
        if (workspaceScope() !== scope) return;
        dispatchSyncStatus(ok ? "supabase" : "offline", ok ? "Saved to Supabase" : "Saved locally — Supabase sync failed");
      });
    }
  }, [setDrawings, symbol, timeframe]);

  const applyRemoveMany=useCallback((rows:DrawingLine[])=>{
    const ids=new Set(rows.map(d=>d.id));
    const present=drawingsRef.current.filter(d=>ids.has(d.id));
    if(!present.length)return;
    mutationRef.current++;
    for(const id of ids)pendingSupabaseRef.current.delete(id);
    drawingsRef.current=drawingsRef.current.filter(d=>!ids.has(d.id));
    setDrawings(drawingsRef.current);
    reportLocalWrite(api.chartDrawings.removeMany(symbol,ids).then(({deleted})=>deleted));
    const scope=workspaceScope();
    if(scope&&ownerRef.current===scope){
      dispatchSyncStatus("saving","Saving…");
      const revisions=bumpRevisions(present.map(d=>drawingScope(symbol,d.id)));
      void supabaseDrawings.clear(symbol,present.map(d=>({drawing:d,revision:revisions[drawingScope(symbol,d.id)]!})),timeframe).then(ok=>{
        if(workspaceScope()===scope)dispatchSyncStatus(ok?"supabase":"offline",ok?"Saved to Supabase":"Saved locally — Supabase sync failed");
      });
    }
  },[setDrawings,symbol,timeframe]);

  const pushHistory = useCallback((op: HistoryOp) => {
    const now = Date.now();
    const stack = undoStackRef.current;
    const prev = stack[stack.length - 1];
    const lastAt = lastPushRef.current;
    if (prev && lastAt !== null) {
      // Same drawing, rapid-fire (a committed inline-text edit, drag
      // ticks): fold into the previous update — one undo step, and the
      // ORIGINAL `before`, so one undo restores the pre-edit state.
      if (
        op.kind === "update" && prev.kind === "update" && prev.after.id === op.after.id
        && now - lastAt <= COALESCE_SAME_ID_MS
      ) {
        stack[stack.length - 1] = { kind: "update", before: prev.before, after: op.after };
        trimHistory(stack);
        redoStackRef.current = [];
        lastPushRef.current = now;
        return;
      }
      // Different drawings in one synchronous burst (a multi-select drag
      // end, one arrow-key nudge): fold into one `updateMany` op — one
      // undo step for the whole gesture, not one per drawing.
      if (op.kind === "update" && now - lastAt <= COALESCE_BURST_MS) {
        if (prev.kind === "updateMany" && !prev.after.some((d) => d.id === op.after.id)) {
          stack[stack.length - 1] = { kind: "updateMany", before: [...prev.before, op.before], after: [...prev.after, op.after] };
          trimHistory(stack);
          redoStackRef.current = [];
          lastPushRef.current = now;
          return;
        }
        if (prev.kind === "update" && prev.after.id !== op.after.id) {
          stack[stack.length - 1] = { kind: "updateMany", before: [prev.before, op.before], after: [prev.after, op.after] };
          trimHistory(stack);
          redoStackRef.current = [];
          lastPushRef.current = now;
          return;
        }
      }
    }
    stack.push(op);
    trimHistory(stack);
    redoStackRef.current = [];
    lastPushRef.current = now;
  }, []);


  // ── Public mutators (record history) ──

  const addDrawing = useCallback(
    (d: DrawingLine) => {
      if (localReadFailedRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol || drawingsRef.current.some(x => x.id === d.id)) return;
      pushHistory({ kind: "add", drawing: d });
      applyAdd(d);
    },
    [pushHistory, applyAdd, symbol],
  );

  const updateDrawing = useCallback(
    (d: DrawingLine, origin?: DrawingLine) => {
      if (!localReadyRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol) return;
      const before = drawingsRef.current.find((x) => x.id === d.id);
      if (origin && (!before || !drawingsEqual(validateDrawing({...before}),origin))) {
        // A prop update can still be in flight between pointer-up and
        // this callback. Compare the gesture's actual original content.
        setDrawings([...drawingsRef.current]);
        toast.warning("Drawing changed", "The original drawing changed before this edit committed. Retry on the latest version.");
        return;
      }
      // M3: a no-op update (Ok with no changes, a same-value click)
      // records no history and writes nothing.
      if (!before || drawingsEqual(before, d)) return;
      pushHistory({ kind: "update", before, after: d });
      applyUpdate(d);
    },
    [pushHistory, applyUpdate, symbol, setDrawings],
  );

  /** M4: one undo step for a multi-drawing update (multi-select drag, nudge). */
  const updateDrawings = useCallback(
    (ds: DrawingLine[]) => {
      if (!localReadyRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol) return;
      const befores: DrawingLine[] = [];
      const afters: DrawingLine[] = [];
      const existing=new Map(drawingsRef.current.map(x=>[x.id,x]));
      for (const d of new Map(ds.map(d => [d.id, d])).values()) {
        const before = existing.get(d.id);
        if (before && !drawingsEqual(before, d)) {
          befores.push(before);
          afters.push(d);
        }
      }
      if (afters.length === 0) return;
      pushHistory({ kind: "updateMany", before: befores, after: afters });
      applyUpdateMany(afters);
    },
    [pushHistory, applyUpdateMany, symbol],
  );

  const removeDrawing = useCallback(
    (id: string) => {
      if (!localReadyRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol) return;
      const drawing = drawingsRef.current.find((x) => x.id === id);
      if (!drawing) return;
      pushHistory({ kind: "remove", drawing });
      applyRemove(id);
    },
    [pushHistory, applyRemove, symbol],
  );

  const clearDrawings = useCallback((includeLocked = false) => {
    if (!localReadyRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol) return;
    const cleared = drawingsRef.current.filter(d => includeLocked || !d.locked);
    if (!cleared.length) return;
    pushHistory({ kind: "clear", drawings: cleared });
    applyRemoveMany(cleared);
  }, [pushHistory, applyRemoveMany, symbol]);

  // ── Undo / redo ──

  const revertOp = useCallback(
    (op: HistoryOp) => {
      if (op.kind === "add") applyRemove(op.drawing.id);
      else if (op.kind === "update") applyUpdate(op.before);
      else if (op.kind === "updateMany") applyUpdateMany(op.before);
      else if (op.kind === "remove") applyAdd(op.drawing);
      else applyAddMany(op.drawings);
    },
    [applyAdd, applyAddMany, applyUpdate, applyUpdateMany, applyRemove],
  );

  const replayOp = useCallback(
    (op: HistoryOp) => {
      if (op.kind === "add") applyAdd(op.drawing);
      else if (op.kind === "update") applyUpdate(op.after);
      else if (op.kind === "updateMany") applyUpdateMany(op.after);
      else if (op.kind === "remove") applyRemove(op.drawing.id);
      else applyRemoveMany(op.drawings);
    },
    [applyAdd, applyUpdate, applyUpdateMany, applyRemove,applyRemoveMany],
  );

  const undo = useCallback(() => {
    if (!localReadyRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol) return;
    lastPushRef.current = null;
    const op = undoStackRef.current.pop();
    if (!op) return;
    revertOp(op);
    redoStackRef.current.push(op);
  }, [revertOp, symbol]);

  const redo = useCallback(() => {
    if (!localReadyRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol) return;
    lastPushRef.current = null;
    const op = redoStackRef.current.pop();
    if (!op) return;
    replayOp(op);
    undoStackRef.current.push(op);
  }, [replayOp, symbol]);

  return { drawings, addDrawing, updateDrawing, updateDrawings, removeDrawing, clearDrawings, undo, redo };
}
