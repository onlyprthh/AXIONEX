import { describe, expect, it, vi } from "vitest";
import { createTvRelayProvider } from "../market/feeds/tvRelayAdapter.ts";

const BASE = "http://localhost:8787";

/**
 * The batched /quotes request is time-bounded (fix/sweep-correctness):
 * a request that never answers used to leave every getStats waiter
 * hanging forever, so the watchlist rows sat on "—" with no error and
 * no retry. The 8 s timeout rejects the waiters instead.
 *
 * Real timers: Node's AbortSignal.timeout is not driven by fake
 * timers, so this waits out the real 8 s (one test covers both the
 * rejection and the fresh batch that follows it).
 */
describe("relay stats batch timeout", () => {
  it("rejects batched getStats waiters when /quotes never answers, then serves a fresh batch", async () => {
    // A fetch that respects its abort signal, like the real one: it
    // never resolves on its own and rejects with the signal's reason
    // when the 8 s AbortSignal.timeout fires.
    let calls = 0;
    const fetchImpl = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      calls += 1;
      if (calls === 1) {
        return new Promise<never>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) return; // never settles without a signal
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify({ "FX:EURUSD": { lp: 1.09, lp_time: Math.floor(Date.now() / 1000) } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    try {
      await expect(p.getStats("FX:EURUSD")).rejects.toThrow();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      // The timed-out batch is gone: a later call starts a fresh one.
      await expect(p.getStats("FX:EURUSD")).resolves.toMatchObject({ last: 1.09 });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      p.dispose?.();
    }
  }, 15_000);
});
