/**
 * Persistence diagnostics (Phase 4, brief §13): the honest, per-table
 * view of the sync engine. This module aggregates the ack ledger, the
 * outbox, the retry state, the conflict registry, the Realtime state,
 * and the Phase 3 migration summary into one snapshot the panel renders.
 *
 * The honesty rule lives in `tableSyncState` (supabase.ts): a table is
 * "synced" only when the database acknowledged a write at or after the
 * last local change. A table that was never written, or never acked, is
 * "local" — never "synced" — even when everything else is green.
 *
 * This module is lazy-loaded with the diagnostics panel, so it adds
 * nothing to the first-load payload.
 */

import {
  SYNC_ACK_STORAGE_KEY,
  SYNC_TABLES,
  getRetryState,
  listDeadLetters,
  listOutboxRepairs,
  pendingWritesByTable,
  type DeadLetterEntry,
  type OutboxRepair,
  type RetryState,
  type SyncTable,
} from "./supabase.ts";
import { getOutboxHealth, type OutboxHealth } from "./syncRecovery.ts";
import { getConflicts, type SyncConflict } from "./persistence.ts";
import { getLastMigrationSummary, type MigrationSummary } from "./migration.ts";
import { safeStorage } from "../lib/safe-storage.ts";

// ── Ack ledger (read side) ────────────────────────────────────────────────
// The ledger is WRITTEN by the sync engine in supabase.ts (on every ack /
// error). These read functions live here (lazy) because only the
// diagnostics surface needs them — the first-load bundle does not.

export interface TableAck {
  /** ISO time of the last write the database acknowledged for this table. */
  lastAckAt: string | null;
  /** ISO time of the last local change queued for this table. */
  lastLocalChangeAt: string | null;
  /** Last sync error for this table (null when the last attempt acked). */
  lastError: string | null;
  /** ISO time of that last error. */
  lastErrorAt: string | null;
  /** Total acknowledged writes / total failed attempts (this browser). */
  acks: number;
  errors: number;
  /** Wall-clock ms from queueWrite to the database ack, for the last acked write (null = never acked). */
  lastAckDurationMs: number | null;
}

export interface SyncLedger {
  tables: Record<string, TableAck>;
}

function emptyTableAck(): TableAck {
  return { lastAckAt: null, lastLocalChangeAt: null, lastError: null, lastErrorAt: null, acks: 0, errors: 0, lastAckDurationMs: null };
}

function readLedger(): SyncLedger {
  // The ledger is one key per table (`nexus:sync:ack:v1:<table>`, Issue
  // #19). A legacy single-key value is merged in when present (the sync
  // engine migrates it on write); per-table keys win on a conflict.
  const tables: Record<string, TableAck> = {};
  try {
    const raw = safeStorage.getItem(SYNC_ACK_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && (parsed as SyncLedger).tables && typeof (parsed as SyncLedger).tables === "object") {
        for (const [table, ack] of Object.entries((parsed as SyncLedger).tables)) {
          if (ack && typeof ack === "object") tables[table] = ack;
        }
      }
    }
  } catch {
    // Corrupt legacy ledger: per-table keys below still load.
  }
  for (const table of SYNC_TABLES) {
    try {
      const raw = safeStorage.getItem(SYNC_ACK_STORAGE_KEY + ":" + table);
      if (!raw) continue;
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") tables[table] = parsed as TableAck;
    } catch {
      // A corrupt per-table record is ignored; the table reports "local".
    }
  }
  return { tables };
}

/** A snapshot of the ack ledger (for the diagnostics surface and tests). */
export function getSyncLedger(): SyncLedger {
  return readLedger();
}

/** The ack record for one table (empty when nothing has happened yet). */
export function getTableAck(table: SyncTable): TableAck {
  return readLedger().tables[table] ?? emptyTableAck();
}

/**
 * Honest per-table state, from the ledger + outbox depth. This is the
 * single rule the diagnostics surface uses — a table is "Synced" only when
 * the database acknowledged a write at or after the last local change.
 * A table that was never written (or never acked) is "local", never
 * "synced", even when everything else is green.
 */
export type TableSyncState = "synced" | "saving" | "offline" | "local" | "conflict" | "stuck";

export function tableSyncState(
  table: SyncTable,
  opts: { pending: number; hasConflict: boolean; stuck: boolean },
): TableSyncState {
  if (opts.hasConflict) return "conflict";
  if (opts.stuck) return "stuck";
  const ack = getTableAck(table);
  if (opts.pending > 0) {
    return ack.lastAckAt ? "offline" : "saving";
  }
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
  conflicts: SyncConflict[];
}

export interface SyncDiagnostics {
  tables: TableDiagnostic[];
  outbox: OutboxHealth;
  retry: RetryState;
  realtime: RealtimeState;
  conflicts: SyncConflict[];
  migration: MigrationSummary | null;
  /** Writes the server permanently rejected, set aside (kept) with retry/discard. */
  deadLetters: DeadLetterEntry[];
  /** Queued writes the drain repaired (e.g. a non-UUID id removed), newest first. */
  repairs: OutboxRepair[];
  /** Total queued writes across all tables. */
  pendingTotal: number;
}

export function getSyncDiagnostics(realtime: RealtimeState = REALTIME_DISABLED): SyncDiagnostics {
  const conflicts = getConflicts();
  const pendingByTable = pendingWritesByTable();
  const retry = getRetryState();
  const outbox = getOutboxHealth();
  const tables: TableDiagnostic[] = SYNC_TABLES.map((table) => {
    const ack = getTableAck(table);
    const pending = pendingByTable[table] ?? 0;
    const tableConflicts = conflicts.filter((c) => c.table === table);
    return {
      table,
      label: TABLE_LABELS[table],
      state: tableSyncState(table, {
        pending,
        hasConflict: tableConflicts.length > 0,
        stuck: retry.stuck,
      }),
      pending,
      lastAckAt: ack.lastAckAt,
      lastLocalChangeAt: ack.lastLocalChangeAt,
      lastError: ack.lastError,
      lastAckDurationMs: ack.lastAckDurationMs ?? null,
      acks: ack.acks,
      errors: ack.errors,
      conflicts: tableConflicts,
    };
  });
  const pendingTotal = tables.reduce((sum, t) => sum + t.pending, 0);
  return {
    tables,
    outbox,
    retry,
    realtime,
    conflicts,
    migration: getLastMigrationSummary(),
    deadLetters: listDeadLetters(),
    repairs: listOutboxRepairs(),
    pendingTotal,
  };
}

/** The short label the autosave chip shows for the worst table state. */
export function worstTableState(diagnostics: SyncDiagnostics): TableSyncState {
  const order: TableSyncState[] = ["stuck", "conflict", "offline", "saving", "local", "synced"];
  for (const state of order) {
    if (diagnostics.tables.some((t) => t.state === state)) return state;
  }
  return "synced";
}
