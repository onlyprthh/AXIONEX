/**
 * Nexus browser-data migration (Phase 3).
 *
 * Safe, backup-first, idempotent migration of the browser-local data a user
 * accumulated before signing in — above all the anonymous drawings
 * (`oc_drawings_<symbol>`) that signing in otherwise orphans, because the
 * app then reads the signed-in key (`oc_drawings_user_<uid>_<symbol>`)
 * instead.
 *
 * Runs ONLY in the browser origin that holds the data (it reads localStorage
 * and writes to Supabase from the app). Never runs on a server. Never
 * fabricates results: when localStorage is empty, unreachable, or the user
 * is not signed in, it reports that honestly instead of claiming a
 * migration happened.
 *
 * Rules (the brief §10):
 *  - BACKUP FIRST. Every legacy key's raw value is snapshotted before
 *    anything is touched. Snapshots accumulate (newest last); a snapshot
 *    is never deleted. The backup can be downloaded and restored.
 *  - NEVER SILENTLY OVERWRITE a newer cloud record. A legacy record is
 *    written only when the cloud has none, or the legacy copy is the newer
 *    one. Drawings carry no per-item timestamp, so a drawing that exists
 *    in both places with different content is a conflict: the cloud copy
 *    is kept (the app's existing remote-wins rule) and the local copy is
 *    preserved in the backup and reported — never dropped, never
 *    overwritten.
 *  - DEDUPE by id: the same drawing is never written twice.
 *  - IDEMPOTENT: running the migration twice changes nothing the second
 *    time (already-migrated rows are recognised and skipped).
 *  - VERIFY: writes are read back from Supabase and compared before the
 *    summary claims success.
 *
 * The Phase 2 collections (favorites, templates, journal, replay profiles)
 * already import their legacy keys once into the local cache; the migration
 * flushes those imported rows to Supabase (remote wins on merge, so a
 * newer cloud row is never overwritten). Paper trading has no legacy
 * localStorage data (it was in-memory only and lost on refresh), so there
 * is nothing to migrate for it — the live engine state is already synced
 * by paperSync.ts.
 *
 * Never log secrets. No credential is read or written here.
 */

import { api } from "./api.ts";
import {
  favoritesCollection,
  journalCollection,
  replayProfilesCollection,
  templatesCollection,
} from "./persistence.ts";
import {
  canSyncToSupabase,
  dispatchSyncStatus,
  getSupabaseUserId,
  outboxKeyFor,
  supabaseDrawings,
  supabasePrefs,
} from "./supabase.ts";
import { bumpRevision, drawingScope, prefsScope, recordWritten } from "./revisions.ts";
import { drawingsEqual } from "../lib/drawing-equals.ts";
import { getChartPreferencesFromStorage } from "../hooks/useChartPreferences.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import { getLockManager } from "../lib/web-locks.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

export const MIGRATION_EVENT = "nexus-migration-status";
export const MIGRATION_BACKUP_KEY = "nexus:migration:backup:v1";
export const MIGRATION_SUMMARY_KEY = "nexus:migration:last-summary:v1";
export const MIGRATION_COMPLETED_KEY = "nexus:migration:completed:v1";
const LEGACY_DRAWINGS_OWNER_KEY = "nexus:migration:legacy-drawings-owner:v1";

// ── Legacy-key audit ──────────────────────────────────────────────────────

/**
 * Every localStorage key the app reads, and what Phase 3 does with it.
 * Kept in code (not just docs) so discovery classifies every key it finds.
 */
export type LegacyKeyKind =
  | "drawings-anon" // oc_drawings_<symbol> — MIGRATED (the orphan problem)
  | "drawings-signed-in" // oc_drawings_user_<uid>_<symbol> — reconciled with cloud
  | "prefs" // trader_prefs / trader_prefs:<id> — initial upload when cloud is empty
  | "phase2-imported" // watchlist_favorites, oc_chart_templates, oc_journal_entries, replay_profiles_v1 — flushed by Phase 2 import + this migration
  | "catalog" // tv_watchlists_v2 / tv_watchlist_v1 — local-only (see below)
  | "dialog-presets" // opencharts_chart_templates / opencharts_chart_settings_preset — local-only (see below)
  | "intervals" // tv_custom_intervals / opencharts_pinned_intervals — local-only
  | "timeframe" // tf_<symbol> — local-only session restore
  | "device" // theme, panel sizes, sound, toggles — device preference, local-only
  | "auth" // sb-*-auth-token, demo access/refresh tokens — session state, never migrated
  | "outbox" // nexus-sync-v1:* — the sync queue itself, never migrated
  | "cache" // nexus:* — Phase 2 offline caches, derived from Supabase
  | "other"; // anything unrecognised — reported, left alone

export interface LegacyKeyInfo {
  key: string;
  kind: LegacyKeyKind;
  /** Symbol for per-symbol keys (drawings, tf_). */
  symbol?: string;
  /** Number of records the key holds (drawings / list items), when parseable. */
  count: number;
  /** True when the value could not be parsed (corrupt). */
  corrupt: boolean;
}

export interface DiscoveryResult {
  /** All legacy keys found, classified. */
  keys: LegacyKeyInfo[];
  /** Anonymous drawing keys, one per symbol. */
  anonDrawingKeys: LegacyKeyInfo[];
  /** Signed-in drawing keys, one per symbol. */
  signedInDrawingKeys: LegacyKeyInfo[];
  /** Symbols that have any local drawings (anon or signed-in). */
  drawingSymbols: string[];
  /** Total local drawings found (anon + signed-in, before dedupe). */
  totalLocalDrawings: number;
}

const PHASE2_IMPORTED_KEYS = new Set([
  "watchlist_favorites",
  "oc_chart_templates",
  "oc_journal_entries",
  "replay_profiles_v1",
]);

const DEVICE_KEYS = new Set([
  "tv_theme",
  "tradeSoundMuted",
  "bottomPanelHeight",
  "tv_side_page",
  "tv_side_width",
  "pickerCustomColors",
  "tv_icons_tab",
  "opencharts_indicator_favorites",
  "opencharts_recent_colors",
  "replay_speed",
  "newsOverlayConfig",
  "oneClickTrading",
  "tvEconCalendar",
  "nexus_fx_overview",
  "theme",
  "user",
  "active_account",
]);

/**
 * Classify one localStorage key. `ownerId` is the signed-in Supabase user
 * id (null when anonymous) — the signed-in drawing keys embed it.
 *
 * Local-only classifications (catalog, dialog presets, intervals,
 * timeframe, device) are deliberate, not oversights:
 *  - The watchlist catalog (`tv_watchlists_v2`) mixes built-in hotlists
 *    (regenerated from seeds) with user-created lists; mapping it onto
 *    the `watchlists` table needs the catalog UI to read from the synced
 *    collection, which is Phase 4 sync work. The catalog is fully
 *    captured in the backup meanwhile.
 *  - The settings-dialog presets (`opencharts_chart_templates`,
 *    `opencharts_chart_settings_preset`) are appearance snapshots (a flat
 *    prefs patch per name), a different shape from the chart-layout
 *    templates already migrated; unifying them also needs the dialog to
 *    read from the synced collection (Phase 4). Captured in the backup.
 *  - Custom/pinned intervals and per-symbol timeframes are small
 *    picker/session state with no dedicated table; captured in the backup.
 */
export function classifyLegacyKey(key: string): { kind: LegacyKeyKind; symbol?: string } {
  if (key.startsWith("oc_drawings_user_")) {
    const rest = key.slice("oc_drawings_user_".length);
    const sep = rest.indexOf("_");
    if (sep > 0) return { kind: "drawings-signed-in", symbol: decodeURIComponent(rest.slice(sep + 1)) };
    return { kind: "drawings-signed-in" };
  }
  if (key.startsWith("oc_drawings_")) {
    return { kind: "drawings-anon", symbol: key.slice("oc_drawings_".length) };
  }
  if (key === "trader_prefs" || key.startsWith("trader_prefs:")) return { kind: "prefs" };
  if (PHASE2_IMPORTED_KEYS.has(key)) return { kind: "phase2-imported" };
  if (key === "tv_watchlists_v2" || key === "tv_watchlist_v1") return { kind: "catalog" };
  if (key === "opencharts_chart_templates" || key === "opencharts_chart_settings_preset") return { kind: "dialog-presets" };
  if (key === "tv_custom_intervals" || key === "opencharts_pinned_intervals") return { kind: "intervals" };
  if (key.startsWith("tf_")) return { kind: "timeframe", symbol: key.slice(3) };
  if (DEVICE_KEYS.has(key)) return { kind: "device" };
  if (key.startsWith("sb-") && key.endsWith("-auth-token")) return { kind: "auth" };
  if (key === "access_token" || key === "refresh_token" || key === "accessToken" || key === "is_demo") return { kind: "auth" };
  if (key.startsWith("nexus-sync-v1:")) return { kind: "outbox" };
  if (key.startsWith("nexus:")) return { kind: "cache" };
  if (key === "oc_test" || key === "oc_bad_json") return { kind: "other" };
  return { kind: "other" };
}

function countRecords(raw: string | null): { count: number; corrupt: boolean } {
  if (raw == null) return { count: 0, corrupt: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return { count: parsed.length, corrupt: false };
    if (parsed && typeof parsed === "object") return { count: 1, corrupt: false };
    return { count: raw.length > 0 ? 1 : 0, corrupt: false };
  } catch {
    return { count: 0, corrupt: true };
  }
}

/** Enumerate and classify every localStorage key this browser holds. */
export function discoverLegacyData(): DiscoveryResult {
  const keys: LegacyKeyInfo[] = [];
  for (const key of safeStorage.keys()) {
    // The migration's own bookkeeping is not legacy data.
    if (key === MIGRATION_BACKUP_KEY || key === MIGRATION_SUMMARY_KEY || key === MIGRATION_COMPLETED_KEY) continue;
    const { kind, symbol } = classifyLegacyKey(key);
    const { count, corrupt } = countRecords(safeStorage.getItem(key));
    keys.push({ key, kind, symbol, count, corrupt });
  }
  const anonDrawingKeys = keys.filter((k) => k.kind === "drawings-anon");
  const signedInDrawingKeys = keys.filter((k) => k.kind === "drawings-signed-in");
  const symbols = new Set<string>();
  for (const k of [...anonDrawingKeys, ...signedInDrawingKeys]) if (k.symbol) symbols.add(k.symbol);
  const totalLocalDrawings =
    anonDrawingKeys.reduce((n, k) => n + k.count, 0) + signedInDrawingKeys.reduce((n, k) => n + k.count, 0);
  return { keys, anonDrawingKeys, signedInDrawingKeys, drawingSymbols: [...symbols], totalLocalDrawings };
}

// ── Backup ────────────────────────────────────────────────────────────────

export interface BackupSnapshot {
  version: 1;
  createdAt: string;
  userId: string | null;
  /** Raw localStorage values, key -> raw string (exactly as stored). */
  keys: Record<string, string>;
}

interface BackupStore {
  version: 1;
  snapshots: BackupSnapshot[];
}

const MAX_BACKUP_BYTES = 2_000_000;

function readBackupStore(): BackupStore | null {
  try {
    const raw = safeStorage.getItem(MIGRATION_BACKUP_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as BackupStore).snapshots)) {
      return parsed as BackupStore;
    }
    return null;
  } catch {
    return null;
  }
}

function writeBackupStore(store: BackupStore): boolean {
  try {
    const raw = JSON.stringify(store);
    if (raw.length > MAX_BACKUP_BYTES) return false;
    return safeStorage.setItem(MIGRATION_BACKUP_KEY, raw);
  } catch {
    return false;
  }
}

/**
 * Snapshot every legacy localStorage key's raw value. Snapshots accumulate
 * (newest last) and are never deleted — a snapshot taken before a migration
 * stays available for restore even after later runs. A run whose content
 * is identical to the latest snapshot adds nothing. Returns the snapshot
 * and whether a new one was stored.
 */
export function createBackup(ownerId: string | null): { snapshot: BackupSnapshot | null; created: boolean } {
  const keys: Record<string, string> = {};
  for (const key of safeStorage.keys()) {
    if (key === MIGRATION_BACKUP_KEY || key === MIGRATION_SUMMARY_KEY || key === MIGRATION_COMPLETED_KEY) continue;
    // Auth tokens and the sync outbox are transport, not user data — the
    // backup is for restorable user data, and a token must never be kept.
    const { kind } = classifyLegacyKey(key);
    if (kind === "auth" || kind === "outbox") continue;
    const raw = safeStorage.getItem(key);
    if (raw != null) keys[key] = raw;
  }
  const snapshot: BackupSnapshot = { version: 1, createdAt: new Date().toISOString(), userId: ownerId, keys };
  const store = readBackupStore() ?? { version: 1 as const, snapshots: [] };
  const latest = store.snapshots[store.snapshots.length - 1];
  if (latest?.userId === ownerId && JSON.stringify(latest.keys) === JSON.stringify(keys)) {
    return { snapshot: latest, created: false };
  }
  store.snapshots.push(snapshot);
  if (!writeBackupStore(store)) return { snapshot: null, created: false };
  return { snapshot, created: true };
}

/** The most recent backup snapshot, or null when none exists. */
export function readBackup(): BackupSnapshot | null {
  const store = readBackupStore();
  return store?.snapshots[store.snapshots.length - 1] ?? null;
}

/** All backup snapshots, oldest first. */
export function listBackups(): BackupSnapshot[] {
  return readBackupStore()?.snapshots ?? [];
}

/**
 * Restore a backup snapshot into localStorage (overwrites current values
 * for the keys it holds). Returns how many keys were restored. Restoring
 * never deletes the backup itself.
 */
export function restoreBackup(snapshot: BackupSnapshot): { restored: number; failed: number } {
  let restored = 0;
  let failed = 0;
  for (const [key, value] of Object.entries(snapshot.keys)) {
    if (safeStorage.setItem(key, value)) restored++;
    else failed++;
  }
  return { restored, failed };
}

/**
 * Download the latest backup as a JSON file the user can keep. Returns
 * false outside a browser (no document) or when there is no backup.
 */
export function downloadMigrationBackup(): boolean {
  const snapshot = readBackup();
  if (!snapshot || typeof document === "undefined") return false;
  try {
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nexus-migration-backup-${snapshot.createdAt.slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

// ── Drawings merge (pure — unit-tested) ───────────────────────────────────

// Deep equality lives in lib/drawing-equals.ts (kept out of this module so
// the chart-drawings hook can use it without pulling the whole migration
// engine into the first-load bundle). Re-exported for the tests that
// import it from this module.
export { drawingsEqual };

export interface DrawingMergeResult {
  /** The merged set the app should hold (cloud + local-only), sorted by zIndex. */
  merged: DrawingLine[];
  /** Local-only drawings to upload to Supabase. */
  toUpload: DrawingLine[];
  /** Drawings already identical in the cloud (deduped, nothing to do). */
  deduped: DrawingLine[];
  /** Same id in both places with different content: cloud kept, local preserved in the backup. */
  conflicts: Array<{ id: string; local: DrawingLine; cloud: DrawingLine }>;
}

/**
 * Merge anonymous + signed-in local drawings with the cloud copy.
 *
 * Drawings carry no per-item timestamp, so "newer" cannot be decided by
 * time. The rule is content-based, matching the app's existing
 * remote-wins behaviour in useChartDrawings:
 *  - id only in local -> upload it (it is local-only data to rescue);
 *  - id in both, identical content -> already synced, dedupe;
 *  - id in both, different content -> conflict: keep the cloud copy and
 *    preserve the local copy in the backup (reported, never dropped).
 * Local duplicates (same id in the anonymous key and the signed-in key)
 * are deduped, preferring the signed-in copy.
 */
export function mergeDrawingLists(
  anonymous: DrawingLine[],
  signedIn: DrawingLine[],
  cloud: DrawingLine[],
): DrawingMergeResult {
  const cloudById = new Map(cloud.map((d) => [d.id, d]));
  const localById = new Map<string, DrawingLine>();
  for (const d of anonymous) if (d?.id) localById.set(d.id, d);
  for (const d of signedIn) if (d?.id) localById.set(d.id, d); // signed-in wins a local duplicate
  const toUpload: DrawingLine[] = [];
  const deduped: DrawingLine[] = [];
  const conflicts: Array<{ id: string; local: DrawingLine; cloud: DrawingLine }> = [];
  const merged: DrawingLine[] = [...cloud];
  for (const [id, local] of localById) {
    const remote = cloudById.get(id);
    if (!remote) {
      toUpload.push(local);
      merged.push(local);
    } else if (drawingsEqual(local, remote)) {
      deduped.push(local);
    } else {
      conflicts.push({ id, local, cloud: remote });
      // Merged keeps the cloud copy (already in `merged`).
    }
  }
  merged.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
  return { merged, toUpload, deduped, conflicts };
}

// ── Summary ───────────────────────────────────────────────────────────────

export interface MigrationSummary {
  version: 1;
  startedAt: string;
  finishedAt: string;
  userId: string | null;
  /** "completed" | "deferred" (not signed in / nothing to do) | "partial" (some steps errored). */
  status: "completed" | "deferred" | "partial";
  reason?: string;
  backup: { created: boolean; keys: number; snapshots: number };
  discovered: { keys: number; localDrawings: number; drawingSymbols: number };
  drawings: { found: number; migrated: number; deduped: number; conflicts: number; verified: number; errors: string[] };
  prefs: { uploaded: boolean; reason: string };
  collections: { name: string; imported: number; uploaded: boolean; error?: string }[];
  errors: string[];
}

export function getLastMigrationSummary(): MigrationSummary | null {
  try {
    const raw = safeStorage.getItem(MIGRATION_SUMMARY_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && (parsed as MigrationSummary).version === 1) {
      return parsed as MigrationSummary;
    }
    return null;
  } catch {
    return null;
  }
}

function storeSummary(summary: MigrationSummary): void {
  try {
    safeStorage.setItem(MIGRATION_SUMMARY_KEY, JSON.stringify(summary));
  } catch {
    // A summary that cannot be stored is still returned to the caller.
  }
}

export function dispatchMigrationStatus(summary: MigrationSummary): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(MIGRATION_EVENT, { detail: summary }));
  }
  const line =
    summary.status === "completed"
      ? `Migration complete: ${summary.drawings.migrated} drawing${summary.drawings.migrated === 1 ? "" : "s"} moved to Supabase` +
        (summary.drawings.deduped ? `, ${summary.drawings.deduped} already synced` : "") +
        (summary.drawings.conflicts ? `, ${summary.drawings.conflicts} conflict${summary.drawings.conflicts === 1 ? "" : "s"} kept on cloud (local copy in backup)` : "")
      : summary.status === "deferred"
        ? `Migration deferred: ${summary.reason ?? "not signed in"}`
        : `Migration partial: ${summary.errors.length} error${summary.errors.length === 1 ? "" : "s"} — see backup`;
  dispatchSyncStatus(summary.status === "completed" ? "supabase" : summary.status === "deferred" ? "local" : "offline", line);
}

// ── Orchestrator ──────────────────────────────────────────────────────────

let running: Promise<MigrationSummary> | null = null;

function readLocalDrawings(key: string): DrawingLine[] {
  try {
    const raw = safeStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((d): d is DrawingLine => !!d && typeof (d as DrawingLine).id === "string");
  } catch {
    return [];
  }
}

function anonDrawingKey(symbol: string): string {
  return `oc_drawings_${symbol}`;
}

function signedInDrawingKey(ownerId: string, symbol: string): string {
  return `oc_drawings_user_${encodeURIComponent(ownerId)}_${symbol}`;
}

/**
 * Run the full migration. Idempotent and safe to re-run: already-migrated
 * rows are recognised (identical content) and skipped, and the backup is
 * never overwritten with less data. Sequential — each Supabase write is
 * awaited (outbox ack) before the next step reads, so a step never reads
 * stale state while writes are pending.
 */
export function runDataMigration(): Promise<MigrationSummary> {
  if (running) return running;
  const owner = getSupabaseUserId();
  const run = () => runDataMigrationInner(owner);
  const locks = getLockManager();
  running = (locks ? locks.request(MIGRATION_BACKUP_KEY, run) : run()).finally(() => {
    running = null;
  });
  return running;
}

async function runDataMigrationInner(ownerId: string | null): Promise<MigrationSummary> {
  const startedAt = new Date().toISOString();
  const errors: string[] = [];
  const emptySummary = (status: MigrationSummary["status"], reason?: string): MigrationSummary => ({
    version: 1,
    startedAt,
    finishedAt: new Date().toISOString(),
    userId: ownerId,
    status,
    reason,
    backup: { created: false, keys: 0, snapshots: listBackups().length },
    discovered: { keys: 0, localDrawings: 0, drawingSymbols: 0 },
    drawings: { found: 0, migrated: 0, deduped: 0, conflicts: 0, verified: 0, errors: [] },
    prefs: { uploaded: false, reason: reason ?? "" },
    collections: [],
    errors,
  });

  if (!ownerId || getSupabaseUserId() !== ownerId || !canSyncToSupabase()) {
    const summary = emptySummary("deferred", "not signed in — sign in as the owner to migrate browser data");
    storeSummary(summary);
    dispatchMigrationStatus(summary);
    return summary;
  }

  // 1. Backup first.
  const { snapshot, created } = createBackup(ownerId);
  if (!snapshot) {
    errors.push("backup could not be stored (storage full or unavailable)");
    const summary = emptySummary("partial", errors[0]);
    storeSummary(summary);
    dispatchMigrationStatus(summary);
    return summary;
  }
  const assertOwner = () => {
    if (getSupabaseUserId() !== ownerId) throw new Error("Account changed during migration");
  };

  // 2. Discover.
  const discovered = discoverLegacyData();
  const claim = outboxKeyFor(ownerId);
  const previousClaim = safeStorage.getItem(LEGACY_DRAWINGS_OWNER_KEY);
  let canMigrateAnonymous = previousClaim === claim;
  if (previousClaim === null && discovered.anonDrawingKeys.some(({ count }) => count > 0)) {
    canMigrateAnonymous = safeStorage.setItem(LEGACY_DRAWINGS_OWNER_KEY, claim) &&
      safeStorage.getItem(LEGACY_DRAWINGS_OWNER_KEY) === claim;
    if (!canMigrateAnonymous) errors.push("Anonymous drawing ownership could not be recorded");
  }

  const summary: MigrationSummary = {
    version: 1,
    startedAt,
    finishedAt: startedAt,
    userId: ownerId,
    status: "completed",
    backup: { created, keys: snapshot ? Object.keys(snapshot.keys).length : 0, snapshots: listBackups().length },
    discovered: { keys: discovered.keys.length, localDrawings: discovered.totalLocalDrawings, drawingSymbols: discovered.drawingSymbols.length },
    drawings: { found: discovered.totalLocalDrawings, migrated: 0, deduped: 0, conflicts: 0, verified: 0, errors: [] },
    prefs: { uploaded: false, reason: "" },
    collections: [],
    errors,
  };

  // 3. Drawings — the orphan rescue. One symbol at a time so a failure on
  //    one symbol never blocks the others.
  for (const symbol of discovered.drawingSymbols) {
    try {
      assertOwner();
      const anonymous = canMigrateAnonymous ? readLocalDrawings(anonDrawingKey(symbol)) : [];
      const signedIn = readLocalDrawings(signedInDrawingKey(ownerId, symbol));
      const cloudRows = await supabaseDrawings.list(symbol);
      assertOwner();
      if (cloudRows === null) throw new Error("Cloud drawings could not be read");
      // Tombstoned rows are deletions made on another device: a local
      // drawing with a tombstoned id must NOT be re-uploaded by the
      // migration, or the delete would resurrect.
      const tombstonedIds = new Set(cloudRows.filter((r) => r.deleted_at).map((r) => r.drawing_id));
      const cloud = cloudRows.filter((r) => !r.deleted_at).map((r) => r.drawing);
      const anonymousLive = anonymous.filter((d) => !tombstonedIds.has(d.id));
      const signedInLive = signedIn.filter((d) => !tombstonedIds.has(d.id));
      const { merged, toUpload, deduped, conflicts } = mergeDrawingLists(anonymousLive, signedInLive, cloud);
      summary.drawings.deduped += deduped.length;
      summary.drawings.conflicts += conflicts.length;
      for (const c of conflicts) {
        summary.drawings.errors.push(`drawing ${c.id} on ${symbol}: content differs — kept the cloud copy, local copy is in the backup`);
      }
      if (toUpload.length > 0) {
        // Each upload carries a revision (Phase 4 columns) so the cloud
        // can order it; the written content is recorded for conflict
        // detection in the drawings hook.
        const timeframe = merged[0]?.createdTf ?? "15m";
        const rows = toUpload.map((d) => ({ drawing: d, revision: bumpRevision(drawingScope(symbol, d.id)) }));
        const uploaded = await supabaseDrawings.insertMissing(symbol, timeframe, rows);
        assertOwner();
        if (!uploaded) {
          summary.drawings.errors.push(`${symbol}: ${toUpload.length} drawing(s) could not be uploaded (sync failed — they stay local and will retry)`);
          errors.push(`${symbol}: drawings upload failed`);
          continue;
        }
        for (const { drawing, revision } of rows) recordWritten(drawingScope(symbol, drawing.id), revision, drawing);
        // Verify by reading back: every uploaded id must now be in the cloud.
        const back = (await supabaseDrawings.list(symbol)) ?? [];
        assertOwner();
        const backById = new Map(back.filter((r) => !r.deleted_at).map((r) => [r.drawing_id, r.drawing]));
        const verified = toUpload.filter((d) => {
          const stored = backById.get(d.id);
          return stored !== undefined && drawingsEqual(d, stored);
        }).length;
        summary.drawings.verified += verified;
        if (verified !== toUpload.length) {
          summary.drawings.errors.push(`${symbol}: only ${verified} of ${toUpload.length} uploaded drawings read back from Supabase`);
          errors.push(`${symbol}: drawings verification failed`);
          continue;
        }
        summary.drawings.migrated += toUpload.length;
      }
      // The merged set becomes the signed-in local copy, so the app reads
      // it from the signed-in key (never the anonymous key) from then on.
      // The anonymous key is left in place as a safety net — it is fully
      // captured in the backup and costs nothing to keep.
      if (merged.length > 0 || anonymous.length > 0 || signedIn.length > 0) {
        const { saved } = await api.chartDrawings.replaceAll(symbol, merged, signedIn);
        assertOwner();
        if (!saved) throw new Error("Merged drawings could not be stored or local drawings changed during migration");
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      summary.drawings.errors.push(`${symbol}: ${message}`);
      errors.push(`${symbol}: ${message}`);
    }
  }
  // Drawings the app holds are reloaded from the merged local copy.
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("nexus-drawings-migrated"));
  }

  // 4. Chart preferences — initial upload when the cloud has none.
  //    (Phase 0 finding #7: prefs were never uploaded on first sign-in.)
  //    A tombstone represents an existing decision and is preserved.
  try {
    assertOwner();
    const cloudPrefs = await supabasePrefs.lookup("");
    assertOwner();
    if (cloudPrefs === undefined) throw new Error("Cloud preferences could not be read");
    if (cloudPrefs === null) {
      const local = getChartPreferencesFromStorage();
      const hasLocal = Object.keys(snapshot.keys).some((key) => classifyLegacyKey(key).kind === "prefs");
      if (hasLocal) {
        const saved = await supabasePrefs.save("", local as unknown as Record<string, unknown>, bumpRevision(prefsScope("")), true);
        assertOwner();
        const verified = saved ? await supabasePrefs.lookup("") : undefined;
        assertOwner();
        if (verified && !verified.deleted_at &&
          Object.keys(verified.prefs).length === Object.keys(local).length &&
          Object.entries(local).every(([key, value]) => JSON.stringify(verified.prefs[key]) === JSON.stringify(value))) {
          summary.prefs = { uploaded: true, reason: "local preferences uploaded (cloud had none)" };
        } else {
          summary.prefs = { uploaded: false, reason: "upload could not be verified — local preferences kept" };
          errors.push("chart preferences upload could not be verified");
        }
      } else {
        summary.prefs = { uploaded: false, reason: "no local preferences to upload" };
      }
    } else {
      summary.prefs = { uploaded: false, reason: "cloud preferences already present — kept" };
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    summary.prefs = { uploaded: false, reason: `error: ${message}` };
    errors.push(`chart preferences: ${message}`);
  }

  // 5. Phase 2 collections — flush imported legacy rows to Supabase.
  //    load() first merges remote (remote wins on equal-or-higher
  //    revision), so flush() never overwrites a newer cloud row.
  const collections = [
    { name: "favorites", collection: favoritesCollection },
    { name: "templates", collection: templatesCollection },
    { name: "journal", collection: journalCollection },
    { name: "replay profiles", collection: replayProfilesCollection },
  ] as const;
  for (const { name, collection } of collections) {
    try {
      if (getSupabaseUserId() !== ownerId) throw new Error("Account changed during migration");
      await collection.adoptLegacyForOwner(ownerId);
      if (getSupabaseUserId() !== ownerId) throw new Error("Account changed during migration");
      const before = collection.getAll().length;
      const merged = await collection.load();
      if (getSupabaseUserId() !== ownerId) throw new Error("Account changed during migration");
      const uploaded = merged.length > 0 ? await collection.flush() : false;
      assertOwner();
      summary.collections.push({
        name,
        imported: before,
        uploaded: uploaded === true,
      });
      if (merged.length > 0 && uploaded !== true) {
        errors.push(`${name}: flush failed — rows stay local and will retry`);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      summary.collections.push({ name, imported: 0, uploaded: false, error: message });
      errors.push(`${name}: ${message}`);
    }
  }

  summary.finishedAt = new Date().toISOString();
  summary.errors = errors;
  if (errors.length > 0) summary.status = "partial";
  storeSummary(summary);
  dispatchMigrationStatus(summary);
  if (summary.status === "completed") {
    safeStorage.setItem(
      MIGRATION_COMPLETED_KEY,
      JSON.stringify({ userId: ownerId, completedAt: summary.finishedAt, status: summary.status }),
    );
  }
  return summary;
}

/** True when a migration already completed for this user (the auto-run guard). */
export function hasCompletedMigration(userId: string): boolean {
  try {
    const raw = safeStorage.getItem(MIGRATION_COMPLETED_KEY);
    if (!raw) return false;
    const parsed: unknown = JSON.parse(raw);
    const marker = parsed as { userId?: unknown; status?: unknown } | null;
    return marker?.userId === userId && marker.status === "completed";
  } catch {
    return false;
  }
}
