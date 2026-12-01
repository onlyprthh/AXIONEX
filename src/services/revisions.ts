/**
 * Sync v2 baselines — the last SERVER-ACKED state per scope.
 *
 * Sync v1 kept per-scope revision *counters* in one shared localStorage
 * JSON map (`nexus:revisions:v1`) and let every browser allocate the
 * next revision itself. That shared map was itself a cross-tab race, and
 * two writers stamping from their own counters is exactly what produced
 * the 409/dead-letter failure mode. Sync v2 deletes the counters:
 * the server assigns revisions, and the client only remembers what the
 * server last acked — the merge BASE for the next op.
 *
 * Storage: ONE localStorage key per scope,
 * `nexus:sync:base:v1:<scope>`, holding
 * `{ server_revision, hlc_ms, hlc_counter, hlc_node, content, updated_at }`.
 * Per-scope keys are race-free across tabs (a tab updating the drawings
 * baseline never touches the prefs baseline), and a tab applying a
 * remote change updates the baseline key, so other tabs learn via
 * storage events and re-base their next edit before enqueueing.
 *
 * Scopes:
 *  - `drawing:<symbol>:<drawingId>` — one baseline per drawing.
 *  - `prefs:<symbol>` — one baseline per per-symbol prefs row.
 *  - `<table>:<identity…>` — one baseline per row of the other 13 tables.
 *
 * Compatibility shims (`recordWritten` / `getWritten` /
 * `getDrawingWrittenSnapshot` / `observeRevision`) keep the old call
 * sites working: "what this device last wrote" IS the baseline now.
 * `recordPending` / `getPending` / `clearPending` are deleted — "pending"
 * is now simply "a journal op exists for this scope" (see
 * services/sync/journal.ts). `bumpRevision` / `nextRevision(s)` /
 * `bumpRevisions` / `currentRevision` / `recordRevisionBatch` are
 * deleted — the client never allocates a revision.
 */

import { safeStorage } from "../lib/safe-storage.ts";
import { workspaceKey } from "./workspace-scope.ts";
import type { HlcStamp } from "./sync/hlc.ts";
import { ZERO_HLC, hlcObserve } from "./sync/hlc.ts";

export interface SyncBaseline {
  /** The revision the server last acked for this scope (0 = no row yet). */
  server_revision: number;
  hlc_ms: number;
  hlc_counter: number;
  hlc_node: string;
  /** The content the server holds at server_revision (null = no row / unknown). */
  content: unknown;
  /** ISO time the baseline was recorded. */
  updated_at: string;
}

function baselineKey(scope: string): string {
  return `nexus:sync:base:v1:${scope}`;
}

function isValidBaseline(value: unknown): value is SyncBaseline {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const b = value as SyncBaseline;
  return (
    typeof b.server_revision === "number" &&
    Number.isFinite(b.server_revision) &&
    b.server_revision >= 0 &&
    typeof b.hlc_ms === "number" &&
    typeof b.hlc_counter === "number" &&
    typeof b.hlc_node === "string" &&
    typeof b.updated_at === "string"
  );
}

/** The last server-acked baseline for a scope (null when never synced). */
export function getBaseline(scope: string): SyncBaseline | null {
  try {
    const raw = safeStorage.getItem(workspaceKey(baselineKey(scope)));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidBaseline(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Record the server-acked baseline for a scope. Forward-only on
 * server_revision — an older ack never rewinds a newer baseline.
 */
export function recordBaseline(scope: string, baseline: Omit<SyncBaseline, "updated_at">): boolean {
  const prev = getBaseline(scope);
  if (prev && prev.server_revision > baseline.server_revision) return false;
  const next: SyncBaseline = { ...baseline, updated_at: new Date().toISOString() };
  // Every baseline recorded from a server row carries that row's HLC:
  // advance the local clock past it, so a causally-later write from a
  // slow-clock device still orders after the write it observed (see
  // hlcObserve — observing an already-seen stamp is a no-op).
  hlcObserve({ ms: baseline.hlc_ms, counter: baseline.hlc_counter });
  return safeStorage.setJSON(workspaceKey(baselineKey(scope)), next);
}

/** The server revision of the last ack for a scope (0 when never synced). */
export function getBaselineRevision(scope: string): number {
  return getBaseline(scope)?.server_revision ?? 0;
}

/** Observe a revision seen from the cloud (forward-only). Content unknown — use recordBaseline when known. */
export function observeRevision(scope: string, revision: number): void {
  if (!Number.isFinite(revision) || revision <= 0) return;
  const prev = getBaseline(scope);
  if (prev && prev.server_revision >= revision) return;
  recordBaseline(scope, {
    server_revision: Math.floor(revision),
    hlc_ms: prev?.hlc_ms ?? 0,
    hlc_counter: prev?.hlc_counter ?? 0,
    hlc_node: prev?.hlc_node ?? "",
    content: prev?.content ?? null,
  });
}

/** Observe a row's HLC seen from the cloud (advances the local HLC clock via the caller). */
export function observeHlc(scope: string, hlc: HlcStamp): void {
  const prev = getBaseline(scope);
  if (!prev) return;
  if (hlc.ms < prev.hlc_ms || (hlc.ms === prev.hlc_ms && hlc.counter <= prev.hlc_counter)) return;
  recordBaseline(scope, {
    server_revision: prev.server_revision,
    hlc_ms: hlc.ms,
    hlc_counter: hlc.counter,
    hlc_node: hlc.node,
    content: prev.content,
  });
}

/** The scope for one drawing. */
export function drawingScope(symbol: string, drawingId: string): string {
  return `drawing:${symbol}:${drawingId}`;
}

/** The scope for one per-symbol prefs row. */
export function prefsScope(symbol: string): string {
  return `prefs:${symbol}`;
}

// Scope parsing: symbols themselves contain ":" (e.g. "FX:EURUSD"), so
// a naive split(":")[1] returns "FX" instead of the symbol. Drawing ids
// never contain ":", so the drawing scope is parsed from the right;
// the prefs scope is everything after the "prefs:" prefix.
/** Symbol from a `drawing:<symbol>:<drawing_id>` scope, or null when malformed. */
export function symbolFromDrawingScope(scope: string): string | null {
  if (!scope.startsWith("drawing:")) return null;
  const lastColon = scope.lastIndexOf(":");
  if (lastColon <= "drawing:".length) return null;
  return scope.slice("drawing:".length, lastColon);
}

/** Drawing id from a `drawing:<symbol>:<drawing_id>` scope, or null when malformed. */
export function drawingIdFromScope(scope: string): string | null {
  if (!scope.startsWith("drawing:")) return null;
  const lastColon = scope.lastIndexOf(":");
  if (lastColon <= "drawing:".length || lastColon === scope.length - 1) return null;
  return scope.slice(lastColon + 1);
}

/** Symbol from a `prefs:<symbol>` scope, or null when malformed. */
export function symbolFromPrefsScope(scope: string): string | null {
  return scope.startsWith("prefs:") ? scope.slice("prefs:".length) : null;
}

/** Identity key columns per table (same as the v1/v2 RPC key CASE). */
export const SYNC_ROW_KEYS: Record<string, readonly string[]> = {
  drawings: ["symbol", "drawing_id"],
  chart_preferences: ["symbol"],
  watchlists: ["name"],
  watchlist_favorites: ["symbol"],
  chart_templates: ["name"],
  journal_entries: ["id"],
  // paper_accounts is keyed by label (UNIQUE (user_id, label)); `id` is
  // a server-generated surrogate and is stripped at enqueue when it is
  // a local non-UUID id ("demo"), so it must NOT be part of the scope.
  paper_accounts: ["label"],
  paper_positions: ["id", "account_id"],
  paper_orders: ["id", "account_id"],
  paper_history: ["id", "account_id"],
  alerts: ["id"],
  workspaces: ["name"],
  indicator_settings: ["symbol", "indicator_id"],
  replay_configs: ["name"],
  replay_profiles: ["name"],
};

/** The baseline scope for one row of a synced table. */
export function scopeForTableRow(table: string, row: Readonly<Record<string, unknown>>): string | null {
  if (table === "drawings") {
    return typeof row.symbol === "string" && typeof row.drawing_id === "string"
      ? drawingScope(row.symbol, row.drawing_id)
      : null;
  }
  if (table === "chart_preferences") {
    return typeof row.symbol === "string" ? prefsScope(row.symbol) : null;
  }
  const keys = SYNC_ROW_KEYS[table];
  if (!keys) return null;
  const parts: string[] = [];
  for (const key of keys) {
    const value = row[key];
    if (typeof value !== "string" || value === "") return null;
    parts.push(value);
  }
  return `${table}:${parts.join(":")}`;
}

/** System columns that are not part of a row's merge content. */
const SYSTEM_COLUMNS = new Set([
  "revision",
  "created_at",
  "updated_at",
  "deleted_at",
  "hlc_ms",
  "hlc_counter",
  "hlc_node",
  "last_op_id",
  "last_device",
]);

/** Tables keyed by a name/label rather than a UUID: the `id` column is a
 * server-generated surrogate, never user content. Merge content excludes
 * it, so a local row carrying a legacy non-UUID id and the server row
 * carrying its generated UUID still compare as the same content.
 * (Mirrors axionex_sync_content in the v2 RPC — keep the two in lockstep.
 * This set is the same as SANITIZE_ID_TABLES in services/sync/journal.ts.) */
const NAME_KEYED_TABLES = new Set([
  "watchlists",
  "chart_templates",
  "replay_configs",
  "replay_profiles",
  "workspaces",
  "paper_accounts",
]);

/**
 * The merge content of a row: the drawing jsonb for drawings, the prefs
 * jsonb for chart_preferences, and the whole row minus system columns
 * for the other tables. Mirrors `axionex_sync_content` in the v2 RPC.
 */
export function contentForTableRow(table: string, row: Readonly<Record<string, unknown>>): unknown {
  if (table === "drawings") return row.drawing ?? null;
  if (table === "chart_preferences") return row.prefs ?? null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (SYSTEM_COLUMNS.has(key)) continue;
    if (key === "id" && NAME_KEYED_TABLES.has(table)) continue;
    out[key] = value;
  }
  return out;
}

// ── Compatibility shims (last-written content = baseline content) ────────
// The local drawing/prefs stores carry no revision, so to tell "this
// device edited after its last write" from "another device changed it",
// callers compare the local content against the baseline content.

export interface WrittenState {
  revision: number;
  /** JSON of the content that was written (for the local-change check). */
  hash: string;
}

/** Record what this device last wrote for a scope (revision + content). Kept for callers that compare against the last ack. */
export function recordWritten(scope: string, revision: number, content: unknown): void {
  if (!Number.isFinite(revision) || revision <= 0) return;
  const prev = getBaseline(scope);
  recordBaseline(scope, {
    server_revision: Math.floor(revision),
    hlc_ms: prev?.hlc_ms ?? ZERO_HLC.ms,
    hlc_counter: prev?.hlc_counter ?? ZERO_HLC.counter,
    hlc_node: prev?.hlc_node ?? ZERO_HLC.node,
    content,
  });
}

/** What this device last wrote for a scope (null when never written). */
export function getWritten(scope: string): WrittenState | null {
  const baseline = getBaseline(scope);
  if (!baseline) return null;
  return { revision: baseline.server_revision, hash: JSON.stringify(baseline.content) };
}

/** Snapshot of the drawing baselines, for verification of many drawings at once. */
export function getDrawingWrittenSnapshot(): Readonly<Record<string, WrittenState>> {
  const out: Record<string, WrittenState> = {};
  try {
    const prefix = workspaceKey("nexus:sync:base:v1:drawing:");
    for (const key of safeStorage.keys()) {
      if (!key.startsWith(prefix)) continue;
      const scope = key.slice(prefix.length);
      const baseline = getBaseline(`drawing:${scope}`);
      if (baseline) out[`drawing:${scope}`] = { revision: baseline.server_revision, hash: JSON.stringify(baseline.content) };
    }
  } catch {
    // Best-effort snapshot.
  }
  return out;
}
