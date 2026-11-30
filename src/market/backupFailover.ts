/**
 * Backup servers (30 Nov 2026, Prtha's order): when the TV relay goes
 * down, feeds fall back to the old providers (Deriv first for forex /
 * metals / crypto); the moment the relay answers again it takes over and
 * the backup providers disconnect all at once.
 *
 * Two separate facts decide the active feed — never one alone:
 *  - the toggle: Backup servers on/off, persisted in localStorage
 *    (`tvBackupServers`), default OFF (relay-only, as before);
 *  - relay health: read from the existing feed-status hub
 *    (`feedStatus`) and the existing health probes (`diagnostics`), never
 *    from a new endpoint. The relay counts as down only when the hub
 *    says so (offline / reconnecting with no fresh tick) or a probe ran
 *    and failed; a relay that was never probed yet counts as up, so the
 *    app never fails over on first load before the first check.
 *
 * The composite (`createCompositeMarketData`) owns the actual switch: it
 * subscribes to the toggle and to feed-status changes, recomputes the
 * mode, and gates routing/search/interest on it. This module only holds
 * the persisted toggle and the mode computation, so both stay unit-
 * testable without a network.
 */
import { safeStorage } from "../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefWithLegacy,
  writeSyncedPref,
} from "../lib/syncedPrefs.ts";
import { diagnostics } from "./diagnostics.ts";
import { feedStatus } from "./feeds/status.ts";

export type FeedMode = "relay" | "backup";

export const BACKUP_STORAGE_KEY = "tvBackupServers";

/** Provider ids that only ever serve while Backup servers are active. */
export const BACKUP_PROVIDER_IDS: readonly string[] = ["deriv"];

const listeners = new Set<() => void>();

function readStored(): boolean {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  const value = readSyncedPrefWithLegacy("backupServers", BACKUP_STORAGE_KEY);
  return value === "true" || value === "1";
}

let enabled = readStored();

// A cloud restore on a fresh browser lands after this module first read
// the toggle — pick it up when the prefs blob changes.
if (typeof window !== "undefined") {
  const refresh = () => {
    const next = readStored();
    if (next === enabled) return;
    enabled = next;
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch (err) {
        console.error("[backup] listener threw", err);
      }
    }
  };
  window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
  window.addEventListener("storage", refresh);
}

/** Backup servers on/off, as the user last left it (default off). */
export function isBackupEnabled(): boolean {
  return enabled;
}

export function setBackupEnabled(value: boolean): void {
  if (enabled === value) return;
  enabled = value;
  try {
    safeStorage.setItem(BACKUP_STORAGE_KEY, value ? "1" : "0");
  } catch {
    // Storage may be blocked (private mode, iframe); the in-memory
    // value still applies for this session.
  }
  writeSyncedPref("backupServers", value ? "true" : "false");
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch (err) {
      console.error("[backup] listener threw", err);
    }
  }
}

export function subscribeBackupEnabled(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * Whether the TV relay is down right now, from the existing health
 * signals. A live stream owns its Online state: a failed probe never
 * hides a feed that is still ticking. A feed that never reported and
 * was never probed is not down — it is unknown, and unknown stays on
 * the relay.
 */
export function isRelayDown(): boolean {
  const status = feedStatus.get("tvrelay");
  const lastTickAt = status.lastTickAt ?? 0;
  const hasFreshTick = lastTickAt > 0 && Date.now() - lastTickAt < 30_000;
  if (status.state === "online" && hasFreshTick) return false;
  if (status.state === "offline") return true;
  if (status.state === "reconnecting" && !hasFreshTick) return true;
  const probe = diagnostics.snapshot().providers["tvrelay"];
  if (probe && probe.lastProbeOk === false && !hasFreshTick) return true;
  return false;
}

/** The feed serving prices right now: relay, unless backups are on and the relay is down. */
export function getFeedMode(): FeedMode {
  return enabled && isRelayDown() ? "backup" : "relay";
}

/** Test seam: reset the module to its stored value. */
export function resetBackupStateForTests(): void {
  enabled = readStored();
}
