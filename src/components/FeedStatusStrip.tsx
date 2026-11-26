/* eslint-disable react-refresh/only-export-components */
import { useSyncExternalStore } from "react";
import { cn } from "../lib/utils.ts";
import { FEED_MANIFESTS } from "../market/feeds/manifest.ts";
import { feedStatus, FEED_STATE_LABEL, type FeedState, type FeedStatus } from "../market/feeds/status.ts";

/**
 * The connection-status strip: one light per feed source (TradeX's hub shows
 * the same 3-letter codes), driven by the real feed state — never hardcoded
 * green dots. A source that has never been contacted reads Disconnected.
 *
 * Clicking a source opens Symbol Search filtered to it; the source serving
 * the current symbol is highlighted.
 */

const DOT: Record<FeedState, string> = {
  idle: "bg-[#636363]",
  connecting: "bg-[#ff9800] animate-pulse",
  online: "bg-[#089981]",
  reconnecting: "bg-[#ff9800] animate-pulse",
  offline: "bg-[#f23645]",
  disconnected: "bg-[#636363]",
};

/** Live feed statuses, re-rendered only when a state actually changes. */
export function useFeedStatus(): Record<string, FeedStatus> {
  return useSyncExternalStore(
    (onChange) => feedStatus.subscribe(() => onChange()),
    () => feedStatus.getSnapshot(),
    () => feedStatus.getSnapshot(),
  );
}

export function FeedStatusStrip({
  currentSource,
  onSourceClick,
}: {
  /** Provider id serving the current symbol (highlighted), if any. */
  currentSource?: string | null;
  /** Click a source → open Symbol Search filtered to it. */
  onSourceClick?: (source: string) => void;
}) {
  const statuses = useFeedStatus();
  return (
    <div
      data-testid="feed-status-strip"
      className="flex h-[26px] shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-background px-2"
      role="status"
      aria-label="Market data source status"
    >
      {FEED_MANIFESTS.map((m) => {
        const s = statuses[m.id] ?? { state: "idle" as FeedState, msg: "not contacted yet", updatedAt: 0 };
        const label = FEED_STATE_LABEL[s.state];
        const active = currentSource === m.id;
        const age = s.lastTickAt ? ` · last tick ${new Date(s.lastTickAt).toLocaleTimeString()}` : "";
        return (
          <button
            key={m.id}
            type="button"
            data-testid={`feed-status-${m.id}`}
            data-feed={m.id}
            data-state={s.state}
            title={`${m.name} — ${label}${s.msg ? ` · ${s.msg}` : ""}${age}`}
            onClick={() => onSourceClick?.(m.id)}
            className={cn(
              "flex h-[20px] shrink-0 items-center gap-1.5 rounded px-1.5 text-[11px] leading-none transition-colors hover:bg-secondary",
              active ? "bg-secondary font-semibold text-foreground ring-1 ring-border" : "text-muted-foreground",
            )}
          >
            <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", DOT[s.state])} />
            <span>{m.short}</span>
            <span className="text-[10px]">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
