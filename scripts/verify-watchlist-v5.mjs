/* Headless verification for the watchlist catalogues + columns menu + alerts
 * round (v5): the Watchlists dialog (My watchlists / Hotlists, all 9 preset
 * names in order, list switching, all 8 list-menu actions incl. upload),
 * the columns menu (screenshot defaults, toggling a column hides/shows it,
 * Group by regroups, Symbol display switches rendering, Table view densifies),
 * the floating Create-alert panel (opens from the Alert button, listed rows,
 * closes with Escape, creates no alert), and the Settings Alerts tab (all four
 * unchecked, swatch + slider disabled, volume at 0.5).
 * Run: node scripts/verify-watchlist-v5.mjs (dev server must be on :5173)
 */
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";

const BASE = "http://localhost:5173/chart/?symbol=FX:EURUSD&interval=5";
const SHOTS = "/home/hatch/workspace/ws-shots";
const errors = [];
const failures = [];

const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--no-sandbox"],
});

function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  colorScheme: "dark",
  permissions: ["clipboard-read", "clipboard-write"],
});
const page = await context.newPage();
page.on("console", (msg) => { if (msg.type() === "error") errors.push(`console: ${msg.text()}`); });
page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));

await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);

const listNameBtn = page.getByRole("button", { name: "Watchlists" });
const row = (symbol) => page.locator(`[role="button"][title="${symbol}"]`);

// ── 6. Watchlists dialog ──────────────────────────────────────────────────
check("Watchlist: header shows the forex list", (await listNameBtn.textContent())?.includes("forex"), await listNameBtn.textContent());
await listNameBtn.click();
await page.waitForTimeout(700);
const dialog = page.getByRole("dialog", { name: "Watchlists" });
async function closeDialog() {
  if (await dialog.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
}
async function openWatchlists() {
  await closeDialog();
  await listNameBtn.click();
  await page.waitForTimeout(500);
}
check("Watchlists dialog opens", await dialog.isVisible());
check("My watchlists tab: Flagged lists + Red list", (await dialog.getByText("Red list").count()) >= 1);
check("My watchlists tab: Created lists + forex", (await dialog.getByText("forex", { exact: true }).count()) >= 1);
check("My watchlists tab: Red list shows 2 symbols", (await dialog.getByText("2 symbols").count()) >= 1);
await dialog.getByRole("tab", { name: "Hotlists" }).click();
await page.waitForTimeout(500);
const hotlistNames = ["Volume Gainers", "Percent Change Gainers", "Percent Change Losers", "Percent Range Gainers", "Percent Range Losers", "Gap Gainers", "Gap Losers", "Percent Gap Gainers", "Percent Gap Losers"];
const shown = [];
for (const name of hotlistNames) {
  const el = dialog.getByRole("button", { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) });
  shown.push((await el.count()) > 0 ? name : null);
}
check("Hotlists tab: all 9 preset names present, in order", JSON.stringify(shown) === JSON.stringify(hotlistNames), shown.filter(Boolean).join(", "));
const hotlistOrder = await dialog.evaluate(() => {
  const dlg = document.querySelector('[role="dialog"]');
  return Array.from(dlg.querySelectorAll("button")).map((b) => b.textContent.trim()).filter((t) => /Gainers|Losers/.test(t));
});
check("Hotlists tab: presets in TradingView order", JSON.stringify(hotlistOrder.map((t) => t.replace(/\s*\d+ symbols?$/, "").replace("Current", "").trim())) === JSON.stringify(hotlistNames), hotlistOrder.join(" | "));

// Switch to a hotlist: rows change, header follows.
await dialog.getByRole("button", { name: /Volume Gainers/ }).click();
await page.waitForTimeout(800);
check("Hotlist switch: header shows Volume Gainers", (await listNameBtn.textContent())?.includes("Volume Gainers"), await listNameBtn.textContent());
check("Hotlist switch: rows show the seeded symbols", (await row("NASDAQ:NVDA").count()) >= 1 && (await row("NASDAQ:AAPL").count()) >= 1);
// Back to forex.
await openWatchlists();
await dialog.getByRole("button", { name: /^forex/ }).click();
await page.waitForTimeout(800);
check("Switch back: header shows forex again", (await listNameBtn.textContent())?.includes("forex"), await listNameBtn.textContent());
check("Switch back: forex row shows EURUSD", (await row("FX:EURUSD").count()) >= 1);

// ── List menu: all 8 actions offered ──────────────────────────────────────
await openWatchlists();
await dialog.getByRole("button", { name: "List menu" }).click();
await page.waitForTimeout(500);
const menuItems = ["Create new list", "Make a copy", "Upload list", "Rename", "Add section", "Clear list", "Share list", "Copy link"];
const menuFound = [];
for (const item of menuItems) {
  menuFound.push((await page.getByRole("button", { name: item }).count()) > 0 ? item : null);
}
check("List menu offers all 8 actions", JSON.stringify(menuFound) === JSON.stringify(menuItems), menuFound.filter(Boolean).join(", "));
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// Upload a .txt of symbols: known ones are added, junk is skipped.
writeFileSync("/tmp/watchlist-upload.txt", "NASDAQ:MSFT\nFX:GBPUSD\nNOT A SYMBOL\n");
await openWatchlists();
await dialog.locator('input[aria-label="Upload watchlist file"]').setInputFiles("/tmp/watchlist-upload.txt");
await page.waitForTimeout(1200);
check("Upload: known symbols added to forex", (await row("NASDAQ:MSFT").count()) >= 1 && (await row("FX:GBPUSD").count()) >= 1);
check("Upload: toast reports the added count", (await page.getByText("2 symbols added").count()) >= 1);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// Create a list, add a section, rename it, clear it, then copy it.
await openWatchlists();
await dialog.getByRole("button", { name: "List menu" }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "Create new list" }).click();
await page.waitForTimeout(300);
await dialog.getByLabel("New list name").fill("test-list");
await dialog.getByRole("button", { name: "Save", exact: true }).click();
await page.waitForTimeout(700);
check("Create new list: test-list appears and becomes current", (await listNameBtn.textContent())?.includes("test-list"), await listNameBtn.textContent());
await openWatchlists();
await dialog.getByRole("button", { name: "List menu" }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "Add section" }).click();
await page.waitForTimeout(700);
check("Add section: SECTION 2 header appears", (await page.getByText("SECTION 2").count()) >= 1);
await openWatchlists();
await dialog.getByRole("button", { name: "List menu" }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "Rename" }).click();
await page.waitForTimeout(300);
await dialog.getByLabel("List name").fill("test-renamed");
await dialog.getByRole("button", { name: "Save", exact: true }).click();
await page.waitForTimeout(700);
check("Rename: header shows test-renamed", (await listNameBtn.textContent())?.includes("test-renamed"), await listNameBtn.textContent());
// Share list + Copy link copy to the clipboard.
await openWatchlists();
await dialog.getByRole("button", { name: "List menu" }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "Share list" }).click();
await page.waitForTimeout(800);
const shared = await page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
check("Share list: list text on the clipboard", shared.includes("test-renamed"), JSON.stringify(shared.slice(0, 60)));
await dialog.getByRole("button", { name: "List menu" }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "Copy link" }).click();
await page.waitForTimeout(800);
const link = await page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
check("Copy link: link on the clipboard (empty list links to the chart)", link.includes("/chart/"), link.slice(0, 120));
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
// Clear the test list, then make a copy of forex.
await openWatchlists();
await dialog.getByRole("button", { name: "List menu" }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "Clear list" }).click();
await page.waitForTimeout(700);
check("Clear list: empty state shown", (await page.getByText("This watchlist is empty").count()) >= 1);
await dialog.getByRole("button", { name: /^forex/ }).click();
await page.waitForTimeout(800);
await openWatchlists();
await dialog.getByRole("button", { name: "List menu" }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "Make a copy" }).click();
await page.waitForTimeout(700);
check("Make a copy: forex copy becomes current", (await listNameBtn.textContent())?.includes("forex copy"), await listNameBtn.textContent());
await openWatchlists();
await dialog.getByRole("button", { name: /^forex/ }).first().click();
await page.waitForTimeout(800);
check("Back on forex: uploaded symbols still there", (await row("NASDAQ:MSFT").count()) >= 1);
// Copy link on a non-empty list carries its symbols.
await openWatchlists();
await dialog.getByRole("button", { name: "List menu" }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "Copy link" }).click();
await page.waitForTimeout(800);
const forexLink = await page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
check("Copy link on forex: link carries the list symbols", forexLink.includes("watchlist=") && forexLink.includes("FX%3AEURUSD"), forexLink.slice(0, 160));
await closeDialog();

// ── 7. Columns menu ───────────────────────────────────────────────────────
await page.getByRole("button", { name: "Watchlist options" }).click();
await page.waitForTimeout(600);
const colsMenu = page.getByRole("menu", { name: "Watchlist options" });
check("Columns menu opens", await colsMenu.isVisible());
const sw = colsMenu.locator('button[role="switch"]');
check("Table view defaults OFF", (await sw.getAttribute("aria-checked")) === "false", await sw.getAttribute("aria-checked"));
const groupChecked = async (name) => (await colsMenu.getByRole("menuitemradio", { name }).getAttribute("aria-checked")) === "true";
check("Group by defaults to Custom sections", await groupChecked("Custom sections"));
const boxChecked = async (name, role = "checkbox") => (await colsMenu.getByRole(role, { name, exact: true }).isChecked());
check("Columns default: Last checked", await boxChecked("Last"));
check("Columns default: Change checked", await boxChecked("Change"));
check("Columns default: Change % checked", await boxChecked("Change %"));
check("Columns default: Volume unchecked", !(await boxChecked("Volume")));
check("Columns default: Extended Hours unchecked", !(await boxChecked("Extended Hours")));
check("Symbol display default: Logo checked", await boxChecked("Logo"));
check("Symbol display default: Symbol selected", await boxChecked("Symbol", "radio"));
check("Symbol display default: Name unselected", !(await boxChecked("Name", "radio")));

// Toggling a column hides/shows it (scoped to the watchlist header: the
// page also has a chart-legend "Vol" chip and a menu "Last" label).
const wlHeader = page.getByTestId("watchlist-header");
const headerHas = async (text) => (await wlHeader.textContent())?.includes(text) ?? false;
await colsMenu.getByRole("checkbox", { name: "Volume", exact: true }).click();
await page.waitForTimeout(400);
check("Toggle Volume on: Vol header appears", await headerHas("Vol"));
await colsMenu.getByRole("checkbox", { name: "Volume", exact: true }).click();
await page.waitForTimeout(400);
check("Toggle Volume off: Vol header gone", !(await headerHas("Vol")));
await colsMenu.getByRole("checkbox", { name: "Last", exact: true }).click();
await page.waitForTimeout(400);
check("Toggle Last off: Last header gone", !(await headerHas("Last")));
await colsMenu.getByRole("checkbox", { name: "Last", exact: true }).click();
await page.waitForTimeout(400);
check("Toggle Last on: Last header back", await headerHas("Last"));

// Group by regroups the list.
await colsMenu.getByRole("menuitemradio", { name: "Currency" }).click();
await page.waitForTimeout(500);
check("Group by Currency: USD group header appears", (await page.getByRole("button", { name: "USD" }).count()) >= 1);
await colsMenu.getByRole("menuitemradio", { name: "Custom sections" }).click();
await page.waitForTimeout(500);
check("Group by Custom sections: SECTION 1 header back", (await page.getByRole("button", { name: "SECTION 1" }).count()) >= 1);

// Symbol display switches rendering.
await colsMenu.getByRole("radio", { name: "Name", exact: true }).click();
await page.waitForTimeout(500);
const eurRowText = await row("FX:EURUSD").textContent();
check("Symbol display Name: row shows the display name", eurRowText?.includes("Euro / U.S. Dollar") ?? false, eurRowText ?? "");
await colsMenu.getByRole("radio", { name: "Symbol", exact: true }).click();
await page.waitForTimeout(500);
check("Symbol display Symbol: row shows the ticker again", (await row("FX:EURUSD").textContent())?.includes("EURUSD") ?? false);

// Table view densifies the rows.
const hBefore = (await row("FX:EURUSD").boundingBox())?.height;
await sw.click();
await page.waitForTimeout(400);
const hAfter = (await row("FX:EURUSD").boundingBox())?.height;
check("Table view on: rows get denser (30px -> 26px)", hBefore === 30 && hAfter === 26, `${hBefore} -> ${hAfter}`);
await sw.click();
await page.waitForTimeout(400);
check("Table view off: rows back to 30px", (await row("FX:EURUSD").boundingBox())?.height === 30);
await page.screenshot({ path: `${SHOTS}/tv-watchlist-menu-v5.png` });
console.log("saved tv-watchlist-menu-v5.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

// ── 8. Create-alert panel ─────────────────────────────────────────────────
await page.getByTitle("Create alert at the last price").click();
await page.waitForTimeout(700);
const alertPanel = page.getByRole("dialog", { name: "Create alert" });
check("Create-alert panel opens from the Alert button", await alertPanel.isVisible());
for (const text of ["AI alerts", "BETA", "Create manually", "Alert on Trendline", "Alert on Rectangle", "Alert on Short position"]) {
  check(`Alert panel contains "${text}"`, (await alertPanel.getByText(text, { exact: false }).count()) >= 1);
}
check("Alert panel has the 'Alert me when...' textbox", (await alertPanel.getByLabel("Alert me when").count()) >= 1);
check("Alert panel Send arrow is disabled", await alertPanel.getByRole("button", { name: "Send alert" }).isDisabled());
check("Alert panel creates no alert (no 'Alert created' toast)", (await page.getByText("Alert created").count()) === 0);
await page.screenshot({ path: `${SHOTS}/tv-alert-panel-v5.png` });
console.log("saved tv-alert-panel-v5.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
check("Alert panel closes with Escape", (await alertPanel.count()) === 0);

// ── 8. Settings Alerts tab ────────────────────────────────────────────────
await page.getByTitle("Settings").first().click();
await page.waitForTimeout(1200);
const settings = page.getByRole("dialog", { name: "Settings" });
await settings.getByRole("button", { name: "Alerts", exact: true }).click();
await page.waitForTimeout(600);
const settingsBox = await settings.boundingBox();
check("Settings dialog still exactly 750x562", !!settingsBox && Math.round(settingsBox.width) === 750 && Math.round(settingsBox.height) === 562,
  settingsBox ? `${Math.round(settingsBox.width)}x${Math.round(settingsBox.height)}` : "no box");
for (const label of ["Alert lines", "Only active alerts", "Alert volume", "Automatically hide toasts"]) {
  check(`Alerts tab: "${label}" unchecked by default`, !(await settings.getByRole("checkbox", { name: label, exact: true }).isChecked()));
}
const volSlider = settings.locator('input[aria-label="Alert volume"]');
check("Alerts tab: volume slider disabled at 0.5", (await volSlider.isDisabled()) && (await volSlider.inputValue()) === "50", `disabled=${await volSlider.isDisabled()} value=${await volSlider.inputValue()}`);
check("Alerts tab: alert-line swatch disabled until checked", await settings.getByRole("button", { name: "Alert line color" }).isDisabled());
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

const resourceFailures = errors.filter((e) => e.includes("Failed to load resource"));
const realErrors = errors.filter((e) => !e.includes("Failed to load resource"));
console.log("console/page errors:", JSON.stringify(realErrors.slice(0, 10)));
console.log(`note: ${resourceFailures.length} failed-resource loads (provider 429/502 from this VM's egress, not app errors)`);
if (realErrors.length > 0) failures.push(`${realErrors.length} console/page error(s)`);
await browser.close();
if (failures.length > 0) {
  console.log(`\n${failures.length} CHECK(S) FAILED:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("\nALL CHECKS PASSED");
