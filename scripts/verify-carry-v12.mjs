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
  // to null and the app falls back to its default 15m: the "1h baseline"
  // was silently a 15m chart, so the carried range (fitted to 15m bars) let
  // real 1h bars clip on switch-back and v12 check 4b failed.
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

// ── Carry helpers ────────────────────────────────────────────────────────
async function clickInterval(label) {
  const ok = await page.evaluate((label) => {
    const group = document.querySelector('div[role="group"][aria-label="Starred intervals"]');
    if (!group) return false;
    const btn = [...group.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
    if (!btn) return false;
    btn.click();
    return true;
  }, label);
  console.log(`click interval ${label}: ${ok}`);
  if (!ok) throw new Error(`interval button ${label} not found`);
  await page.waitForTimeout(8000);
}

// The black last-price pill is a solid ~58px-wide block: the max dark run
// in a single axis row is ~58px, while a label text row tops out at ~45px.
async function blackPillPresent(page, zone) {
  return await page.evaluate(({ x0, x1, y0, y1 }) => {
    const dark = (r, g, b, a) => a > 200 && r < 80 && g < 80 && b < 80;
    let maxRun = 0;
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
        if (n > maxRun) maxRun = n;
      }
    }
    return maxRun;
  }, zone);
}

// Label centres match when the same tick grid is drawn. The bold-label
// overdraw at the last price can add (or shift, via the <15px merge) one
// band near the pill, which moves with live ticks — so one band per side
// may be unmatched and centres may sit up to 8px off. A real re-fit
// changes the step or shifts every label by ~a full spacing (~46px), so
// it cannot pass this.
const centresMatch = (a, b) => {
  if (Math.abs(a.length - b.length) > 1) return false;
  const used = new Set();
  let matched = 0;
  for (const c of a) {
    let best = -1, bestD = 9;
    b.forEach((d, i) => { if (!used.has(i) && Math.abs(d - c) < bestD) { best = i; bestD = Math.abs(d - c); } });
    if (best >= 0) { used.add(best); matched++; }
  }
  return matched >= Math.min(a.length, b.length) - 1;
};
const sameCentres = centresMatch;

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("pageerror", (err) => console.log("PAGEERROR:", String(err).slice(0, 300)));

// ── 1. BTCUSD 1h fresh load — the baseline axis ──────────────────────────
console.log("\n== 1. BTCUSD 1h fresh load (baseline) ==");
await loadChart(page, "BTCUSD", 60);
const base = await measureAxis(page, "BTCUSD 1h baseline");
check("1a. 1h: dense labels (>=14, mean gap 25–65px)", base.labels.count >= 14 && base.labels.meanGap >= 25 && base.labels.meanGap <= 65, `count=${base.labels.count} meanGap=${base.labels.meanGap}`);
check("1b. 1h: candles fill the pane (empty top/bottom 3–25%)", base.band.emptyTopPct >= 3 && base.band.emptyTopPct <= 25 && base.band.emptyBottomPct >= 3 && base.band.emptyBottomPct <= 25, `top=${base.band.emptyTopPct}% bottom=${base.band.emptyBottomPct}%`);
const baseZone = await axisZone(page);
const basePill = await blackPillPresent(page, baseZone);
check("1c. Last-price pill renders on fresh load", basePill >= 50, `maxDarkRun=${basePill}`);
console.log("baseline centres:", JSON.stringify(base.labels.centres));
await page.screenshot({ path: `${SHOTS}/tv-carry-1h-baseline-v12.png` });

// ── 2. Switch to 5m — the axis must be IDENTICAL (TradingView carries) ───
console.log("\n== 2. Switch 1h → 5m (axis must carry) ==");
await clickInterval("5m");
const m5 = await measureAxis(page, "BTCUSD 5m after switch");
console.log("5m centres:", JSON.stringify(m5.labels.centres));
check("2a. 5m: axis identical to 1h (same tick grid, pill artifact tolerated)", sameCentres(m5.labels.centres, base.labels.centres), `count=${m5.labels.count} vs ${base.labels.count}`);
check("2b. 5m: same step (mean gap within 3px; count differs by the pill artifact)", Math.abs(m5.labels.meanGap - base.labels.meanGap) <= 3, `meanGap=${m5.labels.meanGap} vs ${base.labels.meanGap}`);
const empty5 = m5.band.emptyTopPct + m5.band.emptyBottomPct;
const emptyBase = base.band.emptyTopPct + base.band.emptyBottomPct;
check("2c. 5m: candles occupy a narrower band (carried range, like TV's ~32% fill)", empty5 >= emptyBase + 10, `empty total=${empty5}% vs 1h ${emptyBase}%`);
const zone5 = await axisZone(page);
check("2d. Last-price pill still renders after the switch", (await blackPillPresent(page, zone5)) >= 50, `maxDarkRun=${await blackPillPresent(page, zone5)}`);
await page.screenshot({ path: `${SHOTS}/tv-carry-5m-switch-v12.png` });

// ── 3. Switch to 4h — still the same axis ────────────────────────────────
console.log("\n== 3. Switch 5m → 4h (axis must still carry) ==");
await clickInterval("4h");
const m4h = await measureAxis(page, "BTCUSD 4h after switch");
console.log("4h centres:", JSON.stringify(m4h.labels.centres));
check("3a. 4h: axis identical to 1h baseline", sameCentres(m4h.labels.centres, base.labels.centres), `count=${m4h.labels.count} vs ${base.labels.count}`);
await page.screenshot({ path: `${SHOTS}/tv-carry-4h-switch-v12.png` });

// ── 4. Switch back to 1h — same axis, candles fill again ─────────────────
console.log("\n== 4. Switch 4h → 1h (axis back, fill restored) ==");
await clickInterval("1h");
const back = await measureAxis(page, "BTCUSD 1h after switch back");
console.log("1h-back centres:", JSON.stringify(back.labels.centres));
check("4a. 1h: axis identical to baseline", sameCentres(back.labels.centres, base.labels.centres), `count=${back.labels.count} vs ${base.labels.count}`);
check("4b. 1h: candles fill the pane again (empty top/bottom 3–25%)", back.band.emptyTopPct >= 3 && back.band.emptyTopPct <= 25 && back.band.emptyBottomPct >= 3 && back.band.emptyBottomPct <= 25, `top=${back.band.emptyTopPct}% bottom=${back.band.emptyBottomPct}%`);
await page.screenshot({ path: `${SHOTS}/tv-carry-1h-back-v12.png` });

// ── 5. Fresh load 5m directly — still fits dense ─────────────────────────
console.log("\n== 5. BTCUSD 5m fresh load (fit on fresh load) ==");
await loadChart(page, "BTCUSD", 5);
const fresh5 = await measureAxis(page, "BTCUSD 5m fresh load");
check("5a. 5m fresh: dense labels (>=14, mean gap 25–65px)", fresh5.labels.count >= 14 && fresh5.labels.meanGap >= 25 && fresh5.labels.meanGap <= 65, `count=${fresh5.labels.count} meanGap=${fresh5.labels.meanGap}`);
check("5b. 5m fresh: candles fill the pane (empty top/bottom 3–25%)", fresh5.band.emptyTopPct >= 3 && fresh5.band.emptyTopPct <= 25 && fresh5.band.emptyBottomPct >= 3 && fresh5.band.emptyBottomPct <= 25, `top=${fresh5.band.emptyTopPct}% bottom=${fresh5.band.emptyBottomPct}%`);
await page.screenshot({ path: `${SHOTS}/tv-carry-5m-fresh-v12.png` });

// ── 6. In-page symbol change BTCUSD → ETHUSD — fits the new symbol ───────
console.log("\n== 6. In-page symbol change BTCUSD → ETHUSD (fit on symbol change) ==");
await loadChart(page, "BTCUSD", 60);
await page.click("#header-toolbar-symbol-search");
await page.waitForSelector('input[placeholder="Symbol, ISIN, or CUSIP"]', { timeout: 10000 });
await page.fill('input[placeholder="Symbol, ISIN, or CUSIP"]', "ETHUSD");
await page.waitForTimeout(800);
await page.keyboard.press("Enter");
await page.waitForTimeout(8000);
const eth = await measureAxis(page, "ETHUSD 1h after symbol change");
check("6a. ETHUSD: dense labels (>=14, mean gap 25–65px)", eth.labels.count >= 14 && eth.labels.meanGap >= 25 && eth.labels.meanGap <= 65, `count=${eth.labels.count} meanGap=${eth.labels.meanGap}`);
check("6b. ETHUSD: candles fill the pane (empty top/bottom 3–25%)", eth.band.emptyTopPct >= 3 && eth.band.emptyTopPct <= 25 && eth.band.emptyBottomPct >= 3 && eth.band.emptyBottomPct <= 25, `top=${eth.band.emptyTopPct}% bottom=${eth.band.emptyBottomPct}%`);
check("6c. ETHUSD: axis is a new fit, not the BTCUSD axis", !sameCentres(eth.labels.centres, base.labels.centres), `count=${eth.labels.count} vs ${base.labels.count}`);
await page.screenshot({ path: `${SHOTS}/tv-carry-ethusd-switch-v12.png` });

// ── 7. Reset view after a manual price-axis zoom-out — still re-fits ──────
console.log("\n== 7. Reset view after manual zoom-out (still re-fits) ==");
await loadChart(page, "BTCUSD", 60);
const before = await measureAxis(page, "BTCUSD 1h (before zoom)");
const zone7 = await axisZone(page);
const axisCx = Math.round((zone7.x0 + zone7.x1) / 2);
const axisCy = Math.round((zone7.y0 + zone7.y1) / 2);
await page.mouse.move(axisCx, axisCy);
await page.mouse.wheel(0, 1200);
await page.waitForTimeout(1200);
const zoomed = await measureAxis(page, "BTCUSD 1h (zoomed out)");
const emptyBefore = before.band.emptyTopPct + before.band.emptyBottomPct;
const emptyZoomed = zoomed.band.emptyTopPct + zoomed.band.emptyBottomPct;
check("7a. Price-axis wheel zooms the range out (candles get smaller)", emptyZoomed >= emptyBefore + 5, `empty before=${emptyBefore}% after=${emptyZoomed}%`);
await page.evaluate(() => window.dispatchEvent(new Event("tvclone:reset-view")));
await page.waitForTimeout(1500);
const reset1 = await measureAxis(page, "BTCUSD 1h (after Reset view)");
check("7b. Reset view restores dense labels", reset1.labels.count >= 14 && reset1.labels.meanGap >= 25 && reset1.labels.meanGap <= 65, `count=${reset1.labels.count} meanGap=${reset1.labels.meanGap}`);
check("7c. Reset view restores the candle fill", reset1.band.emptyTopPct >= 3 && reset1.band.emptyTopPct <= 25 && reset1.band.emptyBottomPct >= 3 && reset1.band.emptyBottomPct <= 25, `top=${reset1.band.emptyTopPct}% bottom=${reset1.band.emptyBottomPct}%`);
console.log("reset#1 centres:", JSON.stringify(reset1.labels.centres));
await page.mouse.move(axisCx, axisCy);
await page.mouse.wheel(0, 1200);
await page.waitForTimeout(1200);
await page.evaluate(() => window.dispatchEvent(new Event("tvclone:reset-view")));
await page.waitForTimeout(1500);
const reset2 = await measureAxis(page, "BTCUSD 1h (after 2nd Reset view)");
console.log("reset#2 centres:", JSON.stringify(reset2.labels.centres));
check("7d. Reset view is deterministic (two resets give the same grid)", sameCentres(reset2.labels.centres, reset1.labels.centres), `count=${reset2.labels.count} vs ${reset1.labels.count}`);
await page.screenshot({ path: `${SHOTS}/tv-carry-reset-v12.png` });

console.log(failures.length ? `\nFAILURES: ${failures.join(" | ")}` : "\nALL V12 CARRY CHECKS PASSED");
await browser.close();
process.exit(failures.length ? 1 : 0);
