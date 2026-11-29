/** Warm optional chunks at the first available idle opportunity, without a
 * fixed startup delay or artificial pauses between imports. One import per
 * queue at a time; cancellation prevents subsequent speculative requests. */
export function warmPanels(loaders: Array<() => Promise<unknown>>): () => void {
  let cancelled = false;
  let cancelScheduled: (() => void) | undefined;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (connection?.saveData || connection?.effectiveType?.endsWith("2g") || navigator.onLine === false) return () => {};
  const next = (index: number) => {
    if (cancelled || index >= loaders.length) return;
    const run = () => {
      if (cancelled) return;
      void Promise.resolve().then(() => cancelled ? undefined : loaders[index]!()).catch(() => undefined).then(() => next(index + 1));
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run);
      cancelScheduled = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(run, 0);
      cancelScheduled = () => window.clearTimeout(id);
    }
  };
  next(0);
  return () => { cancelled = true; cancelScheduled?.(); };
}
