/**
 * Per-source feed status, shared by every TradeX-style feed provider and the
 * connection-status strip.
 *
 * States mirror what Prtha asked the strip to show — Online / Offline /
 * Reconnecting / Disconnected — plus the two transient states a provider
 * passes through on its way there. A provider reports its own state; nothing
 * here invents one. A source that has never been contacted reads
 * "disconnected", never green.
 *
 * Kept at module scope (like the adapter registry): the terminal runs one
 * adapter at a time, and the strip, the composite and the providers all need
 * the same picture without threading a store through every call site.
 */

export type FeedState = "idle" | "connecting" | "online" | "reconnecting" | "offline" | "disconnected";

/** The strip's words for each state. */
export const FEED_STATE_LABEL: Record<FeedState, string> = {
  idle: "Disconnected",
  connecting: "Connecting",
  online: "Online",
  reconnecting: "Reconnecting",
  offline: "Offline",
  disconnected: "Disconnected",
};

export interface FeedStatus {
  state: FeedState;
  /** Human-readable detail: symbol count, last error, last tick age. */
  msg: string;
  updatedAt: number;
  lastTickAt?: number;
}

export type FeedStatusListener = (id: string, status: FeedStatus) => void;

const INITIAL: FeedStatus = { state: "idle", msg: "not contacted yet", updatedAt: 0 };

export class FeedStatusHub {
  private statuses = new Map<string, FeedStatus>();
  private listeners = new Set<FeedStatusListener>();
  private version = 0;
  private snapshotCache: Record<string, FeedStatus> | null = null;
  private snapshotVersion = -1;

  report(id: string, state: FeedState, msg: string): void {
    const prev = this.statuses.get(id);
    const next: FeedStatus = {
      state,
      msg,
      updatedAt: Date.now(),
      lastTickAt: state === "online" ? Date.now() : prev?.lastTickAt,
    };
    // A tick refreshes lastTickAt without changing the state or message.
    if (state === "online" && prev?.state === "online" && prev.msg === msg) {
      next.lastTickAt = Date.now();
    }
    this.statuses.set(id, next);
    this.version++;
    for (const fn of [...this.listeners]) {
      try {
        fn(id, next);
      } catch (err) {
        console.error("[feeds] status listener threw", err);
      }
    }
  }

  /** A provider's first tick: marks it online with the freshest timestamp. */
  tick(id: string, msg?: string): void {
    const prev = this.statuses.get(id);
    if (prev?.state !== "online") {
      this.report(id, "online", msg ?? prev?.msg ?? "streaming");
      return;
    }
    // Already online: refresh the timestamp silently. Notifying listeners
    // on every tick would re-render the status strip several times a second.
    this.statuses.set(id, { ...prev, lastTickAt: Date.now(), updatedAt: Date.now() });
  }

  get(id: string): FeedStatus {
    return this.statuses.get(id) ?? INITIAL;
  }

  snapshot(): Record<string, FeedStatus> {
    return Object.fromEntries(this.statuses);
  }

  /**
   * Referentially stable snapshot for `useSyncExternalStore`: the same
   * object until a report lands, so the strip never re-renders per tick.
   */
  getSnapshot(): Record<string, FeedStatus> {
    if (!this.snapshotCache || this.snapshotVersion !== this.version) {
      this.snapshotCache = Object.fromEntries(this.statuses);
      this.snapshotVersion = this.version;
    }
    return this.snapshotCache;
  }

  subscribe(fn: FeedStatusListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** Test seam. */
  reset(): void {
    this.statuses.clear();
    this.version++;
  }
}

/** The shared hub every feed provider reports to. */
export const feedStatus = new FeedStatusHub();

/** Report a state change for one source. Providers import this directly. */
export function reportFeedStatus(id: string, state: FeedState, msg: string): void {
  feedStatus.report(id, state, msg);
}
