import { lazy, Suspense, useEffect, useState } from "react";
import { createDemoAdapter } from "./adapter/demo.ts";
import { createLiveAdapter } from "./adapter/live.ts";
import { OpenChartsProvider } from "./adapter/provider.tsx";
import type { OpenChartsAdapter } from "./adapter/types.ts";
import { isDemoMode } from "./market/config.ts";
import { Terminal } from "./terminal/Terminal.tsx";
import { TerminalProvider } from "./terminal/context.tsx";
import { useTerminal } from "./terminal/use-terminal.ts";
import { TradingPage } from "./pages/TradingPage.tsx";
import { StartupScreen } from "./owner/StartupScreen.tsx";

/**
 * The hosted app's root.
 *
 * Deliberately what an integrator would write: install an adapter, render the
 * terminal. Everything else — query cache, market-data stream, notifications,
 * error boundary — comes from `<OpenChartsProvider>`.
 *
 * The adapter follows `VITE_DATA_PROVIDERS` (see .env.example): live data from
 * Yahoo / Binance / TradingView-API by default, or `demo` for the bundled
 * offline history.
 */

const OwnerAccess = lazy(() => import("./owner/OwnerAccess.tsx").then((m) => ({ default: m.OwnerAccess })));

function createAdapter(): OpenChartsAdapter {
  return isDemoMode() ? createDemoAdapter() : createLiveAdapter();
}

// Mount the actual chart under the startup overlay so history can load in parallel.
// If a feed is unavailable, release the overlay and let the chart show its real status.
function HostedChartStartup() {
  const { candles } = useTerminal();
  const hasHistory = !!candles?.length;
  const [minimumElapsed, setMinimumElapsed] = useState(false);
  const [deadlineReached, setDeadlineReached] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const minimum = window.setTimeout(() => setMinimumElapsed(true), 750);
    const deadline = window.setTimeout(() => setDeadlineReached(true), 8500);
    return () => { window.clearTimeout(minimum); window.clearTimeout(deadline); };
  }, []);
  useEffect(() => {
    if (leaving || hidden || !minimumElapsed || (!hasHistory && !deadlineReached)) return;
    const frame = window.requestAnimationFrame(() => setLeaving(true));
    return () => window.cancelAnimationFrame(frame);
  }, [minimumElapsed, hasHistory, deadlineReached, leaving, hidden]);
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setHidden(true), 400);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  return <>
    <div style={{ width: "100%", height: "100%" }} inert={!hidden} aria-busy={!hidden}><TradingPage hosted /></div>
    {!hidden && <StartupScreen phase={hasHistory ? "Opening workspace…" : "Preparing market data…"} leaving={leaving} />}
  </>;
}

function Workstation() {
  const [adapter] = useState<OpenChartsAdapter>(createAdapter);
  return (
    <OpenChartsProvider adapter={adapter} className={import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" ? "nexus-hosted" : undefined} fallback={<StartupScreen phase="Connecting to market data…" />}>
      {import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" ? <TerminalProvider><HostedChartStartup /></TerminalProvider> : <Terminal />}
    </OpenChartsProvider>
  );
}


export function Root() {
  if (import.meta.env.VITE_NEXUS_OWNER_ACCESS !== "1") return <Workstation />;
  return (
    <Suspense fallback={<StartupScreen phase="Checking workstation access…" />}>
      <OwnerAccess><Workstation /></OwnerAccess>
    </Suspense>
  );
}
