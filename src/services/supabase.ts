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
 * Auth: sync activates when a Supabase Auth session exists in the browser
 * (localStorage key `sb-<project-ref>-auth-token`). Until then every call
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
 *  - OUTBOX RECOVERY: a corrupt or oversized outbox is detected (not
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
import { safeStorage } from "../lib/safe-storage.ts";
import { isUuid } from "../lib/uid.ts";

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

function projectRef(): string {
  try {
    return new URL(supabaseUrl()).hostname.split(".")[0] ?? "";
  } catch {
    return "";
  }
}

/** The Supabase Auth access token, if a session exists in this browser. */
export function getSupabaseAccessToken(): string | null {
  if (typeof window === "undefined" || typeof localStorage === "undefined") return null;
  const ref = projectRef();
  if (!ref) return null;
  try {
    const raw = localStorage.getItem(`sb-${ref}-auth-token`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { access_token?: string };
    return typeof parsed.access_token === "string" ? parsed.access_token : null;
  } catch {
    return null;
  }
}

/** True only when the browser can actually sync (configured + signed in). */
export function canSyncToSupabase(): boolean {
  return isSupabaseConfigured() && getSupabaseUserId() !== null;
}

/** The Supabase Auth user id (the JWT `sub`), or null when not signed in. */
export function getSupabaseUserId(): string | null {
  const token = getSupabaseAccessToken();
  if (!token) return null;
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const parsed = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown; exp?: unknown };
    if (typeof parsed.exp === "number" && parsed.exp * 1000 <= Date.now()) return null;
    return typeof parsed.sub === "string" && parsed.sub ? parsed.sub : null;
  } catch {
    return null;
  }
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
  let response: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    response = await fetch(`${url}/rest/v1${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(init.headers ?? {}),
      },
    });
  } catch {
    return { ok: false, status: 0 };
  } finally { clearTimeout(timer); }
  if (!response.ok) return { ok: false, status: response.status };
  const data = (await response.json().catch(() => null)) as T;
  return { ok: true, data };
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

/** The ack-ledger storage key (read by the lazy diagnostics module). */
export const SYNC_ACK_STORAGE_KEY = SYNC_ACK_KEY;

function emptyTableAck(): TableAck {
  return { lastAckAt: null, lastLocalChangeAt: null, lastError: null, lastErrorAt: null, acks: 0, errors: 0, lastAckDurationMs: null };
}

function readLedger(): SyncLedger {
  try {
    const raw = safeStorage.getItem(SYNC_ACK_KEY);
    if (!raw) return { tables: {} };
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && (parsed as SyncLedger).tables && typeof (parsed as SyncLedger).tables === "object") {
      return parsed as SyncLedger;
    }
    return { tables: {} };
  } catch {
    return { tables: {} };
  }
}

function writeLedger(ledger: SyncLedger): void {
  try {
    safeStorage.setItem(SYNC_ACK_KEY, JSON.stringify(ledger));
  } catch {
    // The ledger is diagnostic; a full store must not break sync.
  }
}

function updateLedger(table: SyncTable, patch: Partial<TableAck>): void {
  const ledger = readLedger();
  const prev = ledger.tables[table] ?? emptyTableAck();
  ledger.tables[table] = { ...prev, ...patch };
  writeLedger(ledger);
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
  const delay = backoffDelayMs(retryAttempts);
  nextRetryAtMs = Date.now() + delay;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    nextRetryAtMs = 0;
    void retrySupabaseWrites();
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
}
const writeTails = new Map<string, Promise<unknown>>();
/** Enqueue time (epoch ms) per outbox entry id — the ack-latency clock (G12). */
const writeEnqueuedAt = new Map<string, number>();
/** Outbox bounds (shared with the lazy recovery module). */
export const MAX_OUTBOX_WRITES = 256;
export const MAX_OUTBOX_BYTES = 1_500_000;
const MAX_WRITES = MAX_OUTBOX_WRITES;
let operationSequence = 0;

function outboxKey(userId: string): string {
  return "nexus-sync-v1:" + encodeURIComponent(supabaseUrl()) + ":" + encodeURIComponent(userId);
}

/** The outbox storage key for a user (used by the lazy recovery module). */
export function outboxKeyFor(userId: string): string {
  return outboxKey(userId);
}

/** The path pattern the outbox may write to (shared with the recovery module). */
export const SYNC_PATH_PATTERN = SYNC_PATH_RE;

function readOutbox(key: string): PendingWrite[] | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows) || rows.length > MAX_WRITES) return null;
    if (!rows.every((row) => row && typeof row.id === "string" && typeof row.path === "string"
      && SYNC_PATH_RE.test(row.path) && (row.method === "POST" || row.method === "DELETE")
      && (row.body === undefined || typeof row.body === "string") && (row.prefer === undefined || typeof row.prefer === "string")
      && (row.failures === undefined || (typeof row.failures === "number" && row.failures >= 0)))) return null;
    return rows as PendingWrite[];
  } catch { return null; }
}

function persistOutbox(key: string, rows: PendingWrite[]): boolean {
  try {
    const serialized = JSON.stringify(rows);
    if (rows.length > MAX_WRITES || serialized.length > MAX_OUTBOX_BYTES) return false;
    if (rows.length) localStorage.setItem(key, serialized);
    else localStorage.removeItem(key);
    return true;
  } catch { return false; }
}

async function withOutboxLock(name: string, work: () => boolean | Promise<boolean>): Promise<boolean> {
  return navigator.locks ? navigator.locks.request(name, work) : work();
}

// ── Dead letters ──────────────────────────────────────────────────────────
// An outbox entry the server permanently rejects (400/404/409/422 — a
// malformed or unprocessable payload, not a transient failure) must not
// spin the queue forever. After DEAD_LETTER_AFTER_FAILURES consecutive
// permanent failures the entry is moved out of the live queue into a
// dead-letter store — KEPT, never silently dropped — and the queue moves
// on. Retryable failures (offline, 429, 5xx) never dead-letter: they keep
// the exponential backoff. The diagnostics panel lists dead letters with
// a retry (re-queue) and discard action.

export const DEAD_LETTER_AFTER_FAILURES = 5;
/** HTTP statuses that mean "this payload will never succeed". */
const PERMANENT_SYNC_STATUSES = new Set([400, 404, 409, 422]);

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

function deadLetterKey(userId: string): string {
  return "nexus-sync-v1:dead-letter:" + encodeURIComponent(supabaseUrl()) + ":" + encodeURIComponent(userId);
}

/** The dead-letter storage key for a user (used by tests). */
export function deadLetterKeyFor(userId: string): string {
  return deadLetterKey(userId);
}

function readDeadLetters(userId: string): DeadLetterEntry[] {
  try {
    const raw = safeStorage.getItem(deadLetterKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is DeadLetterEntry =>
        !!e && typeof (e as DeadLetterEntry).id === "string" && typeof (e as DeadLetterEntry).path === "string",
    );
  } catch {
    return [];
  }
}

function writeDeadLetters(userId: string, entries: DeadLetterEntry[]): void {
  try {
    if (entries.length) safeStorage.setItem(deadLetterKey(userId), JSON.stringify(entries));
    else safeStorage.removeItem(deadLetterKey(userId));
  } catch {
    // The dead-letter store is diagnostic; a full store must not break sync.
  }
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

function deadLetterEntry(userId: string, op: PendingWrite, status: number, attempts: number): void {
  const entries = readDeadLetters(userId);
  entries.push({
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
  });
  writeDeadLetters(userId, entries);
  dispatchDeadLetterEvent();
}

/** Re-queue a dead-lettered write at the tail of the live outbox (fresh attempt count) and drain. */
export async function retryDeadLetter(id: string): Promise<boolean> {
  const userId = syncUserId();
  if (!userId) return false;
  const entries = readDeadLetters(userId);
  const entry = entries.find((e) => e.id === id);
  if (!entry || !SYNC_PATH_RE.test(entry.path) || (entry.method !== "POST" && entry.method !== "DELETE")) return false;
  const key = outboxKey(userId);
  const queued = await withOutboxLock(key, () => {
    if (syncUserId() !== userId) return false;
    const rows = readOutbox(key);
    if (rows == null) return false;
    const op: PendingWrite = { id: entry.id, path: entry.path, method: entry.method, body: entry.body, prefer: entry.prefer, failures: 0 };
    return persistOutbox(key, [...rows, op]);
  });
  if (!queued) return false;
  writeDeadLetters(userId, entries.filter((e) => e.id !== id));
  dispatchDeadLetterEvent();
  resetRetryState();
  return scheduleWrite(userId);
}

/** Discard a dead-lettered write. Explicit user action — the entry is removed from the store. */
export function discardDeadLetter(id: string): boolean {
  const userId = syncUserId();
  if (!userId) return false;
  const entries = readDeadLetters(userId);
  if (!entries.some((e) => e.id === id)) return false;
  writeDeadLetters(userId, entries.filter((e) => e.id !== id));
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

const OUTBOX_REPAIRS_KEY = "nexus:sync:repairs:v1";
const MAX_REPAIRS = 20;

function recordOutboxRepair(table: SyncTable, path: string, reason: string): void {
  try {
    const raw = safeStorage.getItem(OUTBOX_REPAIRS_KEY);
    const list: OutboxRepair[] = raw ? (JSON.parse(raw) as OutboxRepair[]) : [];
    const next = [{ table, path, reason, at: nowIso() }, ...list].slice(0, MAX_REPAIRS);
    safeStorage.setItem(OUTBOX_REPAIRS_KEY, JSON.stringify(next));
  } catch {
    // Diagnostic only — a full store must not break sync.
  }
}

/** Queued-write repairs this browser has made (newest first). */
export function listOutboxRepairs(): OutboxRepair[] {
  try {
    const raw = safeStorage.getItem(OUTBOX_REPAIRS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OutboxRepair[]) : [];
  } catch {
    return [];
  }
}

// ── Drain / queue ─────────────────────────────────────────────────────────

function scheduleWrite(userId: string): Promise<boolean> {
  const key = outboxKey(userId);
  const previous = writeTails.get(key) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(() =>
    withOutboxLock(key + ":drain", () => drainOutbox(userId)),
  ).catch(() => false);
  writeTails.set(key, result);
  void result.finally(() => { if (writeTails.get(key) === result) writeTails.delete(key); });
  return result;
}

async function drainOutbox(userId: string): Promise<boolean> {
  const key = outboxKey(userId);
  // G1: set when an entry is dead-lettered during this drain. The queue
  // may still empty afterwards, but the drain must NOT resolve as success
  // — the dead-lettered write's caller (SyncedCollection.save) would
  // otherwise report "Saved to cloud" and mark the row synced while the
  // cloud still holds the old state.
  let deadLettered = false;
  while (syncUserId() === userId) {
    const rows = readOutbox(key);
    if (!rows) {
      // Corrupt/oversized outbox: do not spin forever. Report it (the
      // diagnostics panel offers the quarantine recovery) and stop.
      notifyDrainResult(false, "outbox is corrupt or oversized — quarantine it from the sync panel");
      return false;
    }
    let op = rows[0];
    if (!op) {
      if (deadLettered) {
        notifyDrainResult(false, "a write was permanently rejected — see dead letters in the sync panel");
        return false;
      }
      notifyDrainResult(true);
      return true;
    }
    // Heal entries queued before the non-UUID-id fix: strip a local
    // string id from a name-keyed upsert (the database generates the
    // id) and record the repair — never silently rewrite a write.
    const healed = sanitizeOutboxEntry(op);
    if (healed) {
      const opId = op.id;
      const rewritten = await withOutboxLock(key, () => {
        const latest = readOutbox(key);
        if (!latest) return false;
        return persistOutbox(key, latest.map((row) => (row.id === opId ? { ...healed.entry, failures: 0 } : row)));
      });
      if (!rewritten) {
        notifyDrainResult(false, "outbox could not be updated");
        return false;
      }
      recordOutboxRepair(
        healed.table,
        op.path,
        `removed non-UUID id(s): ${healed.removedIds.map((id) => `"${id}"`).join(", ")}`,
      );
      op = healed.entry;
    }
    const table = tableOfPath(op.path);
    const result = await postgrest<unknown>(op.path, {
      method: op.method, body: op.body,
      headers: op.prefer ? { Prefer: op.prefer } : undefined,
    });
    if (!result.ok) {
      const status = result.status;
      if (table) updateLedger(table, { lastError: `sync failed (HTTP ${status || "offline"})`, lastErrorAt: nowIso(), errors: ((readLedger().tables[table]?.errors ?? 0) + 1) });
      if (status && PERMANENT_SYNC_STATUSES.has(status)) {
        const failures = (op.failures ?? 0) + 1;
        if (failures >= DEAD_LETTER_AFTER_FAILURES) {
          // Permanently rejected: move it aside (kept in the
          // dead-letter store) and let the queue move on.
          const removed = await withOutboxLock(key, () => {
            const latest = readOutbox(key);
            return latest != null && persistOutbox(key, latest.filter((row) => row.id !== op.id));
          });
          if (!removed) {
            notifyDrainResult(false, "outbox could not be updated");
            return false;
          }
          deadLetterEntry(userId, op, status, failures);
          writeEnqueuedAt.delete(op.id);
          deadLettered = true;
          // Progress: the queue moved. Reset the consecutive-failure
          // counter so several poisoned entries cannot trip "stuck"
          // before they are all moved aside.
          retryAttempts = 0;
          lastRetryError = null;
          continue;
        }
        // Remember the failure count on the entry and back off.
        await withOutboxLock(key, () => {
          const latest = readOutbox(key);
          if (!latest) return false;
          return persistOutbox(key, latest.map((row) => (row.id === op.id ? { ...row, failures } : row)));
        });
      }
      notifyDrainResult(false, status ? `HTTP ${status}` : "offline");
      return false;
    }
    const removed = await withOutboxLock(key, () => {
      const latest = readOutbox(key);
      return latest != null && persistOutbox(key, latest.filter((row) => row.id !== op.id));
    });
    if (!removed) {
      notifyDrainResult(false, "outbox could not be updated");
      return false;
    }
    // G12: per-write ack latency — from queueWrite to this ack.
    const startedAt = writeEnqueuedAt.get(op.id);
    writeEnqueuedAt.delete(op.id);
    if (table) {
      const ackPatch: Partial<TableAck> = { lastAckAt: nowIso(), lastError: null, acks: ((readLedger().tables[table]?.acks ?? 0) + 1) };
      if (startedAt !== undefined) ackPatch.lastAckDurationMs = Date.now() - startedAt;
      updateLedger(table, ackPatch);
    }
  }
  return false;
}

async function queueWrite(userId: string, path: string, init: { method: "POST" | "DELETE"; body?: string; headers?: { Prefer: string } }): Promise<boolean> {
  const key = outboxKey(userId);
  const id = globalThis.crypto?.randomUUID?.() ?? Date.now() + "-" + (++operationSequence);
  const table = tableOfPath(path);
  // G12: start the ack-latency clock for this write.
  writeEnqueuedAt.set(id, Date.now());
  try {
    const queued = await withOutboxLock(key, () => {
      if (syncUserId() !== userId) return false;
      const rows = readOutbox(key);
      return rows != null && persistOutbox(key, [...rows, { id, path, method: init.method, body: init.body, prefer: init.headers?.Prefer }]);
    });
    if (!queued) { writeEnqueuedAt.delete(id); return false; }
    // A new write is a reason to retry: reset a stuck backoff and drain now.
    if (table) updateLedger(table, { lastLocalChangeAt: nowIso() });
    resetRetryState();
    return scheduleWrite(userId);
  } catch {
    writeEnqueuedAt.delete(id);
    return false;
  }
}

/**
 * G4: synchronously enqueue a write into the durable outbox — same entry
 * shape as `queueWrite`, but with NO lock and NO drain attempt, so it can
 * run on `pagehide`/`beforeunload`/unmount and be back before the page
 * dies. The async `queueWrite` awaits `navigator.locks.request` before
 * it persists: on a fast reload/close the page can be discarded before
 * the lock callback runs, so the pending write is never even queued — a
 * drawing drag that ends right before a reload was lost exactly this
 * way (verified live: the drag was in localStorage, the cloud stayed at
 * 0 rows). The reloaded page's retry loop (`startSyncRetryLoop`) drains
 * whatever this persisted, so the write still reaches the cloud.
 * Trade-off: without the lock, two tabs appending in the same instant
 * could clobber each other's read-modify-write. That window is a few
 * microseconds on unload only, and the alternative is guaranteed loss
 * on fast unload; the drain side still serializes under the lock.
 * Only unload flushes use this — the normal path keeps the lock.
 */
export function enqueueWriteSync(userId: string, path: string, init: { method: "POST" | "DELETE"; body?: string; headers?: { Prefer: string } }): boolean {
  const key = outboxKey(userId);
  const id = globalThis.crypto?.randomUUID?.() ?? Date.now() + "-" + (++operationSequence);
  const table = tableOfPath(path);
  // G12: start the ack-latency clock for this write (the drain reads it).
  writeEnqueuedAt.set(id, Date.now());
  try {
    if (syncUserId() !== userId) { writeEnqueuedAt.delete(id); return false; }
    const rows = readOutbox(key);
    const persisted = rows != null && persistOutbox(key, [...rows, { id, path, method: init.method, body: init.body, prefer: init.headers?.Prefer }]);
    if (!persisted) { writeEnqueuedAt.delete(id); return false; }
    if (table) updateLedger(table, { lastLocalChangeAt: nowIso() });
    // Best-effort drain: fire-and-forget — the entry is already durable,
    // so it is safe for this to die with the page (the reloaded page's
    // retry loop drains it). This keeps SPA navigations prompt: without
    // it an unmount flush would sit until the next write or page load.
    resetRetryState();
    void scheduleWrite(userId);
    return true;
  } catch {
    writeEnqueuedAt.delete(id);
    return false;
  }
}

export function pendingSupabaseWrites(): number {
  const owner = syncUserId();
  return owner ? readOutbox(outboxKey(owner))?.length ?? 0 : 0;
}

/** Pending writes for one table (the diagnostics surface breaks it down). */
export function pendingWritesByTable(): Record<string, number> {
  const owner = syncUserId();
  if (!owner) return {};
  const rows = readOutbox(outboxKey(owner));
  if (!rows) return {};
  const out: Record<string, number> = {};
  for (const row of rows) {
    const table = tableOfPath(row.path);
    if (!table) continue;
    out[table] = (out[table] ?? 0) + 1;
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
  const rows = readOutbox(outboxKey(userId));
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
  kick();
  if (typeof window !== "undefined") window.addEventListener("online", onOnline);
  return () => {
    stopped = true;
    clearRetryTimer();
    if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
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
}

async function saveDrawings(symbol: string, timeframe: string, rows: DrawingUpsert[]): Promise<boolean> {
  const userId = syncUserId();
  if (!userId) return false;
  if (!rows.length) return true;
  const updatedAt = new Date().toISOString();
  return queueWrite(userId, "/drawings?on_conflict=user_id,symbol,drawing_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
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
  const userId = syncUserId();
  if (!userId) return false;
  if (!rows.length) return true;
  const updatedAt = new Date().toISOString();
  return enqueueWriteSync(userId, "/drawings?on_conflict=user_id,symbol,drawing_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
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
    const result = await postgrest<SupabaseDrawingRow[]>(
      `/drawings?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}&select=id,user_id,symbol,timeframe,drawing_id,drawing,revision,deleted_at,updated_at&order=updated_at.asc`,
      { method: "GET" },
    );
    if (!result.ok || syncUserId() !== userId) return null;
    return result.data ?? [];
  },

  /** Upsert one drawing (insert or overwrite by user+symbol+drawing_id). */
  upsert(symbol: string, timeframe: string, drawing: DrawingLine, revision = 1): Promise<boolean> {
    return saveDrawings(symbol, timeframe, [{ drawing, revision }]);
  },

  /** Commit a batch of debounced edits in one database statement. */
  upsertMany(symbol: string, timeframe: string, rows: DrawingUpsert[]): Promise<boolean> {
    return saveDrawings(symbol, timeframe, rows);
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
    const userId = syncUserId();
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
    const userId = syncUserId();
    if (!userId) return false;
    if (!rows.length) return true;
    const at = new Date().toISOString();
    return queueWrite(userId, "/drawings?on_conflict=user_id,symbol,drawing_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(rows.map(({ drawing, revision }) => ({
        user_id: userId,
        symbol,
        timeframe,
        drawing_id: drawing.id,
        drawing,
        revision,
        deleted_at: at,
        updated_at: at,
      }))),
    });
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
    const userId = syncUserId();
    if (!userId || hasPending(userId)) return null;
    const result = await postgrest<{ prefs: Record<string, unknown>; revision: number; deleted_at: string | null }[]>(
      `/chart_preferences?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}&select=prefs,revision,deleted_at`,
      { method: "GET" },
    );
    if (!result.ok || syncUserId() !== userId || hasPending(userId) || !result.data?.length) return null;
    const row = result.data[0]!;
    return { prefs: row.prefs ?? {}, revision: typeof row.revision === "number" ? row.revision : 1, deleted_at: row.deleted_at ?? null };
  },

  /** Save chart preferences for a symbol (upsert by user+symbol), with its revision. */
  async save(symbol: string, prefs: Record<string, unknown>, revision = 1): Promise<boolean> {
    const userId = syncUserId();
    if (!userId) return false;
    return queueWrite(userId,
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

  /**
   * G4: the unload-flush twin of `save` — enqueues synchronously (see
   * `enqueueWriteSync`). Returns true when the write is durably in the
   * outbox; "saved" here means queued, not acked.
   */
  saveSync(symbol: string, prefs: Record<string, unknown>, revision = 1): boolean {
    const userId = syncUserId();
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
    if (!result.ok || syncUserId() !== userId) return null;
    return result.data ?? [];
  },

  /**
   * Upsert rows (insert or overwrite by the `on_conflict` key). The write
   * goes through the durable outbox, so it is retried in order when offline
   * and acked only after the database accepts it. Returns false when there
   * is no signed-in owner.
   */
  async upsert(table: SyncTable, rows: Record<string, unknown>[], onConflict: string): Promise<boolean> {
    const userId = syncUserId();
    if (!userId || !rows.length) return false;
    return queueWrite(userId, `/${table}?on_conflict=${onConflict}`, {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(rows),
    });
  },

  /** Hard-delete rows matching a PostgREST filter (e.g. `user_id=eq.…&id=eq.…`). */
  async remove(table: SyncTable, filter: string): Promise<boolean> {
    const userId = syncUserId();
    if (!userId) return false;
    return queueWrite(userId, `/${table}?${filter}`, { method: "DELETE" });
  },
};
