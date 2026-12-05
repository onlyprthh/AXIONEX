import { useEffect, useState } from "react";
import { diagnostics } from "../market/diagnostics.ts";

/**
 * The serving feed's real round-trip, from the health runner's probes
 * (see `src/market/feeds/health.ts`): every probe is a real network
 * call to the provider, and `diagnostics.probe` records its elapsed
 * milliseconds. This is the same number the infrastructure monitor
 * shows — never a fabricated or random value. Null until the first
 * probe for this provider has completed (the readout then shows "—").
 */
export interface FeedLatency {
  /** Elapsed ms of the last health probe, or null while awaiting one. */
  ms: number | null;
  /** Whether that probe succeeded. */
  ok: boolean | null;
  /** When that probe completed (local ms), or null. */
  at: number | null;
}

export function useFeedLatency(provider: string | null): FeedLatency {
  const [snapshot, setSnapshot] = useState(() => diagnostics.snapshot());
  useEffect(() => {
    const id = window.setInterval(() => setSnapshot(diagnostics.snapshot()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const m = provider ? snapshot.providers[provider] : undefined;
  return { ms: m?.lastProbeMs ?? null, ok: m?.lastProbeOk ?? null, at: m?.lastProbeAt ?? null };
}
