/**
 * Sync v2 journal — the durable, never-dropping queue of idempotent ops.
 *
 * The journal keeps the v1 outbox's durable shape (per-entry
 * localStorage keys under the existing `outboxKeyFor(userId)` prefix,
 * same crash-safety, same pagehide-flush via `enqueueWriteSync`) but
 * with a new entry shape (`v: 2`). It is the ONLY queue:
 *
 *  - NO dead-letter store. The only exits are a server ack (or a
 *    `duplicate` receipt) or an explicit owner discard (guarded: never
 *    for a row with no acked cloud copy).
 *  - NO separate pending map. "Pending" is simply "an op for this scope
 *    exists in the journal".
 *  - NO "stuck" flag. Attempts are unbounded; backoff caps at 5 min.
 *
 * One op per RPC call for drawings/prefs; multi-op envelopes are
 * preserved for paper transactions (they share one operation id).
 */

import { safeStorage, strictLocalStorage } from "../../lib/safe-storage.ts";
import { isUuid } from "../../lib/uid.ts";
import { outboxKeyFor } from "../workspace-scope.ts";
import { getBaseline, scopeForTableRow, type SyncBaseline } from "../revisions.ts";
import { hlcNow, type HlcStamp } from "./hlc.ts";
import type { SyncTable } from "../supabase.ts";

/** A v2 journal op. `id` is the op_id sent to the RPC (idempotency key). */
export interface SyncOp {
  v: 2;
  id: string;
  table: SyncTable;
  /** Baseline scope, e.g. `drawing:EURUSD:<id>` / `prefs:` — per-row ordering + pending checks. */
  row_key: string;
  kind: "upsert" | "tombstone";
  base_revision: number;
  base_content: unknown;
  /** True when the base was never observed (offline first write): the server merge falls back to HLC-LWW. */
  base_uncertain?: boolean;
  new_content: unknown;
  /** Full row (identity columns + content columns) the RPC writes. */
  row: Record<string, unknown>;
  hlc_ms: number;
  hlc_counter: number;
  hlc_node: string;
  enqueued_at: number;
  /** Per-tab monotonic sequence, for drain order. */
  seq: number;
  /** Tab that enqueued it (tie-break for equal seq across tabs). */
  tab: string;
  /** Consecutive failed drain attempts (unbounded — never dead-letters). */
  attempts: number;
  last_error?: string;
  /** Epoch ms of the next scheduled retry (0 = none scheduled). */
  next_retry_at_ms?: number;
  /** Set when the server says the op cannot be applied as written (42501 / 22023 / op-id reuse). */
  attention?: string;
  /** HTTP status of the last attention failure (for identical-failure counting). */
  attentionStatus?: number;
  /** Consecutive attention failures with the same HTTP status. */
  attentionCount?: number;
  /**
   * Parked: a deterministically-failing op the drain no longer retries
   * (bughunt #2, 6 Dec 2026). It stays queued and visible in the sync
   * panel — one-tap Discard there; local data is untouched and a newer
   * edit to the same row still drains normally. Never auto-deleted.
   */
  parked?: boolean;
  /**
   * Rebase generation (0 = original op; +1 per stale-base rebase).
   * Capped — see REBASE_MAX_GENERATIONS in supabase.ts (bughunt #5).
   */
  rebaseGeneration?: number;
  /**
   * Envelope group: ops sharing a group_id are sent in ONE RPC call
   * (paper transactions). Single ops use their own id as the group.
   */
  group_id?: string;
  /**
   * When this op is a rebase of a quarantined op (server receipt
   * archived_reason 'stale-base'): the id of the op it replaces. The
   * drain never enqueues two rebases of the same op.
   */
  rebasedFrom?: string;
}

/** Tables whose upsert merges by name/label (never id-keyed tables, where the id IS the merge identity). */
export const SANITIZE_ID_TABLES: ReadonlySet<SyncTable> = new Set([
  "watchlists",
  "chart_templates",
  "replay_configs",
  "replay_profiles",
  "workspaces",
  "paper_accounts",
]);

/**
 * Client-side validation BEFORE enqueue: strip non-UUID ids from a
 * name-keyed row (the database generates the id) so a malformed op is
 * rejected before journalling. The local change stays safe in the local
 * store; the drain never has to "repair" entries in flight.
 * Returns the sanitized row plus what was removed, or null when clean.
 */
export function sanitizeRowForTable(
  table: SyncTable,
  row: Record<string, unknown>,
): { row: Record<string, unknown>; removedIds: string[] } | null {
  if (!SANITIZE_ID_TABLES.has(table)) return null;
  if (typeof row.id === "string" && row.id !== "" && !isUuid(row.id)) {
    const { id: _id, ...rest } = row;
    void _id;
    return { row: rest, removedIds: [row.id] };
  }
  return null;
}

/** Prefix of every per-entry journal key for a user. */
export function journalEntryPrefix(userId: string): string {
  return outboxKeyFor(userId) + ":entry:";
}

export function journalEntryKey(userId: string, op: Pick<SyncOp, "seq" | "id">): string {
  return journalEntryPrefix(userId) + op.seq + ":" + op.id;
}

/** Stable id for this tab (one per page load) — entry tie-break only. */
export const journalTabId: string = (() => {
  try {
    return globalThis.crypto?.randomUUID?.() ?? "tab-" + Date.now();
  } catch {
    return "tab-" + Date.now();
  }
})();

let lastJournalSeq = 0;
export function nextJournalSeq(): number {
  lastJournalSeq = Math.max(Date.now(), lastJournalSeq + 1);
  return lastJournalSeq;
}

export function isValidJournalOp(row: unknown): row is SyncOp {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  const op = row as SyncOp;
  return (
    op.v === 2 &&
    typeof op.id === "string" &&
    isUuid(op.id) &&
    typeof op.table === "string" &&
    typeof op.row_key === "string" &&
    (op.kind === "upsert" || op.kind === "tombstone") &&
    typeof op.base_revision === "number" &&
    Number.isSafeInteger(op.base_revision) &&
    op.base_revision >= 0 &&
    !!op.row &&
    typeof op.row === "object" &&
    !Array.isArray(op.row) &&
    typeof op.hlc_ms === "number" &&
    typeof op.hlc_counter === "number" &&
    typeof op.hlc_node === "string" &&
    typeof op.enqueued_at === "number" &&
    typeof op.seq === "number" &&
    typeof op.tab === "string" &&
    typeof op.attempts === "number"
  );
}

/**
 * All live journal ops for a user, in drain order (seq, tab, id).
 * Returns null when the journal is unreadable (corrupt) — the caller
 * reports it and offers quarantine, never spins.
 */
export function listJournalOps(userId: string): SyncOp[] | null {
  try {
    const prefix = journalEntryPrefix(userId);
    const ops: SyncOp[] = [];
    for (const key of strictLocalStorage.keys()) {
      if (!key.startsWith(prefix)) continue;
      try {
        const raw = strictLocalStorage.getItem(key);
        if (raw === null) continue;
        const parsed: unknown = JSON.parse(raw);
        // v1 entries are handled by the cutover migration, never by the drain.
        if (!isValidJournalOp(parsed)) return null;
        if (journalEntryKey(userId, parsed) !== key) return null;
        ops.push(parsed);
      } catch {
        return null;
      }
    }
    return ops.sort(
      (a, b) => a.seq - b.seq || (a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0) || (a.id < b.id ? -1 : 1),
    );
  } catch {
    return null;
  }
}

export function persistJournalOp(userId: string, op: SyncOp): boolean {
  return safeStorage.setJSON(journalEntryKey(userId, op), op);
}

export function removeJournalOp(userId: string, op: Pick<SyncOp, "seq" | "id">): boolean {
  return safeStorage.removeItem(journalEntryKey(userId, op));
}

/** The baseline scope for an op's row (null when the row has no identity). */
export function scopeForOp(table: SyncTable, row: Readonly<Record<string, unknown>>): string | null {
  return scopeForTableRow(table, row);
}

/**
 * Build a v2 op for one row write, capturing the OBSERVED BASE: the
 * scope's last-synced baseline (server_revision + content). No baseline
 * → base `{ revision: 0, content: null }` for a new row; for an update
 * to an existing row with no baseline, the caller should first pull to
 * establish a base — if offline, the op is enqueued with the best-known
 * base and `base_uncertain: true` (the server merge handles it).
 */
export function buildOp(
  table: SyncTable,
  row: Record<string, unknown>,
  newContent: unknown,
  kind: "upsert" | "tombstone",
  opts?: { opId?: string; base?: SyncBaseline | null; baseUncertain?: boolean },
): SyncOp | null {
  const rowKey = scopeForOp(table, row);
  if (!rowKey) return null;
  const base = opts?.base ?? getBaseline(rowKey);
  const stamp: HlcStamp = hlcNow();
  return {
    v: 2,
    id: opts?.opId ?? globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.floor(Math.random() * 1e9)}`,
    table,
    row_key: rowKey,
    kind,
    base_revision: base?.server_revision ?? 0,
    base_content: base?.content ?? null,
    base_uncertain: opts?.baseUncertain ?? !base,
    new_content: newContent,
    row,
    hlc_ms: stamp.ms,
    hlc_counter: stamp.counter,
    hlc_node: stamp.node,
    enqueued_at: Date.now(),
    seq: nextJournalSeq(),
    tab: journalTabId,
    attempts: 0,
  };
}

/** True when a journal op exists for a scope (the v2 replacement for the old pending map). */
export function hasJournalOpForScope(userId: string, scope: string): boolean {
  const ops = listJournalOps(userId);
  return !!ops && ops.some((op) => op.row_key === scope);
}

/** Journal ops for one scope, in drain order. */
export function journalOpsForScope(userId: string, scope: string): SyncOp[] {
  const ops = listJournalOps(userId);
  return ops ? ops.filter((op) => op.row_key === scope) : [];
}

/** Pending-write snapshot for verification: scope → {revision, hash} of the queued op's content. */
export function getPendingRevisionSnapshot(userId: string): Readonly<Record<string, { revision: number; hash: string }>> {
  const ops = listJournalOps(userId);
  const out: Record<string, { revision: number; hash: string }> = {};
  if (!ops) return out;
  for (const op of ops) {
    out[op.row_key] = { revision: op.base_revision, hash: JSON.stringify(op.new_content) };
  }
  return out;
}
export function pendingOpsByTable(userId: string): Record<string, number> {
  const ops = listJournalOps(userId);
  const out: Record<string, number> = {};
  if (!ops) return out;
  for (const op of ops) out[op.table] = (out[op.table] ?? 0) + 1;
  return out;
}

/** Ops that need attention (cannot be applied as written) — surfaced prominently, never moved aside. */
export function attentionOps(userId: string): SyncOp[] {
  const ops = listJournalOps(userId);
  return ops ? ops.filter((op) => !!op.attention) : [];
}

/**
 * Explicit owner discard — the ONLY exit from the journal besides a
 * server ack. Guarded: an op whose row has no acked cloud copy must
 * never be discarded (discarding the only copy's upload is data loss).
 * The discarded op is written to the server op log with result
 * 'discarded-by-owner' by the caller (see rpc-v2 `discardOp`).
 */
export function discardJournalOp(userId: string, opId: string): { ok: boolean; reason?: string } {
  const ops = listJournalOps(userId);
  if (!ops) return { ok: false, reason: "journal unreadable" };
  const op = ops.find((o) => o.id === opId);
  if (!op) return { ok: false, reason: "op not found" };
  const baseline = getBaseline(op.row_key);
  // Bughunt #2 (6 Dec 2026): a parked op has failed deterministically N
  // times as written — the server will never accept it, so there is no
  // upload to protect. Discarding it only drops the sync copy; the local
  // data stays (and a newer edit to the same row still drains normally).
  // A non-parked op keeps the guard: without an acked cloud copy,
  // discarding would lose the only upload.
  if (!op.parked && (!baseline || baseline.server_revision <= 0)) {
    return { ok: false, reason: "row has no acked cloud copy — discarding would lose the only upload" };
  }
  if (!removeJournalOp(userId, op)) return { ok: false, reason: "journal could not be updated" };
  return { ok: true };
}

// ── Cutover readers (v1 outbox + dead letters, for the one-time migration) ──

/** A v1 outbox entry as stored (legacy array key or per-entry keys). */
export interface V1OutboxEntry {
  id: string;
  path: string;
  method: "POST" | "DELETE";
  body?: string;
  prefer?: string;
  failures?: number;
  enqueuedAt: number;
  seq: number;
  tab: string;
}

function isV1Entry(row: unknown): row is V1OutboxEntry {
  return (
    !!row &&
    typeof row === "object" &&
    !Array.isArray(row) &&
    typeof (row as V1OutboxEntry).id === "string" &&
    typeof (row as V1OutboxEntry).path === "string" &&
    ((row as V1OutboxEntry).method === "POST" || (row as V1OutboxEntry).method === "DELETE")
  );
}

/** Read v1 entries still in flight (legacy single-key array + per-entry keys). Null when unreadable. */
export function readV1OutboxEntries(userId: string): V1OutboxEntry[] | null {
  try {
    const entries = new Map<string, V1OutboxEntry>();
    const legacyRaw = strictLocalStorage.getItem(outboxKeyFor(userId));
    if (legacyRaw !== null) {
      const parsed: unknown = JSON.parse(legacyRaw);
      if (!Array.isArray(parsed) || !parsed.every(isV1Entry)) return null;
      for (const [index, row] of parsed.entries()) {
        entries.set(row.id, {
          ...row,
          enqueuedAt: Number.isFinite(row.enqueuedAt) ? row.enqueuedAt : 0,
          seq: Number.isFinite(row.seq) ? row.seq : index - parsed.length,
          tab: typeof row.tab === "string" ? row.tab : "legacy",
        });
      }
    }
    const prefix = journalEntryPrefix(userId);
    for (const key of strictLocalStorage.keys()) {
      if (!key.startsWith(prefix)) continue;
      const raw = strictLocalStorage.getItem(key);
      if (raw === null) continue;
      const parsed: unknown = JSON.parse(raw);
      // v2 entries are live journal ops, not v1 leftovers.
      if (isValidJournalOp(parsed)) continue;
      if (!isV1Entry(parsed) || !Number.isFinite(parsed.seq) || typeof parsed.tab !== "string") return null;
      entries.set(parsed.id, parsed);
    }
    return [...entries.values()].sort((a, b) => a.seq - b.seq || (a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0));
  } catch {
    return null;
  }
}

/** A dead-lettered v1 write (kept in the browser's dead-letter store). */
export interface DeadLetterEntry {
  id: string;
  table: string | null;
  path: string;
  method: "POST" | "DELETE";
  body?: string;
  prefer?: string;
  status: number;
  error: string;
  attempts: number;
  quarantinedAt: string;
}

/** The v1 dead-letter key prefix (mirrors the v1 store: URL + user id). */
export function deadLetterPrefix(userId: string): string {
  const outboxKey = outboxKeyFor(userId);
  const urlPart = outboxKey.slice("nexus-sync-v1:".length).split(":")[0] ?? "";
  return "nexus-sync-v1:dead-letter:" + urlPart + ":" + encodeURIComponent(userId) + ":entry:";
}

/** Read the v1 dead-letter store. Null when unreadable. */
export function readDeadLetterEntries(userId: string): DeadLetterEntry[] | null {
  const prefix = deadLetterPrefix(userId);
  const out: DeadLetterEntry[] = [];
  try {
    for (const key of strictLocalStorage.keys()) {
      if (!key.startsWith(prefix)) continue;
      const raw = strictLocalStorage.getItem(key);
      if (raw === null) continue;
      const parsed: unknown = JSON.parse(raw);
      const entries = Array.isArray(parsed) ? parsed : [parsed];
      for (const entry of entries) {
        if (
          !entry ||
          typeof entry !== "object" ||
          typeof (entry as DeadLetterEntry).id !== "string" ||
          typeof (entry as DeadLetterEntry).path !== "string"
        ) {
          return null;
        }
        out.push(entry as DeadLetterEntry);
      }
    }
  } catch {
    return null;
  }
  return out;
}

export function removeDeadLetterEntry(userId: string, id: string): boolean {
  return safeStorage.removeItem(deadLetterPrefix(userId) + id);
}
