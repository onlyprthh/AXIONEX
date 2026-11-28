// Volume-profile depth verification (profile-depth P1 + P2).
// Run: node scripts/verify-profile-depth.mjs
// Self-contained: spawns its own demo server on :5189 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles) in the Asia/Kolkata
// timezone, like the owner's machine. Demo BTCUSD carries traded volume, so
// the tick-backfill path does NOT fire here — it is covered by unit tests.
// P1 — dense setup: an FRVP with a small Ticks Per Row (chosen so the drawn
// range yields ~110 rows), Volume Total, Width 100%, Placement Left, compared
// against the owner's screenshot metrics (~110 rows, ~5px pitch, longest bar
// ~50% of pane width, no Values numbers). Row density is measured by an
// in-page canvas pixel scan of the screenshot (green/red histogram hues);
// no pngjs/sharp/jimp exists in node_modules, so the scan runs in the page.
// P2 — LTF: a wide-range FRVP on the 5m chart walks the ladder to 1m bars;
// the annotation box must read "Lower timeframe · 1m · N bars" (reviewed
// visually from the screenshot — the box is canvas-drawn, not DOM).
// Checks:
//  - P1 dense: rows 80–160, pitch 3–8px, longest bar 35–60% of pane width
//  - Ticks Per Row = 1 does not crash and still renders (500-row cap)
//  - P2 LTF annotation visible in the screenshot (manual review), no errors
//  - reload restores the profile with its settings
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5189;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/profile-depth";
const EXE = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";
fs.mkdirSync(SHOTS, { recursive: true });
const log = (s) => fs.writeSync(1, s + "\n");
const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

function waitReady(url, timeoutMs = 90000) {
  const start = Date.now();
  const tick = async () => {
    while (Date.now() - start < timeoutMs) {
      try { const r = await fetch(url); if (r.ok) return true; } catch { /* not up */ }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  };
  return tick();
}

const server = spawn("npm", ["run", "dev", "--", "--port", String(DEMO_PORT)], {
  cwd: REPO,
  env: { ...process.env, VITE_DATA_PROVIDERS: "demo" },
  stdio: "ignore",
});
let exitCode = 0;
try {
  if (!(await waitReady(`http://localhost:${DEMO_PORT}/`))) throw new Error("demo server did not start");

  const browser = await chromium.launch({
    executablePath: EXE,
    args: ["--no-sandbox", "--proxy-server=http://127.0.0.1:18080", "--ignore-certificate-errors"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", timezoneId: "Asia/Kolkata" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${String(err).slice(0, 200)}`));
  page.on("console", (msg) => { if (msg.type() === "error") errors.push(`console: ${msg.text().slice(0, 200)}`); });
  const drawings = () => page.evaluate(() => JSON.parse(localStorage.getItem("oc_drawings_BTCUSD") ?? "[]"));
  const frvp = async () => (await drawings()).find((d) => d.type === "frvp");
  const waitForFrvp = async (timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const p = await frvp();
      if (p) return p;
      await page.waitForTimeout(200);
    }
    return undefined;
  };
  const visible = async (loc) => loc.waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);
  const armTool = async (name) => {
    const toolBtn = page.getByRole("button", { name, exact: true });
    if (!(await toolBtn.isVisible().catch(() => false))) {
      await page.getByRole("button", { name: "Forecasting and measurement tools", exact: true }).click();
      await page.waitForTimeout(500);
    }
    await toolBtn.click({ timeout: 5000 });
    await page.waitForTimeout(400);
  };
  const toolbar = page.getByRole("toolbar", { name: "Drawing toolbar" });
  const openDialog = async (title) => {
    await toolbar.getByRole("button", { name: "Settings" }).click();
    const dlg = page.getByRole("dialog", { name: title });
    await dlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
    return dlg;
  };

  // Measure the rendered profile from a screenshot buffer: load it into an
  // in-page canvas and scan for the histogram hues (green #089981 / red
  // #f23645 at 0.75/0.5 alpha over the chart background). Row count: count
  // hue runs on vertical scan lines through the histogram (bars are
  // left-aligned, so a row is one run per line; the median over several
  // x positions is robust to candles crossing one line and to short rows
  // not reaching a far line). Longest bar: the longest horizontal hue run
  // in the profile area. The volume pane sits below y=700, so scans are
  // restricted to y 100–700, x 250–950.
  const measureProfile = async (pngBuffer) => {
    const dataUrl = `data:image/png;base64,${pngBuffer.toString("base64")}`;
    return page.evaluate(async (url) => {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const { data, width } = ctx.getImageData(0, 0, c.width, c.height);
      const isHist = (i) => {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        return (g - r > 15 && g - b > 5) || (r - g > 15 && r - b > 5);
      };
      const runsAt = (x) => {
        let runs = 0;
        let inRun = false;
        for (let y = 100; y < 700; y++) {
          const on = isHist((y * width + x) * 4);
          if (on && !inRun) { runs++; inRun = true; }
          else if (!on) inRun = false;
        }
        return runs;
      };
      const counts = [305, 315, 330, 350, 380, 420].map(runsAt).sort((a, b) => a - b);
      const rows = counts[Math.floor(counts.length / 2)];
      let longestRun = 0;
      let firstY = -1;
      let lastY = -1;
      for (let y = 100; y < 700; y++) {
        let count = 0;
        let run = 0;
        for (let x = 250; x < 950; x++) {
          if (isHist((y * width + x) * 4)) { count++; run++; longestRun = Math.max(longestRun, run); }
          else run = 0;
        }
        if (count > 5) { if (firstY < 0) firstY = y; lastY = y; }
      }
      const span = firstY >= 0 ? lastY - firstY + 1 : 0;
      return { rows, span, pitch: rows ? span / rows : 0, longestRun, paneWidth: width };
    }, dataUrl);
  };

  log("step: goto " + BASE);
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(9000);
  await page.evaluate(() => localStorage.removeItem("oc_drawings_BTCUSD"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  check("chart loads", await page.evaluate(() => document.body.innerText.includes("BTCUSD")));

  // ── Draw a wide FRVP ──────────────────────────────────────────────────
  await armTool("Fixed range volume profile");
  await page.mouse.click(300, 250);
  await page.waitForTimeout(300);
  await page.mouse.click(900, 500);
  const drawn = await waitForFrvp();
  check("frvp drawn click-click", !!drawn);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/00-default.png` });

  // ── P1: dense setup ───────────────────────────────────────────────────
  // Ticks Per Row chosen so the drawn range yields ~110 rows: ticks in the
  // range = |price − price2| / 0.01 (BTCUSD tick). TPR=1 on BTCUSD would be
  // tens of thousands of ticks (the 500-row cap) — the owner's ~110-row look
  // comes from his instrument's narrower tick span, so the equivalent dense
  // setup here is a TPR that yields ~110 rows for THIS range.
  const d0 = await frvp();
  const ticks = Math.abs((d0.price ?? 0) - (d0.price2 ?? 0)) / 0.01;
  const tpr = Math.max(1, Math.round(ticks / 110));
  log(`dense setup: price span ${d0.price} → ${d0.price2} = ${Math.round(ticks)} ticks, TPR ${tpr} → ~110 rows`);
  let dlg = await openDialog("Fixed range volume profile settings");
  check("dialog opens", await dlg.isVisible().catch(() => false));
  await dlg.getByLabel("Rows layout", { exact: true }).selectOption("ticksPerRow");
  await page.waitForTimeout(300);
  await dlg.getByLabel("Row size (ticks)", { exact: true }).fill(String(tpr));
  await dlg.getByLabel("Volume", { exact: true }).selectOption("total");
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Width (% of the box)", { exact: true }).fill("100");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(1000);
  const dense = await frvp();
  check("Ok commits Ticks Per Row layout", dense?.profileRowLayout === "ticksPerRow", JSON.stringify(dense?.profileRowLayout));
  check("Ok commits Row size (ticks)", Math.abs((dense?.profileRowSize ?? 0) / 0.01 - tpr) < 0.5, `rowSize=${dense?.profileRowSize} tpr=${tpr}`);
  check("Ok commits Volume Total", dense?.profileVolumeMode === "total", JSON.stringify(dense?.profileVolumeMode));
  check("Ok commits Width 100%", dense?.profileWidth === 1, JSON.stringify(dense?.profileWidth));
  const denseShot = await page.screenshot({ path: `${SHOTS}/01-dense.png` });
  const m = await measureProfile(denseShot);
  log(`dense measurement: rows=${m.rows} span=${m.span}px pitch=${m.pitch.toFixed(2)}px longestRun=${m.longestRun}px pane=${m.paneWidth}px`);
  check("P1 dense: ~110 rows (80–160)", m.rows >= 80 && m.rows <= 160, `rows=${m.rows}`);
  check("P1 dense: ~5px pitch (3–8px)", m.pitch >= 3 && m.pitch <= 8, `pitch=${m.pitch.toFixed(2)}`);
  check("P1 dense: longest bar ~50% of pane (35–60%)", m.longestRun / m.paneWidth >= 0.35 && m.longestRun / m.paneWidth <= 0.6,
    `longest=${m.longestRun}px / ${m.paneWidth}px = ${(100 * m.longestRun / m.paneWidth).toFixed(1)}%`);
  check("P1 dense: rows thin enough that Values numbers are hidden (pitch < 10px)", m.pitch < 10, `pitch=${m.pitch.toFixed(2)}`);

  // ── Ticks Per Row = 1 robustness (500-row cap) ────────────────────────
  dlg = await openDialog("Fixed range volume profile settings");
  await dlg.getByLabel("Row size (ticks)", { exact: true }).fill("1");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(1000);
  check("TPR=1 commits without error", (await frvp())?.profileRowSize === 0.01, JSON.stringify((await frvp())?.profileRowSize));
  await page.screenshot({ path: `${SHOTS}/02-tpr1.png` });

  // ── P2: LTF — back to defaults on the same wide range ─────────────────
  // The range spans ~600px of 5m bars (≈300+ bars, ~100,000s), so the ladder
  // picks 1m. The annotation box must read "Lower timeframe · 1m · N bars"
  // (canvas-drawn — reviewed visually from 03-ltf.png).
  dlg = await openDialog("Fixed range volume profile settings");
  await dlg.getByLabel("Rows layout", { exact: true }).selectOption("rows");
  await page.waitForTimeout(300);
  await dlg.getByLabel("Row size", { exact: true }).fill("24");
  await dlg.getByLabel("Volume", { exact: true }).selectOption("upDown");
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Width (% of the box)", { exact: true }).fill("30");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(1500);
  const ltf = await frvp();
  check("P2 reset commits Rows 24 / Up-Down / Width 30%", (ltf?.profileRows ?? 24) === 24 && ltf?.profileVolumeMode === "upDown" && ltf?.profileWidth === 0.3,
    JSON.stringify({ rows: ltf?.profileRows, mode: ltf?.profileVolumeMode, width: ltf?.profileWidth }));
  await page.screenshot({ path: `${SHOTS}/03-ltf.png` });
  check("P2 LTF fetch ran without page errors (annotation reviewed visually in 03-ltf.png)", errors.length === 0, JSON.stringify(errors));

  // ── Reload persistence ────────────────────────────────────────────────
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  const restored = await frvp();
  check("reload restores the profile with its settings",
    (restored?.profileRows ?? 24) === 24 && restored?.profileVolumeMode === "upDown" && restored?.profileWidth === 0.3,
    JSON.stringify(restored ? { rows: restored.profileRows, mode: restored.profileVolumeMode, width: restored.profileWidth } : null));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/04-after-reload.png` });

  log(`errors: ${JSON.stringify(errors)}`);
  const failed = results.filter((r) => !r.ok);
  log(`\n${results.length - failed.length}/${results.length} checks passed`);
  await browser.close();
  if (failed.length || errors.length) exitCode = 1;
} catch (e) {
  log(`FATAL ${e instanceof Error ? e.stack : String(e)}`);
  exitCode = 1;
} finally {
  server.kill();
}
process.exit(exitCode);
