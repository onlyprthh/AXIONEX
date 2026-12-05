import { drawingBatches } from "../lib/drawing-batches.ts";
/**
 * Supabase client for chart autosave (drawings + chart preferences) and the
 * Nexus sync engine (Phase 4, rebuilt as sync v2).
 *
 * Plain fetch against PostgREST — no @supabase/supabase-js dependency.
 * Tables (project sgnnvnvejarygpzydaqk, see supabase/migrations/):
 *   public.drawings          (user_id, symbol, timeframe, drawing_id, drawing jsonb, revision, deleted_at)
 *   public.chart_preferences (user_id, symbol, prefs jsonb, revision, deleted_at)
 *   + the 13 Phase 2 tables (watchlists, favorites, templates, journal,
 *     paper_*, alerts, workspaces, indicator_settings, replay_*)
 *
 * Auth: sync activates when the session transport supplies a Supabase
 * access token. Until then every call
 * is a safe no-op and the local store stays the store of record — nothing
 * is lost, nothing is faked as synced. Set VITE_SUPABASE_URL and
 * VITE_SUPABASE_ANON_KEY (never commit the key) to enable the client.
 *
 * Sync v2 (docs/sync-architecture.md): the server assigns revisions
 * inside `axionex_commit_mutations_v2` (one transaction, advisory lock,
 * idempotent receipts). The client keeps a durable journal of
 * idempotent ops (services/sync/journal.ts) with the last server-acked
 * state per scope as the merge base (services/revisions.ts). A stale
 * base MERGES server-side instead of 409ing. There is no dead-letter
 * store, no revision counter, no "stuck" state, and no Keep mine /
 * Keep cloud choice: divergent versions are archived for review
 * (services/sync/preserved.ts). Retry is unbounded exponential backoff
 * (1s doubling, ±25% jitter, 5 min cap). The ONLY exits from the
 * journal are a server ack (or a `duplicate` receipt) or an explicit
 * owner discard of a row that already has an acked cloud copy.
 *
 * Never log secrets. The anon key is sent only to the configured Supabase
 * host, as PostgREST requires.
 */

import type { DrawingLine } from "../pages/trading/constants.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import { recordCollectionReceipt } from "./collection-receipts.ts";
import { isUuid } from "../lib/uid.ts";
import { getOwnerAccessToken } from "../owner/session-token.ts";
import { raceWithSignal } from "../market/abort.ts";
// The stored-user-id + outbox-key helpers live in ./workspace-scope.ts
// (which only needs the session token + project URL). They used to live
// here, but workspace-scope is imported by the cloud-synced leaf store
// (src/lib/syncedPrefs.ts), and importing this whole client module from
// there created a workspace-scope ↔ supabase ↔ revisions cycle and pulled
// the sync internals into the market-feeds chunk. Re-exported so existing
// importers (drawing-sync-staging, realtime) keep working.
import { getStoredSupabaseUserId, outboxKeyFor } from "./workspace-scope.ts";
export { getStoredSupabaseUserId, outboxKeyFor };
import { contentForTableRow, getBaseline, prefsScope, recordBaseline, scopeForTableRow } from "./revisions.ts";
import {
  buildOp,
  discardJournalOp,
  journalEntryPrefix,
  journalOpsForScope,
  listJournalOps,
  pendingOpsByTable,
  persistJournalOp,
  removeJournalOp,
  sanitizeRowForTable,
  type SyncOp,
} from "./sync/journal.ts";
import {
  opToRpc,
  RPC_V2_PATH,
  rpcV2Body,
  syncV2Enabled,
  validRpcV2Receipt,
  type RpcV2Op,
  type RpcV2OpResult,
} from "./sync/rpc-v2.ts";
import { hlcNow } from "./sync/hlc.ts";
import { rebaseContent, sameJson } from "./sync/merge.ts";
import { recordPreserved, syncPreservedFromServer, type PreservedEntry } from "./sync/preserved.ts";

/** Sync states. "conflict" and "stuck" were retired with sync v2 (see docs/sync-architecture.md). */
export type SupabaseSyncState = "supabase" | "local" | "saving" | "offline" | "retrying" | "attention";

export const SUPABASE_SYNC_EVENT = "supabase-sync-status";
/** BroadcastChannel for cross-tab ack / baseline / attention events (v2 addition; storage events alone were not enough). */
export const SYNC_BROADCAST_CHANNEL = "nexus-sync-v1";

// Retain the last status so late-mounting panels do not incorrectly show
// "Saved locally" after an earlier successful sync or error.
let currentSyncStatus: { state: SupabaseSyncState; detail: string } = { state: "local", detail: "Saved locally" };
export function getCurrentSyncStatus() { return currentSyncStatus; }
export function dispatchSyncStatus(state: SupabaseSyncState, detail = ""): void {
  currentSyncStatus = { state, detail };
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(SUPABASE_SYNC_EVENT, { detail: { state, detail } }));
}

function broadcastSyncEvent(type: string, detail: Record<string, unknown> = {}): void {
  try {
    if (typeof window === "undefined" || !("BroadcastChannel" in window)) return;
    const channel = new BroadcastChannel(SYNC_BROADCAST_CHANNEL);
    channel.postMessage({ type, ...detail });
    channel.close();
  } catch {
    // Best-effort; storage events still propagate.
  }
}

function supabaseUrl(): string {
  return (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";
}

function supabaseAnonKey(): string {
  return (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? "";
}

export function isSupabaseConfigured(): boolean {
  return supabaseUrl() !== "" && supabaseAnonKey() !== "";
}

/** The Supabase Auth access token for the active session transport. */
export const getSupabaseAccessToken = getOwnerAccessToken;

/**
 * Session refresh, owned by OwnerAccess (S1/S3, 5 Dec 2026). The single
 * GoTrueClient / server-session singleton lives in OwnerAccess.tsx; it
 * registers its one-call refresh here at module load so the drain can
 * ask for exactly one refresh through the singleton when a 401/403
 * lands — never a second client, never a raw /token fetch with a
 * stored refresh token (that races rotation and revokes the family).
 * Null when no session owner has registered (tests, or a page that
 * never mounted OwnerAccess): a refresh is then unavailable and a
 * 401/403 goes straight to attention with the session marker.
 */
let sessionRefresher: (() => Promise<boolean>) | null = null;
export function registerSessionRefresher(fn: (() => Promise<boolean>) | null): void {
  sessionRefresher = fn;
}
/** Outcome of the last session-refresh attempt (for diagnostics). */
let lastSessionRefresh: { at: string; ok: boolean } | null = null;
export function getLastSessionRefresh(): { at: string; ok: boolean } | null {
  return lastSessionRefresh;
}
async function refreshSessionOnce(): Promise<boolean> {
  if (!sessionRefresher) return false;
  let ok = false;
  try {
    ok = await sessionRefresher();
  } catch {
    ok = false;
  }
  lastSessionRefresh = { at: nowIso(), ok };
  return ok;
}

/** The access token's expiry (epoch ms from the JWT `exp`), or null when unknown. */
export function getSessionExpiryMs(): number | null {
  const claims = readSessionClaims();
  return typeof claims?.exp === "number" ? claims.exp * 1000 : null;
}

/** True only when the browser can actually sync (configured + signed in). */
export function canSyncToSupabase(): boolean {
  return isSupabaseConfigured() && getSupabaseUserId() !== null;
}

function readSessionClaims(): { sub?: unknown; exp?: unknown } | null {
  const token = getSupabaseAccessToken();
  if (!token) return null;
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    return JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown; exp?: unknown };
  } catch {
    return null;
  }
}

/** Local cache and queue partition, including while an offline session awaits renewal. */

/** The Supabase Auth user id (the JWT `sub`), or null without a usable session. */
export function getSupabaseUserId(): string | null {
  const claims = readSessionClaims();
  if (typeof claims?.exp === "number" && claims.exp * 1000 <= Date.now()) return null;
  return typeof claims?.sub === "string" && claims.sub ? claims.sub : null;
}

/**
 * The user_id rows are synced under: the Supabase Auth user id. This is
 * what the RLS policies check (`auth.uid() = user_id`), so the app's own
 * user id and any device id are deliberately NOT used here — sending them
 * would fail RLS. Null when there is no Supabase session: callers then
 * stay on the local store and sync after sign-in.
 */
export function syncUserId(): string | null {
  return getSupabaseUserId();
}

type PostgrestResult<T> = { ok: true; data: T } | { ok: false; status: number };

async function postgrest<T>(path: string, init: RequestInit): Promise<PostgrestResult<T>> {
  const url = supabaseUrl();
  const anonKey = supabaseAnonKey();
  const token = getSupabaseAccessToken();
  if (!url || !anonKey || !token) return { ok: false, status: 0 };
  // Bound the complete response lifecycle, including a stalled JSON body.
  // A received header is not an acknowledged mutation.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await raceWithSignal(fetch(`${url}/rest/v1${path}`, {
      ...init,
      signal: controller.signal,
      redirect: "error",
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(init.headers ?? {}),
      },
    }), controller.signal);
    if (!response.ok) return { ok: false, status: response.status };
    // Legacy return=minimal writes may return an empty body. Atomic
    // requests separately require and validate the transaction receipt.
    const data = await raceWithSignal(response.json().catch(() => null), controller.signal) as T;
    return { ok: true, data };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

// Tables the durable journal may write to. Drawings + chart preferences are
// the original two; the Phase 2 tables extend the same ordered, acked
// journal instead of a second mechanism. Keep this list in sync with the
// tables that have the owner-only RLS policies.
export const SYNC_TABLES = [
  "drawings",
  "chart_preferences",
  "watchlists",
  "watchlist_favorites",
  "chart_templates",
  "journal_entries",
  "paper_accounts",
  "paper_positions",
  "paper_orders",
  "paper_history",
  "alerts",
  "workspaces",
  "indicator_settings",
  "replay_configs",
  "replay_profiles",
] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];
const PAPER_TABLES: ReadonlySet<string> = new Set(["paper_accounts","paper_positions","paper_orders","paper_history"]);

/**
 * Sync v2 rollout. The v1 atomic flags (`VITE_AXIONEX_ATOMIC_PAPER /
 * _DRAWINGS / _PREFS`) are retired: every write goes through the v2 RPC
 * now, so the per-table gates no longer mean anything. They are kept as
 * deprecated aliases of the single v2 flag so existing callers that
 * branch on them keep taking the atomic path. `VITE_AXIONEX_SYNC_V2`
 * is a kill-switch, not a fallback — when explicitly "0", writes are
 * refused and the app stays local-only (the v1 engine is deleted).
 */
export function atomicPaperEnabled(): boolean {
  return syncV2Enabled();
}
export function atomicDrawingsEnabled(): boolean {
  return syncV2Enabled();
}
export function atomicPrefsEnabled(): boolean {
  return syncV2Enabled();
}
export async function readAtomicPaperRows(): Promise<unknown> {
  const owner = syncUserId();
  if (!owner) return null;
  const result = await postgrest<unknown>("/rpc/axionex_read_paper_snapshot", {method:"POST",body:"{}"});
  return result.ok && syncUserId() === owner ? result.data : null;
}

const PRESERVED_PULL_PATH = "/rpc/axionex_list_preserved";
/** Min interval between server archive pulls (the diagnostics panel refreshes every 5 s; the RPC is small but need not fire that often). */
let lastPreservedPullAt = 0;
const PRESERVED_PULL_MIN_INTERVAL_MS = 30_000;

/**
 * Pull the server's preserved archive into the local mirror.
 * `sync_conflicts` is not PostgREST-exposed, so a tab that never
 * drained the winning op can only see server archive rows through this
 * RPC — the receipt echo reaches only the tab that drained the op.
 * Called on refresh (drawings pull + diagnostics panel); throttled to
 * one RPC per 30 s unless `force` is set (tests). Non-fatal: a failed
 * pull leaves the local mirror as-is and the next refresh retries.
 * Returns false when nothing was pulled (signed out, throttled, or the
 * RPC failed).
 */
export async function pullPreservedArchive(opts?: { force?: boolean }): Promise<boolean> {
  const owner = syncUserId();
  if (!owner) return false;
  const now = Date.now();
  if (!opts?.force && now - lastPreservedPullAt < PRESERVED_PULL_MIN_INTERVAL_MS) return false;
  lastPreservedPullAt = now;
  const result = await postgrest<unknown>(PRESERVED_PULL_PATH, { method: "POST", body: "{}" });
  if (!result.ok || syncUserId() !== owner || !Array.isArray(result.data)) return false;
  const rows: PreservedEntry[] = [];
  for (const raw of result.data) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (
      typeof row.id !== "string" ||
      typeof row.table_name !== "string" ||
      typeof row.row_key !== "string" ||
      typeof row.reason !== "string" ||
      typeof row.created_at !== "string"
    ) {
      continue;
    }
    rows.push({
      id: row.id,
      table: row.table_name,
      row_key: row.row_key,
      field_key: typeof row.field_key === "string" ? row.field_key : null,
      local_content: row.local_content ?? null,
      remote_content: row.remote_content ?? null,
      base_content: row.base_content ?? null,
      local_revision: typeof row.local_revision === "number" ? row.local_revision : null,
      remote_revision: typeof row.remote_revision === "number" ? row.remote_revision : null,
      reason: row.reason,
      status: row.status === "restored" || row.status === "dismissed" ? row.status : "preserved",
      created_at: row.created_at,
      resolved_at: typeof row.resolved_at === "string" ? row.resolved_at : null,
    });
  }
  return syncPreservedFromServer(rows);
}

/** A v2 mutation (one op of an envelope). `base_content` / HLC default from the scope baseline when omitted. */
export interface AtomicMutation {
  table: SyncTable;
  /** Revision of the actual edited baseline (zero only for a new row). */
  expected_revision: number;
  row: Readonly<Record<string, unknown>>;
  base_content?: unknown;
  base_uncertain?: boolean;
  hlc_ms?: number;
  hlc_counter?: number;
  hlc_node?: string;
  kind?: "upsert" | "tombstone";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Validate a v2 envelope body (operation id + ops). */
export function readAtomicEnvelope(body: string | undefined): { p_operation_id: string; p_operations: RpcV2Op[] } | null {
  try {
    const value: unknown = JSON.parse(body ?? "");
    if (!isRecord(value) || !isUuid(value.p_operation_id) ||
        !Array.isArray(value.p_operations) || !value.p_operations.length) return null;
    for (const op of value.p_operations) {
      if (!isRecord(op) || typeof op.table !== "string" ||
          !(SYNC_TABLES as readonly string[]).includes(op.table) ||
          typeof op.base_revision !== "number" || !Number.isSafeInteger(op.base_revision) ||
          op.base_revision < 0 ||
          typeof op.hlc_ms !== "number" || typeof op.hlc_counter !== "number" ||
          typeof op.hlc_node !== "string" ||
          (op.kind !== "upsert" && op.kind !== "tombstone") ||
          !isRecord(op.row) || typeof op.row.user_id !== "string") return null;
    }
    return value as unknown as { p_operation_id: string; p_operations: RpcV2Op[] };
  } catch {
    return null;
  }
}

function atomicBody(userId: string, operationId: string, operations: readonly RpcV2Op[]): string | null {
  try {
    const body = rpcV2Body(operationId, operations);
    if (!body) return null;
    const envelope = readAtomicEnvelope(body);
    return envelope && envelope.p_operations.every(op => op.row.user_id === userId) ? body : null;
  } catch {
    return null;
  }
}

/** The table a PostgREST path writes to (`/drawings?...` -> "drawings"). */
export function tableOfPath(path: string): SyncTable | null {
  const m = /^\/([^?]+)\?/.exec(path);
  if (!m) return null;
  return (SYNC_TABLES as readonly string[]).includes(m[1]!) ? (m[1] as SyncTable) : null;
}

function nowIso(): string {
  return new Date().toISOString();
}

// ── Ack ledger ────────────────────────────────────────────────────────────
// Per-table: the last acknowledged DB write, the last local change, and the
// last error. Persisted so the diagnostics surface survives a reload — and
// so "Synced" is only ever claimed when an acknowledged write exists for
// that table. A table with no ack is "Local only", never "Synced".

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

const SYNC_ACK_KEY = "nexus:sync:ack:v1";

/** One ack-ledger key per table — concurrent acks for different tables never touch the same key. */
function ackKeyFor(userId: string, table: SyncTable): string {
  return SYNC_ACK_KEY + ":" + encodeURIComponent(outboxKeyFor(userId)) + ":" + table;
}

function emptyTableAck(): TableAck {
  return { lastAckAt: null, lastLocalChangeAt: null, lastError: null, lastErrorAt: null, acks: 0, errors: 0, lastAckDurationMs: null };
}

function readTableAck(userId: string, table: SyncTable): TableAck | null {
  const row = safeStorage.getJSON<unknown>(ackKeyFor(userId, table), null);
  return row && typeof row === "object" ? row as TableAck : null;
}

export function getTableAck(table: SyncTable): TableAck {
  const userId = getStoredSupabaseUserId();
  return (userId && readTableAck(userId, table)) || emptyTableAck();
}

export function getSyncLedger(): SyncLedger {
  const userId = getStoredSupabaseUserId();
  const tables: Record<string, TableAck> = {};
  if (!userId) return { tables };
  for (const table of SYNC_TABLES) {
    const ack = readTableAck(userId, table);
    if (ack) tables[table] = ack;
  }
  return { tables };
}

/** Clear only the owner's diagnostic telemetry. Journal entries, baselines and retry scheduling are deliberately untouched. */
export function resetSyncTelemetry(): boolean {
  const userId = getStoredSupabaseUserId();
  if (!userId) return false;
  const keys = [...SYNC_TABLES.map(table => ackKeyFor(userId, table)),
    ...safeStorage.keys().filter(key => key.startsWith(repairPrefix(userId)))];
  let ok = true;
  for (const key of keys) if (!safeStorage.removeItem(key)) ok = false;
  if (typeof window !== "undefined") window.dispatchEvent(new Event("nexus-sync-ledger"));
  if (currentSyncStatus.state === "attention") dispatchSyncStatus("local", "Diagnostic history reset; new changes are monitored");
  return ok;
}

function updateLedger(userId: string, table: SyncTable, patch: Partial<TableAck>): void {
  const prev = readTableAck(userId, table) ?? emptyTableAck();
  // The ledger is diagnostic; a full store must not break sync.
  safeStorage.setJSON(ackKeyFor(userId, table), { ...prev, ...patch });
  if(typeof window!=="undefined")window.dispatchEvent(new Event("nexus-sync-ledger"));
}

// ── Exponential backoff ───────────────────────────────────────────────────
// Unbounded (sync v2): delay doubles per consecutive failure (1s, 2s,
// 4s, …) with ±25% jitter, capped at 5 minutes. There is no
// MAX_RETRY_ATTEMPTS and no "stuck" state — a failed write keeps
// retrying forever, and a manual retry, a new write, or the browser
// coming back online resets the backoff.

export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_MAX_MS = 300_000;

/** Backoff delay for the Nth consecutive failure (0-based). Pure + testable. */
export function backoffDelayMs(attempts: number, random: () => number = Math.random): number {
  const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts));
  return Math.round(exp * (0.75 + random() * 0.5));
}

export interface RetryState {
  /** Consecutive failed drain attempts. */
  attempts: number;
  /** When the next automatic retry fires (epoch ms, 0 when none scheduled). */
  nextRetryAtMs: number;
  /** Last retry error (null when the last attempt acked). */
  lastError: string | null;
}

let retryAttempts = 0;
let nextRetryAtMs = 0;
let lastRetryError: string | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * S3 "wake at" timer (5 Dec 2026): when every queued op is blocked
 * until its own next_retry_at_ms, the drain arms one timer for the
 * earliest wake time instead of relying on a focus/online event. It
 * is separate from the backoff timer (which covers drain failures);
 * both are cleared together by resetRetryState().
 */
let wakeTimer: ReturnType<typeof setTimeout> | null = null;
/** Epoch ms the wake timer is armed for (null when no wake timer is armed). */
let wakeAtMs: number | null = null;

function clearWakeTimer(): void {
  if (wakeTimer) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
  }
  wakeAtMs = null;
}

/** When the armed wake timer will fire (null when none is armed). Test hook + diagnostics. */
export function getWakeTimerDueMs(): number | null {
  return wakeAtMs;
}

export function getRetryState(): RetryState {
  return { attempts: retryAttempts, nextRetryAtMs, lastError: lastRetryError };
}

function clearRetryTimer(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  nextRetryAtMs = 0;
  // Bughunt #3 (6 Dec 2026): this used to clear the wake timer too, so
  // arming a wake timer and then reporting the drain result in the same
  // synchronous block (drainJournal's all-blocked branch) killed the
  // wake timer before it could ever fire. The two timers are
  // independent — the backoff timer re-kicks a failed drain, the wake
  // timer re-kicks at a blocked op's retry time — so clearing one must
  // not clear the other. resetRetryState() clears both (see below).
}

/** Reset the backoff (manual retry, new write, or the browser coming online). */
export function resetRetryState(): void {
  retryAttempts = 0;
  lastRetryError = null;
  clearRetryTimer();
  clearWakeTimer();
}

function scheduleBackoffRetry(): void {
  clearRetryTimer();
  const owner = syncUserId();
  if (!owner) return;
  const delay = backoffDelayMs(retryAttempts - 1);
  nextRetryAtMs = Date.now() + delay;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    nextRetryAtMs = 0;
    if (syncUserId() === owner) void scheduleWrite(owner);
  }, delay);
}

/**
 * Feed a drain outcome into the backoff. A success resets the backoff; a
 * failure advances it and schedules the next attempt. Nothing ever stops
 * automatic retries — there is no "stuck" state in sync v2.
 */
export function notifyDrainResult(ok: boolean, error?: string): void {
  if (ok) {
    resetRetryState();
    return;
  }
  retryAttempts += 1;
  lastRetryError = error ?? "sync failed";
  scheduleBackoffRetry();
}

// ── Enqueue-time repair records ───────────────────────────────────────────
// Writes queued before the non-UUID-id fix carry a local string id
// ("red", "forex", a legacy id) into a uuid column. The journal
// validates at ENQUEUE time now (see sanitizeRowForTable): a non-UUID
// id is stripped from a name-keyed row before journalling (the database
// generates the id) and the repair is recorded — never silent — for the
// diagnostics panel.

/** A queued write the enqueue path repaired (kept visible in diagnostics). */
export interface OutboxRepair {
  table: SyncTable;
  path: string;
  /** What was fixed, e.g. 'removed non-UUID id(s): "red", "forex"'. */
  reason: string;
  at: string;
}

const OUTBOX_REPAIRS_PREFIX = "nexus:sync:repairs:v1:";
const MAX_REPAIRS = 20;

function repairPrefix(userId: string): string {
  return OUTBOX_REPAIRS_PREFIX + encodeURIComponent(outboxKeyFor(userId)) + ":";
}

function recordOutboxRepair(userId: string, table: SyncTable, path: string, reason: string): void {
  // One key per repair — no read-modify-write on a shared list.
  try {
    const key =
      repairPrefix(userId) + Date.now() + ":" + (globalThis.crypto?.randomUUID?.() ?? Math.floor(Math.random() * 1e9));
    safeStorage.setItem(
      key,
      JSON.stringify({ table, path, reason, at: nowIso() } satisfies OutboxRepair),
    );
  } catch {
    // Diagnostic only — a full store must not break sync.
  }
}

/** Queued-write repairs this browser has made (newest first, capped at 20). */
export function listOutboxRepairs(): OutboxRepair[] {
  const userId = getStoredSupabaseUserId();
  if (!userId) return [];
  const prefix = repairPrefix(userId);
  const out: OutboxRepair[] = [];
  try {
    for (const key of safeStorage.keys()) {
      if (!key.startsWith(prefix)) continue;
      try {
        const parsed: unknown = JSON.parse(safeStorage.getItem(key) ?? "");
        if (parsed && typeof parsed === "object" && typeof (parsed as OutboxRepair).at === "string") {
          out.push(parsed as OutboxRepair);
        }
      } catch {
        // One corrupt repair record must not hide the rest.
      }
    }
  } catch {
    return [];
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_REPAIRS);
}

// ── Journal / drain ───────────────────────────────────────────────────────
// The v2 journal (services/sync/journal.ts) is the only queue. The drain
// is single-flight under the navigator.locks drain lock; ops for the
// SAME row drain in enqueue order; different rows may drain in small
// batches (v1 stays sequential). The RPC is the only write path —
// legacy direct PostgREST upserts are deleted.

const writeTails = new Map<string, Promise<unknown>>();

async function withOutboxLock(name: string, work: () => boolean | Promise<boolean>): Promise<boolean> {
  return navigator.locks ? navigator.locks.request(name, work) : work();
}

function scheduleWrite(userId: string): Promise<boolean> {
  const key = outboxKeyFor(userId);
  const existing = writeTails.get(key);
  if (existing) return existing as Promise<boolean>;
  const result = Promise.resolve().then(() =>
    withOutboxLock(key + ":drain", () => drainJournal(userId)),
  ).catch(() => false);
  writeTails.set(key, result);
  void result.finally(() => { if (writeTails.get(key) === result) writeTails.delete(key); });
  return result;
}

/**
 * Record a server ack: update the per-scope baseline to the MERGED
 * content the server returned (never the locally-sent content), record
 * the collection receipt for the 13 Phase-2 tables, and update the ack
 * ledger. Returns false when the ack could not be stored durably — the
 * caller must then keep the op in the journal (a lost ack is re-sent
 * with the same op_id and the server returns the stored receipt).
 */
function recordAckedOp(userId: string, op: SyncOp, result: RpcV2OpResult): boolean {
  if (op.table !== "drawings" && op.table !== "chart_preferences" && !PAPER_TABLES.has(op.table)) {
    const row = { ...op.row, revision: result.revision };
    if (!recordCollectionReceipt(outboxKeyFor(userId), op.table, row)) return false;
  }
  if (!recordBaseline(op.row_key, {
    server_revision: result.revision,
    hlc_ms: result.hlc_ms,
    hlc_counter: result.hlc_counter,
    hlc_node: op.hlc_node,
    content: result.content ?? null,
  })) return false;
  // The server archived a losing version for review — mirror it locally
  // immediately so diagnostics shows it without a server round trip.
  // `archived_content` is the loser's content (the op's own content when
  // the op lost, the remote content when the op won a merge).
  if (result.archived && result.archived_content !== undefined) {
    recordPreserved({
      id: result.archived_id ?? `rpc-${op.id}`,
      table: op.table,
      row_key: op.row_key,
      field_key: result.archived_field_key ?? null,
      local_content: result.archived_content,
      remote_content: result.content,
      base_content: op.base_content,
      local_revision: null,
      remote_revision: result.revision,
      reason: result.archived_reason ?? "same-row-both-edited",
      created_at: new Date().toISOString(),
    });
  }
  const startedAt = op.enqueued_at;
  const ackPatch: Partial<TableAck> = {
    lastAckAt: nowIso(),
    lastError: null,
    acks: ((readTableAck(userId, op.table)?.acks ?? 0) + 1),
  };
  if (startedAt > 0) ackPatch.lastAckDurationMs = Date.now() - startedAt;
  updateLedger(userId, op.table, ackPatch);
  return true;
}

/** Identical deterministic attention failures before an op is parked (bughunt #2, 6 Dec 2026). */
export const ATTENTION_PARK_AFTER = 5;

/** HTTP statuses the drain can see that mean "cannot be applied as written" (attention, never dead-lettered). */
const ATTENTION_STATUSES = new Set([400, 401, 403, 404, 409, 413, 422, 42501]);

/**
 * Drain the journal oldest-first (per-row order preserved). One op per
 * RPC call, except a paper envelope (ops sharing a group_id), which is
 * sent as one call. Retryable failures (offline, 429, 5xx) back off
 * and stop the drain; attention failures (42501 owner check, 22023
 * malformed envelope, op-id-reuse 409) mark the op `attention` and are
 * SKIPPED for ordering — one malformed op can never stall the queue —
 * while staying listed as pending until resolved.
 */
/** A-018: a provider for the current chart-preference snapshot, so a
 * queued prefs op can be refreshed from the latest local state at
 * drain time (see `refreshPrefsOp`). Registered by
 * useSupabasePrefsSync — a callback, not an import, because the
 * prefs hook imports this module and the reverse would cycle. The
 * store is localStorage-backed, so the provider stays valid even
 * after the hook unmounts. Null = no provider registered (the op
 * goes out as queued, the pre-A-018 behaviour). */
let prefsSnapshotProvider: (() => Record<string, unknown> | null) | null = null;
export function registerPrefsSnapshotProvider(fn: (() => Record<string, unknown> | null) | null): void {
  prefsSnapshotProvider = fn;
}

/** A-021 (arming fix, 3 Dec 2026): whether this page lifetime has
 * established the chart-preferences baseline — the mount pull has
 * seen the server prefs row (or confirmed there is none) and merged
 * it into the local state. Set once by useSupabasePrefsSync (and by
 * the boot migration when it confirms the cloud holds no prefs row);
 * NEVER cleared, not even on unmount.
 *
 * The first version of this gate asked a provider registered by the
 * hook and treated "no provider" as hydrated — which left two arming
 * gaps, both proven from the op log: (1) BEFORE the hook mounts, a
 * prefs op enqueued + drained during boot (the boot migration's
 * upload, a timeframe save) went out base-uncertain because no
 * provider was registered yet; (2) AFTER unmount, the effect cleanup
 * unregistered the provider, so a leftover queued op flushed
 * base-uncertain after the window closed (00:45:08 IST, ~4 min
 * after close — the A-018 second-strike shape). The provider was
 * also a single module slot shared by the two hook instances
 * (TradingPage + ChartPanel), so one instance's unmount disarmed the
 * gate while the other was still mounted. A module flag set once and
 * never cleared closes both gaps: the drain defers a base-uncertain
 * prefs op until the flag is set, no matter when the op was enqueued
 * or whether the hook is mounted (see drainJournal).
 *
 * A-025 (3 Dec 2026): the flag is set ONLY after the mount pull's
 * merge has actually landed in local state (or the cloud row was
 * confirmed absent / tombstoned) — never when the lookup merely
 * returns. The earlier version set it at lookup return, so a fresh
 * boot whose local prefs kept changing left the pull early-returning
 * forever while the flag was already true, and base-uncertain
 * all-defaults ops drained (proven live ~01:39 IST). The early-return
 * retry now reschedules with backoff until the merge lands.
 *
 * No-deadlock note: every path that can enqueue a prefs op runs on
 * the trading page, where the hook always mounts (TradingPage, and
 * ChartPanel when workspace services are on) and its mount pull
 * always runs — so the flag always gets set in a live session. The
 * boot migration marks it itself when it confirms the cloud holds
 * no row (nothing to protect; the upload IS the first row). While
 * the flag is false the deferral is bounded, not stuck: the drain
 * reports "waiting for cloud preferences to load" into the retry
 * state (diagnostics) and the sync status, and the backoff timer
 * re-kicks the drain, so the op is never dropped and drains as soon
 * as hydration lands. The server-side uncertain-base guard (A-021
 * migration) stays the backstop for any op that does go out
 * base-uncertain. */
let prefsHydrated = false;
/** True once this page lifetime has established the prefs baseline (see above). */
export function isPrefsHydrated(): boolean {
  return prefsHydrated;
}
/** Mark the prefs baseline established. Set once; never cleared (see above). */
export function markPrefsHydrated(): void {
  prefsHydrated = true;
  // S2 rebase-on-hydration (5 Dec 2026): the mount pull has just
  // established the baseline, so queued base-NULL prefs ops can
  // finally be given an observed base. Content refresh FIRST, never
  // base-only: the op's snapshot is from enqueue time (possibly
  // all-defaults), and setting the base to the fresh baseline while
  // keeping that stale snapshot would make the server merge treat
  // every default as a user change and blank the stored preset. The
  // refresh runs from the latest local snapshot (which the pull just
  // converged), then the base is set to the freshly established
  // baseline. Synchronous, and it runs before any drain can see the
  // open gate — the flag flip and the rebase are one atomic step.
  rebaseUncertainPrefsOps();
}

/**
 * Give queued base-NULL chart_preferences ops the freshly established
 * baseline as their base, with content refreshed from the latest
 * local snapshot first (see markPrefsHydrated). No-op when nothing is
 * queued, the gate is closed, or there is no session. Ops whose base
 * was already observed are untouched.
 */
export function rebaseUncertainPrefsOps(): void {
  const userId = getStoredSupabaseUserId();
  if (!userId || !prefsHydrated) return;
  const ops = listJournalOps(userId);
  if (!ops) return;
  const baseline = getBaseline(prefsScope(""));
  for (const op of ops) {
    if (op.table !== "chart_preferences" || op.base_content != null) continue;
    // Content refresh first (refreshPrefsOp reads the latest local
    // snapshot — the pull just converged it — and refuses to refresh
    // while the gate is closed, which cannot happen here: the flag
    // was set by markPrefsHydrated immediately before this call).
    const refreshed = refreshPrefsOp(op);
    persistJournalOp(userId, {
      ...refreshed,
      base_revision: baseline?.server_revision ?? 0,
      base_content: baseline?.content ?? refreshed.new_content,
      base_uncertain: false,
    });
  }
}
/** Test support only: reset the page-lifetime hydration flag between scenarios. */
export function resetPrefsHydratedForTests(): void {
  prefsHydrated = false;
}

/** A-018: refresh a queued chart_preferences op from the latest local
 * state before it is sent. A journaled op carries the snapshot from
 * when it was enqueued; when the drain was stuck (A-016's 291
 * retrying writes), that snapshot is hours stale — a fresh browser's
 * all-defaults snapshot — and the server's per-key merge lets it
 * overwrite the stored preset, because the op's HLC is newer than
 * the row's. The local store is hydrated from the server on mount,
 * so the latest snapshot preserves the stored values for every key
 * the user never touched. The op stays a FULL row (the RPC contract:
 * a partial prefs op would delete the keys it omits, and the fast
 * path applies the row wholesale) — only the values refresh. The
 * base stays as staged (it is the true merge base); the journal's
 * persisted copy is untouched, so the next drain refreshes it again. */
function refreshPrefsOp(op: SyncOp): SyncOp {
  if (op.table !== "chart_preferences" || op.kind !== "upsert" || !prefsSnapshotProvider) return op;
  // A-025: never refresh from a local snapshot that has not merged the
  // baseline yet — a fresh boot's snapshot is all defaults, and
  // refreshing a known-base op from it would send the same
  // never-observed defaults the drain gate (and the A-021 server
  // guard) exist to stop. The op goes out as queued; once the pull
  // lands, the next drain refreshes it from the converged snapshot.
  if (!isPrefsHydrated()) return op;
  const snapshot = prefsSnapshotProvider();
  if (!snapshot) return op;
  const prefs = JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>;
  return { ...op, row: { ...op.row, prefs }, new_content: prefs };
}

/** A drawings snapshot provider, mirroring the prefs one above:
 * the current local drawing for a scope (`drawing:<symbol>:<id>`),
 * or null when the scope has no local drawing. Registered by
 * useChartDrawings (the snapshot map is module-level, so the provider
 * stays valid even after the hook unmounts). Used ONLY by the
 * stale-base rebase below — the normal drain sends a drawings op's
 * content as queued; refreshing it on every send would re-order
 * per-scope edits. Null = no provider registered (the rebase falls
 * back to the op's own content). */
let drawingsSnapshotProvider: ((rowKey: string) => Record<string, unknown> | null) | null = null;
export function registerDrawingsSnapshotProvider(fn: ((rowKey: string) => Record<string, unknown> | null) | null): void {
  drawingsSnapshotProvider = fn;
}

/** Refresh a queued drawings op from the latest local drawing before
 * a rebase (same shape as refreshPrefsOp). The op stays the same
 * drawing — only the values refresh. No provider, or no local drawing
 * for the scope (it was deleted locally after the op was queued):
 * the op goes out as queued. */
function refreshDrawingOp(op: SyncOp): SyncOp {
  if (op.table !== "drawings" || op.kind !== "upsert" || !drawingsSnapshotProvider) return op;
  const latest = drawingsSnapshotProvider(op.row_key);
  if (!latest) return op;
  const drawing = JSON.parse(JSON.stringify(latest)) as Record<string, unknown>;
  return { ...op, row: { ...op.row, drawing }, new_content: drawing };
}

/**
 * Rebase a quarantined op onto the live row after a 'stale-base'
 * receipt (server migration 20261205125218). The receipt IS the pull:
 * it carries the live revision + content, so no separate fetch is
 * needed. The new op takes the live revision/content as its base and
 * the user's intent rebased per key/field against the live row
 * (rebaseContent: keys the user changed vs the old base keep the
 * local value; everything else takes live), with the content
 * refreshed from the latest local store first (refreshPrefsOp /
 * refreshDrawingOp). It mints a NEW operation id — the old id's
 * receipt is stored server-side, so reusing it would return the same
 * archived-loser receipt. It keeps the old op's seq so per-scope
 * drain order is preserved. Returns null when there is nothing to
 * rebase: a tombstone (a quarantined delete waits for the owner —
 * NEVER auto-rebased), a paper op (financial: a stale paper write
 * never auto-retries), or a rebase whose content already equals the
 * live row (the intent is already live — nothing to write).
 */
/** Max stale-base rebases built for one intent before it is parked (bughunt #5, 6 Dec 2026). */
export const REBASE_MAX_GENERATIONS = 3;

export function buildRebasedOp(op: SyncOp, receipt: RpcV2OpResult): SyncOp | null {
  if (op.kind !== "upsert" || PAPER_TABLES.has(op.table)) return null;
  const liveContent = receipt.content ?? null;
  const refreshed = op.table === "chart_preferences"
    ? refreshPrefsOp(op)
    : op.table === "drawings"
      ? refreshDrawingOp(op)
      : op;
  const rebasedContent = rebaseContent(op.base_content, refreshed.new_content, liveContent);
  if (sameJson(rebasedContent, liveContent)) return null;
  const generation = (op.rebaseGeneration ?? 0) + 1;
  const stamp = hlcNow();
  const row = op.table === "chart_preferences"
    ? { ...op.row, prefs: rebasedContent }
    : op.table === "drawings"
      ? { ...op.row, drawing: rebasedContent }
      : {
          ...op.row,
          ...(typeof rebasedContent === "object" && rebasedContent !== null && !Array.isArray(rebasedContent)
            ? (rebasedContent as Record<string, unknown>)
            : {}),
        };
  return {
    ...op,
    id: globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.floor(Math.random() * 1e9)}`,
    base_revision: receipt.revision,
    base_content: liveContent,
    base_uncertain: false,
    new_content: rebasedContent,
    row,
    hlc_ms: stamp.ms,
    hlc_counter: stamp.counter,
    hlc_node: stamp.node,
    enqueued_at: Date.now(),
    attempts: 0,
    last_error: undefined,
    next_retry_at_ms: undefined,
    attention: undefined,
    rebasedFrom: op.id,
    rebaseGeneration: generation,
    // Bughunt #5 (6 Dec 2026): without a cap, another tab moving the
    // live row on every drain would rebase this intent forever. Past
    // the cap, persist the rebased intent PARKED instead (bughunt #2):
    // it stays queued and visible, never re-sends, and the owner can
    // discard it from the sync panel. Local data is untouched.
    ...(generation > REBASE_MAX_GENERATIONS
      ? {
          parked: true,
          attention: `stale-base rebase capped after ${REBASE_MAX_GENERATIONS} generations — the row keeps changing; review in the sync panel`,
          last_error: "stale-base rebase cap",
        }
      : {}),
  };
}

async function drainJournal(userId: string): Promise<boolean> {
  // S3 (5 Dec 2026): a 401/403 attention flag is a session casualty,
  // not an op defect — the session is live again (this drain runs
  // under it), so clear those flags and retry the ops normally instead
  // of leaving them attention-blocked forever. Genuine 401/403s
  // re-attention on the next failure (one refresh, then the marker).
  const firstOps = listJournalOps(userId);
  if (firstOps) {
    for (const op of firstOps) {
      if (op.attention && /^HTTP 40[13] — session/.test(op.last_error ?? "")) {
        persistJournalOp(userId, { ...op, attention: undefined, last_error: undefined, next_retry_at_ms: undefined });
      }
    }
  }
  // S2 skip-aware deferral (5 Dec 2026): group ids the gate blocked
  // in THIS drain — skipped for the rest of the call so later groups
  // can drain; a fresh drain re-checks the gate for them.
  const gateDeferred = new Set<string>();
  let sawGateDeferred = false;
  // S3: one session refresh per drain call, not per op.
  let sessionRefreshTried = false;
  while (syncUserId() === userId) {
    const ops = listJournalOps(userId);
    if (ops === null) {
      // Corrupt journal: do not spin forever. Report it (the
      // diagnostics panel offers the quarantine recovery) and stop.
      notifyDrainResult(false, "journal is corrupt — quarantine it from the sync panel");
      return false;
    }
    if (!ops.length) {
      notifyDrainResult(true);
      if (getCurrentSyncStatus().state === "saving") {
        dispatchSyncStatus("supabase", "Queued cloud writes acknowledged");
      }
      return true;
    }
    // The head group: the leading run of ops sharing one group_id
    // (a paper envelope), or a single op. Attention ops are skipped for
    // ordering after their first failure — find the first group whose
    // ops are not all attention-blocked right now.
    let group: SyncOp[] = [];
    let groupStart = 0;
    for (let i = 0; i < ops.length; i++) {
      const candidate = ops[i]!;
      // Bughunt #2 (6 Dec 2026): a parked op never re-sends — it failed
      // deterministically N times as written. Skipped for ordering like
      // any attention op, so it can never head-block the queue.
      if (candidate.attention && candidate.parked) continue;
      if (candidate.attention && candidate.next_retry_at_ms && candidate.next_retry_at_ms > Date.now()) continue;
      // S2: a group the gate deferred earlier in this drain is skipped
      // for the rest of the call (a fresh drain re-checks the gate).
      if (gateDeferred.has(candidate.group_id ?? candidate.id)) continue;
      groupStart = i;
      const groupId = candidate.group_id ?? candidate.id;
      group = [candidate];
      for (let j = i + 1; j < ops.length; j++) {
        if ((ops[j]!.group_id ?? ops[j]!.id) === groupId) group.push(ops[j]!);
        else break;
      }
      break;
    }
    if (!group.length) {
      // Every group is blocked right now (attention, or gate-deferred
      // earlier in this drain): report it, and arm the S3 "wake at"
      // timer for the earliest blocked retry time so the drain
      // re-kicks without waiting for a focus/online event. When no
      // op carries a future retry time (gate-deferred groups have
      // none), the backoff timer is the re-kick instead.
      const wakeAt = ops
        .map((op) => op.next_retry_at_ms ?? 0)
        .filter((at) => at > Date.now())
        .sort((a, b) => a - b)[0];
      if (wakeAt) {
        armWakeTimer(userId, wakeAt);
        if (sawGateDeferred) {
          dispatchSyncStatus("retrying", "Waiting for cloud preferences to load — queued writes will send once loaded");
        } else {
          dispatchSyncStatus("attention", "1+ writes need attention — they cannot be applied as written; your data is safe locally");
        }
        notifyDrainResult(false, sawGateDeferred ? "waiting for cloud preferences to load" : "attention-blocked");
      } else if (sawGateDeferred) {
        dispatchSyncStatus("retrying", "Waiting for cloud preferences to load — queued writes will send once loaded");
        notifyDrainResult(false, "waiting for cloud preferences to load");
      } else {
        dispatchSyncStatus("attention", "1+ writes need attention — they cannot be applied as written; your data is safe locally");
        notifyDrainResult(false, "attention-blocked");
      }
      return false;
    }
    const groupId = group[0]!.group_id ?? group[0]!.id;
    // A-021: a base-uncertain prefs op (base_content null — this
    // browser never observed the server row) must not leave the
    // machine before the mount pull has seen the row. Its snapshot is
    // the browser's defaults, and the server's uncertain-base LWW
    // would let it overwrite stored values it never saw (proven 2 Dec
    // 2026 ~23:05 IST: the fresh profile's first op blanked the stored
    // preset #9092aa / #90bff926). Defer the group — the backoff retry
    // re-kicks the drain once hydrated — and leave the ops queued.
    // Ops with an observed base are unaffected: the 3-way merge
    // protects them. The gate reads the module-level hydration flag
    // (isPrefsHydrated), NOT provider registration: the flag is false
    // from page start until the mount pull lands, so it also covers
    // ops enqueued + drained before the hook mounts and ops flushed
    // after it unmounts (both proven to escape, 3 Dec 2026 ~00:32
    // and ~00:45 IST). The wait is surfaced (retry state + sync
    // status) and bounded by the backoff retry — never a silent
    // stall, never a base-uncertain send.
    const hasUncertainPrefsOp = group.some(
      (op) => op.table === "chart_preferences" && op.base_content == null,
    );
    if (hasUncertainPrefsOp && !isPrefsHydrated()) {
      // S2 skip-aware deferral (5 Dec 2026): the gate blocks THIS
      // group only — defer it for the rest of this drain and let later
      // groups drain (the old code returned false here and stalled
      // the whole queue behind one base-uncertain prefs op). The
      // group is re-checked on the next drain, and the pull watchdog
      // re-runs the mount pull until the gate opens. The gate is
      // bounded, never auto-opened on ignorance (A-021).
      gateDeferred.add(groupId);
      sawGateDeferred = true;
      continue;
    }
    // A-018: a stuck queue drains stale snapshots — refresh any prefs
    // op from the latest local state before it is sent (see
    // `refreshPrefsOp`). The persisted journal copy is untouched.
    const rpcOps = group.map((op) => opToRpc(refreshPrefsOp(op)));
    const body = rpcV2Body(groupId, rpcOps);
    if (!body) {
      // Malformed envelope (client bug): attention, never a spin.
      for (const op of group) {
        persistJournalOp(userId, { ...op, attention: "malformed envelope (client bug)", next_retry_at_ms: Date.now() + backoffDelayMs(op.attempts) });
      }
      dispatchSyncStatus("attention", "A queued write cannot be applied as written — inspect it in the sync panel");
      continue;
    }
    const result = await postgrest<unknown>(RPC_V2_PATH, { method: "POST", body });
    if (syncUserId() !== userId) return false;
    if (!result.ok) {
      const status = result.status;
      for (const affected of new Set(group.map((op) => op.table))) {
        updateLedger(userId, affected, {
          lastError: `sync failed (HTTP ${status || "offline"})`,
          lastErrorAt: nowIso(),
          errors: ((readTableAck(userId, affected)?.errors ?? 0) + 1),
        });
      }
      if (status === 0 || status === 429 || status >= 500) {
        // Retryable: back off, stop the drain, keep every op queued.
        for (const op of group) {
          persistJournalOp(userId, { ...op, attempts: op.attempts + 1, last_error: `HTTP ${status || "offline"}`, next_retry_at_ms: Date.now() + backoffDelayMs(op.attempts) });
        }
        dispatchSyncStatus("retrying", `Sync retrying — ${group.length} write(s) queued`);
        notifyDrainResult(false, status ? `HTTP ${status}` : "offline");
        return false;
      }
      if ((status === 401 || status === 403) && !sessionRefreshTried) {
        // S3 (5 Dec 2026): a 401/403 is a session failure, not an op
        // failure. One refresh through the SDK singleton, then retry
        // the op once — only if the refresh fails does the op go to
        // attention, with the "HTTP 401 — session" marker (so a later
        // drain with a live session can clear it and retry normally).
        // Never a blind retry loop: one refresh per drain call.
        sessionRefreshTried = true;
        if (await refreshSessionOnce() && syncUserId() === userId) continue;
      }
      if (ATTENTION_STATUSES.has(status)) {
        // Cannot be applied as written: mark attention, keep position,
        // keep retrying on a slower timer, do NOT head-block the queue.
        const sessionMarker = status === 401 || status === 403 ? `HTTP ${status} — session` : null;
        for (const op of group) {
          // Bughunt #2 (6 Dec 2026): a deterministic (non-session)
          // attention failure that repeats identically is a trap — the
          // op as written will never apply, so retrying it forever on
          // the 300 s backoff only burns the queue. After N identical
          // failures, park it: it stays queued and visible (one-tap
          // Discard in the sync panel), never re-sends, never
          // head-blocks, and a newer edit to the same row still drains.
          // Session 401/403s are never parked — they clear on the next
          // drain with a live session (S3), so they are not op defects.
          const sameStatus = op.attentionStatus === status;
          const attentionCount = (sameStatus ? op.attentionCount ?? 0 : 0) + 1;
          const park = !sessionMarker && attentionCount >= ATTENTION_PARK_AFTER;
          persistJournalOp(userId, {
            ...op,
            attempts: op.attempts + 1,
            attention: sessionMarker ?? `HTTP ${status} — cannot be applied as written`,
            last_error: sessionMarker ?? `HTTP ${status}`,
            attentionStatus: status,
            attentionCount,
            ...(park
              ? { parked: true, next_retry_at_ms: undefined }
              : { next_retry_at_ms: Date.now() + backoffDelayMs(op.attempts) }),
          });
        }
        dispatchSyncStatus("attention", sessionMarker
          ? `Signed out or session expired — ${group.length} write(s) waiting for sign-in; your data is safe locally`
          : "1 write needs attention — it cannot be applied as written; your data is safe locally");
        broadcastSyncEvent("attention", { table: group[0]!.table });
        continue;
      }
      // Unknown status: treat as retryable rather than dropping the op.
      notifyDrainResult(false, status ? `HTTP ${status}` : "offline");
      return false;
    }
    // An HTTP 2xx without the matching transaction receipt is not proof.
    // Retain the ops for an idempotent retry.
    if (!validRpcV2Receipt(rpcOps, result.data)) {
      notifyDrainResult(false, "RPC returned an invalid receipt");
      dispatchSyncStatus("offline", "Transaction confirmation is invalid; original changes retained");
      return false;
    }
    const receipts = result.data as RpcV2OpResult[];
    // Persist every ack BEFORE retiring the only durable copy of the op.
    // A quota failure must leave the op replayable (same op_id → the
    // server returns the stored `duplicate` receipt).
    const rebased: SyncOp[] = [];
    for (let i = 0; i < group.length; i++) {
      const op = group[i]!;
      const receipt = receipts[i]!;
      if (!recordAckedOp(userId, op, receipt)) {
        notifyDrainResult(false, "database acknowledged the write, but its local acknowledgement could not be stored");
        dispatchSyncStatus("offline", "Database accepted a write; local confirmation could not be stored. Retry synchronization.");
        return false;
      }
      // Stale-base quarantine: the server kept the live row and
      // archived the op whole. Rebase it onto the live revision (see
      // buildRebasedOp) and retry it under a new operation id — the
      // old id's receipt is stored, so reusing it would return the
      // same archived-loser receipt. The rebased op stays queued and
      // drains on the next loop pass. A quarantined delete or paper
      // op builds no rebase (buildRebasedOp returns null) and is
      // acked normally: the preserved entry waits for the owner.
      if (receipt.result === "archived-loser" && receipt.archived_reason === "stale-base") {
        const next = buildRebasedOp(op, receipt);
        if (next) {
          const already = listJournalOps(userId)?.some((o) => o.rebasedFrom === op.id);
          if (!already && !persistJournalOp(userId, next)) {
            notifyDrainResult(false, "database acknowledged the write, but the rebased retry could not be stored");
            dispatchSyncStatus("offline", "Database accepted a write; the retry could not be stored. Retry synchronization.");
            return false;
          }
          if (!already) rebased.push(next);
        }
      }
    }
    for (const op of group) {
      if (!removeJournalOp(userId, op)) {
        notifyDrainResult(false, "journal could not be updated");
        return false;
      }
    }
    for (const op of group) broadcastSyncEvent("ack", { table: op.table, scope: op.row_key });
    for (const op of rebased) broadcastSyncEvent("rebase", { table: op.table, scope: op.row_key, from: op.rebasedFrom });
    void groupStart;
  }
  // S1/S4 (5 Dec 2026): the loop only exits when the live session no
  // longer matches the drain's user — say so loudly when writes
  // remain, instead of the old silent false.
  const remaining = listJournalOps(userId);
  if (remaining && remaining.length > 0) {
    const mismatch = getMismatchedQueueOwner();
    if (mismatch) {
      const detail = mismatch.liveUserId
        ? `Signed in as a different account — ${mismatch.queued} queued write(s) belong to another session`
        : `Signed out — ${mismatch.queued} queued write(s) waiting for sign-in`;
      dispatchSyncStatus("offline", detail);
      for (const table of Object.keys(pendingOpsByTable(mismatch.storedUserId))) {
        updateLedger(mismatch.storedUserId, table as SyncTable, {
          lastError: mismatch.liveUserId ? "user-id mismatch" : "no session",
          lastErrorAt: nowIso(),
        });
      }
    }
  }
  return false;
}

/** Arm the S3 "wake at" timer: re-kick the drain at `atMs` (epoch ms). */
function armWakeTimer(userId: string, atMs: number): void {
  clearWakeTimer();
  const delay = atMs - Date.now();
  if (delay <= 0) return;
  wakeAtMs = atMs;
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    wakeAtMs = null;
    if (syncUserId() === userId) void scheduleWrite(userId);
  }, delay);
}

// ── Queue ─────────────────────────────────────────────────────────────────
// All writes translate into v2 journal ops. The legacy direct PostgREST
// upserts (`/drawings?on_conflict=…`, `/chart_preferences?on_conflict=…`)
// are deleted: the RPC is the only write path.

/** Strip server-assigned columns from a caller-built row before journalling. */
function stripServerColumns(row: Record<string, unknown>): Record<string, unknown> {
  const { revision: _r, hlc_ms: _hm, hlc_counter: _hc, hlc_node: _hn, last_op_id: _lo, last_device: _ld, ...rest } = row;
  void _r; void _hm; void _hc; void _hn; void _lo; void _ld;
  return rest;
}

/** Translate a legacy PostgREST upsert path+body into v2 ops (one per row). */
function translateLegacyWrite(userId: string, path: string, init: { method: "POST" | "DELETE"; body?: string }): SyncOp[] | null {
  const table = tableOfPath(path);
  if (!table) return null;
  if (init.method === "DELETE") {
    // Hard DELETEs are retired: a delete is a tombstone op. The filter
    // must carry simple `key=eq.value` pairs for the row identity.
    const query = path.split("?")[1] ?? "";
    const row: Record<string, unknown> = { user_id: userId };
    for (const pair of query.split("&")) {
      const m = /^([^=]+)=eq\.(.+)$/.exec(decodeURIComponent(pair));
      if (m) row[m[1]!] = decodeURIComponent(m[2]!);
    }
    const scope = scopeForTableRow(table, row);
    if (!scope) return null;
    const op = buildOp(table, row, null, "tombstone");
    return op ? [op] : null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(init.body ?? "null");
  } catch {
    return null;
  }
  const rows = (Array.isArray(parsed) ? parsed : [parsed]) as Array<Record<string, unknown>>;
  if (!rows.length || rows.some((r) => !r || typeof r !== "object" || r.user_id !== userId)) return null;
  const ops: SyncOp[] = [];
  for (const rawRow of rows) {
    const clean = stripServerColumns(rawRow);
    const sanitized = sanitizeRowForTable(table, clean);
    const row = sanitized?.row ?? clean;
    if (sanitized) recordOutboxRepair(userId, table, path, `removed non-UUID id(s): ${sanitized.removedIds.map((id) => `"${id}"`).join(", ")}`);
    const op = buildOp(table, row, contentForTableRow(table, row), row.deleted_at ? "tombstone" : "upsert");
    if (!op) return null;
    ops.push(op);
  }
  return ops;
}

/** Durably enqueue ops and drain. Shared by the async and sync paths. */
function enqueueOps(userId: string, ops: SyncOp[]): boolean {
  for (const op of ops) {
    if (!persistJournalOp(userId, op)) {
      dispatchSyncStatus("offline", "Browser storage rejected a new sync operation. Previously queued changes are retained.");
      return false;
    }
  }
  for (const affected of new Set(ops.map((op) => op.table))) {
    updateLedger(userId, affected, { lastLocalChangeAt: nowIso() });
  }
  return true;
}

async function queueWrite(userId: string, path: string, init: { method: "POST" | "DELETE"; body?: string; headers?: { Prefer: string } }): Promise<boolean> {
  if (!syncV2Enabled()) {
    dispatchSyncStatus("offline", "Sync v2 is disabled — changes stay local");
    return false;
  }
  // A v2 envelope body (from queueAtomicMutations) carries its ops already.
  let ops: SyncOp[] | null = null;
  if (path === RPC_V2_PATH) {
    const envelope = readAtomicEnvelope(init.body);
    if (!envelope) return false;
    ops = envelope.p_operations.map((rpcOp) => {
      return {
        v: 2 as const,
        id: envelope.p_operation_id,
        table: rpcOp.table,
        row_key: scopeForTableRow(rpcOp.table, rpcOp.row) ?? `${rpcOp.table}:unknown`,
        kind: rpcOp.kind,
        base_revision: rpcOp.base_revision,
        base_content: rpcOp.base_content,
        new_content: contentForTableRow(rpcOp.table, rpcOp.row),
        row: rpcOp.row,
        hlc_ms: rpcOp.hlc_ms,
        hlc_counter: rpcOp.hlc_counter,
        hlc_node: rpcOp.hlc_node,
        enqueued_at: Date.now(),
        seq: 0,
        tab: "atomic",
        attempts: 0,
        group_id: envelope.p_operation_id,
      } satisfies SyncOp;
    });
    // One op per call for single-op envelopes; a paper envelope shares
    // the operation id as its group. Ops need distinct journal keys:
    // sequence them in enqueue order.
    const baseSeq = Date.now();
    ops.forEach((op, i) => { op.seq = baseSeq + i; });
  } else {
    ops = translateLegacyWrite(userId, path, init);
  }
  if (!ops || !ops.length) return false;
  if (getStoredSupabaseUserId() !== userId) return false;
  if (!enqueueOps(userId, ops)) return false;
  // A new write is a reason to retry: reset the backoff and drain now.
  if (syncUserId() !== userId) return false;
  resetRetryState();
  const drained = await scheduleWrite(userId);
  return drained;
}

/**
 * G4: synchronously enqueue a write into the durable journal — same entry
 * shape as `queueWrite`, but with NO lock and NO drain attempt, so it can
 * run on `pagehide`/`beforeunload`/unmount and be back before the page
 * dies. The async `queueWrite` used to await `navigator.locks.request`
 * before it persisted: on a fast reload/close the page could be
 * discarded before the lock callback ran, so the pending write was never
 * even queued — a drawing drag that ends right before a reload was lost
 * exactly this way (verified live: the drag was in localStorage, the
 * cloud stayed at 0 rows). The reloaded page's retry loop
 * (`startSyncRetryLoop`) drains whatever this persisted, so the write
 * still reaches the cloud.
 *
 * Per-entry keys remove the old trade-off: two tabs appending in the
 * same instant write *different* keys, so neither can clobber the
 * other's write — no lock is needed on the append path at all, sync or
 * async. The drain side still serializes under its lock.
 * Only unload flushes use this — the normal path keeps the drain lock.
 */
export function enqueueWriteSync(userId: string, path: string, init: { method: "POST" | "DELETE"; body?: string; headers?: { Prefer: string } }): boolean {
  if (!syncV2Enabled()) return false;
  let ops: SyncOp[] | null = null;
  if (path === RPC_V2_PATH) {
    const envelope = readAtomicEnvelope(init.body);
    if (!envelope) return false;
    const baseSeq = Date.now();
    ops = envelope.p_operations.map((rpcOp, i) => ({
      v: 2 as const,
      id: envelope.p_operation_id,
      table: rpcOp.table,
      row_key: scopeForTableRow(rpcOp.table, rpcOp.row) ?? `${rpcOp.table}:unknown`,
      kind: rpcOp.kind,
      base_revision: rpcOp.base_revision,
      base_content: rpcOp.base_content,
      new_content: contentForTableRow(rpcOp.table, rpcOp.row),
      row: rpcOp.row,
      hlc_ms: rpcOp.hlc_ms,
      hlc_counter: rpcOp.hlc_counter,
      hlc_node: rpcOp.hlc_node,
      enqueued_at: Date.now(),
      seq: baseSeq + i,
      tab: "atomic",
      attempts: 0,
      group_id: envelope.p_operation_id,
    }) satisfies SyncOp);
  } else {
    ops = translateLegacyWrite(userId, path, init);
  }
  try {
    if (!ops || !ops.length) return false;
    if (getStoredSupabaseUserId() !== userId) return false;
    // One atomic setItem under a per-entry key: two tabs flushing on
    // pagehide at the same instant write different keys and cannot
    // clobber each other. The write is durable before this returns —
    // the G4 fast-reload guarantee, unchanged.
    if (!enqueueOps(userId, ops)) return false;
    if (syncUserId() !== userId) return true;
    // Best-effort drain: fire-and-forget — the entry is already durable,
    // so it is safe for this to die with the page (the reloaded page's
    // retry loop drains it). This keeps SPA navigations prompt: without
    // it an unmount flush would sit until the next write or page load.
    resetRetryState();
    void scheduleWrite(userId);
    return true;
  } catch {
    return false;
  }
}

/** Build v2 ops from AtomicMutations, filling base/HLC from the scope baseline when omitted. */
function mutationsToOps(operations: readonly AtomicMutation[]): RpcV2Op[] | null {
  const ops: RpcV2Op[] = [];
  for (const mutation of operations) {
    const scope = scopeForTableRow(mutation.table, mutation.row);
    if (!scope) return null;
    const baseline = getBaseline(scope);
    const stamp = hlcNow();
    ops.push({
      table: mutation.table,
      row: stripServerColumns(mutation.row as Record<string, unknown>),
      base_revision: mutation.expected_revision,
      base_content: mutation.base_content ?? baseline?.content ?? null,
      hlc_ms: mutation.hlc_ms ?? stamp.ms,
      hlc_counter: mutation.hlc_counter ?? stamp.counter,
      hlc_node: mutation.hlc_node ?? stamp.node,
      kind: mutation.kind ?? (mutation.row.deleted_at ? "tombstone" : "upsert"),
    });
  }
  return ops;
}

/** Atomic delivery never falls back to independent table writes. The caller supplies the operation UUID and the observed bases. */
export function queueAtomicMutations(operationId: string, operations: readonly AtomicMutation[]): Promise<boolean> {
  const owner = getStoredSupabaseUserId();
  if (!owner || !syncV2Enabled()) return Promise.resolve(false);
  const rpcOps = mutationsToOps(operations);
  const body = rpcOps ? atomicBody(owner, operationId, rpcOps) : null;
  if (!body) return Promise.resolve(false);
  return queueWrite(owner, RPC_V2_PATH, { method: "POST", body });
}

/** True only when the complete atomic envelope is durably queued. */
export function queueAtomicMutationsSync(operationId: string, operations: readonly AtomicMutation[]): boolean {
  const owner = getStoredSupabaseUserId();
  if (!owner || !syncV2Enabled()) return false;
  const rpcOps = mutationsToOps(operations);
  const body = rpcOps ? atomicBody(owner, operationId, rpcOps) : null;
  return !!body && enqueueWriteSync(owner, RPC_V2_PATH, { method: "POST", body });
}

/**
 * Explicit owner discard of one queued write — the only exit from the
 * journal besides a server ack. Guarded: a row with no acked cloud copy
 * can never be discarded (that would lose the only upload). The discard
 * is reported to the server op log with result 'discarded-by-owner'
 * (best-effort; the local removal is what matters).
 */
export async function discardQueuedWrite(opId: string): Promise<boolean> {
  const userId = syncUserId();
  if (!userId) return false;
  const result = discardJournalOp(userId, opId);
  if (!result.ok) return false;
  try {
    await postgrest<unknown>("/rpc/axionex_log_discarded_op", {
      method: "POST",
      body: JSON.stringify({ p_operation_id: opId }),
    });
  } catch {
    // Best-effort server log; the local discard already happened.
  }
  broadcastSyncEvent("discard", { opId });
  return true;
}

/** Unknown/corrupt queue state is not proof that an account is writable. */
export function paperOutboxState(): "clear" | "pending" | "blocked" {
  const owner = getStoredSupabaseUserId();
  if (!owner) return "blocked";
  const rows = listJournalOps(owner);
  if (!rows) return "blocked";
  return rows.some(op => PAPER_TABLES.has(op.table)) ? "pending" : "clear";
}

/** Null is an unreadable queue, not an empty queue. */
export function pendingSupabaseWritesChecked(): number | null {
  const owner = getStoredSupabaseUserId();
  if (!owner) return 0;
  const rows = listJournalOps(owner);
  return rows ? rows.length : null;
}
export function pendingSupabaseWrites(): number {
  return pendingSupabaseWritesChecked() ?? 0;
}

/** Pending writes for one table (the diagnostics surface breaks it down). */
export function pendingWritesByTable(): Record<string, number> {
  const owner = getStoredSupabaseUserId();
  if (!owner) return {};
  return pendingOpsByTable(owner);
}

/** Journal ops for one scope (the v2 replacement for the old pending map). */
export function pendingOpsForScope(scope: string): SyncOp[] {
  const owner = getStoredSupabaseUserId();
  if (!owner) return [];
  return journalOpsForScope(owner, scope);
}

/** Manual retry: resets the backoff and drains immediately. */
export function retrySupabaseWrites(): Promise<boolean> {
  const mismatch = getMismatchedQueueOwner();
  if (mismatch) {
    // S1/S4 (5 Dec 2026): the queue belongs to a stored user id with
    // no live session for it — the drain cannot run, so say so loudly
    // instead of returning false silently (the 291 stall reported
    // "saving" for days while the drain never attempted anything).
    const detail = mismatch.liveUserId
      ? `Signed in as a different account — ${mismatch.queued} queued write(s) belong to another session`
      : `Signed out — ${mismatch.queued} queued write(s) waiting for sign-in`;
    dispatchSyncStatus("offline", detail);
    for (const table of Object.keys(pendingOpsByTable(mismatch.storedUserId))) {
      updateLedger(mismatch.storedUserId, table as SyncTable, {
        lastError: mismatch.liveUserId ? "user-id mismatch" : "no session",
        lastErrorAt: nowIso(),
      });
    }
    return Promise.resolve(false);
  }
  const owner = syncUserId();
  if (!owner || !isSupabaseConfigured()) return Promise.resolve(false);
  resetRetryState();
  return scheduleWrite(owner);
}

/**
 * S1/S4 (5 Dec 2026): the single function drain and display agree on.
 * The journal is partitioned by the STORED user id (the enqueue
 * partition), while the drain can only send under the LIVE session.
 * When the stored id holds queued ops but the live session belongs to
 * someone else — or to no one (expired token) — the queue cannot drain
 * and must be surfaced, never silently skipped and never auto-deleted.
 * Returns null when the queue owner matches the live session (or the
 * queue is empty).
 */
export function getMismatchedQueueOwner(): { storedUserId: string; liveUserId: string | null; queued: number } | null {
  const stored = getStoredSupabaseUserId();
  if (!stored) return null;
  const queued = pendingSupabaseWrites();
  if (!queued) return null;
  const live = syncUserId();
  if (live === stored) return null;
  return { storedUserId: stored, liveUserId: live, queued };
}

/** Queued chart_preferences ops that never observed the server row (the gate-blocked head ops). */
export function countBaseUncertainPrefsOps(): number {
  const owner = getStoredSupabaseUserId();
  if (!owner) return 0;
  const ops = listJournalOps(owner);
  if (!ops) return 0;
  return ops.filter((op) => op.table === "chart_preferences" && op.base_content == null).length;
}

/**
 * Start the automatic retry loop: drains on start, retries with
 * exponential backoff after failures, and drains immediately when the
 * browser comes back online. Returns a stop function. The loop is cheap
 * when idle (no timer while the journal is empty and no backoff is armed).
 * Call once per page load (the prefs-sync hook owns it).
 */
export function startSyncRetryLoop(): () => void {
  let stopped = false;
  const onOnline = () => {
    if (stopped) return;
    resetRetryState();
    void retrySupabaseWrites();
  };
  const kick = () => {
    if (stopped) return;
    if (pendingSupabaseWrites() > 0) void retrySupabaseWrites();
  };
  const onStorage = (event: StorageEvent) => {
    const owner = syncUserId();
    if (!owner || !event.key || !event.newValue || !event.key.startsWith(journalEntryPrefix(owner)) || retryTimer) return;
    void scheduleWrite(owner);
  };
  const onBroadcast = (event: MessageEvent) => {
    const owner = syncUserId();
    if (!owner || stopped) return;
    const type = (event.data as { type?: string } | null)?.type;
    if (type === "ack" || type === "attention" || type === "discard") void scheduleWrite(owner);
  };
  let channel: BroadcastChannel | null = null;
  try {
    if (typeof window !== "undefined" && "BroadcastChannel" in window) {
      channel = new BroadcastChannel(SYNC_BROADCAST_CHANNEL);
      channel.addEventListener("message", onBroadcast);
    }
  } catch {
    channel = null;
  }
  const onFocus = () => { if (!retryTimer) kick(); };
  kick();
  if (typeof window !== "undefined") {
    window.addEventListener("online", onOnline);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
  }
  return () => {
    stopped = true;
    clearRetryTimer();
    clearWakeTimer();
    channel?.close();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
    }
  };
}

// ── Drawings ──────────────────────────────────────────────────────────────

export interface SupabaseDrawingRow {
  id: string;
  user_id: string;
  symbol: string;
  timeframe: string;
  drawing_id: string;
  drawing: DrawingLine;
  revision: number;
  deleted_at: string | null;
  updated_at: string;
  hlc_ms?: number;
  hlc_counter?: number;
  hlc_node?: string;
  last_op_id?: string | null;
  last_device?: string | null;
}

/** One drawing to upsert. The revision is server-assigned in sync v2 — callers no longer stamp one. */
export interface DrawingUpsert {
  drawing: DrawingLine;
  deleted?: boolean;
}

async function saveDrawings(symbol: string, timeframe: string, rows: DrawingUpsert[], onlyMissing = false): Promise<boolean> {
  const userId = getStoredSupabaseUserId();
  if (!userId) return false;
  if (!rows.length) return true;
  const updatedAt = new Date().toISOString();
  void onlyMissing; // v2 note: insert-only is enforced by the op's base (base_revision 0 + base_uncertain) — a stale insert merges, never overwrites blindly.
  return queueWrite(userId, "/drawings?on_conflict=user_id,symbol,drawing_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(rows.map(({ drawing }) => ({
      user_id: userId,
      symbol,
      timeframe,
      drawing_id: drawing.id,
      drawing,
      deleted_at: null,
      updated_at: updatedAt,
    }))),
  });
}

/** G4: the unload-flush twin of `saveDrawings` — enqueues synchronously (see `enqueueWriteSync`). */
function saveDrawingsSync(symbol: string, timeframe: string, rows: DrawingUpsert[]): boolean {
  const userId = getStoredSupabaseUserId();
  if (!userId) return false;
  if (!rows.length) return true;
  const updatedAt = new Date().toISOString();
  return enqueueWriteSync(userId, "/drawings?on_conflict=user_id,symbol,drawing_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(rows.map(({ drawing, deleted }) => ({
      user_id: userId,
      symbol,
      timeframe,
      drawing_id: drawing.id,
      drawing,
      deleted_at: deleted ? updatedAt : null,
      updated_at: updatedAt,
    }))),
  });
}

export const supabaseDrawings = {
  /**
   * Load all drawings for a symbol, including tombstones (a tombstoned row
   * means "deleted on another device" — the caller must drop the local
   * copy, not treat it as a live drawing). Returns null when sync is
   * unavailable. There is deliberately NO stale-load guard here: the
   * caller merges by baseline (see mergeRemoteDrawings), so a pending
   * local write is preserved and a cloud change is detected and merged
   * — a guard would hide exactly the changes that need merging.
   */
  async list(symbol: string): Promise<SupabaseDrawingRow[] | null> {
    const userId = syncUserId();
    if (!userId) return null;
    const rows:SupabaseDrawingRow[]=[];
    const pageSize=500;
    let cursor:string|undefined;
    const path=`/drawings?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}&select=id,user_id,symbol,timeframe,drawing_id,drawing,revision,deleted_at,updated_at,hlc_ms,hlc_counter,hlc_node,last_op_id,last_device&order=id.asc&limit=${pageSize}`;
    for(;;){
      const result=await postgrest<SupabaseDrawingRow[]>(path+(cursor?"&id=gt."+encodeURIComponent(cursor):""),{method:"GET"});
      if(!result.ok||syncUserId()!==userId||!Array.isArray(result.data))return null;
      rows.push(...result.data);
      if(result.data.length<pageSize)break;
      const next=result.data[result.data.length-1]?.id;
      // A malformed or non-advancing cursor must never be treated as a complete read.
      if(!next||next===cursor)return null;
      cursor=next;
    }
    return rows.sort((a,b)=>(a.updated_at??"").localeCompare(b.updated_at??""));
  },

  /** Upsert one drawing (insert or overwrite by user+symbol+drawing_id). */
  upsert(symbol: string, timeframe: string, drawing: DrawingLine): Promise<boolean> {
    return saveDrawings(symbol, timeframe, [{ drawing }]);
  },

  /** Commit a batch of debounced edits in one database statement. */
  upsertMany(symbol: string, timeframe: string, rows: DrawingUpsert[]): Promise<boolean> {
    return saveDrawings(symbol, timeframe, rows);
  },

  insertMissing(symbol: string, timeframe: string, rows: DrawingUpsert[]): Promise<boolean> {
    return saveDrawings(symbol, timeframe, rows, true);
  },

  /**
   * G4: the unload-flush twin of `upsertMany` — enqueues synchronously
   * (see `enqueueWriteSync`). Returns true when the write is durably in
   * the journal; the reloaded page's retry loop drains it. "Saved" here
   * means queued, not acked — callers must not report it as cloud-saved.
   */
  upsertManySync(symbol: string, timeframe: string, rows: DrawingUpsert[]): boolean {
    return saveDrawingsSync(symbol, timeframe, rows);
  },

  /**
   * Delete one drawing by id (symbol-scoped when known). This is a
   * TOMBSTONE, not a hard delete: the row is upserted with `deleted_at`
   * set, so the deletion propagates to other devices and a stale queued
   * save cannot resurrect the drawing. `drawing` is the last-known
   * content (the `drawing` column is NOT NULL); when unknown a minimal
   * `{ id }` stub is stored — tombstoned rows are filtered out on load,
   * so the stub is never rendered.
   */
  async remove(symbol: string | null, drawingId: string, drawing?: DrawingLine, timeframe = ""): Promise<boolean> {
    const userId = getStoredSupabaseUserId();
    if (!userId) return false;
    const at = new Date().toISOString();
    return queueWrite(userId, "/drawings?on_conflict=user_id,symbol,drawing_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([{
        user_id: userId,
        symbol: symbol ?? "",
        timeframe,
        drawing_id: drawingId,
        drawing: drawing ?? { id: drawingId },
        deleted_at: at,
        updated_at: at,
      }]),
    });
  },

  /**
   * Delete every drawing for a symbol (tombstone upsert, one batch).
   * `rows` are the drawings to tombstone.
   */
  async clear(symbol: string, rows: DrawingUpsert[], timeframe = ""): Promise<boolean> {
    const userId = getStoredSupabaseUserId();
    if (!userId) return false;
    if (!rows.length) return true;
    const at = new Date().toISOString();
    const results:Promise<boolean>[]=[];
    for(const batch of drawingBatches(rows))results.push(queueWrite(userId, "/drawings?on_conflict=user_id,symbol,drawing_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(batch.map(({ drawing }) => ({
        user_id: userId,
        symbol,
        timeframe,
        drawing_id: drawing.id,
        drawing,
        deleted_at: at,
        updated_at: at,
      }))),
    }));
    return (await Promise.all(results)).every(Boolean);
  },
};

// ── Chart preferences ─────────────────────────────────────────────────────

export interface SupabasePrefsRow {
  prefs: Record<string, unknown>;
  revision: number;
  deleted_at: string | null;
  hlc_ms?: number;
  hlc_counter?: number;
  hlc_node?: string;
}

export const supabasePrefs = {
  /** Load saved chart preferences for a symbol, with its revision. Null when unavailable. */
  async load(symbol: string): Promise<SupabasePrefsRow | null> {
    return (await supabasePrefs.lookup(symbol)) ?? null;
  },

  /**
   * Undefined means the lookup failed. Null means no row exists.
   * Sync v2 note: the old `hasPending` deferral is deleted — a pending
   * journal op must never hide the cloud row, because the server merge
   * (not a load-time guard) is what reconciles the two. The caller
   * merges the remote row against its baseline.
   */
  async lookup(symbol: string): Promise<SupabasePrefsRow | null | undefined> {
    const userId = syncUserId();
    if (!userId) return undefined;
    const result = await postgrest<{ prefs: Record<string, unknown>; revision: number; deleted_at: string | null; hlc_ms?: number; hlc_counter?: number; hlc_node?: string }[]>(
      `/chart_preferences?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}&select=prefs,revision,deleted_at,hlc_ms,hlc_counter,hlc_node`,
      { method: "GET" },
    );
    if (!result.ok || syncUserId() !== userId || !Array.isArray(result.data)) return undefined;
    if (result.data.length === 0) return null;
    const row = result.data[0]!;
    return {
      prefs: row.prefs ?? {},
      revision: typeof row.revision === "number" ? row.revision : 1,
      deleted_at: row.deleted_at ?? null,
      hlc_ms: row.hlc_ms,
      hlc_counter: row.hlc_counter,
      hlc_node: row.hlc_node,
    };
  },

  /** Save chart preferences for a symbol (upsert by user+symbol). The revision is server-assigned. */
  async save(symbol: string, prefs: Record<string, unknown>, onlyMissing = false): Promise<boolean> {
    const userId = getStoredSupabaseUserId();
    if (!userId) return false;
    void onlyMissing;
    return queueWrite(userId,
      "/chart_preferences?on_conflict=user_id,symbol",
      {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({
          user_id: userId,
          symbol,
          prefs,
          deleted_at: null,
          updated_at: new Date().toISOString(),
        }),
      },
    );
  },

  /**
   * G4: the unload-flush twin of `save` — enqueues synchronously (see
   * `enqueueWriteSync`). Returns true when the write is durably in the
   * journal; "saved" here means queued, not acked.
   */
  saveSync(symbol: string, prefs: Record<string, unknown>): boolean {
    const userId = getStoredSupabaseUserId();
    if (!userId) return false;
    return enqueueWriteSync(userId,
      "/chart_preferences?on_conflict=user_id,symbol",
      {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({
          user_id: userId,
          symbol,
          prefs,
          deleted_at: null,
          updated_at: new Date().toISOString(),
        }),
      },
    );
  },
};

// ── Generic rows (Phase 2 tables) ─────────────────────────────────────
// The same durable journal, extended to every synced table. Callers in
// `services/persistence.ts` own the row shapes, the local cache, and the
// tombstone discipline; this layer only moves rows through the journal.
// Rows are plain JSON objects; `user_id` is always the Supabase
// user id (the RLS policies reject anything else).

export const supabaseRows = {
  /**
   * List rows for a table. `query` is the PostgREST query string after the
   * table name (e.g. `user_id=eq.…&select=*`). Returns null when sync is
   * unavailable. There is deliberately NO stale-load guard here: the
   * caller (SyncedCollection.load) merges by baseline, so a pending
   * local write is preserved and a cloud change is merged — a guard
   * would hide exactly the changes that need merging.
   */
  async list<T extends Record<string, unknown>>(table: SyncTable, query: string): Promise<T[] | null> {
    const userId = syncUserId();
    if (!userId) return null;
    const result = await postgrest<T[]>(`/${table}?${query}`, { method: "GET" });
    if (!result.ok || syncUserId() !== userId || !Array.isArray(result.data)) return null;
    return result.data;
  },

  /**
   * Upsert rows (insert or overwrite by the `on_conflict` key). The write
   * goes through the durable journal, so it is retried in order when
   * offline and acked only after the database accepts it. Returns false
   * when there is no signed-in owner.
   */
  async upsert(table: SyncTable, rows: Record<string, unknown>[], onConflict: string): Promise<boolean> {
    const userId = getStoredSupabaseUserId();
    if (!userId || !rows.length) return false;
    return queueWrite(userId, `/${table}?on_conflict=${onConflict}`, {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(rows),
    });
  },

  /**
   * Delete rows matching a PostgREST filter (e.g. `user_id=eq.…&id=eq.…`).
   * Sync v2: a delete is a tombstone op, never a hard DELETE — the row
   * is marked deleted_at so the deletion propagates and a stale queued
   * save cannot resurrect it.
   */
  async remove(table: SyncTable, filter: string): Promise<boolean> {
    const userId = getStoredSupabaseUserId();
    if (!userId) return false;
    return queueWrite(userId, `/${table}?${filter}`, { method: "DELETE" });
  },
};
