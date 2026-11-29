/** Single-flight subscription reconciliation. A new desired set supersedes
 * the pending generation; a stale watcher is stopped before another opens. */
export interface QuoteWatch {
  stop(): Promise<void>;
  closed: Promise<unknown>;
}
export function createQuoteWatchLifecycle(
  open: (symbols: string[], isCurrent: () => boolean, signal: AbortSignal) => Promise<QuoteWatch>,
  reportError: () => void,
) {
  let desired: string[] = [];
  let desiredKey = "";
  let generation = 0;
  let active: { generation: number; watch: QuoteWatch } | null = null;
  let busy = false;
  let opening: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  function schedule(delay: number) {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void reconcile(); }, delay);
  }
  async function stop(watch: QuoteWatch) {
    try { await watch.stop(); } catch { reportError(); }
  }
  async function reconcile() {
    if (busy) return;
    busy = true;
    let retry = false;
    try {
      if (active?.generation === generation) return;
      if (active) {
        const old = active;
        active = null;
        await stop(old.watch);
      }
      if (!desired.length) return;
      const current = generation, symbols = [...desired];
      const isCurrent = () => generation === current;
      const controller = new AbortController();
      opening = controller;
      try {
        const watch = await open(symbols, isCurrent, controller.signal);
        const ended = () => {
          if (active?.watch !== watch) return;
          active = null;
          // A closed watcher can still emit queued callbacks; retire its
          // generation before retrying the same symbol set.
          if (generation === current) generation++;
          if (desired.length) schedule(2000);
        };
        void watch.closed.then(ended, () => { reportError(); ended(); });
        if (!isCurrent()) { await stop(watch); return; }
        active = { generation: current, watch };
      } catch {
        // A rejected open may still have callbacks queued by the provider.
        // Retire this attempt, but never invalidate a newer desired set.
        if (generation === current) {
          generation++;
          retry = true;
          reportError();
        }
      } finally {
        if (opening === controller) opening = null;
      }
    } finally {
      busy = false;
      // An update received while open/stop was pending cannot be lost.
      if (desired.length ? active?.generation !== generation : active !== null) {
        schedule(retry ? 5000 : 150);
      }
    }
  }
  return {
    setSymbols(symbols: string[]) {
      const next = [...new Set(symbols)].sort();
      const key = JSON.stringify(next);
      if (key === desiredKey || (!next.length && !desired.length)) return;
      desired = next;
      desiredKey = key;
      generation++;
      opening?.abort();
      schedule(next.length ? 150 : 0);
    },
  };
}
