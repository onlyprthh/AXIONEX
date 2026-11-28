import { useCallback, useEffect, useRef, useState } from "react";
import type { DrawingLine } from "../pages/trading/constants";
import { api } from "../services/api";
import {
  canSyncToSupabase,
  dispatchSyncStatus,
  isSupabaseConfigured,
  getSupabaseUserId,
  supabaseDrawings,
} from "../services/supabase";
import { bumpRevision, drawingScope, getPending, getWritten, observeRevision, recordPending } from "../services/revisions";
import { getConflicts, recordConflict, SYNC_RESOLVED_EVENT } from "../services/persistence";
import { drawingsEqual } from "../lib/drawing-equals.ts";

// One reversible mutation for the undo/redo stacks.
type HistoryOp =
  | { kind: "add"; drawing: DrawingLine }
  | { kind: "update"; before: DrawingLine; after: DrawingLine }
  | { kind: "updateMany"; before: DrawingLine[]; after: DrawingLine[] }
  | { kind: "remove"; drawing: DrawingLine }
  | { kind: "clear"; drawings: DrawingLine[] };

const HISTORY_LIMIT = 100;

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
    const baseline = getPending(scope) ?? getWritten(scope);
    const localChanged = baseline ? JSON.stringify(localDrawing) !== baseline.hash : !drawingsEqual(localDrawing, row.drawing);
    const cloudChanged = baseline ? row.revision > baseline.revision : true;
    if (localChanged && cloudChanged) {
      recordConflict("drawings", row.drawing_id, localDrawing, row.drawing, baseline?.revision ?? 0, row.revision, { symbol, timeframe });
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
  // L9: the local store key is owner-scoped — snapshot the owner at mount
  // so a sign-out mid-session cannot silently redirect later saves to the
  // anonymous key. The migration re-snapshots it (it just wrote the
  // merged set under the new owner).
  const ownerRef = useRef<string | null>(getSupabaseUserId());
  useEffect(() => {
    const onMigrated = () => {
      ownerRef.current = getSupabaseUserId();
      setReloadToken((t) => t + 1);
    };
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
  // M1: one undo/redo stack per symbol — switching symbols used to wipe
  // both stacks, so coming back lost the whole history for the first
  // symbol. The live refs always point at the current symbol's stacks.
  const stacksBySymbolRef = useRef(new Map<string, { undo: HistoryOp[]; redo: HistoryOp[] }>());
  const currentSymbolRef = useRef(symbol);
  const undoStackRef = useRef<HistoryOp[]>([]);
  const redoStackRef = useRef<HistoryOp[]>([]);
  /** Epoch ms of the last `pushHistory` call (coalescing windows). */
  const lastPushRef = useRef<number | null>(null);
  // L8: a local mutation is waiting in the fire-and-forget save queue.
  const localDirtyRef = useRef(false);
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
    if (!canSyncToSupabase() || pendingOwnerRef.current !== getSupabaseUserId()) return;
    // Each write carries a revision (optimistic concurrency). The revision
    // is bumped immediately so two concurrent flushes never stamp the
    // same one; the last-written baseline is recorded by the DRAIN when
    // the database acks (see `recordDbAck` in supabase.ts) — never here,
    // where `saved` only says the queue drained and a write that later
    // dead-letters would still count as "written" (M6-sync).
    const rows = pending.map((d) => ({ drawing: d, revision: bumpRevision(drawingScope(symbol, d.id)) }));
    dispatchSyncStatus("saving", `Saving ${pending.length} drawing${pending.length === 1 ? "" : "s"}…`);
    void supabaseDrawings.upsertMany(symbol, timeframe, rows).then((saved) => {
      dispatchSyncStatus(saved ? "supabase" : "offline", saved ? "Saved to Supabase" : "Saved locally — Supabase sync failed");
    });
  }, [symbol, timeframe]);

  // L8: the local store is the offline fallback — make sure a mutation
  // that is still in the fire-and-forget save queue is queued for the
  // local store before the page dies. The store driver is synchronous
  // localStorage behind async wrappers, so this chain is microtasks only
  // and drains before unload; the Supabase outbox is the durable fallback
  // if a custom async driver is ever plugged in. Skipped while a drawing
  // conflict is unresolved: the merged in-memory state shows the cloud
  // version, and writing it here would clobber the preserved local
  // version in the local store.
  const flushLocalSync = useCallback(() => {
    if (!localDirtyRef.current) return;
    localDirtyRef.current = false;
    if (getConflicts().some((c) => c.table === "drawings")) return;
    void api.chartDrawings.replaceAll(symbol, [...drawingsRef.current], ownerRef.current).catch(() => {});
  }, [symbol]);

  // G4: the unload-flush twin of `flushSupabase`. The async flush awaits
  // `navigator.locks.request` before it persists, and a fast reload can
  // discard the page first — losing a drag that ended right before the
  // reload (verified live). This one enqueues synchronously, so it is
  // back before the page can die; the reloaded page's retry loop drains
  // it. It records a PENDING baseline (not a written one — M6-sync): the
  // merge treats the scope as locally-changed until the drain acks it.
  // The status is honest — queued locally, not cloud-acked (the drain
  // reports the ack when it lands).
  const flushSupabaseSync = useCallback(() => {
    flushLocalSync();
    if (supabaseTimerRef.current) {
      clearTimeout(supabaseTimerRef.current);
      supabaseTimerRef.current = null;
    }
    const pending = [...pendingSupabaseRef.current.values()];
    pendingSupabaseRef.current.clear();
    if (pending.length === 0) return;
    if (!canSyncToSupabase() || pendingOwnerRef.current !== getSupabaseUserId()) return;
    const rows = pending.map((d) => ({ drawing: d, revision: bumpRevision(drawingScope(symbol, d.id)) }));
    const saved = supabaseDrawings.upsertManySync(symbol, timeframe, rows);
    if (saved) {
      for (const { drawing, revision } of rows) recordPending(drawingScope(symbol, drawing.id), revision, drawing);
    }
    dispatchSyncStatus("offline", saved ? "Saved locally — syncs on next load" : "Saved locally — Supabase sync failed");
  }, [symbol, timeframe, flushLocalSync]);

  const queueSupabaseUpsert = useCallback(
    (d: DrawingLine) => {
      if (!canSyncToSupabase()) return;
      const owner = getSupabaseUserId();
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
    flushLocalSync();
    const pending = [...pendingSupabaseRef.current.values()];
    pendingSupabaseRef.current.clear();
    if (pending.length > 0 && canSyncToSupabase() && pendingOwnerRef.current === getSupabaseUserId()) {
      const rows = pending.map((d) => ({ drawing: d, revision: bumpRevision(drawingScope(symbol, d.id)) }));
      if (supabaseDrawings.upsertManySync(symbol, timeframe, rows)) {
        for (const { drawing, revision } of rows) recordPending(drawingScope(symbol, drawing.id), revision, drawing);
      }
    }
  }, [symbol, timeframe, flushLocalSync]);

  // G4: a reload does not run React unmount cleanups, so flush a pending
  // debounced drawing write on pagehide/beforeunload too — a drag that
  // ends right before a reload must survive it. The flush is synchronous
  // (see `flushSupabaseSync`): the async flush can be discarded mid-lock.
  useEffect(() => {
    const onPageHide = () => flushSupabaseSync();
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);
    };
  }, [flushSupabaseSync]);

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
      currentSymbolRef.current = symbol;
    }
    let cancelled = false;
    const version = mutationRef.current;
    const owner = getSupabaseUserId();
    void (async () => {
      const local = await api.chartDrawings.list(symbol, ownerRef.current).catch(() => [] as DrawingLine[]);
      if (cancelled || version !== mutationRef.current) return;
      const sortedLocal = sortByZ(local ?? []);
      drawingsRef.current = sortedLocal;
      setLoaded({ symbol, list: sortedLocal });

      const remote = await supabaseDrawings.list(symbol);
      if (cancelled || version !== mutationRef.current || owner !== getSupabaseUserId()) return;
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
    const onRemote = (ev: Event) => {
      const detail = (ev as CustomEvent<{ table?: string | null; poll?: boolean }>).detail;
      if (detail?.table !== "drawings" && !detail?.poll) return;
      if (!canSyncToSupabase()) return;
      void supabaseDrawings.list(symbol).then((remote) => {
        if (!remote) return;
        const before = drawingsRef.current;
        const { merged, conflicts } = mergeRemoteDrawings(before, remote, symbol, timeframe);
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
        drawingsRef.current = merged;
        setLoaded({ symbol, list: merged });
        if (conflicts > 0) {
          dispatchSyncStatus("conflict", `${conflicts} drawing${conflicts === 1 ? "" : "s"} conflict${conflicts === 1 ? "" : "s"} — resolve in the sync panel`);
        }
      });
    };
    window.addEventListener("nexus-sync-remote", onRemote);
    return () => window.removeEventListener("nexus-sync-remote", onRemote);
  }, [symbol, timeframe, invalidateHistoryForIds]);

  // L7: a "Keep mine" conflict resolution re-saved the preserved local
  // version to the cloud — show it instead of leaving the cloud version
  // on screen until the next reload.
  useEffect(() => {
    const onResolved = (ev: Event) => {
      const detail = (ev as CustomEvent<{ table?: string; local?: unknown; meta?: { symbol?: unknown } }>).detail;
      if (detail?.table !== "drawings") return;
      if (typeof detail.meta?.symbol !== "string" || detail.meta.symbol !== symbol) return;
      const drawing = detail.local as DrawingLine | undefined;
      if (!drawing || typeof drawing !== "object" || typeof drawing.id !== "string") return;
      if (!drawingsRef.current.some((d) => d.id === drawing.id)) return;
      drawingsRef.current = sortByZ(drawingsRef.current.map((x) => (x.id === drawing.id ? drawing : x)));
      setLoaded({ symbol, list: drawingsRef.current });
    };
    window.addEventListener(SYNC_RESOLVED_EVENT, onResolved);
    return () => window.removeEventListener(SYNC_RESOLVED_EVENT, onResolved);
  }, [symbol]);

  // ── Primitive applies (state + ref mirror + server, no history) ──

  const applyAdd = useCallback((d: DrawingLine) => {
    mutationRef.current++;
    localDirtyRef.current = true;
    drawingsRef.current = sortByZ([...drawingsRef.current, d]);
    setDrawings(drawingsRef.current);
    api.chartDrawings.save(symbol, timeframe, d, ownerRef.current).catch(() => {});
    queueSupabaseUpsert(d);
  }, [setDrawings, symbol, timeframe, queueSupabaseUpsert]);

  // The drawings POST endpoint upserts by drawingId, so edits reuse save().
  const applyUpdate = useCallback((d: DrawingLine) => {
    mutationRef.current++;
    localDirtyRef.current = true;
    drawingsRef.current = sortByZ(drawingsRef.current.map((x) => (x.id === d.id ? d : x)));
    setDrawings(drawingsRef.current);
    api.chartDrawings.save(symbol, timeframe, d, ownerRef.current).catch(() => {});
    queueSupabaseUpsert(d);
  }, [setDrawings, symbol, timeframe, queueSupabaseUpsert]);

  /** M4: apply several updates in one state pass (one batched history op). */
  const applyUpdateMany = useCallback((ds: DrawingLine[]) => {
    const present = ds.filter((d) => drawingsRef.current.some((x) => x.id === d.id));
    if (present.length === 0) return;
    mutationRef.current++;
    localDirtyRef.current = true;
    const byId = new Map(present.map((d) => [d.id, d]));
    drawingsRef.current = sortByZ(drawingsRef.current.map((x) => byId.get(x.id) ?? x));
    setDrawings(drawingsRef.current);
    for (const d of present) {
      api.chartDrawings.save(symbol, timeframe, d, ownerRef.current).catch(() => {});
      queueSupabaseUpsert(d);
    }
  }, [setDrawings, symbol, timeframe, queueSupabaseUpsert]);

  const applyRemove = useCallback((id: string) => {
    mutationRef.current++;
    localDirtyRef.current = true;
    // A queued drag-save must not recreate a deleted drawing.
    pendingSupabaseRef.current.delete(id);
    const removed = drawingsRef.current.find((x) => x.id === id);
    drawingsRef.current = drawingsRef.current.filter((x) => x.id !== id);
    setDrawings(drawingsRef.current);
    api.chartDrawings.remove(id, symbol, ownerRef.current).catch(() => {});
    if (canSyncToSupabase()) {
      dispatchSyncStatus("saving", "Saving…");
      // A tombstone, not a hard delete: the row is upserted with
      // deleted_at set and the revision bumped, so the deletion
      // propagates to other devices and a stale queued save cannot
      // resurrect the drawing.
      void supabaseDrawings.remove(symbol, id, bumpRevision(drawingScope(symbol, id)), removed, timeframe).then((ok) => {
        dispatchSyncStatus(ok ? "supabase" : "offline", ok ? "Saved to Supabase" : "Saved locally — Supabase sync failed");
      });
    }
  }, [setDrawings, symbol, timeframe]);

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
          redoStackRef.current = [];
          lastPushRef.current = now;
          return;
        }
        if (prev.kind === "update" && prev.after.id !== op.after.id) {
          stack[stack.length - 1] = { kind: "updateMany", before: [prev.before, op.before], after: [prev.after, op.after] };
          redoStackRef.current = [];
          lastPushRef.current = now;
          return;
        }
      }
    }
    stack.push(op);
    if (stack.length > HISTORY_LIMIT) stack.shift();
    redoStackRef.current = [];
    lastPushRef.current = now;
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
      // M3: a no-op update (Ok with no changes, a same-value click)
      // records no history and writes nothing.
      if (before && drawingsEqual(before, d)) return;
      if (before) pushHistory({ kind: "update", before, after: d });
      applyUpdate(d);
    },
    [pushHistory, applyUpdate],
  );

  /** M4: one undo step for a multi-drawing update (multi-select drag, nudge). */
  const updateDrawings = useCallback(
    (ds: DrawingLine[]) => {
      const befores: DrawingLine[] = [];
      const afters: DrawingLine[] = [];
      for (const d of ds) {
        const before = drawingsRef.current.find((x) => x.id === d.id);
        if (before && !drawingsEqual(before, d)) {
          befores.push(before);
          afters.push(d);
        }
      }
      if (afters.length === 0) return;
      pushHistory({ kind: "updateMany", before: befores, after: afters });
      applyUpdateMany(afters);
    },
    [pushHistory, applyUpdateMany],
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
    localDirtyRef.current = true;
    pendingSupabaseRef.current.clear();
    const cleared = drawingsRef.current;
    if (cleared.length > 0) {
      pushHistory({ kind: "clear", drawings: cleared });
    }
    drawingsRef.current = [];
    setDrawings([]);
    api.chartDrawings.clear(symbol, ownerRef.current).catch(() => {});
    if (canSyncToSupabase()) {
      // Tombstone every drawing (one batch), each with a bumped revision,
      // so the deletion propagates instead of resurrecting on another
      // device. The drawings are captured before the clear above.
      const rows = cleared.map((d) => ({ drawing: d, revision: bumpRevision(drawingScope(symbol, d.id)) }));
      void supabaseDrawings.clear(symbol, rows, timeframe).then((ok) => {
        dispatchSyncStatus(ok ? "supabase" : "offline", ok ? "Saved to Supabase" : "Saved locally — Supabase sync failed");
      });
    }
  }, [pushHistory, setDrawings, symbol, timeframe]);

  // ── Undo / redo ──

  const revertOp = useCallback(
    (op: HistoryOp) => {
      if (op.kind === "add") applyRemove(op.drawing.id);
      else if (op.kind === "update") applyUpdate(op.before);
      else if (op.kind === "updateMany") applyUpdateMany(op.before);
      else if (op.kind === "remove") applyAdd(op.drawing);
      else for (const d of op.drawings) applyAdd(d);
    },
    [applyAdd, applyUpdate, applyUpdateMany, applyRemove],
  );

  const replayOp = useCallback(
    (op: HistoryOp) => {
      if (op.kind === "add") applyAdd(op.drawing);
      else if (op.kind === "update") applyUpdate(op.after);
      else if (op.kind === "updateMany") applyUpdateMany(op.after);
      else if (op.kind === "remove") applyRemove(op.drawing.id);
      else for (const d of op.drawings) applyRemove(d.id);
    },
    [applyAdd, applyUpdate, applyUpdateMany, applyRemove],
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

  return { drawings, addDrawing, updateDrawing, updateDrawings, removeDrawing, clearDrawings, undo, redo };
}
