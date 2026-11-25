import { chromium } from "playwright-core";
const BASE = "http://localhost:5173/chart/?symbol=FX:EURUSD&interval=5";
const SHOTS = "/home/hatch/workspace/ws-shots";
const failures = [];
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}
const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);
const toolbar = page.getByRole("toolbar", { name: "Chart toolbar" });
await toolbar.waitFor({ timeout: 15000 });
// Removed items must be gone.
for (const [name, sel] of [
  ["Range button", 'button[title="Chart range"]'],
  ["Quick search", 'button[title="Quick search"]'],
  ["Publish idea (bulb)", 'button[title="Publish idea"]'],
]) {
  check(`toolbar: no ${name}`, (await page.locator(sel).count()) === 0);
}
const tradeCount = await page.getByRole("button", { name: "Trade", exact: true }).count();
check("toolbar: no Trade pill", tradeCount === 0, `found ${tradeCount}`);
const upgradeCount = await page.getByRole("button", { name: "Upgrade", exact: true }).count();
check("toolbar: no Upgrade pill", upgradeCount === 0, `found ${upgradeCount}`);
// Interval buttons: 14px, #B8B8B8, active pill #303030 + #B8B8B8.
const probe = await page.evaluate(() => {
  const btns = Array.from(document.querySelectorAll('button[aria-label$="minute"], button[aria-label$="minutes"], button[aria-label$="hour"], button[aria-label$="hours"], button[aria-label$="day"], button[aria-label$="week"], button[aria-label$="month"]'));
  const act = document.querySelector('button[aria-pressed="true"][aria-label*="minute"], button[aria-pressed="true"][aria-label*="minutes"]');
  const cs = (el) => { const s = getComputedStyle(el); return { fs: s.fontSize, fw: s.fontWeight, color: s.color, bg: s.backgroundColor, h: el.getBoundingClientRect().height, w: el.getBoundingClientRect().width }; };
  return { count: btns.length, sample: btns[0] ? cs(btns[0]) : null, active: act ? { ...cs(act), label: act.getAttribute("aria-label") } : null };
});
console.log("interval probe:", JSON.stringify(probe));
check("toolbar: interval buttons present", probe.count >= 8, `found ${probe.count}`);
if (probe.sample) {
  check("toolbar: interval font-size 14px", probe.sample.fs === "14px", probe.sample.fs);
  check("toolbar: interval weight 400", probe.sample.fw === "400", probe.sample.fw);
  check("toolbar: interval colour #B8B8B8", probe.sample.color === "rgb(184, 184, 184)", probe.sample.color);
}
if (probe.active) {
  check("toolbar: active pill bg #303030", probe.active.bg === "rgb(48, 48, 48)", probe.active.bg);
  check("toolbar: active pill text #B8B8B8", probe.active.color === "rgb(184, 184, 184)", probe.active.color);
  check("toolbar: active pill ~35x30", Math.abs(probe.active.w - 35) <= 8 && Math.abs(probe.active.h - 30) <= 4, `${Math.round(probe.active.w)}x${Math.round(probe.active.h)}`);
}
// Kept items present.
for (const name of ["Symbol Search", "Chart interval", "Chart style", "Indicators, metrics, and strategies", "Create alert at the last price", "Bar replay", "Undo", "Redo", "Settings", "Fullscreen mode", "Take a snapshot"]) {
  check(`toolbar: keeps ${name}`, (await page.locator(`button[title="${name}"]`).count()) > 0);
}
// Toolbar close-up + full page.
await page.screenshot({ path: `${SHOTS}/tv-toolbar-v5.png`, clip: { x: 0, y: 0, width: 1920, height: 44 } });
console.log("saved tv-toolbar-v5.png");
await browser.close();
console.log(failures.length ? `FAILURES: ${failures.join(" | ")}` : "ALL CHECKS PASSED");
process.exit(failures.length ? 1 : 0);
