/**
 * Feed switch: TradingView relay OR backup servers — never both.
 * (30 Nov 2026, Prtha's order, corrected 23:18 IST.)
 *
 * The "Backup servers" toggle IS the switch, not an arming flag:
 *  - OFF → every price comes from the TV relay (TradingView).
 *  - ON  → every price comes from the backup servers (Deriv first for
 *    forex / metals / crypto).
 * Exactly one feed is live at a time. There is NO automatic failover:
 * if the chosen feed goes down, the app shows it down honestly and the
 * user flips the switch to the other feed. A failure must never silently
 * run both feeds at once, and the inactive feed must never open a
 * connection or report Online.
 *
 * The toggle persists in localStorage (`tvBackupServers`), default OFF
 * (relay-only, as before). The composite (`createCompositeMarketData`)
 * owns the actual switch: it subscribes to the toggle, recomputes the
 * mode, gates routing/search/interest/health on it, and disconnects the
 * feed that stops serving. This module only holds the persisted toggle
 * and the mode computation, so both stay unit-testable without a network.
 */
import { safeStorage } from "../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefWithLegacy,
  writeSyncedPref,
} from "../lib/syncedPrefs.ts";
import { useAuthStore } from "../services/store.tsx";
import { diagnostics } from "./diagnostics.ts";
import { feedStatus } from "./feeds/status.ts";

export type FeedMode = "relay" | "backup";

export const BACKUP_STORAGE_KEY = "tvBackupServers";

/** Provider ids that only ever serve while Backup servers are active. */
export const BACKUP_PROVIDER_IDS: readonly string[] = [
  "deriv",
  "biquote",
  "binance",
  "bybit",
  "coinbase",
  "kraken",
  "okx",
];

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
  // Sign-in changes which prefs blob readStored() reads (the signed-out
  // legacy key vs the owner's synced row), and the cloud restore that
  // follows lands without a prefs event — so re-read when the auth
  // session's user changes, or the toggle sticks to the signed-out value
  // after sign-in. Deferred past module evaluation: the auth store
  // reaches this module through the adapter, so subscribing synchronously
  // at import time would read the store binding mid-cycle.
  queueMicrotask(() => {
    let lastUserId = useAuthStore.getState().user?.id;
    useAuthStore.subscribe((state) => {
      const nextUserId = state.user?.id;
      if (nextUserId === lastUserId) return;
      lastUserId = nextUserId;
      refresh();
    });
  });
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
 *
 * Diagnostic helper only: it no longer selects the feed mode. The
 * toggle alone chooses the feed (see getFeedMode); a down relay in
 * relay mode shows as down, it never silently switches the user to
 * backup.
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

/** The feed serving prices right now: the toggle alone chooses it — backup servers on means backup, off means the TV relay. Relay health never flips it: a down relay shows as down, it never silently switches the user to the other feed. */
export function getFeedMode(): FeedMode {
  return enabled ? "backup" : "relay";
}

/** Test seam: reset the module to its stored value. */
export function resetBackupStateForTests(): void {
  enabled = readStored();
}
