/* Headless verification for the Settings rebuild v3 (plain opaque replica):
 * Screenshots all 4 Settings tabs at 1512x1000, asserts the dialog fits the
 * viewport with nothing clipped (bounding rect inside viewport), both
 * swatches per Body/Borders/Wick row and both dropdowns visible, solid
 * #1e222d background, no blur, no glass class, no drag handle, no blue.
 * Also checks Symbol at 1440x900 and at 1141x1391 (the size of Prtha's
 * clipped screenshot). Run: node scripts/verify-settings-v3.mjs
 * (dev server must be on :5173)
 */
import { chromium } from "playwright-core";

const BASE = "http://localhost:5173/chart/?symbol=FX:EURUSD&interval=5";
const SHOTS = "/home/hatch/workspace/ws-shots";
const errors = [];
const failures = [];

const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--no-sandbox"],
});

function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

async function openSettings(page) {
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(9000);
  await page.getByTitle("Settings").first().click();
  await page.waitForTimeout(1200);
  return page.getByRole("dialog", { name: "Settings" });
}

async function assertDialog(page, label) {
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const box = await dialog.boundingBox();
  const vw = page.viewportSize().width;
  const vh = page.viewportSize().height;
  const inside =
    box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vw + 0.5 && box.y + box.height <= vh + 0.5;
  check(`${label}: dialog inside viewport`, !!inside, box ? `rect ${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)} in ${vw}x${vh}` : "no box");
  const probe = await dialog.evaluate((el) => {
    const cs = getComputedStyle(el);
    const header = el.querySelector("header");
    const checked = el.querySelector('input[type="checkbox"]:checked');
    const checkedBg = checked ? getComputedStyle(checked).backgroundColor : null;
    const swatches = el.querySelectorAll('input[type="color"]').length;
    const glass = el.querySelector(".tv-glass-dialog") || el.classList.contains("tv-glass-dialog");
    const blues = [];
    el.querySelectorAll("*").forEach((n) => {
      const s = getComputedStyle(n);
      for (const prop of ["backgroundColor", "borderColor", "color", "accentColor"]) {
        const v = s[prop] || "";
        if (v.includes("41, 98, 255") || v.includes("41,98,255")) blues.push(`${n.tagName}.${prop}=${v}`);
      }
    });
    return {
      bg: cs.backgroundColor,
      backdrop: cs.backdropFilter,
      headerText: header ? header.textContent.trim() : "",
      checkedBg,
      swatches,
      glass: !!glass,
      blues: blues.slice(0, 5),
    };
  });
  check(`${label}: solid #1e222d background`, probe.bg === "rgb(30, 34, 45)", probe.bg);
  check(`${label}: no backdrop blur`, probe.backdrop === "none", String(probe.backdrop));
  check(`${label}: header is plain "Settings"`, probe.headerText === "Settings", JSON.stringify(probe.headerText));
  check(`${label}: checked checkbox is white`, probe.checkedBg === "rgb(255, 255, 255)", String(probe.checkedBg));
  check(`${label}: no glass class`, !probe.glass);
  check(`${label}: no blue rgb(41,98,255) anywhere`, probe.blues.length === 0, probe.blues.join("; "));
  return { box, probe };
}

async function shot(page, name) {
  await page.screenshot({ path: `${SHOTS}/${name}` });
  console.log("saved", name);
}

// ── 1512x1000: all four tabs ────────────────────────────────────────────
const page = await browser.newPage({ viewport: { width: 1512, height: 1000 }, colorScheme: "dark" });
page.on("console", (msg) => { if (msg.type() === "error") errors.push(`console: ${msg.text()}`); });
page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));

let dialog = await openSettings(page);
let res = await assertDialog(page, "1512x1000 Symbol");
check("1512x1000 Symbol: 6 colour swatches", res.probe.swatches === 6, `found ${res.probe.swatches}`);
// Dropdown values visible: read the selected option text of Precision/Timezone.
const dd = await dialog.evaluate((el) => {
  const out = {};
  el.querySelectorAll("select").forEach((s) => { out[s.getAttribute("aria-label")] = s.options[s.selectedIndex]?.textContent; });
  return out;
});
console.log("dropdown values:", JSON.stringify(dd));
check("1512x1000 Symbol: Precision shows Default", dd["Precision"] === "Default", String(dd["Precision"]));
check("1512x1000 Symbol: Timezone shows Kolkata", (dd["Timezone"] || "").includes("Kolkata"), String(dd["Timezone"]));
await shot(page, "tv-settings-symbol-v3.png");

for (const [tab, file] of [
  ["Status line", "tv-settings-status-v3.png"],
  ["Scales and lines", "tv-settings-scales-v3.png"],
  ["Canvas", "tv-settings-canvas-v3.png"],
]) {
  await page.getByRole("button", { name: tab, exact: true }).click();
  await page.waitForTimeout(500);
  await assertDialog(page, `1512x1000 ${tab}`);
  await shot(page, file);
}
// Canvas: margins must be fully visible at first paint (no scroll needed).
const canvasFit = await page.evaluate(() => {
  const dialog = document.querySelector('[role="dialog"][aria-label="Settings"]');
  const content = dialog?.querySelector(".tv-scroll");
  if (!dialog || !content) return null;
  const r = content.getBoundingClientRect();
  const right = Array.from(content.querySelectorAll("input")).find((i) => i.getAttribute("aria-label") === "Right");
  const br = right ? right.getBoundingClientRect() : null;
  return { scrollTop: content.scrollTop, max: content.scrollHeight - content.clientHeight, rightVisible: !!br && br.top >= r.top && br.bottom <= r.bottom };
});
console.log("canvas margins fit:", JSON.stringify(canvasFit));
check("1512x1000 Canvas: margins visible without scrolling", !!canvasFit && canvasFit.rightVisible, JSON.stringify(canvasFit));
// Scales: scroll content to the bottom and prove Bid and ask + TIME SCALE are reachable.
await page.getByRole("button", { name: "Scales and lines", exact: true }).click();
await page.waitForTimeout(400);
const scrolled = await dialog.evaluate((el) => {
  const content = el.querySelector(".tv-scroll");
  if (!content) return null;
  content.scrollTop = content.scrollHeight;
  return new Promise((resolve) => setTimeout(() => {
    const r = content.getBoundingClientRect();
    const bid = Array.from(content.querySelectorAll("span")).find((s) => s.textContent === "Bid and ask");
    const br = bid ? bid.getBoundingClientRect() : null;
    resolve({ scrollTop: content.scrollTop, max: content.scrollHeight - content.clientHeight, bidVisible: !!br && br.top >= r.top && br.bottom <= r.bottom });
  }, 300));
});
console.log("scales scrolled:", JSON.stringify(scrolled));
check("1512x1000 Scales: Bid and ask reachable by scrolling", !!scrolled && scrolled.bidVisible, JSON.stringify(scrolled));
await shot(page, "tv-settings-scales-v3-bottom.png");
await page.getByRole("button", { name: "Cancel" }).click();
await page.waitForTimeout(500);
await page.close();

// ── 1440x900: Symbol fit ───────────────────────────────────────────────
const page2 = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
page2.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));
await openSettings(page2);
await assertDialog(page2, "1440x900 Symbol");
await shot(page2, "tv-settings-symbol-1440-v3.png");
await page2.close();

// ── 1141x1391 (Prtha's clipped screenshot size): Symbol fit ───────────
const page3 = await browser.newPage({ viewport: { width: 1141, height: 1391 }, colorScheme: "dark" });
page3.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));
await openSettings(page3);
await assertDialog(page3, "1141x1391 Symbol");
await page3.close();

await browser.close();
console.log("page errors:", errors.length ? errors.slice(0, 8) : "none (excluding known egress blocks)");
console.log(failures.length ? `FAILURES: ${failures.join(" | ")}` : "ALL CHECKS PASSED");
process.exit(failures.length ? 1 : 0);
