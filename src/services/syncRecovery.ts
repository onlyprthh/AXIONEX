/**
 * Outbox recovery (Phase 4).
 *
 * A corrupt or oversized outbox used to be stuck forever with no
 * recovery UI. These functions detect it and quarantine it — the raw
 * queue is preserved under a timestamped key and the live queue is
 * cleared, so sync can resume. Nothing is silently dropped.
 *
 * Kept in its own module (not in supabase.ts) so it is only loaded when
 * the diagnostics panel opens — it is not needed on first load.
 */

import { safeStorage } from "../lib/safe-storage.ts";
import {
  MAX_OUTBOX_BYTES,
  MAX_OUTBOX_WRITES,
  SYNC_PATH_PATTERN,
  outboxKeyFor,
  resetRetryState,
  syncUserId,
} from "./supabase.ts";

export type OutboxHealthStatus = "empty" | "ok" | "corrupt" | "oversized";

export interface OutboxHealth {
  status: OutboxHealthStatus;
  /** Queued writes (0 when corrupt/unparseable). */
  count: number;
  /** Serialised size in bytes. */
  bytes: number;
  /** Human-readable cause for corrupt/oversized. */
  reason?: string;
  /** The first few queued op paths (for the diagnostics panel). */
  preview: string[];
}

/**
 * Inspect the live outbox without draining it. A corrupt (unparseable or
 * wrong-shaped) or oversized queue is reported, never silently treated as
 * empty.
 */
export function getOutboxHealth(userId?: string | null): OutboxHealth {
  const owner = userId ?? syncUserId();
  if (!owner) return { status: "empty", count: 0, bytes: 0, preview: [] };
  const key = outboxKeyFor(owner);
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return { status: "corrupt", count: 0, bytes: 0, reason: "localStorage unreadable", preview: [] };
  }
  if (!raw) return { status: "empty", count: 0, bytes: 0, preview: [] };
  const bytes = raw.length;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: "corrupt", count: 0, bytes, reason: "stored queue is not valid JSON", preview: [] };
  }
  if (!Array.isArray(parsed)) {
    return { status: "corrupt", count: 0, bytes, reason: "stored queue is not a list", preview: [] };
  }
  const preview = parsed
    .filter((r): r is { method: string; path: string } => !!r && typeof (r as { path?: unknown }).path === "string")
    .slice(0, 5)
    .map((r) => `${r.method} ${r.path}`);
  if (parsed.length > MAX_OUTBOX_WRITES) {
    return { status: "oversized", count: parsed.length, bytes, reason: `more than ${MAX_OUTBOX_WRITES} queued writes`, preview };
  }
  if (bytes > MAX_OUTBOX_BYTES) {
    return { status: "oversized", count: parsed.length, bytes, reason: `larger than ${MAX_OUTBOX_BYTES} bytes`, preview };
  }
  const valid = parsed.every((row) => row && typeof row.id === "string" && typeof row.path === "string"
    && SYNC_PATH_PATTERN.test(row.path) && (row.method === "POST" || row.method === "DELETE"));
  if (!valid) {
    return { status: "corrupt", count: parsed.length, bytes, reason: "stored queue has invalid entries", preview };
  }
  return { status: "ok", count: parsed.length, bytes, preview };
}

const QUARANTINE_PREFIX = "nexus-sync-v1:quarantine:";

export interface QuarantineResult {
  quarantined: boolean;
  count: number;
  bytes: number;
  preview: string[];
  quarantineKey: string | null;
  reason?: string;
}

/**
 * Quarantine a corrupt or oversized outbox: the raw queue is preserved
 * under a timestamped quarantine key and the live queue is cleared, so
 * sync can resume. Nothing is silently dropped — the quarantined queue
 * stays available for inspection/download. Returns what was preserved.
 */
export function quarantineOutbox(): QuarantineResult {
  const owner = syncUserId();
  const health = getOutboxHealth(owner);
  if (!owner || health.status === "empty" || health.status === "ok") {
    return { quarantined: false, count: health.count, bytes: health.bytes, preview: health.preview, quarantineKey: null, reason: health.status === "ok" ? "outbox is healthy" : "outbox is empty" };
  }
  const key = outboxKeyFor(owner);
  const quarantineKey = `${QUARANTINE_PREFIX}${encodeURIComponent(key)}:${Date.now()}`;
  try {
    const raw = localStorage.getItem(key);
    if (raw != null) safeStorage.setItem(quarantineKey, raw);
    localStorage.removeItem(key);
  } catch {
    return { quarantined: false, count: health.count, bytes: health.bytes, preview: health.preview, quarantineKey: null, reason: "quarantine could not be stored" };
  }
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
  const out: QuarantineInfo[] = [];
  try {
    for (const key of safeStorage.keys()) {
      if (!key.startsWith(QUARANTINE_PREFIX)) continue;
      const raw = safeStorage.getItem(key);
      if (raw == null) continue;
      let count = 0;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) count = parsed.length;
      } catch {
        // Unparseable — still listed, count unknown.
      }
      const stamp = key.slice(key.lastIndexOf(":") + 1);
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
  if (typeof document === "undefined") return false;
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
