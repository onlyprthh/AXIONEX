import React from "react";
import ReactDOM from "react-dom/client";
import { safeSession, safeStorage } from "./lib/safe-storage.ts";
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

const RELOAD_KEY = "vite_chunk_reload_attempted";
const RELOAD_EXPIRY_MS = 10_000;

function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("Failed to fetch dynamically imported module") ||
    message.includes("Importing a module script failed") ||
    message.includes("ChunkLoadError") ||
    /Failed to fetch.*\.(js|css)/.test(message)
  );
}

function handleChunkLoadError(event: ErrorEvent | PromiseRejectionEvent) {
  const error = "error" in event ? event.error : event.reason;
  if (!isChunkLoadError(error)) return;

  const lastReload = safeSession.getItem(RELOAD_KEY);
  if (lastReload && Date.now() - Number(lastReload) < RELOAD_EXPIRY_MS) {
    console.warn("[ChunkLoader] Reload loop detected, skipping auto-reload:", error);
    return;
  }

  console.warn("[ChunkLoader] Chunk load failed, reloading page:", error);
  safeSession.setItem(RELOAD_KEY, String(Date.now()));
  window.location.reload();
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
const canonicalHost = "nexus-trading-workstation-git-main-onlyprthhs-projects.vercel.app";
const location = window.location;
const deploymentHost = /^nexus-trading-workstation-[a-z0-9-]+-onlyprthhs-projects\.vercel\.app$/i.test(location.hostname);
const callback = new URLSearchParams(location.search).has("code") || /(?:access_token|refresh_token)=/.test(location.hash);
if (import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1" && deploymentHost && location.hostname !== canonicalHost && !callback) {
  const canonical = new URL(location.href);
  canonical.hostname = canonicalHost;
  location.replace(canonical.href);
} else {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode><Root /></React.StrictMode>,
  );
}
