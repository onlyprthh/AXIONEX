// Phase 7 axis measurement: real TradingView vs our app, same symbol/timeframe.
// Measures: axis label count + mean gap (canvas pixels), axis step (right-click
// Copy price at two adjacent labels), visible price range (Copy price at pane
// top/bottom), pane geometry, visible bars (from the time axis day labels).
// Usage: node scripts/measure-axis-v25.mjs
import { chromium } from 'playwright-core';

const PROXY = 'http://127.0.0.1:18080';
const EXE = '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell';
const SHOTS = '/home/hatch/workspace/ws-shots';

async function axisZone(page) {
  return await page.evaluate(() => {
    for (const cv of document.querySelectorAll('canvas')) {
      const r = cv.getBoundingClientRect();
      if (r.width >= 50 && r.width <= 130 && r.height > 400) {
        return { x0: Math.round(r.x), x1: Math.round(r.x + r.width), y0: Math.round(r.y), y1: Math.round(r.y + r.height) };
      }
    }
    return null;
  });
}

async function paneZone(page) {
  return await page.evaluate(() => {
    for (const cv of document.querySelectorAll('canvas')) {
      const r = cv.getBoundingClientRect();
      if (r.width > 800 && r.height > 400) {
        return { x0: Math.round(r.x), x1: Math.round(r.x + r.width), y0: Math.round(r.y), y1: Math.round(r.y + r.height) };
      }
    }
    return null;
  });
}

async function axisLabels(page, zone) {
  return await page.evaluate(({ x0, x1, y0, y1 }) => {
    const dark = (r, g, b, a) => a > 200 && r < 80 && g < 80 && b < 80;
    const rows = new Array(y1 - y0 + 1).fill(0);
    for (const cv of document.querySelectorAll('canvas')) {
      const r = cv.getBoundingClientRect();
      if (r.width < 50 || r.width > 130 || r.height < 400) continue;
      const ctx = cv.getContext('2d');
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
      if (prev && c - prev.centre < 15) { prev.centre = Math.round((prev.centre * prev.n + c) / (prev.n + 1)); prev.n++; }
      else merged.push({ centre: c, n: 1 });
    }
    const cm = merged.map((m) => m.centre);
    const gaps = [];
    for (let i = 1; i < cm.length; i++) gaps.push(cm[i] - cm[i - 1]);
    const mean = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
    return { count: cm.length, centres: cm, meanGap: Math.round(mean * 10) / 10, minGap: gaps.length ? Math.min(...gaps) : 0, maxGap: gaps.length ? Math.max(...gaps) : 0 };
  }, zone);
}

// Right-click at (x,y) and read "Copy price" from the context menu.
async function copyPrice(page, x, y) {
  await page.mouse.click(x, y, { button: 'right' });
  await page.waitForTimeout(700);
  const item = page.locator('text=/Copy price/i').first();
  const txt = await item.textContent().catch(() => null);
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(300);
  if (!txt) return null;
  const m = txt.match(/([\d,.]+)\s*$/);
  return m ? parseFloat(m[1].replace(/,/g, '')) : null;
}

async function measure(page, label) {
  const zone = await axisZone(page);
  const pane = await paneZone(page);
  if (!zone || !pane) { console.log(`${label}: NO axis/pane zone found`); return null; }
  const labels = await axisLabels(page, zone);
  console.log(`${label}: pane ${pane.x1 - pane.x0}x${pane.y1 - pane.y0} @(${pane.x0},${pane.y0}) | axis ${zone.x1 - zone.x0}px wide @x=${zone.x0} | labels=${labels.count} meanGap=${labels.meanGap}px min=${labels.minGap} max=${labels.maxGap}`);
  console.log(`${label}: label centres y=${JSON.stringify(labels.centres)}`);
  // Step from two adjacent label centres (use the middle two).
  let step = null;
  if (labels.centres.length >= 2) {
    const mid = Math.floor(labels.centres.length / 2);
    const ax = Math.round((zone.x0 + zone.x1) / 2);
    const p1 = await copyPrice(page, ax, labels.centres[mid - 1]);
    const p2 = await copyPrice(page, ax, labels.centres[mid]);
    if (p1 !== null && p2 !== null) step = Math.abs(p1 - p2);
    console.log(`${label}: copyPrice @y=${labels.centres[mid - 1]} -> ${p1} | @y=${labels.centres[mid]} -> ${p2} | step=${step}`);
  }
  // Visible price range: copy price at pane top and bottom.
  const px = Math.round(pane.x0 + (pane.x1 - pane.x0) / 2);
  const topP = await copyPrice(page, px, pane.y0 + 5);
  const botP = await copyPrice(page, px, pane.y1 - 5);
  console.log(`${label}: price range top=${topP} bottom=${botP} span=${topP !== null && botP !== null ? (topP - botP).toFixed(5) : 'n/a'}`);
  return { zone, pane, labels, step, topP, botP };
}

const browser = await chromium.launch({
  executablePath: EXE,
  args: ['--no-sandbox', `--proxy-server=${PROXY}`],
});

async function realTV(symbol, intervalLabel) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, ignoreHTTPSErrors: true });
  console.log(`\n== real TradingView ${symbol} ${intervalLabel} ==`);
  await page.goto(`https://www.tradingview.com/chart/?symbol=${encodeURIComponent(symbol)}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(22000);
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(2000);
  console.log('title:', await page.title());
  await page.screenshot({ path: `${SHOTS}/tv-phase7-real-${symbol.replace(/[:/]/g, '')}-initial.png` });
  const m = await measure(page, `realTV ${symbol}`);
  await page.close();
  return m;
}

async function ours(symbol, interval) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  console.log(`\n== our app ${symbol} ${interval} (demo) ==`);
  await page.goto(`http://localhost:5174/?symbol=${symbol}&interval=${interval}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(9000);
  await page.screenshot({ path: `${SHOTS}/tv-phase7-ours-${symbol.toLowerCase()}.png` });
  const m = await measure(page, `ours ${symbol}`);
  await page.close();
  return m;
}

try { await realTV('OANDA:EURUSD', '1h'); } catch (e) { console.log('realTV BTCUSD FAILED:', e.message); }
try { await ours('BTCUSD', '60'); } catch (e) { console.log('ours BTCUSD FAILED:', e.message); }
await browser.close();
process.exit(0);
