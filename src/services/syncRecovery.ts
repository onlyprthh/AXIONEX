/**
 * Outbox recovery (Phase 4).
 *
 * A corrupt outbox used to be stuck forever with no
 * recovery UI. These functions detect it and quarantine it — the raw
 * queue is preserved under a timestamped key and the live queue is
 * cleared, so sync can resume. Nothing is silently dropped.
 *
 * Kept in its own module (not in supabase.ts) so it is only loaded when
 * the diagnostics panel opens — it is not needed on first load.
 */

import { safeStorage, strictLocalStorage } from "../lib/safe-storage.ts";
import {
  getStoredSupabaseUserId,
  outboxKeyFor,
  resetRetryState,
} from "./supabase.ts";
import { isValidJournalOp } from "./sync/journal.ts";

/** A v1 entry shape (legacy single-array key): id + path + method. The cutover migrates these; health only checks they parse. */
function isV1EntryShape(row: unknown): boolean {
  return (
    !!row &&
    typeof row === "object" &&
    !Array.isArray(row) &&
    typeof (row as { id?: unknown }).id === "string" &&
    typeof (row as { path?: unknown }).path === "string" &&
    ((row as { method?: unknown }).method === "POST" || (row as { method?: unknown }).method === "DELETE")
  );
}

export type OutboxHealthStatus = "empty" | "ok" | "corrupt";

export interface OutboxHealth {
  status: OutboxHealthStatus;
  /** Queued writes (0 when corrupt/unparseable). */
  count: number;
  /** Serialised size in bytes. */
  bytes: number;
  /** Human-readable cause for corrupt. */
  reason?: string;
  /** The first few queued op paths (for the diagnostics panel). */
  preview: string[];
}

/**
 * Inspect the live outbox without draining it. A corrupt (unparseable or
 * wrong-shaped) queue is reported, never silently treated as
 * empty. Per-entry keys (Issue #19) are scanned and summed; a legacy
 * single-array key is reported as "ok to migrate, not corrupt" only when
 * it parses as a valid array — the drain migrates it on its next listing.
 */
export function getOutboxHealth(userId?: string | null): OutboxHealth {
  const owner = getStoredSupabaseUserId();
  if (!owner || (userId != null && userId !== owner)) {
    return { status: "empty", count: 0, bytes: 0, preview: [] };
  }
  const prefix = outboxKeyFor(owner) + ":entry:";
  const legacyKey = outboxKeyFor(owner);
  let count = 0;
  let bytes = 0;
  const preview: string[] = [];
  try {
    for (const key of strictLocalStorage.keys()) {
      if (key.startsWith(prefix)) {
        const raw = strictLocalStorage.getItem(key);
        if (raw == null) continue;
        bytes += raw.length;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return { status: "corrupt", count, bytes, reason: "stored entry is not valid JSON", preview };
        }
        if (!isValidJournalOp(parsed) || !Number.isFinite(parsed.seq) || typeof parsed.tab !== "string" ||
          key !== `${prefix}${parsed.seq}:${parsed.id}`) {
          return { status: "corrupt", count, bytes, reason: "stored entry has an invalid shape", preview };
        }
        count += 1;
        if (preview.length < 5) preview.push(`${parsed.table} ${parsed.kind} ${parsed.row_key}`);
      }
    }
    // Legacy single-array key, if present: valid arrays migrate on the
    // next drain listing; only corrupt ones are a health issue.
    const legacyRaw = strictLocalStorage.getItem(legacyKey);
    if (legacyRaw !== null) {
      bytes += legacyRaw.length;
      let parsed: unknown;
      try {
        parsed = JSON.parse(legacyRaw);
      } catch {
        return { status: "corrupt", count, bytes, reason: "legacy stored queue is not valid JSON", preview };
      }
      if (!Array.isArray(parsed)) {
        return { status: "corrupt", count, bytes, reason: "legacy stored queue is not a list", preview };
      }
      if (!parsed.every(isV1EntryShape)) {
        return { status: "corrupt", count, bytes, reason: "legacy stored queue has an invalid entry", preview };
      }
      count += parsed.length;
      for (const row of parsed.slice(0, 5 - preview.length)) {
        if (row && typeof (row as { path?: unknown }).path === "string") {
          preview.push(`${(row as { method: string }).method} ${(row as { path: string }).path}`);
        }
      }
    }
  } catch {
    return { status: "corrupt", count: 0, bytes: 0, reason: "localStorage unreadable", preview: [] };
  }
  if (count === 0) return { status: "empty", count: 0, bytes: 0, preview: [] };
  return { status: "ok", count, bytes, preview };
}

const QUARANTINE_PREFIX = "nexus-sync-v1:quarantine:";

function ownerQuarantinePrefix(owner: string): string {
  return QUARANTINE_PREFIX + encodeURIComponent(outboxKeyFor(owner)) + ":";
}

export interface QuarantineResult {
  quarantined: boolean;
  count: number;
  bytes: number;
  preview: string[];
  quarantineKey: string | null;
  reason?: string;
}

/**
 * Quarantine a corrupt outbox: the raw queue is preserved
 * under a timestamped quarantine key and the live queue is cleared, so
 * sync can resume. Nothing is silently dropped — the quarantined queue
 * stays available for inspection/download. Returns what was preserved.
 */
export function quarantineOutbox(): QuarantineResult {
  const owner = getStoredSupabaseUserId();
  const health = getOutboxHealth(owner);
  if (!owner || health.status === "empty" || health.status === "ok") {
    return { quarantined: false, count: health.count, bytes: health.bytes, preview: health.preview, quarantineKey: null, reason: health.status === "ok" ? "outbox is healthy" : "outbox is empty" };
  }
  const prefix = outboxKeyFor(owner) + ":entry:";
  const legacyKey = outboxKeyFor(owner);
  const backupId = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  const quarantineKey = `${ownerQuarantinePrefix(owner)}${Date.now()}:${backupId}`;
  const backedUp = new Map<string, string>();
  try {
    // Preserve every per-entry key under its own quarantine key, plus the
    // legacy single-array key when present — nothing is silently dropped.
    for (const key of strictLocalStorage.keys()) {
      if (!key.startsWith(prefix) && key !== legacyKey) continue;
      const raw = strictLocalStorage.getItem(key);
      if (raw != null) {
        // The legacy single-array queue keeps the old contract: its raw
        // bytes live at the quarantine key itself. Per-entry keys are
        // preserved one per suffixed key.
        const target = key === legacyKey ? quarantineKey : `${quarantineKey}:${encodeURIComponent(key)}`;
        if (!safeStorage.setItem(target, raw)) throw new Error("quarantine could not be stored");
        backedUp.set(key, raw);
      }
    }
    for (const [key, raw] of backedUp) {
      const current = strictLocalStorage.getItem(key);
      if (current !== null && (current !== raw || !safeStorage.removeItem(key))) {
        return { quarantined: false, count: health.count, bytes: health.bytes, preview: health.preview, quarantineKey, reason: "live queue changed or could not be cleared; backup kept" };
      }
    }
  } catch {
    return { quarantined: false, count: health.count, bytes: health.bytes, preview: health.preview, quarantineKey: null, reason: "quarantine could not be stored" };
  }
  if (!backedUp.size) return { quarantined:false,count:health.count,bytes:health.bytes,preview:health.preview,quarantineKey:null,reason:"No readable queue entries could be backed up" };
  resetRetryState();
  return { quarantined: true, count: health.count, bytes: health.bytes, preview: health.preview, quarantineKey, reason: health.reason };
}

export interface QuarantineInfo {
  key: string;
  count: number;
  bytes: number;
  createdAt: string;
}

/** Quarantined outboxes, newest first. */
export function listQuarantines(): QuarantineInfo[] {
  const owner = getStoredSupabaseUserId();
  if (!owner) return [];
  const prefix = ownerQuarantinePrefix(owner);
  const out: QuarantineInfo[] = [];
  try {
    for (const key of safeStorage.keys()) {
      if (!key.startsWith(prefix)) continue;
      const raw = safeStorage.getItem(key);
      if (raw == null) continue;
      let count = 0;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) count = parsed.length;
        // A quarantined per-entry key holds one entry object, not an array.
        else if (parsed && typeof parsed === "object" && typeof (parsed as { id?: unknown }).id === "string") count = 1;
      } catch {
        // Unparseable — still listed, count unknown.
      }
      const stamp = key.slice(prefix.length).split(":")[0] ?? "";
      const createdAt = /^\d+$/.test(stamp) ? new Date(Number(stamp)).toISOString() : "";
      out.push({ key, count, bytes: raw.length, createdAt });
    }
  } catch {
    // Listing quarantines must never break the panel.
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Download a quarantined queue as JSON (for inspection / manual replay). */
export function downloadQuarantine(key: string): boolean {
  const owner = getStoredSupabaseUserId();
  if (!owner || !key.startsWith(ownerQuarantinePrefix(owner)) || typeof document === "undefined") return false;
  const raw = safeStorage.getItem(key);
  if (raw == null) return false;
  try {
    const blob = new Blob([raw], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nexus-outbox-quarantine-${key.slice(-13)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}
