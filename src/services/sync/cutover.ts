/**
 * Sync v2 cutover — the one-time migration from the v1 engine, run on
 * the first start with v2 enabled. Guarded by
 * `nexus:sync:v2-cutover:v1:done` so it runs exactly once.
 *
 * What it migrates (nothing is dropped):
 *  1. V1 journal entries still in flight → v2 ops. The frozen body
 *     yields new_content, the frozen revision becomes base_revision,
 *     the entry's id is kept as op_id (preserving idempotency).
 *     Multi-row entries mint one fresh uuid per child op (the RPC
 *     requires uuid op ids; `id:row:0000` suffixes are not uuids).
 *  2. V1 dead letters → replayed as v2 ops with base = the CURRENT
 *     server revision at replay time (merge rules apply), after an
 *     already-applied check and a superseded check. Corrupt bodies go
 *     to a local quarantine key with raw JSON preserved + an attention
 *     diagnostic — the only case still needing a human.
 *  3. The legacy localStorage conflict registry
 *     (`nexus:sync:conflicts:v1`) → the preserved-for-review store;
 *     the registry key is then deleted.
 *  4. The live chart_preferences conflict (local rev123 vs cloud
 *     rev228) is reconciled by `reconcileLivePrefs` (pure function,
 *     called from the prefs hook with the local content it owns):
 *     per-key 3-way merge against the last-written baseline, loser keys
 *     archived, merged row sent as a normal v2 op (server assigns
 *     rev229). The old registry entry is cleared ONLY after a re-read
 *     confirms the merged row is in the cloud.
 *
 * The migration itself needs no owner approval to RUN (it only moves
 * the browser's own queued data into the new journal); the SQL
 * migration that drops the guard trigger and creates the v2 RPC is a
 * separate file and DOES need the owner's approval before applying.
 */

import { safeStorage, strictLocalStorage } from "../../lib/safe-storage.ts";
import { outboxKeyFor, workspaceKey } from "../workspace-scope.ts";
import { getBaseline, recordBaseline, contentForTableRow, scopeForTableRow } from "../revisions.ts";
import {
  buildOp,
  journalOpsForScope,
  persistJournalOp,
  readDeadLetterEntries,
  readV1OutboxEntries,
  removeDeadLetterEntry,
  type DeadLetterEntry,
  type SyncOp,
  type V1OutboxEntry,
} from "./journal.ts";
import { mergePrefsKeys, mergePrefsKeysUncertainBase, sameJson, type ArchivedLoser } from "./merge.ts";
import { hlcFromRow, hlcNow, type HlcStamp } from "./hlc.ts";
import { recordPreserved } from "./preserved.ts";
import { getStoredSupabaseUserId, pendingOpsForScope, supabaseDrawings, supabasePrefs, supabaseRows, type SyncTable } from "../supabase.ts";
import { SYNC_TABLES } from "../supabase.ts";

export const CUTOVER_DONE_KEY = "nexus:sync:v2-cutover:v1:done";
export const CUTOVER_QUARANTINE_PREFIX = "nexus:sync:v2-quarantine:";

export interface CutoverReport {
  migratedJournal: number;
  migratedDeadLetters: number;
  alreadyApplied: number;
  supersededArchived: number;
  quarantined: number;
  registryMigrated: number;
  notes: string[];
}

function recordHistory(message: string): void {
  try {
    const key = workspaceKey("nexus:sync:history:v1");
    const raw = safeStorage.getItem(key);
    const list: Array<{ at: string; message: string }> = raw ? (JSON.parse(raw) as Array<{ at: string; message: string }>) : [];
    list.push({ at: new Date().toISOString(), message });
    safeStorage.setJSON(key, list.slice(-20));
  } catch {
    // Diagnostic only.
  }
}

export function listSyncHistory(): Array<{ at: string; message: string }> {
  try {
    const raw = safeStorage.getItem(workspaceKey("nexus:sync:history:v1"));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Array<{ at: string; message: string }>) : [];
  } catch {
    return [];
  }
}

function tableOfPath(path: string): SyncTable | null {
  const m = /^\/([^?]+)\?/.exec(path);
  if (!m) return null;
  return (SYNC_TABLES as readonly string[]).includes(m[1]!) ? (m[1] as SyncTable) : null;
}

function parseRows(body: string | undefined): Array<Record<string, unknown>> | null {
  try {
    const parsed: unknown = JSON.parse(body ?? "null");
    if (Array.isArray(parsed)) {
      return parsed.every((r) => r && typeof r === "object" && !Array.isArray(r))
        ? (parsed as Array<Record<string, unknown>>)
        : null;
    }
    if (parsed && typeof parsed === "object") return [parsed as Record<string, unknown>];
    return null;
  } catch {
    return null;
  }
}

function isUuidLike(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function freshOpId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

/** Convert one v1 journal entry into v2 ops (one per row). Returns null when the entry is unparseable. */
export function migrateV1Entry(userId: string, entry: V1OutboxEntry): SyncOp[] | null {
  if (entry.path === "/rpc/axionex_commit_mutations") {
    // v1 atomic envelope: rebuild each mutation as a v2 op sharing the
    // envelope's operation id as the group.
    try {
      const envelope: unknown = JSON.parse(entry.body ?? "");
      if (!envelope || typeof envelope !== "object") return null;
      const env = envelope as { p_operation_id?: unknown; p_operations?: unknown };
      if (typeof env.p_operation_id !== "string" || !Array.isArray(env.p_operations)) return null;
      const ops: SyncOp[] = [];
      for (const mutation of env.p_operations as Array<Record<string, unknown>>) {
        const table = mutation.table as SyncTable;
        const row = mutation.row as Record<string, unknown>;
        if (!table || !row || typeof row !== "object") return null;
        const expected = mutation.expected_revision as number;
        const base = scopeForTableRow(table, row) ? getBaseline(scopeForTableRow(table, row)!) : null;
        const op = buildOp(table, row, contentForTableRow(table, row), row.deleted_at ? "tombstone" : "upsert", {
          opId: freshOpId(),
          base: base ?? { server_revision: Number.isSafeInteger(expected) ? expected : 0, hlc_ms: 0, hlc_counter: 0, hlc_node: "", content: null, updated_at: "" },
        });
        if (!op) return null;
        op.group_id = env.p_operation_id as string;
        ops.push(op);
      }
      return ops;
    } catch {
      return null;
    }
  }
  const table = tableOfPath(entry.path);
  if (!table || entry.method !== "POST") return null;
  const rows = parseRows(entry.body);
  if (!rows) return null;
  const ops: SyncOp[] = [];
  for (const [index, row] of rows.entries()) {
    if (row.user_id !== userId) return null;
    const scope = scopeForTableRow(table, row);
    if (!scope) return null;
    const base = getBaseline(scope);
    // The frozen revision becomes the base revision (brief §cutover-2).
    const frozenRevision = typeof row.revision === "number" ? Math.floor(row.revision) : 0;
    const op = buildOp(table, row, contentForTableRow(table, row), row.deleted_at ? "tombstone" : "upsert", {
      opId: rows.length === 1 && isUuidLike(entry.id) ? entry.id : freshOpId(),
      base: base ?? {
        server_revision: frozenRevision,
        hlc_ms: 0,
        hlc_counter: 0,
        hlc_node: "",
        content: null,
        updated_at: "",
      },
      baseUncertain: !base,
    });
    if (!op) return null;
    // Preserve the original enqueue order across the batch.
    op.enqueued_at = entry.enqueuedAt || Date.now();
    op.seq = entry.seq * 1000 + index;
    ops.push(op);
  }
  return ops;
}

/** Read the current server row for a scope (revision + content + HLC), or null when unreadable/absent. */
async function readServerRow(
  table: SyncTable,
  row: Record<string, unknown>,
): Promise<{ revision: number; content: unknown; hlc: HlcStamp; deleted: boolean } | null> {
  try {
    if (table === "drawings" && typeof row.symbol === "string" && typeof row.drawing_id === "string") {
      const rows = await supabaseDrawings.list(row.symbol);
      const found = rows?.find((r) => r.drawing_id === row.drawing_id);
      if (!found) return null;
      return { revision: found.revision, content: found.drawing, hlc: hlcFromRow(found), deleted: !!found.deleted_at };
    }
    if (table === "chart_preferences" && typeof row.symbol === "string") {
      const found = await supabasePrefs.lookup(row.symbol);
      if (!found) return null;
      return { revision: found.revision, content: found.prefs, hlc: hlcFromRow(found), deleted: !!found.deleted_at };
    }
    const keys = Object.entries(row).filter(([k]) => k !== "user_id" && typeof row[k] === "string");
    const query =
      `user_id=eq.${encodeURIComponent(String(row.user_id))}` +
      keys.map(([k, v]) => `&${k}=eq.${encodeURIComponent(String(v))}`).join("") +
      "&select=*&limit=1";
    const rows = await supabaseRows.list<Record<string, unknown>>(table, query);
    const found = rows?.[0];
    if (!found) return null;
    return {
      revision: typeof found.revision === "number" ? found.revision : 0,
      content: contentForTableRow(table, found),
      hlc: hlcFromRow(found),
      deleted: !!found.deleted_at,
    };
  } catch {
    return null;
  }
}

/**
 * Migrate one dead letter. Outcomes, in order:
 *  1. Corrupt/unparseable body → quarantine key (raw JSON preserved) + attention note.
 *  2. Cloud already holds identical content at sufficient revision → acked, removed, note (lost ack, not lost write).
 *  3. A newer local op for the same scope already exists (or the prefs-global live-conflict path subsumes it) → archive to preserved, do NOT apply (would revert the newer edit).
 *  4. Otherwise replay as a v2 op with base = CURRENT server revision/content at replay time; merge rules apply on ack.
 */
async function migrateDeadLetter(
  userId: string,
  entry: DeadLetterEntry,
  report: CutoverReport,
  subsumedScopes: ReadonlySet<string>,
): Promise<void> {
  const table = entry.table ? tableOfPath(entry.path) : null;
  const rows = entry.method === "POST" ? parseRows(entry.body) : null;
  if (!table || !rows || rows.length !== 1) {
    safeStorage.setItem(
      workspaceKey(CUTOVER_QUARANTINE_PREFIX + entry.id),
      JSON.stringify({ entry, quarantinedAt: new Date().toISOString() }),
    );
    // The raw JSON is preserved in the quarantine key, so the
    // dead-letter store itself drains to empty exactly once.
    removeDeadLetterEntry(userId, entry.id);
    report.quarantined += 1;
    report.notes.push(`Dead letter ${entry.id} quarantined (unparseable body; raw JSON preserved)`);
    recordHistory(`Dead letter ${entry.id} quarantined — raw JSON preserved, needs review`);
    return;
  }
  const row = rows[0]!;
  const scope = scopeForTableRow(table, row);
  if (!scope || row.user_id !== userId) {
    safeStorage.setItem(
      workspaceKey(CUTOVER_QUARANTINE_PREFIX + entry.id),
      JSON.stringify({ entry, quarantinedAt: new Date().toISOString() }),
    );
    removeDeadLetterEntry(userId, entry.id);
    report.quarantined += 1;
    report.notes.push(`Dead letter ${entry.id} quarantined (no row identity; raw JSON preserved)`);
    return;
  }
  // Subsumed by the live-conflict reconciliation (same scope, same content merged there).
  if (subsumedScopes.has(scope)) {
    recordPreserved({
      id: `dead-letter-${entry.id}`,
      table,
      row_key: scope,
      field_key: null,
      local_content: contentForTableRow(table, row),
      remote_content: null,
      base_content: null,
      local_revision: typeof row.revision === "number" ? row.revision : null,
      remote_revision: null,
      reason: "dead-letter-replay",
      created_at: new Date().toISOString(),
    });
    removeDeadLetterEntry(userId, entry.id);
    report.supersededArchived += 1;
    report.notes.push(`Dead letter ${entry.id} subsumed by the live reconciliation for ${scope}`);
    return;
  }
  const server = await readServerRow(table, row);
  const newContent = contentForTableRow(table, row);
  // Already applied: the cloud holds identical content at sufficient revision.
  if (
    server &&
    !server.deleted &&
    sameJson(server.content, newContent) &&
    server.revision >= (typeof row.revision === "number" ? row.revision : 0)
  ) {
    const baseline = getBaseline(scope);
    if (!baseline || baseline.server_revision < server.revision) {
      recordBaseline(scope, {
        server_revision: server.revision,
        hlc_ms: server.hlc.ms,
        hlc_counter: server.hlc.counter,
        hlc_node: server.hlc.node,
        content: server.content,
      });
    }
    removeDeadLetterEntry(userId, entry.id);
    report.alreadyApplied += 1;
    report.notes.push(`Dead letter ${entry.id} already applied on the server (lost ack, not lost write)`);
    recordHistory(`Dead letter ${entry.id} already applied — acked without a duplicate write`);
    return;
  }
  // Superseded: a newer local op for the same scope exists — applying
  // the dead letter as-is would revert the newer local edit.
  const liveOps = journalOpsForScope(userId, scope);
  if (liveOps.length > 0) {
    recordPreserved({
      id: `dead-letter-${entry.id}`,
      table,
      row_key: scope,
      field_key: null,
      local_content: newContent,
      remote_content: server?.content ?? null,
      base_content: getBaseline(scope)?.content ?? null,
      local_revision: typeof row.revision === "number" ? row.revision : null,
      remote_revision: server?.revision ?? null,
      reason: "dead-letter-replay",
      created_at: new Date().toISOString(),
    });
    removeDeadLetterEntry(userId, entry.id);
    report.supersededArchived += 1;
    report.notes.push(`Dead letter ${entry.id} superseded by a newer local edit — archived, not applied`);
    recordHistory(`Dead letter ${entry.id} superseded — archived for review, newer local edit kept`);
    return;
  }
  // Clean replay: base = CURRENT server revision/content at replay time.
  const op = buildOp(table, row, newContent, row.deleted_at ? "tombstone" : "upsert", {
    opId: isUuidLike(entry.id) ? entry.id : freshOpId(),
    base: server
      ? { server_revision: server.revision, hlc_ms: server.hlc.ms, hlc_counter: server.hlc.counter, hlc_node: server.hlc.node, content: server.content, updated_at: "" }
      : { server_revision: 0, hlc_ms: 0, hlc_counter: 0, hlc_node: "", content: null, updated_at: "" },
    baseUncertain: !server,
  });
  if (!op || !persistJournalOp(userId, op)) {
    safeStorage.setItem(
      workspaceKey(CUTOVER_QUARANTINE_PREFIX + entry.id),
      JSON.stringify({ entry, quarantinedAt: new Date().toISOString() }),
    );
    removeDeadLetterEntry(userId, entry.id);
    report.quarantined += 1;
    report.notes.push(`Dead letter ${entry.id} quarantined (could not be re-queued; raw JSON preserved)`);
    return;
  }
  removeDeadLetterEntry(userId, entry.id);
  report.migratedDeadLetters += 1;
  report.notes.push(`Dead letter ${entry.id} replayed as v2 op ${op.id} (base rev ${op.base_revision})`);
}

/** Migrate the legacy conflict registry into the preserved store; the registry key is then deleted. */
function migrateConflictRegistry(report: CutoverReport): void {
  const key = workspaceKey("nexus:sync:conflicts:v1");
  try {
    const raw = safeStorage.getItem(key);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    // The live chart_preferences/global entry is NOT migrated here: the
    // live reconciliation (reconcileLivePrefsConflict) owns it and clears
    // it only after a re-read confirms the merged row is in the cloud.
    // Migrating it away first would make the reconciliation never run
    // (it triggers on that entry's presence). Leave it in place.
    const livePrefsEntry = (parsed as Array<Record<string, unknown>>).find(
      (c) => c && typeof c === "object" && c.table === "chart_preferences" && c.key === "global",
    );
    for (const c of parsed as Array<Record<string, unknown>>) {
      if (!c || typeof c.table !== "string" || typeof c.key !== "string") continue;
      if (c.table === "chart_preferences" && c.key === "global") continue;
      recordPreserved({
        id: `legacy-conflict-${c.table}-${c.key}`,
        table: c.table,
        row_key: c.key,
        field_key: null,
        local_content: c.local ?? null,
        remote_content: c.remote ?? null,
        base_content: null,
        local_revision: typeof c.localRevision === "number" ? c.localRevision : null,
        remote_revision: typeof c.remoteRevision === "number" ? c.remoteRevision : null,
        reason: "legacy-conflict",
        created_at: typeof c.detectedAt === "string" ? c.detectedAt : new Date().toISOString(),
      });
      report.registryMigrated += 1;
    }
    if (livePrefsEntry) {
      safeStorage.setJSON(key, [livePrefsEntry]);
      report.notes.push("Live chart_preferences conflict left in the registry for reconciliation");
    } else {
      safeStorage.removeItem(key);
    }
  } catch {
    // A corrupt registry is left for the diagnostics panel to surface; the cutover must not lose it.
    report.notes.push("Legacy conflict registry unreadable — left in place for manual review");
  }
}

/**
 * Run the one-time v2 cutover. Safe to call repeatedly (guarded by the
 * done flag); returns a report of what was migrated. The caller drains
 * the journal afterwards — migrated ops ack through the normal path.
 */
export async function runSyncV2Cutover(): Promise<CutoverReport> {
  const report: CutoverReport = {
    migratedJournal: 0,
    migratedDeadLetters: 0,
    alreadyApplied: 0,
    supersededArchived: 0,
    quarantined: 0,
    registryMigrated: 0,
    notes: [],
  };
  const userId = getStoredSupabaseUserId();
  if (!userId) return report;
  if (safeStorage.getItem(workspaceKey(CUTOVER_DONE_KEY))) return report;

  // 1. V1 journal entries still in flight → v2 ops.
  const v1Entries = readV1OutboxEntries(userId);
  if (v1Entries) {
    for (const entry of v1Entries) {
      const ops = migrateV1Entry(userId, entry);
      if (!ops) {
        safeStorage.setItem(
          workspaceKey(CUTOVER_QUARANTINE_PREFIX + entry.id),
          JSON.stringify({ entry, quarantinedAt: new Date().toISOString() }),
        );
        report.quarantined += 1;
        report.notes.push(`V1 journal entry ${entry.id} quarantined (unparseable; raw JSON preserved)`);
        continue;
      }
      let ok = true;
      for (const op of ops) if (!persistJournalOp(userId, op)) ok = false;
      if (ok) {
        // Remove the v1 per-entry keys for this entry (prefix + seq + ":" + id).
        for (const key of strictLocalStorage.keys()) {
          if (key.startsWith(outboxKeyFor(userId) + ":entry:") && key.endsWith(":" + entry.id)) {
            safeStorage.removeItem(key);
          }
        }
        report.migratedJournal += ops.length;
      }
    }
    // The legacy single-key array is retired once its entries are migrated.
    safeStorage.removeItem(outboxKeyFor(userId));
  }

  // 2. Dead letters. The prefs-global scope is subsumed by the live
  // reconciliation when a legacy conflict entry exists for it.
  const subsumed = new Set<string>();
  try {
    const registryRaw = safeStorage.getItem(workspaceKey("nexus:sync:conflicts:v1"));
    const registry: unknown = registryRaw ? JSON.parse(registryRaw) : [];
    if (Array.isArray(registry)) {
      for (const c of registry as Array<Record<string, unknown>>) {
        if (c?.table === "chart_preferences" && c?.key === "global") subsumed.add("prefs:");
      }
    }
  } catch {
    // Ignore; the registry migration below handles it.
  }
  const deadLetters = readDeadLetterEntries(userId);
  if (deadLetters) {
    for (const entry of deadLetters) {
      await migrateDeadLetter(userId, entry, report, subsumed);
    }
  }

  // 3. Legacy conflict registry → preserved store.
  migrateConflictRegistry(report);

  safeStorage.setJSON(workspaceKey(CUTOVER_DONE_KEY), { at: new Date().toISOString(), ...report });
  for (const note of report.notes) recordHistory(`Cutover: ${note}`);
  return report;
}

// ── Live chart_preferences reconciliation (brief §fate-(i)) ────────────────

export interface LivePrefsReconciliation {
  merged: Record<string, unknown>;
  archived: ArchivedLoser[];
  /** 'clean-3way' when the last-written baseline was known; 'base-uncertain' when it was missing. */
  path: "clean-3way" | "base-uncertain";
}

/**
 * Reconcile the live conflict: local prefs (C_local) vs cloud prefs
 * (C_cloud, rev228) with base = the last-written baseline content
 * (~rev123). Per-key 3-way merge; same-key divergent edits take the
 * newer-HLC live value and archive the loser. No owner pick, no whole
 * row overwrite. The caller sends `merged` as a normal v2 op and
 * clears the old registry entry only after a re-read confirms the
 * merged row is in the cloud.
 */
export function reconcileLivePrefs(
  local: Record<string, unknown>,
  cloud: Record<string, unknown>,
  baselineContent: Record<string, unknown> | null,
  localHlc: HlcStamp,
  remoteHlc: HlcStamp,
): LivePrefsReconciliation {
  if (baselineContent) {
    const outcome = mergePrefsKeys(baselineContent, local, cloud, localHlc, remoteHlc);
    return { merged: outcome.merged, archived: outcome.archived, path: "clean-3way" };
  }
  const outcome = mergePrefsKeysUncertainBase(local, cloud, localHlc, remoteHlc);
  return { merged: outcome.merged, archived: outcome.archived, path: "base-uncertain" };
}

/** HLC stamp to use for a locally-built op that merges against a cloud row. */
export function hlcForLocalMerge(remoteHlc: HlcStamp): HlcStamp {
  // Advance past the remote stamp so the merge op orders after what it observed.
  const stamp = hlcNow();
  if (stamp.ms < remoteHlc.ms || (stamp.ms === remoteHlc.ms && stamp.counter <= remoteHlc.counter)) {
    return { ms: remoteHlc.ms, counter: remoteHlc.counter + 1, node: stamp.node };
  }
  return stamp;
}

/**
 * Run the live chart_preferences reconciliation (brief §fate-(i)) when a
 * legacy conflict entry exists for chart_preferences/global. Reads the
 * cloud row (rev228), merges per key against the last-written baseline
 * (~rev123), archives same-key losers, sends the merged row as a normal
 * v2 op (server assigns rev229), and clears the old registry entry ONLY
 * after a re-read confirms the merged row is in the cloud. Safe to call
 * on every mount: if the cloud already holds the merged row, the entry
 * is simply cleared; if the drain is still in flight, the entry is left
 * for a later run. Returns null when there is no legacy entry to reconcile.
 */
export async function reconcileLivePrefsConflict(
  localPrefs: Record<string, unknown>,
): Promise<{ path: "clean-3way" | "base-uncertain" | "already-converged"; mergedRevision: number | null } | null> {
  const key = workspaceKey("nexus:sync:conflicts:v1");
  let registry: unknown;
  try {
    registry = JSON.parse(safeStorage.getItem(key) ?? "[]");
  } catch {
    return null;
  }
  if (!Array.isArray(registry) || !registry.some((c) => c && typeof c === "object" && (c as Record<string, unknown>).table === "chart_preferences" && (c as Record<string, unknown>).key === "global")) {
    return null;
  }
  const userId = getStoredSupabaseUserId();
  if (!userId) return null;
  // Clear the legacy entry by re-reading the registry at clearance time:
  // the cutover may have migrated other entries meanwhile, and writing
  // back the copy captured at the start would resurrect them.
  const clearRegistryEntry = (): void => {
    try {
      const current: unknown = JSON.parse(safeStorage.getItem(key) ?? "[]");
      if (!Array.isArray(current)) return;
      const remaining = (current as Array<Record<string, unknown>>).filter(
        (c) => !(c && typeof c === "object" && c.table === "chart_preferences" && c.key === "global"),
      );
      if (remaining.length === 0) safeStorage.removeItem(key);
      else safeStorage.setJSON(key, remaining);
    } catch {
      // Leave the entry; a later run retries the clearance.
    }
  };
  const cloud = await supabasePrefs.lookup("");
  if (!cloud || cloud.deleted_at) return null;
  const baseline = getBaseline("prefs:");
  const baselineContent = (baseline?.content ?? null) as Record<string, unknown> | null;
  const remoteHlc = hlcFromRow(cloud);
  const { merged, archived, path } = reconcileLivePrefs(localPrefs, cloud.prefs, baselineContent, hlcForLocalMerge(remoteHlc), remoteHlc);
  // Already converged (a previous run's merged row is live): clear the entry.
  if (sameJson(merged, cloud.prefs)) {
    clearRegistryEntry();
    recordHistory("Live prefs conflict already converged — legacy registry entry cleared after re-read");
    return { path: "already-converged", mergedRevision: cloud.revision };
  }
  for (const loser of archived) {
    recordPreserved({
      id: `live-prefs-${loser.fieldKey ?? "row"}-${Date.now()}`,
      table: "chart_preferences",
      row_key: "prefs:",
      field_key: loser.fieldKey ?? null,
      local_content: loser.content,
      remote_content: loser.winnerContent,
      base_content: loser.baseContent,
      local_revision: baseline?.server_revision ?? null,
      remote_revision: cloud.revision,
      reason: "same-prefs-key-both-edited",
      created_at: new Date().toISOString(),
    });
  }
  if (!supabasePrefs.saveSync("", merged)) return null;
  recordHistory(`Live prefs conflict reconciled (${path}) — merged row queued, ${archived.length} key(s) preserved for review`);
  // Wait for the drain (bounded), then confirm by re-read before clearing.
  for (let i = 0; i < 120; i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (pendingOpsForScope("prefs:").length > 0) continue;
    const confirm = await supabasePrefs.lookup("");
    if (confirm && !confirm.deleted_at && sameJson(confirm.prefs, merged)) {
      clearRegistryEntry();
      recordHistory(`Live prefs conflict cleared — merged row confirmed in the cloud at rev ${confirm.revision}`);
      return { path, mergedRevision: confirm.revision };
    }
    break;
  }
  return { path, mergedRevision: null };
}
