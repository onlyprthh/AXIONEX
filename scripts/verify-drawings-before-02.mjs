// BEFORE screenshots for drawings-recon area 02 (Trendline / Rectangle / Curve).
// Read-only vs the repo except this script file. Run: node scripts/verify-drawings-before-02.mjs
// Requires the demo dev server on :5173 (VITE_DATA_PROVIDERS=demo npm run dev -- --port 5173).
// Opens the app, draws each tool with the real UI, double-clicks it open and
// screenshots every settings tab. Failures are logged, never faked.
import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = process.env.VERIFY_BASE || "http://localhost:5173/chart/?symbol=BTCUSD&interval=5m";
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

async function shotTabs(toolLabel, dialogName, tabs) {
  // Dialog opens on its default tab (Style). Screenshot each tab in order.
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
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(500);
  return true;
}

log("step: goto " + BASE);
await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(9000);
await page.evaluate(() => localStorage.removeItem("oc_drawings_BTCUSD"));
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(6000);
check("chart loads", (await page.evaluate(() => document.body.innerText.includes("BTCUSD"))));

// ── Trendline ──────────────────────────────────────────────────────────────
await page.mouse.click(700, 450); // focus chart / manager
await page.keyboard.press("Alt+T");
await page.mouse.move(400, 300);
await page.mouse.down();
await page.mouse.move(700, 350, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(1000);
let ds = await drawings();
check("trendline drawn", ds.some((d) => d.type === "trendline"), JSON.stringify(ds.map((d) => d.type)));
await page.waitForTimeout(800);
await page.screenshot({ path: `${SHOTS}/trendline-chart.png` });
await page.mouse.dblclick(550, 325);
await page.waitForTimeout(600);
await shotTabs("trendline", "Trendline settings", ["Style", "Text", "Coordinates", "Visibility"]);

// ── Rectangle ──────────────────────────────────────────────────────────────
await page.mouse.click(700, 600); // click empty chart area to clear selection
await page.keyboard.press("Alt+Shift+R");
await page.mouse.move(500, 300);
await page.mouse.down();
await page.mouse.move(800, 500, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(1000);
ds = await drawings();
check("rectangle drawn", ds.some((d) => d.type === "rectangle"), JSON.stringify(ds.map((d) => d.type)));
await page.waitForTimeout(800);
await page.screenshot({ path: `${SHOTS}/rectangle-chart.png` });
// Double-click near the top-left, away from the centred "+ Add text" box.
await page.mouse.dblclick(520, 320);
await page.waitForTimeout(600);
await shotTabs("rectangle", "Rectangle settings", ["Style", "Text", "Coordinates", "Visibility"]);

// ── Curve ──────────────────────────────────────────────────────────────────
await page.mouse.click(700, 600);
await page.getByRole("button", { name: "Geometric shapes", exact: true }).click();
await page.waitForTimeout(700);
const curveItem = page.getByRole("button", { name: "Curve", exact: true });
const curveItemVisible = await curveItem.isVisible().catch(() => false);
check("toolbar menu shows Curve", curveItemVisible);
if (curveItemVisible) {
  await curveItem.click();
  await page.waitForTimeout(400);
  // Click-per-anchor placement: (400,400) then (800,300). Control point lands
  // near (615,410) — chord mid (600,350) pushed sideways by 0.3*half-chord.
  await page.mouse.click(400, 400);
  await page.waitForTimeout(300);
  await page.mouse.click(800, 300);
  await page.waitForTimeout(1000);
  ds = await drawings();
  const curve = ds.find((d) => d.type === "curve");
  check("curve drawn", !!curve, JSON.stringify(ds.map((d) => ({ t: d.type, pts: d.points?.length }))));
  if (curve) log(`curve points: ${JSON.stringify(curve.points)}`);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/curve-chart.png` });
  // Double-click on the curve where it passes through its control point.
  await page.mouse.dblclick(615, 410);
  await page.waitForTimeout(600);
  const ok = await shotTabs("curve", "Curve settings", ["Style", "Coordinates", "Visibility"]);
  if (!ok) {
    // Fallback: try the midpoint of the chord in case the control point missed.
    await page.keyboard.press("Escape");
    await page.mouse.dblclick(600, 350);
    await page.waitForTimeout(600);
    await shotTabs("curve", "Curve settings", ["Style", "Coordinates", "Visibility"]);
  }
}

ds = await drawings();
log(`final drawings: ${JSON.stringify(ds.map((d) => d.type))}`);
log(`errors: ${JSON.stringify(errors)}`);
const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length}/${results.length} checks passed`);
await browser.close();
process.exit(failed.length || errors.length ? 1 : 0);
