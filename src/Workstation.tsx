import { useLayoutEffect, useState } from "react";
import { createLiveAdapter } from "./adapter/live.ts";
import { OpenChartsProvider } from "./adapter/provider.tsx";
import type { OpenChartsAdapter } from "./adapter/types.ts";
import { Terminal } from "./terminal/Terminal.tsx";
import { TerminalProvider } from "./terminal/context.tsx";
import { TradingPage } from "./pages/TradingPage.tsx";
import { initPaperPersistence } from "./services/paperSync.ts";
import { resetDiagnosticHistory } from "./services/persistence.ts";

/**
 * The hosted app's root.
 *
 * Deliberately what an integrator would write: install an adapter, render the
 * terminal. Everything else — query cache, market-data stream, notifications,
 * error boundary — comes from `<OpenChartsProvider>`.
 *
 * The adapter follows `VITE_DATA_PROVIDERS` (see .env.example): live data
 * from the TV relay by default.
 */

function createAdapter(): OpenChartsAdapter {
  return createLiveAdapter();
}

// The authenticated shell can open independently of candle availability.
// TradingPage owns chart loading and error states; never block the entire UI.
function HostedChartStartup() {
  return <TradingPage hosted />;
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
  return (
    <OpenChartsProvider adapter={adapter} className={import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" ? "nexus-hosted" : undefined}>
      {import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" ? <TerminalProvider><HostedChartStartup /></TerminalProvider>  : <Terminal />}
    </OpenChartsProvider>
  );
}


