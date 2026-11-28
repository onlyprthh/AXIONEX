// AFTER screenshots for drawings-recon areas 03 + 04:
// Fibonacci Retracement, Date and Price Range, Long/Short Position,
// FRVP / AVP volume profiles — verifying the Implementer-2 batch.
// Demo mode, dev server :5175, BTCUSD 1h. No sign-in, no production,
// no repo edits. Failures are logged with evidence, never faked.
// Run: node scripts/verify-drawings-after-03-04.mjs
import { chromium } from "playwright-core";
import fs from "node:fs";

const EXE = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = process.env.VERIFY_BASE || "http://localhost:5175/chart/?symbol=BTCUSD&interval=1h";
const SHOTS = "/home/hatch/workspace/ws-shots/drawings-after";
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

const drawings = () => page.evaluate(() => JSON.parse(localStorage.getItem("oc_drawings_BTCUSD") ?? "[]"));
async function waitForDrawing(type, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ds = await drawings();
    if (ds.some((d) => d.type === type)) return ds;
    await sleep(400);
  }
  return drawings();
}

async function pickTool(groupTitle, toolLabel) {
  const group = page.locator(`[title="${groupTitle}"]`).first();
  if ((await group.count()) === 0) throw new Error(`toolbar group not found: ${groupTitle}`);
  await group.click({ force: true });
  await sleep(600);
  const item = page.getByText(toolLabel, { exact: true }).first();
  await item.waitFor({ timeout: 10000 });
  await item.click({ force: true });
  await sleep(600);
}

async function openSettingsAt(x, y) {
  await page.keyboard.press("Escape");
  await sleep(300);
  await page.mouse.dblclick(x, y);
  await sleep(800);
  const dialog = page.getByRole("dialog");
  try {
    await dialog.waitFor({ timeout: 6000 });
    return dialog;
  } catch {
    return null;
  }
}

// Fallback when a double-click lands on another drawing: the floating
// toolbar gear opens the selected drawing's settings dialog.
async function openSettingsViaToolbar() {
  const toolbar = page.getByRole("toolbar", { name: "Drawing toolbar" });
  if (!(await toolbar.isVisible().catch(() => false))) return null;
  await toolbar.getByRole("button", { name: "Settings", exact: true }).click();
  await sleep(700);
  const dialog = page.getByRole("dialog");
  try {
    await dialog.waitFor({ timeout: 6000 });
    return dialog;
  } catch {
    return null;
  }
}

async function openSettings(x, y) {
  return (await openSettingsAt(x, y)) ?? (await openSettingsViaToolbar());
}

// Profiles: the dblclick hit-box is the rendered hi/lo band, not the drag
// rectangle, so a dblclick is geometry-fragile. The floating toolbar gear
// works while the just-committed drawing is selected — use it first.
async function openProfileSettings() {
  const viaGear = await openSettingsViaToolbar();
  if (viaGear) return viaGear;
  return openSettingsAt(700, 325) ?? openSettingsAt(450, 325);
}

async function removeDrawings(...types) {
  await page.evaluate((ts) => {
    const ds = JSON.parse(localStorage.getItem("oc_drawings_BTCUSD") ?? "[]");
    localStorage.setItem("oc_drawings_BTCUSD", JSON.stringify(ds.filter((d) => !ts.includes(d.type))));
  }, types);
  // Reload so the app's in-memory drawings do not re-save the removed ones.
  await page.reload({ waitUntil: "networkidle" });
  await sleep(4000);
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
  }));
  log("boot", "workstation loads (no gate, canvas present)", !state.gate && state.canvas > 0, `canvases=${state.canvas}`);
  if (state.gate || state.canvas === 0) throw new Error("workstation did not load; aborting");
  await page.evaluate(() => localStorage.removeItem("oc_drawings_BTCUSD"));
  await page.reload({ waitUntil: "networkidle" });
  await sleep(5000);

  // ── 1. Fibonacci Retracement ────────────────────────────────────────
  try {
    await pickTool("Gann and Fibonacci tools", "Fib retracement");
    await page.mouse.move(500, 300);
    await page.mouse.down();
    await page.mouse.move(1300, 650, { steps: 12 });
    await page.mouse.up();
    await sleep(1000);
    let ds = await waitForDrawing("fibonacci");
    log("fib", "fib drawn", ds.some((d) => d.type === "fibonacci"));
    await page.screenshot({ path: `${SHOTS}/fib-chart.png` });
    const dialog = await openSettings(900, 475);
    if (!dialog) throw new Error("fib settings dialog did not open (dblclick + toolbar gear)");
    const title = (await dialog.getAttribute("aria-label")) ?? "";
    log("fib", "settings dialog opens", title === "Fib retracement settings", title);
    // F1: per-level width + line style on 0.618 only.
    const row = dialog.locator('div:has(> div > input[aria-label="Ratio 0.618"])');
    await row.locator('[title="1px"]').click();
    await row.locator('[title="dashed"]').click();
    log("fib", "per-level width 1px + dashed set on 0.618", true);
    // F2: background toggle off.
    await dialog.getByLabel("Background", { exact: true }).click();
    log("fib", "background toggle off", true);
    // F3: add a custom level, then remove it for good.
    await dialog.getByLabel("Custom Fibonacci level").fill("0.75");
    await dialog.getByRole("button", { name: "Add level" }).click();
    await sleep(300);
    const removeBtn = dialog.getByRole("button", { name: "Remove level 0.75" });
    log("fib", "custom level 0.75 added (remove button appears)", await removeBtn.isVisible().catch(() => false));
    await removeBtn.click();
    await sleep(300);
    await shotTabs("fib", "fib", dialog);
    await dialog.getByRole("button", { name: "Ok" }).click();
    await sleep(600);
    ds = await drawings();
    const fib = ds.find((d) => d.type === "fibonacci");
    log("fib", "0.618 style round-trips (width 1, dashed)", fib?.fibLevelStyles?.["0.618"]?.width === 1 && fib?.fibLevelStyles?.["0.618"]?.lineStyle === "dashed", JSON.stringify(fib?.fibLevelStyles));
    log("fib", "background stays off after Ok", fib?.fibShowBackground === false, String(fib?.fibShowBackground));
    log("fib", "removed custom level does not resurrect", !(fib?.fibLevels ?? []).includes(0.75), JSON.stringify(fib?.fibLevels));
    await page.screenshot({ path: `${SHOTS}/fib-chart-nobg.png` });
    // Reopen: the removed level must still be gone.
    const dialog2 = await openSettings(900, 475);
    if (!dialog2) throw new Error("fib settings dialog did not reopen");
    log("fib", "reopened dialog has no 0.75 level", (await dialog2.getByLabel("Remove level 0.75").count()) === 0);
    await deleteViaDialog(dialog2);
  } catch (e) {
    await removeDrawings("fibonacci");
    log("fib", "FAILED", false, String(e).slice(0, 300));
    await page.screenshot({ path: `${SHOTS}/fib-FAILURE.png` }).catch(() => {});
    await page.keyboard.press("Escape");
  }

  // ── 2. Date and Price Range ─────────────────────────────────────────
  try {
    await pickTool("Forecasting and measurement tools", "Date and price range");
    await page.mouse.click(600, 350);
    await sleep(400);
    await page.mouse.click(1200, 600);
    await sleep(1000);
    let ds = await waitForDrawing("datepricerange");
    log("date-price-range", "range drawn", ds.some((d) => d.type === "datepricerange"));
    await page.screenshot({ path: `${SHOTS}/date-price-range-chart.png` });
    const dialog = await openSettings(900, 475);
    if (!dialog) throw new Error("range settings dialog did not open");
    const title = (await dialog.getAttribute("aria-label")) ?? "";
    log("date-price-range", "settings dialog opens", title === "Date and price range settings", title);
    const fontSize = dialog.getByLabel("Statistics font size");
    log("date-price-range", "statistics font size control present", await fontSize.isVisible().catch(() => false));
    await shotTabs("date-price-range", "date-price-range", dialog);
    await deleteViaDialog(dialog);
  } catch (e) {
    await removeDrawings("datepricerange");
    log("date-price-range", "FAILED", false, String(e).slice(0, 300));
    await page.screenshot({ path: `${SHOTS}/date-price-range-FAILURE.png` }).catch(() => {});
    await page.keyboard.press("Escape");
  }

  // ── 3. Long Position ────────────────────────────────────────────────
  try {
    await pickTool("Forecasting and measurement tools", "Long position");
    await page.mouse.click(900, 450);
    await sleep(1000);
    let ds = await waitForDrawing("position");
    const pos = ds.find((d) => d.type === "position");
    log("long", "long position drawn", !!pos, JSON.stringify(pos ? { price: pos.price, stop: pos.stopPrice, target: pos.targetPrice } : null));
    await page.screenshot({ path: `${SHOTS}/long-chart.png` });
    const dialog = await openSettings(900, 450);
    if (!dialog) throw new Error("long settings dialog did not open");
    const title = (await dialog.getAttribute("aria-label")) ?? "";
    log("long", "settings dialog opens", title === "Long position settings", title);
    const tabs = await dialog.getByRole("tab").allTextContents();
    log("long", "Inputs tab present (default)", tabs.includes("Inputs"));
    const pv = dialog.getByLabel("Point value");
    log("long", "Point value row present", await pv.isVisible().catch(() => false));
    // P1: set Point value 0.5.
    await pv.fill("0.5");
    // P4: an invalid profit level (below entry for a long) shows an inline
    // error and must not patch.
    const entry = Number(await dialog.getByLabel("Entry price").inputValue());
    const origTarget = Number(await dialog.getByLabel("Profit level").inputValue());
    await dialog.getByLabel("Profit level").fill(String(entry - 1000));
    await page.keyboard.press("Tab");
    await sleep(400);
    const alert = dialog.getByRole("alert");
    log("long", "invalid profit level shows an inline error", await alert.isVisible().catch(() => false), await alert.textContent().catch(() => ""));
    await shotTabs("long", "long", dialog);
    await dialog.getByRole("button", { name: "Ok" }).click();
    await sleep(600);
    ds = await drawings();
    const saved = ds.find((d) => d.type === "position");
    log("long", "Point value 0.5 saved", saved?.pointValue === 0.5, String(saved?.pointValue));
    log("long", "invalid profit did not patch target", saved?.targetPrice === origTarget, `target ${saved?.targetPrice} vs ${origTarget}`);
    await page.screenshot({ path: `${SHOTS}/long-chart-pointvalue.png` });
    await deleteViaDialog(await openSettings(900, 450));
  } catch (e) {
    await removeDrawings("position");
    log("long", "FAILED", false, String(e).slice(0, 300));
    await page.screenshot({ path: `${SHOTS}/long-FAILURE.png` }).catch(() => {});
    await page.keyboard.press("Escape");
  }

  // ── 4. Short Position ───────────────────────────────────────────────
  try {
    await pickTool("Forecasting and measurement tools", "Short position");
    await page.mouse.click(900, 450);
    await sleep(1000);
    let ds = await waitForDrawing("position");
    log("short", "short position drawn", ds.some((d) => d.type === "position" && d.side === "short"));
    await page.screenshot({ path: `${SHOTS}/short-chart.png` });
    const dialog = await openSettings(900, 450);
    if (!dialog) throw new Error("short settings dialog did not open");
    const title = (await dialog.getAttribute("aria-label")) ?? "";
    log("short", "settings dialog opens", title === "Short position settings", title);
    log("short", "Point value row present", await dialog.getByLabel("Point value").isVisible().catch(() => false));
    await shotTabs("short", "short", dialog);
    await deleteViaDialog(dialog);
  } catch (e) {
    await removeDrawings("position");
    log("short", "FAILED", false, String(e).slice(0, 300));
    await page.screenshot({ path: `${SHOTS}/short-FAILURE.png` }).catch(() => {});
    await page.keyboard.press("Escape");
  }

  // ── 5. FRVP — drag must commit on mouse-up (P1) ─────────────────────
  try {
    await pickTool("Forecasting and measurement tools", "Fixed range volume profile");
    await page.mouse.move(400, 300);
    await page.mouse.down();
    await page.mouse.move(800, 350, { steps: 12 });
    await page.mouse.up();
    // THE P1 probe: no further click — the drawing must already be stored.
    await sleep(1200);
    let ds = await drawings();
    const frvp = ds.find((d) => d.type === "frvp");
    log("frvp", "drag commits on mouse-up (no second click)", !!frvp, JSON.stringify(ds.map((d) => d.type)));
    if (frvp) {
      log("frvp", "drag end is point 2", frvp.time2 != null && frvp.time2 !== frvp.time, `t1=${frvp.time} t2=${frvp.time2}`);
    }
    await sleep(800);
    await page.screenshot({ path: `${SHOTS}/frvp-chart.png` });
    const dialog = await openProfileSettings();
    if (!dialog) throw new Error("frvp settings dialog did not open (toolbar gear + dblclick)");
    const title = (await dialog.getAttribute("aria-label")) ?? "";
    log("frvp", "settings dialog opens", title === "Fixed range volume profile settings", title);
    const tabs = await dialog.getByRole("tab").allTextContents();
    log("frvp", "Inputs tab present (default)", tabs.includes("Inputs"));
    const rows = dialog.getByLabel("Rows");
    log("frvp", "Inputs tab has Rows", await rows.isVisible().catch(() => false), await rows.inputValue().catch(() => ""));
    log("frvp", "Inputs tab has Volume mode", await dialog.getByLabel("Volume mode").isVisible().catch(() => false));
    await shotTabs("frvp", "frvp", dialog);
    // Style tab must show real profile colours, not dead line controls.
    const styleTab = dialog.getByRole("tab", { name: "Style" });
    await styleTab.click();
    await sleep(400);
    const styleText = (await dialog.innerText()).replace(/\s+/g, " ");
    log("frvp", "Style tab shows profile colours, no dead Width", styleText.includes("Up rows") && styleText.includes("VAH line") && !/\bWidth\b/.test(styleText), styleText.slice(0, 200));
    await dialog.getByRole("button", { name: "Ok" }).click();
    await sleep(500);
    await removeDrawings("frvp");
  } catch (e) {
    await removeDrawings("frvp");
    log("frvp", "FAILED", false, String(e).slice(0, 300));
    await page.screenshot({ path: `${SHOTS}/frvp-FAILURE.png` }).catch(() => {});
    await page.keyboard.press("Escape");
  }

  // ── 6. AVP ───────────────────────────────────────────────────────────
  try {
    await pickTool("Forecasting and measurement tools", "Anchored volume profile");
    await page.mouse.click(700, 350);
    await sleep(1200);
    let ds = await waitForDrawing("avp");
    log("avp", "avp drawn", ds.some((d) => d.type === "avp"));
    await sleep(800);
    await page.screenshot({ path: `${SHOTS}/avp-chart.png` });
    const dialog = await openProfileSettings();
    if (!dialog) throw new Error("avp settings dialog did not open (toolbar gear + dblclick)");
    const title = (await dialog.getAttribute("aria-label")) ?? "";
    log("avp", "settings dialog opens", title === "Anchored volume profile settings", title);
    const tabs = await dialog.getByRole("tab").allTextContents();
    log("avp", "Inputs tab present (default)", tabs.includes("Inputs"));
    log("avp", "Inputs tab has Rows", await dialog.getByLabel("Rows").isVisible().catch(() => false));
    await shotTabs("avp", "avp", dialog);
    await deleteViaDialog(dialog);
  } catch (e) {
    await removeDrawings("avp");
    log("avp", "FAILED", false, String(e).slice(0, 300));
    await page.screenshot({ path: `${SHOTS}/avp-FAILURE.png` }).catch(() => {});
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
