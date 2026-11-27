/* Keyboard timeframe switching + drawing text/handles verification (demo BTCUSD).
 * Run: node scripts/verify-keyboard-drawings.mjs  (demo dev server must be on :5173)
 * Checks: digit trigger + dialog layout, Enter/Escape, custom intervals
 * 67m/1M/2D/90m/45m/7D/2W/3M loading real (aggregated) demo candles, invalid
 * input rejection, rectangle 8 handles + inline text + settings Text tab,
 * trendline Text tab, rectangle edge-drag behaviour, keyboard guard while
 * editing text. Screenshots in ~/workspace/ws-shots/.
 */
import { chromium } from "playwright-core";

const BASE = "http://localhost:5173/chart/?symbol=BTCUSD&interval=5m";
const SHOTS = "/home/hatch/workspace/ws-shots";
import fs from "node:fs";
const log = (s) => fs.writeSync(1, s + "\n");
const errors = [];
const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});
page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));

const tf = () => page.evaluate(() => localStorage.getItem("tf_BTCUSD"));
const drawings = () =>
  page.evaluate(() => JSON.parse(localStorage.getItem("oc_drawings_BTCUSD") ?? "[]"));
const legendHasPrice = () =>
  page.evaluate(() => {
    const t = document.body.innerText;
    return /BTCUSD/.test(t) && /\d[\d,]*\.\d{2}/.test(t);
  });
const dialog = () => page.getByRole("dialog", { name: "Change interval" });
const dialogInput = () => page.getByRole("textbox", { name: "Change interval" });
const helperText = async () => {
  const d = dialog();
  return (await d.locator("p").innerText().catch(() => "")).trim();
};

log("step: goto");
await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
log("step: loaded");
await page.waitForTimeout(9000);
check("chart loads with price", await legendHasPrice());
// Clear any drawings from earlier runs so the test starts clean.
await page.evaluate(() => {
  localStorage.removeItem("oc_drawings_BTCUSD");
});
log("step: reload 1");
await page.reload({ waitUntil: "domcontentloaded" });
log("step: reloaded 1");
await page.waitForTimeout(6000);

// Focus the chart, then type a digit: the dialog opens prefilled.
await page.mouse.click(700, 450);
await page.keyboard.press("4");
await page.waitForTimeout(400);
check("digit opens Change interval dialog", await dialog().isVisible().catch(() => false));
check("dialog prefilled with typed digit", (await dialogInput().inputValue().catch(() => "")) === "4");
check("helper shows 4 minutes", (await helperText()) === "4 minutes");
await page.screenshot({ path: `${SHOTS}/verify-interval-dialog.png` });
log("step: dialog boundingBox");
const box = await dialog().boundingBox().catch(() => null);
log("step: dialog box done");
check("dialog is compact (~300px wide)", !!box && Math.abs(box.width - 300) < 40, `width=${box?.width}`);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
check("Escape closes without changing timeframe", (await dialog().isVisible().catch(() => false)) === false && (await tf()) !== "4m");

// Helper: type an interval in the dialog and confirm with Enter.
async function switchInterval(keys, expectTf, expectHelper) {
  await page.mouse.click(700, 450);
  // Human typing speed: the first key opens the dialog, and the suffix key
  // must land after its input focuses — back-to-back presses can arrive
  // before React mounts the input.
  await page.keyboard.press(keys[0]);
  await page.waitForTimeout(150);
  for (const k of keys.slice(1)) await page.keyboard.press(k);
  await page.waitForTimeout(300);
  const helper = await helperText();
  check(`helper for ${keys.join("")} is "${expectHelper}"`, helper === expectHelper, `got "${helper}"`);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(3500);
  const got = await tf();
  check(`interval switches to ${expectTf}`, got === expectTf, `got ${got}`);
  check(`${expectTf} loads candles`, await legendHasPrice());
}

await switchInterval(["6", "7"], "67m", "67 minutes");
await switchInterval(["1", "M"], "1M", "1 month");
await switchInterval(["2", "D"], "2d", "2 days");
await switchInterval(["9", "0"], "90m", "90 minutes");
await switchInterval(["4", "5"], "45m", "45 minutes");
await switchInterval(["7", "D"], "7d", "7 days");
await switchInterval(["2", "W"], "2w", "2 weeks");
await switchInterval(["3", "M"], "3M", "3 months");
await page.screenshot({ path: `${SHOTS}/verify-interval-3m.png` });

// Invalid input: "0" is not an interval; Enter must not change anything.
await page.mouse.click(700, 450);
await page.keyboard.press("0");
await page.waitForTimeout(300);
check("invalid input shows error", (await helperText()).startsWith("Not an interval"));
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
check("Enter on invalid input keeps timeframe", (await tf()) === "3M");
await page.keyboard.press("Escape");

// Back to 5m for the drawing checks.
await page.mouse.click(700, 450);
await page.keyboard.press("5");
await page.waitForTimeout(300);
await page.keyboard.press("Enter");
await page.waitForTimeout(3000);
check("back to 5m", (await tf()) === "5m");

// ── Rectangle: draw, check handles + inline text ─────────────────────────
await page.keyboard.press("Alt+Shift+R");
await page.mouse.move(500, 300);
await page.mouse.down();
await page.mouse.move(800, 500, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(1200);
let ds = await drawings();
check("rectangle drawn", ds.length === 1 && ds[0].type === "rectangle", JSON.stringify(ds.map((d) => d.type)));
await page.waitForTimeout(1500); // let the canvas draw the selected handles
await page.screenshot({ path: `${SHOTS}/verify-rectangle-handles.png` });

// Click the centre text area: the inline editor opens.
await page.mouse.click(650, 400);
await page.waitForTimeout(600);
const editor = page.locator("textarea").first();
check("clicking centre opens inline text editor", await editor.isVisible().catch(() => false));
await page.screenshot({ path: `${SHOTS}/verify-rectangle-add-text.png` });
// Typing digits while editing text must NOT open the interval dialog.
await page.keyboard.type("123");
await page.waitForTimeout(300);
check("digits in text editor do not trigger interval dialog", (await dialog().isVisible().catch(() => false)) === false);
await editor.press("Escape");
await page.waitForTimeout(800);
ds = await drawings();
check("rectangle text saved as 123", ds[0]?.text === "123", `got ${JSON.stringify(ds[0]?.text)}`);

// Double-click the rectangle's body (not the centred text area — that opens
// the inline editor on a single click): settings dialog with tabs.
await page.mouse.dblclick(520, 320);
await page.waitForTimeout(600);
const settings = page.getByRole("dialog", { name: "Rectangle settings" });
check("double-click opens Rectangle settings", await settings.isVisible().catch(() => false));
check("settings has Text tab", await settings.getByRole("tab", { name: "Text" }).isVisible().catch(() => false));
await settings.getByRole("tab", { name: "Text" }).click();
await page.waitForTimeout(300);
check("Text tab shows the saved text", (await settings.getByPlaceholder("Add text").inputValue().catch(() => "")) === "123");
await page.screenshot({ path: `${SHOTS}/verify-rectangle-text-tab.png` });
// Change the font size and confirm with Ok.
await settings.locator("select").first().selectOption("16");
await settings.getByRole("button", { name: "Ok" }).click();
await page.waitForTimeout(800);
ds = await drawings();
check("font size 16 saved on Ok", ds[0]?.fontSize === 16, `got ${ds[0]?.fontSize}`);

// Edge drag: right-midpoint handle at (800, 400) moves only the right edge.
const before = await drawings().then((d) => d[0]);
await page.mouse.move(800, 400);
await page.mouse.down();
await page.mouse.move(900, 400, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(1000);
const after = await drawings().then((d) => d[0]);
check(
  "right-edge drag moves only time2",
  after.time2 > before.time2 && after.time === before.time && after.price === before.price && after.price2 === before.price2,
  `time ${before.time}->${after.time}, time2 ${before.time2}->${after.time2}, price ${before.price}->${after.price}`,
);
await page.screenshot({ path: `${SHOTS}/verify-rectangle-edge-drag.png` });

// Persistence: reload, rectangle + text + font size survive.
log("step: reload 2");
await page.reload({ waitUntil: "domcontentloaded" });
log("step: reloaded 2");
await page.waitForTimeout(6000);
ds = await drawings();
check(
  "rectangle survives reload with text + font size",
  ds.length === 1 && ds[0]?.text === "123" && ds[0]?.fontSize === 16,
  JSON.stringify(ds[0]),
);
await page.screenshot({ path: `${SHOTS}/verify-rectangle-after-reload.png` });

// ── Trendline: draw, Text tab, label ──────────────────────────────────────
await page.keyboard.press("Alt+T");
await page.mouse.move(400, 300);
await page.mouse.down();
await page.mouse.move(700, 350, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(1000);
ds = await drawings();
check("trendline drawn", ds.some((d) => d.type === "trendline"));
await page.mouse.dblclick(550, 325);
await page.waitForTimeout(600);
const tlSettings = page.getByRole("dialog", { name: "Trendline settings" });
check("double-click opens Trendline settings", await tlSettings.isVisible().catch(() => false));
await tlSettings.getByRole("tab", { name: "Text" }).click();
await page.waitForTimeout(300);
await tlSettings.getByPlaceholder("Add text").fill("QM");
await tlSettings.getByRole("button", { name: "Ok" }).click();
await page.waitForTimeout(800);
ds = await drawings();
check("trendline text QM saved", ds.find((d) => d.type === "trendline")?.text === "QM");
await page.waitForTimeout(1200);
await page.screenshot({ path: `${SHOTS}/verify-trendline-qm.png` });

log("\nerrors: " + JSON.stringify(errors, null, 2));
const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length}/${results.length} checks passed`);
await browser.close();
process.exit(failed.length || errors.length ? 1 : 0);
