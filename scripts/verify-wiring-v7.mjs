/* v7 wiring verification — proves each setting actually changes the chart.
 * Drives the UI exactly the way Prtha does (toolbar menu, dialog + pickers,
 * no direct pref writes) and measures the chart pixels / stored prefs.
 *
 * Measurement notes (learned the hard way):
 * - lightweight-charts renders each pane as TWO stacked canvases: the real
 *   one plus a fully-transparent overlay. getImageData reads the overlay as
 *   (0,0,0,0), which matches any "dark" predicate — so every predicate
 *   requires alpha > 200.
 * - Candle bodies are 15% opacity by theme, so their blended colour is a
 *   pale wash, not the full colour: up-wash ~(143,156,193), down-wash
 *   ~(172,146,166) over the lavender pane. Borders/wicks are full opacity.
 * - The countdown pill is drawn on the narrow price-axis canvas (80px),
 *   so the pill check reads ALL canvases, not just the wide pane.
 * - The status-line legend background is a DOM background, not canvas —
 *   the legend check reads computed styles, not pixels.
 * Run: VERIFY_BASE="http://localhost:5174/chart/?symbol=BTCUSD&interval=5" node scripts/verify-wiring-v7.mjs
 */
import { chromium } from "playwright-core";

const BASE = process.env.VERIFY_BASE || "http://localhost:5174/chart/?symbol=BTCUSD&interval=5";
const SHOTS = "/home/hatch/workspace/ws-shots";
const failures = [];

const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--no-sandbox"],
});

function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

async function readPrefs(page) {
  return await page.evaluate(() => {
    const merged = {};
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith("trader_prefs")) continue;
      try { Object.assign(merged, JSON.parse(localStorage.getItem(k) || "{}")); } catch { /* ignore */ }
    }
    return merged;
  });
}

/** Count pixels in a viewport clip matching a predicate body (JS expression
 * in r,g,b,a), on the wide chart canvases (the pane). */
async function countInClip(page, clip, predBody) {
  return await page.evaluate(({ clip, predBody }) => {
    const pred = new Function("r", "g", "b", "a", `return (${predBody});`);
    let total = 0;
    const cands = Array.from(document.querySelectorAll("canvas"))
      .map((c) => ({ c, r: c.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 800 && r.height > 400);
    for (const { c, r } of cands) {
      const sx = c.width / r.width, sy = c.height / r.height;
      const ctx = c.getContext("2d");
      if (!ctx) continue;
      const x0 = Math.max(0, Math.floor((clip.x - r.x) * sx));
      const y0 = Math.max(0, Math.floor((clip.y - r.y) * sy));
      const x1 = Math.min(c.width, Math.ceil((clip.x + clip.width - r.x) * sx));
      const y1 = Math.min(c.height, Math.ceil((clip.y + clip.height - r.y) * sy));
      if (x1 <= x0 || y1 <= y0) continue;
      const img = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      for (let i = 0; i < img.length; i += 4) {
        if (pred(img[i], img[i + 1], img[i + 2], img[i + 3])) total++;
      }
    }
    return total;
  }, { clip, predBody });
}

/** Like countInClip but over EVERY canvas (the countdown pill lives on the
 * narrow price-axis canvas, which the wide filter excludes). */
async function countInStrip(page, clip, predBody) {
  return await page.evaluate(({ clip, predBody }) => {
    const pred = new Function("r", "g", "b", "a", `return (${predBody});`);
    let total = 0;
    for (const c of document.querySelectorAll("canvas")) {
      const r = c.getBoundingClientRect();
      const sx = c.width / r.width, sy = c.height / r.height;
      const ctx = c.getContext("2d");
      if (!ctx) continue;
      const x0 = Math.max(0, Math.floor((clip.x - r.x) * sx));
      const y0 = Math.max(0, Math.floor((clip.y - r.y) * sy));
      const x1 = Math.min(c.width, Math.ceil((clip.x + clip.width - r.x) * sx));
      const y1 = Math.min(c.height, Math.ceil((clip.y + clip.height - r.y) * sy));
      if (x1 <= x0 || y1 <= y0) continue;
      const img = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      for (let i = 0; i < img.length; i += 4) {
        if (pred(img[i], img[i + 1], img[i + 2], img[i + 3])) total++;
      }
    }
    return total;
  }, { clip, predBody });
}

// Predicate bodies (JS expressions in r, g, b, a). All require opaque
// pixels so the transparent overlay canvas never counts.
const IS_RED_STRONG = "a > 200 && r > 200 && g < 110 && b < 110"; // borders, volume, bars
const IS_BLUE_STRONG = "a > 200 && b > 200 && r < 110 && g > 70 && g < 170"; // up bars #3179f5
const IS_NEAR_BLACK = "a > 200 && r < 60 && g < 60 && b < 70"; // line, pill
const IS_BLACK = "a > 200 && r < 40 && g < 40 && b < 45"; // black borders/wicks, down bars #0f0f0f
const IS_UP_WASH = "a > 200 && b - r > 30 && b > 175 && r > 120 && r < 165"; // 15% up bodies
// Prtha's preset: down bodies are near-black #0f0f0fa9, NOT red — their
// blend over the lavender pane is ~(63,64,71).
const IS_DOWN_BODY = "a > 200 && r > 40 && r < 90 && g > 40 && g < 95 && b > 50 && b < 100";
const IS_FILL_RED = "a > 200 && r > 160 && r < 210 && g > 95 && g < 140 && b > 115 && b < 155 && r - g > 40"; // red gradient fill
const IS_FILL_GREY = "a > 200 && r >= 95 && r <= 130 && g >= 95 && g <= 130 && b >= 105 && b <= 145"; // black gradient fill
const IS_BASE_GREEN = "a > 200 && g > 130 && r < 60 && b > 90 && b < 165"; // baseline top line #089981

/** Price-axis label analysis (v6 logic, band height cap raised to 32 for 24px). */
async function analyzeAxis(page) {
  return await page.evaluate(() => {
    const isDark = (r, g, b) => r < 60 && g < 60 && b < 70;
    const cands = Array.from(document.querySelectorAll("canvas"))
      .map((c) => ({ c, r: c.getBoundingClientRect() }))
      .filter(({ r }) => r.width >= 60 && r.width <= 140 && r.height > 400);
    let best = null;
    for (const { c, r } of cands) {
      const ctx = c.getContext("2d");
      if (!ctx) continue;
      const W = c.width, H = c.height;
      const img = ctx.getImageData(0, 0, W, H).data;
      const darkCount = new Array(H).fill(0);
      let darkTotal = 0;
      for (let y = 0; y < H; y++) {
        let n = 0;
        for (let x = Math.floor(W * 0.05); x < Math.floor(W * 0.7); x += 2) {
          const i = (y * W + x) * 4;
          if (img[i + 3] >= 128 && isDark(img[i], img[i + 1], img[i + 2])) n++;
        }
        darkCount[y] = n; darkTotal += n;
      }
      const raw = [];
      for (let y = 0; y < H; y++) if (darkCount[y] >= 3) raw.push(y);
      const bands = [];
      for (const y of raw) {
        const last = bands[bands.length - 1];
        if (last && y - last.end <= 8) last.end = y;
        else bands.push({ start: y, end: y });
      }
      const labels = bands
        .filter((b) => b.end - b.start + 1 >= 4 && b.end - b.start + 1 <= 32)
        .map((b) => ({ top: b.start, bottom: b.end, height: b.end - b.start + 1, center: (b.start + b.end) / 2 }));
      const score = darkTotal;
      if (labels.length >= 3 && (!best || score > best.score)) {
        const heights = labels.map((l) => l.height).sort((a, b) => a - b);
        best = { score, labelCount: labels.length, medianHeight: heights[Math.floor(heights.length / 2)] };
      }
    }
    return best;
  });
}

/** Median positive run of red pixels across sampled columns AND rows — the
 * line's thickness. A diagonal line inflates a vertical run (and a
 * horizontal run for a flat line), so the smaller of the two medians is
 * the width. */
async function medianRedRun(page, x0, x1, y0, y1) {
  return await page.evaluate(({ x0, x1, y0, y1 }) => {
    const isRed = (r, g, b, a) => a > 200 && r > 200 && g < 110 && b < 110;
    const vRuns = [], hRuns = [];
    const cands = Array.from(document.querySelectorAll("canvas"))
      .map((c) => ({ c, r: c.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 800 && r.height > 400);
    for (const { c, r } of cands) {
      const sx = c.width / r.width, sy = c.height / r.height;
      const ctx = c.getContext("2d");
      if (!ctx) continue;
      for (let x = x0; x <= x1; x += 20) {
        const cx = Math.round((x - r.x) * sx);
        if (cx < 0 || cx >= c.width) continue;
        const ya = Math.round((y0 - r.y) * sy), yb = Math.round((y1 - r.y) * sy);
        const img = ctx.getImageData(cx, ya, 1, yb - ya).data;
        let run = 0, best = 0;
        for (let i = 0; i < img.length; i += 4) {
          if (isRed(img[i], img[i + 1], img[i + 2], img[i + 3])) { run++; best = Math.max(best, run); }
          else run = 0;
        }
        if (best > 0) vRuns.push(best);
      }
      for (let y = y0; y <= y1; y += 20) {
        const cy = Math.round((y - r.y) * sy);
        if (cy < 0 || cy >= c.height) continue;
        const xa = Math.round((x0 - r.x) * sx), xb = Math.round((x1 - r.x) * sx);
        const img = ctx.getImageData(xa, cy, xb - xa, 1).data;
        let run = 0, best = 0;
        for (let i = 0; i < img.length; i += 4) {
          if (isRed(img[i], img[i + 1], img[i + 2], img[i + 3])) { run++; best = Math.max(best, run); }
          else run = 0;
        }
        if (best > 0) hRuns.push(best);
      }
    }
    const median = (arr) => {
      if (!arr.length) return 0;
      arr.sort((a, b) => a - b);
      return arr[Math.floor(arr.length / 2)];
    };
    return { v: median(vRuns), h: median(hRuns), min: Math.min(median(vRuns), median(hRuns)) };
  }, { x0, x1, y0, y1 });
}

/** Crosshair geometry at the mouse point. The line is dashed, so a single
 * scanline can land in a gap — the width is the longest red run found on
 * any of several horizontal scanlines through the mouse y, near the mouse
 * x (the vertical crosshair line). The dash count is the red-run count
 * along the vertical line at the mouse x. */
async function crosshairGeometry(page, mx, my) {
  return await page.evaluate(({ mx, my }) => {
    const isRed = (r, g, b, a) => a > 200 && r > 200 && g < 110 && b < 110;
    let width = 0, dashRuns = 0;
    const cands = Array.from(document.querySelectorAll("canvas"))
      .map((c) => ({ c, r: c.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 800 && r.height > 400);
    for (const { c, r } of cands) {
      const sx = c.width / r.width, sy = c.height / r.height;
      const ctx = c.getContext("2d");
      if (!ctx) continue;
      const cx = Math.round((mx - r.x) * sx);
      // Several horizontal scanlines through the mouse y (excluding the
      // mouse y itself, which lies ALONG the horizontal crosshair line):
      // the longest red run near the mouse x is the vertical line's width.
      for (const dy of [-40, -20, 20, 40]) {
        const cy = Math.round((my + dy - r.y) * sy);
        if (cy < 0 || cy >= c.height) continue;
        const row = ctx.getImageData(0, cy, c.width, 1).data;
        let run = 0;
        for (let px = Math.max(0, cx - 30); px <= Math.min(c.width - 1, cx + 30); px++) {
          const i = px * 4;
          if (isRed(row[i], row[i + 1], row[i + 2], row[i + 3])) { run++; width = Math.max(width, run); }
          else run = 0;
        }
      }
      // Vertical scanline at the mouse x: count red runs (dashed => many).
      const col2 = ctx.getImageData(cx, 0, 1, c.height).data;
      let inRun = false;
      for (let py = 0; py < c.height; py++) {
        const i = py * 4;
        const red = isRed(col2[i], col2[i + 1], col2[i + 2], col2[i + 3]);
        if (red && !inRun) { dashRuns++; inRun = true; }
        else if (!red) inRun = false;
      }
    }
    return { width, dashRuns };
  }, { mx, my });
}

/** Near-black px on the price-axis canvases only — the countdown pill lives
 * there (CountdownLabel is a priceAxisPaneView). The axis labels alone are
 * ~2600px; the pill adds ~1800-3000px. */
async function axisBlackCount(page) {
  return await page.evaluate(() => {
    let total = 0;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width < 60 || r.width > 140 || r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const img = ctx.getImageData(0, 0, cv.width, cv.height).data;
      for (let i = 0; i < img.length; i += 4) {
        if (img[i + 3] > 200 && img[i] < 60 && img[i + 1] < 60 && img[i + 2] < 70) total++;
      }
    }
    return total;
  });
}
async function legendBackgrounds(page) {
  return await page.evaluate(() => {
    const rows = [];
    for (const el of document.querySelectorAll("div,span")) {
      const r = el.getBoundingClientRect();
      if (r.top < 40 || r.top > 200 || r.left < 60 || r.left > 900 || r.width < 20) continue;
      const bg = getComputedStyle(el).backgroundColor;
      if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
        rows.push({ bg, text: (el.textContent || "").trim().slice(0, 40) });
      }
    }
    return rows;
  });
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("console", (msg) => { if (msg.text().includes("[v7-")) console.log("PAGE:", msg.text()); });
page.on("pageerror", (err) => console.log("PAGEERROR:", String(err).slice(0, 300)));
await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);
const dialog = () => page.getByRole("dialog", { name: "Settings" });
const openSettings = async () => {
  await page.getByTitle("Settings").first().click();
  await page.waitForTimeout(1200);
};
const pickChartType = async (label) => {
  await page.getByTitle("Chart style").click();
  await page.waitForTimeout(600);
  await page.getByText(label, { exact: true }).first().click();
  await page.waitForTimeout(900);
};
const oopsVisible = () => page.evaluate(() => document.body.innerText.includes("Oops, Not available"));
const dismissOops = async () => {
  const gotIt = page.getByRole("button", { name: "Got it" });
  if (await gotIt.count()) { await gotIt.click(); await page.waitForTimeout(400); }
};
// Upper pane (above the volume area): x 60..1550, y 60..700.
const UPPER = { x: 60, y: 60, width: 1490, height: 640 };
// Tall pane (above the volume bars, which start ~y870): y 60..870. The
// Baseline red segment sits low in the pane at the correct wide zoom, so
// it is measured here instead of UPPER.
const TALL = { x: 60, y: 60, width: 1490, height: 810 };
// Right-edge strip where the countdown pill sits (spans pane + price axis).
const PILL_STRIP = { x: 1490, y: 60, width: 80, height: 940 };

// ── 0. Baseline: candles are rendering ─────────────────────────────────
console.log("\n== 0. Baseline (Candles) ==");
await page.mouse.move(1800, 500); // park the mouse off the chart (no crosshair)
await page.waitForTimeout(400);
const baseUpWash = await countInClip(page, UPPER, IS_UP_WASH);
const baseDownBody = await countInClip(page, UPPER, IS_DOWN_BODY);
const baseRedStrong = await countInClip(page, UPPER, IS_RED_STRONG);
const baseBlueStrong = await countInClip(page, UPPER, IS_BLUE_STRONG);
console.log(`baseline upper-pane upWash=${baseUpWash} downBody=${baseDownBody} redStrong=${baseRedStrong} blueStrong=${baseBlueStrong}`);
check("0. Candles render (up/down bodies present)", baseUpWash > 500 && baseDownBody > 200, `up=${baseUpWash} down=${baseDownBody}`);

// ── 1. Line chart ───────────────────────────────────────────────────────
console.log("\n== 1. Line chart ==");
await pickChartType("Line");
check("1a. Line renders (no 'Not available')", !(await oopsVisible()));
await dismissOops();
const lineBlack = await countInClip(page, UPPER, IS_NEAR_BLACK);
const lineRed = await countInClip(page, UPPER, IS_RED_STRONG);
const lineBlue = await countInClip(page, UPPER, IS_BLUE_STRONG);
const lineUpWash = await countInClip(page, UPPER, IS_UP_WASH);
const lineDownBody = await countInClip(page, UPPER, IS_DOWN_BODY);
console.log(`line mode: near-black=${lineBlack} redStrong=${lineRed} blueStrong=${lineBlue} upWash=${lineUpWash} downBody=${lineDownBody}`);
check("1b. Line chart shows a thin dark line", lineBlack > 300, `near-black=${lineBlack}`);
// In Line mode the candle series is transparent; the residual down-body
// px are the 1px line itself (near-black, like the down bodies). At the
// correct wide zoom the line spans the whole pane, so it contributes ~40%
// of the Candles baseline — the threshold must sit above that line-only
// level but well below the bodies-shown level (~1.0x). Up wash must vanish
// entirely (up bodies have no line to hide behind).
check("1c. Candle bodies/borders are gone in Line mode", lineRed < 100 && lineBlue < 100 && lineUpWash < baseUpWash * 0.05 && lineDownBody < baseDownBody * 0.6, `red=${lineRed} blue=${lineBlue} upWash=${lineUpWash}/${baseUpWash} downBody=${lineDownBody}/${baseDownBody}`);
await page.screenshot({ path: `${SHOTS}/tv-line-chart-v7.png` });

// ── 2. LINE section + red + thick ───────────────────────────────────────
console.log("\n== 2. LINE section (Symbol tab) ==");
await openSettings();
await dialog().getByRole("button", { name: "Symbol", exact: true }).click();
await page.waitForTimeout(500);
const priceSource = dialog().getByRole("combobox", { name: "Price source" });
const lineCombo = dialog().getByRole("combobox", { name: "Line", exact: true });
check("2a. LINE section shows Price source + Line comboboxes", (await priceSource.count()) === 1 && (await lineCombo.count()) === 1);
const lineSwatch = dialog().getByRole("button", { name: "Line line color" });
check("2b. LINE colour/width button present", (await lineSwatch.count()) === 1);
await lineSwatch.click();
await page.waitForTimeout(600);
await page.getByRole("button", { name: "Pick color #ff0000" }).click();
await page.waitForTimeout(400);
await page.fill('input[aria-label="Opacity percent"]', "100%");
await page.waitForTimeout(700);
await page.getByRole("button", { name: "Line thickness 4px" }).click();
await page.waitForTimeout(800);
const prefsLine = await readPrefs(page);
console.log("stored line:", JSON.stringify({ c: prefsLine.lineColor, w: prefsLine.lineWidth }));
check("2c. Dialog stored line red/4", prefsLine.lineColor === "#ff0000" && prefsLine.lineWidth === "4", JSON.stringify(prefsLine.lineColor));
const lineRedPx = await countInClip(page, UPPER, IS_RED_STRONG);
const lineRun = await medianRedRun(page, 100, 1500, 60, 700);
console.log(`line red px=${lineRedPx} median red run v=${lineRun.v} h=${lineRun.h} min=${lineRun.min}`);
check("2d. Line turns red + thick live", lineRedPx > 2000 && lineRun.min >= 4 && lineRun.min <= 9, `red=${lineRedPx} run=${lineRun.min} (v=${lineRun.v} h=${lineRun.h})`);
await page.screenshot({ path: `${SHOTS}/tv-line-red-v7.png` });
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

// ── 3. Line Gradient ────────────────────────────────────────────────────
console.log("\n== 3. Line Gradient ==");
await lineCombo.click();
await page.waitForTimeout(500);
await page.getByRole("option", { name: "Gradient", exact: true }).first().click();
await page.waitForTimeout(900);
const fillPx = await countInClip(page, UPPER, IS_FILL_RED);
console.log(`gradient fill px (red fill)=${fillPx}`);
check("3. Gradient fills the area under the line", fillPx > 1000, `fill=${fillPx}`);
await lineCombo.click();
await page.waitForTimeout(500);
await page.getByRole("option", { name: "Solid", exact: true }).first().click();
await page.waitForTimeout(700);
await dialog().getByRole("button", { name: "Ok" }).click();
await page.waitForTimeout(600);

// ── 4. Other chart types ────────────────────────────────────────────────
console.log("\n== 4. Other chart types ==");
await pickChartType("Bars");
check("4a. Bars renders (no 'Not available')", !(await oopsVisible()));
await dismissOops();
// Prtha's preset: up bars are blue #3179f5, down bars near-black #0f0f0f.
const barsBlue = await countInClip(page, UPPER, IS_BLUE_STRONG);
const barsBlack = await countInClip(page, UPPER, IS_BLACK);
console.log(`bars blue=${barsBlue} black=${barsBlack}`);
check("4b. Bars draws its own series (blue up / black down bars)", barsBlue > 100 && barsBlack > 100, `blue=${barsBlue} black=${barsBlack}`);
await pickChartType("Area");
check("4c. Area renders (no 'Not available')", !(await oopsVisible()));
await dismissOops();
const areaFill = await countInClip(page, UPPER, IS_FILL_RED);
console.log(`area fill px (red fill)=${areaFill}`);
check("4d. Area draws its gradient fill", areaFill > 1000, `fill=${areaFill}`);
await pickChartType("Baseline");
check("4e. Baseline renders (no 'Not available')", !(await oopsVisible()));
await dismissOops();
const baseGreen = await countInClip(page, TALL, IS_BASE_GREEN);
const baseRed = await countInClip(page, TALL, IS_RED_STRONG);
console.log(`baseline green=${baseGreen} red=${baseRed}`);
check("4f. Baseline draws green above / red below", baseGreen > 100 && baseRed > 50, `green=${baseGreen} red=${baseRed}`);
await pickChartType("Hollow candles");
check("4g. Hollow candles renders (no 'Not available')", !(await oopsVisible()));
await dismissOops();
const hollowUpWash = await countInClip(page, UPPER, IS_UP_WASH);
const hollowDownBody = await countInClip(page, UPPER, IS_DOWN_BODY);
console.log(`hollow upWash=${hollowUpWash} downBody=${hollowDownBody} (baseline up=${baseUpWash} down=${baseDownBody})`);
check("4h. Hollow candles: up bodies unfilled, down bodies filled", hollowUpWash < baseUpWash * 0.3 && hollowDownBody > baseDownBody * 0.5, `up=${hollowUpWash} down=${hollowDownBody}`);
await pickChartType("Heikin Ashi");
check("4i. Heikin Ashi renders (no 'Not available')", !(await oopsVisible()));
await dismissOops();
const haUpWash = await countInClip(page, UPPER, IS_UP_WASH);
const haDownBody = await countInClip(page, UPPER, IS_DOWN_BODY);
console.log(`HA upWash=${haUpWash} downBody=${haDownBody} (baseline up=${baseUpWash} down=${baseDownBody})`);
// Heikin Ashi smoothing changes the up/down mix by ~8% at the correct
// wide zoom (identical candles would give ~0%); the old 15% bar was
// calibrated to the broken narrow range, where only a few bars were in
// view and the mix swung wildly.
check("4j. Heikin Ashi draws computed candles (up/down mix differs)", Math.abs(haUpWash - baseUpWash) > baseUpWash * 0.05 || Math.abs(haDownBody - baseDownBody) > baseDownBody * 0.05, `up=${haUpWash} down=${haDownBody}`);
await pickChartType("Candles");
check("4k. Back to Candles (no 'Not available')", !(await oopsVisible()));
await dismissOops();

// ── 5. Grid red/dashed + Cancel reverts ─────────────────────────────────
console.log("\n== 5. Grid lines ==");
const gridBefore = await countInClip(page, UPPER, IS_RED_STRONG);
await openSettings();
await dialog().getByRole("button", { name: "Canvas", exact: true }).click();
await page.waitForTimeout(500);
await dialog().getByRole("button", { name: "Vertical grid lines color" }).click();
await page.waitForTimeout(600);
await page.getByRole("button", { name: "Pick color #ff0000" }).click();
await page.waitForTimeout(400);
await page.fill('input[aria-label="Opacity percent"]', "100%");
await page.waitForTimeout(700);
await page.getByRole("button", { name: "Line style Dashed" }).click();
await page.waitForTimeout(700);
const prefsGrid = await readPrefs(page);
check("5a. Dialog stored grid red/dashed", prefsGrid.colorGrid === "#ff0000" && prefsGrid.gridLineStyle === "dashed", JSON.stringify(prefsGrid.colorGrid));
const gridRed = await countInClip(page, UPPER, IS_RED_STRONG);
console.log(`grid red px: before=${gridBefore} after=${gridRed}`);
check("5b. Grid turns red/dashed live", gridRed > gridBefore + 5000, `delta=${gridRed - gridBefore}`);
await page.screenshot({ path: `${SHOTS}/tv-grid-red-v7.png` });
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await dialog().getByRole("button", { name: "Cancel" }).click();
await page.waitForTimeout(800);
const prefsGrid2 = await readPrefs(page);
check("5c. Cancel reverts grid colour", prefsGrid2.colorGrid !== "#ff0000", String(prefsGrid2.colorGrid));

// ── 6. Crosshair red/4/dashed (measured in Line mode) ──────────────────
console.log("\n== 6. Crosshair ==");
await pickChartType("Line"); // no red candles/borders to merge into the run
await page.mouse.move(1800, 500);
await page.waitForTimeout(400);
const mx = 700, my = 400;
await openSettings();
await dialog().getByRole("button", { name: "Canvas", exact: true }).click();
await page.waitForTimeout(500);
await dialog().getByRole("button", { name: "Crosshair color" }).click();
await page.waitForTimeout(600);
await page.getByRole("button", { name: "Pick color #ff0000" }).click();
await page.waitForTimeout(400);
await page.fill('input[aria-label="Opacity percent"]', "100%");
await page.waitForTimeout(700);
await page.getByRole("button", { name: "Line thickness 4px" }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "Line style Dashed" }).click();
await page.waitForTimeout(700);
const prefsX = await readPrefs(page);
check("6a. Dialog stored crosshair red/4/dashed", prefsX.colorCrosshair === "#ff0000" && prefsX.crosshairLineWidth === "4" && prefsX.crosshairLineStyle === "dashed", JSON.stringify(prefsX.colorCrosshair));
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await dialog().getByRole("button", { name: "Ok" }).click();
await page.waitForTimeout(600);
await page.mouse.move(mx, my);
await page.waitForTimeout(800);
const geom = await crosshairGeometry(page, mx, my);
console.log(`crosshair: horizontal-line thickness=${geom.width}px dashRuns=${geom.dashRuns}`);
check("6b. Crosshair is 4px thick live", geom.width >= 3 && geom.width <= 6, `width=${geom.width}`);
check("6c. Crosshair is dashed live (several runs)", geom.dashRuns >= 3, `runs=${geom.dashRuns}`);
await page.screenshot({ path: `${SHOTS}/tv-crosshair-v7.png` });
await page.mouse.move(1800, 500);
await page.waitForTimeout(400);
await pickChartType("Candles");
await page.waitForTimeout(500);

// ── 7. Text size 24 + Cancel reverts ────────────────────────────────────
console.log("\n== 7. Text size 24 ==");
const h12 = await analyzeAxis(page);
console.log("axis at default:", JSON.stringify(h12));
await openSettings();
await dialog().getByRole("button", { name: "Canvas", exact: true }).click();
await page.waitForTimeout(500);
await dialog().getByRole("combobox", { name: "Scale text size" }).click();
await page.waitForTimeout(500);
await page.getByRole("option", { name: "24", exact: true }).first().click();
await page.waitForTimeout(900);
const prefsT = await readPrefs(page);
check("7a. Dialog stored scaleFontSize=24", prefsT.scaleFontSize === "24", String(prefsT.scaleFontSize));
const h24 = await analyzeAxis(page);
console.log("axis at 24:", JSON.stringify(h24));
check("7b. Axis labels get huge at Text size 24", !!h24 && h24.medianHeight >= 16, h24 ? `median=${h24.medianHeight}` : "no labels measured");
await page.screenshot({ path: `${SHOTS}/tv-text24-v7.png`, clip: { x: 1480, y: 35, width: 96, height: 1030 } });
await dialog().getByRole("button", { name: "Cancel" }).click();
await page.waitForTimeout(900);
const prefsT2 = await readPrefs(page);
const hBack = await analyzeAxis(page);
check("7c. Cancel reverts Text size to 12", prefsT2.scaleFontSize === "12" && !!hBack && hBack.medianHeight <= 13, `stored=${prefsT2.scaleFontSize} median=${hBack?.medianHeight}`);

// ── 8. Countdown toggle ─────────────────────────────────────────────────
// The pill only renders while the current bar is open, and on a fresh load
// it sometimes needs a re-render trigger before it first appears (a chart
// type switch does it) — so switch to Line, wait for the pill, then toggle.
console.log("\n== 8. Countdown to bar close ==");
await pickChartType("Line");
let pillOn = await axisBlackCount(page);
let waited = 0;
while (pillOn < 3500 && waited < 60) { await page.waitForTimeout(5000); waited += 5; pillOn = await axisBlackCount(page); }
console.log(`pill axis black px (countdown on): ${pillOn} (waited ${waited}s)`);
check("8a. Countdown pill renders (axis black jumps when on)", pillOn > 3500, `axisBlack=${pillOn}`);
await openSettings();
await dialog().getByRole("button", { name: "Scales and lines", exact: true }).click();
await page.waitForTimeout(500);
const cdCheck = dialog().getByRole("checkbox", { name: "Countdown to bar close" });
console.log("countdown checked before:", await cdCheck.isChecked());
await cdCheck.click();
await page.waitForTimeout(900);
const pillOff = await axisBlackCount(page);
console.log(`pill axis black px (countdown off): ${pillOff}`);
// The pill is 58x31 with the countdown row, 58x18 without — toggling
// removes/adds the countdown row (~58x13 = ~750px of black). The price
// pill itself stays, as on real TradingView.
check("8b. Unchecking Countdown removes the countdown row live", pillOn - pillOff >= 400 && pillOn - pillOff <= 1200, `on=${pillOn} off=${pillOff} delta=${pillOn - pillOff}`);
await cdCheck.click();
await page.waitForTimeout(1500);
const pillBack = await axisBlackCount(page);
console.log(`pill axis black px (countdown back on): ${pillBack}`);
check("8c. Re-checking Countdown restores the countdown row live", pillBack - pillOff >= 400 && pillBack - pillOff <= 1200, `off=${pillOff} on=${pillBack} delta=${pillBack - pillOff}`);
await dialog().getByRole("button", { name: "Ok" }).click();
await page.waitForTimeout(500);
await pickChartType("Candles");
await page.waitForTimeout(500);

// ── 9. Status-line Background slider ────────────────────────────────────
console.log("\n== 9. Status-line Background ==");
const legendBefore = await legendBackgrounds(page);
console.log("legend backgrounds (off):", JSON.stringify(legendBefore));
await openSettings();
await dialog().getByRole("button", { name: "Status line", exact: true }).click();
await page.waitForTimeout(500);
const bgCheck = dialog().getByRole("checkbox", { name: "Background", exact: true });
if (!(await bgCheck.isChecked())) { await bgCheck.click(); await page.waitForTimeout(400); }
await dialog().locator('input[aria-label="Background opacity"]').fill("100");
await page.waitForTimeout(900);
const prefsBg = await readPrefs(page);
check("9a. Dialog stored Background on + opacity 100", prefsBg.showIndicatorBackground === "true" && prefsBg.indicatorBackgroundOpacity === "100", JSON.stringify({ b: prefsBg.showIndicatorBackground, o: prefsBg.indicatorBackgroundOpacity }));
const legendAfter = await legendBackgrounds(page);
console.log("legend backgrounds (on):", JSON.stringify(legendAfter));
check("9b. Legend background pill appears live", legendAfter.length > legendBefore.length, `before=${legendBefore.length} after=${legendAfter.length}`);
await dialog().getByRole("button", { name: "Ok" }).click();
await page.waitForTimeout(500);

// ── 10. Ok persists across reload ───────────────────────────────────────
console.log("\n== 10. Ok persists (reload) ==");
await openSettings();
await dialog().getByRole("button", { name: "Symbol", exact: true }).click();
await page.waitForTimeout(500);
await dialog().getByRole("button", { name: "Rising candle body" }).click();
await page.waitForTimeout(600);
await page.getByRole("button", { name: "Pick color #ff0000" }).click();
await page.waitForTimeout(400);
await page.fill('input[aria-label="Opacity percent"]', "100%");
await page.waitForTimeout(700);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await dialog().getByRole("button", { name: "Ok" }).click();
await page.waitForTimeout(600);
await pickChartType("Line");
await page.waitForTimeout(500);
await page.reload({ waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);
await page.mouse.move(1800, 500);
await page.waitForTimeout(400);
const prefsReload = await readPrefs(page);
console.log("stored after reload:", JSON.stringify({ body: prefsReload.candleUpColor, type: prefsReload.chartType }));
check("10a. Body red persists after reload", prefsReload.candleUpColor === "#ff0000", String(prefsReload.candleUpColor));
check("10b. Chart type Line persists after reload", prefsReload.chartType === "Line", String(prefsReload.chartType));
const lineBlackAfterReload = await countInClip(page, UPPER, IS_NEAR_BLACK);
check("10c. Line chart still renders after reload", lineBlackAfterReload > 300, `near-black=${lineBlackAfterReload}`);

await page.close();
await browser.close();
console.log(failures.length ? `\nFAILURES: ${failures.join(" | ")}` : "\nALL V7 WIRING CHECKS PASSED");
process.exit(failures.length ? 1 : 0);
