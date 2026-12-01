/**
 * "Preserved for review" — the client-side mirror of
 * `axionex_private.sync_conflicts`.
 *
 * Sync v2 never silently discards a version: when two edits diverge,
 * the server merge archives the loser (full content + base + both
 * revisions + HLC) into `axionex_private.sync_conflicts` with status
 * 'preserved'. This module is the browser's copy of that archive, so
 * the diagnostics panel can list it without a server round trip.
 * Server rows are the authority; the local mirror is refreshed on pull.
 *
 * Actions:
 *  - Restore as copy: drawings → insert the loser as a NEW drawing with
 *    a fresh drawing_id (both versions stay visible); prefs → re-apply
 *    the archived key as a new v2 op. Implemented by the callers
 *    (drawings/prefs hooks); this module only records the outcome.
 *  - Dismiss: marks the archive row `dismissed`. The archive is NEVER
 *    deleted by Dismiss — it stays for review.
 *
 * The old localStorage conflict registry (`nexus:sync:conflicts:v1`,
 * Keep mine / Keep cloud) is retired: the merge already preserved both
 * sides, so there is no whole-row either/or choice left to make.
 */

import { safeStorage } from "../../lib/safe-storage.ts";
import { workspaceKey } from "../workspace-scope.ts";
import { sameJson } from "./merge.ts";

export interface PreservedEntry {
  /** Server archive id (uuid) when known; a local id otherwise. */
  id: string;
  table: string;
  row_key: string;
  field_key: string | null;
  local_content: unknown;
  remote_content: unknown;
  base_content: unknown;
  local_revision: number | null;
  remote_revision: number | null;
  reason: string;
  status: "preserved" | "restored" | "dismissed";
  created_at: string;
  resolved_at: string | null;
}

const PRESERVED_KEY = "nexus:sync:preserved:v1";

export const SYNC_PRESERVED_EVENT = "nexus-sync-preserved";

function readPreserved(): PreservedEntry[] | null {
  try {
    const raw = safeStorage.getItem(workspaceKey(PRESERVED_KEY));
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const out: PreservedEntry[] = [];
    for (const entry of parsed) {
      if (
        entry &&
        typeof entry === "object" &&
        typeof (entry as PreservedEntry).id === "string" &&
        typeof (entry as PreservedEntry).table === "string" &&
        typeof (entry as PreservedEntry).row_key === "string" &&
        typeof (entry as PreservedEntry).reason === "string" &&
        typeof (entry as PreservedEntry).created_at === "string"
      ) {
        out.push(entry as PreservedEntry);
      }
    }
    return out;
  } catch {
    return null;
  }
}

function writePreserved(entries: PreservedEntry[]): boolean {
  const ok = safeStorage.setJSON(workspaceKey(PRESERVED_KEY), entries);
  if (ok && typeof window !== "undefined") window.dispatchEvent(new Event(SYNC_PRESERVED_EVENT));
  return ok;
}

/** All preserved entries, newest first. */
export function listPreserved(): PreservedEntry[] {
  return (readPreserved() ?? []).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Entries still awaiting review (status 'preserved'). */
export function listPreservedPending(): PreservedEntry[] {
  return listPreserved().filter((e) => e.status === "preserved");
}

/** Record an archived loser (deduped by server id, or by identical losing content for local-only rows). */
export function recordPreserved(entry: Omit<PreservedEntry, "status" | "resolved_at">): boolean {
  const entries = readPreserved();
  if (!entries) return false;
  if (entries.some((e) => e.id === entry.id)) return false;
  // The same loser can be archived twice — once from the drain receipt
  // (server id) and once from a later pull-merge (local id). Preserve it
  // once: same table + row + field + reason + identical losing content
  // is the same version, not a second divergence.
  if (
    entries.some(
      (e) =>
        e.table === entry.table &&
        e.row_key === entry.row_key &&
        e.field_key === entry.field_key &&
        e.reason === entry.reason &&
        sameJson(e.local_content, entry.local_content),
    )
  ) {
    return false;
  }
  entries.push({ ...entry, status: "preserved", resolved_at: null });
  return writePreserved(entries);
}

/** Mark an entry restored (after Restore-as-copy applied it). The archive row is retained. */
export function markPreservedRestored(id: string): boolean {
  const entries = readPreserved();
  if (!entries) return false;
  const entry = entries.find((e) => e.id === id);
  if (!entry) return false;
  entry.status = "restored";
  entry.resolved_at = new Date().toISOString();
  return writePreserved(entries);
}

/** Mark an entry dismissed. The archive is retained — Dismiss never deletes it. */
export function dismissPreserved(id: string): boolean {
  const entries = readPreserved();
  if (!entries) return false;
  const entry = entries.find((e) => e.id === id);
  if (!entry) return false;
  entry.status = "dismissed";
  entry.resolved_at = new Date().toISOString();
  return writePreserved(entries);
}

/** Replace the local mirror with the server's sync_conflicts rows (authoritative on pull). */
export function syncPreservedFromServer(rows: PreservedEntry[]): boolean {
  const entries = readPreserved();
  if (!entries) return false;
  // Server rows win for ids the server knows; local-only rows (e.g. a
  // cutover archive not yet uploaded) are kept.
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const row of rows) byId.set(row.id, row);
  return writePreserved([...byId.values()]);
}
