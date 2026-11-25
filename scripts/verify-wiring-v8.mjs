// Step-4 wiring verification (v8) — the controls the audit found dead and
// wired: Symbol/PDC/High-Low/Bid-Ask line width+style, Session-breaks
// colour/width/style, Trading buy/sell buttons + positions/orders gate,
// Events news-overlay sync. Drives the UI exactly as Prtha does (dialog +
// pickers, no direct pref writes). Demo server only (live providers are
// blocked from this VM).
import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = process.env.VERIFY_BASE || "http://localhost:5174/chart/?symbol=BTCUSD&interval=5";
const SHOTS = process.env.SHOTS_DIR || "/home/hatch/workspace/ws-shots";
const browser = await chromium.launch({ headless: true });

let failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  else { console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); failures.push(name); }
}

const UPPER = { x0: 60, x1: 1480, y0: 60, y1: 700 };
// Taller pane (above the volume bars, which start ~y870): the PDC line
// sits low in the pane (near the bottom of the visible price range) and
// hovers right at UPPER's y=700 edge, so it is measured here instead.
const TALL = { x0: 60, x1: 1480, y0: 60, y1: 870 };
const IS_RED = (r, g, b, a) => a > 200 && r > 200 && g < 110 && b < 110;
const IS_GREEN = (r, g, b, a) => a > 200 && r < 90 && g > 110 && g < 180 && b > 110 && b < 170;
const IS_DARK = (r, g, b, a) => a > 200 && r < 80 && g < 80 && b < 90;

/** Max run of consecutive rows (in the upper pane) with >threshold px of
 * the predicate colour — the thickness of a horizontal line. */
async function maxRowRun(page, predName, threshold = 400, region = UPPER) {
  return await page.evaluate(({ x0, x1, y0, y1, predName, threshold }) => {
    const preds = {
      red: (r, g, b, a) => a > 200 && r > 200 && g < 110 && b < 110,
      green: (r, g, b, a) => a > 200 && r < 90 && g > 110 && g < 180 && b > 110 && b < 170,
      dark: (r, g, b, a) => a > 200 && r < 80 && g < 80 && b < 90,
    };
    const pred = preds[predName];
    let best = 0, run = 0;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width < 800 || r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const sx = cv.width / r.width, sy = cv.height / r.height;
      for (let y = y0; y <= y1; y++) {
        const cy = Math.round((y - r.y) * sy);
        if (cy < 0 || cy >= cv.height) continue;
        const xa = Math.round((x0 - r.x) * sx), xb = Math.round((x1 - r.x) * sx);
        const img = ctx.getImageData(xa, cy, xb - xa, 1).data;
        let n = 0;
        for (let i = 0; i < img.length; i += 4) if (pred(img[i], img[i + 1], img[i + 2], img[i + 3])) n++;
        if (n > threshold) { run++; best = Math.max(best, run); }
        else run = 0;
      }
    }
    return best;
  }, { ...region, predName, threshold });
}

/** Max run of consecutive columns with >threshold px of the predicate
 * colour — the thickness of a vertical line (session breaks). */
async function maxColRun(page, predName, threshold = 200) {
  return await page.evaluate(({ x0, x1, y0, y1, predName, threshold }) => {
    const preds = {
      red: (r, g, b, a) => a > 200 && r > 200 && g < 110 && b < 110,
    };
    const pred = preds[predName];
    let best = 0, run = 0;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width < 800 || r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const sx = cv.width / r.width, sy = cv.height / r.height;
      for (let x = x0; x <= x1; x++) {
        const cx = Math.round((x - r.x) * sx);
        if (cx < 0 || cx >= cv.width) continue;
        const ya = Math.round((y0 - r.y) * sy), yb = Math.round((y1 - r.y) * sy);
        const img = ctx.getImageData(cx, ya, 1, yb - ya).data;
        let n = 0;
        for (let i = 0; i < img.length; i += 4) if (pred(img[i], img[i + 1], img[i + 2], img[i + 3])) n++;
        if (n > threshold) { run++; best = Math.max(best, run); }
        else run = 0;
      }
    }
    return best;
  }, { ...UPPER, predName, threshold });
}

async function readPrefs(page) {
  return await page.evaluate(() => {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("trader_prefs:")) { try { Object.assign(out, JSON.parse(localStorage.getItem(k))); } catch { /* ignore */ } }
    }
    return out;
  });
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("pageerror", (err) => console.log("PAGEERROR:", String(err).slice(0, 300)));
await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);
const dialog = () => page.getByRole("dialog", { name: "Settings" });
const openSettings = async () => { await page.getByTitle("Settings").first().click(); await page.waitForTimeout(1200); };
const closeOk = async () => { await dialog().getByRole("button", { name: "Ok" }).click(); await page.waitForTimeout(500); };

// ── 1. Symbol label line: width 4 + solid ─────────────────────────────
console.log("\n== 1. Symbol label line width/style ==");
const darkBase = await maxRowRun(page, "dark");
console.log(`dark row run at default (dotted 1px): ${darkBase}`);
await openSettings();
await dialog().getByRole("button", { name: "Scales and lines", exact: true }).click();
await page.waitForTimeout(500);
// The Symbol row's Swatch opens the line picker (colour + opacity + thickness + line style).
await dialog().getByLabel("Symbol price label color").click();
await page.waitForTimeout(600);
const picker = page.locator("[data-tv-popup]").last();
// Thickness + Line style are toggle buttons (aria-pressed), not radios.
const thickCount = await picker.getByRole("button", { name: /Line thickness/ }).count();
const styleCount = await picker.getByRole("button", { name: /Line style/ }).count();
console.log(`picker thickness buttons: ${thickCount}, style buttons: ${styleCount}`);
check("1a-pre. Picker offers Thickness 1-4 + Line style", thickCount === 4 && styleCount === 3, `thick=${thickCount} style=${styleCount}`);
await picker.getByRole("button", { name: "Line thickness 4px" }).click(); await page.waitForTimeout(300);
await picker.getByRole("button", { name: "Line style Solid" }).click(); await page.waitForTimeout(300);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
const symPrefs = await readPrefs(page);
console.log(`stored symbol label line: w=${symPrefs.symbolLabelLineWidth} style=${symPrefs.symbolLabelLineStyle}`);
check("1a. Dialog stored Symbol label line 4/solid", symPrefs.symbolLabelLineWidth === "4" && symPrefs.symbolLabelLineStyle === "solid", `w=${symPrefs.symbolLabelLineWidth} style=${symPrefs.symbolLabelLineStyle}`);
await closeOk();
const darkThick = await maxRowRun(page, "dark");
console.log(`dark row run at 4px solid: ${darkThick}`);
check("1b. Last-price line is thick + solid live", darkThick >= 3, `run=${darkThick} (was ${darkBase})`);
await page.screenshot({ path: `${SHOTS}/tv-symbol-line-v8.png` });

// ── 2. Prev-day-close line: mode + red + width 4 + solid ──────────────
console.log("\n== 2. Previous-day-close line ==");
await openSettings();
await dialog().getByRole("button", { name: "Scales and lines", exact: true }).click();
await page.waitForTimeout(500);
await dialog().getByRole("combobox", { name: "Previous day close" }).click();
await page.waitForTimeout(400);
const pdcMenu = page.locator("[data-tv-popup]").last();
// CheckMenu is multi-select: "Value, line" is only the summary on the
// button — the menu items are "Value" and "Line" (separate checkboxes).
// Click both; the menu stays open between clicks.
for (const item of ["Value", "Line"]) {
  const box = pdcMenu.getByRole("checkbox", { name: item, exact: true });
  if (await box.count()) { await box.first().click(); await page.waitForTimeout(300); }
}
await dialog().getByLabel("Previous day close color").click();
await page.waitForTimeout(600);
const pdcPicker = page.locator("[data-tv-popup]").last();
const redSw = pdcPicker.locator("[data-color='#ff0000'], [title='#ff0000'], button[aria-label*='ff0000' i]").first();
if (await redSw.count()) { await redSw.click(); await page.waitForTimeout(300); }
await pdcPicker.getByRole("button", { name: "Line thickness 4px" }).click(); await page.waitForTimeout(300);
await pdcPicker.getByRole("button", { name: "Line style Solid" }).click(); await page.waitForTimeout(300);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
const pdcPrefs = await readPrefs(page);
console.log(`stored PDC: mode=${pdcPrefs.prevDayCloseMode} color=${pdcPrefs.colorPrevDayClose} w=${pdcPrefs.prevDayCloseLineWidth} style=${pdcPrefs.prevDayCloseLineStyle}`);
check("2a. Dialog stored PDC Value,line + red/4/solid", pdcPrefs.prevDayCloseMode === "Value, line" && pdcPrefs.prevDayCloseLineWidth === "4" && pdcPrefs.prevDayCloseLineStyle === "solid", `mode=${pdcPrefs.prevDayCloseMode} w=${pdcPrefs.prevDayCloseLineWidth} style=${pdcPrefs.prevDayCloseLineStyle}`);
await closeOk();
await page.waitForTimeout(800);
// PDC is measured in TALL: it sits low in the pane (near the bottom of
// the visible price range), right at UPPER's y=700 edge.
const pdcRun = await maxRowRun(page, "red", 400, TALL);
console.log(`red row run (PDC line): ${pdcRun}`);
check("2b. PDC line draws thick red live", pdcRun >= 3, `run=${pdcRun}`);

// ── 3. Bid/ask lines: checkbox ON ──────────────────────────────────────
// The old Hidden/Line combobox is gone: the Bid and ask checkbox is the
// visibility control (off by default). Checking it shows the lines.
console.log("\n== 3. Bid/ask lines ==");
await openSettings();
await dialog().getByRole("button", { name: "Scales and lines", exact: true }).click();
await page.waitForTimeout(500);
const baCheck = dialog().getByRole("checkbox", { name: "Bid and ask" });
check("3a-pre. Bid and ask checkbox exists and is OFF by default", (await baCheck.count()) === 1 && !(await baCheck.isChecked()));
await baCheck.click();
await page.waitForTimeout(500);
await closeOk();
await page.waitForTimeout(1500);
const baPrefs = await readPrefs(page);
console.log(`stored showBidAsk: ${baPrefs.showBidAsk}`);
check("3a. Dialog stored Bid/Ask ON", baPrefs.showBidAsk === true || baPrefs.showBidAsk === "true", `showBidAsk=${baPrefs.showBidAsk}`);
const bidRun = await maxRowRun(page, "green", 150);
const askRun = await maxRowRun(page, "red", 150);
console.log(`bid (green) row run: ${bidRun}, ask (red) row run: ${askRun}`);
check("3b. Bid/ask lines appear live", bidRun >= 1 && askRun >= 1, `bid=${bidRun} ask=${askRun}`);
// Leave the feature ON for the later sections' baseline, then turn it back
// off so the run ends in the default state.
await openSettings();
await dialog().getByRole("button", { name: "Scales and lines", exact: true }).click();
await page.waitForTimeout(500);
await dialog().getByRole("checkbox", { name: "Bid and ask" }).click();
await page.waitForTimeout(300);
await closeOk();
await page.waitForTimeout(800);

// ── 4. Session breaks: enable + red + width 4 + solid ─────────────────
console.log("\n== 4. Session breaks ==");
await openSettings();
await dialog().getByRole("button", { name: "Events", exact: true }).click();
await page.waitForTimeout(500);
const sbCheck = dialog().getByRole("checkbox", { name: "Session breaks" });
if (!(await sbCheck.isChecked())) { await sbCheck.click(); await page.waitForTimeout(800); }
await dialog().getByLabel("Session breaks color").click();
await page.waitForTimeout(600);
const sbPicker = page.locator("[data-tv-popup]").last();
const sbRed = sbPicker.locator("[data-color='#ff0000'], [title='#ff0000'], button[aria-label*='ff0000' i]").first();
if (await sbRed.count()) { await sbRed.click(); await page.waitForTimeout(300); }
await sbPicker.getByRole("button", { name: "Line thickness 4px" }).click(); await page.waitForTimeout(300);
await sbPicker.getByRole("button", { name: "Line style Solid" }).click(); await page.waitForTimeout(300);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
const sbPrefs = await readPrefs(page);
console.log(`stored session breaks: color=${sbPrefs.sessionBreaksColor} w=${sbPrefs.sessionBreaksLineWidth} style=${sbPrefs.sessionBreaksLineStyle}`);
check("4a. Dialog stored session breaks red/4/solid", sbPrefs.sessionBreaksColor === "#ff0000" && sbPrefs.sessionBreaksLineWidth === "4" && sbPrefs.sessionBreaksLineStyle === "solid", `color=${sbPrefs.sessionBreaksColor} w=${sbPrefs.sessionBreaksLineWidth} style=${sbPrefs.sessionBreaksLineStyle}`);
await closeOk();
await page.waitForTimeout(1200);
// The initial view (last ~18h) sits inside a single UTC day, so no
// midnight boundary — and no break line — is in view yet. Pan back in
// time (drag the pane right) to reveal one, as a user scrolling back
// would; the break then draws at the day boundary.
// Pan back until a day boundary is in view: how far back "now" sits in the
// UTC day decides whether one 400px drag reaches midnight (it does when the
// last-18h window already crosses midnight, it does not late in the UTC day),
// so drag in stages and stop as soon as the line appears. The property under
// test is unchanged: a thick red vertical line at the boundary, run >= 3.
let sbRun = 0;
for (const [label, to] of [["400px", 1100], ["+800px", 1500], ["+800px", 1500]]) {
  await page.mouse.move(700, 500);
  await page.mouse.down();
  await page.mouse.move(to, 500, { steps: 20 });
  await page.mouse.up();
  await page.waitForTimeout(1500);
  sbRun = await maxColRun(page, "red");
  console.log(`red column run after ${label} drag: ${sbRun}`);
  if (sbRun >= 3) break;
}
check("4b. Session breaks draw thick red vertical lines live", sbRun >= 3, `run=${sbRun}`);
await page.screenshot({ path: `${SHOTS}/tv-session-breaks-v8.png` });

// ── 5. Trading buy/sell buttons ────────────────────────────────────────
console.log("\n== 5. Trading buy/sell buttons ==");
await openSettings();
await dialog().getByRole("button", { name: "Trading", exact: true }).click();
await page.waitForTimeout(500);
const bsCheck = dialog().getByRole("checkbox", { name: "Buy/sell buttons" }).first();
if (!(await bsCheck.isChecked())) { await bsCheck.click(); await page.waitForTimeout(500); }
await closeOk();
await page.waitForTimeout(1200);
const quoteBtns = await page.evaluate(() => {
  // QuoteBox buttons hold a price span + a side span ("63,698.93SELL"),
  // so match on the side word plus a price, not the bare word.
  const btns = Array.from(document.querySelectorAll("button")).filter((b) => {
    const t = (b.textContent || "");
    return /(SELL|BUY)/.test(t) && /[\d,]+\.\d+/.test(t);
  });
  return btns.map((b) => (b.textContent || "").trim().replace(/\s+/g, " "));
});
console.log(`legend Buy/Sell buttons: ${JSON.stringify(quoteBtns)}`);
check("5a. Trading buy/sell buttons appear in the legend", quoteBtns.length >= 2, JSON.stringify(quoteBtns));

// ── 6. Events news sync ────────────────────────────────────────────────
console.log("\n== 6. Events news sync ==");
const newsCfg = () => page.evaluate(() => { try { return JSON.parse(localStorage.getItem("newsOverlayConfig") || "{}"); } catch { return {}; } });
const newsBefore = await newsCfg();
console.log(`newsOverlayConfig before: ${JSON.stringify(newsBefore)}`);
await openSettings();
await dialog().getByRole("button", { name: "Events", exact: true }).click();
await page.waitForTimeout(500);
const newsCheck = dialog().getByRole("checkbox", { name: "Latest news" });
if (await newsCheck.isChecked()) { await newsCheck.click(); await page.waitForTimeout(800); }
const newsOff = await newsCfg();
console.log(`newsOverlayConfig after Latest-news off: ${JSON.stringify(newsOff)}`);
check("6a. Unchecking Latest news disables the news overlay", newsOff.enabled === false, `enabled=${newsOff.enabled}`);
await newsCheck.click();
await page.waitForTimeout(800);
const newsOn = await newsCfg();
console.log(`newsOverlayConfig after Latest-news on: ${JSON.stringify(newsOn)}`);
check("6b. Re-checking Latest news re-enables the news overlay", newsOn.enabled === true, `enabled=${newsOn.enabled}`);
await closeOk();

console.log(failures.length ? `\nFAILURES: ${failures.join(" | ")}` : "\nALL V8 STEP-4 CHECKS PASSED");
await browser.close();
process.exit(failures.length ? 1 : 0);
