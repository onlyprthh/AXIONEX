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

let BASE = process.env.VERIFY_BASE || "http://localhost:5174/chart/";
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
  // Phase 6 issue 4: allow up to 2 edge labels to differ. The carry is
  // judged by the matching centres (the price window); a bold label's
  // overdraw band and the bottom-edge label can legitimately appear or
  // disappear when the axis width changes, without the window moving.
  // A real carry failure (step change or a full-spacing shift) misaligns
  // many labels, so it still cannot pass this.
  if (Math.abs(a.length - b.length) > 2) return false;
  const used = new Set();
  let matched = 0;
  for (const c of a) {
    let best = -1, bestD = 9;
    b.forEach((d, i) => { if (!used.has(i) && Math.abs(d - c) < bestD) { best = i; bestD = Math.abs(d - c); } });
    if (best >= 0) { used.add(best); matched++; }
  }
  return matched >= Math.min(a.length, b.length) - 2;
};
const sameCentres = centresMatch;

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("pageerror", (err) => console.log("PAGEERROR:", String(err).slice(0, 300)));


// ── v14: EURUSD (and every forex/gold) axis density ──────────────────────
// Root cause: the five alternate chart-type series (Line / Area / Bars /
// Baseline / Heikin Ashi, added in the v7 wiring audit) were created with
// lightweight-charts' DEFAULT priceFormat (precision 2, minMove 0.01).
// They share the "right" price scale with the candle series, and their
// default minMove coarsened the scale's tick span: on forex (minMove
// 0.00001) the step went 0.0005 -> 0.001 and the label count halved
// (10 labels / ~97px gaps instead of ~20 / ~48px), on every chart, and
// Reset could not fix it because the range was never the problem — the
// tick span was. BTCUSD/ETHUSD (minMove 0.01 = the default) were
// unaffected, which is why all the crypto demo probes passed. The original
// clone has no alternate series, so its axis stays dense.
// Fix: every alternate series gets the symbol's custom priceFormat (same
// minMove as the candle series) at creation, and the priceFormat effect
// re-applies it to all six series on precision changes.
// This script is self-contained: it generates a deterministic EURUSD demo
// bundle + registers the symbol, spawns its own demo server on :5176, runs
// the checks, then kills the server and removes the temporary files.
import { spawn } from "node:child_process";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView";
const DATA_DIR = `${REPO}/src/services/demo/data`;
const INSTRUMENTS = `${REPO}/src/services/demo/instruments.ts`;
const PORT = 5176;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(rand) {
  let u = 0, v = 0;
  while (u === 0) u = rand();
  while (v === 0) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function genBundles() {
  const rand = mulberry32(42);
  const now = Math.floor(Date.now() / 1000);
  const nowH = now - (now % 3600);
  const bars = [];
  let price = 1.0850;
  for (let i = 0; i < 1000; i++) {
    const t = nowH - (999 - i) * 3600;
    const o = price;
    const c = o + gauss(rand) * 0.00035;
    const h = Math.max(o, c) + rand() * 0.0003;
    const l = Math.min(o, c) - rand() * 0.0003;
    price = c;
    bars.push({ time: t, open: +o.toFixed(5), high: +h.toFixed(5), low: +l.toFixed(5), close: +c.toFixed(5), volume: +(0.5 + rand() * 11.5).toFixed(2) });
  }
  fs.writeFileSync(`${DATA_DIR}/EURUSD_1h.json`, JSON.stringify(bars));
  const rand1m = mulberry32(7);
  const bars1m = [];
  let p1 = 1.0960;
  const t0 = now - 1999 * 60;
  for (let i = 0; i < 2000; i++) {
    const o = p1;
    const c = o + gauss(rand1m) * 0.00006;
    const h = Math.max(o, c) + rand1m() * 0.00005;
    const l = Math.min(o, c) - rand1m() * 0.00005;
    p1 = c;
    bars1m.push({ time: t0 + i * 60, open: +o.toFixed(5), high: +h.toFixed(5), low: +l.toFixed(5), close: +c.toFixed(5), volume: +(0.1 + rand1m() * 1.9).toFixed(2) });
  }
  fs.writeFileSync(`${DATA_DIR}/EURUSD_1m.json`, JSON.stringify(bars1m));
}
const EURUSD_ENTRY = `  {
    id: "EURUSD",
    name: "EURUSD",
    displayName: "Euro / U.S. Dollar",
    category: "FOREX",
    contractSize: 1,
    tickSize: 0.00001,
    tickValue: 0.00001,
    marginPercent: 1,
    maxLeverage: 100,
    commission: 0,
    swapLong: 0,
    swapShort: 0,
    tradingHoursStart: null,
    tradingHoursEnd: null,
    isActive: true,
  },
`;
const instrumentsOrig = fs.readFileSync(INSTRUMENTS, "utf8");
let vite = null;
async function waitReady(url, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await fetch(url); if (r.ok) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}
async function priceAt(pg, x, y) {
  await pg.mouse.click(x, y, { button: "right" });
  await pg.waitForTimeout(900);
  const t = await pg.evaluate(() => document.body.innerText.match(/Copy price ([0-9.]+)/)?.[1] ?? null);
  await pg.keyboard.press("Escape");
  await pg.waitForTimeout(400);
  return t ? parseFloat(t) : null;
}

try {
  console.log("setup: generating deterministic EURUSD demo bundles…");
  genBundles();
  if (!instrumentsOrig.includes('id: "EURUSD"')) {
    fs.writeFileSync(INSTRUMENTS, instrumentsOrig.replace(
      'export const DEMO_SYMBOLS: Symbol[] = [\n  crypto("BTCUSD", "Bitcoin", 0.01),',
      `export const DEMO_SYMBOLS: Symbol[] = [\n${EURUSD_ENTRY}  crypto("BTCUSD", "Bitcoin", 0.01),`,
    ));
  }
  console.log("setup: starting demo server on :5176…");
  vite = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], {
    cwd: REPO, env: { ...process.env, VITE_DATA_PROVIDERS: "demo" }, stdio: "ignore",
    // Detached so teardown can kill the whole process group: `npx` spawns
    // the real vite child, and killing only npx would orphan it on the port.
    detached: true,
  });
  if (!(await waitReady(`http://localhost:${PORT}/`))) throw new Error("demo server did not come up");
  BASE = `http://localhost:${PORT}/chart/`;

  // ── 1. EURUSD 1h fresh load — dense ──────────────────────────────────
  console.log("\n== 1. EURUSD 1h fresh load ==");
  await loadChart(page, "EURUSD", 60);
  const fresh = await measureAxis(page, "EURUSD 1h fresh");
  check("1a. EURUSD 1h: dense labels (>=16, mean gap 25–65px)", fresh.labels.count >= 16 && fresh.labels.meanGap >= 25 && fresh.labels.meanGap <= 65, `count=${fresh.labels.count} meanGap=${fresh.labels.meanGap}`);
  check("1b. EURUSD 1h: candles fill the pane (empty top/bottom 3–25%)", fresh.band.emptyTopPct >= 3 && fresh.band.emptyTopPct <= 25 && fresh.band.emptyBottomPct >= 3 && fresh.band.emptyBottomPct <= 25, `top=${fresh.band.emptyTopPct}% bottom=${fresh.band.emptyBottomPct}%`);
  await page.screenshot({ path: `${SHOTS}/tv-axis-eurusd-v14.png` });

  // ── 2. Right-click price tracks the axis (dense 0.0005 step) ──────────
  console.log("\n== 2. Right-click price matches the axis ==");
  const centres = fresh.labels.centres;
  const pane = fresh.pane;
  const clickX = Math.round(pane.x0 + (pane.x1 - pane.x0) * 0.5);
  const p0 = await priceAt(page, clickX, centres[0]);
  const p1 = await priceAt(page, clickX, centres[1]);
  console.log(`label[0] Y=${centres[0]} -> ${p0}; label[1] Y=${centres[1]} -> ${p1}`);
  const step = p0 != null && p1 != null ? Math.abs(p0 - p1) : null;
  check("2a. Right-click prices at two adjacent labels differ by the dense step 0.0005 (±0.00005)", step != null && Math.abs(step - 0.0005) < 0.00005, `step=${step}`);
  check("2b. Right-click price lands on a 0.0005 grid value", p0 != null && Math.abs(p0 / 0.0005 - Math.round(p0 / 0.0005)) < 0.05, `price=${p0}`);

  // ── 3. Reset view restores the dense axis ─────────────────────────────
  console.log("\n== 3. Reset view (Alt+R) ==");
  await page.keyboard.press("Alt+r");
  await page.waitForTimeout(3000);
  const reset = await measureAxis(page, "EURUSD 1h after Reset");
  check("3a. After Reset: dense labels (>=16, mean gap 25–65px)", reset.labels.count >= 16 && reset.labels.meanGap >= 25 && reset.labels.meanGap <= 65, `count=${reset.labels.count} meanGap=${reset.labels.meanGap}`);
  await page.screenshot({ path: `${SHOTS}/tv-axis-eurusd-reset-v14.png` });

  // ── 4. Carry: 1h -> 5m keeps the axis, still dense ────────────────────
  console.log("\n== 4. Switch 1h -> 5m (axis must carry, still dense) ==");
  await clickInterval("5m");
  const m5 = await measureAxis(page, "EURUSD 5m after switch");
  check("4a. 5m: axis carried from 1h (same label centres)", sameCentres(m5.labels.centres, reset.labels.centres), `1h=${JSON.stringify(reset.labels.centres)} 5m=${JSON.stringify(m5.labels.centres)}`);
  check("4b. 5m: still dense (>=16 labels)", m5.labels.count >= 16, `count=${m5.labels.count}`);

  // ── 5. Scale stability over live ticks (glitch check) ─────────────────
  console.log("\n== 5. Scale stability over live ticks (5 samples, 4s apart) ==");
  await clickInterval("1h");
  await page.waitForTimeout(3000);
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const m = await measureAxis(page, `stability sample ${i}`);
    samples.push({ centres: m.labels.centres, meanGap: m.labels.meanGap, band: m.band });
    await page.waitForTimeout(4000);
  }
  // Note: the bold-label overdraw can split one label into two pixel bands
  // (or merge two into one), so the raw band count flips by one between
  // samples — that is a measurement artefact, not a scale jump. Judge
  // stability by the range anchors instead: the first/last label centres
  // and the mean gap must not move while the candles sit still.
  const counts = samples.map((s) => s.centres.length);
  const countSpread = Math.max(...counts) - Math.min(...counts);
  const firsts = samples.map((s) => s.centres[0]);
  const lasts = samples.map((s) => s.centres[s.centres.length - 1]);
  const gaps = samples.map((s) => s.meanGap);
  const anchorDrift = Math.max(
    Math.max(...firsts) - Math.min(...firsts),
    Math.max(...lasts) - Math.min(...lasts),
  );
  const gapSpread = Math.max(...gaps) - Math.min(...gaps);
  const bandStable = samples.every((s) => Math.abs(s.band.emptyTopPct - samples[0].band.emptyTopPct) <= 1 && Math.abs(s.band.emptyBottomPct - samples[0].band.emptyBottomPct) <= 1);
  console.log("label counts per sample:", counts.join(", "), "| anchor drift:", anchorDrift, "px | mean-gap spread:", gapSpread.toFixed(1), "px | candle band stable:", bandStable);
  check("5a. Label count stable across live ticks (spread <= 1)", countSpread <= 1, `counts=${counts.join(",")}`);
  check("5b. Axis anchors do not jump (first/last centres within 12px, mean-gap spread <= 5px)", anchorDrift <= 12 && gapSpread <= 5, `anchorDrift=${anchorDrift}px gapSpread=${gapSpread.toFixed(1)}px`);
  check("5c. Candle band does not jump (empty top/bottom within 1pp)", bandStable, `tops=${samples.map((s) => s.band.emptyTopPct).join(",")}`);

  // ── 6. BTCUSD 1h fresh — crypto must stay dense ───────────────────────
  console.log("\n== 6. BTCUSD 1h fresh load (no regression) ==");
  await loadChart(page, "BTCUSD", 60);
  const btc = await measureAxis(page, "BTCUSD 1h fresh");
  check("6a. BTCUSD 1h: dense labels (>=18, mean gap 25–65px)", btc.labels.count >= 18 && btc.labels.meanGap >= 25 && btc.labels.meanGap <= 65, `count=${btc.labels.count} meanGap=${btc.labels.meanGap}`);
  await page.screenshot({ path: `${SHOTS}/tv-axis-btcusd-v14.png` });
} finally {
  console.log("\nteardown: stopping :5176 server and removing temporary EURUSD files…");
  if (vite) {
    try { process.kill(-vite.pid, "SIGTERM"); } catch { vite.kill("SIGTERM"); }
    await new Promise((r) => setTimeout(r, 2000));
  }
  try { fs.unlinkSync(`${DATA_DIR}/EURUSD_1h.json`); } catch { /* already gone */ }
  try { fs.unlinkSync(`${DATA_DIR}/EURUSD_1m.json`); } catch { /* already gone */ }
  fs.writeFileSync(INSTRUMENTS, instrumentsOrig);
}

console.log(failures.length ? `\nFAILURES: ${failures.join(" | ")}` : "\nALL V14 AXIS CHECKS PASSED");
await browser.close();
process.exit(failures.length ? 1 : 0);
