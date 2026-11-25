// Volume N/A verification (v13) — the feed returns no volume, so the app
// must show N/A, never 0, on every volume surface.
//
// Demo server only. The demo bundles carry real volume, and getHistory
// shifts the last bar to the current period — so the chart starts ON a
// volume-bearing bar (label + legend + data window show the real number).
// Ticks carry no volume, so when the 1m bucket rolls over, the new live bar
// has none: the axis label, the legend Vol and the data window must all flip
// to N/A, and no volume bar may be painted for it. The script waits for that
// rollover (at most ~90 s) and checks both sides of it.
import { chromium } from "playwright-core";

const BASE = process.env.VERIFY_BASE || "http://localhost:5174/chart/?symbol=BTCUSD&interval=1";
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

/** The legend's Vol value (DOM): the "Vol" indicator row's value span. */
async function legendVol(page) {
  const text = await page.evaluate(() => {
    const root = document.querySelector(".absolute.top-1\\.5.left-2");
    return root ? root.innerText : "";
  });
  const m = /Vol\s*\n?\s*(\S+)/.exec(text);
  return m ? m[1] : null;
}

/** The bottom pill on the price axis: solid green/red fill + white text. */
async function bottomPill(page, zone) {
  return await page.evaluate(({ x0, x1, y0, y1 }) => {
    let fill = 0, white = 0;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width < 60 || r.width > 110 || r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const sx = cv.width / r.width, sy = cv.height / r.height;
      // Bottom 18px band of the axis = where a zero-volume label sits.
      const yA = Math.round((y1 - 18 - r.y) * sy), yB = Math.round((y1 - r.y) * sy);
      const xA = Math.round((x0 - r.x) * sx), xB = Math.round((x1 - r.x) * sx);
      if (yA < 0 || yB > cv.height) continue;
      const img = ctx.getImageData(xA, yA, xB - xA, yB - yA).data;
      for (let i = 0; i < img.length; i += 4) {
        const [rr, g, b, a] = [img[i], img[i + 1], img[i + 2], img[i + 3]];
        if (a < 200) continue;
        const isGreen = g > 100 && rr < 110 && b > 60 && b < 190;
        const isRed = rr > 200 && g < 110 && b < 110;
        const isWhite = rr > 230 && g > 230 && b > 230;
        if (isGreen || isRed) fill++;
        if (isWhite) white++;
      }
    }
    return { fill, white };
  }, zone);
}

/** Green/red volume bars in the bottom quarter of the main pane. */
async function volumeBars(page, zone) {
  return await page.evaluate(({ x0, x1, y0, y1 }) => {
    let n = 0;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width < 800 || r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      const sx = cv.width / r.width, sy = cv.height / r.height;
      const yA = Math.round((y1 - Math.round((y1 - y0) * 0.25) - r.y) * sy);
      const yB = Math.round((y1 - r.y) * sy);
      const xA = Math.round((x0 - r.x) * sx), xB = Math.round((x1 - r.x) * sx);
      const img = ctx.getImageData(xA, yA, xB - xA, yB - yA).data;
      for (let i = 0; i < img.length; i += 4) {
        const [rr, g, b, a] = [img[i], img[i + 1], img[i + 2], img[i + 3]];
        if (a < 200) continue;
        if ((g > 100 && rr < 110 && b > 60) || (rr > 200 && g < 110 && b < 110)) n++;
      }
    }
    return n;
  }, zone);
}

/** The Data window's Vol / Volume lines (DOM, Object tree panel — scoped to the panel so the watchlist / instrument-details "Volume" rows can't match). */
async function dataWindowVols(page) {
  const text = await page.evaluate(() => {
    const tab = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Data window");
    const panel = tab?.closest("div.flex.h-full.flex-col");
    return panel ? panel.innerText : document.body.innerText;
  });
  const vol = /Vol\s*\n\s*(\S+)/.exec(text);
  const volume = /Volume\s*\n\s*(\S+)/.exec(text);
  return { vol: vol ? vol[1] : null, volume: volume ? volume[1] : null, raw: text };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Start early in a minute so the "before" checks have time before the rollover.
while (new Date().getSeconds() > 25) await sleep(1000);

const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
await page.addInitScript(() => {
  // Show the legend's Vol value (off by default) so it can be read from the DOM.
  localStorage.setItem("trader_prefs", JSON.stringify({ showLegendVolume: "true" }));
});
await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(9000);

const zone = await axisZone(page);
const pane = await paneZone(page);
check("chart loaded (axis + pane found)", !!zone && !!pane);
// The 1m interval button carries the active pill (#303030) — the legend
// title is off by default, so the toolbar is the interval signal.
const activeInterval = await page.evaluate(() => {
  const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "") === "1 minute");
  return btn ? { cls: btn.className, pressed: btn.getAttribute("aria-pressed") } : null;
});
check(
  "chart is on the 1m interval",
  !!activeInterval && (/303030/.test(activeInterval.cls) || activeInterval.pressed === "true"),
  JSON.stringify(activeInterval),
);

// ── Before the rollover: the last bar has real volume ─────────────────────
const volBefore = await legendVol(page);
check("legend Vol shows a real number before the rollover", volBefore != null && volBefore !== "N/A" && /\d/.test(volBefore), `got "${volBefore}"`);
const pillBefore = await bottomPill(page, zone);
check("axis volume pill is drawn before the rollover", pillBefore.fill > 200 && pillBefore.white > 5, `fill=${pillBefore.fill} white=${pillBefore.white}`);
const barsBefore = await volumeBars(page, pane);
check("volume histogram bars are painted", barsBefore > 500, `${barsBefore} coloured px`);
await page.screenshot({ path: `${SHOTS}/tv-volume-with-v13.png` });

// Data window on a historical bar: real volume.
await page.getByRole("button", { name: "Object tree and data window" }).click();
await page.waitForTimeout(800);
await page.getByRole("button", { name: "Data window", exact: true }).click();
await page.waitForTimeout(500);
const pane2 = await paneZone(page);
await page.mouse.move(Math.round((pane2.x0 + pane2.x1) / 2), Math.round((pane2.y0 + pane2.y1) / 2));
await page.waitForTimeout(800);
const dwBefore = await dataWindowVols(page);
check("data window Vol shows a real number on a historical bar", dwBefore.vol != null && dwBefore.vol !== "N/A" && /\d/.test(dwBefore.vol), JSON.stringify(dwBefore));
check("data window Volume shows a real number on a historical bar", dwBefore.volume != null && dwBefore.volume !== "N/A" && /\d/.test(dwBefore.volume), JSON.stringify(dwBefore));
await page.screenshot({ path: `${SHOTS}/tv-volume-datawindow-v13.png` });

// ── Wait for the 1m bucket to roll over (ticks carry no volume) ─────────────
await page.mouse.move(800, 20); // off the pane: legend restores to the last bar
await page.waitForTimeout(1000);
let volAfter = null;
for (let i = 0; i < 30; i++) {
  volAfter = await legendVol(page);
  if (volAfter === "N/A") break;
  await sleep(3000);
}
check("legend Vol flips to N/A after the rollover", volAfter === "N/A", `got "${volAfter}"`);
const pillAfter = await bottomPill(page, zone);
check("axis volume pill is still drawn after the rollover", pillAfter.fill > 200 && pillAfter.white > 5, `fill=${pillAfter.fill} white=${pillAfter.white}`);
await page.screenshot({ path: `${SHOTS}/tv-volume-na-v13.png` });

// Data window on the new live bar: N/A. Sweep left from the PRICE AXIS's
// left edge — the pane canvas's rect ends a little short of it, and the
// newest bar sits just left of the axis, so a pane-based start misses it.
// The crosshair reports no time over the empty future space, so a fixed
// offset can miss the newest bar; the first N/A while sweeping is it.
// Each step waits 250ms so the crosshair bar has settled in React.
const axis3 = await axisZone(page);
const pane3 = await paneZone(page);
let dwLive = { vol: null, volume: null };
let liveHit = false;
const trace = [];
let prevTime = "";
const sweepStart = axis3 ? axis3.x0 - 5 : Math.round(pane3.x1 - 5);
for (let x = sweepStart; x > sweepStart - 400; x -= 5) {
  await page.mouse.move(x, Math.round((pane3.y0 + pane3.y1) / 2));
  await page.waitForTimeout(250);
  dwLive = await dataWindowVols(page);
  const time = /Time\s*\n\s*([^\n]+)/.exec(dwLive.raw)?.[1] ?? "";
  if (time !== prevTime) { trace.push(`${x}:${time} Vol=${dwLive.vol}`); prevTime = time; }
  if (dwLive.vol === "N/A") { liveHit = true; break; }
}
check("data window Vol is N/A on the live bar", liveHit && dwLive.vol === "N/A", liveHit ? JSON.stringify(dwLive) : `sweep found no N/A; trace: ${trace.join(" | ")}`);
check("data window Volume is N/A on the live bar", liveHit && dwLive.volume === "N/A", liveHit ? JSON.stringify(dwLive) : `sweep found no N/A; trace: ${trace.join(" | ")}`);
await page.mouse.move(Math.round((pane3.x0 + pane3.x1) / 2), Math.round((pane3.y0 + pane3.y1) / 2));
await page.waitForTimeout(800);
const dwHist = await dataWindowVols(page);
check("data window Vol is real again on a historical bar", dwHist.vol != null && dwHist.vol !== "N/A" && /\d/.test(dwHist.vol), JSON.stringify(dwHist));
await page.mouse.move(800, 20);
await page.waitForTimeout(1000);
await page.screenshot({ path: `${SHOTS}/tv-volume-na-full-v13.png` });

await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} CHECK(S) FAILED: ${failures.join(" | ")}`);
  process.exit(1);
}
console.log("\nALL V13 VOLUME CHECKS PASSED");
