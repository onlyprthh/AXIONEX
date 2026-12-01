import { drawingBatches } from "../lib/drawing-batches.ts";
import { markWorkspaceDirty, registerWorkspaceFlush } from "../lib/workspace-flush.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { atomicDrawingsEnabled, dispatchSyncStatus, getStoredSupabaseUserId, queueAtomicMutationsSync, supabaseDrawings, type AtomicMutation } from "./supabase.ts";
import { drawingsEqual } from "../lib/drawing-equals.ts";
import { uid } from "../lib/uid.ts";
import { workspaceDrawingKey, workspaceScope } from "./workspace-scope.ts";

export interface ObservedDrawingBase {
  revision: number;
  drawing: DrawingLine | null;
}
/**
 * Capture from the actually rendered drawing, never a later global revision.
 *
 * `next` is the drawing being written (an upsert). A restore re-adds a
 * drawing that is absent locally (`before === null`) — when the drawing
 * it re-adds is exactly the observed row, it descends from that row and
 * the observed revision is its base. Without this, a restore staged
 * before any pull refreshed the observed base (e.g. an undo pressed
 * right after the delete was acked) computed `null` here, the flush
 * skipped it forever, and the sync chip sat on "Needs attention" with
 * the drawing stranded local-only.
 */
export function drawingEditBase(before: DrawingLine | null, observed: ObservedDrawingBase | undefined, next?: DrawingLine | null): number | null {
  if (!observed) return before === null ? 0 : null;
  if (!Number.isSafeInteger(observed.revision) || observed.revision <= 0) return null;
  if (before === null) {
    if (observed.drawing === null) return observed.revision;
    if (next && drawingsEqual(next, observed.drawing)) return observed.revision;
    return null;
  }
  return observed.drawing && drawingsEqual(before, observed.drawing) ? observed.revision : null;
}
interface StagedDrawing {
  drawing: DrawingLine;
  timeframe: string;
  deleted: boolean;
  state: "committing" | "committed" | "failed";
  commit: Promise<boolean>;
  expectedRevision?: number | null;
  operationId?: string;
  atomicRow?: Readonly<Record<string, unknown>>;
}

interface DrawingBatch {
  scope: string | null;
  symbol: string;
  edits: Map<string, StagedDrawing>;
}

const batches = new Map<string, DrawingBatch>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleDrawingFlush(delay: number): void {
  if (flushTimer !== undefined) return;
  flushTimer = setTimeout(() => {
    flushTimer = undefined;
    flushDrawingWrites();
  }, delay);
}

const emptyEdits: ReadonlyMap<string, StagedDrawing> = new Map();

export function getStagedDrawings(symbol: string): ReadonlyMap<string, unknown> {
  return batches.get(workspaceDrawingKey(symbol))?.edits ?? emptyEdits;
}

export function hasFailedDrawingWrite(): boolean {
  const scope = workspaceScope();
  return [...batches.values()].some((batch) => batch.scope === scope &&
    [...batch.edits.values()].some((edit) => edit.state === "failed"));
}

/** Retain completed gestures by workspace and symbol until both local steps succeed. */
export function stageDrawingWrite(
  symbol: string, timeframe: string, drawings: DrawingLine[], deleted: boolean, result: Promise<boolean>,
  origins?: ReadonlyMap<string, { before: DrawingLine | null; observed?: ObservedDrawingBase }>,
): void {
  if (!drawings.length) return;
  const scope = workspaceScope();
  const key = workspaceDrawingKey(symbol, scope);
  const batch = batches.get(key) ?? { scope, symbol, edits: new Map<string, StagedDrawing>() };
  batches.set(key, batch);
  const commit = result.catch(() => false);
  const atomic = !!scope && atomicDrawingsEnabled();
  const user = getStoredSupabaseUserId();
  const at = new Date().toISOString();
  const operationId = atomic ? uid() : undefined;
  const edits = drawings.map((drawing): StagedDrawing => {
    const edit: StagedDrawing = { drawing, timeframe, deleted, state: "committing", commit };
    if (!atomic) return edit;
    const origin = origins?.get(drawing.id);
    const previous = batch.edits.get(drawing.id);
    // A not-yet-queued gesture can be coalesced only if the actual edited
    // content descends from it. A later global revision is never a base.
    const followsPrevious = previous && origin &&
      (previous.deleted ? origin.before === null : !!origin.before && drawingsEqual(previous.drawing, origin.before));
    edit.expectedRevision = followsPrevious ? previous.expectedRevision ?? null
      : origin ? drawingEditBase(origin.before, origin.observed, drawing) : null;
    edit.operationId = operationId;
    edit.atomicRow = JSON.parse(JSON.stringify({user_id:user,symbol,timeframe,drawing_id:drawing.id,
      drawing,deleted_at:deleted?at:null,updated_at:at})) as Record<string,unknown>;
    return edit;
  });
  if (atomic && operationId) {
    const replaced = new Set(edits.map(edit=>batch.edits.get(edit.drawing.id)?.operationId).filter(id=>id!==undefined));
    for (const edit of batch.edits.values()) {
      if (edit.operationId && replaced.has(edit.operationId)) edit.operationId=operationId;
    }
  }
  for (const edit of edits) batch.edits.set(edit.drawing.id, edit);
  markWorkspaceDirty();
  if (scope) dispatchSyncStatus("saving", "Committing drawings to browser storage…");
  void commit.then((saved) => {
    for (const edit of edits) {
      if (batch.edits.get(edit.drawing.id) !== edit) continue;
      edit.state = saved ? "committed" : "failed";
      if (saved && scope === null) batch.edits.delete(edit.drawing.id);
    }
    if (!batch.edits.size) batches.delete(key);
    if (workspaceScope() !== scope) return;
    if (!saved) dispatchSyncStatus("offline", "Drawing change could not be saved to browser storage");
    else if (scope) scheduleDrawingFlush(350);
  });
}

export function flushDrawingWrites(): boolean {
  const scope = workspaceScope();
  let complete = true;
  for (const [key, batch] of batches) {
    if (batch.scope !== scope) continue;
    if (scope && atomicDrawingsEnabled()) {
      const atomicGroups = new Map<string, StagedDrawing[]>();
      for (const edit of batch.edits.values()) {
        if (!edit.operationId) { complete=false; continue; }
        const group=atomicGroups.get(edit.operationId)??[];
        group.push(edit); atomicGroups.set(edit.operationId,group);
      }
      for (const [operationId, edits] of atomicGroups) {
        if (edits.some(edit=>edit.state!=="committed" || edit.expectedRevision==null || !edit.atomicRow)) {
          complete=false;
          if(edits.some(edit=>edit.expectedRevision==null)) dispatchSyncStatus("attention","Drawing edit has no verified origin; local changes retained.");
          continue;
        }
        const operations: AtomicMutation[]=edits.map(edit=>({table:"drawings",expected_revision:edit.expectedRevision!,row:edit.atomicRow!}));
        if (!queueAtomicMutationsSync(operationId,operations)) {
          complete=false; scheduleDrawingFlush(2000); continue;
        }
        for(const edit of edits)if(batch.edits.get(edit.drawing.id)===edit)batch.edits.delete(edit.drawing.id);
      }
      if(!batch.edits.size)batches.delete(key);
      continue;
    }
    const groups = new Map<string, StagedDrawing[]>();
    for (const edit of batch.edits.values()) {
      if (edit.state !== "committed") { complete = false; continue; }
      if (!scope) continue;
      const group = groups.get(edit.timeframe) ?? [];
      group.push(edit);
      groups.set(edit.timeframe, group);
    }
    delivery:
    for (const [timeframe, edits] of groups) {
      for (const items of drawingBatches(edits.map(({ drawing, deleted }) => ({ drawing, deleted })))) {
        // Sync v2: no client revision — the server assigns it; the op's
        // base comes from the per-scope baseline at enqueue time.
        const rows = items;
        if (!supabaseDrawings.upsertManySync(batch.symbol, timeframe, rows)) {
          dispatchSyncStatus("offline", "Drawings saved locally — queued batch could not be stored; will retry");
          scheduleDrawingFlush(2_000);
          complete = false;
          // Keep ordering within a symbol. Other symbols may still fit.
          break delivery;
        }
        for (const { drawing } of rows) batch.edits.delete(drawing.id);
      }
    }
    if (!batch.edits.size) batches.delete(key);
  }
  return complete;
}

export async function waitForDrawingCommits(symbol?: string): Promise<void> {
  const scope = workspaceScope();
  const commits = new Set<Promise<boolean>>();
  for (const batch of batches.values()) {
    if (batch.scope !== scope || (symbol !== undefined && batch.symbol !== symbol)) continue;
    for (const edit of batch.edits.values()) {
      if (edit.state === "committing") commits.add(edit.commit);
    }
  }
  await Promise.all(commits);
}

registerWorkspaceFlush(async () => {
  const scope = workspaceScope();
  await waitForDrawingCommits();
  return workspaceScope() === scope && flushDrawingWrites();
});
