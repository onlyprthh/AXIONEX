// Dialogs transparency + centring + Change interval verification (v11) —
// task #3. Part A: the symbol search, indicator library, cursor menu and
// drawing-tools menus all wear the Settings plate (rgba(39,39,42,0.82),
// semi-transparent) and open CENTRED in the middle of the screen, like
// Settings — not anchored below their toolbar button. Part B: the Change
// interval dialog (single text box, resolved label live underneath) parses
// plain numbers as minutes (60 -> 1 hour, 120 -> 2 hours), 2h/1D/2w as
// hours/days/weeks and 1m/2m as months, switches on Enter, closes on
// Escape, and opens from the interval menu ("Change interval…" or by
// typing while the menu is open).
// Demo server only: live forex is unreachable from this VM, and the demo
// bundles only the 8 standard intervals (1m 5m 15m 30m 1h 4h 1d 1w), so an
// arbitrary interval (67m, 90m) switches the timeframe state but shows no
// bars in demo — the live providers build those from 1m bars (unit-tested
// in market-composite.test.ts), and the chart switch itself is verified on
// a bundled interval (30m).
import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = process.env.VERIFY_BASE || "http://localhost:5174/chart/?symbol=BTCUSD&interval=5";
const SHOTS = process.env.SHOTS_DIR || "/home/hatch/workspace/ws-shots";
fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ headless: true });

let failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  else { console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); failures.push(name); }
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("pageerror", (err) => console.log("PAGEERROR:", String(err).slice(0, 300)));
await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);

/** Centre of an element's box vs the viewport centre (1920x1080). */
async function centreOffset(selector) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) return null;
  return {
    dx: Math.round(box.x + box.width / 2 - 960),
    dy: Math.round(box.y + box.height / 2 - 540),
    w: Math.round(box.width),
    h: Math.round(box.height),
  };
}

/** The plate: computed background + backdrop blur of an element. */
async function plate(selector) {
  return await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, filter: cs.backdropFilter || cs.webkitBackdropFilter || "" };
  }, selector);
}

async function checkCentredAndPlate(name, selector) {
  const c = await centreOffset(selector);
  check(`${name} is centred`, !!c && Math.abs(c.dx) <= 3 && Math.abs(c.dy) <= 3, c ? `dx=${c.dx} dy=${c.dy} ${c.w}x${c.h}` : "no box");
  const p = await plate(selector);
  check(`${name} wears the Settings plate`, !!p && p.bg === "rgba(39, 39, 42, 0.82)", p ? `bg=${p.bg}` : "no element");
  check(`${name} plate is blurred`, !!p && p.filter.includes("blur(18px)"), p ? `filter=${p.filter}` : "no element");
}

const shot = (name) => page.screenshot({ path: `${SHOTS}/${name}` });

// ── 1. Symbol search ────────────────────────────────────────────────────────
console.log("\n== 1. Symbol search ==");
await page.locator("#header-toolbar-symbol-search").click();
await page.waitForTimeout(900);
await checkCentredAndPlate("Symbol search", '[role="dialog"][aria-label="Symbol Search"]');
await shot("tv-dialog-symbol-v11.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
check("Symbol search closes on Escape", (await page.locator('[role="dialog"][aria-label="Symbol Search"]').count()) === 0);

// ── 2. Indicator library ────────────────────────────────────────────────────
console.log("\n== 2. Indicator library ==");
await page.locator("#header-toolbar-indicators").click();
await page.waitForTimeout(900);
await checkCentredAndPlate("Indicator library", '[role="dialog"][aria-label="Indicator library"]');
await shot("tv-dialog-indicators-v11.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
check("Indicator library closes on Escape", (await page.locator('[role="dialog"][aria-label="Indicator library"]').count()) === 0);

// ── 3. Cursor menu ──────────────────────────────────────────────────────────
console.log("\n== 3. Cursor menu ==");
await page.getByRole("button", { name: "Cursors", exact: true }).click();
await page.waitForTimeout(700);
await checkCentredAndPlate("Cursor menu", '[role="menu"]');
await shot("tv-dialog-cursor-v11.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
check("Cursor menu closes on Escape", (await page.locator('[role="menu"]').count()) === 0);

// ── 4. Drawing menu (trend lines) ───────────────────────────────────────────
console.log("\n== 4. Drawing menu ==");
await page.getByRole("button", { name: "Trend line tools", exact: true }).click();
await page.waitForTimeout(700);
await checkCentredAndPlate("Drawing menu", '[role="menu"]');
await shot("tv-dialog-drawing-v11.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
check("Drawing menu closes on Escape", (await page.locator('[role="menu"]').count()) === 0);

// ── 5. Change interval dialog ───────────────────────────────────────────────
console.log("\n== 5. Change interval dialog ==");
const changeDialog = '[data-name="change-interval-dialog"]';
const changeInput = 'input[aria-label="Change interval"]';
const resolvedLabel = async () => (await page.locator(`${changeDialog} p[aria-live]`).textContent())?.trim() ?? "";

const openChangeDialog = async () => {
  await page.locator("#header-toolbar-intervals").click();
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "Change interval…" }).click();
  await page.waitForTimeout(700);
};

await openChangeDialog();
await checkCentredAndPlate("Change interval dialog", changeDialog);
await shot("tv-dialog-change-interval-v11.png");

// Full parsing matrix, live as you type.
const cases = [
  ["45", "45 minutes"], ["3", "3 minutes"], ["30", "30 minutes"], ["67", "67 minutes"], ["90", "90 minutes"],
  ["60", "1 hour"], ["120", "2 hours"],
  ["2h", "2 hours"], ["1D", "1 day"], ["2d", "2 days"], ["5d", "5 days"],
  ["1w", "1 week"], ["2w", "2 weeks"], ["3w", "3 weeks"], ["4w", "4 weeks"],
  ["1m", "1 month"], ["2m", "2 months"],
];
for (const [typed, expected] of cases) {
  await page.locator(changeInput).fill(typed);
  await page.waitForTimeout(120);
  const label = await resolvedLabel();
  check(`"${typed}" resolves to "${expected}"`, label === expected, `got "${label}"`);
}
await page.locator(changeInput).fill("abc");
await page.waitForTimeout(120);
check('"abc" is rejected, not faked', (await resolvedLabel()).includes("Not an interval"), `got "${await resolvedLabel()}"`);
await page.locator(changeInput).fill("");
await page.waitForTimeout(120);
check("empty input shows the format hint", (await resolvedLabel()).includes("Minutes, or 2h"), `got "${await resolvedLabel()}"`);

// Enter switches the chart at once (30m has a demo bundle, so bars render).
await page.locator(changeInput).fill("30");
await page.waitForTimeout(120);
check('"30" resolves to "30 minutes"', (await resolvedLabel()) === "30 minutes");
await page.keyboard.press("Enter");
await page.waitForTimeout(3000);
check("Enter closes the dialog", (await page.locator(changeDialog).count()) === 0);
const intervalLabel = (await page.locator("#header-toolbar-intervals").innerText()).trim();
check("Chart switched to 30m", intervalLabel.includes("30m"), `toolbar shows "${intervalLabel}"`);
// Bars actually loaded: the black last-price pill is a solid dark block on
// the axis. Axis labels are at most 45 dark px per row, so rows above that
// can only be the pill (its white price / grey countdown text breaks the
// runs, so count rows, not consecutive runs). Poll: the bundle takes a
// moment to load after the switch.
let pill = 0;
for (let i = 0; i < 10 && pill < 8; i++) {
  await page.waitForTimeout(1000);
  pill = await page.evaluate(() => {
    const IS_DARK = (r, g, b, a) => a > 200 && r < 80 && g < 80 && b < 90;
    let total = 0;
    for (const cv of document.querySelectorAll("canvas")) {
      const r = cv.getBoundingClientRect();
      if (r.width < 60 || r.width > 110 || r.height < 400) continue;
      const ctx = cv.getContext("2d");
      if (!ctx) continue;
      for (let y = 0; y < Math.round(r.height); y++) {
        const img = ctx.getImageData(0, y, cv.width, 1).data;
        let n = 0;
        for (let k = 0; k < img.length; k += 4) if (IS_DARK(img[k], img[k + 1], img[k + 2], img[k + 3])) n++;
        if (n > 45) total++;
      }
    }
    return total;
  });
}
check("30m bars render after the switch (last-price pill present)", pill >= 8, `pill rows=${pill}`);

// Escape closes.
await openChangeDialog();
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
check("Change interval closes on Escape", (await page.locator(changeDialog).count()) === 0);

// Typing while the interval menu is open starts the box prefilled.
await page.locator("#header-toolbar-intervals").click();
await page.waitForTimeout(600);
await page.keyboard.press("4");
await page.waitForTimeout(700);
check("Typing in the interval menu opens the box prefilled", (await page.locator(changeDialog).count()) === 1);
check('Prefilled with "4"', (await page.locator(changeInput).inputValue()) === "4", `got "${await page.locator(changeInput).inputValue()}"`);
check('"4" resolves to "4 minutes"', (await resolvedLabel()) === "4 minutes");
await shot("tv-dialog-typeopen-v11.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} FAILURES: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("\nALL V11 DIALOG CHECKS PASSED");
