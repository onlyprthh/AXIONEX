/**
 * Bar-close countdown store — the top row's countdown readout and the
 * chart's last-price pill must never disagree, so the pill's own
 * computation publishes here instead of the top row re-deriving it.
 *
 * ChartPanel's countdown effect writes the active pane's remaining
 * seconds (same value it draws in the pill, same server-clock math);
 * the top status cluster reads it. Null while the countdown is off,
 * the market is closed, replay is on, or no pane has published yet.
 * Only the ACTIVE pane publishes, so overview panes never fight over it.
 */
export interface BarCountdown {
  /** Seconds until the active pane's current bar closes. */
  seconds: number;
  /** Timeframe of the bar counting down, e.g. "1h". */
  timeframe: string;
}

let state: BarCountdown | null = null;
const listeners = new Set<() => void>();

export function setBarCountdown(next: BarCountdown | null): void {
  if (state?.seconds === next?.seconds && state?.timeframe === next?.timeframe) return;
  state = next;
  listeners.forEach((l) => l());
}

export function getBarCountdown(): BarCountdown | null {
  return state;
}

export function subscribeBarCountdown(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
