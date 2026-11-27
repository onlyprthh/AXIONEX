/* Issue #18 browser checks (demo BTCUSD — demo has no forex candles).
 * Run: node scripts/verify-replay-issue18.mjs  (demo dev server must be on :5173)
 * Checks:
 *  D1 pick accuracy: hovering a bar in picking mode, then clicking it, starts
 *      the replay at THAT bar. Proven via the Replay Trading panel's
 *      "Market at" price (the cursor bar's close) plus three stepped closes:
 *      that 4-close run must match a consecutive run in the bundled 5m
 *      series at a mid-series index — the D1 defect would clamp to index 0.
 *      (The chart legend cannot prove this in demo: its O/H/L are stuck on
 *      a tick-accumulated live bar and only C tracks ticks — pre-existing
 *      demo behaviour, not part of #18 — so the legend is used only as a
 *      chart-loads smoke check here.) Scroll-back in demo cannot produce
 *      extra bars (bundled series are 1,000 bars and the deep load already
 *      returns them all), so the scroll-loaded extension itself is covered
 *      by the renderHook tests; here we also drag the chart far left and
 *      confirm nothing breaks.
 *  D2 reload: BUY in a replay, step a few bars, reload — the stored profile
 *      must have no open position and one session-settled closed trade.
 *  D4: switching to 67m in demo must NOT show the shortfall banner (demo has
 *      no per-request cap); the banner only fires for a real capped feed.
 * Screenshots in ~/workspace/ws-shots/.
 */
import { chromium } from "playwright-core";

const BASE = "http://localhost:5173/chart/?symbol=BTCUSD&interval=5";
// NOTE: do NOT use ?interval=5m here — intervalToTimeframe in src/routing.ts
// matches "5m" against the case-insensitive D/W/M regex first and parses it
// as "5M" (5 months). That is a real pre-existing routing bug, OUT of scope
// for issue #18 (reported, not fixed here). Bare minutes ("5") parse to "5m".
const SHOTS = "/home/hatch/workspace/ws-shots";
import fs from "node:fs";
const log = (s) => fs.writeSync(1, s + "\n");
const errors = [];
const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});
page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));

const bodyText = () => page.evaluate(() => document.body.innerText);
// Legend renders O/H/L/C with no space or commas: "O97123.45H97150.00L...C...".
const legendOhlc = async () => {
  const t = await bodyText();
  const m = /O(\d+\.\d+)H(\d+\.\d+)L(\d+\.\d+)C(\d+\.\d+)/.exec(t);
  return m ? m.slice(1).join(" / ") : null;
};
const reLabel = async () => {
  const t = await bodyText();
  const m = /Re:\s*([^\n]+)/.exec(t);
  return m ? m[1].trim() : null;
};
const replayBadge = () => page.locator('[title="Bar replay is on"]').count();
// "Market at 63,823.95 · fills at the bar close" — the replay cursor bar's close.
const marketAt = async () => {
  const t = await bodyText();
  const m = /Market at ([\d,]+(?:\.\d+)?)/.exec(t);
  return m ? parseFloat(m[1].replace(/,/g, "")) : null;
};
// Find a run of consecutive closes in the bundled demo 5m series.
const bars5m = JSON.parse(
  fs.readFileSync(new URL("../src/services/demo/data/BTCUSD_5m.json", import.meta.url), "utf8"),
);
const findRun = (closes) => {
  for (let i = 0; i + closes.length <= bars5m.length; i++) {
    if (closes.every((c, j) => Math.abs(bars5m[i + j].close - c) < 0.02)) return i;
  }
  return -1;
};
const hasShortfallBanner = async () => (await bodyText()).includes("bars loaded —");
const storedProfiles = () =>
  page.evaluate(() => {
    const out = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !/replay.profiles/i.test(k)) continue;
      try {
        out.push({ key: k, value: JSON.parse(localStorage.getItem(k)) });
      } catch {
        out.push({ key: k, value: null });
      }
    }
    return out;
  });

log("step: goto");
await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(6000);
// The OHLC legend is off in Prtha's default preset, so the pick check
// below could not read a bar's values. Turn it on for this test profile
// only (fresh browser per run; the app is untouched). Prefs store booleans
// as the strings "true"/"false" — a JSON boolean is ignored.
await page.evaluate(() => {
  const prev = JSON.parse(localStorage.getItem("trader_prefs") ?? "{}");
  localStorage.setItem("trader_prefs", JSON.stringify({ ...prev, showOhlcLegend: "true" }));
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(9000);
check("chart loads with BTCUSD price", (await legendOhlc()) !== null, await legendOhlc());

// ── D1: picking starts the replay at the clicked bar ──
await page.getByTitle("Bar replay").click();
await page.waitForTimeout(800);
await page.mouse.move(450, 450);
await page.waitForTimeout(700);
const hoverRe = await reLabel();
check("picking mode shows the hovered bar (Re: label)", hoverRe !== null, hoverRe ?? "");
await page.mouse.click(450, 450);
await page.waitForTimeout(1000);
check("replay is running (blue badge in legend)", (await replayBadge()) > 0);
check("no failed-start warning", !(await bodyText()).includes("Could not start at that bar"));
// Cursor-bar closes: the start bar plus three stepped bars. The D1 defect
// (clamp to the oldest loaded bar) would give the run starting at index 0,
// whose first close is the series' first close (62091.99).
await page.getByRole("button", { name: "Replay Trading" }).first().click().catch(() => undefined);
await page.waitForTimeout(800);
const cursorCloses = [];
const c0 = await marketAt();
cursorCloses.push(c0);
const fwd = page.getByTitle("Forward (Shift + →)");
check("Forward step button present", (await fwd.count()) > 0);
for (let i = 0; i < 3; i++) {
  await fwd.click().catch(() => undefined);
  await page.waitForTimeout(500);
  cursorCloses.push(await marketAt());
}
const runIndex = cursorCloses.every((c) => c !== null) ? findRun(cursorCloses) : -1;
check(
  "replay starts at the clicked bar (cursor closes match a mid-series run)",
  runIndex >= 100,
  `closes=[${cursorCloses.join(", ")}] run starts at index ${runIndex} of ${bars5m.length} (first close ${bars5m[0].close})`,
);
await page.screenshot({ path: `${SHOTS}/verify-issue18-replay-pick.png` });

// ── D2: open a position, step, reload — it must settle at restore ──
const buyBtn = page.getByRole("button", { name: "Buy", exact: true });
if (await buyBtn.isEnabled().catch(() => false)) {
  await buyBtn.click();
  await page.waitForTimeout(800);
  check("BUY fills in the replay", (await bodyText()).includes("Bought 1"));
} else {
  check("BUY fills in the replay", false, "Buy button not enabled (replay not running?)");
}
await page.waitForTimeout(2500);
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(6000);
const profiles = await storedProfiles();
let openPositions = -1;
let closedTrades = -1;
let closedReason = "";
for (const { value } of profiles) {
  const rows = Array.isArray(value) ? value : value?.rows ?? value?.data ?? [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const state = row.state ?? row.account ?? row;
    if (state && typeof state === "object" && "positions" in state) {
      openPositions = Array.isArray(state.positions) ? state.positions.length : -1;
      closedTrades = Array.isArray(state.closed) ? state.closed.length : -1;
      closedReason = state.closed?.[0]?.reason ?? "";
    }
  }
}
check(
  "reload settles the orphaned position (no open positions stored)",
  openPositions === 0,
  `open=${openPositions} closed=${closedTrades} reason=${closedReason} keys=${profiles.map((p) => p.key).join(",")}`,
);
check(
  "settled trade is in history as a session close",
  closedTrades === 1 && closedReason === "session",
  `closed=${closedTrades} reason=${closedReason}`,
);

// ── D1 scroll-back: drag far left (demo has nothing older — must not break) ──
await page.mouse.move(700, 450);
for (let i = 0; i < 6; i++) {
  await page.mouse.move(700, 450);
  await page.mouse.down();
  await page.mouse.move(1300, 450, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(600);
}
await page.waitForTimeout(1500);
check("scroll-back dragging does not break the chart", (await legendOhlc()) !== null, await legendOhlc());

// ── D4: 67m in demo must NOT show the shortfall banner ──
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(9000);
await page.mouse.click(700, 450);
await page.keyboard.press("6");
await page.waitForTimeout(400);
const dialog = page.getByRole("dialog", { name: "Change interval" });
if (await dialog.isVisible().catch(() => false)) {
  await page.keyboard.type("67m");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(5000);
  check("67m chart loads in demo", (await legendOhlc()) !== null, await legendOhlc());
  check("no shortfall banner for uncapped demo 67m", !(await hasShortfallBanner()));
  await page.screenshot({ path: `${SHOTS}/verify-issue18-67m.png` });
} else {
  check("67m chart loads in demo", false, "Change interval dialog did not open");
  check("no shortfall banner for uncapped demo 67m", false, "dialog did not open");
}

log(`page errors: ${errors.length ? errors.join(" | ") : "none"}`);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok).length;
log(`RESULT: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
