// AFTER screenshots for drawings-recon Part B + Part C (Implementer 3):
// market-closure banner row removed; history diagnostic kept honest.
// Demo mode, dev server :5175. No sign-in, no production, no repo edits.
// Run: node scripts/verify-banner-history-after.mjs
//   VERIFY_BASE overrides the app base (default BTCUSD 1h on :5175).
import { chromium } from "playwright-core";
import fs from "node:fs";
import { execSync, spawn } from "node:child_process";
import path from "node:path";

const EXE = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = process.env.VERIFY_BASE || "http://localhost:5175/chart/?symbol=BTCUSD&interval=1h";
const SHOTS = "/home/hatch/workspace/ws-shots/drawings-after";
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function log(step, ok, detail = "") {
  const line = `[banner-history] ${ok ? "PASS" : "FAIL"} ${step}${detail ? " — " + detail : ""}`;
  console.log(line);
  results.push(line);
}

const browser = await chromium.launch({
  executablePath: EXE,
  proxy: { server: "http://127.0.0.1:18080", bypass: "localhost,127.0.0.1" },
  args: ["--no-sandbox", "--ignore-certificate-errors"],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const consoleErrors = [];
const pageErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 200)));

async function waitForChart(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const n = await page.locator("canvas").count();
    if (n > 0) return true;
    await sleep(500);
  }
  return false;
}

// The removed banner's fingerprints: its "Market closed · …" text and its
// amber bordered row. The HistoryShortfallBanner shares role=status and the
// amber tint but has no border-amber-500/20 class and different text, so
// both fingerprints together distinguish the two rows.
async function bannerRowGone(label) {
  const textHits = await page.locator("text=Market closed ·").count();
  const classHits = await page.locator(".border-amber-500\\/20").count();
  log(`${label}: no "Market closed ·" banner text`, textHits === 0, `${textHits} hit(s)`);
  log(`${label}: no amber-bordered banner row`, classHits === 0, `${classHits} hit(s)`);
  const shortfallHits = await page.locator("text=/Only .* of .* requested .* bars loaded/").count();
  log(`${label}: no history-shortfall row in demo (demo adapter reports none)`, shortfallHits === 0, `${shortfallHits} hit(s)`);
}

async function chipState(label) {
  const chip = page.locator(".nexus-quote-health").first();
  const n = await page.locator(".nexus-quote-health").count();
  if (n === 0) {
    log(`${label}: WorkspaceHealth chip present`, false, "0 chips");
    return null;
  }
  const health = await chip.getAttribute("data-health");
  const text = (await chip.textContent())?.trim();
  const title = await chip.getAttribute("title");
  log(`${label}: WorkspaceHealth chip present`, true, `data-health=${health} text=${JSON.stringify(text)} title=${JSON.stringify(title)}`);
  return { health, text, title };
}

try {
  // ── State 1: BTCUSD 1h (crypto trades 24/7 — no closure expected) ──
  console.log("state 1: BTCUSD 1h…");
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  const chartOk = await waitForChart();
  log("BTCUSD: chart canvas renders", chartOk);
  await sleep(2500);
  await bannerRowGone("BTCUSD");
  await chipState("BTCUSD");
  await page.screenshot({ path: `${SHOTS}/banner-removed-btcusd.png` });

  // ── State 2: EURUSD 1d on a Saturday — FX weekend closure expected ──
  // Demo has no bundled EURUSD series (demo instruments are crypto-only)
  // and no EURUSD symbolInfo, so the NY-weekend rule — which needs the
  // "forex" category, exactly as the removed banner's hook did — does not
  // fire here. The closure chip itself is therefore proven in isolation
  // (state 3, with a preset Deriv notice); here we assert only that no
  // full-width banner row appears even for an FX symbol on a weekend.
  console.log("state 2: EURUSD 1d (Saturday FX closure)…");
  await page.goto("http://localhost:5175/chart/?symbol=EURUSD&interval=1d", { waitUntil: "domcontentloaded" });
  await sleep(3000);
  await bannerRowGone("EURUSD");
  await chipState("EURUSD");
  await page.screenshot({ path: `${SHOTS}/banner-removed-eurusd-weekend.png` });

  // ── State 3: the history diagnostic + closed chip, rendered in isolation ──
  // Demo mode cannot produce a shortfall (the demo adapter reports none)
  // and has no forex category (demo instruments are crypto-only), so the
  // real banner component — and the real WorkspaceHealth chip, with a
  // preset Deriv closure notice — are bundled standalone and screenshotted
  // in the browser.
  console.log("state 3: isolated HistoryShortfallBanner + WorkspaceHealth render…");
  const isoDir = "/tmp/banner-isolation";
  fs.mkdirSync(isoDir, { recursive: true });
  fs.writeFileSync(`${isoDir}/entry.tsx`, `
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HistoryShortfallBanner } from "/home/hatch/workspace/TradingView-testmain/src/pages/trading/HistoryShortfallBanner.tsx";
import { WorkspaceHealth } from "/home/hatch/workspace/TradingView-testmain/src/components/WorkspaceHealth.tsx";
import { diagnostics } from "/home/hatch/workspace/TradingView-testmain/src/market/diagnostics.ts";
const shortfall = {
  provider: "deriv", timeframe: "1d", requested: 2000, loaded: 260,
  baseTimeframe: "1d", baseRequested: 2000, baseLoaded: 260, baseLimit: 32000,
  stopReason: "ended-empty-page",
  oldestLoaded: new Date("2025-01-27T00:00:00Z").getTime(),
  newestLoaded: new Date("2025-10-13T00:00:00Z").getTime(),
  pagesTried: 5, retryPossible: false,
};
diagnostics.marketClosed("deriv", "FX:EURUSD", "Standard FX weekend hours (New York time)");
const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
const root = document.getElementById("root")!;
createRoot(root).render(
  <div style={{ background: "#171818", padding: 24, fontFamily: "sans-serif" }}>
    <h2 style={{ color: "#eee", fontSize: 14 }}>Closed chip (WorkspaceHealth, preset Deriv weekend notice)</h2>
    <QueryClientProvider client={client}>
      <WorkspaceHealth symbol="FX:EURUSD" provider="deriv" category="forex" timestamp={Date.now() - 120000} replay={false} />
    </QueryClientProvider>
    <h2 style={{ color: "#eee", fontSize: 14 }}>History diagnostic — 260 of 2,000 requested 1d bars (ended-empty-page)</h2>
    <HistoryShortfallBanner shortfall={shortfall} engineState={{ inFlight: false, cooldownMs: 0 }} />
    <h2 style={{ color: "#eee", fontSize: 14, marginTop: 24 }}>Same banner, deadline stop + Deriv cooling down</h2>
    <HistoryShortfallBanner
      shortfall={{ ...shortfall, loaded: 1000, baseLoaded: 1000, stopReason: "ended-deadline", budgetMs: 23000, retryPossible: true, pagesTried: 3 }}
      engineState={{ inFlight: false, cooldownMs: 45000 }}
    />
  </div>
);
`);
  fs.writeFileSync(`${isoDir}/index.html`, `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#171818}
.flex{display:flex}.items-center{align-items:center}.justify-center{justify-content:center}.gap-2{gap:.5rem}
.bg-amber-500\\/10{background:rgba(245,158,11,.1)}.px-3{padding-left:.75rem;padding-right:.75rem}.py-1\\.5{padding-top:.375rem;padding-bottom:.375rem}
.text-xs{font-size:.75rem}.text-amber-600{color:#d97706}.h-3{height:.75rem}.w-3{width:.75rem}.shrink-0{flex-shrink:0}
.nexus-quote-health{color:#eee;font-size:13px}
</style></head><body><div id="root"></div><script type="module" src="./bundle.js"></script></body></html>`);
  const NM = "/home/hatch/workspace/TradingView-testmain/node_modules";
  execSync(
    `${NM}/.bin/esbuild ${isoDir}/entry.tsx --bundle --format=esm --loader:.tsx=tsx --jsx=automatic ` +
    `--alias:react=${NM}/react --alias:react-dom=${NM}/react-dom --alias:react-dom/client=${NM}/react-dom/client.js ` +
    `--alias:react/jsx-runtime=${NM}/react/jsx-runtime.js --alias:@tanstack/react-query=${NM}/@tanstack/react-query ` +
    `--define:import.meta.env='{"VITE_DATA_PROVIDERS":"demo","DEV":false,"PROD":true,"MODE":"production"}' ` +
    `--outfile=${isoDir}/bundle.js`,
    { stdio: "pipe" },
  );
  const server = spawn("python3", ["-m", "http.server", "8931", "--bind", "127.0.0.1"], { cwd: isoDir, stdio: "ignore" });
  try {
    await sleep(1200);
    await page.goto("http://127.0.0.1:8931/index.html", { waitUntil: "domcontentloaded" });
    await sleep(1000);
    const chip = page.locator(".nexus-quote-health").first();
    const chipHealth = await chip.getAttribute("data-health").catch(() => null);
    const chipTitle = await chip.getAttribute("title").catch(() => null);
    log("isolated: closed chip reads closed with the weekend reason", chipHealth === "closed" && (chipTitle ?? "").includes("FX weekend"), `data-health=${chipHealth} title=${JSON.stringify(chipTitle)}`);
    const bannerText = await page.locator('[role="status"]').allInnerTexts();
    log("isolated: banner renders the 260/2000 diagnostic", bannerText.some((t) => t.includes("Only 260 of 2,000 requested 1d bars loaded")), JSON.stringify(bannerText[0] ?? "").slice(0, 220));
    log("isolated: banner shows coverage + stop reason + recovery", bannerText.some((t) => t.includes("Deriv returned no older bars") && t.includes("further history is not available")), "");
    log("isolated: no progress % or spinner", bannerText.every((t) => !t.includes("%")) && (await page.locator('[role="progressbar"]').count()) === 0, "");
    log("isolated: deadline banner shows cooldown honestly", bannerText.some((t) => t.includes("history deadline reached (23s budget)") && t.includes("Deriv cooling down — retry in 45s")), JSON.stringify(bannerText[1] ?? "").slice(0, 220));
    await page.screenshot({ path: `${SHOTS}/history-diagnostic-isolated.png` });
  } finally {
    server.kill();
  }

  console.log(`page errors: ${pageErrors.length} ${pageErrors.slice(0, 3).join(" | ")}`);
  console.log(`console errors: ${consoleErrors.length} ${consoleErrors.slice(0, 3).join(" | ")}`);
} catch (e) {
  console.log(`[banner-history] ERROR ${e instanceof Error ? e.message : String(e)}`);
  await page.screenshot({ path: `${SHOTS}/banner-removed-error.png` }).catch(() => undefined);
} finally {
  await browser.close();
}
console.log(results.filter((l) => l.includes("FAIL")).length === 0 ? "[banner-history] ALL CHECKS PASSED" : "[banner-history] SOME CHECKS FAILED");
