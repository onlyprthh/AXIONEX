// Phase 7: profile drawing-drag frame time — ours vs TradeX.
// Measures rAF frame times + longtasks during a trendline drag.
// Usage: node scripts/profile-drag-v25.mjs [ours|tradex|both]
import { chromium } from 'playwright-core';

const EXE = '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell';
const SHOTS = '/home/hatch/workspace/ws-shots';

function stats(times) {
  if (!times.length) return { n: 0 };
  const sorted = [...times].sort((a, b) => a - b);
  const sum = times.reduce((a, b) => a + b, 0);
  const avg = sum / times.length;
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const max = sorted[sorted.length - 1];
  const over50 = times.filter((t) => t > 50).length;
  const over33 = times.filter((t) => t > 33.4).length;
  return { n: times.length, avg: +avg.toFixed(1), p50: +p50.toFixed(1), p95: +p95.toFixed(1), max: +max.toFixed(1), over33, over50 };
}

async function installRecorder(page) {
  await page.evaluate(() => {
    window.__frames = [];
    window.__longtasks = [];
    let last = 0;
    const tick = (t) => {
      if (last) window.__frames.push(t - last);
      last = t;
      window.__rafId = requestAnimationFrame(tick);
    };
    window.__rafId = requestAnimationFrame(tick);
    try {
      const po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__longtasks.push({ dur: Math.round(e.duration), start: Math.round(e.startTime) });
      });
      po.observe({ entryTypes: ['longtask'] });
      window.__po = po;
    } catch { /* longtask unsupported */ }
  });
}
async function readRecorder(page) {
  return await page.evaluate(() => {
    cancelAnimationFrame(window.__rafId);
    const frames = window.__frames || [];
    const longtasks = window.__longtasks || [];
    window.__frames = [];
    return { frames, longtasks };
  });
}

async function drag(page, x0, y0, x1, y1, steps = 40, stepMs = 35) {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    const x = x0 + ((x1 - x0) * i) / steps;
    const y = y0 + ((y1 - y0) * i) / steps;
    await page.mouse.move(x, y);
    await page.waitForTimeout(stepMs);
  }
  await page.mouse.up();
}

async function profileOurs(browser) {
  console.log('\n== OURS (demo BTCUSD 1h, trendline drag) ==');
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.goto('http://localhost:5174/?symbol=BTCUSD&interval=60', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(9000);
  // Select the Trendline tool (first click selects it).
  const tool = page.locator('[title="Trendline"]').first();
  console.log('trendline tool found:', await tool.count());
  await tool.click({ force: true }).catch((e) => console.log('tool click failed:', e.message.split('\n')[0]));
  await page.waitForTimeout(800);
  await installRecorder(page);
  // Baseline: 2s idle.
  await page.waitForTimeout(2000);
  const idle = await readRecorder(page);
  console.log('idle frames:', JSON.stringify(stats(idle.frames)), 'longtasks:', idle.longtasks.length);
  // Drag a trendline across the chart.
  await installRecorder(page);
  await drag(page, 400, 400, 1300, 700);
  const during = await readRecorder(page);
  console.log('DRAG frames:', JSON.stringify(stats(during.frames)), 'longtasks:', JSON.stringify(during.longtasks.slice(0, 10)));
  await page.screenshot({ path: `${SHOTS}/tv-phase7-drag-ours.png` });
  // Count drawings present.
  const n = await page.evaluate(() => document.querySelectorAll('canvas').length);
  console.log('canvases:', n);
  await page.close();
  return { idle: stats(idle.frames), drag: stats(during.frames), longtasks: during.longtasks.length };
}

async function profileTradex(browser) {
  console.log('\n== TRADEX (vela engine, trendline drag) ==');
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.goto('http://127.0.0.1:8770/hub.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(8000);
  console.log('title:', await page.title());
  await page.screenshot({ path: `${SHOTS}/tv-phase7-tradex-hub.png` });
  // The engine is an iframe; find it.
  const frames = page.frames();
  console.log('frames:', frames.map((f) => f.url()).join(' | '));
  await page.close();
  return null;
}

const which = process.argv[2] || 'both';
const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
try {
  if (which === 'ours' || which === 'both') await profileOurs(browser);
  if (which === 'tradex' || which === 'both') await profileTradex(browser);
} finally {
  await browser.close();
}
process.exit(0);
