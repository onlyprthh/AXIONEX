/* Headless verification for the TradingView rebuild:
 * 1. EURUSD chart renders.
 * 2. Transparent Settings dialog opens on the Symbol tab.
 * 3. A trendline drawn on the canvas survives a page reload (autosave).
 * Run: node scripts/verify-headless.mjs  (dev server must be on :5173)
 */
import { chromium } from "playwright-core";

const BASE = "http://localhost:5173/chart/?symbol=FX:EURUSD&interval=5m";
const SHOTS = "/home/hatch/workspace/ws-shots";
const errors = [];

const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});
page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));

await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);

// (3a) Chart renders: lightweight-charts canvas present with candles drawn.
const canvas = await page.locator("canvas").first().isVisible().catch(() => false);
const legendText = await page.locator("text=EURUSD").first().isVisible().catch(() => false);
console.log("canvas visible:", canvas, "| EURUSD legend visible:", legendText);
await page.screenshot({ path: `${SHOTS}/tv-chart-eurusd.png` });

// (1) Open Settings via the top-toolbar gear and screenshot the Symbol tab.
await page.getByTitle("Settings").first().click();
await page.waitForTimeout(1200);
const dialog = page.getByRole("dialog", { name: "Settings" });
console.log("settings dialog visible:", await dialog.isVisible().catch(() => false));
const glass = await page.evaluate(() => {
  const el = document.querySelector(".tv-glass-dialog");
  if (!el) return null;
  const cs = getComputedStyle(el);
  return { backdropFilter: cs.backdropFilter, backgroundColor: cs.backgroundColor, borderRadius: cs.borderRadius };
});
console.log("glass styles:", JSON.stringify(glass));
console.log("Symbol tab pressed:", await page.getByRole("button", { name: "Symbol", exact: true }).getAttribute("aria-pressed"));
await page.screenshot({ path: `${SHOTS}/tv-settings-glass.png` });
// Switch tabs to prove the sections render.
for (const tab of ["Status line", "Scales and lines", "Canvas"]) {
  await page.getByRole("button", { name: tab, exact: true }).click();
  await page.waitForTimeout(400);
}
await page.screenshot({ path: `${SHOTS}/tv-settings-canvas.png` });
await page.getByRole("button", { name: "Cancel" }).click();
await page.waitForTimeout(500);

// (2) Draw a trendline: pick the tool, drag across the chart, reload.
await page.getByTitle("Trendline").first().click();
await page.waitForTimeout(400);
const box = await page.locator("canvas").first().boundingBox();
if (!box) throw new Error("no chart canvas box for drawing");
await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 12 });
await page.mouse.up();
await page.waitForTimeout(1500); // let the 800ms Supabase debounce + local save land
const storedBefore = await page.evaluate(() => {
  const keys = Object.keys(localStorage).filter((k) => k.startsWith("oc_drawings_"));
  return keys.map((k) => ({ key: k, count: JSON.parse(localStorage.getItem(k) ?? "[]").length }));
});
console.log("drawings in local store before reload:", JSON.stringify(storedBefore));
const statusBefore = await page.evaluate(() => document.body.innerText.match(/Saved[^\n]*/)?.[0] ?? "");
console.log("save status before reload:", JSON.stringify(statusBefore));
await page.screenshot({ path: `${SHOTS}/tv-drawing-before-reload.png` });

await page.reload({ waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);
const storedAfter = await page.evaluate(() => {
  const keys = Object.keys(localStorage).filter((k) => k.startsWith("oc_drawings_"));
  return keys.map((k) => ({ key: k, count: JSON.parse(localStorage.getItem(k) ?? "[]").length }));
});
console.log("drawings in local store after reload:", JSON.stringify(storedAfter));
await page.screenshot({ path: `${SHOTS}/tv-drawing-after-reload.png` });

console.log("console/page errors:", errors.length ? JSON.stringify(errors.slice(0, 10), null, 2) : "none");
await browser.close();
