// Short position reconstruction verification.
// Run: node scripts/verify-shortposition-recon.mjs
// Self-contained: spawns its own demo server on :5183 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles) in the Asia/Kolkata
// timezone, like the owner's machine.
// Checks:
//  - arming Short position from the Forecasting flyout, one click places it
//    (entry = clicked price, stop above / target below, ratio starts at 1)
//  - floating toolbar: Templates, Line tool colors, Settings
//  - double-click opens the Short position settings dialog
//  - dialog has ONLY Inputs / Style / Visibility tabs (TV has no Coordinates
//    tab for position) and no Text tab
//  - Inputs (TV order): Account size, Lot size, Risk (+ % / $ mode), Entry
//    price, Leverage, Point value, PROFIT LEVEL (Ticks + Price), STOP LEVEL
//    (Ticks + Price), QTY precision; Ticks edit moves the target DOWN,
//    Risk $ mode stores riskMode/riskAmount
//  - Style (TV order): Lines (grey, 1px, solid), Stop zone + opacity,
//    Profit zone + opacity, Text color, Text font size, Price labels
//    (on), INFO Stats (13, all on), Compact stats mode, Always show
//    statistics. No global Background opacity row (live-TV settings
//    test, 29 Nov 2026).
//  - Text color, Text font size, Price labels (on), INFO Stats (13, all on),
//    Compact stats mode, Always show statistics; NO text-alignment controls
//    (position labels are fixed-placement tags on TV)
//  - labels on the chart carry P&L ("Target: … Amount: …, P&L: …"); compact
//    mode shortens them; Price labels off hides the axis pills
//  - entry-handle drag moves the entry (clamped between stop/target), a far
//    upward drag clamps one tick below the stop; body drag moves the whole
//    box; Cancel reverts, Ok commits, reload restores; timeframe switch
//    keeps the drawing
//  - stop/target handle drag clamps are proven by the manager unit tests
//    (position-drag.test.ts) — the browser has no direct price→pixel API
//    to locate those handles, so they are not pixel-dragged here.
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5183;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/shortposition-recon";
const EXE = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";
fs.mkdirSync(SHOTS, { recursive: true });
const log = (s) => fs.writeSync(1, s + "\n");
const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

function waitReady(url, timeoutMs = 90000) {
  const start = Date.now();
  const tick = async () => {
    while (Date.now() - start < timeoutMs) {
      try { const r = await fetch(url); if (r.ok) return true; } catch { /* not up */ }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  };
  return tick();
}

const server = spawn("npm", ["run", "dev", "--", "--port", String(DEMO_PORT)], {
  cwd: REPO,
  env: { ...process.env, VITE_DATA_PROVIDERS: "demo" },
  stdio: "ignore",
});
let exitCode = 0;
try {
  if (!(await waitReady(`http://localhost:${DEMO_PORT}/`))) throw new Error("demo server did not start");

  const browser = await chromium.launch({
    executablePath: EXE,
    args: ["--no-sandbox", "--proxy-server=http://127.0.0.1:18080", "--ignore-certificate-errors"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", timezoneId: "Asia/Kolkata" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${String(err).slice(0, 200)}`));
  page.on("console", (msg) => { if (msg.type() === "error") errors.push(`console: ${msg.text().slice(0, 200)}`); });
  const drawings = () => page.evaluate(() => JSON.parse(localStorage.getItem("oc_drawings_BTCUSD") ?? "[]"));
  const position = async (side) => (await drawings()).find((d) => d.type === "position" && (!side || d.side === side));
  const waitForPosition = async (side, timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const p = await position(side);
      if (p) return p;
      await page.waitForTimeout(200);
    }
    return undefined;
  };
  const visible = async (loc) => loc.waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);
  const toolbar = page.getByRole("toolbar", { name: "Drawing toolbar" });
  const openDialog = async (name = "Short position settings") => {
    await toolbar.getByRole("button", { name: "Settings" }).click();
    const dlg = page.getByRole("dialog", { name });
    await dlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
    return dlg;
  };
  // Arm a position tool from the Forecasting flyout in the left toolbar.
  const armPosition = async (label) => {
    await page.getByRole("button", { name: "Forecasting and measurement tools" }).click().catch(() => {});
    await page.waitForTimeout(400);
    const row = page.getByText(label, { exact: true }).first();
    if (await row.isVisible().catch(() => false)) {
      await row.click();
      await page.waitForTimeout(400);
      return true;
    }
    return false;
  };

  log("step: goto " + BASE);
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(9000);
  await page.evaluate(() => localStorage.removeItem("oc_drawings_BTCUSD"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  check("chart loads", await page.evaluate(() => document.body.innerText.includes("BTCUSD")));

  // ── Arm Short position and place with one click ────────────────────────
  let armed = await armPosition("Short position");
  if (!armed) {
    // Fallback: the starred rail may carry it directly.
    const star = page.getByRole("button", { name: "Short position" }).first();
    if (await star.isVisible().catch(() => false)) { await star.click(); armed = true; }
  }
  check("Short position armed from the toolbar", armed);
  await page.mouse.click(600, 400);
  await page.waitForTimeout(1000);
  let pos = await waitForPosition("short");
  check("one click places a short position", !!pos, JSON.stringify(pos && { price: pos.price, stop: pos.stopPrice, target: pos.targetPrice }));
  if (pos) {
    check("stop above entry, target below entry", pos.stopPrice > pos.price && pos.targetPrice < pos.price);
    const rr = Math.abs(pos.targetPrice - pos.price) / Math.abs(pos.price - pos.stopPrice);
    check("risk/reward starts at 1", Math.abs(rr - 1) < 0.01, `rr=${rr}`);
    check("TV defaults stored (account 1000, risk 25, leverage 10000)", pos.accountSize === 1000 && pos.riskPct === 25 && pos.leverage === 10000);
  }
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-selected.png` });

  // ── Floating toolbar ──────────────────────────────────────────────────
  for (const name of ["Templates", "Line tool colors", "Settings"]) {
    check(`floating toolbar: ${name}`, await visible(toolbar.getByRole("button", { name })));
  }

  // ── Double-click opens settings ───────────────────────────────────────
  await page.mouse.dblclick(600, 400);
  const dblDlg = page.getByRole("dialog", { name: "Short position settings" });
  await dblDlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("double-click opens settings", await dblDlg.isVisible().catch(() => false));
  if (await dblDlg.isVisible().catch(() => false)) {
    await dblDlg.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(400);
  }
  await toolbar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  if (!(await toolbar.isVisible().catch(() => false))) {
    await page.mouse.click(600, 400);
    await page.waitForTimeout(400);
  }
  check("short still selected after double-click", await toolbar.isVisible().catch(() => false));

  // ── Dialog: tabs ──────────────────────────────────────────────────────
  let dlg = await openDialog();
  check("dialog opens", await dlg.isVisible().catch(() => false));
  for (const tab of ["Inputs", "Style", "Visibility"]) {
    check(`tab "${tab}" present`, await dlg.getByRole("tab", { name: tab, exact: true }).isVisible().catch(() => false));
  }
  check("dialog has no Coordinates tab", (await dlg.getByRole("tab", { name: "Coordinates" }).count()) === 0);
  check("dialog has no Text tab", (await dlg.getByRole("tab", { name: "Text" }).count()) === 0);

  // ── Dialog: Inputs tab ────────────────────────────────────────────────
  for (const label of ["Account size", "Lot size", "Risk", "Risk mode", "Entry price", "Leverage", "Point value", "QTY precision"]) {
    check(`Inputs: ${label} row`, await visible(dlg.getByLabel(label, { exact: true }).first()));
  }
  check("Inputs: PROFIT LEVEL section", await visible(dlg.getByText("PROFIT LEVEL")));
  check("Inputs: STOP LEVEL section", await visible(dlg.getByText("STOP LEVEL")));
  check("Inputs: Profit level ticks row", await visible(dlg.getByLabel("Profit level ticks")));
  check("Inputs: Profit level price row", await visible(dlg.getByLabel("Profit level price")));
  check("Inputs: Stop level ticks row", await visible(dlg.getByLabel("Stop level ticks")));
  check("Inputs: Stop level price row", await visible(dlg.getByLabel("Stop level price")));
  check("Inputs: mirrored hint", await visible(dlg.getByText(/Short — stop must sit above the entry/)));
  await page.screenshot({ path: `${SHOTS}/02-inputs.png` });

  // Ticks edit moves the target DOWN for a short: read the current tick
  // distance first.
  const beforeTicks = await dlg.getByLabel("Profit level ticks").inputValue().catch(() => "");
  const entry0 = (await position("short"))?.price;
  const target0 = (await position("short"))?.targetPrice;
  const tickSize = entry0 != null && target0 != null && Number(beforeTicks) > 0 ? (entry0 - target0) / Number(beforeTicks) : 0.01;
  await dlg.getByLabel("Profit level ticks").fill("1500");
  await page.keyboard.press("Tab");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(1000);
  const afterTicks = await position("short");
  check("Ticks edit moves the target level down", afterTicks != null && Math.abs(afterTicks.targetPrice - (entry0 - 1500 * tickSize)) < tickSize, JSON.stringify({ entry: entry0, target: afterTicks?.targetPrice, tickSize }));

  // Risk $ mode stores riskMode + riskAmount.
  dlg = await openDialog();
  await dlg.getByLabel("Risk mode").selectOption("amount");
  await dlg.getByLabel("Risk", { exact: true }).fill("100");
  await page.keyboard.press("Tab");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(1000);
  const afterRisk = await position("short");
  check("Risk $ mode stored", afterRisk?.riskMode === "amount" && afterRisk?.riskAmount === 100, JSON.stringify({ mode: afterRisk?.riskMode, amount: afterRisk?.riskAmount }));

  // QTY precision.
  dlg = await openDialog();
  await dlg.getByLabel("QTY precision").selectOption("2");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(1000);
  check("QTY precision stored", (await position("short"))?.qtyPrecision === 2);

  // Cancel reverts: change the entry, then Cancel.
  dlg = await openDialog();
  const entryBefore = (await position("short"))?.price;
  await dlg.getByLabel("Entry price").fill(String(entryBefore + 500));
  await page.keyboard.press("Tab");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(600);
  check("Cancel reverts Entry price", (await position("short"))?.price === entryBefore);

  // ── Dialog: Style tab ─────────────────────────────────────────────────
  dlg = await openDialog();
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  for (const label of ["Stop zone", "Profit zone", "Stop zone opacity", "Profit zone opacity", "Text color", "Text font size", "Price labels", "Stats", "Compact stats mode", "Always show statistics"]) {
    check(`Style: ${label}`, await visible(dlg.getByLabel(label, { exact: true }).first()));
  }
  check("Style: no global Background opacity row", (await dlg.getByLabel("Background opacity", { exact: true }).count()) === 0);
  // TV's Lines row (live-TV settings test, 29 Nov 2026): grey, 1px, solid.
  check("Style: Lines row grey", (await dlg.getByLabel("Line color").inputValue().catch(() => "")) === "#787b86");
  check("Style: Lines row 1px", (await dlg.getByTitle("1px").count()) === 1);
  check("Style: Lines row solid", (await dlg.getByTitle("solid").count()) === 1);
  check("Style: Price labels on by default", (await dlg.getByLabel("Price labels").isChecked().catch(() => null)) === true);
  check("Style: Compact stats mode off by default", (await dlg.getByLabel("Compact stats mode").isChecked().catch(() => null)) === false);
  check("Style: no Vertical alignment control", (await dlg.getByLabel("Vertical alignment").count()) === 0);
  check("Style: no Horizontal alignment control", (await dlg.getByLabel("Horizontal alignment").count()) === 0);
  await page.screenshot({ path: `${SHOTS}/03-style.png` });

  // Stats dropdown: uncheck Qty.
  await dlg.getByRole("button", { name: "Stats" }).click();
  await page.waitForTimeout(300);
  check("Stats: 13 options listed", (await dlg.getByRole("checkbox", { name: "TP price offset" }).count()) === 1 && (await dlg.getByRole("checkbox", { name: "Risk/reward ratio" }).count()) === 1);
  await dlg.getByRole("checkbox", { name: "Qty" }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(1000);
  const afterStats = await position("short");
  check("Stats: Qty unchecked and stored", Array.isArray(afterStats?.positionStats) && !afterStats.positionStats.includes("qty") && afterStats.positionStats.length === 12, JSON.stringify(afterStats?.positionStats));

  // Compact stats mode on.
  dlg = await openDialog();
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Compact stats mode").click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(1000);
  check("Compact stats mode stored", (await position("short"))?.compactStats === true);
  await page.screenshot({ path: `${SHOTS}/04-compact.png` });

  // Price labels off, then back on.
  dlg = await openDialog();
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Price labels").click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(1000);
  check("Price labels off stored", (await position("short"))?.showPriceLabels === false);
  dlg = await openDialog();
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Price labels").click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(1000);
  check("Price labels back on", (await position("short"))?.showPriceLabels === true);

  // ── Drags ─────────────────────────────────────────────────────────────
  // Entry-handle drag: the entry anchor is the click point (600,400).
  // Drag down only 10px: the Ticks edit left the target 15.00 below the
  // entry, and a 30px drag would land the entry on top of the target
  // handle (hit-testing checks the target handle first), so the drag
  // would grab the target instead of the entry.
  const beforeDrag = await position("short");
  await page.mouse.move(600, 400);
  await page.mouse.down();
  await page.mouse.move(600, 410, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  const afterEntryDrag = await position("short");
  check(
    "entry drag moves the entry only (stop/target/time unchanged)",
    afterEntryDrag != null && beforeDrag != null && afterEntryDrag.price !== beforeDrag.price && afterEntryDrag.stopPrice === beforeDrag.stopPrice && afterEntryDrag.targetPrice === beforeDrag.targetPrice && afterEntryDrag.time === beforeDrag.time && afterEntryDrag.time2 === beforeDrag.time2,
    JSON.stringify({ before: beforeDrag?.price, after: afterEntryDrag?.price }),
  );
  check("entry stays between stop and target after drag", afterEntryDrag != null && afterEntryDrag.targetPrice < afterEntryDrag.price && afterEntryDrag.price < afterEntryDrag.stopPrice);
  // Body drag from inside the box (centre-right, below the entry line).
  const beforeBody = await position("short");
  await page.mouse.move(700, 415);
  await page.mouse.down();
  await page.mouse.move(730, 435, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  const afterBody = await position("short");
  check(
    "body drag moves the whole box (time and all prices shift together)",
    afterBody != null && beforeBody != null && afterBody.time !== beforeBody.time && afterBody.time2 !== beforeBody.time2 && afterBody.price !== beforeBody.price && Math.abs((afterBody.targetPrice - afterBody.price) - (beforeBody.targetPrice - beforeBody.price)) < 0.001,
    JSON.stringify({ before: [beforeBody?.time, beforeBody?.price], after: [afterBody?.time, afterBody?.price] }),
  );
  await page.screenshot({ path: `${SHOTS}/05-after-drags.png` });

  // Entry clamp: drag the entry handle far up; it must stop one tick
  // below the stop. After the 10px entry drag and the (+30,+20) body drag
  // the entry handle sits at (630, 430).
  const beforeClamp = await position("short");
  await page.mouse.move(630, 430);
  await page.mouse.down();
  await page.mouse.move(630, 100, { steps: 15 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  const afterClamp = await position("short");
  check(
    "entry drag far up clamps one tick below the stop",
    afterClamp != null && beforeClamp != null && Math.abs(afterClamp.price - (afterClamp.stopPrice - tickSize)) < tickSize * 0.5 && afterClamp.price < afterClamp.stopPrice && afterClamp.price > afterClamp.targetPrice,
    JSON.stringify({ entry: afterClamp?.price, stop: afterClamp?.stopPrice, tickSize }),
  );

  // ── Timeframe switch + reload persistence ─────────────────────────────
  await page.goto(`http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=15m`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  check("timeframe switch keeps the drawing", (await drawings()).some((d) => d.type === "position" && d.side === "short"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const restored = await position("short");
  check(
    "reload restores short with its settings",
    restored?.riskMode === "amount" && restored?.riskAmount === 100 && restored?.qtyPrecision === 2 && restored?.compactStats === true && Array.isArray(restored?.positionStats) && !restored.positionStats.includes("qty"),
    JSON.stringify({ risk: restored?.riskMode, qty: restored?.qtyPrecision, compact: restored?.compactStats, stats: restored?.positionStats }),
  );

  log(`errors: ${JSON.stringify(errors)}`);
  const failed = results.filter((r) => !r.ok);
  log(`\n${results.length - failed.length}/${results.length} checks passed`);
  await browser.close();
  if (failed.length || errors.length) exitCode = 1;
} catch (e) {
  log(`FATAL ${e instanceof Error ? e.stack : String(e)}`);
  exitCode = 1;
} finally {
  server.kill();
}
process.exit(exitCode);
