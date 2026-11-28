/**
 * Per-item revision counters for the two original tables (drawings and
 * chart_preferences), which predate the Phase 2 `revision` column.
 *
 * Phase 4 added `revision` + `deleted_at` to those tables
 * (supabase/migrations/20261127040000_phase4_sync.sql). The database is
 * the source of truth, but the app needs the *next* revision before it
 * writes — so this module keeps the highest revision seen per scope in
 * localStorage (`nexus:revisions:v1`) and hands out `max + 1` on write.
 *
 * Scopes:
 *  - `drawing:<symbol>:<drawingId>` — one revision per drawing.
 *  - `prefs:<symbol>` — one revision per per-symbol prefs row.
 *
 * On a load, the caller calls `observe*` with the cloud revision so a
 * local counter that fell behind (another device bumped it) is corrected
 * before the next write — otherwise two devices would both write
 * revision N+1 and the later write would silently win.
 *
 * This module is deliberately dependency-free (safeStorage only) so the
 * low-level sync layer can use it without importing the collections.
 */

import { safeStorage } from "../lib/safe-storage.ts";

const REVISIONS_KEY = "nexus:revisions:v1";

type RevisionMap = Record<string, number>;

function readMap(): RevisionMap {
  try {
    const raw = safeStorage.getItem(REVISIONS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: RevisionMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = Math.floor(v);
    }
    return out;
  } catch {
    return {};
  }
}

function writeMap(map: RevisionMap): void {
  try {
    safeStorage.setItem(REVISIONS_KEY, JSON.stringify(map));
  } catch {
    // Revision tracking is best-effort; a full store must not break sync.
  }
}

/** The revision to stamp on the next write for a scope (max seen + 1). */
export function nextRevision(scope: string): number {
  const map = readMap();
  return (map[scope] ?? 0) + 1;
}

/**
 * The next revision for a scope, recorded immediately (monotonic per
 * write attempt). Use this when computing the revision to send, so two
 * concurrent writes for the same scope never stamp the same revision.
 * A skipped revision (the write failed after the bump) is harmless —
 * revisions only need to increase, not be contiguous.
 */
export function bumpRevision(scope: string): number {
  const map = readMap();
  const next = (map[scope] ?? 0) + 1;
  map[scope] = next;
  writeMap(map);
  return next;
}

/** The highest revision seen for a scope (0 when never seen). */
export function currentRevision(scope: string): number {
  return readMap()[scope] ?? 0;
}

/**
 * Record a revision seen from the cloud (or after a successful local
 * write). Only moves forward — an older revision never overwrites a
 * newer one.
 */
export function observeRevision(scope: string, revision: number): void {
  if (!Number.isFinite(revision) || revision <= 0) return;
  const map = readMap();
  const prev = map[scope] ?? 0;
  if (revision > prev) {
    map[scope] = Math.floor(revision);
    writeMap(map);
  }
}

/** The scope for one drawing. */
export function drawingScope(symbol: string, drawingId: string): string {
  return `drawing:${symbol}:${drawingId}`;
}

/** The scope for one per-symbol prefs row. */
export function prefsScope(symbol: string): string {
  return `prefs:${symbol}`;
}

// ── Last-written content (drawings conflict detection) ────────────────────
// The local drawing store carries no revision, so to tell "this device
// edited the drawing after its last write" from "another device changed
// it", the app records what it last wrote per scope: the revision and a
// content hash. On load, a drawing whose local content differs from the
// last-written hash was edited locally; a cloud revision above the
// last-written revision means the cloud changed too. Both at once, with
// different content, is a conflict.

export interface WrittenState {
  revision: number;
  /** JSON of the content that was written (for the local-change check). */
  hash: string;
}

const WRITTEN_KEY = "nexus:revisions:written:v1";

function readWrittenMap(): Record<string, WrittenState> {
  try {
    const raw = safeStorage.getItem(WRITTEN_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, WrittenState> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        v && typeof v === "object" && !Array.isArray(v)
        && typeof (v as WrittenState).revision === "number"
        && typeof (v as WrittenState).hash === "string"
      ) {
        out[k] = { revision: (v as WrittenState).revision, hash: (v as WrittenState).hash };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Record what this device last wrote for a scope (revision + content). */
export function recordWritten(scope: string, revision: number, content: unknown): void {
  if (!Number.isFinite(revision) || revision <= 0) return;
  const map = readWrittenMap();
  map[scope] = { revision: Math.floor(revision), hash: JSON.stringify(content) };
  try {
    safeStorage.setItem(WRITTEN_KEY, JSON.stringify(map));
  } catch {
    // Best-effort; a full store must not break sync.
  }
}

/** What this device last wrote for a scope (null when never written). */
export function getWritten(scope: string): WrittenState | null {
  return readWrittenMap()[scope] ?? null;
}

// ── Pending (unacked) writes ─────────────────────────────────────────────
// The unload-flush paths enqueue into the durable outbox synchronously
// and return before the database acks. Stamping `recordWritten` there
// (as the flushes used to) claims the cloud holds content it may never
// receive — if the entry later dead-letters, the next merge sees
// `localChanged === false` and overwrites local with no conflict. So a
// sync flush records a PENDING baseline instead: the merge treats the
// scope as locally-changed until the drain acks it, and the drain
// (`recordDbAck` in supabase.ts) promotes the pending entry to `written`
// and clears it. A pending entry is newer than a written one, so it wins
// as the merge baseline when both exist.

const PENDING_KEY = "nexus:revisions:pending:v1";

function readPendingMap(): Record<string, WrittenState> {
  try {
    const raw = safeStorage.getItem(PENDING_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, WrittenState> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        v && typeof v === "object" && !Array.isArray(v)
        && typeof (v as WrittenState).revision === "number"
        && typeof (v as WrittenState).hash === "string"
      ) {
        out[k] = { revision: (v as WrittenState).revision, hash: (v as WrittenState).hash };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writePendingMap(map: Record<string, WrittenState>): void {
  try {
    safeStorage.setItem(PENDING_KEY, JSON.stringify(map));
  } catch {
    // Best-effort; a full store must not break sync.
  }
}

/** Record a write that is durably queued but not yet database-acked. */
export function recordPending(scope: string, revision: number, content: unknown): void {
  if (!Number.isFinite(revision) || revision <= 0) return;
  const map = readPendingMap();
  map[scope] = { revision: Math.floor(revision), hash: JSON.stringify(content) };
  writePendingMap(map);
}

/** The pending (unacked) write for a scope, if one is queued. */
export function getPending(scope: string): WrittenState | null {
  return readPendingMap()[scope] ?? null;
}

/** Clear the pending baseline (called by the drain on DB-ack). */
export function clearPending(scope: string): void {
  const map = readPendingMap();
  if (!(scope in map)) return;
  delete map[scope];
  writePendingMap(map);
}
