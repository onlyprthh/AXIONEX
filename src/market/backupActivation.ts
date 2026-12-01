/**
 * The staged backup switch-on (1 Dec 2026, Prtha's order): when the user
 * flips to Backup servers, the switch is not an instant silent flip — the
 * monitor shows "Turning on the backup servers…" and then brings the
 * backup providers up ONE BY ONE, in failover order, checking each one's
 * connection as it loads, so the user can see every provider come online
 * (connecting → connected / failed) and know when backup is live.
 *
 * Each check is the provider's own lightweight `latencyProbe` when it
 * has one (the same check the health prober uses for its lightweight
 * pass), falling back to the full `selftest` — the staged switch-on is
 * a connect check, not the periodic health probe, so it should not pay
 * for a full symbol-list fetch the way the health probe does. A failed
 * check is reported honestly for that provider — never faked as
 * connected, never silently fallen back to the relay: the phase ends
 * "partial" and the failed providers stay listed. The TV relay is
 * already disconnected by the time this runs (the composite flips the
 * feed first), so the either/or rule holds through the whole sequence.
 *
 * This is a display ceremony, not the routing: providers start serving
 * as soon as the composite subscribes them (applyInterest runs on the
 * flip, before the first check resolves), so prices flow while the
 * sequence is still showing progress. If the user flips back mid-way the
 * run aborts (generation guard) and the state resets to "off".
 */
import type { MarketProvider } from "./types.ts";
import { HEALTH_PROBE_TIMEOUT_MS } from "./feeds/health.ts";

export type BackupProviderCheckState = "pending" | "checking" | "ok" | "failed";

export interface BackupProviderCheck {
  id: string;
  state: BackupProviderCheckState;
  msg?: string;
}

export type BackupActivationPhase = "off" | "activating" | "active" | "partial";

export interface BackupActivationState {
  phase: BackupActivationPhase;
  /** One entry per backup provider, in the order they were checked. */
  providers: BackupProviderCheck[];
  startedAt: number;
  finishedAt?: number;
}

const OFF: BackupActivationState = { phase: "off", providers: [], startedAt: 0 };

let state: BackupActivationState = OFF;
let generation = 0;
const listeners = new Set<() => void>();

export function getBackupActivation(): BackupActivationState {
  return state;
}

export function subscribeBackupActivation(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function setState(next: BackupActivationState): void {
  state = next;
  for (const fn of listeners) {
    try {
      fn();
    } catch (err) {
      console.error("[market] backup activation listener threw", err);
    }
  }
}

/** Reset the activation state (flipping back to the relay, or tests). */
export function resetBackupActivation(): void {
  generation += 1;
  setState(OFF);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    }),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`check timed out after ${ms / 1000}s`)), ms);
    }),
  ]);
}

/**
 * Start the staged switch-on for the given backup providers, in order.
 * Callers must have already flipped the feed to backup (so the relay is
 * disconnected) — this only runs the per-provider checks and reports
 * progress. Safe to call again: a newer run aborts the older one.
 */
export function runBackupActivation(providers: readonly MarketProvider[]): void {
  const gen = (generation += 1);
  const startedAt = Date.now();
  setState({ phase: "activating", providers: providers.map((p) => ({ id: p.id, state: "pending" })), startedAt });
  void (async () => {
    for (let i = 0; i < providers.length; i += 1) {
      if (gen !== generation) return;
      const p = providers[i];
      if (!p) continue;
      setState({
        ...state,
        providers: state.providers.map((c, j) => (j === i ? { ...c, state: "checking" } : c)),
      });
      let check: BackupProviderCheck;
      try {
        // Connect check, mirroring the health prober's lightweight pass
        // (health.ts): prefer the cheap latencyProbe when the provider
        // has one; the full selftest stays the periodic health probe.
        const probe = p.latencyProbe ?? p.selftest;
        if (!probe) throw new Error("no health check available");
        const result = await withTimeout(probe.call(p), HEALTH_PROBE_TIMEOUT_MS);
        check = result.ok ? { id: p.id, state: "ok" } : { id: p.id, state: "failed", msg: result.msg || "check failed" };
      } catch (err) {
        check = { id: p.id, state: "failed", msg: err instanceof Error ? err.message : "check failed" };
      }
      if (gen !== generation) return;
      setState({
        ...state,
        providers: state.providers.map((c, j) => (j === i ? check : c)),
      });
    }
    if (gen !== generation) return;
    const failed = state.providers.filter((c) => c.state === "failed");
    setState({ ...state, phase: failed.length === 0 ? "active" : "partial", finishedAt: Date.now() });
  })();
}
