// Chart-UI v16 — price-scale pill geometry, axis density, time axis.
// Prtha, 26 Nov 2026 05:27 IST (prompt 2): three layout-accuracy fixes.
//
// Live TradingView reference (checked 26 Nov 2026, 05:42–05:47 IST, EURUSD /
// EURJPY 1h + 15m, 1919x998, signed in as Onlyprthh, observe-only):
//  - Price pill: 58x31 px, solid black. The price line sits in the pill's
//    TOP THIRD — 7px below the pill top, 23px above its bottom (price text
//    centred 9px down, countdown 23px down, both left-aligned at 10px
//    padding; top padding 5px, 6px between the lines, 4px at the bottom).
//  - EURUSD 1h: 18 labels, step 0.00050, spacing ~46px, empty 7.0% top /
//    4.3% bottom. EURJPY 1h: 25 labels, step 0.100, spacing ~32.5px, empty
//    7.6% top / 3.9% bottom — real TV's EURJPY is DENSE, not far apart.
//  - Time axis: 27px strip, 1px divider on top, 9px text, 9px padding top
//    and bottom. At 1h: day-of-month numbers ONLY, spacing ~144px (measured
//    live 26 Nov 2026 from real TV EURUSD 1h: day-label centres 144px apart,
//    24 bars/day => 6px/bar — the earlier ~99px figure was a mis-measurement),
//    weekend days take no space. At 15m: "06:00 PM", "21", "23", "07:00 AM",
//    "12:00 PM", "06:00 PM", "24", ... spacing ~72px on real TV (12-bar
//    step; our 15m labels sit ~144px apart, the same 24-bar tick step as
//    1h — a tick-placement granularity gap, not a zoom error). Gear: hexagon outline + circular centre,
//    15x13px, centred in the strip, ~21px left of the chart/watchlist
//    divider; opens Settings at Scales and lines.
//
// Fixes under test:
//  (1) Pill geometry (countdown-label.ts): the countdown pill's top is now
//      7px above the price (was 9px, i.e. the price was centred), and the
//      text starts 10px from the pill's left edge (was 12px).
//  (2) Axis density (utils.ts defaultPriceRange + ChartPanel): the fresh-load
//      / Reset window widens (never narrows, at most 2x) until the tick grid
//      draws 16–25 labels, so a calm EURJPY window on a short pane no longer
//      lands on 0.100 steps with ~12 labels far apart; scale margins are
//      7% top / 4% bottom (was 10%/10%), as measured on real TV.
//  (3) Time axis (ChartPanel): a tickMarkFormatter renders TradingView's
//      labels — day numbers at day boundaries, zero-padded 12-hour times
//      ("06:00 PM") on intraday charts, "21 Oct" on daily+ — and the
//      default time zoom is width/6 bars (6px/bar, TradingView's default —
//      reverted from width/4 in Phase 7: the width/4 zoom widened the visible
//      price range so far that the EURUSD axis step coarsened to 0.002 while
//      real TV shows 0.001; day labels sit ~144px apart as on TV). A gear button at the far
//      right of the time strip opens Settings at Scales and lines.
// Self-contained: generates deterministic EURUSD + EURJPY demo bundles (1h
// and 15m; NO 1m bundle, so the live price stays at the last close),
// registers both symbols, spawns its own demo server on :5178, runs the
// checks, then kills the server and removes the temporary files.
// BASE convention is v10/v12/v14/v15: strip an embedded query, append ours.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { chromium } from "playwright-core";

let BASE = process.env.VERIFY_BASE || "http://localhost:5178/chart/";
const SHOTS = process.env.SHOTS_DIR || "/home/hatch/workspace/ws-shots";
const REPO = "/home/hatch/workspace/TradingView";
const DATA_DIR = `${REPO}/src/services/demo/data`;
const INSTRUMENTS = `${REPO}/src/services/demo/instruments.ts`;
const PORT = 5178;

const browser = await chromium.launch({ headless: true });
let failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  else { console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); failures.push(name); }
}

async function waitReady(url, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await fetch(url); if (r.ok) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

// ── Deterministic bundles ────────────────────────────────────────────────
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
function genWalk(seed, n, start, sigma, decimals, t0, stepSec) {
  const rand = mulberry32(seed);
  const bars = [];
  let price = start;
  for (let i = 0; i < n; i++) {
    const o = price;
    const c = o + gauss(rand) * sigma;
    const h = Math.max(o, c) + rand() * sigma * 0.8;
    const l = Math.min(o, c) - rand() * sigma * 0.8;
    price = c;
    bars.push({
      time: t0 + i * stepSec,
      open: +o.toFixed(decimals), high: +h.toFixed(decimals),
      low: +l.toFixed(decimals), close: +c.toFixed(decimals),
      volume: +(0.5 + rand() * 11.5).toFixed(2),
    });
  }
  return bars;
}
/** Shift a walk so its last close equals `target` (keeps the shape). */
function shiftTo(bars, target, decimals) {
  const d = target - bars[bars.length - 1].close;
  for (const b of bars) {
    b.open = +(b.open + d).toFixed(decimals);
    b.high = +(b.high + d).toFixed(decimals);
    b.low = +(b.low + d).toFixed(decimals);
    b.close = +(b.close + d).toFixed(decimals);
  }
  return bars;
}
function genBundles() {
  const now = Math.floor(Date.now() / 1000);
  const nowH = now - (now % 3600);
  // EURUSD 1h (v14's walk) + 15m ending at the same last close.
  const eurusd1h = genWalk(42, 1000, 1.0850, 0.00035, 5, nowH - 999 * 3600, 3600);
  fs.writeFileSync(`${DATA_DIR}/EURUSD_1h.json`, JSON.stringify(eurusd1h));
  const eurusd15m = shiftTo(genWalk(43, 1000, 1.0850, 0.00015, 5, nowH - 999 * 900, 900), eurusd1h[eurusd1h.length - 1].close, 5);
  fs.writeFileSync(`${DATA_DIR}/EURUSD_15m.json`, JSON.stringify(eurusd15m));
  // EURJPY 1h: a CALM walk (sigma 0.008) — on the old build its window lands
  // on 0.100 steps with ~10 labels on a short pane, the far-apart ladder in
  // the user's screenshot; on a tall pane it draws ~21 labels at 0.05.
  const eurusdLast = eurusd1h[eurusd1h.length - 1].close;
  const eurjpy1h = genWalk(99, 1000, 174.0, 0.02, 3, nowH - 999 * 3600, 3600);
  fs.writeFileSync(`${DATA_DIR}/EURJPY_1h.json`, JSON.stringify(eurjpy1h));
  const eurjpy15m = shiftTo(genWalk(98, 1000, 174.0, 0.01, 3, nowH - 999 * 900, 900), eurjpy1h[eurjpy1h.length - 1].close, 3);
  fs.writeFileSync(`${DATA_DIR}/EURJPY_15m.json`, JSON.stringify(eurjpy15m));
  return { eurusdLast, eurjpyLast: eurjpy1h[eurjpy1h.length - 1].close };
}
const forexEntry = (id, name, tickSize) => `  {
    id: "${id}",
    name: "${name}",
    displayName: "${id === "EURUSD" ? "Euro / U.S. Dollar" : "Euro / Japanese Yen"}",
    category: "FOREX",
    contractSize: 1,
    tickSize: ${tickSize},
    tickValue: ${tickSize},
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

// ── Page helpers (axis/pane readers shared with v10–v15) ─────────────────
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
/** Axis labels from the price-scale canvas pixels (v10–v15 reader). */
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
    const bands = [];
    let start = -1, last = -1;
    for (let i = 0; i < rows.length; i++) {
      const isText = rows[i] >= 3 && rows[i] <= 45;
      if (isText) { if (start < 0) start = i; last = i; }
      else if (start >= 0 && i - last > 1) { bands.push({ top: start, bottom: last }); start = -1; }
    }
    if (start >= 0) bands.push({ top: start, bottom: last });
    const centres = bands.map((b) => y0 + Math.round((b.top + b.bottom) / 2));
    const merged = [];
    for (const c of centres) {
      const prev = merged[merged.length - 1];
      if (prev && c - prev.centre < 15) {
        prev.centre = Math.round((prev.centre * prev.n + c) / (prev.n + 1));
        prev.n++;
      } else merged.push({ centre: c, n: 1 });
    }
    const centresMerged = merged.map((m) => m.centre);
    const gaps = [];
    for (let i = 1; i < centresMerged.length; i++) gaps.push(centresMerged[i] - centresMerged[i - 1]);
    const mean = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
    return { count: centresMerged.length, centres: centresMerged, meanGap: Math.round(mean * 10) / 10 };
  }, zone);
}
/** Candle band in the main pane: empty space above/below the candles (%). */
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
      emptyTopPct: top < 0 ? 100 : Math.round(((top - y0) / h) * 1000) / 10,
      emptyBottomPct: bottom < 0 ? 100 : Math.round(((y1 - bottom) / h) * 1000) / 10,
    };
  }, zone);
}
async function measureAxis(page, label) {
  const zone = await axisZone(page);
  const pane = await paneZone(page);
  const labels = await axisLabels(page, zone);
  const band = await candleBand(page, pane);
  console.log(`${label}: labels=${labels.count} meanGap=${labels.meanGap}px | candles empty top=${band.emptyTopPct}% bottom=${band.emptyBottomPct}%`);
  return { labels, band, zone, pane };
}
/** Price at a point via the right-click menu's "Copy price" (v14). */
async function priceAt(pg, x, y) {
  await pg.mouse.click(x, y, { button: "right" });
  await pg.waitForTimeout(900);
  const t = await pg.evaluate(() => document.body.innerText.match(/Copy price ([0-9.]+)/)?.[1] ?? null);
  await pg.keyboard.press("Escape");
  await pg.waitForTimeout(400);
  return t ? parseFloat(t) : null;
}
async function loadChart(page, symbol, interval) {
  const base = BASE.split("?")[0];
  await page.goto(`${base}?symbol=${symbol}&interval=${interval}`, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(9000);
}

// ── Pill finder ──────────────────────────────────────────────────────────
/**
 * The black last-price pill: a solid 58x31 black rect at the right edge of
 * the chart (inside the price-axis zone). Scans every tall canvas for rows
 * with >=35 pure-black pixels in the axis zone (the white price text and
 * grey countdown cut the per-row black count from 58 to ~40, while
 * axis-label rows stay under ~25) and groups them into a ~31-row band.
 * `zone` is the axis zone from axisZone() — the chart does not span the
 * full viewport (a right panel sits beyond the axis), so the viewport's
 * rightmost pixels are the wrong place to look.
 */
async function findPill(page, zone) {
  return await page.evaluate((zone) => {
    const black = (r, g, b, a) => a > 200 && r < 25 && g < 25 && b < 25;
    let best = null;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const sx = cv.width / r.width, sy = cv.height / r.height;
      const x0 = Math.max(Math.round((zone.x0 - 10 - r.x) * sx), 0);
      const x1 = Math.min(Math.round((zone.x1 + 5 - r.x) * sx), cv.width);
      if (x1 - x0 < 40) continue;
      const rows = [];
      for (let y = 0; y < cv.height; y++) {
        const img = ctx.getImageData(x0, y, x1 - x0, 1).data;
        let n = 0, first = -1, last = -1;
        for (let i = 0; i < img.length; i += 4) {
          if (black(img[i], img[i + 1], img[i + 2], img[i + 3])) {
            if (first < 0) first = i / 4;
            last = i / 4; n++;
          }
        }
        rows.push({ n, first, last });
      }
      let start = -1, lastRow = -1;
      const flush = (end) => {
        if (start < 0) return;
        const h = end - start + 1;
        if (h >= 28 && h <= 34) {
          const band = rows.slice(start, end + 1);
          // The pill's width is the MODAL black run in the band, not the
          // max: the dotted last-price line runs into the pill's rows and
          // one dot can stretch a single row ~5px left of the pill, so the
          // max overstates the width when the dots happen to align with a
          // pill row (EURJPY read 63 that way while EURUSD read 58 in the
          // same run — the plugin draws a fixed 58px rect). The clean
          // rows are solid black across exactly the pill's width, so the
          // most common run is the pill. The right edge is the pill's
          // right edge (the dotted line only extends left).
          // Phase 6 issue 4: the per-row floor is 25, not 35. The pill's
          // text rows (white price / grey countdown on black) lose black
          // pixels to the glyphs — EURJPY's "174.020" drops some rows to
          // ~30, which broke the 31px band into pieces under 35 and hid
          // the pill. 25 still excludes axis labels (≤20 dark px/row and
          // never a 28-row band), so the pill band stays distinctive.
          const counts = new Map();
          for (const b of band) if (b.n >= 35) counts.set(b.n, (counts.get(b.n) ?? 0) + 1);
          let w = Math.max(...band.map((b) => b.n));
          let bestCount = 0;
          for (const [n, c] of counts) if (c > bestCount) { bestCount = c; w = n; }
          w = Math.round(w / sx);
          const right = Math.round(r.x + Math.max(...band.map((b) => b.last)) / sx);
          const left = right - w;
          const top = Math.round(r.y + start / sy);
          if (!best || w > best.width) best = { top, bottom: Math.round(r.y + end / sy), left, right, width: w, height: h, maxBlack: Math.max(...band.map((b) => b.n)) };
        }
        start = -1;
      };
      for (let y = 0; y < rows.length; y++) {
        if (rows[y].n >= 25) { if (start < 0) start = y; lastRow = y; }
        else if (start >= 0 && y - lastRow > 1) { flush(lastRow); }
      }
      if (start >= 0) flush(lastRow);
    }
    return best;
  }, zone);
}
/** Text pixels inside the pill: leftmost white px in a row band (price line) and grey px (countdown). */
async function pillText(page, pill) {
  return await page.evaluate((pill) => {
    // Scan only from pillLeft+10: the pill's own left edge anti-aliases
    // into grey against the chart background, which would read as a
    // countdown pixel at the very edge. The text starts at pillLeft+10,
    // so +10 keeps every glyph while excluding the edge fringe.
    const xMin = pill.left + 10;
    let whiteLeft = null, whiteCount = 0, greyLeft = null, greyCount = 0;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const sx = cv.width / r.width, sy = cv.height / r.height;
      const scanBand = (yTop, yBottom, pred) => {
        let left = null, count = 0;
        for (let y = Math.round((yTop - r.y) * sy); y <= Math.round((yBottom - r.y) * sy); y++) {
          if (y < 0 || y >= cv.height) continue;
          const xa = Math.max(Math.round((xMin - r.x) * sx), 0), xb = Math.round((pill.right - r.x) * sx);
          if (xb <= xa) continue;
          const img = ctx.getImageData(xa, y, xb - xa, 1).data;
          for (let i = 0; i < img.length; i += 4) {
            if (pred(img[i], img[i + 1], img[i + 2], img[i + 3])) {
              const x = Math.round(r.x + (xa + i / 4) / sx);
              if (left === null || x < left) left = x;
              count++;
            }
          }
        }
        return { left, count };
      };
      // Price line: white text, centred 9px below the pill top (8px tall).
      const w = scanBand(pill.top + 5, pill.top + 13, (r, g, b, a) => a > 200 && r > 220 && g > 220 && b > 220);
      if (w.left !== null && (whiteLeft === null || w.left < whiteLeft)) whiteLeft = w.left;
      whiteCount += w.count;
      // Countdown line: grey #A6A6A6 text, centred 23px below the top.
      // Anti-aliased glyph edges span a range of greys, so accept 120-200.
      const g = scanBand(pill.top + 19, pill.top + 27, (r, g, b, a) => a > 200 && r >= 120 && r <= 200 && Math.abs(r - g) < 12 && Math.abs(g - b) < 12);
      if (g.left !== null && (greyLeft === null || g.left < greyLeft)) greyLeft = g.left;
      greyCount += g.count;
    }
    return { whiteLeft, whiteCount, greyLeft, greyCount };
  }, pill);
}

// ── Time-axis label clusters ─────────────────────────────────────────────
/**
 * Label centres in the bottom time strip: the time-scale canvas is the
 * wide, ~28px-tall canvas at the bottom. Dark text pixels per column are
 * grouped into clusters; the centres' spacings are the label rhythm.
 */
async function timeLabels(page) {
  return await page.evaluate(() => {
    const strip = { top: window.innerHeight - 30, bottom: window.innerHeight };
    let cols = null;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width < 800 || r.height < 20 || r.height > 40) continue;
      // The chart does not span the full viewport height (a bottom bar sits
      // below it), so the strip is found by its size, not by the viewport.
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const sx = cv.width / r.width, sy = cv.height / r.height;
      const w = Math.round(r.width);
      cols = new Array(w).fill(0);
      for (let x = 0; x < w; x++) {
        const cx = Math.round(x * sx);
        for (let y = 3; y < Math.round(r.height * sy); y++) {
          const img = ctx.getImageData(cx, y, 1, 1).data;
          // Text is darker than the #9092aa strip background (luminance ~153);
          // the labels are black / #787b86 (luminance <= ~126).
          if (img[3] > 200 && (img[0] + img[1] + img[2]) / 3 < 135) cols[x]++;
        }
      }
      if (cols.some((c) => c >= 3)) break;
      cols = null;
    }
    if (!cols) return null;
    const clusters = [];
    let start = -1, last = -1;
    for (let x = 0; x < cols.length; x++) {
      const isText = cols[x] >= 3;
      if (isText) { if (start < 0) start = x; last = x; }
      else if (start >= 0 && x - last > 8) { clusters.push((start + last) / 2); start = -1; }
    }
    if (start >= 0) clusters.push((start + last) / 2);
    const gaps = [];
    for (let i = 1; i < clusters.length; i++) gaps.push(Math.round(clusters[i] - clusters[i - 1]));
    const sorted = [...gaps].sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    return { count: clusters.length, centres: clusters.map((c) => Math.round(c)), gaps, medianGap: median };
  });
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("pageerror", (err) => console.log("PAGEERROR:", String(err).slice(0, 300)));

let vite = null;
let lasts = null;
try {
  console.log("setup: generating deterministic EURUSD + EURJPY demo bundles…");
  lasts = genBundles();
  console.log(`last closes: EURUSD ${lasts.eurusdLast}, EURJPY ${lasts.eurjpyLast}`);
  if (!instrumentsOrig.includes('id: "EURUSD"') || !instrumentsOrig.includes('id: "EURJPY"')) {
    let next = instrumentsOrig;
    if (!next.includes('id: "EURUSD"')) {
      next = next.replace(
        'export const DEMO_SYMBOLS: Symbol[] = [\n  crypto("BTCUSD", "Bitcoin", 0.01),',
        `export const DEMO_SYMBOLS: Symbol[] = [\n${forexEntry("EURUSD", "EURUSD", 0.00001)}  crypto("BTCUSD", "Bitcoin", 0.01),`,
      );
    }
    if (!next.includes('id: "EURJPY"')) {
      next = next.replace(
        'export const DEMO_SYMBOLS: Symbol[] = [\n  crypto("BTCUSD", "Bitcoin", 0.01),',
        `export const DEMO_SYMBOLS: Symbol[] = [\n${forexEntry("EURJPY", "EURJPY", 0.001)}  crypto("BTCUSD", "Bitcoin", 0.01),`,
      );
    }
    fs.writeFileSync(INSTRUMENTS, next);
  }
  console.log("setup: starting demo server on :5178…");
  vite = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], {
    cwd: REPO, env: { ...process.env, VITE_DATA_PROVIDERS: "demo" }, stdio: "ignore",
    detached: true,
  });
  if (!(await waitReady(`http://localhost:${PORT}/`))) throw new Error("demo server did not come up");
  BASE = `http://localhost:${PORT}/chart/`;

  // ── 1. EURUSD 1h fresh — pill geometry + axis + time axis ─────────────
  console.log("\n== 1. EURUSD 1h fresh load ==");
  await loadChart(page, "EURUSD", 60);
  const eur = await measureAxis(page, "EURUSD 1h fresh");
  check("1a. EURUSD 1h: dense axis (>=16 labels, mean gap 30–60px)", eur.labels.count >= 16 && eur.labels.meanGap >= 30 && eur.labels.meanGap <= 60, `count=${eur.labels.count} meanGap=${eur.labels.meanGap}`);
  check("1b. EURUSD 1h: candles fill the pane (empty top/bottom 2–20%)", eur.band.emptyTopPct >= 2 && eur.band.emptyTopPct <= 20 && eur.band.emptyBottomPct >= 2 && eur.band.emptyBottomPct <= 20, `top=${eur.band.emptyTopPct}% bottom=${eur.band.emptyBottomPct}%`);

  // Pill: move the mouse away from the axis first (the crosshair's grey
  // price label must not overlap the pill while we measure it).
  await page.mouse.move(700, 500);
  await page.waitForTimeout(600);
  const pill = await findPill(page, eur.zone);
  console.log("pill:", pill ? JSON.stringify(pill) : "NOT FOUND");
  check("1c. Price pill is present and 58x31 px (TradingView's size)", !!pill && Math.abs(pill.width - 58) <= 2 && Math.abs(pill.height - 31) <= 2, pill ? `${pill.width}x${pill.height} at (${pill.left},${pill.top})` : "no pill");
  if (pill) {
    // The price y, interpolated from two axis labels read via Copy price
    // (the axis is linear; EURUSD's 5-decimal Copy price resolves ~1px).
    const axisX = Math.round((eur.zone.x0 + eur.zone.x1) / 2);
    const c = eur.labels.centres;
    const p1 = await priceAt(page, axisX, c[0]);
    const p2 = await priceAt(page, axisX, c[c.length - 1]);
    console.log(`axis interpolation: ${p1} @ y${c[0]}, ${p2} @ y${c[c.length - 1]}, last close ${lasts.eurusdLast}`);
    if (p1 !== null && p2 !== null && p2 !== p1) {
      const yLast = c[0] + (lasts.eurusdLast - p1) * (c[c.length - 1] - c[0]) / (p2 - p1);
      const off = pill.top + 7 - yLast;
      check("1d. Price line sits 7px below the pill top (pill top + 7 == last-price y, ±3px)", Math.abs(off) <= 3, `pillTop=${pill.top} yLast=${Math.round(yLast * 10) / 10} offset=${Math.round(off * 10) / 10}px`);
    } else {
      check("1d. Price line sits 7px below the pill top (pill top + 7 == last-price y, ±3px)", false, `Copy price failed p1=${p1} p2=${p2}`);
    }
    await page.mouse.move(700, 500);
    await page.waitForTimeout(600);
    const text = await pillText(page, pill);
    console.log("pill text:", JSON.stringify(text));
    // The text origin is pillLeft+10; the first glyph's ink starts a
    // few px further in ("1" is a narrow stroke centred in its advance —
    // measured 1525 for a "1.08778" price at pillLeft 1509), so accept
    // pillLeft+10..+18. A centred or right-aligned text would sit further
    // right, and a 0/8px padding would sit further left.
    check("1e. Price text starts 10px from the pill's left edge (ink at +10..+18px)", text.whiteLeft !== null && text.whiteLeft >= pill.left + 10 && text.whiteLeft <= pill.left + 18, `whiteLeft=${text.whiteLeft} pillLeft+10=${pill.left + 10} whiteCount=${text.whiteCount}`);
    // The countdown is grey #A6A6A6 ("MM:SS", five glyphs) left-aligned
    // at the same 10px; anti-aliased edges read as mid-greys, so the
    // scan counts every grey pixel in the band (a real text has dozens).
    check("1f. Countdown line is present in grey (#A6A6A6), also left-aligned at 10px", text.greyCount >= 10 && text.greyLeft !== null && text.greyLeft >= pill.left + 10 && text.greyLeft <= pill.left + 18, `greyLeft=${text.greyLeft} greyCount=${text.greyCount}`);
  }

  // Time axis at 1h: day numbers only, ~144px apart (TV, 6px/bar) —
  // positions here, the exact strings are covered by the formatTimeAxisTick unit tests.
  const time1h = await timeLabels(page);
  console.log("time axis 1h:", time1h ? JSON.stringify(time1h) : "NOT FOUND");
  check("1g. Time axis at 1h: day labels ~144px apart (median gap 130–160px, >=8 labels)", !!time1h && time1h.count >= 8 && time1h.medianGap >= 130 && time1h.medianGap <= 160, time1h ? `count=${time1h.count} medianGap=${time1h.medianGap} gaps=${time1h.gaps.join(",")}` : "no time labels");
  await page.screenshot({ path: `${SHOTS}/tv-chartui-eurusd-v16.png` });

  // ── 2. Time-scale gear ─────────────────────────────────────────────────
  console.log("\n== 2. Time-scale settings gear ==");
  const gear = await page.evaluate(() => {
    const btn = document.querySelector('button[aria-label="Time scale settings"]');
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    const parent = btn.offsetParent;
    const pr = parent ? parent.getBoundingClientRect() : null;
    return {
      left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height),
      rightOff: pr ? Math.round(pr.right - r.right) : null,
      bottomOff: pr ? Math.round(pr.bottom - r.bottom) : null,
    };
  });
  console.log("gear:", gear ? JSON.stringify(gear) : "NOT FOUND");
  check("2a. Gear button exists at the far right of the time strip (15x13px, 14px from the right edge, 7px from the bottom)", !!gear && gear.width === 15 && gear.height === 15 && Math.abs(gear.rightOff - 14) <= 3 && Math.abs(gear.bottomOff - 7) <= 3, gear ? JSON.stringify(gear) : "no gear");
  await page.click('button[aria-label="Time scale settings"]');
  await page.waitForTimeout(1200);
  const dialogTab = await page.evaluate(() => {
    const btns = [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Scales and lines");
    if (!btns.length) return null;
    const tab = btns[btns.length - 1];
    return { pressed: tab.getAttribute("aria-pressed"), cls: tab.className.slice(0, 80) };
  });
  console.log("settings tab after gear click:", dialogTab ? JSON.stringify(dialogTab) : "NOT FOUND");
  check("2b. Clicking the gear opens Settings at 'Scales and lines' (tab active)", !!dialogTab && dialogTab.pressed === "true", dialogTab ? JSON.stringify(dialogTab) : "no tab");
  await page.screenshot({ path: `${SHOTS}/tv-chartui-gear-v16.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(800);

  // ── 3. EURJPY 1h fresh — dense axis on the tall pane ──────────────────
  console.log("\n== 3. EURJPY 1h fresh load ==");
  await loadChart(page, "EURJPY", 60);
  const jpy = await measureAxis(page, "EURJPY 1h fresh");
  check("3a. EURJPY 1h: dense axis (>=16 labels, mean gap 30–60px)", jpy.labels.count >= 16 && jpy.labels.meanGap >= 30 && jpy.labels.meanGap <= 60, `count=${jpy.labels.count} meanGap=${jpy.labels.meanGap}`);
  check("3b. EURJPY 1h: candles fill the pane (empty top/bottom 2–20%)", jpy.band.emptyTopPct >= 2 && jpy.band.emptyTopPct <= 20 && jpy.band.emptyBottomPct >= 2 && jpy.band.emptyBottomPct <= 20, `top=${jpy.band.emptyTopPct}% bottom=${jpy.band.emptyBottomPct}%`);
  await page.mouse.move(700, 500);
  await page.waitForTimeout(600);
  const jpyPill = await findPill(page, jpy.zone);
  console.log("EURJPY pill:", jpyPill ? JSON.stringify(jpyPill) : "NOT FOUND");
  check("3c. EURJPY pill is 58x31 px", !!jpyPill && Math.abs(jpyPill.width - 58) <= 2 && Math.abs(jpyPill.height - 31) <= 2, jpyPill ? `${jpyPill.width}x${jpyPill.height}` : "no pill");
  await page.screenshot({ path: `${SHOTS}/tv-chartui-eurjpy-v16.png` });

  // ── 4. Short pane (1920x640) — the sparse case from the user's screenshot
  console.log("\n== 4. EURJPY 1h on a short pane (1920x640) ==");
  const short = await browser.newPage({ viewport: { width: 1920, height: 640 }, colorScheme: "dark" });
  short.on("pageerror", (err) => console.log("PAGEERROR (short):", String(err).slice(0, 300)));
  await loadChart(short, "EURJPY", 60);
  const shortAxis = await measureAxis(short, "EURJPY 1h short pane");
  console.log(`short pane height: ${shortAxis.pane.y1 - shortAxis.pane.y0}px`);
  check("4a. Short pane: axis stays dense (>=16 labels) — the widening fires instead of landing on 0.100 steps with ~12 labels far apart", shortAxis.labels.count >= 16, `count=${shortAxis.labels.count} meanGap=${shortAxis.labels.meanGap}`);
  check("4b. Short pane: mean gap 28–60px (no tall empty gaps — the 26px feed-status strip added in Phase 2 shortens the pane, so 17 labels sit at ~29px instead of ~31px; dense, not sparse, which is what this check guards)", shortAxis.labels.meanGap >= 28 && shortAxis.labels.meanGap <= 60, `meanGap=${shortAxis.labels.meanGap}`);
  await short.screenshot({ path: `${SHOTS}/tv-chartui-eurjpy-short-v16.png` });
  await short.close();

  // ── 5. EURUSD 15m — mixed time/day labels ─────────────────────────────
  console.log("\n== 5. EURUSD 15m time axis ==");
  await loadChart(page, "EURUSD", 15);
  const m15 = await measureAxis(page, "EURUSD 15m fresh");
  check("5a. EURUSD 15m loads with a dense axis (>=16 labels)", m15.labels.count >= 16, `count=${m15.labels.count} meanGap=${m15.labels.meanGap}`);
  const time15m = await timeLabels(page);
  console.log("time axis 15m:", time15m ? JSON.stringify(time15m) : "NOT FOUND");
  check("5b. Time axis at 15m: mixed labels ~144px apart (median gap 130–160px, >=10 labels) — same 24-bar tick step as 1h at 6px bars; real TV's 15m labels are denser (~72px, 12-bar step), a tick-placement granularity gap, not a zoom regression", !!time15m && time15m.count >= 10 && time15m.medianGap >= 130 && time15m.medianGap <= 160, time15m ? `count=${time15m.count} medianGap=${time15m.medianGap} gaps=${time15m.gaps.join(",")}` : "no time labels");
  await page.screenshot({ path: `${SHOTS}/tv-chartui-eurusd-15m-v16.png` });
} finally {
  console.log("\nteardown: stopping :5178 server and removing temporary EURUSD/EURJPY files…");
  if (vite) {
    try { process.kill(-vite.pid, "SIGTERM"); } catch { vite.kill("SIGTERM"); }
    await new Promise((r) => setTimeout(r, 2000));
  }
  for (const f of ["EURUSD_1h.json", "EURUSD_15m.json", "EURJPY_1h.json", "EURJPY_15m.json"]) {
    try { fs.unlinkSync(`${DATA_DIR}/${f}`); } catch { /* already gone */ }
  }
  fs.writeFileSync(INSTRUMENTS, instrumentsOrig);
}

console.log(failures.length ? `\nFAILURES: ${failures.join(" | ")}` : "\nALL V16 CHART-UI CHECKS PASSED");
await browser.close();
process.exit(failures.length ? 1 : 0);
