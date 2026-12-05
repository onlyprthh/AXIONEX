import { useEffect, useState, useSyncExternalStore } from "react";
import { FeedStatusStrip } from "../../components/FeedStatusStrip.tsx";
import { countdownText } from "../../lib/chart-plugins/countdown-label.ts";
import { getBarCountdown, subscribeBarCountdown } from "../../lib/bar-countdown.ts";
import { useNextSessionNote } from "../../hooks/useNextSessionNote.ts";

/**
 * The top row's live cluster — everything the removed bottom status bar
 * carried, moved up here (owner order, 6 Dec 2026), plus the live signals
 * the bottom bar never had: the next session and the bar-close countdown.
 * The UTC clock and the feed latency live in the bottom-right corner
 * pill instead (BottomRightCluster) — NOT here. Small and quiet: 12px
 * muted tabular text, no flashing, no new colours outside the token system.
 *
 * - Feed: the serving provider + Live/Awaiting quote, and the TVR source
 *   dropdown (hosted) that switches the feed — same behaviour as the old
 *   status bar's strip.
 * - Session note: the next session opening for the current symbol, from
 *   the same session math as the breaks (useNextSessionNote).
 * - Countdown: the active pane's bar-close countdown, published by the
 *   chart's own pill computation (bar-countdown store) — the two can
 *   never disagree. Hidden while the countdown is off or the market
 *   is closed.
 * - Sync: the cloud chip (hosted, clickable → Sync Diagnostics) or the
 *   sync label (dev, same click).
 * No theme toggle lives here (owner order, 6 Dec 2026 — removed entirely
 * from the top row; the app stays dark, theme is still switchable from
 * Settings and Super Search).
 */
export function TopStatusCluster({
  hosted,
  provider,
  quoteTimestamp,
  symbol,
  category,
  syncState,
  syncLabel,
  syncDetail,
  onFeedSourceClick,
}: {
  hosted: boolean;
  provider: string | null;
  quoteTimestamp?: number;
  symbol: string;
  category?: string;
  syncState: string;
  syncLabel: string;
  syncDetail: string;
  onFeedSourceClick: (source: string) => void;
}) {
  // The ticking "now" for the session note — state, not Date.now() in
  // render (the purity rule forbids impure calls there). The note only
  // changes per minute; the 1s tick keeps it fresh.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const sessionNote = useNextSessionNote(symbol, category, nowMs);
  const countdown = useSyncExternalStore(subscribeBarCountdown, getBarCountdown, getBarCountdown);
  return (
    <div className="flex shrink-0 items-center gap-3 border-l border-[var(--border-hairline)] px-3 text-[12px] tabular-nums text-[var(--text-muted)]">
      {provider && (
        <span className="hidden items-center gap-1.5 sm:flex">
          <span className="ax-live-dot inline-block h-[7px] w-[7px] rounded-full bg-[var(--feed-online)]" />
          {provider} · {quoteTimestamp ? "Live" : "Awaiting quote"}
        </span>
      )}
      {sessionNote && (
        <span className="hidden lg:flex" title={sessionNote.title}>
          {sessionNote.label}
        </span>
      )}
      {countdown && (
        <span className="hidden md:flex" title={`${countdown.timeframe} candle closes in ${countdownText(countdown.seconds)}`}>
          {countdown.timeframe} {countdownText(countdown.seconds)}
        </span>
      )}
      {hosted ? (
        <>
          <div className="nexus-command-feeds"><FeedStatusStrip compact currentSource={provider} onSourceClick={onFeedSourceClick} /></div>
          <button type="button" className="nexus-sync-chip" title={syncDetail} onClick={() => window.dispatchEvent(new Event("nexus-open-sync"))}><i data-state={syncState} />{syncLabel}</button>
        </>
      ) : (
        <button type="button" className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]" title={syncDetail} onClick={() => window.dispatchEvent(new Event("nexus-open-sync"))}>{syncLabel}</button>
      )}
    </div>
  );
}
