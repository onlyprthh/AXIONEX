/**
 * Nexus centralised persistence layer (Phase 2).
 *
 * ONE canonical module owns all durable state. Supabase is authoritative;
 * browser localStorage is a cache / offline queue only, never the source of
 * truth. The canonical identity is the Supabase user id (the owner) — the
 * local auth store's local user id is deliberately NOT used for persistence,
 * because the RLS policies only accept `auth.uid()`.
 *
 * Every collection is a `SyncedCollection`: a local cache (new `nexus:*`
 * key) plus Supabase writes through the existing durable outbox in
 * `services/supabase.ts` (the same ordered, acked, tab-coordinated outbox
 * that already serves drawings + chart preferences — extended, not replaced).
 * Deletes are tombstones (an upsert that sets `deleted_at` and bumps
 * `revision`), so a stale queued save cannot resurrect a deleted row.
 * Remote wins on equal-or-higher revision; local-only rows are preserved.
 *
 * Legacy browser-local data (the old `oc_*` / `watchlist_favorites` /
 * `replay_profiles_v1` keys) is imported once into the new cache on first
 * read, so nothing the user already has is lost. The full browser-data
 * migration (backup, dedup, summary) is Phase 3; this import only keeps
 * existing local data readable after the format change.
 *
 * Never log secrets. The anon key is only ever sent to the configured
 * Supabase host, as PostgREST requires (see services/supabase.ts).
 */

import { isUuid, uid } from "../lib/uid.ts";
import { jsonContentEqual } from "../lib/drawing-equals.ts";
import { safeStorage, strictLocalStorage } from "../lib/safe-storage.ts";
import {
  canSyncToSupabase,
  dispatchSyncStatus,
  getSupabaseAccessToken,
  getStoredSupabaseUserId,
  outboxKeyFor,
  resetSyncTelemetry,
  supabaseDrawings,
  supabasePrefs,
  supabaseRows,
  queueAtomicMutations,
  atomicDrawingsEnabled,
  atomicPrefsEnabled,
  readAtomicPaperRows,
  type AtomicMutation,
  type SyncTable,
} from "./supabase.ts";
import { bumpRevision, drawingScope, getPending, observeRevision, prefsScope } from "./revisions.ts";
import { workspaceKey, workspaceScope } from "./workspace-scope.ts";
import { getLockManager } from "../lib/web-locks.ts";
import { acknowledgedCollectionRevision } from "./collection-receipts.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

// ── Cross-tab cache refresh (G3) ──────────────────────────────────────────
// SyncedCollection.save() is a read-modify-write of the whole cache blob,
// and each tab reads the blob fresh at save time — but a tab's DISPLAYED
// rows go stale when another tab writes. A `storage` event fires in every
// OTHER tab when localStorage changes, so listen for it here (once, at
// module scope) and re-broadcast as SYNC_REMOTE_EVENT: every collection
// view already refreshes on that event, so tab B shows tab A's newer
// alert without a reload. The writing tab gets no storage event for its
// own write, so there is no echo loop. (The residual race — two tabs
// saving the same blob in the same instant — is unchanged; the refresh
// closes the stale-UI window that made it likely.)
const CACHE_KEY_TO_TABLE = new Map<string, SyncTable>();
const COLLECTION_SCOPE = ":scope:";
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (!event.key) return;
    const key = event.key;
    const scopeIndex = key.indexOf(COLLECTION_SCOPE);
    const activeOwner = ownerId();
    const activeScope = activeOwner ? outboxKeyFor(activeOwner) : "local";
    if (scopeIndex >= 0 && key.slice(scopeIndex + COLLECTION_SCOPE.length) !== activeScope) return;
    const table = CACHE_KEY_TO_TABLE.get(scopeIndex < 0 ? key : key.slice(0, scopeIndex));
    if (!table) return;
    window.dispatchEvent(new CustomEvent(SYNC_REMOTE_EVENT, { detail: { table, storage: true } }));
  });
}

// ── Identity ──────────────────────────────────────────────────────────────

/** The canonical owner id for all persistence: the Supabase Auth user id. */
export function ownerId(): string | null {
  return getStoredSupabaseUserId();
}

/** True only when the browser can sync (configured + signed in as the owner). */
export function isPersistenceActive(): boolean {
  return canSyncToSupabase();
}

/**
 * True when the current Supabase session carries the owner claim
 * (`app_metadata.nexus_owner === true`). The claim is issued by a trusted
 * admin operation; user-editable metadata grants no access.
 */
export function isOwnerSession(): boolean {
  const token = getSupabaseAccessToken();
  if (!token) return false;
  try {
    const payload = token.split(".")[1];
    if (!payload) return false;
    const parsed = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as {
      app_metadata?: { nexus_owner?: unknown };
      exp?: unknown;
    };
    if (typeof parsed.exp === "number" && parsed.exp * 1000 <= Date.now()) return false;
    return parsed.app_metadata?.nexus_owner === true;
  } catch {
    return false;
  }
}

// ── Row base ──────────────────────────────────────────────────────────────

export interface SyncRowBase {
  /** Row identity (uuid, or a synthetic key for composite-PK tables). */
  id: string;
  user_id: string;
  revision: number;
  deleted_at: string | null;
  updated_at: string;
  /**
   * The revision this row had when it last matched the cloud (the last
   * acknowledged write). Local-only — never sent to the database
   * (`rowOut` picks only the five DB columns) — and the baseline for
   * conflict detection: a conflict is when BOTH the local and the cloud
   * revision moved past this number and the content differs. Defaults
   * to 0 for cache entries written before Phase 4.
   */
  syncedRevision?: number;
}

type DbRow = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function isRecord(value: unknown): value is DbRow {
  return typeof value === "object" && value !== null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

// ── Conflict registry (Phase 4) ───────────────────────────────────────────
// When a local write and a cloud write disagree on the same row, the
// conflict is recorded here (persisted, so it survives a reload) and the
// cloud version is shown. The local version is preserved in the registry
// so the user can choose "Keep mine" — nothing is silently overwritten
// and nothing is silently lost.

export interface SyncConflict {
  table: SyncTable;
  key: string;
  /**
   * The local version (preserved; the visible merge shows the cloud
   * version). A collection row for the 13 collections, a DrawingLine
   * for drawings.
   */
  local: unknown;
  /** The cloud version (same shape as `local`). */
  remote: unknown;
  localRevision: number;
  remoteRevision: number;
  detectedAt: string;
  /** Extra context for resolution (e.g. `{ symbol }` for drawings). */
  meta?: Record<string, unknown>;
}

export const SYNC_CONFLICT_EVENT = "nexus-sync-conflict";
const SYNC_CONFLICTS_KEY = "nexus:sync:conflicts:v1";

function readConflicts(): SyncConflict[] | null {
  try {
    const raw = strictLocalStorage.getItem(workspaceKey(SYNC_CONFLICTS_KEY));
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every(
      (c): c is SyncConflict =>
        isRecord(c) && typeof c.table === "string" && typeof c.key === "string"
        && isRecord(c.local) && isRecord(c.remote)
        && typeof c.localRevision === "number" && Number.isSafeInteger(c.localRevision)
        && typeof c.remoteRevision === "number" && Number.isSafeInteger(c.remoteRevision)
        && typeof c.detectedAt === "string",
    )) return null;
    return parsed;
  } catch { return null; }
}
export function getConflicts(): SyncConflict[] {
  return readConflicts() ?? [];
}

function writeConflicts(conflicts: SyncConflict[]): boolean {
  const saved = safeStorage.setJSON(workspaceKey(SYNC_CONFLICTS_KEY), conflicts);
  if (!saved) dispatchSyncStatus("offline", "Conflict recovery could not be saved; the local edit is retained.");
  return saved;
}

/** Record (or refresh) a conflict for one table+key and notify listeners. */
export function recordConflict(
  table: SyncTable,
  key: string,
  local: unknown,
  remote: unknown,
  localRevision: number,
  remoteRevision: number,
  meta?: Record<string, unknown>,
): boolean {
  const snapshot = readConflicts();
  if (!snapshot) {
    dispatchSyncStatus("offline","Conflict registry is unreadable; original recovery data retained.");
    return false;
  }
  const existing = snapshot.find((c) => c.table === table && c.key === key);
  // A delayed fetch must not rewind the conflict or replace its latest cloud copy.
  if (existing && remoteRevision < existing.remoteRevision) return false;
  const conflicts = snapshot.filter((c) => !(c.table === table && c.key === key));
  const entry: SyncConflict = existing
    ? { ...existing, remote, remoteRevision, detectedAt: nowIso(), ...(meta ? { meta } : {}) }
    : { table, key, local, remote, localRevision, remoteRevision, detectedAt: nowIso(), ...(meta ? { meta } : {}) };
  conflicts.push(entry);
  if (!writeConflicts(conflicts)) return false;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SYNC_CONFLICT_EVENT, { detail: { table, key } }));
  }
  return true;
}

export function removeConflict(table: SyncTable, key: string): boolean {
  const snapshot = readConflicts();
  if (!snapshot || !writeConflicts(snapshot.filter((c) => !(c.table === table && c.key === key)))) return false;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SYNC_CONFLICT_EVENT, { detail: { table, key } }));
  return true;
}

export function clearConflicts(): void {
  if (!readConflicts() || !writeConflicts([])) return;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SYNC_CONFLICT_EVENT));
}

const DIAGNOSTIC_RESET_KEY = "nexus:sync:diagnostic-reset:20261130:v1";
const DIAGNOSTIC_ARCHIVE_PREFIX = "nexus:sync:conflict-recovery:v1:";

export function getDiagnosticResetAt(): string | null {
  const owner = workspaceScope();
  return owner ? safeStorage.getItem(workspaceKey(DIAGNOSTIC_RESET_KEY, owner)) : null;
}

/** Explicit clean baseline. Preserve competing edits in a separate recovery
 * snapshot before clearing the active conflict register. Never reset write
 * revisions, pending operations, auth, actual chart data or tombstones. */
export function resetDiagnosticHistory(once = false): boolean {
  const owner = workspaceScope();
  if (!owner) return false;
  const marker = workspaceKey(DIAGNOSTIC_RESET_KEY, owner);
  if (once && safeStorage.getItem(marker)) return true;
  const conflictKey = workspaceKey(SYNC_CONFLICTS_KEY, owner);
  let raw: string | null;
  try { raw = strictLocalStorage.getItem(conflictKey); } catch { return false; }
  const at = nowIso();
  if (raw && raw !== "[]") {
    const backupKey = workspaceKey(DIAGNOSTIC_ARCHIVE_PREFIX + at + ":" + uid(), owner);
    if (!safeStorage.setItem(backupKey, raw)) return false;
    // Do not erase an entry another tab changed during the archive step.
    try { if (strictLocalStorage.getItem(conflictKey) !== raw) return false; } catch { return false; }
  }
  if (!safeStorage.setItem(conflictKey, "[]")) return false;
  const telemetryCleared = resetSyncTelemetry();
  const recorded = telemetryCleared && safeStorage.setItem(marker, at);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SYNC_CONFLICT_EVENT));
  return recorded;
}

/** Only dismiss a conflict automatically when the preserved local version
 * itself is confirmed in the live database. Matching the displayed cloud
 * copy is insufficient: that could discard the preserved competing edit. */
export function reconcileConfirmedConflict(table: SyncTable, key: string, remote: unknown, revision: number, symbol: string): boolean {
  const conflict = getConflicts().find(c => c.table === table && c.key === key);
  if (!conflict || !Number.isFinite(revision) || revision < conflict.remoteRevision) return false;
  if (table !== "drawings" && table !== "chart_preferences") return false;
  if (table === "drawings" && conflict.meta?.symbol !== symbol) return false;
  if (getPending(table === "drawings" ? drawingScope(symbol, key) : prefsScope(symbol))) return false;
  if (!jsonContentEqual(conflict.local, remote)) return false;
  return removeConflict(table, key);
}

/** Read all affected symbols, not merely the currently open chart. No cloud
 * writes or local drawing mutations occur during this check. */
export async function recheckRecordedConflicts(): Promise<{ confirmed: number; remaining: number; unavailable: number }> {
  const owner = workspaceScope();
  const conflicts = getConflicts();
  const symbols = [...new Set(conflicts.filter(c => c.table === "drawings" && typeof c.meta?.symbol === "string").map(c => c.meta!.symbol as string))];
  const reads = await Promise.all(symbols.map(async symbol => {
    try { return [symbol, await supabaseDrawings.list(symbol)] as const; }
    catch { return [symbol, null] as const; }
  }));
  const rows = new Map(reads);
  const prefs = conflicts.some(c => c.table === "chart_preferences") ? await supabasePrefs.load("").catch(() => null) : null;
  let confirmed = 0, unavailable = 0;
  if (!owner || owner !== workspaceScope()) return { confirmed, remaining: getConflicts().length, unavailable: conflicts.length };
  for (const c of conflicts) {
    if (c.table === "drawings") {
      const symbol = typeof c.meta?.symbol === "string" ? c.meta.symbol : "";
      const list = rows.get(symbol);
      if (!list) { unavailable++; continue; }
      const row = list.find(r => r.drawing_id === c.key);
      if (row && !row.deleted_at && reconcileConfirmedConflict(c.table, c.key, row.drawing, row.revision, symbol)) confirmed++;
    } else if (c.table === "chart_preferences") {
      if (!prefs) { unavailable++; continue; }
      if (!prefs.deleted_at && reconcileConfirmedConflict(c.table, c.key, prefs.prefs, prefs.revision, "")) confirmed++;
    }
  }
  return { confirmed, remaining: getConflicts().length, unavailable };
}

/**
 * Compare two rows by their app data only (ignoring the sync metadata:
 * revision, syncedRevision, updated_at, user_id). Two revisions that
 * carry identical content are not a conflict.
 */
function rowDataEqual(a: SyncRowBase, b: SyncRowBase): boolean {
  const strip = (r: SyncRowBase): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r as unknown as Record<string, unknown>)) {
      if (k === "syncedRevision" || k === "updated_at" || k === "revision" || k === "user_id") continue;
      out[k] = v;
    }
    return out;
  };
  return jsonContentEqual(strip(a), strip(b));
}

// ── SyncedCollection ──────────────────────────────────────────────────────

/**
 * A durable collection: local cache + Supabase, through the outbox.
 *
 * `T` is the row shape the app works with (it always carries `id`,
 * `user_id`, `revision`, `deleted_at`, `updated_at`). `toRow` serialises a
 * row for PostgREST (stripping synthetic fields); `fromRow` parses a
 * database row back. `keyOf` is the merge identity — for uuid-PK tables it
 * is the id, for name-keyed tables it is the name, for composite-PK tables
 * it is the composite key.
 */
export interface CollectionConfig<T extends SyncRowBase> {
  table: SyncTable;
  /** Local cache key (new `nexus:*` key; legacy data is imported once). */
  cacheKey: string;
  /** PostgREST `on_conflict` target (must match a unique constraint). */
  conflict: string;
  keyOf: (row: T) => string;
  toRow: (row: T) => DbRow;
  fromRow: (row: DbRow) => T | null;
  /** Legacy localStorage key holding the same data in the old app shape. */
  legacyKey?: string;
  /** Convert legacy app-shaped items into rows (revision 1, no tombstones). */
  legacyToRows?: (legacy: unknown) => T[];
  /**
   * PostgREST order column for load() (default `updated_at.asc`).
   * paper_history is the one table without `updated_at` — it orders by
   * `created_at.asc` instead (ordering by a missing column 400s every
   * load).
   */
  orderBy?: string;
}

interface CacheState<T> {
  rows: T[];
  /** Keys tombstoned locally (key -> deleted_at ISO). Survives remote loads. */
  tombstones: Record<string, string>;
}

export class SyncedCollection<T extends SyncRowBase> {
  readonly table: SyncTable;
  private readonly cacheKey: string;
  private readonly conflict: string;
  private readonly keyOf: (row: T) => string;
  private readonly toRow: (row: T) => DbRow;
  private readonly fromRow: (row: DbRow) => T | null;
  private readonly legacyKey?: string;
  private readonly legacyToRows?: (legacy: unknown) => T[];
  private readonly orderBy: string;
  private legacyImported = false;

  constructor(config: CollectionConfig<T>) {
    this.table = config.table;
    this.cacheKey = config.cacheKey;
    CACHE_KEY_TO_TABLE.set(config.cacheKey, config.table);
    this.conflict = config.conflict;
    this.keyOf = config.keyOf;
    this.toRow = config.toRow;
    this.fromRow = config.fromRow;
    this.legacyKey = config.legacyKey;
    this.legacyToRows = config.legacyToRows;
    this.orderBy = config.orderBy ?? "updated_at.asc";
  }

  // ── Local cache ──

  private scopedCacheKey(owner: string | null): string {
    return this.cacheKey + COLLECTION_SCOPE + (owner ? outboxKeyFor(owner) : "local");
  }

  private readState(): CacheState<T> | null {
    try {
      const owner = ownerId();
      const scoped = strictLocalStorage.getItem(this.scopedCacheKey(owner));
      const raw = scoped ?? strictLocalStorage.getItem(this.cacheKey);
      if (raw === null) return { rows: [], tombstones: {} };
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed) || !Array.isArray(parsed.rows) ||
          !parsed.rows.every(r => isRecord(r) && typeof r.id === "string")) return null;
      const belongs = (r:Record<string,unknown>) => owner ? r.user_id === owner : r.user_id == null || r.user_id === "";
      // A scoped cache must never silently discard foreign or damaged rows.
      if (scoped !== null && !parsed.rows.every(belongs)) return null;
      const rows = (parsed.rows.filter(belongs) as T[]).map(row=>{
        if(!owner||row.syncedRevision===row.revision)return row;
        const confirmed=acknowledgedCollectionRevision(outboxKeyFor(owner),this.table,this.toRow(row));
        return confirmed===null?row:{...row,syncedRevision:confirmed};
      });
      if (parsed.tombstones !== undefined && !isRecord(parsed.tombstones)) return null;
      const tombstones: Record<string,string> = Object.create(null) as Record<string,string>;
      for (const [key,value] of Object.entries(parsed.tombstones ?? {})) {
        if (typeof value !== "string") return null;
        tombstones[key]=value;
      }
      if (scoped === null) {
        const keys = new Set(rows.map(this.keyOf));
        for (const key of Object.keys(tombstones)) if (!keys.has(key)) delete tombstones[key];
      }
      return {rows,tombstones};
    } catch { return null; }
  }

  private readWritableState(): CacheState<T> | null {
    const state=this.readState();
    if (!state) dispatchSyncStatus("offline", `${this.table}: cache unreadable; existing data preserved`);
    return state;
  }

  private writeState(state: CacheState<T>): boolean {
    const saved = safeStorage.setJSON(this.scopedCacheKey(ownerId()), state);
    if (!saved) dispatchSyncStatus("offline", `${this.table}: browser storage rejected the checkpoint; no local save confirmed`);
    return saved;
  }

  /** Import legacy browser-local data once (old key, old app shape). */
  private importLegacy(state: CacheState<T>): CacheState<T> {
    // Ownerless legacy keys are available in local mode. Automatically
    // assigning them to whichever authenticated account opens this origin
    // would copy one person's workspace into another account.
    if (ownerId() || this.legacyImported || !this.legacyKey || !this.legacyToRows) return state;
    if (state.rows.length > 0) return state;
    try {
      const raw = safeStorage.getItem(this.legacyKey);
      if (!raw) return state;
      const legacy: unknown = JSON.parse(raw);
      const rows = this.legacyToRows(legacy).filter((r) => r.id);
      if (!rows.length) return state;
      const next = { rows, tombstones: state.tombstones };
      this.legacyImported = this.writeState(next);
      return next;
    } catch {
      return state;
    }
  }

  canBackUpLegacyKey(key: string, owner: string): boolean {
    if (this.legacyKey !== key) return false;
    const claim = safeStorage.getItem(this.cacheKey + ":legacy-owner");
    return claim === null || claim === outboxKeyFor(owner);
  }

  /** Adopt unassigned Phase 2 data through the existing owner migration only. */
  async adoptLegacyForOwner(owner: string, backup: Readonly<Record<string, string>>): Promise<void> {
    const claimKey = this.cacheKey + ":legacy-owner";
    const adopt = () => {
      if (!this.legacyKey || !this.legacyToRows || ownerId() !== owner || !isOwnerSession()) return;
      const state = this.readWritableState();
      if (!state) throw new Error("Existing collection could not be read");
      if (state.rows.length > 0) return;
      const claim = outboxKeyFor(owner);
      const previousClaim = safeStorage.getItem(claimKey);
      if (previousClaim !== null && previousClaim !== claim) return;
      const raw = safeStorage.getItem(this.legacyKey);
      if (!raw) return;
      if (raw !== backup[this.legacyKey]) throw new Error("Legacy collection changed after its backup");
      const rows = this.legacyToRows(JSON.parse(raw))
        .filter((row) => row.id && (!row.user_id || row.user_id === owner))
        .map((row) => ({ ...row, user_id: owner }));
      if (!rows.length) return;
      if (previousClaim === null && !safeStorage.setItem(claimKey, claim)) throw new Error("Legacy owner claim could not be stored");
      if (safeStorage.getItem(claimKey) !== claim) return;
      if (!this.writeState({ rows, tombstones: state.tombstones })) throw new Error("Legacy collection could not be stored");
    };
    const locks = getLockManager();
    if (locks) await locks.request(claimKey, adopt);
    else adopt();
  }

  /** Cached rows, excluding tombstones. Synchronous — safe for render paths. */
  getAll(): T[] {
    const raw = this.readState();
    if (!raw) return [];
    const state = this.importLegacy(raw);
    const deleted = new Set(Object.keys(state.tombstones));
    return state.rows.filter((r) => r.deleted_at == null && !deleted.has(this.keyOf(r)));
  }

  /** Retained tombstones prevent a renamed watchlist from returning as a local-only list. */
  deletedKeys(): string[] {
    const state = this.readState();
    if (!state) return [];
    return [...new Set([...Object.keys(state.tombstones), ...state.rows.filter(r => r.deleted_at != null).map(this.keyOf)])];
  }

  /** One cached row by key, or null. */
  get(key: string): T | null {
    return this.getAll().find((r) => this.keyOf(r) === key) ?? null;
  }

  // ── Remote ──

  /**
   * Load from Supabase and merge into the cache. The merge fetches
   * tombstoned rows too, so a delete on another device propagates here
   * instead of resurrecting. Rules, in order:
   *  - a remote tombstone wins unless this device edited the row after
   *    the last sync (an edit after a delete resurrects it on the next
   *    save);
   *  - a local tombstone suppresses a stale remote row;
   *  - when BOTH sides changed since the last synced revision and the
   *    content differs, it is a conflict: the conflict is recorded
   *    (the local version is preserved for "Keep mine") and the cloud
   *    version is shown — never silently overwritten;
   *  - otherwise the newer revision wins; local-only rows are preserved.
   * Returns the merged cache. When sync is unavailable this is a no-op
   * returning the local cache.
   */
  async load(): Promise<T[]> {
    return await this.loadFromCloud() ?? this.getAll();
  }

  /** Distinguish a confirmed empty cloud collection from an unavailable one. */
  async loadFromCloud(): Promise<T[] | null> {
    const user = ownerId();
    if (!user) return null;
    const remote = await supabaseRows.list<DbRow>(
      this.table,
      `user_id=eq.${encodeURIComponent(user)}&select=*&order=${this.orderBy}`,
    );
    if (!remote || ownerId() !== user) return null;
    // The request can outlive a local edit. Merge against the current
    // cache so the completed request cannot replace a newer snapshot.
    const raw = this.readWritableState();
    if (!raw) return null;
    const state = this.importLegacy(raw);
    const byKey = new Map<string, T>();
    const tombstones = { ...state.tombstones };
    for (const row of state.rows) byKey.set(this.keyOf(row), row);
    for (const dbRow of remote) {
      const row = this.fromRow(dbRow);
      if (!row) continue;
      const key = this.keyOf(row);
      const local = byKey.get(key);
      const acknowledged = local?.syncedRevision ?? 0;
      if (row.revision < acknowledged) continue;
      if (row.deleted_at) {
        // Keep confirmed tombstone revisions for EVERY collection. Dropping
        // the row loses its expected base and makes a later explicit re-add
        // start at revision 1, permanently conflicting with the database.
        if (local && local.revision > acknowledged) {
          if (row.revision <= acknowledged) continue;
          if (!rowDataEqual(local, row) || !local.deleted_at) {
            if (!recordConflict(this.table, key, local, row, local.revision, row.revision)) continue;
          }
        }
        byKey.set(key, { ...row, syncedRevision: row.revision });
        tombstones[key] = row.deleted_at;
        continue;
      }
      const tombstonedAt = tombstones[key];
      if (tombstonedAt) {
        // Unknown legacy deletes or a pending local deletion are not
        // superseded by a stale remote live row.
        if (!local || local.revision > acknowledged || row.revision <= acknowledged) {
          if (local && row.revision > acknowledged && local.revision > acknowledged) {
            recordConflict(this.table,key,local,row,local.revision,row.revision);
          }
          continue;
        }
        delete tombstones[key];
      }
      if (!local) {
        byKey.set(key, { ...row, syncedRevision: row.revision });
        continue;
      }
      const synced = local.syncedRevision ?? 0;
      const localChanged = local.revision > synced;
      const remoteChanged = row.revision > synced;
      if (localChanged && remoteChanged && !rowDataEqual(local, row)) {
        if (!recordConflict(this.table, key, local, row, local.revision, row.revision)) continue;
        byKey.set(key, { ...row, syncedRevision: row.revision });
        continue;
      }
      if (remoteChanged || row.revision >= local.revision) {
        byKey.set(key, { ...row, syncedRevision: row.revision });
      }
      // Otherwise only the local side changed: keep it; the next save
      // uploads it with a higher revision.
    }
    const next: CacheState<T> = { rows: [...byKey.values()], tombstones };
    return this.writeState(next) ? this.getAll() : null;
  }

  // ── Writes ──

  private queueUpsert(rows: T[]): Promise<boolean> {
    const user = ownerId();
    if (!user) return Promise.resolve(false);
    const dbRows = rows.map((r) => ({ ...this.toRow(r), user_id: user }));
    if (this.table !== "watchlists") return supabaseRows.upsert(this.table, dbRows, this.conflict);
    // PostgREST requires homogeneous JSON keys in a bulk insert. A new
    // local watchlist omits the UUID, while a confirmed row includes it.
    // Keep ordinary catalogue saves in homogeneous groups. The two UUID
    // rows used by an atomic rename stay together in one transaction.
    const groups = new Map<string, DbRow[]>();
    for (const row of dbRows) {
      const shape = JSON.stringify(Object.keys(row).sort());
      const group = groups.get(shape) ?? [];
      group.push(row);
      groups.set(shape, group);
    }
    return (async () => {
      let ok = true;
      for (const group of groups.values()) {
        if (ownerId() !== user) return false;
        ok = (await supabaseRows.upsert(this.table, group, this.conflict)) && ok;
      }
      return ok && ownerId() === user;
    })();
  }

  /**
   * Save (insert or overwrite) one row. Bumps the revision, stamps
   * `updated_at`, clears any tombstone. The local cache updates
   * immediately; the Supabase write goes through the durable outbox.
   */
  async save(row: T): Promise<boolean> {
    const user = ownerId();
    if (row.user_id && row.user_id !== user) return false;
    const raw = this.readWritableState();
    if (!raw) return false;
    const state = this.importLegacy(raw);
    const key = this.keyOf(row);
    const existing = state.rows.find((r) => this.keyOf(r) === key);
    const saved: T = {
      ...row,
      id: existing?.id ?? row.id,
      user_id: user ?? existing?.user_id ?? "",
      revision: (existing?.revision ?? 0) + 1,
      deleted_at: null,
      updated_at: nowIso(),
      // The synced baseline belongs to the row, not to the value being
      // saved — a caller that passes a fresh object must not wipe it, or
      // the next load would see the local revision above a zero baseline
      // and report a false conflict.
      syncedRevision: existing?.syncedRevision ?? 0,
    };
    const rows = state.rows.filter((r) => this.keyOf(r) !== key);
    rows.push(saved);
    const tombstones = { ...state.tombstones };
    delete tombstones[key];
    if (!this.writeState({ rows, tombstones }) || !user) return false;
    const ok = await this.queueUpsert([saved]);
    return ok && ownerId() === user && this.markSynced(saved);
  }

  /**
   * Mark a row as matching the cloud at `revision` (its write was
   * acknowledged). Only advances the baseline when the cached row is
   * still the revision that was acked — a newer local edit must not be
   * marked as synced. Without this, the next load would see the local
   * revision above the baseline and could report a false conflict.
   */
  private markSynced(expected: T): boolean {
    const state = this.readWritableState();
    if (!state) return false;
    const idx = state.rows.findIndex(r=>this.keyOf(r)===this.keyOf(expected));
    // Same-revision concurrent writers may have different content.
    if(idx<0||state.rows[idx]!.revision!==expected.revision||!rowDataEqual(state.rows[idx]!,expected))return true;
    state.rows[idx]={...state.rows[idx]!,syncedRevision:expected.revision};
    return this.writeState(state);
  }

  /** Rename a name-keyed watchlist with a single transactional batch:
   * the old name is tombstoned and the new name gets its own row identity.
   * The existing name-keyed conflict protocol remains compatible. */
  async renameWatchlist(previousKey: string, source: T, renamed: T): Promise<boolean> {
    const user = ownerId();
    if (this.table !== "watchlists" || !user || source.user_id !== user || renamed.user_id !== user) return false;
    const key = this.keyOf(renamed);
    if (key === previousKey) return true;
    const state = this.readWritableState();
    if (!state) return false;
    const previous = state.rows.find(r => this.keyOf(r) === previousKey);
    const target = state.rows.find(r => this.keyOf(r) === key);
    if (target && target.deleted_at == null && !state.tombstones[key]) return false;
    const at = nowIso();
    const old: T = { ...(previous ?? source), revision: (previous?.revision ?? 0) + 1, deleted_at: at, updated_at: at };
    const next: T = { ...renamed, id: target?.id ?? renamed.id, revision: (target?.revision ?? 0) + 1, deleted_at: null, updated_at: at, syncedRevision: target?.syncedRevision ?? 0 };
    const tombstones = { ...state.tombstones, [previousKey]: at };
    delete tombstones[key];
    const rows = [...state.rows.filter(r => this.keyOf(r) !== previousKey && this.keyOf(r) !== key), old, next];
    if (!this.writeState({ rows, tombstones })) return false;
    const ok = await this.queueUpsert([old, next]);
    if (!ok || ownerId() !== user) return false;
    const oldAck = this.markSynced(old);
    const newAck = this.markSynced(next);
    return oldAck && newAck;
  }

  /**
   * Delete one row by key: tombstone it (`deleted_at` + bumped revision)
   * so the delete propagates to the cloud and a stale queued save cannot
   * resurrect it — the same tombstone protocol as `renameWatchlist`.
   * When the row was never synced here, only the local tombstone is
   * recorded, so a stale remote row of the same name cannot resurrect it
   * on the next load.
   */
  async deleteByKey(key: string): Promise<boolean> {
    const user = ownerId();
    if (!user) return false;
    const state = this.readWritableState();
    if (!state) return false;
    const at = nowIso();
    const tombstones = { ...state.tombstones, [key]: at };
    const existing = state.rows.find((r) => this.keyOf(r) === key);
    if (!existing) return this.writeState({ rows: state.rows, tombstones });
    const deleted: T = { ...existing, revision: existing.revision + 1, deleted_at: at, updated_at: at };
    const rows = [...state.rows.filter((r) => this.keyOf(r) !== key), deleted];
    if (!this.writeState({ rows, tombstones })) return false;
    const ok = await this.queueUpsert([deleted]);
    if (!ok || ownerId() !== user) return false;
    return this.markSynced(deleted);
  }

  /** Save several rows in one outbox write (one batch upsert). */
  async saveMany(items: T[]): Promise<boolean> {
    const user = ownerId();
    if (items.some((row) => row.user_id && row.user_id !== user)) return false;
    const raw = this.readWritableState();
    if (!raw) return false;
    const state = this.importLegacy(raw);
    const saved: T[] = [];
    const rows = [...state.rows];
    const tombstones = { ...state.tombstones };
    for (const item of items) {
      const key = this.keyOf(item);
      const idx = rows.findIndex((r) => this.keyOf(r) === key);
      const next: T = {
        ...item,
        id: idx >= 0 ? rows[idx]!.id : item.id,
        user_id: user ?? (idx >= 0 ? rows[idx]!.user_id : ""),
        revision: (idx >= 0 ? rows[idx]!.revision : 0) + 1,
        deleted_at: null,
        updated_at: nowIso(),
        syncedRevision: idx >= 0 ? (rows[idx]!.syncedRevision ?? 0) : 0,
      };
      if (idx >= 0) rows[idx] = next;
      else rows.push(next);
      delete tombstones[key];
      saved.push(next);
    }
    if (!this.writeState({ rows, tombstones }) || !user || !saved.length) return false;
    const ok = await this.queueUpsert(saved);
    if (!ok || ownerId() !== user) return false;
    return saved.map(row => this.markSynced(row)).every(Boolean);
  }

  /** Readback for local-only recovery; an unreadable cache is never a match. */
  matchesLocal(items: T[], exact = false): boolean {
    const state = this.readState();
    if (!state) return false;
    const rows = state.rows.filter(row => !row.deleted_at && !state.tombstones[this.keyOf(row)]);
    return (!exact || rows.length === items.length) && items.every(item => {
      const row = rows.find(candidate => this.keyOf(candidate) === this.keyOf(item));
      return !!row && rowDataEqual(row, item);
    });
  }

  /**
   * Update the local cache only (no Supabase write). For high-frequency
   * writers (e.g. replay profiles, saved after every move): the cache is
   * updated immediately so a crash loses nothing, and the caller flushes
   * to Supabase on a debounce via `flush()`.
   */
  saveLocal(items: T[]): boolean {
    const user = ownerId();
    if (items.some((row) => row.user_id && row.user_id !== user)) return false;
    const raw = this.readWritableState();
    if (!raw) return false;
    const state = this.importLegacy(raw);
    const rows = [...state.rows];
    const tombstones = { ...state.tombstones };
    for (const item of items) {
      const key = this.keyOf(item);
      const idx = rows.findIndex((r) => this.keyOf(r) === key);
      const next: T = {
        ...item,
        id: idx >= 0 ? rows[idx]!.id : item.id,
        user_id: user ?? "",
        revision: (idx >= 0 ? rows[idx]!.revision : 0) + 1,
        deleted_at: null,
        updated_at: nowIso(),
        syncedRevision: idx >= 0 ? (rows[idx]!.syncedRevision ?? 0) : 0,
      };
      if (idx >= 0) rows[idx] = next;
      else rows.push(next);
      delete tombstones[key];
    }
    return this.writeState({ rows, tombstones });
  }

  /**
   * Queue a Supabase upsert of every cached row (including tombstones),
   * without changing revisions. Pairs with `saveLocal` for debounced
   * flushing. Returns false when there is no signed-in owner.
   */
  async flush(): Promise<boolean> {
    const user = ownerId();
    if (!user) return false;
    const raw = this.readWritableState();
    if (!raw) return false;
    const state = this.importLegacy(raw);
    if (!state.rows.length) return false;
    return this.queueUpsert(state.rows);
  }

  /**
   * Delete one row by key. This is a tombstone: the row is marked
   * `deleted_at` (bumped revision) and upserted, never hard-deleted, so a
   * stale queued save on another device cannot resurrect it.
   */
  async remove(key: string): Promise<boolean> {
    const user = ownerId();
    const raw = this.readWritableState();
    if (!raw) return false;
    const state = this.importLegacy(raw);
    const existing = state.rows.find((r) => this.keyOf(r) === key);
    if (!existing) return false;
    const at = nowIso();
    const tombstoned: T = { ...existing, revision: existing.revision + 1, deleted_at: at, updated_at: at };
    const rows = state.rows.map((r) => (this.keyOf(r) === key ? tombstoned : r));
    const tombstones = { ...state.tombstones, [key]: at };
    if (!this.writeState({ rows, tombstones }) || !user) return false;
    const ok = await this.queueUpsert([tombstoned]);
    return ok && ownerId() === user && this.markSynced(tombstoned);
  }
}

// ── Shared row helpers ────────────────────────────────────────────────────

function rowBase(row: DbRow, fallbackId: string): SyncRowBase {
  return {
    id: asString(row.id, fallbackId),
    user_id: asString(row.user_id),
    revision: asNumber(row.revision, 1),
    deleted_at: typeof row.deleted_at === "string" ? row.deleted_at : null,
    updated_at: asString(row.updated_at, nowIso()),
  };
}

function rowOut(row: SyncRowBase): DbRow {
  return {
    id: row.id,
    user_id: row.user_id,
    revision: row.revision,
    deleted_at: row.deleted_at,
    updated_at: row.updated_at,
  };
}

/**
 * The wire form for a NAME-keyed row (watchlists, templates, replay,
 * workspaces, paper accounts): the upsert merges by name/label, so a
 * local string id ("red", "forex", a legacy id) must never reach the
 * uuid `id` column — omit it and the database generates one. Id-keyed
 * tables keep `rowOut`: the id IS the merge identity there.
 */
function rowOutNamed(row: SyncRowBase): DbRow {
  const out = rowOut(row);
  if (!isUuid(row.id)) delete out.id;
  return out;
}

// ── Watchlists ────────────────────────────────────────────────────────────

export interface WatchlistRow extends SyncRowBase {
  name: string;
  symbols: string[];
  groups: Array<{ name: string; symbols: string[] }>;
  is_default: boolean;
  created_at: string;
}

function watchlistFromRow(row: DbRow): WatchlistRow | null {
  if (typeof row.name !== "string") return null;
  return {
    ...rowBase(row, ""),
    name: row.name,
    symbols: asStringArray(row.symbols),
    groups: Array.isArray(row.groups)
      ? row.groups
          .filter((g): g is { name: string; symbols: string[] } =>
            isRecord(g) && typeof g.name === "string",
          )
          .map((g) => ({ name: g.name, symbols: asStringArray(g.symbols) }))
      : [],
    is_default: row.is_default === true,
    created_at: asString(row.created_at, nowIso()),
  };
}

function watchlistToRow(row: WatchlistRow): DbRow {
  return { ...rowOutNamed(row), name: row.name, symbols: row.symbols, groups: row.groups, is_default: row.is_default, created_at: row.created_at };
}

export const watchlistsCollection = new SyncedCollection<WatchlistRow>({
  table: "watchlists",
  cacheKey: "nexus:watchlists:v1",
  conflict: "user_id,name",
  keyOf: (r) => `name:${r.name}`,
  toRow: watchlistToRow,
  fromRow: watchlistFromRow,
});

// ── Watchlist favorites ───────────────────────────────────────────────────

export interface FavoriteRow extends SyncRowBase {
  symbol: string;
  sort_order: number;
  created_at: string;
}

function favoriteFromRow(row: DbRow): FavoriteRow | null {
  if (typeof row.symbol !== "string") return null;
  return {
    ...rowBase(row, row.symbol),
    id: row.symbol,
    symbol: row.symbol,
    sort_order: asNumber(row.sort_order),
    created_at: asString(row.created_at, nowIso()),
  };
}

function favoriteToRow(row: FavoriteRow): DbRow {
  // No `id` column on watchlist_favorites (PK is user_id + symbol).
  const { id: _id, ...rest } = rowOut(row);
  void _id;
  return { ...rest, symbol: row.symbol, sort_order: row.sort_order, created_at: row.created_at };
}

export const favoritesCollection = new SyncedCollection<FavoriteRow>({
  table: "watchlist_favorites",
  cacheKey: "nexus:favorites:v1",
  conflict: "user_id,symbol",
  keyOf: (r) => r.symbol,
  toRow: favoriteToRow,
  fromRow: favoriteFromRow,
  legacyKey: "watchlist_favorites",
  legacyToRows: (legacy) => {
    if (!Array.isArray(legacy)) return [];
    return legacy
      .filter((s): s is string => typeof s === "string")
      .map((symbol, i) => ({
        id: symbol,
        user_id: "",
        symbol,
        sort_order: i,
        revision: 1,
        deleted_at: null,
        created_at: nowIso(),
        updated_at: nowIso(),
      }));
  },
});

/** The favorite symbols, as a set (the shape WatchlistPanel uses). */
export function getFavoriteSymbols(): Set<string> {
  return new Set(favoritesCollection.getAll().map((r) => r.symbol));
}

export async function setFavorite(symbol: string, on: boolean): Promise<boolean> {
  if (on) {
    const order = favoritesCollection.getAll().length;
    return favoritesCollection.save({
      id: symbol,
      user_id: ownerId() ?? "",
      symbol,
      sort_order: order,
      revision: 1,
      deleted_at: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    });
  }
  return favoritesCollection.remove(symbol);
}

// ── Chart templates ───────────────────────────────────────────────────────

export interface ChartTemplateRow extends SyncRowBase {
  name: string;
  layout_type: string;
  /** The template panels (ChartTemplateContent[]). */
  content: unknown[];
  is_default: boolean;
  created_at: string;
}

function templateFromRow(row: DbRow): ChartTemplateRow | null {
  if (typeof row.name !== "string") return null;
  return {
    ...rowBase(row, ""),
    name: row.name,
    layout_type: asString(row.layout_type, "SINGLE"),
    content: Array.isArray(row.content) ? row.content : [],
    is_default: row.is_default === true,
    created_at: asString(row.created_at, nowIso()),
  };
}

function templateToRow(row: ChartTemplateRow): DbRow {
  return { ...rowOutNamed(row), name: row.name, layout_type: row.layout_type, content: row.content, is_default: row.is_default, created_at: row.created_at };
}

export const templatesCollection = new SyncedCollection<ChartTemplateRow>({
  table: "chart_templates",
  cacheKey: "nexus:templates:v1",
  conflict: "user_id,name",
  keyOf: (r) => `name:${r.name}`,
  toRow: templateToRow,
  fromRow: templateFromRow,
  legacyKey: "oc_chart_templates",
  legacyToRows: (legacy) => {
    if (!Array.isArray(legacy)) return [];
    const rows: ChartTemplateRow[] = [];
    for (const t of legacy) {
      if (!isRecord(t) || typeof t.name !== "string") continue;
      rows.push({
        id: asString(t.id, uid()),
        user_id: "",
        name: t.name,
        layout_type: asString(t.layoutType, "SINGLE"),
        content: Array.isArray(t.panels) ? t.panels : [],
        is_default: t.isDefault === true,
        revision: 1,
        deleted_at: null,
        created_at: asString(t.updatedAt, nowIso()),
        updated_at: asString(t.updatedAt, nowIso()),
      });
    }
    return rows;
  },
});

// ── Dialog presets (Phase 4) ──────────────────────────────────────────────
// The Chart Settings dialog's "Save as…" templates are appearance
// snapshots (a subset of ChartPreferences), a different shape from the
// chart-layout templates the chart-templates API serves. They share the
// `chart_templates` table, marked `layout_type: "SETTINGS"` so the
// layout-template list can filter them out. The dialog keeps its
// localStorage key (`opencharts_chart_templates`) as the offline cache;
// these helpers are the synced layer on top of it.

export const DIALOG_PRESET_LAYOUT_TYPE = "SETTINGS";

/** A dialog preset: name -> the prefs patch it applies. */
export type DialogPresetMap = Record<string, Record<string, unknown>>;

/** Load the synced dialog presets (name -> prefs patch). */
export async function loadDialogPresets(): Promise<DialogPresetMap> {
  await templatesCollection.load();
  const out: DialogPresetMap = {};
  for (const row of templatesCollection.getAll()) {
    if (row.layout_type !== DIALOG_PRESET_LAYOUT_TYPE) continue;
    const content = Array.isArray(row.content) ? row.content[0] : null;
    if (content && typeof content === "object") out[row.name] = content as Record<string, unknown>;
  }
  return out;
}

/** Save a dialog preset (upsert by name; syncs when signed in). */
export async function saveDialogPreset(name: string, prefs: Record<string, unknown>): Promise<boolean> {
  return templatesCollection.save({
    id: uid(),
    user_id: ownerId() ?? "",
    name,
    layout_type: DIALOG_PRESET_LAYOUT_TYPE,
    content: [prefs],
    is_default: false,
    revision: 1,
    deleted_at: null,
    created_at: nowIso(),
    updated_at: nowIso(),
  });
}

/** Delete a dialog preset (tombstone; syncs when signed in). */
export async function removeDialogPreset(name: string): Promise<boolean> {
  return templatesCollection.remove(`name:${name}`);
}

// ── Journal ───────────────────────────────────────────────────────────────

export interface JournalRow extends SyncRowBase {
  account_id: string;
  position_id: string | null;
  symbol_name: string | null;
  side: string | null;
  entry_price: number | null;
  exit_price: number | null;
  pnl: number | null;
  emotion: string | null;
  setup_type: string | null;
  rating: number | null;
  tags: string[];
  notes: string;
  created_at: string;
  idempotency_key: string | null;
}

/** The app's JournalEntry shape (see services/api/journal.ts). */
export interface JournalEntryShape {
  id: string;
  accountId: string;
  positionId?: string | null;
  symbolName?: string | null;
  side?: string | null;
  entryPrice?: number | null;
  exitPrice?: number | null;
  pnl?: number | null;
  emotion?: string | null;
  setupType?: string | null;
  rating?: number | null;
  tags: string[];
  notes: string;
  createdAt: string;
}

/** App JournalEntry -> journal row. The entry id doubles as the idempotency key. */
export function journalEntryToRow(e: JournalEntryShape): JournalRow {
  return {
    id: e.id,
    user_id: ownerId() ?? "",
    account_id: e.accountId,
    position_id: e.positionId ?? null,
    symbol_name: e.symbolName ?? null,
    side: e.side ?? null,
    entry_price: e.entryPrice ?? null,
    exit_price: e.exitPrice ?? null,
    pnl: e.pnl ?? null,
    emotion: e.emotion ?? null,
    setup_type: e.setupType ?? null,
    rating: e.rating ?? null,
    tags: e.tags ?? [],
    notes: e.notes ?? "",
    revision: 1,
    deleted_at: null,
    created_at: e.createdAt,
    updated_at: e.createdAt,
    idempotency_key: e.id,
  };
}

/** Journal row -> app JournalEntry. */
export function journalRowToEntry(r: JournalRow): JournalEntryShape {
  return {
    id: r.id,
    accountId: r.account_id,
    positionId: r.position_id,
    symbolName: r.symbol_name,
    side: r.side,
    entryPrice: r.entry_price,
    exitPrice: r.exit_price,
    pnl: r.pnl,
    emotion: r.emotion,
    setupType: r.setup_type,
    rating: r.rating,
    tags: r.tags,
    notes: r.notes,
    createdAt: r.created_at,
  };
}

/**
 * All journal entries, newest first (call `loadJournal()` first to merge
 * remote). Ties on `created_at` (same millisecond) break by cache position:
 * the later-inserted row is the newer one.
 */
export function getJournalEntries(): JournalEntryShape[] {
  const rows = journalCollection.getAll();
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const byDate = b.row.created_at.localeCompare(a.row.created_at);
      return byDate !== 0 ? byDate : b.index - a.index;
    })
    .map(({ row }) => journalRowToEntry(row));
}

/** Merge the remote journal into the local cache. No-op when not signed in. */
export function loadJournal(): Promise<JournalEntryShape[]> {
  return journalCollection.load().then((rows) => rows.map(journalRowToEntry));
}

function journalFromRow(row: DbRow): JournalRow | null {
  return {
    ...rowBase(row, ""),
    account_id: asString(row.account_id),
    position_id: typeof row.position_id === "string" ? row.position_id : null,
    symbol_name: typeof row.symbol_name === "string" ? row.symbol_name : null,
    side: typeof row.side === "string" ? row.side : null,
    entry_price: typeof row.entry_price === "number" ? row.entry_price : null,
    exit_price: typeof row.exit_price === "number" ? row.exit_price : null,
    pnl: typeof row.pnl === "number" ? row.pnl : null,
    emotion: typeof row.emotion === "string" ? row.emotion : null,
    setup_type: typeof row.setup_type === "string" ? row.setup_type : null,
    rating: typeof row.rating === "number" ? row.rating : null,
    tags: asStringArray(row.tags),
    notes: asString(row.notes),
    created_at: asString(row.created_at, nowIso()),
    idempotency_key: typeof row.idempotency_key === "string" ? row.idempotency_key : null,
  };
}

function journalToRow(row: JournalRow): DbRow {
  return {
    ...rowOut(row),
    account_id: row.account_id,
    position_id: row.position_id,
    symbol_name: row.symbol_name,
    side: row.side,
    entry_price: row.entry_price,
    exit_price: row.exit_price,
    pnl: row.pnl,
    emotion: row.emotion,
    setup_type: row.setup_type,
    rating: row.rating,
    tags: row.tags,
    notes: row.notes,
    created_at: row.created_at,
    idempotency_key: row.idempotency_key ?? row.id,
  };
}

export const journalCollection = new SyncedCollection<JournalRow>({
  table: "journal_entries",
  cacheKey: "nexus:journal:v1",
  conflict: "id",
  keyOf: (r) => r.id,
  toRow: journalToRow,
  fromRow: journalFromRow,
  legacyKey: "oc_journal_entries",
  legacyToRows: (legacy) => {
    if (!Array.isArray(legacy)) return [];
    const rows: JournalRow[] = [];
    for (const e of legacy) {
      if (!isRecord(e) || typeof e.id !== "string") continue;
      rows.push({
        id: e.id,
        user_id: "",
        account_id: asString(e.accountId),
        position_id: typeof e.positionId === "string" ? e.positionId : null,
        symbol_name: typeof e.symbolName === "string" ? e.symbolName : null,
        side: typeof e.side === "string" ? e.side : null,
        entry_price: typeof e.entryPrice === "number" ? e.entryPrice : null,
        exit_price: typeof e.exitPrice === "number" ? e.exitPrice : null,
        pnl: typeof e.pnl === "number" ? e.pnl : null,
        emotion: typeof e.emotion === "string" ? e.emotion : null,
        setup_type: null,
        rating: typeof e.rating === "number" ? e.rating : null,
        tags: asStringArray(e.tags),
        notes: asString(e.notes),
        revision: 1,
        deleted_at: null,
        created_at: asString(e.createdAt, nowIso()),
        updated_at: asString(e.createdAt, nowIso()),
        idempotency_key: e.id,
      });
    }
    return rows;
  },
});

// ── Paper trading ─────────────────────────────────────────────────────────

/** Snapshot of the whole paper-trading state (the engine's source of truth). */
export interface PaperSnapshot {
  account: PaperAccountRow | null;
  positions: PaperPositionRow[];
  orders: PaperOrderRow[];
  history: PaperHistoryRow[];
}

export interface PaperAccountRow extends SyncRowBase {
  label: string;
  balance: number;
  equity: number;
  margin: number;
  free_margin: number;
  starting_balance: number;
  leverage: number;
  status: string;
  phase: string;
  created_at: string;
}

export interface PaperPositionRow extends SyncRowBase {
  account_id: string;
  symbol: string;
  side: string;
  quantity: number;
  entry_price: number;
  current_price: number | null;
  unrealized_pnl: number;
  margin: number;
  take_profit: number | null;
  stop_loss: number | null;
  opened_at: string;
  created_at: string;
  idempotency_key: string | null;
}

export interface PaperOrderRow extends SyncRowBase {
  account_id: string;
  symbol: string;
  side: string;
  type: string;
  quantity: number;
  price: number | null;
  stop_price: number | null;
  take_profit: number | null;
  stop_loss: number | null;
  status: string;
  filled_quantity: number;
  avg_fill_price: number | null;
  created_at: string;
  idempotency_key: string | null;
}

export interface PaperHistoryRow extends SyncRowBase {
  account_id: string;
  position_id: string | null;
  symbol: string;
  side: string;
  quantity: number;
  entry_price: number;
  exit_price: number;
  realized_pnl: number;
  commission: number;
  opened_at: string | null;
  closed_at: string | null;
  created_at: string;
  idempotency_key: string | null;
}

function paperAccountFromRow(row: DbRow): PaperAccountRow | null {
  if (typeof row.label !== "string") return null;
  return {
    ...rowBase(row, ""),
    label: row.label,
    balance: asNumber(row.balance),
    equity: asNumber(row.equity),
    margin: asNumber(row.margin),
    free_margin: asNumber(row.free_margin),
    starting_balance: asNumber(row.starting_balance),
    leverage: asNumber(row.leverage, 100),
    status: asString(row.status, "ACTIVE"),
    phase: asString(row.phase, "LIVE"),
    created_at: asString(row.created_at, nowIso()),
  };
}

function paperAccountToRow(row: PaperAccountRow): DbRow {
  return {
    ...rowOutNamed(row),
    label: row.label,
    balance: row.balance,
    equity: row.equity,
    margin: row.margin,
    free_margin: row.free_margin,
    starting_balance: row.starting_balance,
    leverage: row.leverage,
    status: row.status,
    phase: row.phase,
    created_at: row.created_at,
  };
}

function paperPositionFromRow(row: DbRow): PaperPositionRow | null {
  if (typeof row.symbol !== "string" || typeof row.side !== "string") return null;
  return {
    ...rowBase(row, ""),
    account_id: asString(row.account_id),
    symbol: row.symbol,
    side: row.side,
    quantity: asNumber(row.quantity),
    entry_price: asNumber(row.entry_price),
    current_price: typeof row.current_price === "number" ? row.current_price : null,
    unrealized_pnl: asNumber(row.unrealized_pnl),
    margin: asNumber(row.margin),
    take_profit: typeof row.take_profit === "number" ? row.take_profit : null,
    stop_loss: typeof row.stop_loss === "number" ? row.stop_loss : null,
    opened_at: asString(row.opened_at, nowIso()),
    created_at: asString(row.created_at, nowIso()),
    idempotency_key: typeof row.idempotency_key === "string" ? row.idempotency_key : null,
  };
}

function paperPositionToRow(row: PaperPositionRow): DbRow {
  return {
    ...rowOut(row),
    account_id: row.account_id,
    symbol: row.symbol,
    side: row.side,
    quantity: row.quantity,
    entry_price: row.entry_price,
    current_price: row.current_price,
    unrealized_pnl: row.unrealized_pnl,
    margin: row.margin,
    take_profit: row.take_profit,
    stop_loss: row.stop_loss,
    opened_at: row.opened_at,
    created_at: row.created_at,
    idempotency_key: row.idempotency_key ?? row.id,
  };
}

function paperOrderFromRow(row: DbRow): PaperOrderRow | null {
  if (typeof row.symbol !== "string" || typeof row.side !== "string") return null;
  return {
    ...rowBase(row, ""),
    account_id: asString(row.account_id),
    symbol: row.symbol,
    side: row.side,
    type: asString(row.type, "MARKET"),
    quantity: asNumber(row.quantity),
    price: typeof row.price === "number" ? row.price : null,
    stop_price: typeof row.stop_price === "number" ? row.stop_price : null,
    take_profit: typeof row.take_profit === "number" ? row.take_profit : null,
    stop_loss: typeof row.stop_loss === "number" ? row.stop_loss : null,
    status: asString(row.status, "PENDING"),
    filled_quantity: asNumber(row.filled_quantity),
    avg_fill_price: typeof row.avg_fill_price === "number" ? row.avg_fill_price : null,
    created_at: asString(row.created_at, nowIso()),
    idempotency_key: typeof row.idempotency_key === "string" ? row.idempotency_key : null,
  };
}

function paperOrderToRow(row: PaperOrderRow): DbRow {
  return {
    ...rowOut(row),
    account_id: row.account_id,
    symbol: row.symbol,
    side: row.side,
    type: row.type,
    quantity: row.quantity,
    price: row.price,
    stop_price: row.stop_price,
    take_profit: row.take_profit,
    stop_loss: row.stop_loss,
    status: row.status,
    filled_quantity: row.filled_quantity,
    avg_fill_price: row.avg_fill_price,
    created_at: row.created_at,
    idempotency_key: row.idempotency_key ?? row.id,
  };
}

function paperHistoryFromRow(row: DbRow): PaperHistoryRow | null {
  if (typeof row.symbol !== "string" || typeof row.side !== "string") return null;
  return {
    ...rowBase(row, ""),
    account_id: asString(row.account_id),
    position_id: typeof row.position_id === "string" ? row.position_id : null,
    symbol: row.symbol,
    side: row.side,
    quantity: asNumber(row.quantity),
    entry_price: asNumber(row.entry_price),
    exit_price: asNumber(row.exit_price),
    realized_pnl: asNumber(row.realized_pnl),
    commission: asNumber(row.commission),
    opened_at: typeof row.opened_at === "string" ? row.opened_at : null,
    closed_at: typeof row.closed_at === "string" ? row.closed_at : null,
    created_at: asString(row.created_at, nowIso()),
    idempotency_key: typeof row.idempotency_key === "string" ? row.idempotency_key : null,
  };
}

function paperHistoryToRow(row: PaperHistoryRow): DbRow {
  // History is immutable accounting data; the table has no updated_at.
  const { updated_at: _updatedAt, ...base } = rowOut(row);
  return {
    ...base,
    account_id: row.account_id,
    position_id: row.position_id,
    symbol: row.symbol,
    side: row.side,
    quantity: row.quantity,
    entry_price: row.entry_price,
    exit_price: row.exit_price,
    realized_pnl: row.realized_pnl,
    commission: row.commission,
    opened_at: row.opened_at,
    closed_at: row.closed_at,
    created_at: row.created_at,
    idempotency_key: row.idempotency_key ?? row.id,
  };
}

export const paperAccountsCollection = new SyncedCollection<PaperAccountRow>({
  table: "paper_accounts",
  cacheKey: "nexus:paper:accounts:v1",
  // One paper account per label per user (paper trading has a single
  // "Demo Account"). Keying by label keeps the id stable across devices:
  // a second device reuses the existing row instead of creating a twin.
  conflict: "user_id,label",
  keyOf: (r) => `label:${r.label}`,
  toRow: paperAccountToRow,
  fromRow: paperAccountFromRow,
});

export const paperPositionsCollection = new SyncedCollection<PaperPositionRow>({
  table: "paper_positions",
  cacheKey: "nexus:paper:positions:v1",
  conflict: "id",
  keyOf: (r) => r.id,
  toRow: paperPositionToRow,
  fromRow: paperPositionFromRow,
});

export const paperOrdersCollection = new SyncedCollection<PaperOrderRow>({
  table: "paper_orders",
  cacheKey: "nexus:paper:orders:v1",
  conflict: "id",
  keyOf: (r) => r.id,
  toRow: paperOrderToRow,
  fromRow: paperOrderFromRow,
});

export const paperHistoryCollection = new SyncedCollection<PaperHistoryRow>({
  table: "paper_history",
  cacheKey: "nexus:paper:history:v1",
  conflict: "id",
  keyOf: (r) => r.id,
  toRow: paperHistoryToRow,
  fromRow: paperHistoryFromRow,
  // paper_history has no `updated_at` column (created_at is the newest
  // timestamp it carries) — ordering by updated_at 400s every load.
  orderBy: "created_at.asc",
});

/**
 * Save a whole paper snapshot. Positions that disappeared since the last
 * save are tombstoned (they closed); orders keep their final status.
 * The local cache updates immediately; Supabase writes go through the
 * durable outbox. Returns false when there is no signed-in owner (the
 * local cache is still updated, so nothing is lost).
 */
export async function savePaperSnapshot(snap: PaperSnapshot): Promise<boolean> {
  const hadPositions = paperPositionsCollection.getAll();
  const writes: Promise<boolean>[] = [];
  // Every collection commits its cache and outbox operation before awaiting
  // its cloud acknowledgement. Submit the entire snapshot in one turn so
  // an older network acknowledgement cannot interleave two snapshots.
  if (snap.account) writes.push(paperAccountsCollection.save(snap.account));
  const currentIds = new Set(snap.positions.map((p) => p.id));
  for (const old of hadPositions) {
    if (!currentIds.has(old.id)) {
      writes.push(paperPositionsCollection.remove(old.id));
    }
  }
  if (snap.positions.length) writes.push(paperPositionsCollection.saveMany(snap.positions));
  if (snap.orders.length) writes.push(paperOrdersCollection.saveMany(snap.orders));
  if (snap.history.length) writes.push(paperHistoryCollection.saveMany(snap.history));
  return (await Promise.all(writes)).every(Boolean);
}

/**
 * Prepare a complete paper transaction from an explicit, observed baseline.
 * No revision is derived from a later cache read or the engine's placeholder
 * revision. The caller retains this baseline until the transaction is durable.
 * The baseline must include position tombstones; history and orders are
 * retained when absent from the next active snapshot.
 */
export function buildPaperMutations(owner: string, base: PaperSnapshot, next: PaperSnapshot): AtomicMutation[] | null {
  const account = next.account;
  if (!account || !isUuid(account.id) || account.user_id !== owner || account.deleted_at ||
      (base.account && (base.account.id !== account.id || base.account.label !== account.label ||
        base.account.user_id !== owner || base.account.deleted_at))) return null;
  const expected = base.account?.revision ?? 0;
  const operations: AtomicMutation[] = [{
    table: "paper_accounts", expected_revision: expected, row: paperAccountToRow(account),
  }];
  function append<T extends SyncRowBase & { account_id: string }>(
    table: SyncTable, previous: T[], current: T[], encode: (row: T) => DbRow, closeMissing: boolean,
  ): boolean {
    const known = new Map(previous.map(row => [row.id, row]));
    const ids = new Set(current.map(row => row.id));
    if (known.size !== previous.length || ids.size !== current.length) return false;
    const valid = (row: T) => row.user_id === owner && row.account_id === account!.id && isUuid(row.id);
    if (!previous.every(valid) || !current.every(valid)) return false;
    for (const row of current) {
      const old = known.get(row.id);
      if (old?.deleted_at && !row.deleted_at) return false;
      const wire=encode(row);
      if(old){
        const structural=(value:DbRow)=>{
          const copy={...value};
          delete copy.revision;delete copy.updated_at;
          if(table==="paper_positions"){delete copy.current_price;delete copy.unrealized_pnl;}
          return copy;
        };
        if(jsonContentEqual(structural(encode(old)),structural(wire)))continue;
        // Closed accounting history is append-only; never rewrite a confirmed fill.
        if(table==="paper_history")continue; // Existing fills are immutable; preserve database-only metadata.
      }
      operations.push({ table, expected_revision: old?.revision ?? 0, row: wire });
    }
    if (closeMissing) for (const old of previous) {
      if (!old.deleted_at && !ids.has(old.id)) {
        operations.push({ table, expected_revision: old.revision,
          row: encode({ ...old, deleted_at: account!.updated_at, updated_at: account!.updated_at }) });
      }
    }
    return true;
  }
  if (!append("paper_positions", base.positions, next.positions, paperPositionToRow, true) ||
      !append("paper_orders", base.orders, next.orders, paperOrderToRow, false) ||
      !append("paper_history", base.history, next.history, paperHistoryToRow, false)) return null;
  return operations;
}

/** Explicit transactional path. Legacy delivery is never used as fallback.
 * The UI must supply a consistent, durable baseline before enabling it.
 */
export function savePaperSnapshotAtomic(operationId: string, base: PaperSnapshot, next: PaperSnapshot): Promise<boolean> {
  const owner = ownerId();
  const operations = owner ? buildPaperMutations(owner, base, next) : null;
  return operations ? queueAtomicMutations(operationId, operations) : Promise.resolve(false);
}

/** Read all paper entities in one database snapshot, including tombstones. */
export async function loadPaperSnapshotAtomic(): Promise<PaperSnapshot | null> {
  const owner = ownerId();
  const value = await readAtomicPaperRows();
  if (!owner || ownerId() !== owner || !isRecord(value)) return null;
  function decode<T extends SyncRowBase>(raw: unknown, convert: (row: DbRow) => T | null): T[] | null {
    if (!Array.isArray(raw)) return null;
    const rows: T[] = [];
    const ids = new Set<string>();
    for (const row of raw) {
      if (!isRecord(row) || row.user_id !== owner || !isUuid(row.id) ||
          typeof row.revision !== "number" || !Number.isSafeInteger(row.revision) || row.revision < 1 ||
          ids.has(row.id)) return null;
      const parsed = convert(row);
      if (!parsed) return null;
      rows.push(parsed);
      ids.add(parsed.id);
    }
    return rows;
  }
  const accounts = decode(value.accounts, paperAccountFromRow);
  const positions = decode(value.positions, paperPositionFromRow);
  const orders = decode(value.orders, paperOrderFromRow);
  const history = decode(value.history, paperHistoryFromRow);
  if (!accounts || !positions || !orders || !history || accounts.length > 1) return null;
  const account = accounts[0] ?? null;
  if (account?.deleted_at || (account && account.label !== "Demo Account") ||
      [...positions,...orders,...history].some(row => row.account_id !== account?.id)) return null;
  return {account,positions,orders,history};
}

/** Load a paper snapshot (remote merged into the local cache). */
export async function loadPaperSnapshot(): Promise<PaperSnapshot> {
  const [accounts, positions, orders, history] = await Promise.all([
    paperAccountsCollection.load(),
    paperPositionsCollection.load(),
    paperOrdersCollection.load(),
    paperHistoryCollection.load(),
  ]);
  return { account: accounts[0] ?? null, positions, orders, history };
}

// ── Alerts ────────────────────────────────────────────────────────────────

export interface AlertRow extends SyncRowBase {
  symbol: string;
  drawing_id: string | null;
  condition: Record<string, unknown>;
  message: string | null;
  enabled: boolean;
  trigger_count: number;
  last_triggered_at: string | null;
  created_at: string;
}

function alertFromRow(row: DbRow): AlertRow | null {
  if (typeof row.symbol !== "string") return null;
  return {
    ...rowBase(row, ""),
    symbol: row.symbol,
    drawing_id: typeof row.drawing_id === "string" ? row.drawing_id : null,
    condition: isRecord(row.condition) ? row.condition : {},
    message: typeof row.message === "string" ? row.message : null,
    enabled: row.enabled !== false,
    trigger_count: asNumber(row.trigger_count),
    last_triggered_at: typeof row.last_triggered_at === "string" ? row.last_triggered_at : null,
    created_at: asString(row.created_at, nowIso()),
  };
}

function alertToRow(row: AlertRow): DbRow {
  return {
    ...rowOut(row),
    symbol: row.symbol,
    drawing_id: row.drawing_id,
    condition: row.condition,
    message: row.message,
    enabled: row.enabled,
    trigger_count: row.trigger_count,
    last_triggered_at: row.last_triggered_at,
    created_at: row.created_at,
  };
}

export const alertsCollection = new SyncedCollection<AlertRow>({
  table: "alerts",
  cacheKey: "nexus:alerts:v1",
  conflict: "id",
  keyOf: (r) => r.id,
  toRow: alertToRow,
  fromRow: alertFromRow,
});

/**
 * Record that an alert-enabled drawing's line was crossed. The alert
 * definition is keyed by drawing id, so repeated crossings of the same
 * line bump the same row (trigger_count + last_triggered_at) instead of
 * creating duplicates. Fire-and-forget: a failed sync never blocks the
 * toast/beep the user already saw.
 */
/** Serialises alert creation / firing-record updates across tabs. */
const ALERT_WRITE_LOCK = "nexus:alerts:write";
export async function withAlertWriteLock<T>(work: () => Promise<T> | T): Promise<T> {
  const locks = getLockManager();
  return locks ? locks.request(ALERT_WRITE_LOCK, { mode: "exclusive" }, work) : work();
}

export function recordAlertFired(
  drawingId: string,
  symbol: string,
  price: number,
  atSec: number,
): void {
  void withAlertWriteLock(() => {
    // Re-read INSIDE the lock: another tab may have recorded this
    // drawing's firing after this tab read its rows.
    const existing = alertsCollection.getAll().find((r) => r.drawing_id === drawingId);
    const at = new Date(atSec * 1000).toISOString();
    const row: AlertRow = existing
      ? { ...existing, trigger_count: existing.trigger_count + 1, last_triggered_at: at }
      : {
          id: uid(),
          user_id: ownerId() ?? "",
          symbol,
          drawing_id: drawingId,
          condition: { kind: "cross", price },
          message: null,
          enabled: true,
          trigger_count: 1,
          last_triggered_at: at,
          revision: 1,
          deleted_at: null,
          created_at: at,
          updated_at: at,
        };
    void alertsCollection.save(row);
  });
}

// ── Workspaces / layouts ──────────────────────────────────────────────────

export interface WorkspaceRow extends SyncRowBase {
  name: string;
  layout: Record<string, unknown>;
  is_default: boolean;
  created_at: string;
}

function workspaceFromRow(row: DbRow): WorkspaceRow | null {
  if (typeof row.name !== "string") return null;
  return {
    ...rowBase(row, ""),
    name: row.name,
    layout: isRecord(row.layout) ? row.layout : {},
    is_default: row.is_default === true,
    created_at: asString(row.created_at, nowIso()),
  };
}

function workspaceToRow(row: WorkspaceRow): DbRow {
  return { ...rowOutNamed(row), name: row.name, layout: row.layout, is_default: row.is_default, created_at: row.created_at };
}

export const workspacesCollection = new SyncedCollection<WorkspaceRow>({
  table: "workspaces",
  cacheKey: "nexus:workspaces:v1",
  conflict: "user_id,name",
  keyOf: (r) => `name:${r.name}`,
  toRow: workspaceToRow,
  fromRow: workspaceFromRow,
});

// ── Indicator settings ────────────────────────────────────────────────────

export interface IndicatorRow extends SyncRowBase {
  symbol: string;
  indicator_id: string;
  settings: Record<string, unknown>;
  enabled: boolean;
  created_at: string;
}

function indicatorFromRow(row: DbRow): IndicatorRow | null {
  if (typeof row.symbol !== "string" || typeof row.indicator_id !== "string") return null;
  return {
    ...rowBase(row, `${row.symbol}:${row.indicator_id}`),
    id: `${row.symbol}:${row.indicator_id}`,
    symbol: row.symbol,
    indicator_id: row.indicator_id,
    settings: isRecord(row.settings) ? row.settings : {},
    enabled: row.enabled !== false,
    created_at: asString(row.created_at, nowIso()),
  };
}

function indicatorToRow(row: IndicatorRow): DbRow {
  // No `id` column on indicator_settings (PK is user_id + symbol + indicator_id).
  const { id: _id, ...rest } = rowOut(row);
  void _id;
  return { ...rest, symbol: row.symbol, indicator_id: row.indicator_id, settings: row.settings, enabled: row.enabled, created_at: row.created_at };
}

export const indicatorsCollection = new SyncedCollection<IndicatorRow>({
  table: "indicator_settings",
  cacheKey: "nexus:indicators:v1",
  conflict: "user_id,symbol,indicator_id",
  keyOf: (r) => `${r.symbol}:${r.indicator_id}`,
  toRow: indicatorToRow,
  fromRow: indicatorFromRow,
});

/** Save the active indicators' settings for one symbol (debounced by the caller). */
export async function saveIndicatorSettings(
  symbol: string,
  indicators: Array<{ type: string; settings: Record<string, unknown>; hidden?: boolean }>,
): Promise<boolean> {
  const rows: IndicatorRow[] = indicators.map((ind) => ({
    id: `${symbol}:${ind.type}`,
    user_id: ownerId() ?? "",
    symbol,
    indicator_id: ind.type,
    settings: ind.settings ?? {},
    enabled: ind.hidden !== true,
    revision: 1,
    deleted_at: null,
    created_at: nowIso(),
    updated_at: nowIso(),
  }));
  const current = indicatorsCollection.getAll().filter((r) => r.symbol === symbol);
  let ok = true;
  for (const old of current) {
    if (!rows.some((r) => r.indicator_id === old.indicator_id)) {
      ok = (await indicatorsCollection.remove(`${symbol}:${old.indicator_id}`)) && ok;
    }
  }
  if (rows.length) ok = (await indicatorsCollection.saveMany(rows)) && ok;
  return ok;
}

/** Load the saved indicator settings for one symbol. */
export async function loadIndicatorSettings(
  symbol: string,
): Promise<Array<{ type: string; settings: Record<string, unknown>; hidden?: boolean }>> {
  const rows = await indicatorsCollection.load();
  return rows
    .filter((r) => r.symbol === symbol)
    .map((r) => ({
      type: r.indicator_id,
      settings: r.settings,
      hidden: r.enabled === false ? true : undefined,
    }));
}

// ── Replay configs ────────────────────────────────────────────────────────

export interface ReplayConfigRow extends SyncRowBase {
  name: string;
  config: Record<string, unknown>;
  created_at: string;
}

function replayConfigFromRow(row: DbRow): ReplayConfigRow | null {
  if (typeof row.name !== "string") return null;
  return {
    ...rowBase(row, ""),
    name: row.name,
    config: isRecord(row.config) ? row.config : {},
    created_at: asString(row.created_at, nowIso()),
  };
}

function replayConfigToRow(row: ReplayConfigRow): DbRow {
  return { ...rowOutNamed(row), name: row.name, config: row.config, created_at: row.created_at };
}

export const replayConfigsCollection = new SyncedCollection<ReplayConfigRow>({
  table: "replay_configs",
  cacheKey: "nexus:replay-configs:v1",
  conflict: "user_id,name",
  keyOf: (r) => `name:${r.name}`,
  toRow: replayConfigToRow,
  fromRow: replayConfigFromRow,
});

// ── Replay profiles ───────────────────────────────────────────────────────

export interface ReplayProfileRow extends SyncRowBase {
  name: string;
  initial_balance: number;
  state: Record<string, unknown>;
  is_active: boolean;
  created_at: string;
}

function replayProfileFromRow(row: DbRow): ReplayProfileRow | null {
  if (typeof row.name !== "string") return null;
  return {
    ...rowBase(row, ""),
    name: row.name,
    initial_balance: asNumber(row.initial_balance, 10000),
    state: isRecord(row.state) ? row.state : {},
    is_active: row.is_active === true,
    created_at: asString(row.created_at, nowIso()),
  };
}

function replayProfileToRow(row: ReplayProfileRow): DbRow {
  return {
    ...rowOutNamed(row),
    name: row.name,
    initial_balance: row.initial_balance,
    state: row.state,
    is_active: row.is_active,
    created_at: row.created_at,
  };
}

export const replayProfilesCollection = new SyncedCollection<ReplayProfileRow>({
  table: "replay_profiles",
  cacheKey: "nexus:replay-profiles:v1",
  conflict: "user_id,name",
  keyOf: (r) => `name:${r.name}`,
  toRow: replayProfileToRow,
  fromRow: replayProfileFromRow,
  legacyKey: "replay_profiles_v1",
  legacyToRows: (legacy) => {
    if (!Array.isArray(legacy)) return [];
    const rows: ReplayProfileRow[] = [];
    for (const p of legacy) {
      if (!isRecord(p) || typeof p.name !== "string" || !isRecord(p.account)) continue;
      rows.push({
        id: asString(p.id, uid()),
        user_id: "",
        name: p.name,
        initial_balance: asNumber(p.account.initialBalance, 10000),
        state: p.account,
        is_active: false,
        revision: 1,
        deleted_at: null,
        created_at: new Date(asNumber(p.createdAt, Date.now())).toISOString(),
        updated_at: nowIso(),
      });
    }
    return rows;
  },
});

// ── Collections registry (Phase 4) ────────────────────────────────────────
// Every synced collection, by table, so the Realtime/poll refresh and the
// conflict resolution can reach the collection without importing each one.
// Drawings + chart_preferences are NOT here — they live in supabase.ts
// (supabaseDrawings / supabasePrefs) and are reloaded by their own hooks.

/**
 * The minimal handle the registry needs. (SyncedCollection<T> is not
 * assignable to SyncedCollection<SyncRowBase> — `keyOf` is a property, so
 * it is contravariant — so the registry holds these narrow handles
 * instead of the collections themselves.)
 */
interface CollectionHandle {
  load: () => Promise<unknown[]>;
  save: (row: SyncRowBase) => Promise<boolean>;
}

function handle<T extends SyncRowBase>(col: SyncedCollection<T>): CollectionHandle {
  return {
    load: () => col.load() as Promise<unknown[]>,
    save: (row) => col.save(row as T),
  };
}

const COLLECTIONS_BY_TABLE: Partial<Record<SyncTable, CollectionHandle>> = {
  watchlists: handle(watchlistsCollection),
  watchlist_favorites: handle(favoritesCollection),
  chart_templates: handle(templatesCollection),
  journal_entries: handle(journalCollection),
  paper_accounts: handle(paperAccountsCollection),
  paper_positions: handle(paperPositionsCollection),
  paper_orders: handle(paperOrdersCollection),
  paper_history: handle(paperHistoryCollection),
  alerts: handle(alertsCollection),
  workspaces: handle(workspacesCollection),
  indicator_settings: handle(indicatorsCollection),
  replay_configs: handle(replayConfigsCollection),
  replay_profiles: handle(replayProfilesCollection),
};

/** Every synced table (the 13 Phase 2 collections). */
export const SYNCED_TABLES: SyncTable[] = Object.keys(COLLECTIONS_BY_TABLE) as SyncTable[];

/** The remote-change event (dispatched after a Realtime/poll reload). */
export const SYNC_REMOTE_EVENT = "nexus-sync-remote";

/**
 * Reload one collection from the cloud and notify listeners. Used by the
 * Realtime client and the poll fallback when a remote change arrives, so
 * a change on one device reaches this device's cache without a reload.
 * Components that display the collection re-read on SYNC_REMOTE_EVENT.
 */
export async function reloadCollection(table: SyncTable): Promise<void> {
  const col = COLLECTIONS_BY_TABLE[table];
  if (col) await col.load();
  else if (table !== "drawings" && table !== "chart_preferences") return;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SYNC_REMOTE_EVENT, { detail: { table } }));
  }
}

/**
 * Resolve a recorded conflict. "cloud" keeps the cloud version (already
 * the visible one — nothing else to do). "mine" re-saves the preserved
 * local version with a higher revision so it wins the next merge.
 * Returns false when the conflict (or its collection) is gone.
 */
export const SYNC_RESOLVED_EVENT = "nexus-sync-resolved";

export async function resolveConflict(table: SyncTable, key: string, choice: "mine" | "cloud"): Promise<boolean> {
  const conflict = getConflicts().find((c) => c.table === table && c.key === key);
  if (!conflict) return false;
  if (choice === "cloud") {
    return removeConflict(table, key);
  }
  const scope = workspaceScope();
  let saved: boolean;
  if (table === "drawings") {
    // Drawings are not a SyncedCollection (they are loaded per symbol by
    // their hook). The symbol is in the conflict meta.
    const symbol = typeof conflict.meta?.symbol === "string" ? conflict.meta.symbol : "";
    const timeframe = typeof conflict.meta?.timeframe === "string" ? conflict.meta.timeframe : "";
    const drawing = conflict.local as DrawingLine;
    if (!symbol || !drawing || typeof drawing !== "object" || typeof (drawing as DrawingLine).id !== "string") return false;
    const revisionScope = drawingScope(symbol, drawing.id);
    if(atomicDrawingsEnabled()){
      const user=ownerId();
      if(!user)return false;
      saved=await queueAtomicMutations(uid(),[{table:"drawings",expected_revision:conflict.remoteRevision,
        row:{user_id:user,symbol,timeframe,drawing_id:drawing.id,drawing,deleted_at:null,updated_at:nowIso()}}]);
    }else{
      observeRevision(revisionScope, conflict.remoteRevision);
      saved = await supabaseDrawings.upsert(symbol, timeframe, drawing, bumpRevision(revisionScope));
    }
  } else if (table === "chart_preferences") {
    // Prefs are not a SyncedCollection either (one row per user, symbol
    // ""). The local version is the full prefs object in the conflict.
    const prefs = conflict.local as Record<string, unknown>;
    if (!prefs || typeof prefs !== "object") return false;
    const revisionScope = prefsScope("");
    if(atomicPrefsEnabled()){
      const user=ownerId();
      if(!user)return false;
      saved=await queueAtomicMutations(uid(),[{table:"chart_preferences",expected_revision:conflict.remoteRevision,
        row:{user_id:user,symbol:"",prefs,deleted_at:null,updated_at:nowIso()}}]);
    }else{
      observeRevision(revisionScope, conflict.remoteRevision);
      saved = await supabasePrefs.save("", prefs, bumpRevision(revisionScope));
    }
  } else {
    const col = COLLECTIONS_BY_TABLE[table];
    if (!col) return false;
    saved = await col.save(conflict.local as SyncRowBase);
  }
  if (!saved || workspaceScope() !== scope) return false;
  const current = getConflicts().find((c) => c.table === table && c.key === key);
  if (!current) return true;
  // A refresh can update detectedAt without changing either version.
  // Do not report success if a genuinely newer conflict appeared mid-write.
  if (current.localRevision !== conflict.localRevision || current.remoteRevision !== conflict.remoteRevision ||
      !jsonContentEqual(current.local, conflict.local) || !jsonContentEqual(current.remote, conflict.remote) ||
      !jsonContentEqual(current.meta, conflict.meta)) return false;
  if (!removeConflict(table, key)) return false;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SYNC_RESOLVED_EVENT, { detail: { table, key, local: conflict.local, meta: conflict.meta, scope } }));
  return true;
}
