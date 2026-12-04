import React from "react";
import ReactDOM from "react-dom/client";
import { safeStorage } from "./lib/safe-storage.ts";
import { attemptChunkRecovery } from "./lib/chunk-recovery.ts";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { WorkspaceReloadButton } from "./components/WorkspaceReloadButton.tsx";
import { Root } from "./Root.tsx";
import { ensureChartPath } from "./routing.ts";
import { setTheme } from "./hooks/useTheme.ts";
// Feel Pass: tokens.css is the single colour + feel system and must load
// before the styles that consume its custom properties.
import "./styles/tokens.css";
import "./styles/global.css";
import "./styles/app.css";

/** Entry point for the hosted app. The app itself lives in Root.tsx. */

// ── Stale-deploy recovery ─────────────────────────────────────────
// After a deploy, a tab still running the old build requests lazy chunks whose
// hashes no longer exist. Reload once to pick up the new build; the session
// key stops a reload loop if the failure is something else.

function handleChunkLoadError(event: ErrorEvent | PromiseRejectionEvent) {
  void attemptChunkRecovery("error" in event ? event.error : event.reason);
}

window.addEventListener("error", handleChunkLoadError);
window.addEventListener("unhandledrejection", handleChunkLoadError);
// Optional lazy panels have isolated boundaries; a caught preload error must not reload the whole chart.

// The app lives at /chart/?symbol=…&interval=…, like TradingView.
ensureChartPath();

// One-time visual migration for the private hosted terminal. Existing chart
// overrides stay intact, and subsequent explicit theme choices are respected.
if (import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" && safeStorage.getItem("nexus_appearance_v2") !== "1") {
  setTheme("dark");
  safeStorage.setItem("nexus_appearance_v2", "1");
}

// Keep the current hostname and its origin-bound authentication session.
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><ErrorBoundary fallback={<main className="opencharts nexus-login nexus-atmosphere"><section className="nexus-login-card"><h2>Workspace recovery</h2><p>The interface could not start. This recovery screen has not cleared your drawings or session.</p><WorkspaceReloadButton className="nexus-google">Reload workspace</WorkspaceReloadButton></section></main>}><Root /></ErrorBoundary></React.StrictMode>,
);
