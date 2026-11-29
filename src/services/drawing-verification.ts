import { drawingsEqual } from "../lib/drawing-equals.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { api } from "./api.ts";
import { drawingScope, getDrawingWrittenSnapshot, type WrittenState } from "./revisions.ts";
import { supabaseDrawings, type SupabaseDrawingRow } from "./supabase.ts";
import { workspaceScope } from "./workspace-scope.ts";

export interface DrawingVerification {
  matched: number;
  missing: string[];
  cloudOnly: string[];
  contentMismatches: string[];
  revisionMismatches: string[];
  deletedRemotely: string[];
  chartMismatches: string[];
  localCount: number;
  cloudCount: number;
}

export function compareDrawingCopies(
  symbol: string,
  chart: DrawingLine[],
  stored: DrawingLine[],
  remote: SupabaseDrawingRow[],
  baseline: Readonly<Record<string, WrittenState>>,
): DrawingVerification {
  const chartById = new Map(chart.map((drawing) => [drawing.id, drawing]));
  const localById = new Map(stored.map((drawing) => [drawing.id, drawing]));
  const remoteById = new Map(remote.map((row) => [row.drawing_id, row]));
  if (chartById.size !== chart.length || localById.size !== stored.length || remoteById.size !== remote.length) {
    throw new Error("Duplicate drawing identities were found");
  }

  const active = remote.filter((row) => row.deleted_at === null);
  const result: DrawingVerification = {
    matched: 0, missing: [], cloudOnly: active.filter((row) => !localById.has(row.drawing_id)).map((row) => row.drawing_id),
    contentMismatches: [], revisionMismatches: [], deletedRemotely: [], chartMismatches: [],
    localCount: stored.length, cloudCount: active.length,
  };
  for (const drawing of chart) {
    const local = localById.get(drawing.id);
    if (!local || !drawingsEqual(local, drawing)) result.chartMismatches.push(drawing.id);
  }
  for (const [id, drawing] of localById) {
    if (!chartById.has(id)) result.chartMismatches.push(id);
    const cloud = remoteById.get(id);
    if (!cloud) { result.missing.push(id); continue; }
    if (cloud.deleted_at !== null) { result.deletedRemotely.push(id); continue; }
    const sameContent = drawingsEqual(drawing, cloud.drawing);
    const revision = baseline[drawingScope(symbol, id)]?.revision;
    const matchingRevision = revision === undefined || cloud.revision === revision;
    if (!sameContent) result.contentMismatches.push(id);
    if (!matchingRevision) result.revisionMismatches.push(id);
    if (sameContent && matchingRevision) result.matched++;
  }
  return result;
}

export async function verifyDrawingCopies(symbol: string, chart: DrawingLine[]): Promise<DrawingVerification> {
  const scope = workspaceScope();
  if (!scope) throw new Error("Sign in to verify drawings against the database");
  const baseline = getDrawingWrittenSnapshot();
  const [stored, remote] = await Promise.all([api.chartDrawings.list(symbol), supabaseDrawings.list(symbol)]);
  if (workspaceScope() !== scope) throw new Error("The workspace session changed during verification");
  if (!remote) throw new Error("Database readback is unavailable");
  return compareDrawingCopies(symbol, chart, stored, remote, baseline);
}
