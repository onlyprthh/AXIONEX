// Cross-tab price-alert firing coordination (Issue #19, G2 — corrected).
//
// Exactly one tab fires a given alert occurrence. The mechanism is an
// exclusive Web Lock per alert (`nexus:alert-fire:<alertId>`), held for
// the whole fire-and-save critical section (re-read, sound, broadcast,
// save). The browser grants the lock to one tab and releases a dead
// tab's locks on close/crash, so there is no timing window and no TTL.
// A tab that loses (or waits and then finds the alert disabled) never
// sounds. BroadcastChannel remains the UI-refresh path only — it is
// best-effort and is never the correctness mechanism.
//
// Fallback (no Web Locks: Safari < 15.4, some embedded webviews): a
// localStorage lease with a 60 ms beat, re-checked immediately before
// sounding. Best-effort only — it cannot guarantee exactly-once under
// adversarial scheduling — and it is not the path any modern browser
// takes.
//
// The old 60 ms claim (`nexus:alert-fire-claim:<id>`) is gone: it was
// write → sleep → read-back, not a compare-and-swap, and it did not
// cover the whole fire+save section. Old claim keys left in a user's
// localStorage are inert (nothing reads them after this change); no
// migration is needed. The fallback uses a *new* key
// (`nexus:alert-fire-lease:<id>`) so a half-upgraded pair of tabs
// cannot confuse each other's claims.

import { getLockManager } from "./web-locks.ts";

export const ALERT_FIRE_CHANNEL = "nexus-price-alerts";
export const ALERT_FIRE_LOCK_PREFIX = "nexus:alert-fire:";
/** Lease TTL for the no-Web-Locks fallback only (modern browsers never use it). */
export const ALERT_FIRE_LEASE_TTL_MS = 30_000;
const LEASE_BEAT_MS = 60;

export interface AlertFiredMessage {
  type: "fired";
  alertId: string;
  tabId: string;
  symbol: string;
  detail: string;
  at: string;
}

export function alertFireLockName(alertId: string): string {
  return ALERT_FIRE_LOCK_PREFIX + alertId;
}

function leaseKey(alertId: string): string {
  return "nexus:alert-fire-lease:" + alertId;
}

interface FiringLease {
  tabId: string;
  token: string;
  at: number;
}

function readLease(alertId: string): FiringLease | null {
  try {
    const raw = window.localStorage.getItem(leaseKey(alertId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as FiringLease).tabId === "string" &&
      typeof (parsed as FiringLease).token === "string" &&
      typeof (parsed as FiringLease).at === "number"
    )
      return parsed as FiringLease;
    return null;
  } catch {
    return null;
  }
}

/**
 * Run `work` as the single tab that fires this alert occurrence.
 * Resolves true when this tab held the lock/lease and ran `work`,
 * false when another tab fired it (or this tab must not fire).
 * With Web Locks the lock is held for the whole `work` body; the
 * fallback lease is re-checked immediately before `work` runs and
 * released only if this tab still owns it (token-checked).
 *
 * Note: with Web Locks a second tab's request *waits* (it does not
 * resolve false) until the holder finishes — that is intended. The
 * caller must re-check `enabled` inside `work`, because the alert
 * will be disabled by the time the waiter runs.
 */
export async function withAlertFiring(
  alertId: string,
  tabId: string,
  work: () => Promise<void> | void,
): Promise<boolean> {
  if (typeof window === "undefined") {
    await work();
    return true;
  }
  const locks = getLockManager();
  if (locks) {
    return locks.request(alertFireLockName(alertId), { mode: "exclusive" }, async () => {
      await work();
      return true;
    });
  }
  // --- Fallback: no Web Locks. Best-effort lease (see header). ---
  const token =
    globalThis.crypto?.randomUUID?.() ?? "lease-" + Date.now() + "-" + Math.floor(Math.random() * 1e9);
  try {
    window.localStorage.setItem(
      leaseKey(alertId),
      JSON.stringify({ tabId, token, at: Date.now() } satisfies FiringLease),
    );
  } catch {
    await work();
    return true;
  } // single-tab assumption, as before
  const owned = await new Promise<boolean>((resolve) => {
    window.setTimeout(() => {
      const lease = readLease(alertId);
      resolve(
        lease !== null &&
          lease.tabId === tabId &&
          lease.token === token &&
          Date.now() - lease.at < ALERT_FIRE_LEASE_TTL_MS,
      );
    }, LEASE_BEAT_MS);
  });
  if (!owned) return false;
  try {
    await work();
    return true;
  } finally {
    try {
      const lease = readLease(alertId);
      if (lease?.tabId === tabId && lease?.token === token)
        window.localStorage.removeItem(leaseKey(alertId));
    } catch {
      /* the lease expires on its own */
    }
  }
}

let channel: BroadcastChannel | null = null;
function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    channel ??= new BroadcastChannel(ALERT_FIRE_CHANNEL);
    return channel;
  } catch {
    return null;
  }
}

/** Tell the other tabs this alert just fired here (they must not fire it too). */
export function broadcastAlertFired(message: Omit<AlertFiredMessage, "type">): void {
  try {
    getChannel()?.postMessage({ type: "fired", ...message } satisfies AlertFiredMessage);
  } catch {
    // The lock alone still guarantees a single firing.
  }
}

/** Listen for firings from other tabs. No-op when BroadcastChannel is unavailable. */
export function subscribeAlertFired(handler: (message: AlertFiredMessage) => void): () => void {
  const ch = getChannel();
  if (!ch) return () => undefined;
  const onMessage = (event: MessageEvent) => {
    const data: unknown = event.data;
    if (
      data &&
      typeof data === "object" &&
      (data as AlertFiredMessage).type === "fired" &&
      typeof (data as AlertFiredMessage).alertId === "string"
    )
      handler(data as AlertFiredMessage);
  };
  ch.addEventListener("message", onMessage);
  return () => ch.removeEventListener("message", onMessage);
}

/** A stable id for this tab (one per page load). */
export function newTabId(): string {
  try {
    return globalThis.crypto?.randomUUID?.() ?? "tab-" + Date.now() + "-" + Math.floor(Math.random() * 1e9);
  } catch {
    return "tab-" + Date.now() + "-" + Math.floor(Math.random() * 1e9);
  }
}
