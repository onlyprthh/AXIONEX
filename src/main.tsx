import React from "react";
import ReactDOM from "react-dom/client";
import { safeStorage } from "./lib/safe-storage.ts";
import { attemptChunkRecovery } from "./lib/chunk-recovery.ts";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { Root } from "./Root.tsx";
import { ensureChartPath } from "./routing.ts";
import { initPaperPersistence } from "./services/paperSync.ts";
import { setTheme } from "./hooks/useTheme.ts";
import "./styles/global.css";
import "./styles/app.css";

/** Entry point for the hosted demo. The app itself lives in Root.tsx. */

// ── Stale-deploy recovery ─────────────────────────────────────────
// After a deploy, a tab still running the old build requests lazy chunks whose
// hashes no longer exist. Reload once to pick up the new build; the session
// key stops a reload loop if the failure is something else.

function handleChunkLoadError(event: ErrorEvent | PromiseRejectionEvent) {
  attemptChunkRecovery("error" in event ? event.error : event.reason);
}

window.addEventListener("error", handleChunkLoadError);
window.addEventListener("unhandledrejection", handleChunkLoadError);

// The app lives at /chart/?symbol=…&interval=…, like TradingView.
ensureChartPath();

// One-time visual migration for the private hosted terminal. Existing chart
// overrides stay intact, and subsequent explicit theme choices are respected.
if (import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" && safeStorage.getItem("nexus_appearance_v2") !== "1") {
  setTheme("dark");
  safeStorage.setItem("nexus_appearance_v2", "1");
}

// Paper trading used to be memory-only (a refresh started a fresh session).
// Restore the saved paper state before the first render so the account,
// positions, orders and history survive a reload.
initPaperPersistence();

// Vercel deployment URLs have independent browser storage. Always enter the
// hosted terminal through the stable project hostname, before OAuth starts.
// Do not forward OAuth codes or tokens between origins: PKCE is origin-bound.
const canonicalHost = "nexus-trading-workstation.vercel.app";
const location = window.location;
const deploymentHost = /^nexus-trading-workstation-[a-z0-9-]+-onlyprthhs-projects\.vercel\.app$/i.test(location.hostname);
const callback = new URLSearchParams(location.search).has("code") || /(?:access_token|refresh_token)=/.test(location.hash);
if (import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" && deploymentHost && location.hostname !== canonicalHost && !callback) {
  const canonical = new URL(location.href);
  canonical.hostname = canonicalHost;
  location.replace(canonical.href);
} else {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode><ErrorBoundary fallback={<main className="nexus-login nexus-atmosphere"><section className="nexus-login-card"><h2>Workspace recovery</h2><p>The interface could not start. This recovery screen has not cleared your drawings or session.</p><button className="nexus-google" onClick={() => window.location.reload()}>Reload workspace</button></section></main>}><Root /></ErrorBoundary></React.StrictMode>,
  );
}
