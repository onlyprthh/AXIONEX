import { vi } from "vitest";

/**
 * Minimal exclusive Web Locks stand-in: one FIFO queue per lock name.
 * Shared by the alert-firing, supabase-sync and persistence tests.
 *
 * Caveat: the mock serialises but does not model tab death — a dead
 * tab's locks are released by the *browser*, which a unit mock cannot
 * exhibit. That guarantee is proven by the two-page Playwright test
 * (e2e/hosted.spec.ts, T3.10) and the manual close-mid-fire check.
 */
export function installLocksMock() {
  const queues = new Map<string, Promise<unknown>>();
  const locks = {
    request<T>(
      name: string,
      optionsOrCallback: unknown,
      callback?: () => Promise<T> | T,
    ): Promise<T> {
      const cb = (
        typeof optionsOrCallback === "function" ? optionsOrCallback : callback
      ) as () => Promise<T> | T;
      const prev = queues.get(name) ?? Promise.resolve();
      const run = prev.catch(() => undefined).then(() => cb());
      queues.set(name, run);
      // The finally chain is a separate promise: swallow its rejection
      // (the caller handles `run` itself) or vitest reports it unhandled.
      void run.finally(() => {
        if (queues.get(name) === run) queues.delete(name);
      }).catch(() => undefined);
      return run;
    },
  };
  vi.stubGlobal("navigator", { ...navigator, locks });
  return () => {
    vi.unstubAllGlobals();
  };
}

/** Remove any Web Locks stand-in so the caller exercises the fallback path. */
export function removeLocksMock() {
  vi.stubGlobal("navigator", { ...navigator, locks: undefined });
}
