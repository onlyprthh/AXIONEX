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

// One reversible mutation for the undo/redo stacks.
type HistoryOp =
  | { kind: "add"; drawing: DrawingLine }
  | { kind: "update"; before: DrawingLine; after: DrawingLine }
  | { kind: "remove"; drawing: DrawingLine }
  | { kind: "clear"; drawings: DrawingLine[] };

const HISTORY_LIMIT = 100;

/** Debounce for Supabase drawing writes: drags fire many updates per second. */
const SUPABASE_DEBOUNCE_MS = 800;

// Render order: lower zIndex first (drawn underneath). Stable for ties, so
// drawings without an explicit zIndex keep creation order.
function sortByZ(list: DrawingLine[]): DrawingLine[] {
  return [...list].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
}

const NO_DRAWINGS: DrawingLine[] = [];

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
    dispatchSyncStatus("saving", `Saving ${pending.length} drawing${pending.length === 1 ? "" : "s"}…`);
    void Promise.all(pending.map((d) => supabaseDrawings.upsert(symbol, timeframe, d))).then((results) => {
      dispatchSyncStatus(
        results.every(Boolean) ? "supabase" : "offline",
        results.every(Boolean) ? "Saved to Supabase" : "Saved locally — Supabase sync failed",
      );
    });
  }, [symbol, timeframe]);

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
  // so a drag that ends right before a switch is not lost.
  useEffect(() => () => {
    if (supabaseTimerRef.current) clearTimeout(supabaseTimerRef.current);
    const pending = [...pendingSupabaseRef.current.values()];
    pendingSupabaseRef.current.clear();
    if (pending.length > 0 && canSyncToSupabase() && pendingOwnerRef.current === getSupabaseUserId()) {
      void Promise.all(pending.map((d) => supabaseDrawings.upsert(symbol, timeframe, d))).catch(() => {});
    }
  }, [symbol, timeframe]);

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
    const owner = getSupabaseUserId();
    void (async () => {
      const local = await api.chartDrawings.list(symbol).catch(() => [] as DrawingLine[]);
      if (cancelled || version !== mutationRef.current) return;
      const sortedLocal = sortByZ(local ?? []);
      drawingsRef.current = sortedLocal;
      undoStackRef.current = [];
      redoStackRef.current = [];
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
      const remoteIds = new Set(remote.map((d) => d.id));
      const localOnly = sortedLocal.filter((d) => !remoteIds.has(d.id));
      // Do not silently upload device-local data into whichever account
      // happens to sign in, or resurrect a deletion made on another device.
      const merged = sortByZ([...remote, ...localOnly]);
      drawingsRef.current = merged;
      setLoaded({ symbol, list: merged });
      dispatchSyncStatus(localOnly.length ? "local" : "supabase", localOnly.length ? "Local-only drawings preserved; not uploaded automatically" : "Loaded from Supabase");
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol, timeframe]);

  // ── Primitive applies (state + ref mirror + server, no history) ──

  const applyAdd = useCallback((d: DrawingLine) => {
    mutationRef.current++;
    drawingsRef.current = sortByZ([...drawingsRef.current, d]);
    setDrawings(drawingsRef.current);
    api.chartDrawings.save(symbol, timeframe, d).catch(() => {});
    queueSupabaseUpsert(d);
  }, [setDrawings, symbol, timeframe, queueSupabaseUpsert]);

  // The drawings POST endpoint upserts by drawingId, so edits reuse save().
  const applyUpdate = useCallback((d: DrawingLine) => {
    mutationRef.current++;
    drawingsRef.current = sortByZ(drawingsRef.current.map((x) => (x.id === d.id ? d : x)));
    setDrawings(drawingsRef.current);
    api.chartDrawings.save(symbol, timeframe, d).catch(() => {});
    queueSupabaseUpsert(d);
  }, [setDrawings, symbol, timeframe, queueSupabaseUpsert]);

  const applyRemove = useCallback((id: string) => {
    mutationRef.current++;
    // A queued drag-save must not recreate a deleted drawing.
    pendingSupabaseRef.current.delete(id);
    drawingsRef.current = drawingsRef.current.filter((x) => x.id !== id);
    setDrawings(drawingsRef.current);
    api.chartDrawings.remove(id, symbol).catch(() => {});
    if (canSyncToSupabase()) {
      dispatchSyncStatus("saving", "Saving…");
      void supabaseDrawings.remove(symbol, id).then((ok) => {
        dispatchSyncStatus(ok ? "supabase" : "offline", ok ? "Saved to Supabase" : "Saved locally — Supabase sync failed");
      });
    }
  }, [setDrawings, symbol]);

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
    if (drawingsRef.current.length > 0) {
      pushHistory({ kind: "clear", drawings: drawingsRef.current });
    }
    drawingsRef.current = [];
    setDrawings([]);
    api.chartDrawings.clear(symbol).catch(() => {});
    if (canSyncToSupabase()) {
      void supabaseDrawings.clear(symbol).then((ok) => {
        dispatchSyncStatus(ok ? "supabase" : "offline", ok ? "Saved to Supabase" : "Saved locally — Supabase sync failed");
      });
    }
  }, [pushHistory, setDrawings, symbol]);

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
