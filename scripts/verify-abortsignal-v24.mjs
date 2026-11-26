// ── v24: AbortSignal cancellation (Phase 6 issue 3) ────────────────────────
// The one remaining Phase 6 #3 gap: in-flight candle fetches were NOT
// cancelled on symbol/timeframe switch (no AbortSignal in the provider
// chain). Now: the composite aborts the previous chart load when a new
// symbol/timeframe load starts, every feed honours the signal, and a
// provider that ignores its signal still cannot deliver stale bars late.
// Runs against the demo server (VITE_DATA_PROVIDERS=demo).
// 1. In-browser probe (scripts/abort-probe.html) imports the REAL composite
//    from the dev server and runs the switch scenario with mock providers.
// 2. App-level: switch SOLUSD -> ETHUSD in the real chart; the legend must
//    show the new symbol, never the old one's candles.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";

const PORT = 5193;
const BASE = `http://localhost:${PORT}/chart/?symbol=SOLUSD&interval=1`;
const PROBE = `http://localhost:${PORT}/scripts/abort-probe.html`;

const failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  else { console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); failures.push(name); }
}

const server = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], {
  cwd: new URL("..", import.meta.url).pathname,
  env: { ...process.env, VITE_DATA_PROVIDERS: "demo" },
  stdio: "ignore",
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitServer() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE); if (r.ok) return; } catch { /* retry */ }
    await sleep(500);
  }
  throw new Error("demo server did not start");
}

const browser = await chromium.launch({ headless: true });
try {
  await waitServer();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
  page.on("pageerror", (e) => console.log("PAGEERROR:", String(e).slice(0, 200)));

  // ── 1. In-browser probe against the real composite ──────────────────────
  await page.goto(PROBE, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => document.title === "DONE", { timeout: 30000 });
  const probe = JSON.parse(await page.textContent("#results"));
  console.log("probe:", JSON.stringify(probe));
  check("a1. In-flight fetch is NOT aborted before the switch", probe.a_inFlightNotAborted === true, JSON.stringify(probe));
  check("a2. Symbol switch aborts the previous fetch", probe.a_oldAborted === true, JSON.stringify(probe));
  check("a3. Aborted load rejects with AbortError", probe.a_oldRejected === true, JSON.stringify(probe));
  check("a4. New symbol's fetch completes normally after the abort", probe.a_newCompletes === true, JSON.stringify(probe));
  check("c1. Provider ignoring its signal still cannot deliver stale bars", probe.c_newCompletes === true && probe.c_oldRejected === true, JSON.stringify(probe));
  check("c2. Aborted load never marks itself as the serving provider", probe.c_oldNeverActive === true, JSON.stringify(probe));
  check("c3. Stale fetch's signal is aborted even after it resolves late", probe.c_staleSignalAborted === true, JSON.stringify(probe));
  check("d1. A fresh load for the old symbol works after an abort (slot not stuck)", probe.d_freshLoadWorks === true, JSON.stringify(probe));
  check("d2. Probe ran without an error", probe.error == null, probe.error ?? "");

  // ── 2. App-level: switch symbol in the real chart ───────────────────────
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(8000);
  const legendBefore = await page.evaluate(() => {
    const el = [...document.querySelectorAll("*")].find((n) => n.children.length === 0 && /^(SOLUSD|ETHUSD|BTCUSD)/.test(n.textContent?.trim() || ""));
    return el?.textContent?.trim() ?? null;
  });
  check("e1. Chart loads SOLUSD first", legendBefore != null && legendBefore.startsWith("SOLUSD"), `legend=${legendBefore}`);
  await page.goto(`http://localhost:${PORT}/chart/?symbol=ETHUSD&interval=1`, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(8000);
  const legendAfter = await page.evaluate(() => {
    const el = [...document.querySelectorAll("*")].find((n) => n.children.length === 0 && /^(SOLUSD|ETHUSD|BTCUSD)/.test(n.textContent?.trim() || ""));
    return el?.textContent?.trim() ?? null;
  });
  check("e2. After switching, the legend shows ETHUSD (not the old symbol)", legendAfter != null && legendAfter.startsWith("ETHUSD"), `legend=${legendAfter}`);
  await page.screenshot({ path: new URL("../../ws-shots/tv-abortsignal-switch-v24.png", import.meta.url).pathname });
} finally {
  await browser.close();
  server.kill();
}

console.log(failures.length === 0 ? "\nALL V24 CHECKS PASSED" : `\nFAILURES: ${failures.join(", ")}`);
process.exit(failures.length === 0 ? 0 : 1);
