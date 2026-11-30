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

export type FeedState = "idle" | "connecting" | "online" | "cached" | "reconnecting" | "offline" | "disconnected";

/** The strip's words for each state. */
export const FEED_STATE_LABEL: Record<FeedState, string> = {
  idle: "Disconnected",
  connecting: "Connecting",
  online: "Online",
  // "Cached" is a real serving state, not a live stream: a poll-based
  // fallback (Yahoo / TradingView) that is answering requests and feeding
  // the chart, or a provider serving from its static cache. It is distinct
  // from "Online" (a live streaming connection) and from "Disconnected"
  // (not serving anything). Phase 4 issue 1: the strip used to show every
  // feed "Disconnected" while the chart had data, because the fallback
  // that was actually serving never reported here at all.
  cached: "Cached",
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
  /** Last per-feed tick notification, for the ≤1/s throttle in `tick`. */
  private lastTickNotifyAt = new Map<string, number>();

  report(id: string, state: FeedState, msg: string): void {
    const prev = this.statuses.get(id);
    // Connectivity probes must not masquerade as market ticks.
    const next: FeedStatus = {
      state,
      msg,
      updatedAt: Date.now(),
      lastTickAt: prev?.lastTickAt,
    };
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
      this.statuses.set(id, { ...(prev ?? INITIAL), lastTickAt: Date.now() });
      this.report(id, "online", msg ?? prev?.msg ?? "streaming");
      // Seed the throttle clock: the transition itself is the notification
      // for this second, so the next tick inside the same second stays
      // silent instead of notifying at once (lastTickNotifyAt starts at 0).
      this.lastTickNotifyAt.set(id, Date.now());
      return;
    }
    // Already online: refresh the timestamp, and notify listeners at most
    // once a second. The toolbar shows a "last tick HH:MM:SS" tooltip per
    // feed, and a silent update froze it while prices were ticking; but
    // notifying on every tick would re-render the strip several times a
    // second. One notification per second keeps the timestamp live without
    // the per-tick churn.
    const now = Date.now();
    this.statuses.set(id, { ...prev, lastTickAt: now, updatedAt: now });
    const lastNotified = this.lastTickNotifyAt.get(id) ?? 0;
    if (now - lastNotified >= 1000) {
      this.lastTickNotifyAt.set(id, now);
      this.version++;
      const next = this.statuses.get(id)!;
      for (const fn of [...this.listeners]) {
        try {
          fn(id, next);
        } catch (err) {
          console.error("[feeds] status listener threw", err);
        }
      }
    }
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
    this.lastTickNotifyAt.clear();
    this.version++;
  }
}

/** The shared hub every feed provider reports to. */
export const feedStatus = new FeedStatusHub();

/** Report a state change for one source. Providers import this directly. */
export function reportFeedStatus(id: string, state: FeedState, msg: string): void {
  feedStatus.report(id, state, msg);
}

/** A health probe and a market event are different observations. */
export function feedDisplayLabel(status: FeedStatus): string {
  if (status.state === "cached") {
    if (/market closed/i.test(status.msg)) return "Market closed";
    if (/REST poll|via poll|recent trades via REST/i.test(status.msg)) return "REST polling";
    return "Reachable / idle";
  }
  if (status.state === "online") return status.lastTickAt && Date.now() - status.lastTickAt < 30_000 ? "Live" : "Reachable / idle";
  if (status.state === "idle" || status.state === "disconnected") return "Idle";
  return FEED_STATE_LABEL[status.state];
}
