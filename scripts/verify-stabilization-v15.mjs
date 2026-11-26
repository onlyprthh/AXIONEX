// Stabilization v15 — drawing-tool flyouts anchored beside the left toolbar
// + "Reset chart view" restored as the first item of the right-click menu.
//
// Live TradingView reference (checked 26 Nov 2026, 05:23–05:24 IST, EURUSD
// OANDA 15m, signed in as Onlyprthh, observe-only):
//  - Cursor menu opens immediately right of the toolbar (approx x 58–315,
//    y 48–352 at 1919×998): Cross (selected), Dot, Arrow, Demonstration,
//    Magic, Eraser, divider, "Values tooltip on long press" toggle ON.
//  - Trendline menu: first click only selects Trendline; second click opens
//    the menu beside the toolbar (approx x 57–333, y 83–873), top roughly
//    level with the Trendline button. 17 rows in 3 sections: LINES
//    (Trendline Alt+T selected, Ray, Info line, Extended line, Trend angle,
//    Horizontal line Alt+H, Horizontal ray Alt+J, Vertical line Alt+V,
//    Crossline Alt+C), CHANNELS (Parallel channel, Regression trend,
//    Flat top/bottom, Disjoint channel), PITCHFORKS (Pitchfork,
//    Schiff pitchfork, Modified Schiff pitchfork, Inside pitchfork).
//  - Right-click menu, 14 items in order: 1. Reset chart view (Alt + R,
//    reset-arrow icon), 2. Copy price, 3. Paste (Ctrl + V), 4. Add alert,
//    5. Buy, 6. Sell, 7. Add order, 8. Lock vertical cursor line by time,
//    9. Table view, 10. Object tree, 11. Chart template, 12. Remove
//    drawings, 13. Remove indicators, 14. Settings…
//
// Fixes under test:
//  (1) LeftToolbar ToolCell no longer passes `centered` to Popover, so the
//      flyout anchors immediately right of its toolbar cell (side="right",
//      left = cell.right + 4, top = cell.top) instead of opening in the
//      middle of the screen; the now-unused `centered` prop is removed
//      from Popover (it was added for these flyouts only; every other
//      caller already uses the anchored path).
//  (2) ChartContextMenu renders "Reset chart view" (RotateCcw icon, hint
//      "Alt + R") as the FIRST item, wired to the existing handleResetView.
// Self-contained: spawns its own demo server on :5177 (VITE_DATA_PROVIDERS
// =demo), runs the checks on BTCUSD 1h (demo bundles exist), then kills it.
// BASE convention is v10/v12/v14: strip an embedded query, append our own.
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";

let BASE = process.env.VERIFY_BASE || "http://localhost:5177/chart/";
const SHOTS = process.env.SHOTS_DIR || "/home/hatch/workspace/ws-shots";
const REPO = "/home/hatch/workspace/TradingView";
const PORT = 5177;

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
 * Axis labels from the price-scale canvas pixels (same pixel-band reader
 * as v10–v14: dark text rows grouped into bands, <15px bands merged).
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
      } else {
        merged.push({ centre: c, n: 1 });
      }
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

// Label centres match when the same tick grid is drawn (v12/v14 tolerance:
// one band per side may be unmatched, centres within 9px).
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

async function loadChart(page, symbol, interval) {
  const base = BASE.split("?")[0];
  await page.goto(`${base}?symbol=${symbol}&interval=${interval}`, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(9000);
}

// ── Flyout helpers ───────────────────────────────────────────────────────
async function cellBox(page, chevronLabel) {
  return await page.evaluate((label) => {
    const btn = document.querySelector(`button[aria-label="${label}"]`);
    if (!btn) return null;
    const cell = btn.closest("div.relative") || btn.parentElement;
    const r = cell.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) };
  }, chevronLabel);
}

async function flyoutBox(page) {
  return await page.evaluate(() => {
    const m = document.querySelector('div[role="menu"].tv-plate');
    if (!m) return null;
    const r = m.getBoundingClientRect();
    return {
      left: Math.round(r.left), top: Math.round(r.top),
      right: Math.round(r.right), bottom: Math.round(r.bottom),
      width: Math.round(r.width), height: Math.round(r.height),
      text: m.innerText,
    };
  });
}

async function openFlyout(page, chevronLabel) {
  // Hover the cell first (the chevron fades in on hover), then click it.
  const cell = await cellBox(page, chevronLabel);
  if (!cell) throw new Error(`chevron ${chevronLabel} not found`);
  await page.mouse.move(cell.left + 20, cell.top + 19);
  await page.waitForTimeout(400);
  await page.click(`button[aria-label="${chevronLabel}"]`);
  await page.waitForTimeout(900);
  return cell;
}

async function closeFlyout(page) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("pageerror", (err) => console.log("PAGEERROR:", String(err).slice(0, 300)));

let vite = null;
try {
  console.log("setup: starting demo server on :5177…");
  vite = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], {
    cwd: REPO, env: { ...process.env, VITE_DATA_PROVIDERS: "demo" }, stdio: "ignore",
    detached: true,
  });
  if (!(await waitReady(`http://localhost:${PORT}/`))) throw new Error("demo server did not come up");
  BASE = `http://localhost:${PORT}/chart/`;

  console.log("\n== 0. BTCUSD 1h fresh load (baseline for the Reset check) ==");
  await loadChart(page, "BTCUSD", 60);
  const fresh = await measureAxis(page, "BTCUSD 1h fresh");
  check("0a. Baseline: dense axis (>=18 labels)", fresh.labels.count >= 18, `count=${fresh.labels.count}`);

  // ── 1. Cursor flyout anchors beside the toolbar ──────────────────────
  console.log("\n== 1. Cursor flyout (Cursors chevron) ==");
  const cursorCell = await openFlyout(page, "Cursors");
  const cursorMenu = await flyoutBox(page);
  console.log(`cursor cell: left=${cursorCell.left} top=${cursorCell.top} right=${cursorCell.right}; menu: ${cursorMenu ? `left=${cursorMenu.left} top=${cursorMenu.top} right=${cursorMenu.right} ${cursorMenu.width}x${cursorMenu.height}` : "NOT FOUND"}`);
  check("1a. Cursor flyout opens immediately right of the toolbar (left 50–80px, not mid-chart)", !!cursorMenu && cursorMenu.left >= 50 && cursorMenu.left <= 80, cursorMenu ? `left=${cursorMenu.left}` : "no menu");
  check("1b. Cursor flyout top is level with its toolbar cell (±15px)", !!cursorMenu && Math.abs(cursorMenu.top - cursorCell.top) <= 15, cursorMenu ? `menuTop=${cursorMenu.top} cellTop=${cursorCell.top}` : "no menu");
  check("1c. Cursor flyout right edge stays left of the viewport centre (chart unobstructed)", !!cursorMenu && cursorMenu.right < 960, cursorMenu ? `right=${cursorMenu.right}` : "no menu");
  const cursorRows = ["Cross", "Dot", "Arrow", "Demonstration", "Magic", "Eraser", "Values tooltip on long press"];
  check("1d. Cursor flyout lists all rows (Cross/Dot/Arrow/Demonstration/Magic/Eraser + long-press tooltip)", !!cursorMenu && cursorRows.every((r) => cursorMenu.text.includes(r)), cursorMenu ? `missing=${cursorRows.filter((r) => !cursorMenu.text.includes(r)).join(",") || "none"}` : "no menu");
  await page.screenshot({ path: `${SHOTS}/tv-flyout-cursor-v15.png` });
  await closeFlyout(page);

  // ── 2. Trendline flyout anchors beside the toolbar ───────────────────
  console.log("\n== 2. Trendline flyout (Trend line tools chevron) ==");
  const trendCell = await openFlyout(page, "Trend line tools");
  const trendMenu = await flyoutBox(page);
  console.log(`trend cell: left=${trendCell.left} top=${trendCell.top} right=${trendCell.right}; menu: ${trendMenu ? `left=${trendMenu.left} top=${trendMenu.top} right=${trendMenu.right} ${trendMenu.width}x${trendMenu.height}` : "NOT FOUND"}`);
  check("2a. Trendline flyout opens immediately right of the toolbar (left 50–80px, not mid-chart)", !!trendMenu && trendMenu.left >= 50 && trendMenu.left <= 80, trendMenu ? `left=${trendMenu.left}` : "no menu");
  check("2b. Trendline flyout top is level with its toolbar cell (±15px)", !!trendMenu && Math.abs(trendMenu.top - trendCell.top) <= 15, trendMenu ? `menuTop=${trendMenu.top} cellTop=${trendCell.top}` : "no menu");
  check("2c. Trendline flyout right edge stays left of the viewport centre (chart unobstructed)", !!trendMenu && trendMenu.right < 960, trendMenu ? `right=${trendMenu.right}` : "no menu");
  const trendRows = [
    "Trendline", "Ray", "Info line", "Extended line", "Trend angle",
    "Horizontal line", "Horizontal ray", "Vertical line", "Crossline",
    "Parallel channel", "Regression trend", "Flat top/bottom", "Disjoint channel",
    "Pitchfork", "Schiff pitchfork", "Modified Schiff pitchfork", "Inside pitchfork",
  ];
  check("2d. Trendline flyout lists all 17 rows (LINES/CHANNELS/PITCHFORKS)", !!trendMenu && trendRows.every((r) => trendMenu.text.includes(r)), trendMenu ? `missing=${trendRows.filter((r) => !trendMenu.text.includes(r)).join(",") || "none"}` : "no menu");
  check("2e. Trendline flyout shows all three section headers", !!trendMenu && ["LINES", "CHANNELS", "PITCHFORKS"].every((h) => trendMenu.text.includes(h)), trendMenu ? "" : "no menu");
  await page.screenshot({ path: `${SHOTS}/tv-flyout-lines-v15.png` });
  await closeFlyout(page);

  // ── 3. Reset chart view in the right-click menu ──────────────────────
  console.log("\n== 3. Right-click menu: Reset chart view ==");
  // Disturb the view first: wheel over the price axis + drag-pan the pane,
  // so the Reset click has something to restore.
  const pane = fresh.pane;
  const axis = fresh.zone;
  await page.mouse.move(Math.round((axis.x0 + axis.x1) / 2), Math.round((axis.y0 + axis.y1) / 2));
  for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -600); await page.waitForTimeout(400); }
  const cx = Math.round(pane.x0 + (pane.x1 - pane.x0) * 0.5);
  const cy = Math.round(pane.y0 + (pane.y1 - pane.y0) * 0.5);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 300, cy, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(2500);
  const disturbed = await measureAxis(page, "BTCUSD 1h disturbed");
  const viewMoved = !centresMatch(disturbed.labels.centres, fresh.labels.centres) || Math.abs(disturbed.labels.count - fresh.labels.count) > 1;
  check("3a. View actually moved before Reset (axis differs from fresh load)", viewMoved, `fresh=${fresh.labels.count} labels, disturbed=${disturbed.labels.count}`);

  await page.mouse.click(cx, cy, { button: "right" });
  await page.waitForTimeout(900);
  const menuInfo = await page.evaluate(() => {
    const resetBtn = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Reset chart view"));
    if (!resetBtn) return null;
    let container = resetBtn;
    while (container.parentElement && !container.className.includes("min-w-[312px]")) container = container.parentElement;
    const btns = [...container.querySelectorAll("button")].map((b) => {
      const r = b.getBoundingClientRect();
      return { label: b.textContent.trim().replace(/\s+/g, " "), top: Math.round(r.top) };
    }).sort((a, b) => a.top - b.top);
    const cs = (el) => { const s = getComputedStyle(el); return { fontSize: s.fontSize, color: s.color, bg: s.backgroundColor, height: Math.round(el.getBoundingClientRect().height) }; };
    const iconSize = (el) => { const svg = el.querySelector("svg"); if (!svg) return null; const r = svg.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; };
    const byLabel = (t) => [...container.querySelectorAll("button")].find((b) => b.textContent.includes(t));
    const reset = byLabel("Reset chart view");
    const table = byLabel("Table view");
    const settings = byLabel("Settings");
    return {
      order: btns.map((b) => b.label),
      resetText: reset.textContent.trim().replace(/\s+/g, " "),
      resetStyle: cs(reset), tableStyle: table ? cs(table) : null,
      resetIcon: iconSize(reset), settingsIcon: settings ? iconSize(settings) : null,
    };
  });
  console.log("menu order:", menuInfo ? JSON.stringify(menuInfo.order) : "MENU NOT FOUND");
  check("3b. 'Reset chart view' is present in the right-click menu", !!menuInfo, menuInfo ? "" : "no menu");
  check("3c. 'Reset chart view' is the FIRST item, above 'Copy price'", !!menuInfo && menuInfo.order[0]?.startsWith("Reset chart view") && menuInfo.order[1]?.startsWith("Copy price"), menuInfo ? `first=${menuInfo.order[0]} second=${menuInfo.order[1]}` : "no menu");
  check("3d. Reset item shows the 'Alt + R' shortcut hint", !!menuInfo && menuInfo.resetText.includes("Alt + R"), menuInfo ? menuInfo.resetText : "no menu");
  check("3e. Reset item has the reset-arrow icon, same 18px size as the Settings icon", !!menuInfo && menuInfo.resetIcon?.w === 18 && menuInfo.resetIcon?.h === 18 && menuInfo.resetIcon.w === menuInfo.settingsIcon?.w && menuInfo.resetIcon.h === menuInfo.settingsIcon?.h, menuInfo ? `reset=${JSON.stringify(menuInfo.resetIcon)} settings=${JSON.stringify(menuInfo.settingsIcon)}` : "no menu");
  check("3f. Reset item styled like the other rows (same font size, colour, background, height as 'Table view')", !!menuInfo && menuInfo.resetStyle.fontSize === menuInfo.tableStyle.fontSize && menuInfo.resetStyle.color === menuInfo.tableStyle.color && menuInfo.resetStyle.bg === menuInfo.tableStyle.bg && menuInfo.resetStyle.height === menuInfo.tableStyle.height, menuInfo ? `reset=${JSON.stringify(menuInfo.resetStyle)} table=${JSON.stringify(menuInfo.tableStyle)}` : "no menu");
  await page.screenshot({ path: `${SHOTS}/tv-context-reset-v15.png` });

  // Click it and verify the view actually resets to the fresh-load axis.
  // (Exact name: the footer also has an icon button named "Reset chart view".)
  await page.getByRole("button", { name: "Reset chart view Alt + R", exact: true }).click();
  await page.waitForTimeout(3000);
  const after = await measureAxis(page, "BTCUSD 1h after menu Reset");
  // Reset recomputes the window from the visible bars, so the tick grid can
  // re-anchor by up to half a spacing even when the view is the same (the
  // history loader grew the series in between) — compare the properties
  // that define the view (label count, mean gap, first/last anchors)
  // instead of exact centres. The disturbed state (30 labels, 32px gaps)
  // is far outside every band below.
  const gapDiff = Math.abs(after.labels.meanGap - fresh.labels.meanGap);
  const firstDiff = Math.abs(after.labels.centres[0] - fresh.labels.centres[0]);
  const lastDiff = Math.abs(after.labels.centres[after.labels.centres.length - 1] - fresh.labels.centres[fresh.labels.centres.length - 1]);
  check("3g. Clicking 'Reset chart view' restores the fresh-load axis (count ±2, mean gap ±8px, anchors ±50px)", Math.abs(after.labels.count - fresh.labels.count) <= 2 && gapDiff <= 8 && firstDiff <= 50 && lastDiff <= 50, `count fresh=${fresh.labels.count} after=${after.labels.count} | meanGap fresh=${fresh.labels.meanGap} after=${after.labels.meanGap} | anchors ${firstDiff}/${lastDiff}px`);
  check("3h. After Reset: label count back to fresh (±2) and candles fill the pane (empty top/bottom within 3pp)", Math.abs(after.labels.count - fresh.labels.count) <= 2 && Math.abs(after.band.emptyTopPct - fresh.band.emptyTopPct) <= 3 && Math.abs(after.band.emptyBottomPct - fresh.band.emptyBottomPct) <= 3, `count fresh=${fresh.labels.count} after=${after.labels.count} | empty top fresh=${fresh.band.emptyTopPct}% after=${after.band.emptyTopPct}%`);
  await page.screenshot({ path: `${SHOTS}/tv-after-reset-v15.png` });
} finally {
  console.log("\nteardown: stopping :5177 server…");
  if (vite) {
    try { process.kill(-vite.pid, "SIGTERM"); } catch { vite.kill("SIGTERM"); }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

console.log(failures.length ? `\nFAILURES: ${failures.join(" | ")}` : "\nALL V15 STABILIZATION CHECKS PASSED");
await browser.close();
process.exit(failures.length ? 1 : 0);
