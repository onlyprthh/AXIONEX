// Axis density + toolbar size verification (v10) — task #2: the 1h chart
// showed only a few axis labels far apart with wide empty bands above and
// below the candles (EURUSD 1h: 4 labels at 0.01 steps), because the price
// window was fitted to ALL loaded bars (400 bars ≈ 17 days at 1h) instead
// of the bars actually in view. The fix fits the visible bars' range and
// centres on their midpoint; the native tick calculator then picks the
// step, so labels stay ~40–55px apart on every symbol/timeframe, as on
// real TradingView (live check 25 Nov 2026: USDJPY 1h 19 labels step
// 0.050 spacing ~40px; EURUSD 1h 14 labels step 0.00100 spacing ~52–54px).
// Also checks the TopToolbar interval buttons against the measured real
// TradingView sizes (row 36px, pill 32px high, 5px padding, radius ~5px,
// 13–14px between interval texts, 14px W-to-chevron).
// Demo server only: live forex is unreachable from this VM (Yahoo 429 at
// the edge, and the demo has no forex bundles), so the axis mechanics are
// verified on BTCUSD/ETHUSD, which run the identical pair-agnostic code
// path (visible-bars range + native adaptive step).
import { chromium } from "playwright-core";

const BASE = process.env.VERIFY_BASE || "http://localhost:5174/chart/";
const SHOTS = process.env.SHOTS_DIR || "/home/hatch/workspace/ws-shots";
const browser = await chromium.launch({ headless: true });

let failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  else { console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); failures.push(name); }
}

/** The price-scale axis zone: the narrow (~80px) canvas right of the pane. */
async function axisZone(page) {
  return await page.evaluate(() => {
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width >= 60 && r.width <= 110 && r.height > 400) {
        return { x0: Math.round(r.x), x1: Math.round(r.x + r.width), y0: Math.round(r.y), y1: Math.round(r.y + r.height) };
      }
    }
    return null;
  });
}

/** The main pane zone: the wide canvas. */
async function paneZone(page) {
  return await page.evaluate(() => {
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width > 800 && r.height > 400) {
        return { x0: Math.round(r.x), x1: Math.round(r.x + r.width), y0: Math.round(r.y), y1: Math.round(r.y + r.height) };
      }
    }
    return null;
  });
}

/**
 * Axis labels from the price-scale canvas pixels: dark text rows grouped
 * into bands (one band = one label). The black last-price pill is a solid
 * ~58px-wide block, so rows with >45 dark px are excluded (label text
 * strokes are 3–45 px per row). Takes the max across the painted +
 * transparent overlay canvases.
 */
async function axisLabels(page, zone) {
  return await page.evaluate(({ x0, x1, y0, y1 }) => {
    const dark = (r, g, b, a) => a > 200 && r < 80 && g < 80 && b < 80;
    const rows = new Array(y1 - y0 + 1).fill(0);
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
        let n = 0;
        for (let i = 0; i < img.length; i += 4) if (dark(img[i], img[i + 1], img[i + 2], img[i + 3])) n++;
        if (n > rows[y - y0]) rows[y - y0] = n;
      }
    }
    // Group consecutive text rows (3–45 dark px) into bands, allowing 1px gaps.
    const bands = [];
    let start = -1, last = -1;
    for (let i = 0; i < rows.length; i++) {
      const isText = rows[i] >= 3 && rows[i] <= 45;
      if (isText) { if (start < 0) start = i; last = i; }
      else if (start >= 0 && i - last > 1) { bands.push({ top: start, bottom: last }); start = -1; }
    }
    if (start >= 0) bands.push({ top: start, bottom: last });
    // Note: the bold-label overdraw at the last price can read as one
    // spurious band at the pill's centre — it inflates the count by one
    // and nudges the mean gap down a px or two, which the check bands
    // below already tolerate. Do NOT filter by distance to the pill: a
    // real label can sit within 10px of the pill centre, and removing it
    // creates a false ~100px gap.
    const centres = bands.map((b) => y0 + Math.round((b.top + b.bottom) / 2));
    // Merge bands <15px apart: the bold-label overdraw (and the tick mark)
    // can sit a few px off the native label, splitting one label into two
    // bands. Real label gaps are >=25px, so anything closer is one label.
    const merged = [];
    for (const c of centres) {
      const prev = merged[merged.length - 1];
      if (prev && c - prev.centre < 15) {
        prev.centre = Math.round((prev.centre * prev.n + c) / (prev.n + 1));
        prev.n++;
      } else {
        merged.push({ centre: c, n: 1 });
      }
    }
    const centresMerged = merged.map((m) => m.centre);
    const gaps = [];
    for (let i = 1; i < centresMerged.length; i++) gaps.push(centresMerged[i] - centresMerged[i - 1]);
    const mean = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
    return { count: centresMerged.length, centres: centresMerged, gaps, meanGap: Math.round(mean * 10) / 10, minGap: gaps.length ? Math.min(...gaps) : 0, maxGap: gaps.length ? Math.max(...gaps) : 0 };
  }, zone);
}

/**
 * Candle band in the main pane: rows with dark (bearish bodies/wicks) or
 * bullish-blue (#90BFF9) pixels. Returns the empty space above/below the
 * candles as % of pane height.
 */
async function candleBand(page, zone) {
  return await page.evaluate(({ x0, x1, y0, y1 }) => {
    const candlePx = (r, g, b, a) =>
      a > 200 && ((r < 80 && g < 80 && b < 80) || (r >= 120 && r <= 170 && g >= 175 && g <= 210 && b >= 230 && b <= 255));
    let top = -1, bottom = -1;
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
        for (let i = 0; i < img.length; i += 4) if (candlePx(img[i], img[i + 1], img[i + 2], img[i + 3])) n++;
        if (n >= 3) { if (top < 0) top = y; bottom = y; }
      }
    }
    const h = y1 - y0;
    return {
      top, bottom,
      emptyTopPct: top < 0 ? 100 : Math.round(((top - y0) / h) * 1000) / 10,
      emptyBottomPct: bottom < 0 ? 100 : Math.round(((y1 - bottom) / h) * 1000) / 10,
      paneH: h,
    };
  }, zone);
}

async function toolbarMeasures(page) {
  return await page.evaluate(() => {
    const bar = document.querySelector('div[role="toolbar"]');
    const group = document.querySelector('div[role="group"][aria-label="Starred intervals"]');
    if (!bar || !group) return null;
    const btns = [...group.querySelectorAll("button")];
    const textRect = (el) => {
      const node = el.firstChild;
      if (!node || node.nodeType !== 3) return null;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      return { left: r.left, right: r.right, width: r.width };
    };
    const items = btns.map((b) => {
      const r = b.getBoundingClientRect();
      const cs = getComputedStyle(b);
      return {
        label: b.textContent,
        active: b.getAttribute("aria-pressed") === "true",
        x: r.x, y: r.y, w: Math.round(r.width), h: Math.round(r.height),
        fontPx: parseFloat(cs.fontSize),
        bg: cs.backgroundColor,
        color: cs.color,
        text: textRect(b),
      };
    });
    const gaps = [];
    for (let i = 1; i < items.length; i++) {
      if (items[i - 1].text && items[i].text) gaps.push(Math.round((items[i].text.left - items[i - 1].text.right) * 10) / 10);
    }
    const chev = document.querySelector("#header-toolbar-intervals svg");
    const chevBox = chev ? chev.getBoundingClientRect() : null;
    const last = items[items.length - 1];
    return {
      rowH: Math.round(bar.getBoundingClientRect().height),
      items, gaps,
      wToChevron: last && last.text && chevBox ? Math.round((chevBox.left - last.text.right) * 10) / 10 : null,
    };
  });
}

async function loadChart(page, symbol, interval) {
  // BASE may carry an embedded query (the v7/v9/v11 convention) — strip it
  // before appending ours. Otherwise the URL gets a second `?` and
  // readChartUrl reads the first (malformed) `interval` value, which parses
  // to null and the app falls back to its default 15m, so the "1h" loads
  // silently measured a 15m chart (found via v12 check 4b).
  const base = BASE.split("?")[0];
  await page.goto(`${base}?symbol=${symbol}&interval=${interval}`, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(9000);
  const title = await page.title();
  const zone = await axisZone(page);
  const pane = await paneZone(page);
  return { title, zone, pane };
}

async function measureAxis(page, label) {
  const zone = await axisZone(page);
  const pane = await paneZone(page);
  const labels = await axisLabels(page, zone);
  const band = await candleBand(page, pane);
  console.log(`${label}: labels=${labels.count} meanGap=${labels.meanGap}px min=${labels.minGap} max=${labels.maxGap} | candles empty top=${band.emptyTopPct}% bottom=${band.emptyBottomPct}% (pane ${band.paneH}px)`);
  return { labels, band, zone, pane };
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("pageerror", (err) => console.log("PAGEERROR:", String(err).slice(0, 300)));

// ── 1. BTCUSD 5m fresh load ─────────────────────────────────────────────
console.log("\n== 1. BTCUSD 5m fresh load ==");
await loadChart(page, "BTCUSD", 5);
let m = await measureAxis(page, "BTCUSD 5m");
check("1a. 5m: dense labels (>=14, mean gap 25–65px)", m.labels.count >= 14 && m.labels.meanGap >= 25 && m.labels.meanGap <= 65, `count=${m.labels.count} meanGap=${m.labels.meanGap}`);
check("1b. 5m: no huge label gaps (max <= 90px; the pill straddle reaches ~78px)", m.labels.maxGap <= 90, `maxGap=${m.labels.maxGap}`);
check("1c. 5m: candles fill the pane (empty top/bottom 3–25%)", m.band.emptyTopPct >= 3 && m.band.emptyTopPct <= 25 && m.band.emptyBottomPct >= 3 && m.band.emptyBottomPct <= 25, `top=${m.band.emptyTopPct}% bottom=${m.band.emptyBottomPct}%`);
await page.screenshot({ path: `${SHOTS}/tv-axis-btcusd-5m-v10.png` });

// ── 2. BTCUSD 1h fresh load (the regression case: was 17 labels at ~60px,
//    candles squashed to 36% top / 27% bottom) ───────────────────────────
console.log("\n== 2. BTCUSD 1h fresh load ==");
await loadChart(page, "BTCUSD", 60);
m = await measureAxis(page, "BTCUSD 1h");
check("2a. 1h: dense labels (>=14, mean gap 25–65px)", m.labels.count >= 14 && m.labels.meanGap >= 25 && m.labels.meanGap <= 65, `count=${m.labels.count} meanGap=${m.labels.meanGap}`);
check("2b. 1h: no huge label gaps (max <= 90px; the pill straddle reaches ~78px)", m.labels.maxGap <= 90, `maxGap=${m.labels.maxGap}`);
check("2c. 1h: candles fill the pane (empty top/bottom 3–25%)", m.band.emptyTopPct >= 3 && m.band.emptyTopPct <= 25 && m.band.emptyBottomPct >= 3 && m.band.emptyBottomPct <= 25, `top=${m.band.emptyTopPct}% bottom=${m.band.emptyBottomPct}%`);
await page.screenshot({ path: `${SHOTS}/tv-axis-btcusd-1h-v10.png` });
await page.screenshot({ path: `${SHOTS}/tv-axis-btcusd-1h-axis-v10.png`, clip: { x: m.zone.x0 - 90, y: 40, width: m.zone.x1 - m.zone.x0 + 100, height: 900 } });

// ── 3. ETHUSD 1h fresh load (second symbol, different price scale) ──────
console.log("\n== 3. ETHUSD 1h fresh load ==");
await loadChart(page, "ETHUSD", 60);
m = await measureAxis(page, "ETHUSD 1h");
check("3a. 1h: dense labels (>=14, mean gap 25–65px)", m.labels.count >= 14 && m.labels.meanGap >= 25 && m.labels.meanGap <= 65, `count=${m.labels.count} meanGap=${m.labels.meanGap}`);
check("3b. 1h: no huge label gaps (max <= 90px; the pill straddle reaches ~78px)", m.labels.maxGap <= 90, `maxGap=${m.labels.maxGap}`);
check("3c. 1h: candles fill the pane (empty top/bottom 3–25%)", m.band.emptyTopPct >= 3 && m.band.emptyTopPct <= 25 && m.band.emptyBottomPct >= 3 && m.band.emptyBottomPct <= 25, `top=${m.band.emptyTopPct}% bottom=${m.band.emptyBottomPct}%`);
await page.screenshot({ path: `${SHOTS}/tv-axis-ethusd-1h-v10.png` });

// ── 4. TopToolbar interval buttons (real TV: row 36, pill 32 high, 5px
//    padding, radius ~5px, 13–14px between texts, 14px W-to-chevron) ─────
console.log("\n== 4. TopToolbar interval buttons ==");
await loadChart(page, "BTCUSD", 60);
const tb = await toolbarMeasures(page);
console.log("toolbar:", JSON.stringify(tb, null, 1));
check("4a. Toolbar row is 36px high", tb && tb.rowH === 36, `rowH=${tb?.rowH}`);
const btnHs = tb ? [...new Set(tb.items.map((i) => i.h))] : [];
check("4b. Interval buttons are 32px high", tb && btnHs.length === 1 && btnHs[0] === 32, `heights=${btnHs.join(",")}`);
const fonts = tb ? [...new Set(tb.items.map((i) => i.fontPx))] : [];
check("4c. Interval font is 14px", tb && fonts.length === 1 && fonts[0] === 14, `fonts=${fonts.join(",")}`);
const active = tb ? tb.items.find((i) => i.active) : null;
console.log(`active pill: label=${active?.label} w=${active?.w} textW=${active?.text?.width} bg=${active?.bg} color=${active?.color}`);
check("4d. Active pill is #303030 with #B8B8B8 text", active && active.bg === "rgb(48, 48, 48)" && active.color === "rgb(184, 184, 184)", `bg=${active?.bg} color=${active?.color}`);
check("4e. Active pill hugs its text (width = text + 10px ±3)", active && active.text && Math.abs(active.w - (active.text.width + 10)) <= 3, `w=${active?.w} textW=${active?.text?.width}`);
const gapMin = tb && tb.gaps.length ? Math.min(...tb.gaps) : 0;
const gapMax = tb && tb.gaps.length ? Math.max(...tb.gaps) : 0;
check("4f. Gaps between interval texts are 12–16px", tb && tb.gaps.length >= 2 && gapMin >= 12 && gapMax <= 16, `gaps=${tb?.gaps.join(",")}`);
check("4g. W-to-chevron gap is ~14px (8–16px to the svg edge)", tb && tb.wToChevron !== null && tb.wToChevron >= 8 && tb.wToChevron <= 16, `wToChevron=${tb?.wToChevron}`);
await page.screenshot({ path: `${SHOTS}/tv-toolbar-v10.png`, clip: { x: 0, y: 0, width: 1100, height: 60 } });

// ── 5. Reset view restores the fit after a manual price-axis zoom-out ────
console.log("\n== 5. Reset view after manual zoom-out ==");
await loadChart(page, "BTCUSD", 60);
const before = await measureAxis(page, "BTCUSD 1h (before zoom)");
const zone5 = await axisZone(page);
const axisCx = Math.round((zone5.x0 + zone5.x1) / 2);
const axisCy = Math.round((zone5.y0 + zone5.y1) / 2);
await page.mouse.move(axisCx, axisCy);
await page.mouse.wheel(0, 1200);
await page.waitForTimeout(1200);
const zoomed = await measureAxis(page, "BTCUSD 1h (zoomed out)");
// The zoom-out proof is the candle band: a wider price range makes the
// candles occupy less of the pane (empty space grows). The label count is
// NOT the signal — the native calculator keeps the step and shows more
// labels when the range widens a little.
const emptyBefore = before.band.emptyTopPct + before.band.emptyBottomPct;
const emptyZoomed = zoomed.band.emptyTopPct + zoomed.band.emptyBottomPct;
check("5a. Price-axis wheel zooms the range out (candles get smaller)", emptyZoomed >= emptyBefore + 5, `empty before=${emptyBefore}% after=${emptyZoomed}%`);
await page.evaluate(() => window.dispatchEvent(new Event("tvclone:reset-view")));
await page.waitForTimeout(1500);
const reset = await measureAxis(page, "BTCUSD 1h (after Reset view)");
check("5b. Reset view restores dense labels", reset.labels.count >= 14 && reset.labels.meanGap >= 25 && reset.labels.meanGap <= 65, `count=${reset.labels.count} meanGap=${reset.labels.meanGap}`);
check("5c. Reset view restores the candle fill", reset.band.emptyTopPct >= 3 && reset.band.emptyTopPct <= 25 && reset.band.emptyBottomPct >= 3 && reset.band.emptyBottomPct <= 25, `top=${reset.band.emptyTopPct}% bottom=${reset.band.emptyBottomPct}%`);
await page.screenshot({ path: `${SHOTS}/tv-axis-reset-v10.png` });

console.log(failures.length ? `\nFAILURES: ${failures.join(" | ")}` : "\nALL V10 AXIS CHECKS PASSED");
await browser.close();
process.exit(failures.length ? 1 : 0);
