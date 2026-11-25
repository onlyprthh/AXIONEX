// Bid/Ask on/off switch verification (v9) — the checkbox is the control
// (off by default), pills show the price only (colour identifies bid/ask),
// both colours are changeable. Drives the UI exactly as Prtha does
// (dialog + pickers, no direct pref writes for the checks; localStorage is
// touched only to plant the stale-pref case and for final cleanup).
// Demo server only (live providers are blocked from this VM).
import { chromium } from "playwright-core";

const BASE = process.env.VERIFY_BASE || "http://localhost:5174/chart/?symbol=BTCUSD&interval=5";
const SHOTS = process.env.SHOTS_DIR || "/home/hatch/workspace/ws-shots";
const browser = await chromium.launch({ headless: true });

let failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  else { console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); failures.push(name); }
}

const UPPER = { x0: 60, x1: 1480, y0: 60, y1: 700 };
const TALL = { x0: 60, x1: 1480, y0: 60, y1: 870 };
const PREDS = {
  red: (r, g, b, a) => a > 200 && r > 200 && g < 110 && b < 110,
  green: (r, g, b, a) => a > 200 && r < 90 && g > 110 && g < 180 && b > 110 && b < 170,
  blue: (r, g, b, a) => a > 200 && r < 90 && g > 60 && g < 130 && b > 200,
  dark: (r, g, b, a) => a > 200 && r < 80 && g < 80 && b < 90,
};

/** Max run of consecutive rows (in the pane) with >threshold px of the colour. */
async function maxRowRun(page, predName, threshold = 400, region = UPPER) {
  return await page.evaluate(({ x0, x1, y0, y1, predName, threshold }) => {
    const preds = {
      red: (r, g, b, a) => a > 200 && r > 200 && g < 110 && b < 110,
      green: (r, g, b, a) => a > 200 && r < 90 && g > 110 && g < 180 && b > 110 && b < 170,
      blue: (r, g, b, a) => a > 200 && r < 90 && g > 60 && g < 130 && b > 200,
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

/** Price-scale axis zone: the narrow (~80px) canvas right of the main pane. */
async function axisZone(page) {
  return await page.evaluate(() => {
    let zone = null;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width >= 60 && r.width <= 110 && r.height > 400) {
        zone = { x0: Math.round(r.x) + 2, x1: Math.round(r.x + r.width) - 2, y0: 60, y1: 870 };
      }
    }
    return zone || { x0: 1490, x1: 1566, y0: 60, y1: 870 };
  });
}

/** Longest horizontal run of the colour inside the axis zone (a pill spans it). */
async function axisPillRun(page, predName, zone) {
  return await page.evaluate(({ x0, x1, y0, y1, predName }) => {
    const preds = {
      red: (r, g, b, a) => a > 200 && r > 200 && g < 110 && b < 110,
      green: (r, g, b, a) => a > 200 && r < 90 && g > 110 && g < 180 && b > 110 && b < 170,
      blue: (r, g, b, a) => a > 200 && r < 90 && g > 60 && g < 130 && b > 200,
      dark: (r, g, b, a) => a > 200 && r < 80 && g < 80 && b < 90,
    };
    const pred = preds[predName];
    let best = 0;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width < 60 || r.width > 110 || r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const sx = cv.width / r.width, sy = cv.height / r.height;
      for (let y = y0; y <= y1; y++) {
        const cy = Math.round((y - r.y) * sy);
        if (cy < 0 || cy >= cv.height) continue;
        const xa = Math.round((x0 - r.x) * sx), xb = Math.round((x1 - r.x) * sx);
        const img = ctx.getImageData(xa, cy, xb - xa, 1).data;
        let run = 0;
        for (let i = 0; i < img.length; i += 4) {
          if (pred(img[i], img[i + 1], img[i + 2], img[i + 3])) { run++; best = Math.max(best, run); }
          else run = 0;
        }
      }
    }
    return best;
  }, { ...zone, predName });
}

/** Row (viewport y) of the CENTRE of the first axis pill of the colour, or -1.
    The pill is vertically centred on its line, so the centre row is where
    the line crosses the pane. */
async function axisPillRow(page, predName, zone) {
  return await page.evaluate(({ x0, x1, y0, y1, predName }) => {
    const preds = {
      red: (r, g, b, a) => a > 200 && r > 200 && g < 110 && b < 110,
      green: (r, g, b, a) => a > 200 && r < 90 && g > 110 && g < 180 && b > 110 && b < 170,
      blue: (r, g, b, a) => a > 200 && r < 90 && g > 60 && g < 130 && b > 200,
    };
    const pred = preds[predName];
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width < 60 || r.width > 110 || r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const sx = cv.width / r.width, sy = cv.height / r.height;
      let top = -1, bottom = -1;
      for (let y = y0; y <= y1; y++) {
        const cy = Math.round((y - r.y) * sy);
        if (cy < 0 || cy >= cv.height) continue;
        const xa = Math.round((x0 - r.x) * sx), xb = Math.round((x1 - r.x) * sx);
        const img = ctx.getImageData(xa, cy, xb - xa, 1).data;
        let run = 0, found = false;
        for (let i = 0; i < img.length; i += 4) {
          if (pred(img[i], img[i + 1], img[i + 2], img[i + 3])) { run++; if (run >= 40) { found = true; break; } }
          else run = 0;
        }
        if (found) { if (top < 0) top = y; bottom = y; }
      }
      if (top >= 0) return Math.round((top + bottom) / 2);
    }
    return -1;
  }, { ...zone, predName });
}

/** Max count of the colour's px in the pane over rows near a viewport row.
    Used for a line whose pill may be shifted by the axis de-overlap (when
    bid and ask pills are adjacent, the lower pill is pushed down so the two
    pills touch instead of overlapping — the line itself stays at its price). */
async function lineRowCountNear(page, predName, yCentre, halfBand = 25) {
  return await page.evaluate(({ predName, yCentre, halfBand }) => {
    const preds = {
      red: (r, g, b, a) => a > 200 && r > 200 && g < 110 && b < 110,
      green: (r, g, b, a) => a > 200 && r < 90 && g > 110 && g < 180 && b > 110 && b < 170,
      blue: (r, g, b, a) => a > 200 && r < 90 && g > 60 && g < 130 && b > 200,
    };
    const pred = preds[predName];
    let best = 0;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width < 800 || r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const sx = cv.width / r.width, sy = cv.height / r.height;
      for (let y = yCentre - halfBand; y <= yCentre + halfBand; y++) {
        const cy = Math.round((y - r.y) * sy);
        if (cy < 0 || cy >= cv.height) continue;
        const xa = Math.round((60 - r.x) * sx), xb = Math.round((1480 - r.x) * sx);
        const img = ctx.getImageData(xa, cy, xb - xa, 1).data;
        let n = 0;
        for (let i = 0; i < img.length; i += 4) if (pred(img[i], img[i + 1], img[i + 2], img[i + 3])) n++;
        best = Math.max(best, n);
      }
    }
    return best;
  }, { predName, yCentre, halfBand });
}

async function readPrefs(page) {
  return await page.evaluate(() => {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("trader_prefs")) { try { Object.assign(out, JSON.parse(localStorage.getItem(k))); } catch { /* ignore */ } }
    }
    return out;
  });
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("pageerror", (err) => console.log("PAGEERROR:", String(err).slice(0, 300)));
const dialog = () => page.getByRole("dialog", { name: "Settings" });
const openSettings = async () => { await page.getByTitle("Settings").first().click(); await page.waitForTimeout(1200); };
const closeOk = async () => { await dialog().getByRole("button", { name: "Ok" }).click(); await page.waitForTimeout(500); };
const closeCancel = async () => { await dialog().getByRole("button", { name: "Cancel" }).click(); await page.waitForTimeout(500); };
const openScales = async () => {
  await openSettings();
  await dialog().getByRole("button", { name: "Scales and lines", exact: true }).click();
  await page.waitForTimeout(500);
};
const bidAskCheck = () => dialog().getByRole("checkbox", { name: "Bid and ask" });

// ── 0. Stale-pref case: old build stored bidAskMode "Line", no showBidAsk ──
// Plant it faithfully: first turn the feature ON through the UI so prefs are
// written to the real storage key (trader_prefs or trader_prefs:<userId>),
// then rewrite that stored object to the old-build shape and reload.
console.log("\n== 0. Stale stored bidAskMode=Line (old build) ==");
await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(6000);
await page.getByTitle("Settings").first().click();
await page.waitForTimeout(1200);
await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Scales and lines", exact: true }).click();
await page.waitForTimeout(500);
await page.getByRole("dialog", { name: "Settings" }).getByRole("checkbox", { name: "Bid and ask" }).click();
await page.waitForTimeout(500);
await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Ok" }).click();
await page.waitForTimeout(800);
await page.evaluate(() => {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith("trader_prefs")) keys.push(k);
  }
  if (!keys.length) keys.push("trader_prefs");
  for (const k of keys) {
    try {
      const obj = JSON.parse(localStorage.getItem(k) || "{}");
      obj.bidAskMode = "Line";
      delete obj.showBidAsk;
      localStorage.setItem(k, JSON.stringify(obj));
    } catch { /* ignore */ }
  }
});
await page.reload({ waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);
let zone = await axisZone(page);
const stalePrefs = await readPrefs(page);
console.log(`stale stored: bidAskMode=${stalePrefs.bidAskMode} showBidAsk=${stalePrefs.showBidAsk}`);
check("0a. Stale bidAskMode=Line does NOT turn the feature on", stalePrefs.showBidAsk !== true && stalePrefs.showBidAsk !== "true", `showBidAsk=${stalePrefs.showBidAsk}`);
const staleRed = await axisPillRun(page, "red", zone);
const staleGreen = await axisPillRun(page, "green", zone);
console.log(`stale pills: red run=${staleRed} green run=${staleGreen}`);
check("0b. No bid/ask pills with stale stored mode", staleRed < 40 && staleGreen < 40, `red=${staleRed} green=${staleGreen}`);

// Clean slate for the main flow.
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(10000);
zone = await axisZone(page);
console.log("axis zone:", JSON.stringify(zone));

// ── a. Fresh load: nothing bid/ask ──────────────────────────────────────
console.log("\n== a. Fresh load ==");
const freshPrefs = await readPrefs(page);
console.log(`fresh stored showBidAsk: ${freshPrefs.showBidAsk}`);
check("a1. Fresh load stores no Bid/Ask ON", freshPrefs.showBidAsk !== true && freshPrefs.showBidAsk !== "true", `showBidAsk=${freshPrefs.showBidAsk}`);
const freshRed = await axisPillRun(page, "red", zone);
const freshGreen = await axisPillRun(page, "green", zone);
console.log(`fresh pills: red run=${freshRed} green run=${freshGreen}`);
check("a2. Fresh load shows NO bid/ask pills", freshRed < 40 && freshGreen < 40, `red=${freshRed} green=${freshGreen}`);

// ── b. The checkbox exists and is OFF ───────────────────────────────────
console.log("\n== b. Checkbox ==");
await openScales();
const box = bidAskCheck();
check("b1. Bid and ask checkbox exists and is OFF by default", (await box.count()) === 1 && !(await box.isChecked()));
check("b2. Colour swatches are disabled while OFF", (await dialog().getByLabel("Bid line color").isDisabled()) && (await dialog().getByLabel("Ask line color").isDisabled()));
await closeCancel();

// ── c. Check ON: lines + price-only pills ───────────────────────────────
console.log("\n== c. Check ON ==");
await openScales();
await bidAskCheck().click();
await page.waitForTimeout(800);
const onPrefsLive = await readPrefs(page);
console.log(`stored showBidAsk while dialog open: ${onPrefsLive.showBidAsk}`);
check("c0. Checking applies live (stored while dialog open)", onPrefsLive.showBidAsk === true || onPrefsLive.showBidAsk === "true", `showBidAsk=${onPrefsLive.showBidAsk}`);
const onRed = await axisPillRun(page, "red", zone);
const onGreen = await axisPillRun(page, "green", zone);
console.log(`ON pills: red run=${onRed} green run=${onGreen}`);
check("c1. Red ask pill + green bid pill appear", onRed >= 40 && onGreen >= 40, `red=${onRed} green=${onGreen}`);
const askY = await axisPillRow(page, "red", zone);
const bidY = await axisPillRow(page, "green", zone);
console.log(`pill rows (centres): ask y=${askY} bid y=${bidY}`);
const askLinePx = askY >= 0 ? await lineRowCountNear(page, "red", askY) : 0;
const bidLinePx = bidY >= 0 ? await lineRowCountNear(page, "green", bidY) : 0;
console.log(`line px at pill rows: ask=${askLinePx} bid=${bidLinePx}`);
check("c2. Ask + bid lines run across the pane", askLinePx >= 300 && bidLinePx >= 300, `ask=${askLinePx} bid=${bidLinePx}`);
await page.screenshot({ path: `${SHOTS}/tv-bidask-on-v9.png` });
await page.screenshot({ path: `${SHOTS}/tv-bidask-on-v9-axis.png`, clip: { x: zone.x0 - 90, y: 40, width: zone.x1 - zone.x0 + 100, height: 900 } });
await closeOk();

// ── d. Ask colour -> blue: pill + line turn blue, bid stays green ───────
console.log("\n== d. Ask colour to blue ==");
await openScales();
await dialog().getByLabel("Ask line color").click();
await page.waitForTimeout(800);
const askPicker = page.locator("[data-tv-popup]").last();
const blueSw = askPicker.getByRole("button", { name: "Pick color #0055ff" });
if (await blueSw.count()) { await blueSw.first().click(); await page.waitForTimeout(600); }
else { console.log("blue swatch #0055ff NOT FOUND in picker"); }
// The picker stays open after a pick and covers the Ok button — dismiss it
// with a no-op click on the current section nav before closing the dialog.
await dialog().getByRole("button", { name: "Scales and lines", exact: true }).click();
await page.waitForTimeout(400);
const bluePrefs = await readPrefs(page);
console.log(`stored colorAskLine: ${bluePrefs.colorAskLine}`);
check("d0. Ask colour stored as blue", (bluePrefs.colorAskLine || "").toLowerCase() === "#0055ff", `colorAskLine=${bluePrefs.colorAskLine}`);
const bluePill = await axisPillRun(page, "blue", zone);
const stillGreenPill = await axisPillRun(page, "green", zone);
const redGone = await axisPillRun(page, "red", zone);
console.log(`after blue: blue pill=${bluePill} green pill=${stillGreenPill} red pill=${redGone}`);
check("d1. Ask pill turns blue, bid pill stays green, no red pill", bluePill >= 40 && stillGreenPill >= 40 && redGone < 40, `blue=${bluePill} green=${stillGreenPill} red=${redGone}`);
const blueY = await axisPillRow(page, "blue", zone);
const blueLinePx = blueY >= 0 ? await lineRowCountNear(page, "blue", blueY) : 0;
console.log(`blue line px at pill row: ${blueLinePx}`);
check("d2. Ask line turns blue across the pane", blueLinePx >= 300, `blue=${blueLinePx}`);
await page.screenshot({ path: `${SHOTS}/tv-bidask-blue-v9.png` });
await closeOk();

// ── e. Uncheck: everything vanishes, last-price pill returns ────────────
console.log("\n== e. Uncheck ==");
await openScales();
await bidAskCheck().click();
await page.waitForTimeout(800);
await closeOk();
await page.waitForTimeout(1200);
const offPrefs = await readPrefs(page);
const offRed = await axisPillRun(page, "red", zone);
const offGreen = await axisPillRun(page, "green", zone);
const offBlue = await axisPillRun(page, "blue", zone);
const darkBack = await axisPillRun(page, "dark", zone);
console.log(`after OFF: red=${offRed} green=${offGreen} blue=${offBlue} dark=${darkBack} showBidAsk=${offPrefs.showBidAsk}`);
check("e1. Unchecking removes all bid/ask pills and lines", offRed < 40 && offGreen < 40 && offBlue < 40, `red=${offRed} green=${offGreen} blue=${offBlue}`);
check("e2. Dark last-price pill returns", darkBack >= 40, `dark=${darkBack}`);
await page.screenshot({ path: `${SHOTS}/tv-bidask-off-v9.png` });

// ── f. Cancel reverts, Ok persists across reload ────────────────────────
console.log("\n== f. Cancel / Ok ==");
await openScales();
await bidAskCheck().click();
await page.waitForTimeout(500);
await closeCancel();
await page.waitForTimeout(800);
const cancelPrefs = await readPrefs(page);
const cancelRed = await axisPillRun(page, "red", zone);
console.log(`after Cancel: showBidAsk=${cancelPrefs.showBidAsk} red pill=${cancelRed}`);
check("f1. Cancel reverts the checkbox", (cancelPrefs.showBidAsk === false || cancelPrefs.showBidAsk === "false" || cancelPrefs.showBidAsk === undefined) && cancelRed < 40, `showBidAsk=${cancelPrefs.showBidAsk} red=${cancelRed}`);
await openScales();
await bidAskCheck().click();
await page.waitForTimeout(500);
await closeOk();
await page.waitForTimeout(800);
await page.reload({ waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);
zone = await axisZone(page);
const persistPrefs = await readPrefs(page);
const persistRed = await axisPillRun(page, "red", zone);
const persistBlue = await axisPillRun(page, "blue", zone);
const persistGreen = await axisPillRun(page, "green", zone);
const persistAsk = Math.max(persistRed, persistBlue); // ask colour is blue from (d)
console.log(`after reload: showBidAsk=${persistPrefs.showBidAsk} ask(red)=${persistRed} ask(blue)=${persistBlue} green=${persistGreen}`);
check("f2. Ok persists across reload", (persistPrefs.showBidAsk === true || persistPrefs.showBidAsk === "true") && persistAsk >= 40 && persistGreen >= 40, `showBidAsk=${persistPrefs.showBidAsk} ask=${persistAsk} green=${persistGreen}`);

// Cleanup (not a check): restore defaults so later runs start clean.
await page.evaluate(() => {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith("trader_prefs")) {
      try {
        const obj = JSON.parse(localStorage.getItem(k));
        delete obj.showBidAsk;
        delete obj.colorAskLine;
        delete obj.colorBidLine;
        delete obj.bidAskMode;
        localStorage.setItem(k, JSON.stringify(obj));
      } catch { /* ignore */ }
    }
  }
});

console.log(failures.length ? `\nFAILURES: ${failures.join(" | ")}` : "\nALL V9 BID/ASK CHECKS PASSED");
await browser.close();
process.exit(failures.length ? 1 : 0);
