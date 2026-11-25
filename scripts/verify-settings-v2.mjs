/* Headless verification for the Settings rebuild v2:
 * Screenshots each Settings tab (Symbol, Status line, Scales and lines,
 * Canvas) plus the interval, chart-type, cursor, lines and layout menus,
 * to compare against Prtha's TradingView screenshots.
 * Run: node scripts/verify-settings-v2.mjs  (dev server must be on :5173)
 */
import { chromium } from "playwright-core";

const BASE = "http://localhost:5173/chart/?symbol=FX:EURUSD&interval=5";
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

async function shot(name) {
  await page.screenshot({ path: `${SHOTS}/${name}` });
  console.log("saved", name);
}

await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);

// ── Settings tabs ──────────────────────────────────────────────────────
await page.getByTitle("Settings").first().click();
await page.waitForTimeout(1200);
const dialog = page.getByRole("dialog", { name: "Settings" });
console.log("settings dialog visible:", await dialog.isVisible().catch(() => false));
console.log("dialog title:", await dialog.locator("h2").first().textContent().catch(() => "?"));
console.log("Symbol tab pressed:", await page.getByRole("button", { name: "Symbol", exact: true }).getAttribute("aria-pressed"));
await shot("tv-settings-symbol-v2.png");

for (const [tab, file] of [
  ["Status line", "tv-settings-status-v2.png"],
  ["Scales and lines", "tv-settings-scales-v2.png"],
  ["Canvas", "tv-settings-canvas-v2.png"],
]) {
  await page.getByRole("button", { name: tab, exact: true }).click();
  await page.waitForTimeout(500);
  await shot(file);
}
await page.getByRole("button", { name: "Cancel" }).click();
await page.waitForTimeout(500);

// ── Menus (best effort: log and continue when a trigger is not found) ──
async function tryMenu(label, click, file) {
  try {
    await click();
    await page.waitForTimeout(600);
    await shot(file);
    // Close it again (Escape closes Popovers; the layout menu has its own overlay).
    await page.keyboard.press("Escape");
    await page.mouse.click(10, 500);
    await page.waitForTimeout(400);
    console.log("menu ok:", label);
  } catch (err) {
    console.log("menu FAILED:", label, String(err).split("\n")[0]);
  }
}

await tryMenu("interval", () => page.getByTitle("Chart interval").click(), "tv-menu-interval-v2.png");
await tryMenu("chart-type", () => page.getByTitle("Chart style").click(), "tv-menu-chart-type-v2.png");
await tryMenu("cursor", () => page.getByRole("button", { name: "Cursors" }).first().click(), "tv-menu-cursor-v2.png");
await tryMenu("lines", () => page.getByRole("button", { name: "Trend line tools" }).first().click(), "tv-menu-lines-v2.png");
await tryMenu("layout", () => page.getByRole("button", { name: "Unnamed" }).first().click(), "tv-menu-layout-v2.png");

// ── Symbol search ──────────────────────────────────────────────────────
try {
  await page.locator("#header-toolbar-symbol-search").click();
  await page.waitForTimeout(800);
  const box = page.getByPlaceholder("Symbol, ISIN, or CUSIP").first();
  await box.fill("EURUSD");
  await page.waitForTimeout(1500);
  await shot("tv-symbol-search-v2.png");
  await page.keyboard.press("Escape");
} catch (err) {
  console.log("symbol search FAILED:", String(err).split("\n")[0]);
}

console.log("page errors:", errors.length ? errors : "none");
await browser.close();
