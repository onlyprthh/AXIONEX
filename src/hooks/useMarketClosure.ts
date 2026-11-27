import { useEffect, useMemo, useState } from "react";
import { diagnostics } from "../market/diagnostics.ts";
import { useSymbolSessions } from "../market/hooks.ts";
import { quoteAgeMs, resolveMarketClosure, scheduledClosure } from "../lib/workspace-health.ts";

export function useMarketClosure(symbol: string, provider: string | null, category: string | undefined, timestamp?: number) {
  const [now, setNow] = useState(Date.now);
  const [online, setOnline] = useState(() => navigator.onLine);
  const sessions = useSymbolSessions(symbol);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const refresh = () => { tick(); setOnline(navigator.onLine); };
    const timer = window.setInterval(tick, 1000);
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

  const minute = Math.floor(now / 60_000);
  const schedule = useMemo(() => scheduledClosure(sessions, category, minute * 60_000), [sessions, category, minute]);
  const notice = diagnostics.getMarketClosed(symbol, provider, now);
  const age = quoteAgeMs(timestamp, now);
  // Fresh ticks outweigh a generic calendar estimate. An explicit notice
  // from the serving provider is cleared by that provider's next tick.
  const closure = resolveMarketClosure(notice, schedule, age);
  return { closure, now, online, age };
}
