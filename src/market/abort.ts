/**
 * AbortSignal plumbing for the candle-fetch chain (Phase 6 issue 3).
 *
 * When the chart switches symbol or timeframe, the in-flight history fetch
 * for the previous instrument must stop — not just be ignored when it
 * lands. These helpers are the shared vocabulary: the composite owns the
 * "latest load wins" controller, the providers honour the signal they are
 * handed, and `raceWithSignal` is the backstop so a provider that ignores
 * its signal still cannot deliver stale bars late.
 */

/** True when `err` is an abort — a fired AbortSignal's reason. */
export function isAbortError(err: unknown): boolean {
  if (err == null || typeof err !== "object") return false;
  return (err as { name?: unknown }).name === "AbortError";
}

/** The error to reject with when `signal` fires. */
export function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === "string" && reason) return new Error(reason);
  // DOMException is available in browsers and Node 17+; fall back to a
  // plain Error carrying the AbortError name so isAbortError still
  // recognises it.
  try {
    return new DOMException("The operation was aborted", "AbortError");
  } catch {
    const err = new Error("The operation was aborted");
    err.name = "AbortError";
    return err;
  }
}

/**
 * A promise that rejects as soon as `signal` fires, even when the wrapped
 * work ignores its signal — so a cancelled fetch can never deliver stale
 * bars late. When the signal is already aborted, rejects immediately.
 * The wrapped work keeps running in the background (bounded by the
 * provider's own timeout), but its result is discarded.
 */
export function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    // The upstream promise may already be running and can still reject.
    void promise.catch(() => undefined);
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * One signal that fires when any of its inputs fires — the composite's own
 * controller plus a signal the caller passed in (e.g. React Query's, which
 * aborts a load its query no longer needs). With a single input it returns
 * that signal unchanged; with none, a signal that never fires.
 */
export function combineSignals(...signals: Array<AbortSignal | undefined>): AbortSignal {
  const live = [...new Set(signals.filter((s): s is AbortSignal => s != null))];
  if (live.length === 0) return new AbortController().signal;
  if (live.length === 1) return live[0]!;
  const fired = live.find((s) => s.aborted);
  if (fired) return fired;
  if (typeof AbortSignal.any === "function") return AbortSignal.any(live);
  const controller = new AbortController();
  const handlers = live.map(source => ({ source, abort: () => {
    controller.abort(source.reason);
    for (const handler of handlers) handler.source.removeEventListener("abort", handler.abort);
  } }));
  for (const handler of handlers) handler.source.addEventListener("abort", handler.abort, { once: true });
  return controller.signal;
}
