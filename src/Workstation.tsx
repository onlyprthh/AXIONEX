import { useCallback, useContext, useLayoutEffect, useState } from "react";
import { createDemoAdapter } from "./adapter/demo.ts";
import { createLiveAdapter } from "./adapter/live.ts";
import { OpenChartsProvider } from "./adapter/provider.tsx";
import type { OpenChartsAdapter } from "./adapter/types.ts";
import { isDemoMode } from "./market/config.ts";
import { Terminal } from "./terminal/Terminal.tsx";
import { TerminalProvider } from "./terminal/context.tsx";
import { TradingPage } from "./pages/TradingPage.tsx";
import { StartupStage } from "./owner/StartupScreen.tsx";
import { StartupPhaseContext } from "./owner/startup-context.ts";
import { initPaperPersistence } from "./services/paperSync.ts";
import { resetDiagnosticHistory } from "./services/persistence.ts";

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

// The authenticated shell can open independently of candle availability.
// TradingPage owns chart loading and error states; never block the entire UI
// or subscribe the startup overlay to every subsequent candle update.
function HostedChartStartup() {
  return <>
    <TradingPage hosted />
    <StartupStage phase={null} />
  </>;
}

export function Workstation() {
  const [adapter] = useState<OpenChartsAdapter>(createAdapter);
  // Restore the local simulator after owner access and before the provider's
  // passive boot effect loads trading accounts.
  useLayoutEffect(() => {
    // One-time owner-scoped baseline before the chart/provider passive effects.
    if (import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1") resetDiagnosticHistory(true);
    return initPaperPersistence();
  }, []);
  const report = useContext(StartupPhaseContext);
  const onBootError = useCallback(() => report?.(null), [report]);
  return (
    <OpenChartsProvider adapter={adapter} onBootError={onBootError} className={import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" ? "nexus-hosted" : undefined} fallback={<StartupStage phase="Connecting to market data…" />}>
      {import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" ? <TerminalProvider><HostedChartStartup /></TerminalProvider>  : <><StartupStage phase={null} /><Terminal /></>}
    </OpenChartsProvider>
  );
}


