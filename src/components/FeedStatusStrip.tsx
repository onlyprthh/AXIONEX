import { PanelBoundary } from "./PanelBoundary.tsx";
import { warmPanels } from "../lib/warm-panels.ts";
/* eslint-disable react-refresh/only-export-components */
import { lazy, useEffect, useState } from "react";
import { Activity, ChevronDown } from "lucide-react";
import { MenuDivider, MenuItem, MenuTitle, Popover } from "../pages/chart/ui.tsx";
const MarketMonitor = lazy(() => import("./MarketMonitor.tsx").then((m) => ({ default: m.MarketMonitor })));
import { useSyncExternalStore } from "react";
import { getAdapter, hasAdapter } from "../adapter/registry.ts";
import { getConfiguredProviders } from "../market/config.ts";
import { cn } from "../lib/utils.ts";
import { FALLBACK_MANIFESTS, FEED_MANIFESTS, BACKUP_MANIFESTS } from "../market/feeds/manifest.ts";
import { getBackupActivation, subscribeBackupActivation } from "../market/backupActivation.ts";
import { getRelayActivation, subscribeRelayActivation } from "../market/relayActivation.ts";
import { feedStatus, feedDisplayLabel, type FeedState, type FeedStatus } from "../market/feeds/status.ts";

/**
 * The connection-status lights, in the top toolbar's right area (Phase 4
 * issue 1, revised — the separate strip row under the toolbar is gone).
 * One light per source, TradeX's presentation (hub.html `paintStatus`):
 * a coloured dot + the 3-letter code, the state word and message in the
 * tooltip. The dot colour is the state at a glance — green Online, blue
 * Cached, amber pulsing Connecting/Reconnecting, red Offline, grey
 * Disconnected. The word form needed ~921 px and does not fit the
 * toolbar's 622 px of empty space; dot + code needs ~360 px.
 *
 * The lights are driven by TradeX's per-feed health (see
 * src/market/feeds/health.ts): every feed's selftest is probed
 * independently of the current symbol. Every reachable provider reads
 * Cached (or Online when its probe proves a live stream); a feed that
 * is serving via poll reads Cached, never Online.
 * Clicking a source opens Symbol Search filtered to it; the source
 * serving the current symbol is highlighted.
 */

const DOT: Record<FeedState, string> = {
  idle: "bg-[var(--feed-idle)]",
  connecting: "bg-[var(--market-warn)] animate-pulse",
  online: "bg-[var(--feed-online)] ax-live-dot",
  // Cached (poll-based fallback serving data): blue — distinct from the
  // green of a live stream and the amber of a reconnect. Phase 4 issue 1.
  cached: "bg-[var(--feed-cached)]",
  reconnecting: "bg-[var(--market-warn)] animate-pulse",
  offline: "bg-[var(--market-bear)]",
  disconnected: "bg-[var(--feed-idle)]",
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
  compact = false,
  currentSource,
  onSourceClick,
}: {
  compact?: boolean;
  /** Provider id serving the current symbol (highlighted), if any. */
  currentSource?: string | null;
  /** Click a source → open Symbol Search filtered to it. */
  onSourceClick?: (source: string) => void;
}) {
  const statuses = useFeedStatus();
  const activation = useSyncExternalStore(subscribeBackupActivation, getBackupActivation, getBackupActivation);
  const relayActivation = useSyncExternalStore(subscribeRelayActivation, getRelayActivation, getRelayActivation);
  const relayFailedChecks = relayActivation.checks.filter((c) => c.state === "failed");
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [monitor, setMonitor] = useState(false);
  useEffect(()=>warmPanels([()=>import("./MarketMonitor.tsx")]),[]);
  // Start the per-feed health checks on mount (live adapter only;
  // adapters without startFeedHealth are a no-op there).
  // Stopped on unmount. The runner is idempotent, so a StrictMode
  // double-mount does not stack intervals.
  useEffect(() => {
    if (!hasAdapter()) return;
    return getAdapter().marketData.startFeedHealth?.();
  }, []);
  // The live feeds (TV relay first, then Deriv). A feed only appears here
  // when it is configured, so quarantined providers never show. While
  // Backup servers are the active feed, the backup provider appears too —
  // and only then — so the strip never shows two live feeds at once.
  const configured = new Set(getConfiguredProviders());
  const feedMode = hasAdapter() ? getAdapter().marketData.getFeedMode?.() ?? "relay" : "relay";
  const sources = [...FEED_MANIFESTS, ...FALLBACK_MANIFESTS].filter(m => configured.has(m.id));
  if (feedMode === "backup") sources.push(...BACKUP_MANIFESTS);
  function sourceButton(m: (typeof sources)[number]) {
    const s = statuses[m.id] ?? { state: "idle" as FeedState, msg: "not contacted yet", updatedAt: 0 };
    const label = feedDisplayLabel(s);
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
        onClick={() => { if (compact) setSourcesOpen(false); onSourceClick?.(m.id); }}
        className={cn(
          "flex shrink-0 items-center leading-none transition-colors hover:bg-secondary",
          compact ? "h-8 w-full gap-2 px-3 text-[13px]" : "h-[22px] gap-1.5 rounded px-1.5 text-[11px]",
          active ? "bg-secondary font-semibold text-foreground ring-1 ring-border" : "text-muted-foreground",
        )}
      >
        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", DOT[s.state])} />
        <span>{compact ? m.name : m.short}</span>
        {compact && <span className="ml-auto pl-4 text-[11px] text-muted-foreground">{label}</span>}
      </button>
    );
  }
  if (compact) {
    const current = sources.find(source => source.id === currentSource);
    return (
      <div data-testid="feed-status-strip" className="axionex-feed-menu">
        <Popover open={sourcesOpen} onClose={() => setSourcesOpen(false)} align="right" trigger={
          <button type="button" aria-label="Market data sources" aria-haspopup="menu" aria-expanded={sourcesOpen}
            title="Market data sources" onClick={() => setSourcesOpen(open => !open)}>
            <Activity size={15} /><span>{current?.short ?? "Feeds"}</span><ChevronDown size={11} />
          </button>
        }>
          <MenuTitle>Market data sources</MenuTitle>
          {feedMode === "backup" && <div className="px-3 py-1.5 text-[11px] font-medium text-amber-400">{activation.phase === "activating" ? "Turning on the backup servers…" : "Active feed: Backup servers — TV Relay disconnected"}</div>}
          {feedMode === "relay" && relayActivation.phase === "activating" && <div className="px-3 py-1.5 text-[11px] font-medium text-amber-400">Turning on the TV Relay…</div>}
          {feedMode === "relay" && relayActivation.phase === "partial" && <div className="px-3 py-1.5 text-[11px] font-medium text-amber-400">TV Relay check failed — {relayFailedChecks.map((c) => c.label).join(", ")}</div>}
          {sources.map(sourceButton)}
          <MenuDivider />
          <MenuItem icon={<Activity size={15} />} onClick={() => { setSourcesOpen(false); setMonitor(true); }}>
            Market infrastructure monitor
          </MenuItem>
        </Popover>
        {monitor && <PanelBoundary fallback={null}><MarketMonitor currentSource={currentSource} onClose={() => setMonitor(false)} /></PanelBoundary>}
      </div>
    );
  }
  return (
    <div
      data-testid="feed-status-strip"
      className="flex min-w-0 items-center gap-0.5 overflow-x-auto"
      role="status"
      aria-label="Market data source status"
    >
      <button type="button" title="Infrastructure: live traffic and cloud health" aria-label="Market infrastructure monitor" onClick={() => setMonitor(true)} className="nexus-infrastructure-button flex shrink-0 items-center gap-1 rounded p-1 text-muted-foreground hover:bg-secondary"><Activity size={14} /><span>Infrastructure</span></button>
      {feedMode === "backup" && <span title={activation.phase === "activating" ? "Turning on the backup servers — providers are coming online one by one" : "Backup servers are serving prices — the TV Relay is disconnected"} className="flex shrink-0 items-center rounded bg-amber-400/10 px-1.5 text-[11px] font-medium text-amber-400">{activation.phase === "activating" ? "Turning on backup…" : "Backup servers"}</span>}
      {feedMode === "relay" && relayActivation.phase === "activating" && <span title="Turning on the TV Relay — connection checks are running one by one" className="flex shrink-0 items-center rounded bg-amber-400/10 px-1.5 text-[11px] font-medium text-amber-400">Turning on TV Relay…</span>}
      {feedMode === "relay" && relayActivation.phase === "partial" && <span title={`TV Relay check failed — ${relayFailedChecks.map((c) => `${c.label}: ${c.msg ?? "check failed"}`).join("; ")}`} className="flex shrink-0 items-center rounded bg-amber-400/10 px-1.5 text-[11px] font-medium text-amber-400">TV Relay — check failed</span>}
      {monitor && <PanelBoundary fallback={null}><MarketMonitor currentSource={currentSource} onClose={() => setMonitor(false)} /></PanelBoundary>}
      {sources.map(sourceButton)}
    </div>
  );
}
