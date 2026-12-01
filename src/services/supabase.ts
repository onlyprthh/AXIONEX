import { drawingBatches } from "../lib/drawing-batches.ts";
import { bumpRevision, drawingScope, observeRevision, prefsScope, recordRevisionBatch } from "./revisions.ts";
/**
 * Supabase client for chart autosave (drawings + chart preferences) and the
 * Nexus sync engine (Phase 4).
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
 * Phase 4 sync engine (this file):
 *  - EXPONENTIAL BACKOFF with jitter for the outbox retry (replaces the
 *    fixed 30 s interval). After MAX_RETRY_ATTEMPTS consecutive failures
 *    the outbox reports "stuck" and stops auto-retrying; a manual retry,
 *    a new write, or the browser coming back online resets it.
 *  - ACK LEDGER: per-table last acknowledged DB write, last local change,
 *    and last error, persisted in localStorage so the diagnostics surface
 *    can label a table "Synced" only when an acknowledged write exists.
 *  - OUTBOX RECOVERY: a corrupt outbox is detected (not
 *    silently stuck) and can be quarantined — the raw queue is preserved
 *    under a quarantine key and the live queue is cleared so sync resumes.
 *  - TOMBSTONES: deletes are soft-deletes (an upsert setting `deleted_at`
 *    and bumping `revision`), never hard DELETEs, so a stale queued save
 *    cannot resurrect a row deleted on another device.
 *
 * Never log secrets. The anon key is sent only to the configured Supabase
 * host, as PostgREST requires.
 */

import type { DrawingLine } from "../pages/trading/constants.ts";
import { safeStorage, strictLocalStorage } from "../lib/safe-storage.ts";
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

/** Sync states. "conflict" and "stuck" are Phase 4 additions. */
export type SupabaseSyncState = "supabase" | "local" | "saving" | "offline" | "conflict" | "stuck";

export const SUPABASE_SYNC_EVENT = "supabase-sync-status";

// Retain the last status so late-mounting panels do not incorrectly show
// "Saved locally" after an earlier successful sync or error.
let currentSyncStatus: { state: SupabaseSyncState; detail: string } = { state: "local", detail: "Saved locally" };
export function getCurrentSyncStatus() { return currentSyncStatus; }
export function dispatchSyncStatus(state: SupabaseSyncState, detail = ""): void {
  currentSyncStatus = { state, detail };
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(SUPABASE_SYNC_EVENT, { detail: { state, detail } }));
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

// Tables the durable outbox may write to. Drawings + chart preferences are
// the original two; the Phase 2 tables extend the same ordered, acked
// outbox instead of a second mechanism. Keep this list in sync with the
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
const SYNC_PATH_RE = new RegExp(`^/(${SYNC_TABLES.join("|")})\\?`);
const ATOMIC_MUTATION_PATH = "/rpc/axionex_commit_mutations";
const PAPER_TABLES: ReadonlySet<string> = new Set(["paper_accounts","paper_positions","paper_orders","paper_history"]);

/** Isolated rollout only. A missing RPC must never initiate legacy writes. */
export function atomicPaperEnabled(): boolean {
  return import.meta.env.VITE_AXIONEX_ATOMIC_PAPER === "1";
}
export function atomicDrawingsEnabled(): boolean {
  return import.meta.env.VITE_AXIONEX_ATOMIC_DRAWINGS === "1";
}
export function atomicPrefsEnabled(): boolean {
  return import.meta.env.VITE_AXIONEX_ATOMIC_PREFS === "1";
}
function requiresAtomicDelivery(table: SyncTable): boolean {
  return (atomicPaperEnabled() && PAPER_TABLES.has(table)) ||
    (atomicDrawingsEnabled() && table === "drawings") ||
    (atomicPrefsEnabled() && table === "chart_preferences");
}
export async function readAtomicPaperRows(): Promise<unknown> {
  const owner = syncUserId();
  if (!owner) return null;
  const result = await postgrest<unknown>("/rpc/axionex_read_paper_snapshot", {method:"POST",body:"{}"});
  return result.ok && syncUserId() === owner ? result.data : null;
}

export interface AtomicMutation {
  table: SyncTable;
  /** Revision of the actual edited baseline (zero only for a new row). */
  expected_revision: number;
  row: Readonly<Record<string, unknown>>;
}
interface AtomicEnvelope {
  p_operation_id: string;
  p_operations: AtomicMutation[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readAtomicEnvelope(body: string | undefined): AtomicEnvelope | null {
  try {
    const value: unknown = JSON.parse(body ?? "");
    if (!isRecord(value) || !isUuid(value.p_operation_id) ||
        !Array.isArray(value.p_operations) || !value.p_operations.length) return null;
    for (const op of value.p_operations) {
      if (!isRecord(op) || typeof op.table !== "string" ||
          !(SYNC_TABLES as readonly string[]).includes(op.table) ||
          typeof op.expected_revision !== "number" || !Number.isSafeInteger(op.expected_revision) ||
          op.expected_revision < 0 || op.expected_revision >= Number.MAX_SAFE_INTEGER ||
          !isRecord(op.row) || typeof op.row.user_id !== "string") return null;
    }
    return value as unknown as AtomicEnvelope;
  } catch {
    return null;
  }
}

function atomicBody(userId: string, operationId: string, operations: readonly AtomicMutation[]): string | null {
  try {
    const body = JSON.stringify({ p_operation_id: operationId, p_operations: operations });
    const envelope = readAtomicEnvelope(body);
    return envelope && envelope.p_operations.every(op => op.row.user_id === userId) ? body : null;
  } catch {
    return null;
  }
}

function isSyncPath(path: string): boolean {
  return path === ATOMIC_MUTATION_PATH || SYNC_PATH_RE.test(path);
}

function validAtomicReceipt(envelope: AtomicEnvelope, receipt: unknown): boolean {
  return Array.isArray(receipt) && receipt.length === envelope.p_operations.length &&
    envelope.p_operations.every((op, i) => {
      const ack: unknown = receipt[i];
      return isRecord(ack) && ack.table === op.table && ack.revision === op.expected_revision + 1;
    });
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

/** Clear only the owner's diagnostic telemetry. Outbox entries, rejected
 * writes, revision baselines and retry scheduling are deliberately untouched. */
export function resetSyncTelemetry(): boolean {
  const userId = getStoredSupabaseUserId();
  if (!userId) return false;
  const keys = [...SYNC_TABLES.map(table => ackKeyFor(userId, table)),
    ...safeStorage.keys().filter(key => key.startsWith(repairPrefix(userId)))];
  let ok = true;
  for (const key of keys) if (!safeStorage.removeItem(key)) ok = false;
  if (typeof window !== "undefined") window.dispatchEvent(new Event("nexus-sync-ledger"));
  if (currentSyncStatus.state === "conflict") dispatchSyncStatus("local", "Diagnostic history reset; new changes are monitored");
  return ok;
}

function updateLedger(userId: string, table: SyncTable, patch: Partial<TableAck>): void {
  const prev = readTableAck(userId, table) ?? emptyTableAck();
  // The ledger is diagnostic; a full store must not break sync.
  safeStorage.setJSON(ackKeyFor(userId, table), { ...prev, ...patch });
  if(typeof window!=="undefined")window.dispatchEvent(new Event("nexus-sync-ledger"));
}

// ── Exponential backoff ───────────────────────────────────────────────────
// Replaces the old fixed 30 s retry. Delay doubles per consecutive failure
// (1s, 2s, 4s, …) with ±25% jitter, capped at 5 minutes. After
// MAX_RETRY_ATTEMPTS consecutive failures the outbox is "stuck": automatic
// retries stop (a manual retry, a new write, or the browser coming back
// online resets it) instead of spinning forever.

export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_MAX_MS = 300_000;
export const MAX_RETRY_ATTEMPTS = 10;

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
  /** True when automatic retries stopped after MAX_RETRY_ATTEMPTS failures. */
  stuck: boolean;
  /** Last retry error (null when the last attempt acked). */
  lastError: string | null;
}

let retryAttempts = 0;
let nextRetryAtMs = 0;
let retryStuck = false;
let lastRetryError: string | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

export function getRetryState(): RetryState {
  return { attempts: retryAttempts, nextRetryAtMs, stuck: retryStuck, lastError: lastRetryError };
}

function clearRetryTimer(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  nextRetryAtMs = 0;
}

/** Reset the backoff (manual retry, new write, or the browser coming online). */
export function resetRetryState(): void {
  retryAttempts = 0;
  retryStuck = false;
  lastRetryError = null;
  clearRetryTimer();
}

function scheduleBackoffRetry(): void {
  clearRetryTimer();
  if (retryStuck) return;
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
 * failure advances it and schedules the next attempt (or marks the outbox
 * stuck after MAX_RETRY_ATTEMPTS consecutive failures).
 */
export function notifyDrainResult(ok: boolean, error?: string): void {
  if (ok) {
    resetRetryState();
    return;
  }
  retryAttempts += 1;
  lastRetryError = error ?? "sync failed";
  if (retryAttempts >= MAX_RETRY_ATTEMPTS) {
    retryStuck = true;
    clearRetryTimer();
    dispatchSyncStatus("stuck", `Sync paused after ${retryAttempts} failed attempts — retry from the sync panel`);
    return;
  }
  scheduleBackoffRetry();
}

// ── Durable outbox ────────────────────────────────────────────────────────
// A bounded browser-local recovery journal. No access tokens are persisted
// here. Operations belong to one project and one account; they replay in
// order, so a later delete cannot be overtaken by a retried save.

interface PendingWrite {
  id: string;
  path: string;
  method: "POST" | "DELETE";
  body?: string;
  prefer?: string;
  /** Consecutive permanent-failure attempts for this entry (dead-lettered at the threshold). */
  failures?: number;
  /** Epoch ms this entry was enqueued (per-tab monotonic; see nextOutboxSeq). Persists the G12 ack-latency clock across reloads. */
  enqueuedAt: number;
  /** Per-tab monotonic sequence, for drain order (same-tab order is exact). */
  seq: number;
  /** Tab that enqueued it (tie-break for equal seq across tabs). */
  tab: string;
}
function tablesOfWrite(op: Pick<PendingWrite, "path" | "body">): SyncTable[] {
  if (op.path === ATOMIC_MUTATION_PATH) {
    return [...new Set(readAtomicEnvelope(op.body)?.p_operations.map(m => m.table) ?? [])];
  }
  const table = tableOfPath(op.path);
  return table ? [table] : [];
}
const writeTails = new Map<string, Promise<unknown>>();
/** Last sequence number issued by this tab (monotonic ms clock for drain order). */
let lastOutboxSeq = 0;
/** Stable id for this tab (one per page load) — entry tie-break only. */
const outboxTabId = (() => {
  try {
    return globalThis.crypto?.randomUUID?.() ?? "tab-" + Date.now();
  } catch {
    return "tab-" + Date.now();
  }
})();
function nextOutboxSeq(): number {
  lastOutboxSeq = Math.max(Date.now(), lastOutboxSeq + 1);
  return lastOutboxSeq;
}
let operationSequence = 0;

/** Prefix of every per-entry outbox key for a user. */
function outboxEntryPrefix(userId: string): string {
  return outboxKeyFor(userId) + ":entry:";
}
function outboxEntryKey(userId: string, entry: PendingWrite): string {
  return outboxEntryPrefix(userId) + entry.seq + ":" + entry.id;
}

export function isValidOutboxEntry(row: unknown): row is PendingWrite {
  return (
    !!row &&
    typeof (row as PendingWrite).id === "string" &&
    typeof (row as PendingWrite).path === "string" &&
    isSyncPath((row as PendingWrite).path) &&
    ((row as PendingWrite).path !== ATOMIC_MUTATION_PATH ||
      ((row as PendingWrite).method === "POST" && !!readAtomicEnvelope((row as PendingWrite).body))) &&
    ((row as PendingWrite).method === "POST" || (row as PendingWrite).method === "DELETE") &&
    ((row as PendingWrite).body === undefined || typeof (row as PendingWrite).body === "string") &&
    ((row as PendingWrite).prefer === undefined || typeof (row as PendingWrite).prefer === "string") &&
    ((row as PendingWrite).failures === undefined ||
      (typeof (row as PendingWrite).failures === "number" && (row as PendingWrite).failures! >= 0))
  );
}

/**
 * All live outbox entries for a user, in drain order (seq, tab, id).
 * Observe legacy and current entries without modifying storage. The
 * drain performs migration under the delivery lock. Copies from an
 * interrupted migration appear only once in this view.
 */
function listOutboxEntries(userId: string): PendingWrite[] | null {
  try {
    const prefix = outboxEntryPrefix(userId);
    const legacy = readLegacyOutbox(strictLocalStorage.getItem(outboxKeyFor(userId)));
    if (!legacy) return null;
    const entries = new Map(legacy.map((entry) => [outboxEntryKey(userId, entry), entry]));
    for (const key of strictLocalStorage.keys()) {
      if (!key.startsWith(prefix)) continue;
      try {
        const raw = strictLocalStorage.getItem(key);
        if (raw === null) continue;
        const parsed: unknown = JSON.parse(raw);
        if (!isValidOutboxEntry(parsed) || !Number.isFinite(parsed.seq) || typeof parsed.tab !== "string") return null;
        if (outboxEntryKey(userId, parsed) !== key) return null;
        entries.set(key, parsed);
      } catch {
        return null;
      }
    }
    return [...entries.values()].sort(
      (a, b) =>
        (a.seq - b.seq) || (a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0) || (a.id < b.id ? -1 : 1),
    );
  } catch { return null; }
}

function readLegacyOutbox(raw: string | null): PendingWrite[] | null {
  if (raw === null) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(rows) || !rows.every(isValidOutboxEntry)) return null;
  return rows.map((row, index) => ({
    ...row,
    enqueuedAt: Number.isFinite(row.enqueuedAt) ? row.enqueuedAt : 0,
    // Pre-sequence entries retain their array order and precede new writes.
    seq: Number.isFinite(row.seq) ? row.seq : index - rows.length,
    tab: typeof row.tab === "string" ? row.tab : "legacy",
  }));
}

// Only the drain migrates, while holding the same lock as queue delivery.
function migrateLegacyOutbox(userId: string): boolean {
  try {
    const key = outboxKeyFor(userId);
    const raw = strictLocalStorage.getItem(key);
    if (raw === null) return true;
    const entries = readLegacyOutbox(raw);
    if (!entries) return false;
    for (const entry of entries) {
      const entryKey = outboxEntryKey(userId, entry);
      if (strictLocalStorage.getItem(entryKey) === null && !persistOutboxEntry(userId, entry)) return false;
    }
    return strictLocalStorage.getItem(key) === raw && safeStorage.removeItem(key);
  } catch { return false; }
}

/** Browser storage capacity, not an arbitrary operation count or serialized length,
 * decides whether a complete operation can be durably queued. */
function persistOutboxEntry(userId: string, entry: PendingWrite): boolean {
  return safeStorage.setJSON(outboxEntryKey(userId, entry), entry);
}

function removeOutboxEntry(userId: string, entry: PendingWrite): boolean {
  return safeStorage.removeItem(outboxEntryKey(userId, entry));
}

async function withOutboxLock(name: string, work: () => boolean | Promise<boolean>): Promise<boolean> {
  return navigator.locks ? navigator.locks.request(name, work) : work();
}

// ── Dead letters ──────────────────────────────────────────────────────────
// An outbox entry the server permanently rejects (400/404/409/413/422 — a
// malformed or unprocessable payload, not a transient failure) must not
// spin the queue forever. After DEAD_LETTER_AFTER_FAILURES consecutive
// permanent failures the entry is moved out of the live queue into a
// dead-letter store — KEPT, never silently dropped — and the queue moves
// on. Retryable failures (offline, 429, 5xx) never dead-letter: they keep
// the exponential backoff. The diagnostics panel lists dead letters with
// a retry (re-queue) and discard action.

export const DEAD_LETTER_AFTER_FAILURES = 5;
/** HTTP statuses that mean "this payload will never succeed". */
const PERMANENT_SYNC_STATUSES = new Set([400, 404, 409, 413, 422]);

/** A write the server permanently rejected, kept for inspection/retry. */
export interface DeadLetterEntry {
  /** The outbox entry id (stable across retry/discard). */
  id: string;
  table: SyncTable | null;
  path: string;
  method: "POST" | "DELETE";
  body?: string;
  prefer?: string;
  /** The HTTP status that rejected it. */
  status: number;
  /** Human-readable cause, e.g. "sync failed (HTTP 400)". */
  error: string;
  /** Consecutive permanent failures when it was moved aside. */
  attempts: number;
  /** ISO time it was moved to the dead-letter store. */
  quarantinedAt: string;
}

/** The dead-letter event (the diagnostics panel refreshes on it). */
export const SYNC_DEAD_LETTER_EVENT = "nexus-sync-dead-letter";

function deadLetterPrefix(userId: string): string {
  return "nexus-sync-v1:dead-letter:" + encodeURIComponent(supabaseUrl()) + ":" + encodeURIComponent(userId) + ":entry:";
}

/** The dead-letter storage key prefix for a user (used by tests). One key per entry: prefix + entry id. */
export function deadLetterKeyFor(userId: string): string {
  return deadLetterPrefix(userId);
}

function isValidDeadLetter(e: unknown): e is DeadLetterEntry {
  return !!e && typeof (e as DeadLetterEntry).id === "string" && typeof (e as DeadLetterEntry).path === "string";
}

function readDeadLettersChecked(userId: string): DeadLetterEntry[] | null {
  const prefix = deadLetterPrefix(userId);
  const out: DeadLetterEntry[] = [];
  try {
    for (const key of strictLocalStorage.keys()) {
      if (!key.startsWith(prefix)) continue;
      const raw = strictLocalStorage.getItem(key);
      if (raw === null) continue;
      const parsed: unknown = JSON.parse(raw);
      const entries = Array.isArray(parsed) ? parsed : [parsed];
      if (!entries.every(isValidDeadLetter)) return null;
      out.push(...entries);
    }
  } catch { return null; }
  return out;
}
function readDeadLetters(userId: string): DeadLetterEntry[] {
  return readDeadLettersChecked(userId) ?? [];
}

/** Dead-lettered writes for the signed-in owner, newest first. */
export function listDeadLetters(): DeadLetterEntry[] {
  const userId = syncUserId();
  if (!userId) return [];
  return readDeadLetters(userId).sort((a, b) => b.quarantinedAt.localeCompare(a.quarantinedAt));
}

function dispatchDeadLetterEvent(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SYNC_DEAD_LETTER_EVENT));
}

function deadLetterEntry(userId: string, op: PendingWrite, status: number, attempts: number): boolean {
  // One key per dead letter — no read-modify-write, no lost removals.
  try {
    return safeStorage.setItem(
      deadLetterPrefix(userId) + op.id,
      JSON.stringify({
        id: op.id,
        table: tableOfPath(op.path),
        path: op.path,
        method: op.method,
        body: op.body,
        prefer: op.prefer,
        status,
        error: `sync failed (HTTP ${status})`,
        attempts,
        quarantinedAt: nowIso(),
      } satisfies DeadLetterEntry),
    );
  } catch {
    return false;
  }
}

/** Re-queue a dead-lettered write at the tail of the live outbox (fresh attempt count) and drain. */
export async function retryDeadLetter(id: string): Promise<boolean> {
  const userId = syncUserId();
  if (!userId) return false;
  const queued = await withOutboxLock(outboxKeyFor(userId) + ":drain", () => requeueDeadLetter(userId, id)).catch(() => false);
  if (!queued || syncUserId() !== userId) return false;
  resetRetryState();
  return scheduleWrite(userId);
}

function requeueDeadLetter(userId: string, id: string): boolean {
  if (syncUserId() !== userId) return false;
  const entries = readDeadLetters(userId);
  const entry = entries.find((e) => e.id === id);
  if (!entry || !isSyncPath(entry.path) || (entry.method !== "POST" && entry.method !== "DELETE")) return false;
  if (entry.path === ATOMIC_MUTATION_PATH &&
      (entry.method !== "POST" || !readAtomicEnvelope(entry.body))) return false;
  const live = listOutboxEntries(userId);
  if (!live) return false;
  // Write the live per-entry key FIRST, then remove the dead-letter key:
  // a crash between the two re-queues the entry (a duplicate POST is
  // idempotent), it can never lose it.
  const existing = live.find((row) => row.id === id);
  const op: PendingWrite = existing ? { ...existing, failures: 0 } : {
    id: entry.id,
    path: entry.path,
    method: entry.method,
    body: entry.body,
    prefer: entry.prefer,
    failures: 0,
    enqueuedAt: Date.now(),
    seq: nextOutboxSeq(),
    tab: outboxTabId,
  };
  if (!persistOutboxEntry(userId, op)) return false;
  if (!safeStorage.removeItem(deadLetterPrefix(userId) + id)) {
    if (!existing) removeOutboxEntry(userId, op);
    return false;
  }
  dispatchDeadLetterEvent();
  return true;
}

/** Discard a dead-lettered write. Explicit user action — the entry is removed from the store. */
export function discardDeadLetter(id: string): boolean {
  const userId = syncUserId();
  if (!userId) return false;
  if (!readDeadLetters(userId).some((e) => e.id === id)) return false;
  if (!safeStorage.removeItem(deadLetterPrefix(userId) + id)) return false;
  dispatchDeadLetterEvent();
  return true;
}

// ── Outbox healing ────────────────────────────────────────────────────────
// Writes queued before the non-UUID-id fix carry a local string id
// ("red", "forex", a legacy id) into a uuid column. On drain, strip a
// non-UUID id from a name-keyed upsert (the upsert merges by name, so
// the database generates the id) instead of letting the entry 400
// forever. The repair is recorded — never silent — and the diagnostics
// panel shows it.

/** Tables whose upsert merges by name/label (never id-keyed tables, where the id IS the merge identity). */
const SANITIZE_ID_TABLES: ReadonlySet<SyncTable> = new Set([
  "watchlists",
  "chart_templates",
  "replay_configs",
  "replay_profiles",
  "workspaces",
  "paper_accounts",
]);

export interface SanitizedEntry {
  entry: PendingWrite;
  table: SyncTable;
  /** The non-UUID ids that were removed. */
  removedIds: string[];
}

/**
 * Strip non-UUID ids from a queued name-keyed upsert body. Returns the
 * rewritten entry plus what was removed, or null when nothing needed
 * changing. Pure — the caller persists the rewrite and records it.
 */
export function sanitizeOutboxEntry(op: PendingWrite): SanitizedEntry | null {
  const table = tableOfPath(op.path);
  if (!table || op.method !== "POST" || !SANITIZE_ID_TABLES.has(table) || typeof op.body !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(op.body);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const removedIds: string[] = [];
  const rows = parsed.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return row;
    const r = row as Record<string, unknown>;
    if (typeof r.id === "string" && r.id !== "" && !isUuid(r.id)) {
      removedIds.push(r.id);
      const { id: _id, ...rest } = r;
      void _id;
      return rest;
    }
    return r;
  });
  if (!removedIds.length) return null;
  return { entry: { ...op, body: JSON.stringify(rows) }, table, removedIds };
}

/** A queued write the drain repaired (kept visible in diagnostics). */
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

// ── Drain / queue ─────────────────────────────────────────────────────────

function scheduleWrite(userId: string): Promise<boolean> {
  const key = outboxKeyFor(userId);
  const existing = writeTails.get(key);
  if (existing) return existing as Promise<boolean>;
  const result = Promise.resolve().then(() =>
    withOutboxLock(key + ":drain", () => drainOutbox(userId)),
  ).catch(() => false);
  writeTails.set(key, result);
  void result.finally(() => { if (writeTails.get(key) === result) writeTails.delete(key); });
  return result;
}

// Record durable queue entries separately from confirmed database acknowledgements.
function recordOutboxRevision(table: SyncTable | null, op: PendingWrite, ack: boolean): boolean {
  if (op.path === ATOMIC_MUTATION_PATH) {
    const envelope = readAtomicEnvelope(op.body);
    const owner = getStoredSupabaseUserId();
    if (!envelope || !owner || !envelope.p_operations.every(m => m.row.user_id === owner)) return false;
    if(ack){
      for(const mutation of envelope.p_operations){
        if(mutation.table==="drawings"||mutation.table==="chart_preferences"||PAPER_TABLES.has(mutation.table))continue;
        if(!recordCollectionReceipt(outboxKeyFor(owner),mutation.table,{...mutation.row,revision:mutation.expected_revision+1}))return false;
      }
    }
    const changes = envelope.p_operations.flatMap(m => {
      if (m.table !== "drawings" && m.table !== "chart_preferences") return [];
      const row = m.row;
      if (typeof row.symbol !== "string" || (m.table === "drawings" && typeof row.drawing_id !== "string")) return [];
      return [{
        scope: m.table === "drawings" ? drawingScope(row.symbol, row.drawing_id as string) : prefsScope(row.symbol),
        revision: m.expected_revision + 1,
        content: m.table === "drawings" ? row.drawing : row.prefs,
        deleted: !!row.deleted_at,
      }];
    });
    return recordRevisionBatch(changes, ack);
  }
  if (op.method !== "POST" || op.prefer?.includes("resolution=ignore-duplicates")) return true;
  if (table !== "drawings" && table !== "chart_preferences") {
    if(!ack||!table)return true;
    const owner=getStoredSupabaseUserId();
    if(!owner)return false;
    let value:unknown;
    try { value=JSON.parse(op.body??"null"); }
    catch {
      // Pre-versioning opaque queue entries can be retired after a
      // successful server response, but cannot create a row receipt.
      // Modern entries must have decodable row evidence.
      return op.tab==="legacy";
    }
    try{
      const rows=Array.isArray(value)?value:[value];
      for(const row of rows){
        // Old unversioned entries have no row acknowledgement to promote.
        if(!isRecord(row)||row.revision===undefined)continue;
        if(row.user_id!==owner||!recordCollectionReceipt(outboxKeyFor(owner),table,row))return false;
      }
      return true;
    }catch{return false;}
  }
  const owner = getStoredSupabaseUserId();
  if (!owner) return false;
  try {
    const parsed: unknown = JSON.parse(op.body ?? "null");
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    const changes:Array<{scope:string;revision:number;content:unknown;deleted:boolean}>=[];
    for (const value of rows) {
      if (!value || typeof value !== "object") continue;
      const row = value as Record<string, unknown>;
      if (row.user_id !== owner || typeof row.symbol !== "string" || typeof row.revision !== "number" || !Number.isFinite(row.revision) || row.revision <= 0) continue;
      if (table === "drawings" && typeof row.drawing_id !== "string") continue;
      const scope = table === "drawings" ? drawingScope(row.symbol, row.drawing_id as string) : prefsScope(row.symbol);
      const content=table==="drawings"?row.drawing:row.prefs;
      if(!row.deleted_at&&(!content||typeof content!=="object"))continue;
      changes.push({scope,revision:row.revision,content,deleted:!!row.deleted_at});
    }
    return recordRevisionBatch(changes, ack);
  } catch {
    return false;
  }
}

// JSONB does not preserve object-key order. Arrays still retain their order.
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  }
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(k => Object.prototype.hasOwnProperty.call(right, k) && sameJson(left[k], right[k]));
}

/** Acknowledge a conflict only when a fresh owner-scoped read proves every
 * queued row already exists with identical content and a sufficient revision.
 * Never overwrite a differing remote edit by automatically bumping a revision.
 */
async function verifyAlreadyApplied(userId: string, op: PendingWrite, table: SyncTable | null): Promise<PendingWrite | null> {
  if (op.method !== "POST" || op.prefer?.includes("resolution=ignore-duplicates") || (table !== "drawings" && table !== "chart_preferences")) return null;
  try {
    const parsed: unknown = JSON.parse(op.body ?? "null");
    const rows = (Array.isArray(parsed) ? parsed : [parsed]) as Array<Record<string, unknown>>;
    if (!rows.length || rows.some(row => !row || row.user_id !== userId || typeof row.symbol !== "string" || typeof row.revision !== "number" || (row.deleted_at !== null && typeof row.deleted_at !== "string"))) return null;
    const symbol = rows[0]!.symbol as string;
    if (rows.some(row => row.symbol !== symbol)) return null;
    const columns = table === "drawings" ? "user_id,symbol,timeframe,drawing_id,drawing,revision,deleted_at" : "user_id,symbol,prefs,revision,deleted_at";
    const result = await postgrest<Array<Record<string, unknown>>>(
      `/${table}?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}&select=${columns}`, { method: "GET" },
    );
    if (!result.ok || syncUserId() !== userId || !Array.isArray(result.data)) return null;
    const confirmed: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      const remote = result.data.find(r => r && r.user_id === userId && r.symbol === symbol && (table !== "drawings" || r.drawing_id === row.drawing_id));
      if (!remote || typeof remote.revision !== "number" || !Number.isFinite(remote.revision) || remote.revision < (row.revision as number)) return null;
      // The desired end state of a deletion is an authoritative tombstone,
      // not a matching timestamp or the historical payload of the deleted row.
      if (row.deleted_at !== null) {
        if (typeof remote.deleted_at !== "string" || !remote.deleted_at) return null;
      } else {
        if (remote.deleted_at !== null) return null;
        if (table === "drawings" ? (remote.timeframe !== row.timeframe || !sameJson(remote.drawing, row.drawing)) : !sameJson(remote.prefs, row.prefs)) return null;
      }
      confirmed.push({ ...row, revision: remote.revision });
    }
    return { ...op, body: JSON.stringify(Array.isArray(parsed) ? confirmed : confirmed[0]) };
  } catch {
    return null;
  }
}

/**
 * Heal a 409 caused by a stale revision stamp instead of retrying the
 * frozen body until it dead-letters.
 *
 * How the local counter falls behind the server: every writer stamps
 * from its own browser's localStorage counter (`prefs:` / `drawing:…`
 * in `nexus:revisions:v1`). A second writer — another tab, another
 * browser profile, or a live-check session — advances the server row
 * without this browser's counter learning it, and the load-time
 * correction (`observeRevision` in useSupabasePrefsSync) is deferred
 * while `hasPending` is true, i.e. exactly while the stale entry sits
 * in the outbox. The entry's body is immutable, so every retry re-sends
 * the same stale revision and the trigger (`nexus_guard_sync_revision`)
 * 409s it again; the drain stops at the first failing entry, so one
 * stale head blocks the whole queue behind it.
 *
 * The heal re-reads the server row, corrects the local counter to the
 * server revision, re-stamps the entry one past it, and retries — the
 * content is preserved exactly, only the stamp changes. It never
 * overwrites local with cloud or vice versa: the queued content is this
 * owner's latest local state and the non-atomic path is last-writer-wins
 * by design. One guard: a live drawing edit is never re-stamped over a
 * remote tombstone (delete-wins); chart preferences have no delete flow
 * — the app keeps the local copy when the cloud row is tombstoned — so
 * prefs always heal.
 *
 * Returns the re-stamped entry (failures reset) plus the old/new
 * revision for the repair record, or null when the 409 is not a stale
 * stamp (row missing, stamp already ahead, or a guarded resurrection).
 */
async function healStaleRevisionEntry(userId: string, op: PendingWrite, table: SyncTable | null): Promise<{ entry: PendingWrite; oldRevision: number; newRevision: number } | null> {
  if (op.method !== "POST" || op.path === ATOMIC_MUTATION_PATH || (table !== "drawings" && table !== "chart_preferences")) return null;
  try {
    const parsed: unknown = JSON.parse(op.body ?? "null");
    const rows = (Array.isArray(parsed) ? parsed : [parsed]) as Array<Record<string, unknown>>;
    // Multi-row drawing batches are split first (splitRejectedDrawingBatch);
    // a heal only ever re-stamps one row, so its scope is unambiguous.
    if (rows.length !== 1) return null;
    const row = rows[0]!;
    if (!row || row.user_id !== userId || typeof row.symbol !== "string" || typeof row.revision !== "number" || !Number.isFinite(row.revision) || row.revision <= 0) return null;
    if (table === "drawings" && typeof row.drawing_id !== "string") return null;
    const symbol = row.symbol as string;
    const columns = table === "drawings" ? "user_id,symbol,timeframe,drawing_id,drawing,revision,deleted_at" : "user_id,symbol,prefs,revision,deleted_at";
    const result = await postgrest<Array<Record<string, unknown>>>(
      `/${table}?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}&select=${columns}`, { method: "GET" },
    );
    if (!result.ok || syncUserId() !== userId || !Array.isArray(result.data)) return null;
    const remote = result.data.find(r => r && r.user_id === userId && r.symbol === symbol && (table !== "drawings" || r.drawing_id === row.drawing_id));
    if (!remote || typeof remote.revision !== "number" || !Number.isFinite(remote.revision)) return null;
    // The stamp was already ahead of the server: the trigger would have
    // accepted it, so this 409 came from elsewhere — do not re-stamp.
    if (remote.revision < (row.revision as number)) return null;
    // Delete-wins for drawings: a live edit must not resurrect a drawing
    // deleted elsewhere. (Prefs have no delete flow; the app keeps the
    // local copy when the cloud row is tombstoned, so prefs always heal.)
    if (table === "drawings" && typeof remote.deleted_at === "string" && remote.deleted_at && !row.deleted_at) return null;
    const scope = table === "drawings" ? drawingScope(symbol, row.drawing_id as string) : prefsScope(symbol);
    const oldRevision = row.revision as number;
    // Correct the counter to the server revision first, then stamp one
    // past the highest known revision — never the frozen stale value.
    observeRevision(scope, remote.revision);
    const newRevision = bumpRevision(scope);
    const healedRow = { ...row, revision: newRevision };
    const healedBody = JSON.stringify(Array.isArray(parsed) ? [healedRow] : healedRow);
    return { entry: { ...op, body: healedBody, failures: 0 }, oldRevision, newRevision };
  } catch {
    return null;
  }
}

function splitRejectedDrawingBatch(userId:string,op:PendingWrite):boolean {
  if(op.method!=="POST"||tableOfPath(op.path)!=="drawings"||op.prefer?.includes("ignore-duplicates"))return false;
  try{
    const rows:unknown=JSON.parse(op.body??"null");
    if(!Array.isArray(rows)||rows.length<2)return false;
    for(let i=0;i<rows.length;i++){
      const child:PendingWrite={...op,id:op.id+":row:"+String(i).padStart(4,"0"),body:JSON.stringify([rows[i]]),failures:0};
      // The original remains until every child is durable. Duplicate replay
      // is harmless because the revision guard rejects stale mutations.
      if(safeStorage.getItem(outboxEntryKey(userId,child))===null&&!persistOutboxEntry(userId,child))return false;
    }
    return removeOutboxEntry(userId,op);
  }catch{return false;}
}

async function drainOutbox(userId: string): Promise<boolean> {
  // NOTE (F2.3): appends no longer take any lock — a per-entry key needs
  // none. The drain lock (scheduleWrite, key + ":drain") is the only
  // outbox lock left, and it is held for the whole drain loop.
  // G1: set when an entry is dead-lettered during this drain. The queue
  // may still empty afterwards, but the drain must NOT resolve as success
  // — the dead-lettered write's caller (SyncedCollection.save) would
  // otherwise report "Saved to cloud" and mark the row synced while the
  // cloud still holds the old state.
  let deadLettered = false;
  // Entries already healed once this pass (healStaleRevisionEntry): a
  // second 409 for the same entry means the server moved again mid-pass,
  // and the backoff retry heals it then — one heal per entry per pass
  // bounds the re-stamp loop.
  const healedThisPass = new Set<string>();
  while (syncUserId() === userId) {
    if (!migrateLegacyOutbox(userId)) {
      notifyDrainResult(false, "legacy outbox could not be migrated — inspect recovery in the sync panel");
      return false;
    }
    const rows = listOutboxEntries(userId);
    if (rows === null) {
      // Corrupt outbox: do not spin forever. Report it (the
      // diagnostics panel offers the quarantine recovery) and stop.
      notifyDrainResult(false, "outbox is corrupt — quarantine it from the sync panel");
      return false;
    }
    let op = rows[0];
    if (!op) {
      if (deadLettered || readDeadLettersChecked(userId) === null) {
        notifyDrainResult(false, "a write was permanently rejected or recovery storage is unreadable — inspect the sync panel");
        return false;
      }
      notifyDrainResult(true);
      if (getCurrentSyncStatus().state === "saving") {
        if (readDeadLetters(userId).length) dispatchSyncStatus("offline","Some writes require recovery");
        else dispatchSyncStatus("supabase","Queued cloud writes acknowledged");
      }
      return true;
    }
    // Heal entries queued before the non-UUID-id fix: strip a local
    // string id from a name-keyed upsert (the database generates the
    // id) and record the repair — never silently rewrite a write.
    const healed = sanitizeOutboxEntry(op);
    if (healed) {
      // Rewrite the entry in place: same id, same key (seq is unchanged
      // by the heal — the entry keeps its drain position).
      const rewritten = persistOutboxEntry(userId, {
        ...healed.entry,
        failures: 0,
        enqueuedAt: op.enqueuedAt,
        seq: op.seq,
        tab: op.tab,
      });
      if (!rewritten) {
        notifyDrainResult(false, "outbox could not be updated");
        return false;
      }
      recordOutboxRepair(
        userId,
        healed.table,
        op.path,
        `removed non-UUID id(s): ${healed.removedIds.map((id) => `"${id}"`).join(", ")}`,
      );
      op = healed.entry;
    }
    const table = tableOfPath(op.path);
    const tables = tablesOfWrite(op);
    if (table && requiresAtomicDelivery(table)) {
      // Legacy paper operations have no proven expected base.
      if (!deadLetterEntry(userId, op, 409, 1) || !removeOutboxEntry(userId, op)) {
        notifyDrainResult(false, "Legacy write without an exact base could not be preserved");
        return false;
      }
      dispatchDeadLetterEvent();
      deadLettered = true;
      continue;
    }
    const atomic = op.path === ATOMIC_MUTATION_PATH ? readAtomicEnvelope(op.body) : null;
    if (op.path === ATOMIC_MUTATION_PATH &&
        (!atomic || !atomic.p_operations.every(m => m.row.user_id === userId))) {
      notifyDrainResult(false, "Atomic mutation owner or envelope mismatch");
      return false;
    }
    const result = await postgrest<unknown>(op.path, {
      method: op.method, body: op.body,
      headers: op.prefer ? { Prefer: op.prefer } : undefined,
    });
    if (syncUserId() !== userId) return false;
    // An HTTP 2xx without the matching transaction receipt is not proof.
    // Retain the original immutable envelope for an idempotent retry.
    if (atomic && result.ok && !validAtomicReceipt(atomic, result.data)) {
      notifyDrainResult(false, "Atomic transaction returned an invalid receipt");
      dispatchSyncStatus("offline", "Transaction confirmation is invalid; original changes retained");
      return false;
    }
    const alreadyApplied = !atomic && !result.ok && result.status === 409 ? await verifyAlreadyApplied(userId, op, table) : null;
    if (syncUserId() !== userId) return false;
    if (!result.ok && !alreadyApplied) {
      const status = result.status;
      if((status===409 || status===413) && splitRejectedDrawingBatch(userId,op))continue;
      // A 409 from a stale revision stamp heals inline: re-read the
      // server revision, correct the local counter, re-stamp the entry
      // and retry in this same pass — instead of re-sending the frozen
      // body until it dead-letters and head-blocks the queue behind it.
      if (status === 409 && !atomic && !healedThisPass.has(op.id)) {
        const healed = await healStaleRevisionEntry(userId, op, table);
        if (syncUserId() !== userId) return false;
        if (healed) {
          healedThisPass.add(op.id);
          if (!persistOutboxEntry(userId, healed.entry) || !recordOutboxRevision(table, healed.entry, false)) {
            notifyDrainResult(false, "stale revision could not be re-stamped");
            return false;
          }
          if (table) recordOutboxRepair(userId, table, op.path, `re-stamped stale revision ${healed.oldRevision} → ${healed.newRevision} (server was ahead); content unchanged`);
          continue;
        }
      }
      for (const affected of tables) updateLedger(userId, affected, { lastError: `sync failed (HTTP ${status || "offline"})`, lastErrorAt: nowIso(), errors: ((readTableAck(userId, affected)?.errors ?? 0) + 1) });
      if (atomic && status === 409) {
        dispatchSyncStatus("conflict", "Atomic transaction has a stale base; original transaction retained");
      }
      if (status && PERMANENT_SYNC_STATUSES.has(status)) {
        const failures = status===409 && op.id.includes(":row:") ? DEAD_LETTER_AFTER_FAILURES : (op.failures ?? 0) + 1;
        if (failures >= DEAD_LETTER_AFTER_FAILURES) {
          // Permanently rejected: move it aside (kept in the
          // dead-letter store) and let the queue move on.
          if (!deadLetterEntry(userId, op, status, failures) || !removeOutboxEntry(userId, op)) {
            notifyDrainResult(false, "outbox could not be updated");
            return false;
          }
          dispatchDeadLetterEvent();
          deadLettered = true;
          // Progress: the queue moved. Reset the consecutive-failure
          // counter so several poisoned entries cannot trip "stuck"
          // before they are all moved aside.
          retryAttempts = 0;
          lastRetryError = null;
          continue;
        }
        // Remember the failure count on the entry and back off.
        if (!persistOutboxEntry(userId, { ...op, failures })) {
          notifyDrainResult(false, "outbox could not be updated");
          return false;
        }
      }
      notifyDrainResult(false, status ? `HTTP ${status}` : "offline");
      return false;
    }
    // Persist the acknowledged revision before retiring the only durable
    // copy of the mutation. A quota failure must leave it replayable.
    if (!recordOutboxRevision(table, alreadyApplied ?? op, true)) {
      notifyDrainResult(false, "database acknowledged the write, but its local acknowledgement could not be stored");
      dispatchSyncStatus("offline", "Database accepted a write; local confirmation could not be stored. Retry synchronization.");
      return false;
    }
    if (!removeOutboxEntry(userId, op)) {
      notifyDrainResult(false, "outbox could not be updated");
      return false;
    }
    // G12: per-write ack latency — from queueWrite to this ack.
    // The clock lives in the entry now, so a reload (or another tab)
    // draining this write still reports a real latency.
    const startedAt = op.enqueuedAt;
    for (const affected of tables) {
      const ackPatch: Partial<TableAck> = { lastAckAt: nowIso(), lastError: null, acks: ((readTableAck(userId, affected)?.acks ?? 0) + 1) };
      if (startedAt > 0) ackPatch.lastAckDurationMs = Date.now() - startedAt;
      updateLedger(userId, affected, ackPatch);
    }
  }
  return false;
}

async function queueWrite(userId: string, path: string, init: { method: "POST" | "DELETE"; body?: string; headers?: { Prefer: string } }): Promise<boolean> {
  const legacyTable = tableOfPath(path);
  if (legacyTable && requiresAtomicDelivery(legacyTable)) return false;
  const id = globalThis.crypto?.randomUUID?.() ?? Date.now() + "-" + (++operationSequence);
  const table = tableOfPath(path);
  // G12: the ack-latency clock now lives IN the entry (enqueuedAt), so
  // whichever tab drains it — including after a reload — can read it.
  const entry: PendingWrite = {
    id,
    path,
    method: init.method,
    body: init.body,
    prefer: init.headers?.Prefer,
    enqueuedAt: Date.now(),
    seq: nextOutboxSeq(),
    tab: outboxTabId,
  };
  if (getStoredSupabaseUserId() !== userId) return false;
  // Append is one atomic setItem: no lock, no await before persisting.
  // (This also removes the original G4 hazard from the async path.)
  if (!persistOutboxEntry(userId, entry)) {
    dispatchSyncStatus("offline", "Browser storage rejected a new sync operation. Previously queued changes are retained.");
    return false;
  }
  recordOutboxRevision(table, entry, false);
  // A new write is a reason to retry: reset a stuck backoff and drain now.
  for (const affected of tablesOfWrite(entry)) updateLedger(userId, affected, { lastLocalChangeAt: nowIso() });
  if (syncUserId() !== userId) return false;
  resetRetryState();
  const drained = await scheduleWrite(userId);
  return drained && !readDeadLetters(userId).some((dead) => dead.id === id);
}

/**
 * G4: synchronously enqueue a write into the durable outbox — same entry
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
 * Per-entry keys (Issue #19) remove the old trade-off: two tabs
 * appending in the same instant write *different* keys, so neither can
 * clobber the other's write — no lock is needed on the append path at
 * all, sync or async. The drain side still serializes under its lock.
 * Only unload flushes use this — the normal path keeps the drain lock.
 */
export function enqueueWriteSync(userId: string, path: string, init: { method: "POST" | "DELETE"; body?: string; headers?: { Prefer: string } }): boolean {
  const legacyTable = tableOfPath(path);
  if (legacyTable && requiresAtomicDelivery(legacyTable)) return false;
  const id = globalThis.crypto?.randomUUID?.() ?? Date.now() + "-" + (++operationSequence);
  const table = tableOfPath(path);
  const entry: PendingWrite = {
    id,
    path,
    method: init.method,
    body: init.body,
    prefer: init.headers?.Prefer,
    enqueuedAt: Date.now(),
    seq: nextOutboxSeq(),
    tab: outboxTabId,
  };
  try {
    if (getStoredSupabaseUserId() !== userId) return false;
    // One atomic setItem under a per-entry key: two tabs flushing on
    // pagehide at the same instant write different keys and cannot
    // clobber each other. The write is durable before this returns —
    // the G4 fast-reload guarantee, unchanged.
    if (!persistOutboxEntry(userId, entry)) {
      dispatchSyncStatus("offline", "Browser storage rejected a new sync operation. Previously queued changes are retained.");
      return false;
    }
    recordOutboxRevision(table, entry, false);
    for (const affected of tablesOfWrite(entry)) updateLedger(userId, affected, { lastLocalChangeAt: nowIso() });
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

/** Atomic delivery never falls back to independent table writes. The caller
 * supplies the operation UUID and immutable expected revisions. */
export function queueAtomicMutations(operationId: string, operations: readonly AtomicMutation[]): Promise<boolean> {
  const owner = getStoredSupabaseUserId();
  const body = owner ? atomicBody(owner, operationId, operations) : null;
  if (!owner || !body) return Promise.resolve(false);
  return queueWrite(owner, ATOMIC_MUTATION_PATH, { method: "POST", body });
}

/** True only when the complete atomic envelope is durably queued. */
export function queueAtomicMutationsSync(operationId: string, operations: readonly AtomicMutation[]): boolean {
  const owner = getStoredSupabaseUserId();
  const body = owner ? atomicBody(owner, operationId, operations) : null;
  return !!owner && !!body && enqueueWriteSync(owner, ATOMIC_MUTATION_PATH, { method: "POST", body });
}

/** Unknown/corrupt queue state is not proof that an account is writable. */
export function paperOutboxState(): "clear" | "pending" | "blocked" {
  const owner = getStoredSupabaseUserId();
  if (!owner) return "blocked";
  const rows = listOutboxEntries(owner);
  const dead = readDeadLettersChecked(owner);
  if (!rows || !dead || dead.some(op => tablesOfWrite(op).some(t => PAPER_TABLES.has(t)))) return "blocked";
  return rows.some(op => tablesOfWrite(op).some(t => PAPER_TABLES.has(t))) ? "pending" : "clear";
}

/** Null is an unreadable queue, not an empty queue. */
export function pendingSupabaseWritesChecked(): number | null {
  const owner = getStoredSupabaseUserId();
  if (!owner) return 0;
  const rows = listOutboxEntries(owner);
  return rows && readDeadLettersChecked(owner) !== null ? rows.length : null;
}
export function pendingSupabaseWrites(): number {
  return pendingSupabaseWritesChecked() ?? 0;
}

/** Pending writes for one table (the diagnostics surface breaks it down). */
export function pendingWritesByTable(): Record<string, number> {
  const owner = getStoredSupabaseUserId();
  if (!owner) return {};
  const rows = listOutboxEntries(owner);
  if (!rows) return {};
  const out: Record<string, number> = {};
  for (const row of rows) {
    for (const table of tablesOfWrite(row)) out[table] = (out[table] ?? 0) + 1;
  }
  return out;
}

/** Manual retry: resets the backoff and drains immediately. */
export function retrySupabaseWrites(): Promise<boolean> {
  const owner = syncUserId();
  if (!owner || !isSupabaseConfigured()) return Promise.resolve(false);
  resetRetryState();
  return scheduleWrite(owner);
}

function hasPending(userId: string): boolean {
  const rows = listOutboxEntries(userId);
  return !rows || rows.length > 0;
}

/**
 * Start the automatic retry loop: drains on start, retries with
 * exponential backoff after failures, and drains immediately when the
 * browser comes back online. Returns a stop function. The loop is cheap
 * when idle (no timer while the outbox is empty and no backoff is armed).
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
  const onStorage=(event:StorageEvent)=>{
    const owner=syncUserId();
    if (!owner || !event.key || !event.newValue || !event.key.startsWith(outboxEntryPrefix(owner)) || retryStuck || retryTimer) return;
    void scheduleWrite(owner);
  };
  const onFocus=()=>{if(!retryTimer&&!retryStuck)kick();};
  kick();
  if (typeof window !== "undefined") {
    window.addEventListener("online", onOnline);
    window.addEventListener("storage",onStorage);
    window.addEventListener("focus",onFocus);
  }
  return () => {
    stopped = true;
    clearRetryTimer();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("storage",onStorage);
      window.removeEventListener("focus",onFocus);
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
}

/** One drawing to upsert, with its optimistic-concurrency revision. */
export interface DrawingUpsert {
  drawing: DrawingLine;
  revision: number;
  deleted?: boolean;
}

async function saveDrawings(symbol: string, timeframe: string, rows: DrawingUpsert[], onlyMissing = false): Promise<boolean> {
  const userId = getStoredSupabaseUserId();
  if (!userId) return false;
  if (!rows.length) return true;
  const updatedAt = new Date().toISOString();
  return queueWrite(userId, "/drawings?on_conflict=user_id,symbol,drawing_id", {
    method: "POST",
    headers: { Prefer: onlyMissing ? "resolution=ignore-duplicates,return=minimal" : "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(rows.map(({ drawing, revision }) => ({
      user_id: userId,
      symbol,
      timeframe,
      drawing_id: drawing.id,
      drawing,
      revision,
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
    body: JSON.stringify(rows.map(({ drawing, revision, deleted }) => ({
      user_id: userId,
      symbol,
      timeframe,
      drawing_id: drawing.id,
      drawing,
      revision,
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
   * caller merges by revision (see mergeRemoteDrawings), so a pending
   * local write is preserved and a cloud change is detected as a
   * conflict — a guard would hide exactly the changes that need merging.
   */
  async list(symbol: string): Promise<SupabaseDrawingRow[] | null> {
    const userId = syncUserId();
    if (!userId) return null;
    const rows:SupabaseDrawingRow[]=[];
    const pageSize=500;
    let cursor:string|undefined;
    const path=`/drawings?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}&select=id,user_id,symbol,timeframe,drawing_id,drawing,revision,deleted_at,updated_at&order=id.asc&limit=${pageSize}`;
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
  upsert(symbol: string, timeframe: string, drawing: DrawingLine, revision = 1): Promise<boolean> {
    return saveDrawings(symbol, timeframe, [{ drawing, revision }]);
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
   * the outbox; the reloaded page's retry loop drains it. "Saved" here
   * means queued, not acked — callers must not report it as cloud-saved.
   */
  upsertManySync(symbol: string, timeframe: string, rows: DrawingUpsert[]): boolean {
    return saveDrawingsSync(symbol, timeframe, rows);
  },

  /**
   * Delete one drawing by id (symbol-scoped when known). This is a
   * TOMBSTONE, not a hard delete: the row is upserted with `deleted_at`
   * set and the revision bumped, so the deletion propagates to other
   * devices and a stale queued save cannot resurrect the drawing.
   * `drawing` is the last-known content (the `drawing` column is NOT
   * NULL); when unknown a minimal `{ id }` stub is stored — tombstoned
   * rows are filtered out on load, so the stub is never rendered.
   */
  async remove(symbol: string | null, drawingId: string, revision: number, drawing?: DrawingLine, timeframe = ""): Promise<boolean> {
    const userId = getStoredSupabaseUserId();
    if (!userId) return false;
    const at = new Date().toISOString();
    const scope = symbol ? `&symbol=eq.${encodeURIComponent(symbol)}` : "";
    void scope;
    return queueWrite(userId, "/drawings?on_conflict=user_id,symbol,drawing_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([{
        user_id: userId,
        symbol: symbol ?? "",
        timeframe,
        drawing_id: drawingId,
        drawing: drawing ?? { id: drawingId },
        revision,
        deleted_at: at,
        updated_at: at,
      }]),
    });
  },

  /**
   * Delete every drawing for a symbol (tombstone upsert, one batch).
   * `rows` are the drawings to tombstone, each with its next revision.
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
      body: JSON.stringify(batch.map(({ drawing, revision }) => ({
        user_id: userId,
        symbol,
        timeframe,
        drawing_id: drawing.id,
        drawing,
        revision,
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
}

export const supabasePrefs = {
  /** Load saved chart preferences for a symbol, with its revision. Null when unavailable. */
  async load(symbol: string): Promise<SupabasePrefsRow | null> {
    return (await supabasePrefs.lookup(symbol)) ?? null;
  },

  /** Undefined means the lookup failed or was deferred. Null means no row exists. */
  async lookup(symbol: string): Promise<SupabasePrefsRow | null | undefined> {
    const userId = syncUserId();
    if (!userId || hasPending(userId)) return undefined;
    const result = await postgrest<{ prefs: Record<string, unknown>; revision: number; deleted_at: string | null }[]>(
      `/chart_preferences?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}&select=prefs,revision,deleted_at`,
      { method: "GET" },
    );
    if (!result.ok || syncUserId() !== userId || hasPending(userId) || !Array.isArray(result.data)) return undefined;
    if (result.data.length === 0) return null;
    const row = result.data[0]!;
    return { prefs: row.prefs ?? {}, revision: typeof row.revision === "number" ? row.revision : 1, deleted_at: row.deleted_at ?? null };
  },

  /** Save chart preferences for a symbol (upsert by user+symbol), with its revision. */
  async save(symbol: string, prefs: Record<string, unknown>, revision = 1, onlyMissing = false): Promise<boolean> {
    const userId = getStoredSupabaseUserId();
    if (!userId) return false;
    return queueWrite(userId,
      "/chart_preferences?on_conflict=user_id,symbol",
      {
        method: "POST",
        headers: { Prefer: onlyMissing ? "resolution=ignore-duplicates,return=minimal" : "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({
          user_id: userId,
          symbol,
          prefs,
          revision,
          deleted_at: null,
          updated_at: new Date().toISOString(),
        }),
      },
    );
  },

  /**
   * G4: the unload-flush twin of `save` — enqueues synchronously (see
   * `enqueueWriteSync`). Returns true when the write is durably in the
   * outbox; "saved" here means queued, not acked.
   */
  saveSync(symbol: string, prefs: Record<string, unknown>, revision = 1): boolean {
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
          revision,
          deleted_at: null,
          updated_at: new Date().toISOString(),
        }),
      },
    );
  },
};

// ── Generic rows (Phase 2 tables) ─────────────────────────────────────
// The same durable outbox, extended to every synced table. Callers in
// `services/persistence.ts` own the row shapes, the local cache, and the
// tombstone/revision discipline; this layer only moves rows through the
// outbox. Rows are plain JSON objects; `user_id` is always the Supabase
// user id (the RLS policies reject anything else).

export const supabaseRows = {
  /**
   * List rows for a table. `query` is the PostgREST query string after the
   * table name (e.g. `user_id=eq.…&select=*`). Returns null when sync is
   * unavailable. There is deliberately NO stale-load guard here: the
   * caller (SyncedCollection.load) merges by revision, so a pending
   * local write is preserved and a cloud change surfaces as a conflict
   * — a guard would hide exactly the changes that need merging. (The
   * prefs loader keeps its guard: it applies a simple patch, not a
   * revision-aware merge, so a stale read could revert a pending edit.)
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
   * goes through the durable outbox, so it is retried in order when offline
   * and acked only after the database accepts it. Returns false when there
   * is no signed-in owner.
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

  /** Hard-delete rows matching a PostgREST filter (e.g. `user_id=eq.…&id=eq.…`). */
  async remove(table: SyncTable, filter: string): Promise<boolean> {
    const userId = getStoredSupabaseUserId();
    if (!userId) return false;
    return queueWrite(userId, `/${table}?${filter}`, { method: "DELETE" });
  },
};
