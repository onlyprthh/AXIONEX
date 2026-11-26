// Phase 7: CDP profile of our app — what does a live tick cost, and what does a drag cost?
// Usage: node scripts/profile-tick-v25.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const EXE = '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell';

const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.goto('http://localhost:5174/?symbol=BTCUSD&interval=60', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(9000);

// Select the Trendline tool.
await page.locator('[title="Trendline"]').first().click({ force: true }).catch(() => {});
await page.waitForTimeout(800);

const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.start');

// Do a drag while profiling (spans ~2-3 ticks at 600ms).
await page.mouse.move(400, 400);
await page.mouse.down();
for (let i = 1; i <= 40; i++) {
  await page.mouse.move(400 + (900 * i) / 40, 400 + (300 * i) / 40);
  await page.waitForTimeout(35);
}
await page.mouse.up();
await page.waitForTimeout(1500); // a couple more ticks, no drag

const { profile } = await cdp.send('Profiler.stop');
fs.writeFileSync('/tmp/profile-ours-v25.json', JSON.stringify(profile));

// Summarize: total time per function (self + children) from the CPU profile.
const nodes = new Map();
for (const n of profile.nodes) nodes.set(n.id, n);
const samples = profile.samples || [];
const counts = new Map();
for (const id of samples) counts.set(id, (counts.get(id) || 0) + 1);
// Aggregate by function name (walk up to the named ancestor).
function nameOf(id) {
  let n = nodes.get(id);
  while (n) {
    const fn = n.callFrame?.functionName;
    if (fn) return fn;
    n = n.parent ? nodes.get(n.parent) : null;
  }
  return '(anonymous)';
}
const byFn = new Map();
for (const [id, c] of counts) {
  const fn = nameOf(id);
  byFn.set(fn, (byFn.get(fn) || 0) + c);
}
const total = samples.length;
console.log('total samples:', total, '(1 sample ~= 1ms)');
const top = [...byFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);
for (const [fn, c] of top) console.log(`${fn}: ${c}ms (${((c / total) * 100).toFixed(1)}%)`);
await browser.close();
process.exit(0);
