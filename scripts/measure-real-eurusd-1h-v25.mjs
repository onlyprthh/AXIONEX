// Phase 7: measure real TradingView EURUSD 1h (switch interval in the UI).
// Usage: node scripts/measure-real-eurusd-1h-v25.mjs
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

const browser = await chromium.launch({
  executablePath: EXE,
  args: ['--no-sandbox', `--proxy-server=${PROXY}`],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, ignoreHTTPSErrors: true });
await page.goto('https://www.tradingview.com/chart/?symbol=OANDA:EURUSD', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(20000);
await page.keyboard.press('Escape').catch(() => {});
// Dismiss cookie banner.
const cookie = page.locator('button:has-text("Don\'t allow")');
if (await cookie.count()) { await cookie.first().click().catch(() => {}); await page.waitForTimeout(1500); }
console.log('title:', await page.title());
// Switch to 1h: the interval control in the top toolbar. Try clicking a "1h" button.
const ih = page.locator('button:has-text("1h")').first();
console.log('1h buttons:', await page.locator('button:has-text("1h")').count());
if (await ih.count()) {
  await ih.click().catch((e) => console.log('1h click failed', e.message));
  await page.waitForTimeout(6000);
}
console.log('title after interval switch:', await page.title());
const zone = await axisZone(page);
const pane = await paneZone(page);
console.log('pane:', JSON.stringify(pane), 'axis:', JSON.stringify(zone));
if (zone) {
  const labels = await axisLabels(page, zone);
  console.log(`realTV EURUSD 1h: labels=${labels.count} meanGap=${labels.meanGap}px min=${labels.minGap} max=${labels.maxGap}`);
  console.log('centres:', JSON.stringify(labels.centres));
}
await page.screenshot({ path: `${SHOTS}/tv-phase7-real-eurusd-1h.png` });
console.log('saved tv-phase7-real-eurusd-1h.png');
await browser.close();
process.exit(0);
