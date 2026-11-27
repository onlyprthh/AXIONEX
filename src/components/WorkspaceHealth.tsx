import { useEffect, useState } from "react";
import { feedStatus } from "../market/feeds/status.ts";
import { classifyQuote, formatQuoteAge, quoteAgeMs, type QuoteHealth } from "../lib/workspace-health.ts";
const labels: Record<QuoteHealth, string> = {
  replay: "Replay", offline: "Offline", waiting: "Awaiting quote", cached: "Cached feed",
  delayed: "Delayed quote", recent: "Recent quote", aging: "No recent quote",
};
/** Update the diagnostics at human reading speed, not on every incoming tick. */
export function WorkspaceHealth({ provider, timestamp, delayed, replay }: {
  provider: string | null; timestamp?: number; delayed?: boolean; replay: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const refresh = () => { setNow(Date.now()); setOnline(navigator.onLine); };
    const timer = window.setInterval(refresh, 1000);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const source = provider ? feedStatus.get(provider) : undefined;
  const state = classifyQuote({ replay, networkOnline: online, feedState: source?.state, timestamp, delayed, now });
  const age = formatQuoteAge(quoteAgeMs(timestamp, now));
  return <span className="nexus-quote-health" data-health={state} title={replay ? "Historical replay; not a live quote" : [provider ?? "Source pending", labels[state], age].join(" · ")}>
    <i aria-hidden="true" />{labels[state]}
  </span>;
}
