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
 * An authenticated session only uses project/account-scoped metadata.
 * Older unscoped metadata is left intact for recovery. Cloud rows supply
 * the authoritative revision on the next read.
 */

import { safeStorage } from "../lib/safe-storage.ts";
import { workspaceKey } from "./workspace-scope.ts";

const REVISIONS_KEY = "nexus:revisions:v1";

type RevisionMap = Record<string, number>;

function readMap(): RevisionMap {
  try {
    const raw = safeStorage.getItem(workspaceKey(REVISIONS_KEY));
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

function writeMap(map: RevisionMap): boolean {
  return safeStorage.setJSON(workspaceKey(REVISIONS_KEY), map);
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

/** Compute next revisions without advancing storage before durable enqueue. */
export function nextRevisions(scopes:Iterable<string>):Record<string,number>{
  const map=readMap();const result:Record<string,number>={};
  for(const scope of scopes)result[scope]=(map[scope]??0)+1;
  return result;
}

/** Allocate a whole mutation batch using one read and one write. */
export function bumpRevisions(scopes:Iterable<string>):Record<string,number>{
  const map=readMap();const result:Record<string,number>={};
  for(const scope of scopes){const next=(map[scope]??0)+1;map[scope]=next;result[scope]=next;}
  writeMap(map);return result;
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
    const raw = safeStorage.getItem(workspaceKey(WRITTEN_KEY));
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
  if ((map[scope]?.revision ?? 0) > revision) return;
  map[scope] = { revision: Math.floor(revision), hash: JSON.stringify(content) };
  try {
    safeStorage.setItem(workspaceKey(WRITTEN_KEY), JSON.stringify(map));
  } catch {
    // Best-effort; a full store must not break sync.
  }
}

/** What this device last wrote for a scope (null when never written). */
export function getWritten(scope: string): WrittenState | null {
  return readWrittenMap()[scope] ?? null;
}

// Pending is a local durable queue marker, not a database acknowledgement.
const PENDING_KEY = "nexus:revisions:pending:v1";

function readPendingMap(): Record<string, WrittenState> {
  try {
    const raw = safeStorage.getItem(workspaceKey(PENDING_KEY));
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

function writePendingMap(map: Record<string, WrittenState>): boolean {
  return safeStorage.setJSON(workspaceKey(PENDING_KEY), map);
}

/** Record a write that is durably queued but not yet database-acked. */
export function recordPending(scope: string, revision: number, content: unknown): void {
  if (!Number.isFinite(revision) || revision <= 0) return;
  const map = readPendingMap();
  if ((map[scope]?.revision ?? 0) > revision) return;
  map[scope] = { revision: Math.floor(revision), hash: JSON.stringify(content) };
  writePendingMap(map);
}

/** The pending (unacked) write for a scope, if one is queued. */
export function getPending(scope: string): WrittenState | null {
  return readPendingMap()[scope] ?? null;
}

/** Clear the pending baseline (called by the drain on DB-ack). */
export function clearPending(scope: string, acknowledgedRevision = Infinity): void {
  const map = readPendingMap();
  if (!(scope in map) || map[scope]!.revision > acknowledgedRevision) return;
  delete map[scope];
  writePendingMap(map);
}

/** Snapshot once for verification of hundreds of drawings, rather than parsing
 * the complete acknowledgement ledger for every row. */
export function getDrawingWrittenSnapshot():Readonly<Record<string,WrittenState>>{return readWrittenMap();}
export function getPendingRevisionSnapshot():Readonly<Record<string,WrittenState>>{return readPendingMap();}

export function recordRevisionBatch(rows:ReadonlyArray<{scope:string;revision:number;content:unknown;deleted:boolean}>,ack:boolean):boolean{
  if(!rows.length)return true;
  const revisions=readMap(),pending=readPendingMap(),written=ack?readWrittenMap():null;
  let revisionChanged=false,pendingChanged=false,writtenChanged=false;
  for(const row of rows){
    const {scope,revision,content,deleted}=row;
    if(!Number.isFinite(revision)||revision<=0)continue;
    if((revisions[scope]??0)<revision){revisions[scope]=revision;revisionChanged=true;}
    if(ack){
      if(!deleted&&written&&(written[scope]?.revision??0)<=revision){written[scope]={revision,hash:JSON.stringify(content)};writtenChanged=true;}
      if(pending[scope]&&pending[scope]!.revision<=revision){delete pending[scope];pendingChanged=true;}
    }else if((pending[scope]?.revision??0)<=revision){pending[scope]={revision,hash:JSON.stringify(deleted?{deleted:true}:content)};pendingChanged=true;}
  }
  if (revisionChanged && !writeMap(revisions)) return false;
  if (writtenChanged && written && !safeStorage.setJSON(workspaceKey(WRITTEN_KEY), written)) return false;
  return !pendingChanged || writePendingMap(pending);
}
