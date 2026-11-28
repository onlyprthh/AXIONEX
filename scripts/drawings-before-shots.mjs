// BEFORE screenshots for the drawings reconstruction (area 03):
// Fibonacci Retracement, Date and Price Range, Long Position, Short Position.
// Demo mode, dev server :5174, BTCUSD 1h (demo has no forex candles).
// Opens each tool, places it, double-clicks it open, screenshots every
// settings-dialog tab. No sign-in (no gate in this demo run), no production,
// no repo edits. Failures are logged with evidence, never faked.
import { chromium } from "playwright-core";
import fs from "node:fs";

const EXE = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = "http://localhost:5174/chart/?symbol=BTCUSD&interval=60";
const SHOTS = "/home/hatch/workspace/ws-shots/drawings-before";
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function log(tool, step, ok, detail = "") {
  const line = `[${tool}] ${ok ? "PASS" : "FAIL"} ${step}${detail ? " — " + detail : ""}`;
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

async function pickTool(groupLabel, toolLabel) {
  const group = page.locator(`[title="${groupLabel}"]`).first();
  if ((await group.count()) === 0) throw new Error(`toolbar group not found: ${groupLabel}`);
  await group.click({ force: true });
  await sleep(600);
  const item = page.getByText(toolLabel, { exact: true }).first();
  await item.waitFor({ timeout: 10000 });
  await item.click({ force: true });
  await sleep(600);
}

async function openSettingsAt(x, y) {
  // Tool must be disarmed: Escape, then double-click the drawing.
  await page.keyboard.press("Escape");
  await sleep(300);
  await page.mouse.dblclick(x, y);
  await sleep(800);
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ timeout: 10000 });
  return dialog;
}

async function shotTabs(tool, prefix, dialog) {
  const tabs = await dialog.getByRole("tab").allTextContents();
  log(tool, `dialog tabs: ${JSON.stringify(tabs)}`, true);
  for (const tab of tabs) {
    const name = tab.trim().toLowerCase().replace(/\s+/g, "-");
    await dialog.getByRole("tab", { name: new RegExp(`^${tab.trim()}$`) }).click();
    await sleep(400);
    const path = `${SHOTS}/${prefix}-${name}.png`;
    await page.screenshot({ path });
    log(tool, `tab screenshot ${path}`, true);
  }
  return tabs;
}

async function deleteViaDialog(dialog) {
  await dialog.getByRole("button", { name: "Delete" }).click();
  await sleep(600);
}

try {
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
  await sleep(4000);
  const state = await page.evaluate(() => ({
    gate: (document.body.innerText ?? "").includes("Sign in with Google"),
    canvas: document.querySelectorAll("canvas").length,
    text: (document.body.innerText ?? "").replace(/\s+/g, " ").slice(0, 150),
  }));
  console.log("[boot]", JSON.stringify(state));
  log("boot", "workstation loads (no gate, canvas present)", !state.gate && state.canvas > 0, `canvases=${state.canvas}`);
  if (state.gate || state.canvas === 0) throw new Error("workstation did not load; aborting");

  // ── 1. Fibonacci Retracement (drag tool) ──────────────────────────────
  try {
    await pickTool("Gann and Fibonacci tools", "Fib retracement");
    await page.mouse.move(500, 300);
    await page.mouse.down();
    await page.mouse.move(1300, 650, { steps: 12 });
    await page.mouse.up();
    await sleep(1000);
    await page.screenshot({ path: `${SHOTS}/fib-chart.png` });
    const dialog = await openSettingsAt(900, 475);
    log("fib", "settings dialog opened", true, (await dialog.getAttribute("aria-label")) ?? "");
    await shotTabs("fib", "fib", dialog);
    await deleteViaDialog(dialog);
  } catch (e) {
    log("fib", "FAILED", false, String(e).slice(0, 300));
    await page.screenshot({ path: `${SHOTS}/fib-FAILURE.png` }).catch(() => {});
    await page.keyboard.press("Escape");
  }

  // ── 2. Date and Price Range (click-click point tool) ──────────────────
  try {
    await pickTool("Forecasting and measurement tools", "Date and price range");
    await page.mouse.click(600, 350);
    await sleep(400);
    await page.mouse.click(1200, 600);
    await sleep(1000);
    await page.screenshot({ path: `${SHOTS}/date-price-range-chart.png` });
    const dialog = await openSettingsAt(900, 475);
    log("date-price-range", "settings dialog opened", true, (await dialog.getAttribute("aria-label")) ?? "");
    await shotTabs("date-price-range", "date-price-range", dialog);
    await deleteViaDialog(dialog);
  } catch (e) {
    log("date-price-range", "FAILED", false, String(e).slice(0, 300));
    await page.screenshot({ path: `${SHOTS}/date-price-range-FAILURE.png` }).catch(() => {});
    await page.keyboard.press("Escape");
  }

  // ── 3. Long Position (one-click tool) ─────────────────────────────────
  try {
    await pickTool("Forecasting and measurement tools", "Long position");
    await page.mouse.click(900, 450);
    await sleep(1000);
    await page.screenshot({ path: `${SHOTS}/long-chart.png` });
    const dialog = await openSettingsAt(900, 450);
    log("long", "settings dialog opened", true, (await dialog.getAttribute("aria-label")) ?? "");
    await shotTabs("long", "long", dialog);
    await deleteViaDialog(dialog);
  } catch (e) {
    log("long", "FAILED", false, String(e).slice(0, 300));
    await page.screenshot({ path: `${SHOTS}/long-FAILURE.png` }).catch(() => {});
    await page.keyboard.press("Escape");
  }

  // ── 4. Short Position (one-click tool) ────────────────────────────────
  try {
    await pickTool("Forecasting and measurement tools", "Short position");
    await page.mouse.click(900, 450);
    await sleep(1000);
    await page.screenshot({ path: `${SHOTS}/short-chart.png` });
    const dialog = await openSettingsAt(900, 450);
    log("short", "settings dialog opened", true, (await dialog.getAttribute("aria-label")) ?? "");
    await shotTabs("short", "short", dialog);
    await deleteViaDialog(dialog);
  } catch (e) {
    log("short", "FAILED", false, String(e).slice(0, 300));
    await page.screenshot({ path: `${SHOTS}/short-FAILURE.png` }).catch(() => {});
    await page.keyboard.press("Escape");
  }

  console.log("[console errors]", JSON.stringify(consoleErrors.slice(0, 5)));
  console.log("[page errors]", JSON.stringify(pageErrors.slice(0, 5)));
} finally {
  await browser.close();
}
const failed = results.filter((r) => r.includes(" FAIL ")).length;
console.log(`DONE: ${results.length} lines, ${failed} failures`);
fs.writeFileSync(`${SHOTS}/run-log.txt`, results.join("\n") + "\n");
process.exit(failed ? 1 : 0);
