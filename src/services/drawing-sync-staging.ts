import { drawingBatches } from "../lib/drawing-batches.ts";
import { markWorkspaceDirty, registerWorkspaceFlush } from "../lib/workspace-flush.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { nextRevisions, drawingScope } from "./revisions.ts";
import { dispatchSyncStatus, supabaseDrawings } from "./supabase.ts";
import { workspaceDrawingKey, workspaceScope } from "./workspace-scope.ts";

interface StagedDrawing {
  drawing: DrawingLine;
  timeframe: string;
  deleted: boolean;
  state: "committing" | "committed" | "failed";
  commit: Promise<boolean>;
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
): void {
  if (!drawings.length) return;
  const scope = workspaceScope();
  const key = workspaceDrawingKey(symbol, scope);
  const batch = batches.get(key) ?? { scope, symbol, edits: new Map<string, StagedDrawing>() };
  batches.set(key, batch);
  const commit = result.catch(() => false);
  const edits = drawings.map((drawing): StagedDrawing => ({ drawing, timeframe, deleted, state: "committing", commit }));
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
        const revisions = nextRevisions(items.map(({ drawing }) => drawingScope(batch.symbol, drawing.id)));
        const rows = items.map((item) => ({ ...item, revision: revisions[drawingScope(batch.symbol, item.drawing.id)]! }));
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
