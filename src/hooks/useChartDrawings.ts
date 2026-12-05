import { getDrawingContentForScope, getDrawingSnapshot, publishDrawingSnapshot } from "./usePassiveDrawingSnapshot.ts";
import { stageDrawingWrite, flushDrawingWrites, getStagedDrawings, waitForDrawingCommits, type ObservedDrawingBase } from "../services/drawing-sync-staging.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DrawingLine } from "../pages/trading/constants";
import { api } from "../services/api";
import {
  canSyncToSupabase,
  atomicDrawingsEnabled,
  dispatchSyncStatus,
  isSupabaseConfigured,
  pullPreservedArchive,
  registerDrawingsSnapshotProvider,
  supabaseDrawings,
} from "../services/supabase";
import { drawingScope, getBaseline, getWritten, recordBaseline, recordWritten, symbolFromDrawingScope } from "../services/revisions";
import { archiveLoser } from "../services/persistence";
import { pendingOpsForScope } from "../services/supabase";
import { hlcFromRow, hlcNow } from "../services/sync/hlc.ts";
import { mergeDrawingFields, isStaleBase } from "../services/sync/merge.ts";
import type { PreservedEntry } from "../services/sync/preserved.ts";
import { uid } from "../lib/uid.ts";
import { updateChartPreferences, type ChartPreferences } from "./useChartPreferences.ts";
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
  | { kind: "removeMany"; drawings: DrawingLine[] }
  | { kind: "clear"; drawings: DrawingLine[] }
  // A Settings change (one dialog Ok): restores the previous values for
  // the changed prefs keys, including "" = theme default. Prefs are
  // global, but the op lives in the current symbol's stack like every
  // other undo step — one chronological undo order per symbol.
  | { kind: "prefs"; before: Partial<ChartPreferences>; after: Partial<ChartPreferences> };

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
 * After a drawings pull-merge: upload pull-merged unions that no
 * journal op will carry (mergeRemoteDrawings returns them in
 * `needsUpload`), and pull the server's preserved archive — a tab that
 * never drained the winning op only learns about displaced versions
 * this way. Both are fire-and-forget: the journal is durable and the
 * archive pull retries on the next refresh.
 */
function syncMergedDrawings(symbol: string, timeframe: string, needsUpload: readonly DrawingLine[]): void {
  for (const drawing of needsUpload) {
    void supabaseDrawings.upsert(symbol, timeframe, drawing).catch(() => undefined);
  }
  void pullPreservedArchive();
}

/**
 * Merge cloud drawing rows (with revision + deleted_at) with a local set.
 * Sync v2 rules (mirror of the RPC merge):
 *  - a tombstone (deleted on another device) drops the local drawing.
 *    A differing local edit is archived for review (edit-vs-delete) —
 *    unless a journal op is queued for the drawing, in which case the
 *    server archives the loser on drain and the RPC receipt mirrors it;
 *  - when the remote row advanced past the local acked baseline, the
 *    drawing merges PER FIELD against the baseline (the owner's
 *    decision, same rule as the server merge): fields changed on only
 *    one side union into the shown drawing; a field changed on both
 *    sides goes to the newer HLC and the loser's field value is
 *    archived for review (reason 'same-field-both-edited', fieldKey =
 *    the field) — never silently overwritten, never a forced Keep mine
 *    / Keep cloud. The baseline stays the server row: the merged union
 *    is local-ahead until it is acked. When no journal op will carry
 *    the union (e.g. the local edit was made while signed out), the
 *    drawing is returned in `needsUpload` so the caller can queue it —
 *    otherwise the union would live only in this browser;
 *  - a local-only drawing is preserved and NOT uploaded automatically
 *    (do not push device-local data into whichever account happens to
 *    sign in).
 *
 * The baseline is the last server-acked state for the drawing scope.
 * When NEITHER a baseline nor a journal op exists (never wrote from
 * this browser: edits made while signed out, then sign-in; or a fresh
 * browser), the baseline is the cloud row itself — a local drawing
 * whose content differs from it counts as locally changed. A merge
 * with no baseline falls back to per-field LWW by HLC (union for
 * one-sided fields; a field overwritten unseen is archived
 * 'dead-letter-replay'), the same fallback the server uses.
 */
export function mergeRemoteDrawings(
  local: DrawingLine[],
  remote: Array<{ drawing_id: string; drawing: DrawingLine; revision: number; deleted_at: string | null; hlc_ms?: number; hlc_counter?: number; hlc_node?: string }>,
  symbol: string,
  timeframe: string,
  staging: ReadonlySet<string> = new Set(),
): { merged: DrawingLine[]; localOnly: DrawingLine[]; conflicts: number; needsUpload: DrawingLine[] } {
  void timeframe;
  const byId = new Map<string, DrawingLine>();
  for (const d of local) byId.set(d.id, d);
  let conflicts = 0;
  const needsUpload: DrawingLine[] = [];
  for (const row of remote) {
    // A completed gesture still in the local batch must never be replaced
    // by an incoming poll before its revision is queued.
    if (staging.has(row.drawing_id)) continue;
    const scope = drawingScope(symbol, row.drawing_id);
    const baseline = getBaseline(scope);
    const baseRevision = baseline?.server_revision ?? 0;
    if (row.revision < baseRevision) continue;
    const pending = pendingOpsForScope(scope);
    const pendingOp = pending.length > 0;
    const localDrawing = byId.get(row.drawing_id);
    const rowHlc = hlcFromRow(row);
    if (row.deleted_at) {
      if (!localDrawing) continue;
      const localChanged = !drawingsEqual(localDrawing, row.drawing) && !matchesWrittenContent(localDrawing, getWritten(scope)?.hash);
      if (localChanged && !pendingOp) {
        archiveLoser("drawings", scope, localDrawing, row.drawing, baseline?.content ?? null, "edit-vs-delete");
        conflicts += 1;
      }
      byId.delete(row.drawing_id);
      recordBaseline(scope, { server_revision: row.revision, hlc_ms: rowHlc.ms, hlc_counter: rowHlc.counter, hlc_node: rowHlc.node, content: row.drawing });
      continue;
    }
    if (!localDrawing) {
      if (pendingOp) continue; // Do not resurrect a locally queued deletion.
      byId.set(row.drawing_id, row.drawing);
      recordWritten(scope, row.revision, row.drawing);
      continue;
    }
    if (drawingsEqual(localDrawing, row.drawing)) {
      if (!pendingOp) recordWritten(scope, row.revision, localDrawing);
      continue;
    }
    const written = getWritten(scope);
    // A queued op is not proof that the remote holds it. Preserve a
    // differing unacknowledged local edit on a revision collision.
    const localChanged = pendingOp || !written || !matchesWrittenContent(localDrawing, written.hash);
    // An unchanged acknowledged cloud row is not a concurrent edit. Equal
    // revisions still require a content check (notably on a pending collision).
    const cloudChanged = pendingOp ? row.revision >= baseRevision : !written ||
      row.revision > written.revision || !matchesWrittenContent(row.drawing, written.hash);
    if (localChanged && cloudChanged) {
      // Per-field 3-way merge against the acked baseline (same rule as
      // the server merge). The local side's HLC is the queued op's
      // stamp when one exists — the stamp the server will use for the
      // op's own merge — and a fresh stamp otherwise (the clock already
      // observed the remote row's HLC via recordBaseline, so a local
      // edit made after the pull orders after it, matching the stamp
      // the upload op will carry).
      // Stale-base backstop (server guard 5 Dec 2026): the local
      // baseline is too far behind the live row to trust a merge —
      // the local version is a zombie replay, not a concurrent edit.
      // Take the live row wholesale; the local version is archived
      // for review when no journal op is queued (a queued op's loser
      // is archived by the server on drain and mirrored from the
      // receipt — the drain rebase then re-applies the user's fields
      // onto the live row).
      if (isStaleBase("drawings", baseRevision, row.revision)) {
        if (!pendingOp) {
          archiveLoser("drawings", scope, localDrawing, row.drawing, baseline?.content ?? null, "stale-base");
          conflicts += 1;
        }
        byId.set(row.drawing_id, row.drawing);
        recordBaseline(scope, { server_revision: row.revision, hlc_ms: rowHlc.ms, hlc_counter: rowHlc.counter, hlc_node: rowHlc.node, content: row.drawing });
        continue;
      }
      const firstPending = pending[0];
      const localHlc = firstPending
        ? { ms: firstPending.hlc_ms, counter: firstPending.hlc_counter, node: firstPending.hlc_node }
        : hlcNow();
      const fields = mergeDrawingFields(baseline?.content ?? null, localDrawing, row.drawing, localHlc, rowHlc);
      if (!pendingOp) {
        // The server archives the loser on drain when a journal op
        // exists; archiving locally too would show the loser twice.
        // (recordPreserved dedupes by table + row + field + reason +
        // identical losing content, so a receipt echo, a pull-merge
        // archive and the archive-pull RPC all converge to one entry.)
        for (const loser of fields.archived) {
          archiveLoser("drawings", scope, loser.content, loser.winnerContent, loser.baseContent, loser.reason, loser.fieldKey ?? null);
        }
        conflicts += fields.archived.length;
      }
      const mergedDrawing = fields.merged as unknown as DrawingLine;
      byId.set(row.drawing_id, mergedDrawing);
      // The baseline stays the SERVER row: the merged union is
      // local-ahead until the server acks it.
      recordBaseline(scope, { server_revision: row.revision, hlc_ms: rowHlc.ms, hlc_counter: rowHlc.counter, hlc_node: rowHlc.node, content: row.drawing });
      if (!pendingOp && !drawingsEqual(mergedDrawing, row.drawing)) {
        // No journal op will carry the union: queue it, or the merged
        // fields would live only in this browser.
        needsUpload.push(mergedDrawing);
      }
    } else if (cloudChanged) {
      byId.set(row.drawing_id, row.drawing); // only the cloud changed: take it
      if (!pendingOp) recordWritten(scope, row.revision, row.drawing);
    }
    // Otherwise only the local side changed: keep the local drawing — it
    // will upload on the next save and the server merges on ack.
    // (Overwriting it with the older cloud version here would silently revert the edit.)
  }
  const merged = sortByZ([...byId.values()]);
  const activeRemoteIds=new Set(remote.filter(r=>!r.deleted_at).map(r=>r.drawing_id));
  const localOnly=merged.filter(d=>!activeRemoteIds.has(d.id));
  return { merged, localOnly, conflicts, needsUpload };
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
  /**
   * Whether each history stack is non-empty — state, not a ref read at
   * render time, so toolbar buttons re-render with the right disabled
   * state. Refreshed after every stack mutation (see below).
   */
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const refreshHistoryState = useCallback(() => {
    setCanUndo(undoStackRef.current.length > 0);
    setCanRedo(redoStackRef.current.length > 0);
  }, []);
  // Stale-base rebase (server guard 5 Dec 2026): let the journal drain
  // refresh a quarantined drawings op from the latest local drawing
  // before rebasing it (see `refreshDrawingOp` in services/supabase.ts)
  // — the mirror of the prefs snapshot provider in
  // useSupabasePrefsSync. The provider is a stable module function over
  // the passive snapshot map, so it stays valid even after unmount.
  useEffect(() => {
    registerDrawingsSnapshotProvider(getDrawingContentForScope);
  }, []);
  /** Epoch ms of the last `pushHistory` call (coalescing windows). */
  const lastPushRef = useRef<number | null>(null);
  // The current timeframe, for the conflict meta only. Kept in a ref so
  // the load effect below does not re-run (and reset undo/redo) when the
  // timeframe changes — the merge does not depend on it.
  const timeframeRef = useRef(timeframe);
  useEffect(() => {
    timeframeRef.current = timeframe;
  }, [timeframe]);
  const mutationRef = useRef(0);
  const observedBases = useRef(new Map<string,ObservedDrawingBase>());
  const captureBases = useCallback((rows: readonly DrawingLine[]) => {
    if(!atomicDrawingsEnabled())return undefined;
    const before = new Map(drawingsRef.current.map(row=>[row.id,row]));
    return new Map(rows.map(row=>[row.id,{before:before.get(row.id)??null,observed:observedBases.current.get(row.id)}]));
  },[]);
  const rememberBases = useCallback((remote:ReadonlyArray<{drawing_id:string;drawing:DrawingLine;revision:number;deleted_at:string|null}>, rendered:readonly DrawingLine[]) => {
    if(!atomicDrawingsEnabled())return;
    const visible=new Map(rendered.map(row=>[row.id,row]));
    for(const row of remote){
      if(getStagedDrawings(symbol).has(row.drawing_id))continue;
      const local=visible.get(row.drawing_id);
      const old=observedBases.current.get(row.drawing_id);
      if(old&&row.revision<old.revision)continue;
      if(row.deleted_at ? !local : local&&drawingsEqual(local,row.drawing)){
        observedBases.current.set(row.drawing_id,{revision:row.revision,drawing:row.deleted_at?null:JSON.parse(JSON.stringify(row.drawing)) as DrawingLine});
      }
    }
  },[symbol]);

  useEffect(() => {
    const onMigrated = () => {
      const scope = workspaceScope();
      if (ownerRef.current !== scope) {
        observedBases.current.clear();
        stacksBySymbolRef.current.clear();
        undoStackRef.current = [];
        redoStackRef.current = [];
        drawingsRef.current = [];
        localReadyRef.current = false;
      localReadFailedRef.current = false;
        lastPushRef.current = null;
        refreshHistoryState();
      }
      ownerRef.current = scope;
      setReloadToken((t) => t + 1);
    };
    window.addEventListener("nexus-drawings-migrated", onMigrated);
    return () => window.removeEventListener("nexus-drawings-migrated", onMigrated);
  }, [refreshHistoryState]);

  // The service owns staged gestures by owner + symbol, including symbols
  // no longer mounted. A failed local commit cannot enter cloud delivery.
  useEffect(() => {
    const flush=()=>{flushDrawingWrites();};
    const onVisibility=()=>{if(document.visibilityState==="hidden")flush();};
    window.addEventListener("pagehide",flush);
    window.addEventListener("beforeunload",flush);
    window.addEventListener("online",flush);
    window.addEventListener(WORKSPACE_FLUSH_EVENT,flush);
    document.addEventListener("visibilitychange",onVisibility);
    return ()=>{
      window.removeEventListener("pagehide",flush);
      window.removeEventListener("beforeunload",flush);
      window.removeEventListener("online",flush);
      window.removeEventListener(WORKSPACE_FLUSH_EVENT,flush);
      document.removeEventListener("visibilitychange",onVisibility);
      flush();
    };
  },[]);

  /**
   * M2: drop (or strip) undo/redo entries whose `before` snapshot a
   * remote merge has superseded — undoing one would resurrect the
   * pre-merge local state over the cloud version.
   */
  const invalidateHistoryForIds = useCallback((ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    const strip = (op: HistoryOp): HistoryOp | null => {
      // A prefs op is not tied to any drawing — a remote drawing merge
      // never supersedes it, so it always survives.
      if (op.kind === "prefs") return op;
      if (op.kind === "clear" || op.kind === "removeMany") {
        const kept = op.drawings.filter((d) => !ids.has(d.id));
        return kept.length === op.drawings.length ? op : kept.length === 0 ? null : { kind: op.kind, drawings: kept };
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
    refreshHistoryState();
  }, [refreshHistoryState]);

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
      currentSymbolRef.current = symbol;
      refreshHistoryState();
      observedBases.current.clear();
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
      const { merged, localOnly, conflicts, needsUpload } = mergeRemoteDrawings(sortedLocal, remote, symbol, timeframeRef.current, new Set(getStagedDrawings(symbol).keys()));
      rememberBases(remote,merged);
      syncMergedDrawings(symbol, timeframeRef.current, needsUpload);
      const mergedById = new Map(merged.map(d => [d.id, d]));
      invalidateHistoryForIds(new Set(sortedLocal.filter(d => !mergedById.has(d.id) || !drawingsEqual(d, mergedById.get(d.id)!)).map(d => d.id)));
      drawingsRef.current = merged;
      setLoaded({ symbol, scope: workspaceScope(), list: merged });publishDrawingSnapshot(symbol,merged);
      if (JSON.stringify(merged) !== JSON.stringify(sortedLocal)) void api.chartDrawings.reconcileRemote(symbol, sortedLocal, merged).catch(() => undefined);
      if (conflicts > 0) {
        dispatchSyncStatus("local", `${conflicts} drawing edit${conflicts === 1 ? "" : "s"} preserved for review — see the sync panel`);
      } else {
        dispatchSyncStatus(localOnly.length ? "local" : "supabase", localOnly.length ? "Local-only drawings preserved; not uploaded automatically" : "Loaded from Supabase");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol, reloadToken, invalidateHistoryForIds, rememberBases, refreshHistoryState]);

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
          if (!newById.has(id) && !getStagedDrawings(symbol).has(id) && current.has(id) && drawingsEqual(current.get(id)!, old)) { current.delete(id); changed.add(id); }
        }
        for (const [id, drawing] of newById) {
          const old = oldById.get(id);
          if (getStagedDrawings(symbol).has(id) || (old && drawingsEqual(old, drawing))) continue;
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
      void supabaseDrawings.list(symbol).then(async (remote) => {
        if (!active || !remote || workspaceScope() !== scope || currentSymbolRef.current !== symbol) return;
        await waitForDrawingCommits(symbol);
        if (!active || workspaceScope() !== scope || currentSymbolRef.current !== symbol) return;
        if (mutationRef.current !== version) { again = true; return; }
        const before = drawingsRef.current;
        if (getStagedDrawings(symbol).size) flushDrawingWrites();
        const { merged, conflicts, needsUpload } = mergeRemoteDrawings(before, remote, symbol, timeframe, new Set(getStagedDrawings(symbol).keys()));
        rememberBases(remote,merged);
        syncMergedDrawings(symbol, timeframe, needsUpload);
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
        mutationRef.current++;
        drawingsRef.current = merged;
        setLoaded({ symbol, scope: workspaceScope(), list: merged });publishDrawingSnapshot(symbol,merged);
        void api.chartDrawings.reconcileRemote(symbol, before, merged).catch(() => undefined);
        if (conflicts > 0) {
          dispatchSyncStatus("local", `${conflicts} drawing edit${conflicts === 1 ? "" : "s"} preserved for review — see the sync panel`);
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
  }, [symbol, timeframe, reloadToken, invalidateHistoryForIds, rememberBases]);

  // Restore-as-copy for a preserved drawing loser: insert the archived
  // version as a NEW drawing with a fresh id, so both versions stay
  // visible. The event may carry another symbol's drawing — the local
  // store is symbol-keyed, so it saves directly without touching the
  // current view.
  useEffect(() => {
    const onRestore = (ev: Event) => {
      const detail = (ev as CustomEvent<{ entry?: PreservedEntry }>).detail;
      const entry = detail?.entry;
      if (!entry || entry.table !== "drawings") return;
      const entrySymbol = symbolFromDrawingScope(entry.row_key);
      const loser = entry.local_content as DrawingLine | undefined;
      if (!entrySymbol || !loser || typeof loser !== "object" || typeof loser.id !== "string") return;
      const copy: DrawingLine = { ...loser, id: uid() };
      const save = api.chartDrawings.save(entrySymbol, timeframe, copy).then(({ saved }) => saved);
      reportLocalWrite(save);
      if (entrySymbol === symbol) {
        mutationRef.current++;
        drawingsRef.current = sortByZ([...drawingsRef.current, copy]);
        setLoaded({ symbol, scope: workspaceScope(), list: drawingsRef.current });
        publishDrawingSnapshot(symbol, drawingsRef.current);
      }
      void save.then(async (saved) => {
        if (!saved) return;
        const { markPreservedRestored } = await import("../services/sync/preserved.ts");
        markPreservedRestored(entry.id);
      });
    };
    window.addEventListener("nexus-sync-restore-drawing", onRestore);
    return () => window.removeEventListener("nexus-sync-restore-drawing", onRestore);
  }, [symbol, timeframe]);

  // ── Primitive applies (state + ref mirror + server, no history) ──

  const applyAdd = useCallback((d: DrawingLine) => {
    const origins=captureBases([d]);
    mutationRef.current++;
    drawingsRef.current = sortByZ([...drawingsRef.current, d]);
    setDrawings(drawingsRef.current);
    stageDrawingWrite(symbol,timeframe,[d],false,api.chartDrawings.save(symbol,timeframe,d).then(({saved})=>saved),origins);
  }, [setDrawings, symbol, timeframe,captureBases]);

  const applyAddMany=useCallback((rows:DrawingLine[])=>{
    const existing=new Set(drawingsRef.current.map(x=>x.id));
    const fresh=rows.filter(x=>!existing.has(x.id));
    if(!fresh.length)return;
    const origins=captureBases(fresh);
    mutationRef.current++;
    drawingsRef.current=sortByZ([...drawingsRef.current,...fresh]);
    setDrawings(drawingsRef.current);
    stageDrawingWrite(symbol,timeframe,fresh,false,api.chartDrawings.saveMany(symbol,timeframe,fresh).then(({saved})=>saved),origins);
  },[setDrawings,symbol,timeframe,captureBases]);

  // The drawings POST endpoint upserts by drawingId, so edits reuse save().
  const applyUpdate = useCallback((d: DrawingLine) => {
    const origins=captureBases([d]);
    mutationRef.current++;
    drawingsRef.current = sortByZ(drawingsRef.current.map((x) => (x.id === d.id ? d : x)));
    setDrawings(drawingsRef.current);
    stageDrawingWrite(symbol,timeframe,[d],false,api.chartDrawings.save(symbol,timeframe,d).then(({saved})=>saved),origins);
  }, [setDrawings, symbol, timeframe,captureBases]);

  /** M4: apply several updates in one state pass (one batched history op). */
  const applyUpdateMany = useCallback((ds: DrawingLine[]) => {
    const ids=new Set(drawingsRef.current.map(x=>x.id));
    const present=ds.filter(d=>ids.has(d.id));
    if (present.length === 0) return;
    const origins=captureBases(present);
    mutationRef.current++;
    const byId = new Map(present.map((d) => [d.id, d]));
    drawingsRef.current = sortByZ(drawingsRef.current.map((x) => byId.get(x.id) ?? x));
    setDrawings(drawingsRef.current);
    stageDrawingWrite(symbol,timeframe,present,false,api.chartDrawings.saveMany(symbol,timeframe,present).then(({saved})=>saved),origins);
  }, [setDrawings, symbol, timeframe,captureBases]);

  const applyRemove = useCallback((id: string) => {
    const removed=drawingsRef.current.find(d=>d.id===id);
    if(!removed)return;
    const origins=captureBases([removed]);
    mutationRef.current++;
    drawingsRef.current=drawingsRef.current.filter(d=>d.id!==id);
    setDrawings(drawingsRef.current);
    stageDrawingWrite(symbol,timeframe,[removed],true,api.chartDrawings.remove(id,symbol).then(({deleted})=>deleted),origins);
  },[setDrawings,symbol,timeframe,captureBases]);

  const applyRemoveMany=useCallback((rows:DrawingLine[])=>{
    const ids=new Set(rows.map(d=>d.id));
    const present=drawingsRef.current.filter(d=>ids.has(d.id));
    if(!present.length)return;
    const origins=captureBases(present);
    mutationRef.current++;
    drawingsRef.current=drawingsRef.current.filter(d=>!ids.has(d.id));
    setDrawings(drawingsRef.current);
    stageDrawingWrite(symbol,timeframe,present,true,api.chartDrawings.removeMany(symbol,ids).then(({deleted})=>deleted),origins);
  },[setDrawings,symbol,timeframe,captureBases]);

  const pushHistory = useCallback((op: HistoryOp) => {
    // Every path below mutates a stack (fold or push); refresh the
    // toolbar state after the mutation, never before it.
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
        refreshHistoryState();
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
          refreshHistoryState();
          return;
        }
        if (prev.kind === "update" && prev.after.id !== op.after.id) {
          stack[stack.length - 1] = { kind: "updateMany", before: [prev.before, op.before], after: [prev.after, op.after] };
          trimHistory(stack);
          redoStackRef.current = [];
          lastPushRef.current = now;
          refreshHistoryState();
          return;
        }
      }
      // Consecutive bulk updates for the same drawings (a colour-picker
      // drag across the multi-selection toolbar, repeated Width clicks):
      // fold into the previous `updateMany` — one undo step for the whole
      // gesture, keeping the ORIGINAL `before`, so one undo restores the
      // pre-edit state of the whole selection.
      if (
        op.kind === "updateMany" && prev.kind === "updateMany" && now - lastAt <= COALESCE_BURST_MS
        && prev.after.length === op.after.length
        && prev.after.every((d, i) => d.id === op.after[i]!.id)
      ) {
        stack[stack.length - 1] = { kind: "updateMany", before: prev.before, after: op.after };
        trimHistory(stack);
        redoStackRef.current = [];
        lastPushRef.current = now;
        return;
      }
    }
    stack.push(op);
    trimHistory(stack);
    redoStackRef.current = [];
    lastPushRef.current = now;
    refreshHistoryState();
  }, [refreshHistoryState]);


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

  // A-032: the lock is a delete guard at the store level — every UI
  // remove path funnels through here (floating toolbar trash, context
  // menu, settings dialog Delete, Object Tree trash, Delete key via the
  // manager's removeSelected). A locked drawing is never deletable
  // while locked; unlock it first. clearDrawings(includeLocked=true)
  // stays the one explicit opt-in (chart context menu checkbox).
  const removeDrawing = useCallback(
    (id: string) => {
      if (!localReadyRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol) return;
      const drawing = drawingsRef.current.find((x) => x.id === id);
      if (!drawing || drawing.locked) return;
      pushHistory({ kind: "remove", drawing });
      applyRemove(id);
    },
    [pushHistory, applyRemove, symbol],
  );

  /**
   * One undo step for a multi-drawing delete (marquee selection +
   * Delete, Object Tree multi-delete): the whole batch is a single
   * `removeMany` entry, so one Ctrl+Z restores ALL of them at once and
   * one Redo re-deletes them. The stored drawings are the exact prior
   * objects (in current z-order), so undo restores position, settings
   * and order. A single-drawing delete keeps using `removeDrawing`.
   */
  const removeDrawings = useCallback(
    (ids: readonly string[]) => {
      if (!localReadyRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol) return;
      // A-032: locked drawings survive a bulk remove — only the unlocked
      // ids in the batch are removed (see removeDrawing above).
      const removed = drawingsRef.current.filter((x) => ids.includes(x.id) && !x.locked);
      if (!removed.length) return;
      pushHistory({ kind: "removeMany", drawings: removed });
      applyRemoveMany(removed);
    },
    [pushHistory, applyRemoveMany, symbol],
  );

  const clearDrawings = useCallback((includeLocked = false) => {
    if (!localReadyRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol) return;
    const cleared = drawingsRef.current.filter(d => includeLocked || !d.locked);
    if (!cleared.length) return;
    pushHistory({ kind: "clear", drawings: cleared });
    applyRemoveMany(cleared);
  }, [pushHistory, applyRemoveMany, symbol]);

  /**
   * Record one Settings change as an undo step (one dialog Ok = one step).
   * The caller passes the values for the changed keys before and after the
   * edit; undo writes `before` back, redo writes `after` back, both through
   * updateChartPreferences (latest write wins, server autosave). A no-op
   * (nothing changed) records nothing, like the drawing mutators' M3 rule.
   */
  const recordPrefsChange = useCallback(
    (before: Partial<ChartPreferences>, after: Partial<ChartPreferences>) => {
      const keys = Object.keys(after) as (keyof ChartPreferences)[];
      const changed = keys.filter((k) => before[k] !== after[k]);
      if (changed.length === 0) return;
      const b: Partial<ChartPreferences> = {};
      const a: Partial<ChartPreferences> = {};
      // Indexed assignment into a Partial keyed by a union key: TS cannot
      // narrow the value type per key, so the write needs the cast — it is
      // safe because `k` is a real key and the value came from that key.
      for (const k of changed) { b[k] = before[k] as never; a[k] = after[k] as never; }
      pushHistory({ kind: "prefs", before: b, after: a });
    },
    [pushHistory],
  );

  // ── Undo / redo ──

  const revertOp = useCallback(
    (op: HistoryOp) => {
      if (op.kind === "add") applyRemove(op.drawing.id);
      else if (op.kind === "update") applyUpdate(op.before);
      else if (op.kind === "updateMany") applyUpdateMany(op.before);
      else if (op.kind === "remove") applyAdd(op.drawing);
      else if (op.kind === "removeMany") applyAddMany(op.drawings);
      else if (op.kind === "prefs") updateChartPreferences(op.before);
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
      else if (op.kind === "removeMany") applyRemoveMany(op.drawings);
      else if (op.kind === "prefs") updateChartPreferences(op.after);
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
    refreshHistoryState();
  }, [revertOp, symbol, refreshHistoryState]);

  const redo = useCallback(() => {
    if (!localReadyRef.current || ownerRef.current !== workspaceScope() || currentSymbolRef.current !== symbol) return;
    lastPushRef.current = null;
    const op = redoStackRef.current.pop();
    if (!op) return;
    replayOp(op);
    undoStackRef.current.push(op);
    refreshHistoryState();
  }, [replayOp, symbol, refreshHistoryState]);

  // `canUndo`/`canRedo` are state (refreshed by `refreshHistoryState`
  // after every stack mutation), so toolbar buttons always see them
  // fresh without reading refs during render.
  return { drawings, addDrawing, updateDrawing, updateDrawings, removeDrawing, removeDrawings, clearDrawings, recordPrefsChange, undo, redo, canUndo, canRedo };
}
