import { useCallback, useContext, useEffect, useLayoutEffect, useState } from "react";
import { createDemoAdapter } from "./adapter/demo.ts";
import { createLiveAdapter } from "./adapter/live.ts";
import { OpenChartsProvider } from "./adapter/provider.tsx";
import type { OpenChartsAdapter } from "./adapter/types.ts";
import { isDemoMode } from "./market/config.ts";
import { Terminal } from "./terminal/Terminal.tsx";
import { TerminalProvider } from "./terminal/context.tsx";
import { useTerminal } from "./terminal/use-terminal.ts";
import { TradingPage } from "./pages/TradingPage.tsx";
import { StartupStage } from "./owner/StartupScreen.tsx";
import { StartupPhaseContext } from "./owner/startup-context.ts";
import { initPaperPersistence } from "./services/paperSync.ts";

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

function createAdapter(): OpenChartsAdapter {
  return isDemoMode() ? createDemoAdapter() : createLiveAdapter();
}

// Mount the actual chart under the startup overlay so history can load in parallel.
// If a feed is unavailable, release the overlay and let the chart show its real status.
function HostedChartStartup() {
  const { candles } = useTerminal();
  const hasHistory = !!candles?.length;
  const [deadlineReached, setDeadlineReached] = useState(false);
  const [released, setReleased] = useState(false);
  useEffect(() => {
    if (released) return;
    const deadline = window.setTimeout(() => setDeadlineReached(true), 8500);
    return () => window.clearTimeout(deadline);
  }, [released]);
  useEffect(() => {
    if (released || (!hasHistory && !deadlineReached)) return;
    const frame = window.requestAnimationFrame(() => setReleased(true));
    return () => window.cancelAnimationFrame(frame);
  }, [hasHistory, deadlineReached, released]);

  return <>
    <div style={{ width: "100%", height: "100%" }} inert={!released} aria-busy={!released}><TradingPage hosted /></div>
    <StartupStage phase={released ? null : hasHistory ? "Opening workspace…" : "Preparing market data…"} />
  </>;
}

export function Workstation() {
  const [adapter] = useState<OpenChartsAdapter>(createAdapter);
  // Restore the local simulator after owner access and before the provider's
  // passive boot effect loads trading accounts.
  useLayoutEffect(initPaperPersistence, []);
  const report = useContext(StartupPhaseContext);
  const onBootError = useCallback(() => report?.(null), [report]);
  return (
    <OpenChartsProvider adapter={adapter} onBootError={onBootError} className={import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" ? "nexus-hosted" : undefined} fallback={<StartupStage phase="Connecting to market data…" />}>
      {import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" ? <TerminalProvider><HostedChartStartup /></TerminalProvider>  : <><StartupStage phase={null} /><Terminal /></>}
    </OpenChartsProvider>
  );
}


