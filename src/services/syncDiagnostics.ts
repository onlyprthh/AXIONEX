/**
 * Persistence diagnostics (Phase 4, rebuilt for sync v2): the honest,
 * per-table view of the sync engine. This module aggregates the ack
 * ledger, the journal, the retry state, the preserved-for-review store,
 * the Realtime state, and the Phase 3 migration summary into one
 * snapshot the panel renders.
 *
 * The honesty rule lives in `tableSyncState`: a table is "synced" only
 * when the database acknowledged a write at or after the last local
 * change. A table that was never written, or never acked, is "local" —
 * never "synced" — even when everything else is green.
 *
 * Sync v2 states: `synced` | `saving` | `offline` (pending ops, no
 * connection) | `retrying` (pending ops, connection up, backoff running
 * — with attempt count) | `attention` (an op cannot be applied as
 * written) | `local` (never acked). The blocking `conflict` and
 * `stuck` states are deleted; divergences are merged server-side and
 * archived for review (non-blocking).
 *
 * This module is lazy-loaded with the diagnostics panel, so it adds
 * nothing to the first-load payload.
 */

import {
  getTableAck,
  SYNC_TABLES,
  getRetryState,
  listOutboxRepairs,
  pendingWritesByTable,
  type OutboxRepair,
  type RetryState,
  type SyncTable,
} from "./supabase.ts";
import { getOutboxHealth, type OutboxHealth } from "./syncRecovery.ts";
import { listPreserved, type PreservedEntry } from "./sync/preserved.ts";
import { getLastMigrationSummary, type MigrationSummary } from "./migration.ts";
import { listSyncHistory } from "./sync/cutover.ts";
import { attentionOps, listJournalOps } from "./sync/journal.ts";
import { getStoredSupabaseUserId } from "./supabase.ts";
export { getSyncLedger, getTableAck, type SyncLedger, type TableAck } from "./supabase.ts";

/**
 * Honest per-table state, from the ledger + journal depth. This is the
 * single rule the diagnostics surface uses — a table is "Synced" only when
 * the database acknowledged a write at or after the last local change.
 * A table that was never written (or never acked) is "local", never
 * "synced", even when everything else is green.
 */
export type TableSyncState = "synced" | "saving" | "offline" | "retrying" | "attention" | "local";

export function tableSyncState(
  table: SyncTable,
  opts: { pending: number; attention: number; retryAttempts: number },
): TableSyncState {
  if (opts.attention > 0) return "attention";
  if (opts.pending > 0) {
    if (opts.retryAttempts > 0) return "retrying";
    if (typeof navigator !== "undefined" && !navigator.onLine) return "offline";
    return "saving";
  }
  const ack = getTableAck(table);
  if (!ack.lastAckAt) return "local";
  if (ack.lastLocalChangeAt && ack.lastAckAt < ack.lastLocalChangeAt) return "saving";
  return "synced";
}
// NOTE: realtime.ts is deliberately NOT imported here. It is loaded
// dynamically (by the prefs-sync hook and by the diagnostics panel), and
// a static import here would let Rollup tree-shake the live client
// (startRealtime) out of the shared chunk — the panel only needs
// getRealtimeState, so only that would survive. The caller passes the
// realtime state in (see SyncDiagnosticsPanel).

/** The realtime state, as reported by services/realtime.ts (passed in by the caller — see the note above). */
export interface RealtimeState {
  status: "disabled" | "connecting" | "connected" | "polling" | "failed";
  lastEventAt: string | null;
  lastError: string | null;
  subscribedTables: SyncTable[];
  attempts: number;
}

export const REALTIME_DISABLED: RealtimeState = {
  status: "disabled",
  lastEventAt: null,
  lastError: null,
  subscribedTables: [],
  attempts: 0,
};
export const TABLE_LABELS: Record<SyncTable, string> = {
  drawings: "Drawings",
  chart_preferences: "Chart preferences",
  watchlists: "Watchlists",
  watchlist_favorites: "Watchlist favorites",
  chart_templates: "Chart templates",
  journal_entries: "Journal entries",
  paper_accounts: "Paper accounts",
  paper_positions: "Paper positions",
  paper_orders: "Paper orders",
  paper_history: "Paper history",
  alerts: "Alerts",
  workspaces: "Workspaces",
  indicator_settings: "Indicator settings",
  replay_configs: "Replay configs",
  replay_profiles: "Replay profiles",
};

export interface TableDiagnostic {
  table: SyncTable;
  label: string;
  state: TableSyncState;
  /** Queued writes waiting for the database. */
  pending: number;
  /** Ops that cannot be applied as written (need attention). */
  attention: number;
  /** Last write the database acknowledged (null = never acked). */
  lastAckAt: string | null;
  /** Last local change queued for this table. */
  lastLocalChangeAt: string | null;
  /** Last sync error (null when the last attempt acked). */
  lastError: string | null;
  /** Wall-clock ms from queueWrite to the database ack, for the last acked write (null = never acked). */
  lastAckDurationMs: number | null;
  /** Total acknowledged writes / failed attempts (this browser). */
  acks: number;
  errors: number;
  /** Preserved-for-review entries for this table. */
  preserved: PreservedEntry[];
}

export interface SyncDiagnostics {
  tables: TableDiagnostic[];
  outbox: OutboxHealth;
  retry: RetryState;
  realtime: RealtimeState;
  /** Archived losers awaiting review (non-blocking). */
  preserved: PreservedEntry[];
  migration: MigrationSummary | null;
  /** Queued writes the enqueue path repaired (e.g. a non-UUID id removed), newest first. */
  repairs: OutboxRepair[];
  /** Total queued writes across all tables. */
  pendingTotal: number;
  /** Ops that cannot be applied as written (attention). */
  attentionTotal: number;
  /** Next scheduled retry (epoch ms, 0 = none). */
  nextRetryAtMs: number;
  /** Diagnostics history (merges, cutover notes), newest first. */
  history: Array<{ at: string; message: string }>;
}

export function getSyncDiagnostics(realtime: RealtimeState = REALTIME_DISABLED): SyncDiagnostics {
  const preserved = listPreserved();
  const pendingByTable = pendingWritesByTable();
  const retry = getRetryState();
  const outbox = getOutboxHealth();
  const userId = getStoredSupabaseUserId();
  const attention = userId ? attentionOps(userId) : [];
  const attentionByTable = new Map<string, number>();
  for (const op of attention) attentionByTable.set(op.table, (attentionByTable.get(op.table) ?? 0) + 1);
  const journal = userId ? listJournalOps(userId) : null;
  const nextRetryAtMs = journal
    ? journal.reduce((min, op) => (op.next_retry_at_ms && op.next_retry_at_ms > 0 ? Math.min(min || Infinity, op.next_retry_at_ms) : min), 0 as number) || 0
    : 0;
  const tables: TableDiagnostic[] = SYNC_TABLES.map((table) => {
    const ack = getTableAck(table);
    const pending = pendingByTable[table] ?? 0;
    const tableAttention = attentionByTable.get(table) ?? 0;
    const tablePreserved = preserved.filter((p) => p.table === table);
    return {
      table,
      label: TABLE_LABELS[table],
      state: tableSyncState(table, {
        pending,
        attention: tableAttention,
        retryAttempts: retry.attempts,
      }),
      pending,
      attention: tableAttention,
      lastAckAt: ack.lastAckAt,
      lastLocalChangeAt: ack.lastLocalChangeAt,
      lastError: ack.lastError,
      lastAckDurationMs: ack.lastAckDurationMs ?? null,
      acks: ack.acks,
      errors: ack.errors,
      preserved: tablePreserved,
    };
  });
  const pendingTotal = tables.reduce((sum, t) => sum + t.pending, 0);
  return {
    tables,
    outbox,
    retry,
    realtime,
    preserved,
    migration: getLastMigrationSummary(),
    repairs: listOutboxRepairs(),
    pendingTotal,
    attentionTotal: attention.length,
    nextRetryAtMs,
    history: listSyncHistory().slice(-20).reverse(),
  };
}

/** The short label the autosave chip shows for the worst table state. */
export function worstTableState(diagnostics: SyncDiagnostics): TableSyncState {
  const order: TableSyncState[] = ["attention", "offline", "retrying", "saving", "local", "synced"];
  for (const state of order) {
    if (diagnostics.tables.some((t) => t.state === state)) return state;
  }
  return "synced";
}
