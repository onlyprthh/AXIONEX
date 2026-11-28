// AFTER screenshots for drawings-recon area 02 (Trendline / Rectangle / Curve).
// Run: node scripts/verify-drawings-after-02.mjs
// Requires the demo dev server on :5173 (VITE_DATA_PROVIDERS=demo npm run dev -- --port 5173).
// Mirrors verify-drawings-before-02.mjs, plus checks for the new behaviours:
// trendline "+ Add text" placeholder + inline editor, stats controls, live
// coordinate preview, rectangle fill actually changing, curve control points
// stored separately (points=[a,b] + controlPoints=[c]) with 2 axis pills.
import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = process.env.VERIFY_BASE || "http://localhost:5173/chart/?symbol=BTCUSD&interval=5m";
const SHOTS = "/home/hatch/workspace/ws-shots/drawings-after";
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
await page.mouse.click(700, 450);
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
// Style tab: stats controls exist.
await page.mouse.dblclick(550, 325);
await page.waitForTimeout(600);
let dlg = page.getByRole("dialog", { name: "Trendline settings" });
check("trendline: Show statistics control present", await dlg.getByRole("checkbox", { name: "Show statistics" }).isVisible().catch(() => false));
await dlg.getByRole("checkbox", { name: "Show statistics" }).click();
await page.waitForTimeout(300);
check("trendline: Stats position select appears when stats on", await page.getByLabel("Stats position").isVisible().catch(() => false));
check("trendline: per-field stats toggles appear", await dlg.getByRole("checkbox", { name: "Bars" }).isVisible().catch(() => false));
await page.screenshot({ path: `${SHOTS}/trendline-style.png` });
// Text tab: Background / Border rows.
await dlg.getByRole("tab", { name: "Text" }).click();
await page.waitForTimeout(350);
check("trendline: Text tab has Background row", await page.getByLabel("Background").isVisible().catch(() => false));
check("trendline: Text tab has Border row", await page.getByLabel("Border").isVisible().catch(() => false));
await page.screenshot({ path: `${SHOTS}/trendline-text.png` });
// Coordinates tab: human date input + live preview (chart moves before Ok).
await dlg.getByRole("tab", { name: "Coordinates" }).click();
await page.waitForTimeout(350);
check("trendline: human Date 1 input present", await page.getByLabel("Date 1").isVisible().catch(() => false));
await page.screenshot({ path: `${SHOTS}/trendline-coordinates.png` });
await dlg.getByRole("tab", { name: "Visibility" }).click();
await page.waitForTimeout(350);
await page.screenshot({ path: `${SHOTS}/trendline-visibility.png` });
// Cancel reverts the live preview: stats must NOT be saved.
await dlg.getByRole("button", { name: "Cancel" }).click();
await page.waitForTimeout(500);
ds = await drawings();
check("trendline: Cancel reverts stats (showStats not saved)", ds.find((d) => d.type === "trendline")?.showStats !== true);
// Reopen, enable stats, Ok commits.
await page.mouse.dblclick(550, 325);
await page.waitForTimeout(600);
dlg = page.getByRole("dialog", { name: "Trendline settings" });
await dlg.getByRole("checkbox", { name: "Show statistics" }).click();
await dlg.getByRole("button", { name: "Ok" }).click();
await page.waitForTimeout(600);
ds = await drawings();
check("trendline: Ok commits showStats", ds.find((d) => d.type === "trendline")?.showStats === true);
await page.screenshot({ path: `${SHOTS}/trendline-stats-on.png` });
// Inline text: click the "+ Add text" placeholder, which sits just above
// the line's right end (single click on the selected trendline's label).
await page.mouse.click(665, 325);
await page.waitForTimeout(600);
const editor = page.locator("textarea").first();
const editorVisible = await editor.isVisible().catch(() => false);
check("trendline: clicking label opens inline editor", editorVisible);
if (editorVisible) {
  await page.keyboard.type("like this one");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
  ds = await drawings();
  check("trendline: inline text saved", ds.find((d) => d.type === "trendline")?.text === "like this one", JSON.stringify(ds.find((d) => d.type === "trendline")?.text));
  await page.screenshot({ path: `${SHOTS}/trendline-inline-text.png` });
}

// ── Rectangle ──────────────────────────────────────────────────────────────
await page.mouse.click(700, 600);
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
await page.mouse.dblclick(520, 320);
await page.waitForTimeout(600);
await shotTabs("rectangle", "Rectangle settings", ["Style", "Text", "Coordinates", "Visibility"]);
// Fill actually changes: reopen Style, set fill colour green + opacity 0.5.
await page.mouse.dblclick(520, 320);
await page.waitForTimeout(600);
dlg = page.getByRole("dialog", { name: "Rectangle settings" });
const colorInputs = dlg.locator('input[type="color"]');
await colorInputs.nth(1).fill("#00ff00");
const range = dlg.locator('input[type="range"]');
await range.fill("0.5");
await dlg.getByRole("button", { name: "Ok" }).click();
await page.waitForTimeout(600);
ds = await drawings();
const rect = ds.find((d) => d.type === "rectangle");
check("rectangle: fill colour/opacity saved", rect?.fillColor === "#00ff00" && rect?.fillOpacity === 0.5, JSON.stringify({ c: rect?.fillColor, o: rect?.fillOpacity }));
await page.screenshot({ path: `${SHOTS}/rectangle-fill-changed.png` });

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
  await page.mouse.click(400, 400);
  await page.waitForTimeout(300);
  await page.mouse.click(800, 300);
  await page.waitForTimeout(1000);
  ds = await drawings();
  const curve = ds.find((d) => d.type === "curve");
  check("curve drawn", !!curve, JSON.stringify(ds.map((d) => ({ t: d.type, pts: d.points?.length }))));
  if (curve) {
    log(`curve stored: points=${JSON.stringify(curve.points)} controlPoints=${JSON.stringify(curve.controlPoints)} time2=${curve.time2} price2=${curve.price2}`);
    check("curve: points hold only the 2 anchors", curve.points?.length === 2);
    check("curve: controlPoints separate (1)", curve.controlPoints?.length === 1);
    check("curve: time2/price2 mirror anchor b, not the control point",
      curve.time2 === curve.points[1].time && curve.price2 === curve.points[1].price);
  }
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/curve-chart.png` });
  await page.mouse.dblclick(615, 410);
  await page.waitForTimeout(600);
  let ok = await shotTabs("curve", "Curve settings", ["Style", "Coordinates", "Visibility"]);
  if (!ok) {
    await page.keyboard.press("Escape");
    await page.mouse.dblclick(600, 350);
    await page.waitForTimeout(600);
    ok = await shotTabs("curve", "Curve settings", ["Style", "Coordinates", "Visibility"]);
  }
  if (ok) {
    // Coordinates tab labels the control point (reopen to check).
    await page.mouse.dblclick(615, 410);
    await page.waitForTimeout(600);
    dlg = page.getByRole("dialog", { name: "Curve settings" });
    await dlg.getByRole("tab", { name: "Coordinates" }).click();
    await page.waitForTimeout(350);
    check("curve: Coordinates labels Control point 1", await dlg.getByText("Control point 1").isVisible().catch(() => false));
    check("curve: Coordinates labels Anchor 1", await dlg.getByText("Anchor 1").isVisible().catch(() => false));
    await page.screenshot({ path: `${SHOTS}/curve-coordinates-labelled.png` });
    await dlg.getByRole("button", { name: "Ok" }).click();
    await page.waitForTimeout(400);
  }
}

ds = await drawings();
log(`final drawings: ${JSON.stringify(ds.map((d) => d.type))}`);
log(`errors: ${JSON.stringify(errors)}`);
const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length}/${results.length} checks passed`);
await browser.close();
process.exit(failed.length || errors.length ? 1 : 0);
