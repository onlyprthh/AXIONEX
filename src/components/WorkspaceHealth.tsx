import { memo, useCallback, useSyncExternalStore } from "react";
import { useMarketClosure } from "../hooks/useMarketClosure.ts";
import { feedStatus } from "../market/feeds/status.ts";
import { classifyQuote, formatQuoteAge, type QuoteHealth } from "../lib/workspace-health.ts";

const labels: Record<QuoteHealth, string> = {
  replay: "Replay",
  offline: "Offline",
  closed: "Market closed",
  reconnecting: "Reconnecting",
  waiting: "Awaiting quote",
  cached: "Snapshot / polling",
  delayed: "Delayed quote",
  recent: "Recent quote",
  aging: "No recent quote",
};

export const WorkspaceHealth = memo(function WorkspaceHealth({ symbol, provider, category, timestamp, delayed, replay }: {
  symbol: string; provider: string | null; category?: string; timestamp?: number; delayed?: boolean; replay: boolean;
}) {
  const { closure, now, online, age } = useMarketClosure(symbol, provider, category, timestamp);
  const subscribe = useCallback((notify: () => void) => feedStatus.subscribe(id => { if (id === provider) notify(); }), [provider]);
  const read = useCallback(() => provider ? feedStatus.get(provider).state : undefined, [provider]);
  const feedState = useSyncExternalStore(subscribe, read);
  const state = classifyQuote({ replay, networkOnline: online, feedState, closed: !!closure, timestamp, delayed, now });
  const detail = state === "closed" ? closure : formatQuoteAge(age);
  // Status light only — just the dot, no text label. The full detail
  // (provider, state label, age) survives in the title tooltip.
  return <span className="nexus-quote-health" data-health={state}
    title={replay ? "Historical replay" : [provider ?? "Source pending", labels[state], detail].filter(Boolean).join(" · ")}>
    <i aria-hidden="true" />
  </span>;
});
