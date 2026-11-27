import { useCallback, useEffect, useRef, useState } from "react";
import type { DrawingLine } from "../pages/trading/constants";
import { api } from "../services/api";
import {
  canSyncToSupabase,
  dispatchSyncStatus,
  isSupabaseConfigured,
  supabaseDrawings,
} from "../services/supabase";
import { bumpRevision, drawingScope, getWritten, observeRevision, recordWritten } from "../services/revisions";
import { recordConflict } from "../services/persistence";
import { drawingsEqual } from "../lib/drawing-equals.ts";
import { WORKSPACE_FLUSH_EVENT, workspaceScope } from "../services/workspace-scope.ts";

// One reversible mutation for the undo/redo stacks.
type HistoryOp =
  | { kind: "add"; drawing: DrawingLine }
  | { kind: "update"; before: DrawingLine; after: DrawingLine }
  | { kind: "remove"; drawing: DrawingLine }
  | { kind: "clear"; drawings: DrawingLine[] };

const HISTORY_LIMIT = 100;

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
  const report = () => {
    if (workspaceScope() === scope) dispatchSyncStatus("offline", "Drawing change could not be saved to browser storage");
  };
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
 */
function mergeRemoteDrawings(
  local: DrawingLine[],
  remote: Array<{ drawing_id: string; drawing: DrawingLine; revision: number; deleted_at: string | null }>,
  symbol: string,
  timeframe: string,
): { merged: DrawingLine[]; localOnly: DrawingLine[]; conflicts: number } {
  const byId = new Map<string, DrawingLine>();
  for (const d of local) byId.set(d.id, d);
  let conflicts = 0;
  for (const row of remote) {
    const scope = drawingScope(symbol, row.drawing_id);
    observeRevision(scope, row.revision);
    const localDrawing = byId.get(row.drawing_id);
    if (row.deleted_at) {
      if (!localDrawing) continue;
      if (drawingsEqual(localDrawing, row.drawing)) byId.delete(row.drawing_id);
      continue;
    }
    if (!localDrawing) {
      byId.set(row.drawing_id, row.drawing);
      continue;
    }
    if (drawingsEqual(localDrawing, row.drawing)) continue;
    const written = getWritten(scope);
    const localChanged = written ? JSON.stringify(localDrawing) !== written.hash : false;
    const cloudChanged = written ? row.revision > written.revision : true;
    if (localChanged && cloudChanged) {
      recordConflict("drawings", row.drawing_id, localDrawing, row.drawing, written?.revision ?? 0, row.revision, { symbol, timeframe });
      conflicts += 1;
      byId.set(row.drawing_id, row.drawing); // cloud shown, local preserved in the registry
    } else if (cloudChanged) {
      byId.set(row.drawing_id, row.drawing); // only the cloud changed: take it
    }
    // Otherwise only the local side changed: keep the local drawing — it
    // will upload on the next save with a higher revision. (Overwriting
    // it with the older cloud version here would silently revert the edit.)
  }
  const merged = sortByZ([...byId.values()]);
  const localOnly = merged.filter((d) => !remote.some((r) => r.drawing_id === d.id && !r.deleted_at));
  return { merged, localOnly, conflicts };
}

export function useChartDrawings(symbol: string, timeframe: string) {
  // State is tagged with the symbol it belongs to. Switching symbols therefore
  // needs no reset: drawings loaded for the previous symbol simply stop
  // matching and render as empty until the new set arrives. (The old code
  // cleared state from an effect, which cost an extra render and briefly
  // showed the wrong symbol's drawings.)
  const [loaded, setLoaded] = useState<{ symbol: string; list: DrawingLine[] }>({
    symbol,
    list: NO_DRAWINGS,
  });
  // Bumped when the Phase 3 data migration finishes (it writes the merged
  // drawings into the signed-in local key), so the load effect below
  // re-reads and the rescued drawings appear without a symbol switch.
  const [reloadToken, setReloadToken] = useState(0);
  useEffect(() => {
    const onMigrated = () => setReloadToken((t) => t + 1);
    window.addEventListener("nexus-drawings-migrated", onMigrated);
    return () => window.removeEventListener("nexus-drawings-migrated", onMigrated);
  }, []);
  const drawings = loaded.symbol === symbol ? loaded.list : NO_DRAWINGS;
  const setDrawings = useCallback(
    (list: DrawingLine[]) => setLoaded({ symbol, list }),
    [symbol],
  );
  // Mirror of `drawings` so mutators can read current state synchronously
  // (needed to capture `before` snapshots for undo without stale closures).
  // Only ever touched from event handlers and async callbacks, never render.
  const drawingsRef = useRef<DrawingLine[]>([]);
  const undoStackRef = useRef<HistoryOp[]>([]);
  const redoStackRef = useRef<HistoryOp[]>([]);
  // The current timeframe, for the conflict meta only. Kept in a ref so
  // the load effect below does not re-run (and reset undo/redo) when the
  // timeframe changes — the merge does not depend on it.
  const timeframeRef = useRef(timeframe);
  useEffect(() => {
    timeframeRef.current = timeframe;
  }, [timeframe]);
  // Pending Supabase upserts, flushed on a debounce after the last mutation.
  const pendingSupabaseRef = useRef(new Map<string, DrawingLine>());
  const pendingOwnerRef = useRef<string | null>(null);
  const mutationRef = useRef(0);
  const supabaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushSupabase = useCallback(() => {
    if (supabaseTimerRef.current) {
      clearTimeout(supabaseTimerRef.current);
      supabaseTimerRef.current = null;
    }
    const pending = [...pendingSupabaseRef.current.values()];
    pendingSupabaseRef.current.clear();
    if (pending.length === 0) return;
    const scope = workspaceScope();
    if (!scope || pendingOwnerRef.current !== scope) return;
    // Each write carries a revision (optimistic concurrency). The revision
    // is bumped immediately so two concurrent flushes never stamp the
    // same one; the written content is recorded so the load merge can
    // tell a local edit from a cloud edit (conflict detection).
    const rows = pending.map((d) => ({ drawing: d, revision: bumpRevision(drawingScope(symbol, d.id)) }));
    dispatchSyncStatus("saving", `Saving ${pending.length} drawing${pending.length === 1 ? "" : "s"}…`);
    void supabaseDrawings.upsertMany(symbol, timeframe, rows).then((saved) => {
      if (workspaceScope() !== scope) return;
      if (saved) {
        for (const { drawing, revision } of rows) recordWritten(drawingScope(symbol, drawing.id), revision, drawing);
      }
      dispatchSyncStatus(saved ? "supabase" : "offline", saved ? "Saved to Supabase" : "Supabase sync failed for drawings");
    });
  }, [symbol, timeframe]);

  // G4: the unload-flush twin of `flushSupabase`. The async flush awaits
  // `navigator.locks.request` before it persists, and a fast reload can
  // discard the page first — losing a drag that ended right before the
  // reload (verified live). This one enqueues synchronously, so it is
  // back before the page can die; the reloaded page's retry loop drains
  // it. It also records the write (see `mergeRemoteDrawings`): without
  // the record, the reload's load merge would take the older cloud row
  // over the pending local edit. The status is honest — queued locally,
  // not cloud-acked (the drain reports the ack when it lands).
  const flushSupabaseSync = useCallback(() => {
    if (supabaseTimerRef.current) {
      clearTimeout(supabaseTimerRef.current);
      supabaseTimerRef.current = null;
    }
    const pending = [...pendingSupabaseRef.current.values()];
    pendingSupabaseRef.current.clear();
    if (pending.length === 0) return;
    const scope = workspaceScope();
    if (!scope || pendingOwnerRef.current !== scope) return;
    const rows = pending.map((d) => ({ drawing: d, revision: bumpRevision(drawingScope(symbol, d.id)) }));
    const saved = supabaseDrawings.upsertManySync(symbol, timeframe, rows);
    if (saved) {
      for (const { drawing, revision } of rows) recordWritten(drawingScope(symbol, drawing.id), revision, drawing);
    }
    dispatchSyncStatus("offline", saved ? "Queued for Supabase" : "Supabase sync failed for drawings");
  }, [symbol, timeframe]);

  const queueSupabaseUpsert = useCallback(
    (d: DrawingLine) => {
      const owner = workspaceScope();
      if (!owner) return;
      if (pendingOwnerRef.current !== owner) pendingSupabaseRef.current.clear();
      pendingOwnerRef.current = owner;
      pendingSupabaseRef.current.set(d.id, d);
      dispatchSyncStatus("saving", "Saving…");
      if (supabaseTimerRef.current) clearTimeout(supabaseTimerRef.current);
      supabaseTimerRef.current = setTimeout(flushSupabase, SUPABASE_DEBOUNCE_MS);
    },
    [flushSupabase],
  );

  // Flush any pending Supabase write when the symbol changes or on unmount,
  // so a drag that ends right before a switch is not lost. Synchronous:
  // an unmount during navigation has the same discard race as pagehide.
  useEffect(() => () => {
    if (supabaseTimerRef.current) clearTimeout(supabaseTimerRef.current);
    const pending = [...pendingSupabaseRef.current.values()];
    pendingSupabaseRef.current.clear();
    const scope = workspaceScope();
    if (pending.length > 0 && scope && pendingOwnerRef.current === scope) {
      const rows = pending.map((d) => ({ drawing: d, revision: bumpRevision(drawingScope(symbol, d.id)) }));
      if (supabaseDrawings.upsertManySync(symbol, timeframe, rows)) {
        for (const { drawing, revision } of rows) recordWritten(drawingScope(symbol, drawing.id), revision, drawing);
      }
    }
  }, [symbol, timeframe]);

  // G4: a reload does not run React unmount cleanups, so flush a pending
  // debounced drawing write on pagehide/beforeunload too — a drag that
  // ends right before a reload must survive it. The flush is synchronous
  // (see `flushSupabaseSync`): the async flush can be discarded mid-lock.
  useEffect(() => {
    const onPageHide = () => flushSupabaseSync();
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);
    window.addEventListener(WORKSPACE_FLUSH_EVENT, onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);
      window.removeEventListener(WORKSPACE_FLUSH_EVENT, onPageHide);
    };
  }, [flushSupabaseSync]);

  // Drawings load per symbol and are shared across timeframes (TradingView
  // behavior) — switching TF keeps them in place with no refetch.
  //
  // Autosave order: the local store paints instantly (it is the offline
  // fallback), then Supabase — the primary store when a session exists —
  // is loaded and wins for any drawing it holds. Drawings that exist only
  // locally remain on the device until explicitly edited while signed in.
  useEffect(() => {
    let cancelled = false;
    const version = mutationRef.current;
    const scope = workspaceScope();
    void (async () => {
      const local = await api.chartDrawings.list(symbol).catch(() => [] as DrawingLine[]);
      if (cancelled || version !== mutationRef.current || workspaceScope() !== scope) return;
      const sortedLocal = sortByZ(local ?? []);
      drawingsRef.current = sortedLocal;
      undoStackRef.current = [];
      redoStackRef.current = [];
      setLoaded({ symbol, list: sortedLocal });

      const remote = await supabaseDrawings.list(symbol);
      if (cancelled || version !== mutationRef.current || workspaceScope() !== scope) return;
      if (remote === null) {
        dispatchSyncStatus(
          isSupabaseConfigured() ? "offline" : "local",
          isSupabaseConfigured()
            ? "Saved locally — sign in to sync drawings"
            : "Saved locally",
        );
        return;
      }
      const { merged, localOnly, conflicts } = mergeRemoteDrawings(sortedLocal, remote, symbol, timeframeRef.current);
      drawingsRef.current = merged;
      setLoaded({ symbol, list: merged });
      if (conflicts > 0) {
        dispatchSyncStatus("conflict", `${conflicts} drawing${conflicts === 1 ? "" : "s"} conflict${conflicts === 1 ? "" : "s"} — resolve in the sync panel`);
      } else {
        dispatchSyncStatus(localOnly.length ? "local" : "supabase", localOnly.length ? "Local-only drawings preserved; not uploaded automatically" : "Loaded from Supabase");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol, reloadToken]);

  // Remote refresh (Realtime / poll): when a change arrives on another
  // device, re-merge the cloud rows into the current set WITHOUT
  // resetting the undo/redo stacks (the load effect above does that, and
  // wiping undo history on every poll would be a regression). The
  // drawings table is not in the Realtime subscription (it is loaded per
  // symbol), so the poll tick dispatches the same event for it.
  useEffect(() => {
    let active = true;
    const onRemote = (ev: Event) => {
      const detail = (ev as CustomEvent<{ table?: string | null; poll?: boolean }>).detail;
      if (detail?.table !== "drawings" && !detail?.poll) return;
      if (!canSyncToSupabase()) return;
      const scope = workspaceScope();
      const version = mutationRef.current;
      void supabaseDrawings.list(symbol).then((remote) => {
        if (!active || !remote || workspaceScope() !== scope || mutationRef.current !== version) return;
        const { merged, conflicts } = mergeRemoteDrawings(drawingsRef.current, remote, symbol, timeframe);
        if (JSON.stringify(merged) === JSON.stringify(drawingsRef.current)) return;
        drawingsRef.current = merged;
        setLoaded({ symbol, list: merged });
        if (conflicts > 0) {
          dispatchSyncStatus("conflict", `${conflicts} drawing${conflicts === 1 ? "" : "s"} conflict${conflicts === 1 ? "" : "s"} — resolve in the sync panel`);
        }
      });
    };
    window.addEventListener("nexus-sync-remote", onRemote);
    return () => {
      active = false;
      window.removeEventListener("nexus-sync-remote", onRemote);
    };
  }, [symbol, timeframe]);

  // ── Primitive applies (state + ref mirror + server, no history) ──

  const applyAdd = useCallback((d: DrawingLine) => {
    mutationRef.current++;
    drawingsRef.current = sortByZ([...drawingsRef.current, d]);
    setDrawings(drawingsRef.current);
    reportLocalWrite(api.chartDrawings.save(symbol, timeframe, d).then(({ saved }) => saved));
    queueSupabaseUpsert(d);
  }, [setDrawings, symbol, timeframe, queueSupabaseUpsert]);

  // The drawings POST endpoint upserts by drawingId, so edits reuse save().
  const applyUpdate = useCallback((d: DrawingLine) => {
    mutationRef.current++;
    drawingsRef.current = sortByZ(drawingsRef.current.map((x) => (x.id === d.id ? d : x)));
    setDrawings(drawingsRef.current);
    reportLocalWrite(api.chartDrawings.save(symbol, timeframe, d).then(({ saved }) => saved));
    queueSupabaseUpsert(d);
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
    if (scope) {
      dispatchSyncStatus("saving", "Saving…");
      // A tombstone, not a hard delete: the row is upserted with
      // deleted_at set and the revision bumped, so the deletion
      // propagates to other devices and a stale queued save cannot
      // resurrect the drawing.
      void supabaseDrawings.remove(symbol, id, bumpRevision(drawingScope(symbol, id)), removed, timeframe).then((ok) => {
        if (workspaceScope() !== scope) return;
        dispatchSyncStatus(ok ? "supabase" : "offline", ok ? "Saved to Supabase" : "Supabase sync failed for drawings");
      });
    }
  }, [setDrawings, symbol, timeframe]);

  const pushHistory = useCallback((op: HistoryOp) => {
    undoStackRef.current.push(op);
    if (undoStackRef.current.length > HISTORY_LIMIT) undoStackRef.current.shift();
    redoStackRef.current = [];
  }, []);

  // ── Public mutators (record history) ──

  const addDrawing = useCallback(
    (d: DrawingLine) => {
      pushHistory({ kind: "add", drawing: d });
      applyAdd(d);
    },
    [pushHistory, applyAdd],
  );

  const updateDrawing = useCallback(
    (d: DrawingLine) => {
      const before = drawingsRef.current.find((x) => x.id === d.id);
      if (before) pushHistory({ kind: "update", before, after: d });
      applyUpdate(d);
    },
    [pushHistory, applyUpdate],
  );

  const removeDrawing = useCallback(
    (id: string) => {
      const drawing = drawingsRef.current.find((x) => x.id === id);
      if (drawing) pushHistory({ kind: "remove", drawing });
      applyRemove(id);
    },
    [pushHistory, applyRemove],
  );

  const clearDrawings = useCallback(() => {
    mutationRef.current++;
    pendingSupabaseRef.current.clear();
    const cleared = drawingsRef.current;
    if (cleared.length > 0) {
      pushHistory({ kind: "clear", drawings: cleared });
    }
    drawingsRef.current = [];
    setDrawings([]);
    reportLocalWrite(api.chartDrawings.clear(symbol).then(({ cleared }) => cleared));
    const scope = workspaceScope();
    if (scope) {
      // Tombstone every drawing (one batch), each with a bumped revision,
      // so the deletion propagates instead of resurrecting on another
      // device. The drawings are captured before the clear above.
      const rows = cleared.map((d) => ({ drawing: d, revision: bumpRevision(drawingScope(symbol, d.id)) }));
      void supabaseDrawings.clear(symbol, rows, timeframe).then((ok) => {
        if (workspaceScope() !== scope) return;
        dispatchSyncStatus(ok ? "supabase" : "offline", ok ? "Saved to Supabase" : "Supabase sync failed for drawings");
      });
    }
  }, [pushHistory, setDrawings, symbol, timeframe]);

  // ── Undo / redo ──

  const revertOp = useCallback(
    (op: HistoryOp) => {
      if (op.kind === "add") applyRemove(op.drawing.id);
      else if (op.kind === "update") applyUpdate(op.before);
      else if (op.kind === "remove") applyAdd(op.drawing);
      else for (const d of op.drawings) applyAdd(d);
    },
    [applyAdd, applyUpdate, applyRemove],
  );

  const replayOp = useCallback(
    (op: HistoryOp) => {
      if (op.kind === "add") applyAdd(op.drawing);
      else if (op.kind === "update") applyUpdate(op.after);
      else if (op.kind === "remove") applyRemove(op.drawing.id);
      else for (const d of op.drawings) applyRemove(d.id);
    },
    [applyAdd, applyUpdate, applyRemove],
  );

  const undo = useCallback(() => {
    const op = undoStackRef.current.pop();
    if (!op) return;
    revertOp(op);
    redoStackRef.current.push(op);
  }, [revertOp]);

  const redo = useCallback(() => {
    const op = redoStackRef.current.pop();
    if (!op) return;
    replayOp(op);
    undoStackRef.current.push(op);
  }, [replayOp]);

  return { drawings, addDrawing, updateDrawing, removeDrawing, clearDrawings, undo, redo };
}
