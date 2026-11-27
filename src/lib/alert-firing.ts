// Cross-tab price-alert firing coordination (Issue #19, G2).
//
// Every open tab runs its own usePriceAlerts subscription with its own
// firing set, so without coordination two tabs sound the same crossing,
// both save enabled:false with trigger_count+1 from the same base
// revision, and the user hears the alarm twice.
//
// Coordination is a lightweight claim, not leader election: the tab that
// sees a crossing writes a localStorage claim (tab id + timestamp) for
// that alert, waits one short beat, and fires only if its claim is still
// the stored one. A competing tab's later write wins the read-back, so
// exactly one tab fires; a crashed tab's claim expires via CLAIM_TTL_MS.
// The firing tab also broadcasts the outcome, so the other tabs add the
// alert to their firing set immediately and refresh their UI from the
// shared collection row (G3's storage refresh carries the same update).
//
// BroadcastChannel is best-effort: when it is unavailable (older
// browsers, some test environments) the localStorage claim alone still
// guarantees a single firing, and the UI refresh still arrives via the
// storage event the firing tab's save produces.

export const ALERT_FIRE_CHANNEL = "nexus-price-alerts";
export const ALERT_FIRE_CLAIM_TTL_MS = 30_000;
const CLAIM_BEAT_MS = 60;

export interface AlertFiredMessage {
  type: "fired";
  alertId: string;
  tabId: string;
  symbol: string;
  detail: string;
  at: string;
}

function claimKey(alertId: string): string {
  return "nexus:alert-fire-claim:" + alertId;
}

interface FiringClaim {
  tabId: string;
  at: number;
}

function readClaim(alertId: string): FiringClaim | null {
  try {
    const raw = window.localStorage.getItem(claimKey(alertId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && typeof (parsed as FiringClaim).tabId === "string"
      && typeof (parsed as FiringClaim).at === "number") return parsed as FiringClaim;
    return null;
  } catch {
    return null;
  }
}

/**
 * Claim the right to fire one alert crossing for this tab. Writes the
 * claim, waits one beat, and resolves true only when this tab's claim is
 * still the stored one. Resolves true immediately when localStorage is
 * unavailable (single-tab assumption — nothing else can coordinate).
 */
export function claimAlertFiring(alertId: string, tabId: string): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(true);
  try {
    window.localStorage.setItem(claimKey(alertId), JSON.stringify({ tabId, at: Date.now() } satisfies FiringClaim));
  } catch {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    window.setTimeout(() => {
      const claim = readClaim(alertId);
      // A missing claim means another tab already consumed it; a stale
      // claim means the claiming tab died before firing — either way this
      // tab does not fire on this beat.
      resolve(claim !== null && claim.tabId === tabId && Date.now() - claim.at < ALERT_FIRE_CLAIM_TTL_MS);
    }, CLAIM_BEAT_MS);
  });
}

/** Release a claim (best effort — stale claims expire on their own). */
export function releaseAlertFiring(alertId: string): void {
  try {
    window.localStorage.removeItem(claimKey(alertId));
  } catch {
    // The claim expires on its own; a full store must not break firing.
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
    // The claim alone still guarantees a single firing.
  }
}

/** Listen for firings from other tabs. No-op when BroadcastChannel is unavailable. */
export function subscribeAlertFired(handler: (message: AlertFiredMessage) => void): () => void {
  const ch = getChannel();
  if (!ch) return () => undefined;
  const onMessage = (event: MessageEvent) => {
    const data: unknown = event.data;
    if (data && typeof data === "object" && (data as AlertFiredMessage).type === "fired"
      && typeof (data as AlertFiredMessage).alertId === "string") handler(data as AlertFiredMessage);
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
