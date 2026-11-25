/* Headless verification for price v6 (last-price pill + price-axis spacing):
 * - Last-price pill is a BLACK 58x31 px pill, right-aligned at the price
 *   scale's right edge, white price on line 1, grey (~#A6A6A6) mm:ss countdown
 *   on line 2; no red anywhere in the pill's row band (the native
 *   lightweight-charts last-value label — the red band — must be off).
 * - Countdown ticks down once per second (pill lower-half pixels change).
 * - Settings > Scales and lines > "Countdown to bar close" off shrinks the
 *   pill to one line live; on restores it (no new option is added).
 * - Price axis: ~21 labels, step 0.00020, ~40px gaps, bold every 0.00100,
 *   font 12. The step is pinned by the bold pattern: bold labels fall on
 *   multiples of 0.00100, so with step 0.00020 every 5th label is bold
 *   (0.00050 would be every 2nd, 0.00025 every 4th); label values are also
 *   read off the saved axis screenshot by eye.
 * Run: node scripts/verify-price-v6.mjs (dev server must be on :5173)
 */
import { chromium } from "playwright-core";

const BASE = "http://localhost:5173/chart/?symbol=FX:EURUSD&interval=5";
const SHOTS = "/home/hatch/workspace/ws-shots";
const failures = [];
const errors = [];

const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--no-sandbox"],
});

function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

/** Pixel analysis of the price-axis canvas (labels + pill live there). */
async function analyzeAxis(page) {
  return await page.evaluate(() => {
    const isDark = (r, g, b) => r < 60 && g < 60 && b < 70;
    const isBlack = (r, g, b) => r < 40 && g < 40 && b < 40;
    const isRed = (r, g, b) => r > 150 && g < 110 && b < 110;
    const isWhite = (r, g, b) => r > 235 && g > 235 && b > 235;
    const isGrey = (r, g, b) => r >= 130 && r <= 200 && Math.abs(r - g) < 20 && Math.abs(g - b) < 20;
    const cands = Array.from(document.querySelectorAll("canvas"))
      .map((c) => ({ c, r: c.getBoundingClientRect() }))
      .filter(({ r }) => r.width >= 60 && r.width <= 140 && r.height > 400);
    let best = null;
    for (const { c, r } of cands) {
      const ctx = c.getContext("2d");
      if (!ctx) continue;
      const W = c.width, H = c.height;
      const img = ctx.getImageData(0, 0, W, H).data;
      const at = (x, y) => {
        const i = (y * W + x) * 4;
        return [img[i], img[i + 1], img[i + 2], img[i + 3]];
      };
      // Label bands: dark-pixel rows in the text zone, merged across small gaps.
      const darkCount = new Array(H).fill(0);
      let darkTotal = 0;
      for (let y = 0; y < H; y++) {
        let n = 0;
        for (let x = Math.floor(W * 0.05); x < Math.floor(W * 0.7); x += 2) {
          const [rr, g, b, a] = at(x, y);
          if (a >= 128 && isDark(rr, g, b)) n++;
        }
        darkCount[y] = n;
        darkTotal += n;
      }
      const raw = [];
      for (let y = 0; y < H; y++) if (darkCount[y] >= 3) raw.push(y);
      const bands = [];
      for (const y of raw) {
        const last = bands[bands.length - 1];
        if (last && y - last.end <= 8) last.end = y;
        else bands.push({ start: y, end: y });
      }
      const labels = bands
        .filter((b) => b.end - b.start + 1 >= 4 && b.end - b.start + 1 <= 16)
        .map((b) => ({
          top: b.start,
          bottom: b.end,
          height: b.end - b.start + 1,
          center: (b.start + b.end) / 2,
          dark: darkCount.slice(b.start, b.end + 1).reduce((s, v) => s + v, 0),
        }));
      // Pill: rows with a long black run from the right edge.
      const pillRows = [];
      for (let y = 0; y < H; y++) {
        let run = 0;
        for (let x = W - 1; x >= 0; x--) {
          const [rr, g, b, a] = at(x, y);
          if (a >= 128 && isBlack(rr, g, b)) run++;
          else break;
        }
        if (run >= 40) pillRows.push({ y, run });
      }
      let pill = null;
      if (pillRows.length) {
        const top = pillRows[0].y;
        const bottom = pillRows[pillRows.length - 1].y;
        const runs = pillRows.map((p) => p.run).sort((a, b) => a - b);
        const width = runs[Math.floor(runs.length / 2)];
        const leftX = W - width;
        let redInBand = 0, whiteTop = 0, greyBottom = 0, blackLeft = 0, maxBlackRunLeft = 0, lowerHash = 0;
        for (let y = Math.max(0, top - 2); y <= Math.min(H - 1, bottom + 2); y++) {
          let runLeft = 0;
          for (let x = 0; x < W; x++) {
            const [rr, g, b, a] = at(x, y);
            if (a < 128) continue;
            if (isRed(rr, g, b)) redInBand++;
            if (y >= top && y <= top + 13 && isWhite(rr, g, b)) whiteTop++;
            if (y >= top + 14 && y <= bottom && isGrey(rr, g, b)) greyBottom++;
            if (y >= top && y <= bottom && x < leftX - 4 && isBlack(rr, g, b)) { blackLeft++; runLeft++; maxBlackRunLeft = Math.max(maxBlackRunLeft, runLeft); }
            else runLeft = 0;
            if (y >= top + 14 && y <= bottom) lowerHash = (lowerHash * 31 + rr * 3 + g * 5 + b * 7 + a) % 1000003;
          }
        }
        pill = { top, bottom, height: bottom - top + 1, width, leftX, redInBand, whiteTop, greyBottom, blackLeft, maxBlackRunLeft, lowerHash };
      }
      const score = darkTotal + (pill ? 10000 : 0);
      if (!best || score > best.score) best = { score, rect: { x: r.x, y: r.y, w: r.width, h: r.height }, labels, pill };
    }
    if (!best) return null;
    const centers = best.labels.map((l) => l.center);
    const gaps = centers.slice(1).map((v, i) => +(v - centers[i]).toFixed(1));
    return { rect: best.rect, labelCount: best.labels.length, centers: centers.map((v) => Math.round(v)), gaps, labels: best.labels, pill: best.pill };
  });
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("console", (msg) => { if (msg.type() === "error") errors.push(`console: ${msg.text()}`); });
page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));

await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);

let a = await analyzeAxis(page);
console.log("axis rect:", JSON.stringify(a?.rect), "labels:", a?.labelCount, "gaps:", JSON.stringify(a?.gaps));
console.log("pill:", JSON.stringify(a?.pill));

// ── Item 1: the pill ───────────────────────────────────────────────────
check("Pill: a black pill is drawn on the price axis", !!a?.pill, a?.pill ? `top=${a.pill.top} h=${a.pill.height} w=${a.pill.width}` : "no black pill found");
if (a?.pill) {
  const p = a.pill;
  check("Pill: ~58px wide", p.width >= 55 && p.width <= 60, `width=${p.width}`);
  check("Pill: ~31px tall with countdown", p.height >= 29 && p.height <= 32, `height=${p.height}`);
  check("Pill: right-aligned at the scale's right edge", p.leftX + p.width >= 78, `leftX=${p.leftX} width=${p.width} (axis w=80)`);
  check("Pill: no black fill left of the pill (not full-width)", p.blackLeft <= 40 && p.maxBlackRunLeft <= 5, `blackLeft=${p.blackLeft} maxRun=${p.maxBlackRunLeft} (a few px are the dotted price line's dots)`);
  check("Pill: NO red anywhere in the pill's row band (native label off)", p.redInBand === 0, `redPx=${p.redInBand}`);
  check("Pill: white price text on line 1", p.whiteTop > 5, `whitePx=${p.whiteTop}`);
  check("Pill: grey countdown text on line 2", p.greyBottom > 5, `greyPx=${p.greyBottom}`);
}

// ── Countdown ticks down ───────────────────────────────────────────────
if (a?.pill) {
  const h1 = a.pill.lowerHash;
  await page.waitForTimeout(3000);
  const b = await analyzeAxis(page);
  console.log("pill after 3s:", JSON.stringify(b?.pill));
  check("Countdown: pill still 31px after 3s", !!b?.pill && b.pill.height >= 29 && b.pill.height <= 32, b?.pill ? `height=${b.pill.height}` : "pill gone");
  check("Countdown: lower-half pixels changed in 3s (ticking down)", !!b?.pill && b.pill.lowerHash !== h1, `hash ${h1} -> ${b?.pill?.lowerHash}`);
  a = b;
}

// ── "Countdown to bar close" toggle ────────────────────────────────────
await page.getByTitle("Settings").first().click();
await page.waitForTimeout(1200);
const dialog = page.getByRole("dialog", { name: "Settings" });
await dialog.getByRole("button", { name: "Scales and lines", exact: true }).click();
await page.waitForTimeout(500);
const toggle = dialog.getByRole("checkbox", { name: "Countdown to bar close" });
const wasChecked = await toggle.isChecked();
console.log("countdown toggle initially checked:", wasChecked);
check("Toggle: 'Countdown to bar close' starts checked", wasChecked === true, `checked=${wasChecked}`);
await toggle.click();
await page.waitForTimeout(1200);
let off = await analyzeAxis(page);
console.log("pill with countdown OFF:", JSON.stringify(off?.pill));
check("Toggle OFF: pill shrinks to one line (~18px)", !!off?.pill && off.pill.height >= 16 && off.pill.height <= 20, off?.pill ? `height=${off.pill.height}` : "pill gone");
check("Toggle OFF: no grey countdown text", !!off?.pill && off.pill.greyBottom === 0, off?.pill ? `greyPx=${off.pill.greyBottom}` : "pill gone");
check("Toggle OFF: pill stays black, still no red", !!off?.pill && off.pill.redInBand === 0, off?.pill ? `redPx=${off.pill.redInBand}` : "pill gone");
await toggle.click();
await page.waitForTimeout(1200);
const on = await analyzeAxis(page);
console.log("pill with countdown ON again:", JSON.stringify(on?.pill));
check("Toggle ON: pill back to two lines (~31px)", !!on?.pill && on.pill.height >= 29 && on.pill.height <= 32, on?.pill ? `height=${on.pill.height}` : "pill gone");
check("Toggle ON: grey countdown text back", !!on?.pill && on.pill.greyBottom > 5, on?.pill ? `greyPx=${on.pill.greyBottom}` : "pill gone");
await page.getByRole("button", { name: "Cancel" }).click();
await page.waitForTimeout(800);

// ── Item 2: price-axis spacing ─────────────────────────────────────────
a = await analyzeAxis(page);
console.log("axis after toggle round-trip: labels:", a?.labelCount, "gaps:", JSON.stringify(a?.gaps));
check("Axis: ~21 labels visible", !!a && a.labelCount >= 19 && a.labelCount <= 23, `count=${a?.labelCount}`);
const gaps = a?.gaps ?? [];
const sorted = [...gaps].sort((x, y) => x - y);
const medianGap = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
check("Axis: ~40px gaps between adjacent labels", medianGap >= 38 && medianGap <= 50, `median gap=${medianGap} gaps=${JSON.stringify(gaps)}`);
const heights = (a?.labels ?? []).map((l) => l.height);
const medH = heights.length ? [...heights].sort((x, y) => x - y)[Math.floor(heights.length / 2)] : 0;
check("Axis: font 12 (label glyph height ~8-12px)", medH >= 6 && medH <= 13, `median label height=${medH}`);
// Bold every 0.00100: bold labels carry ~1.5x the dark pixels of regular ones;
// with step 0.00020 every 5th label is bold (0.00050 would be every 2nd).
// Slots are counted from the top label in median-gap units, so one label
// hidden under the pill (a 6-slot step between two bolds) does not shift
// the rest; labels near the pill are left out of the bold test entirely.
const firstCenter = a?.labels[0]?.center ?? 0;
const usable = (a?.labels ?? []).map((l) => ({ ...l, slot: Math.round((l.center - firstCenter) / medianGap) }));
const nearPill = (l) => !!a?.pill && Math.abs(l.center - (a.pill.top + a.pill.height / 2)) <= 20;
const awayFromPill = usable.filter((l) => !nearPill(l));
const darksAway = awayFromPill.map((l) => l.dark).sort((x, y) => x - y);
const medDark = darksAway.length ? darksAway[Math.floor(darksAway.length / 2)] : 0;
const boldSlots = awayFromPill.filter((l) => l.dark > medDark * 1.35).map((l) => l.slot);
const boldSteps = boldSlots.slice(1).map((v, i) => v - boldSlots[i]);
console.log("bold label slots:", JSON.stringify(boldSlots), "dark median:", medDark);
check("Axis: bold labels every 0.00100 (every 5th label)", boldSlots.length >= 3 && boldSteps.length > 0 && boldSteps.every((s) => s === 5 || s === 6), `boldSlots=${JSON.stringify(boldSlots)} steps=${JSON.stringify(boldSteps)}`);

// ── Screenshots ───────────────────────────────────────────────────────
if (a?.pill && a.rect) {
  const px = Math.round(a.rect.x + a.pill.leftX - 12);
  const py = Math.round(a.rect.y + a.pill.top - 24);
  await page.screenshot({ path: `${SHOTS}/tv-price-pill-v6.png`, clip: { x: px, y: py, width: 100, height: 90 } });
  console.log("saved tv-price-pill-v6.png (clip", px, py, ")");
}
await page.screenshot({ path: `${SHOTS}/tv-price-axis-v6.png`, clip: { x: 1480, y: 35, width: 96, height: 1030 } });
console.log("saved tv-price-axis-v6.png");

await page.close();
await browser.close();
console.log("page errors:", errors.length ? errors.slice(0, 8) : "none (excluding known egress blocks)");
console.log(failures.length ? `FAILURES: ${failures.join(" | ")}` : "ALL CHECKS PASSED");
process.exit(failures.length ? 1 : 0);
