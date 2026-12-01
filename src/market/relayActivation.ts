/**
 * The staged TV Relay switch-on (1 Dec 2026, Prtha's order: switching
 * back to TV must check the connection exactly like switching to backup
 * servers does). When the user flips to TradingView, the switch is not
 * an instant silent flip — the monitor shows "Turning on the TV Relay…"
 * and then checks the relay step by step, in order, so the user can see
 * the connection come up (checking → connected / failed) and know when
 * the relay is live:
 *
 *   1. Relay reachable — the relay's own lightweight probe (/health).
 *   2. Quote for the current symbol — /quotes returns a usable last
 *      price for the symbol on the chart (FX:EURUSD when no symbol is
 *      in view yet).
 *   3. Live stream — a first live tick actually arrives from the relay
 *      stream (not just a reachable server).
 *
 * Each failed step is reported honestly — never faked as connected. The
 * phase ends "partial" and the failed steps stay listed. This is a
 * display ceremony, not the routing: the composite flips the feed first
 * (either/or — the backup providers are already disconnected by the
 * time this runs), the relay subscribes and prices flow while the
 * sequence is still showing progress, exactly like the backup side
 * (see src/market/backupActivation.ts). If the user flips away mid-way
 * the run aborts (generation guard) and the state resets to "off".
 */
import type { MarketProvider } from "./types.ts";
import { HEALTH_PROBE_TIMEOUT_MS } from "./feeds/health.ts";

/** The symbol the quote check falls back to when none is in view yet. */
export const RELAY_ACTIVATION_FALLBACK_SYMBOL = "FX:EURUSD";

export type RelayCheckState = "pending" | "checking" | "ok" | "failed";

export interface RelayCheck {
  id: string;
  label: string;
  state: RelayCheckState;
  msg?: string;
}

export type RelayActivationPhase = "off" | "activating" | "active" | "partial";

export interface RelayActivationState {
  phase: RelayActivationPhase;
  /** One entry per check, in the order they run. */
  checks: RelayCheck[];
  /** The symbol the quote check ran for. */
  symbol: string;
  startedAt: number;
  finishedAt?: number;
}

const OFF: RelayActivationState = { phase: "off", checks: [], symbol: RELAY_ACTIVATION_FALLBACK_SYMBOL, startedAt: 0 };

let state: RelayActivationState = OFF;
let generation = 0;
const listeners = new Set<() => void>();

export function getRelayActivation(): RelayActivationState {
  return state;
}

export function subscribeRelayActivation(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function setState(next: RelayActivationState): void {
  state = next;
  for (const fn of listeners) {
    try {
      fn();
    } catch (err) {
      console.error("[market] relay activation listener threw", err);
    }
  }
}

/** Reset the activation state (flipping to backup, or tests). */
export function resetRelayActivation(): void {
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

export interface RelayActivationOptions {
  /** How long to wait for the first live tick (default: the 10 s probe timeout). */
  streamTimeoutMs?: number;
  /** How often to re-check for the first live tick (default: 250 ms). */
  pollMs?: number;
}

/**
 * Start the staged switch-on for the TV Relay. Callers must have already
 * flipped the feed to the relay (so the backup providers are
 * disconnected) — this only runs the checks and reports progress. The
 * relay subscribes when the composite applies interest, so the stream
 * check waits on a tick that can only arrive after the flip. Safe to
 * call again: a newer run aborts the older one. A missing relay provider
 * (relay not configured) leaves the state "off" — nothing to check.
 */
export function runRelayActivation(
  relay: MarketProvider | undefined,
  symbol: string | undefined,
  hasFreshTick: () => boolean,
  opts: RelayActivationOptions = {},
): void {
  const gen = (generation += 1);
  if (!relay) {
    setState(OFF);
    return;
  }
  const quoteSymbol = symbol || RELAY_ACTIVATION_FALLBACK_SYMBOL;
  const streamTimeoutMs = opts.streamTimeoutMs ?? HEALTH_PROBE_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? 250;
  const startedAt = Date.now();
  const steps: Array<{ id: string; label: string }> = [
    { id: "health", label: "Relay reachable" },
    { id: "quote", label: `Quote for ${quoteSymbol}` },
    { id: "stream", label: "Live stream" },
  ];
  setState({ phase: "activating", checks: steps.map((s) => ({ ...s, state: "pending" })), symbol: quoteSymbol, startedAt });
  void (async () => {
    for (let i = 0; i < steps.length; i += 1) {
      if (gen !== generation) return;
      const step = steps[i];
      if (!step) continue;
      setState({
        ...state,
        checks: state.checks.map((c, j) => (j === i ? { ...c, state: "checking" } : c)),
      });
      let check: RelayCheck;
      try {
        if (step.id === "health") {
          // The relay's own lightweight probe is /health only; a relay
          // without one falls back to its selftest (/health + /quotes).
          const probe = relay.latencyProbe ?? relay.selftest;
          if (!probe) throw new Error("no health check available");
          const result = await withTimeout(probe.call(relay), HEALTH_PROBE_TIMEOUT_MS);
          check = result.ok ? { ...step, state: "ok" } : { ...step, state: "failed", msg: result.msg || "check failed" };
        } else if (step.id === "quote") {
          const stats = await withTimeout(relay.getStats(quoteSymbol), HEALTH_PROBE_TIMEOUT_MS);
          check =
            stats && Number.isFinite(stats.last) && stats.last > 0
              ? { ...step, state: "ok" }
              : { ...step, state: "failed", msg: `relay returned no usable quote for ${quoteSymbol}` };
        } else {
          // The live stream: wait for a tick the composite actually
          // accepted from the relay (not just a reachable server).
          const deadline = Date.now() + streamTimeoutMs;
          let live = false;
          while (gen === generation) {
            let fresh = false;
            try {
              fresh = hasFreshTick();
            } catch {
              fresh = false;
            }
            if (fresh) {
              live = true;
              break;
            }
            if (Date.now() >= deadline) break;
            await new Promise((r) => setTimeout(r, pollMs));
          }
          if (gen !== generation) return;
          check = live
            ? { ...step, state: "ok" }
            : { ...step, state: "failed", msg: `no live tick within ${Math.round(streamTimeoutMs / 1000)}s` };
        }
      } catch (err) {
        check = { ...step, state: "failed", msg: err instanceof Error ? err.message : "check failed" };
      }
      if (gen !== generation) return;
      setState({
        ...state,
        checks: state.checks.map((c, j) => (j === i ? check : c)),
      });
    }
    if (gen !== generation) return;
    const failed = state.checks.filter((c) => c.state === "failed");
    setState({ ...state, phase: failed.length === 0 ? "active" : "partial", finishedAt: Date.now() });
  })();
}
