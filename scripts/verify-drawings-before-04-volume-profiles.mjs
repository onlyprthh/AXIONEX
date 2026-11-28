// BEFORE screenshots for drawings-recon area 04 (FRVP / AVP volume profiles).
// Read-only vs the repo except this script file. Run: node scripts/verify-drawings-before-04-volume-profiles.mjs
// Requires the demo dev server (VITE_DATA_PROVIDERS=demo npm run dev -- --port 5175).
// Demo BTCUSD 1h carries real bundled volume, so the OHLCV-estimate profile path
// renders; Deriv tick backfill cannot run in demo (no fetchTicks) and is not
// attempted here. Opens the app, creates each tool with the real UI, opens both
// settings surfaces (double-click DrawingSettingsDialog tabs + legend-row gear
// modal with Rows / Value area), and screenshots each. Failures are logged,
// never faked.
import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = process.env.VERIFY_BASE || "http://localhost:5175/chart/?symbol=BTCUSD&interval=1h";
const SHOTS = "/home/hatch/workspace/ws-shots/drawings-before";
const EXE = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";
fs.mkdirSync(SHOTS, { recursive: true });
const log = (s) => fs.writeSync(1, s + "\n");
const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

const browser = await chromium.launch({
  executablePath: EXE,
  args: ["--no-sandbox", "--proxy-server=http://127.0.0.1:18080", "--ignore-certificate-errors"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
const errors = [];
page.on("pageerror", (err) => errors.push(`pageerror: ${String(err).slice(0, 200)}`));
page.on("console", (msg) => { if (msg.type() === "error") errors.push(`console: ${msg.text().slice(0, 200)}`); });

const drawings = () => page.evaluate(() => JSON.parse(localStorage.getItem("oc_drawings_BTCUSD") ?? "[]"));
async function waitForDrawing(type, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ds = await drawings();
    if (ds.some((d) => d.type === type)) return ds;
    await page.waitForTimeout(400);
  }
  return drawings();
}

// The DrawingSettingsDialog title falls back to the raw type ("Frvp"/"Avp":
// DRAWING_DISPLAY_NAMES has no frvp/avp entry) — that is itself a defect,
// recorded here; the dialog name below is the ACTUAL one, not the ideal one.
async function openSettingsViaToolbar() {
  const toolbar = page.getByRole("toolbar", { name: "Drawing toolbar" });
  const visible = await toolbar.isVisible().catch(() => false);
  check("floating drawing toolbar visible", visible);
  if (!visible) return false;
  await toolbar.getByRole("button", { name: "Settings", exact: true }).click();
  await page.waitForTimeout(700);
  return true;
}

async function pickTool(label) {
  await page.getByRole("button", { name: "Forecasting and measurement tools", exact: true }).click();
  await page.waitForTimeout(600);
  const item = page.getByRole("button", { name: label, exact: true });
  const visible = await item.isVisible().catch(() => false);
  check(`toolbar menu shows ${label}`, visible);
  if (!visible) return false;
  await item.click();
  await page.waitForTimeout(500);
  return true;
}

async function shotDialogTabs(toolLabel, dialogName, tabs) {
  const dlg = page.getByRole("dialog", { name: dialogName });
  const visible = await dlg.isVisible().catch(() => false);
  check(`${toolLabel}: settings dialog opens (${dialogName})`, visible);
  if (!visible) return false;
  for (const tab of tabs) {
    const tabBtn = dlg.getByRole("tab", { name: tab, exact: true });
    const tabVisible = await tabBtn.isVisible().catch(() => false);
    check(`${toolLabel}: tab "${tab}" present`, tabVisible);
    if (!tabVisible) continue;
    await tabBtn.click();
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${SHOTS}/${toolLabel}-${tab.toLowerCase()}.png` });
    log(`shot ${SHOTS}/${toolLabel}-${tab.toLowerCase()}.png`);
  }
  await dlg.getByRole("button", { name: "Ok" }).click().catch(() => {});
  await page.waitForTimeout(500);
  return true;
}

async function shotLegendSettings(toolLabel, gearName, file) {
  const gear = page.getByRole("button", { name: gearName, exact: true });
  const visible = await gear.isVisible().catch(() => false);
  check(`${toolLabel}: legend gear present (${gearName})`, visible);
  if (!visible) return;
  await gear.click();
  await page.waitForTimeout(600);
  const modal = page.getByRole("dialog", { name: gearName });
  const modalVisible = await modal.isVisible().catch(() => false);
  check(`${toolLabel}: legend settings modal opens`, modalVisible);
  if (modalVisible) {
    await page.screenshot({ path: `${SHOTS}/${file}` });
    log(`shot ${SHOTS}/${file}`);
    await modal.getByRole("button", { name: "Cancel" }).click().catch(() => {});
    await page.waitForTimeout(400);
  }
}

log("step: goto " + BASE);
await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(9000);
await page.evaluate(() => localStorage.removeItem("oc_drawings_BTCUSD"));
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(6000);
check("chart loads", await page.evaluate(() => document.body.innerText.includes("BTCUSD")));

// ── FRVP ───────────────────────────────────────────────────────────────────
await page.mouse.click(700, 450); // focus chart
if (await pickTool("Fixed range volume profile")) {
  // FRVP is a click-per-point tool (pointToolSpec via MEASURE_TOOLS, points: 2):
  // a drag only shows a preview and NEVER commits (manager.ts
  // maybeCommitPlacement returns early while `multi` is set); the second
  // CLICK supplies point 2 and commits. So create it with two clicks.
  await page.mouse.click(400, 300);
  await page.waitForTimeout(400);
  await page.mouse.click(800, 350);
  await page.waitForTimeout(1200);
  const ds = await waitForDrawing("frvp");
  check("frvp drawn", ds.some((d) => d.type === "frvp"), JSON.stringify(ds.map((d) => d.type)));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/frvp-chart.png` });
  log(`shot ${SHOTS}/frvp-chart.png`);
  // Double-click the profile body (left 30% of the 400→800 drag, y inside the
  // rendered price span) — then fall back to the floating toolbar gear, which
  // opens the same dialog.
  await page.mouse.dblclick(450, 325);
  await page.waitForTimeout(700);
  let frvpDlg = page.getByRole("dialog", { name: "Frvp settings" });
  if (!(await frvpDlg.isVisible().catch(() => false))) {
    check("frvp: double-click opens settings dialog", false, "dblclick at (450,325) did not open it; trying toolbar gear");
    await openSettingsViaToolbar();
    frvpDlg = page.getByRole("dialog", { name: "Frvp settings" });
  } else {
    check("frvp: double-click opens settings dialog", true);
  }
  await shotDialogTabs("frvp", "Frvp settings", ["Style", "Coordinates", "Visibility"]);
  await shotLegendSettings("frvp", "Fixed range volume profile settings", "frvp-legend-settings.png");
}

// ── AVP ────────────────────────────────────────────────────────────────────
await page.mouse.click(700, 600); // click empty chart area to clear selection
if (await pickTool("Anchored volume profile")) {
  await page.mouse.click(700, 350); // single click places the anchor
  await page.waitForTimeout(1200);
  const ds = await waitForDrawing("avp");
  check("avp drawn", ds.some((d) => d.type === "avp"), JSON.stringify(ds.map((d) => d.type)));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/avp-chart.png` });
  log(`shot ${SHOTS}/avp-chart.png`);
  // AVP histogram renders at the right edge of the pane (~x 930–1100 in page
  // coords); double-click its body, else use the floating toolbar gear.
  await page.mouse.dblclick(1000, 300);
  await page.waitForTimeout(700);
  let avpDlg = page.getByRole("dialog", { name: "Avp settings" });
  if (await avpDlg.isVisible().catch(() => false)) {
    check("avp: double-click opens settings dialog", true);
  } else {
    check("avp: double-click opens settings dialog", false, "dblclick at (1000,300) did not open it; trying toolbar gear");
    await openSettingsViaToolbar();
    avpDlg = page.getByRole("dialog", { name: "Avp settings" });
  }
  const avpOpen = await avpDlg.isVisible().catch(() => false);
  check("avp: settings dialog opens (Avp settings)", avpOpen);
  if (avpOpen) {
    for (const tab of ["Style", "Coordinates", "Visibility"]) {
      const dlg = page.getByRole("dialog", { name: "Avp settings" });
      const tabBtn = dlg.getByRole("tab", { name: tab, exact: true });
      const tabVisible = await tabBtn.isVisible().catch(() => false);
      check(`avp: tab "${tab}" present`, tabVisible);
      if (!tabVisible) continue;
      await tabBtn.click();
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${SHOTS}/avp-${tab.toLowerCase()}.png` });
      log(`shot ${SHOTS}/avp-${tab.toLowerCase()}.png`);
    }
    await page.getByRole("dialog", { name: "Avp settings" }).getByRole("button", { name: "Ok" }).click().catch(() => {});
    await page.waitForTimeout(500);
  }
  await shotLegendSettings("avp", "Anchored volume profile settings", "avp-legend-settings.png");
}

log(`page errors (${errors.length}):`);
for (const e of errors.slice(0, 10)) log(`  ${e}`);
const failed = results.filter((r) => !r.ok).length;
log(`done: ${results.length - failed}/${results.length} checks passed`);
await browser.close();
process.exit(failed ? 1 : 0);
