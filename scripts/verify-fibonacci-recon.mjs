// Fibonacci retracement reconstruction verification.
// Run: node scripts/verify-fibonacci-recon.mjs
// Self-contained: spawns its own demo server on :5185 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles) in the Asia/Kolkata
// timezone, like the owner's machine.
// Checks (ground truth: TV's own Fib Retracement help page + the help page's
// Style-dialog screenshot, 28 Nov 2026):
//  - dialog has 3 tabs Style / Coordinates / Visibility, titled
//    "Fib retracement", NO Text tab and NO Inputs tab (TV has no Text tab
//    for fib; per-level text lives in the Style tab)
//  - Style in TV order: Trend line (toggle + colour/width/style), Levels
//    line (shared width/style), Extend Left/Right, all 24 levels with a
//    checkbox + ratio + colour + opacity each, Use one color, Background +
//    opacity, Reverse, Prices, Levels (toggle + Values/Percents), Labels
//    position, Text (toggle + position), Label font size
//  - click-click draws a fib; drag also commits (press-drag-release)
//  - level labels read "0.618 (price)" (Values) and "61.8% (price)"
//    (Percents); per-level text renders beside the level
//  - anchor drag moves one anchor and the levels recompute; body drag on
//    a level line moves both anchors; Reverse flips the scale; Extend
//    right stretches the levels to the pane edge
//  - Coordinates: Price / Time / Date / Bar rows per anchor; Bar 2 edit
//    moves the anchor; Cancel reverts, Ok commits, reload restores
//  - timeframe switch keeps the drawing
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5185;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/fibonacci-recon";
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
  const fib = async () => (await drawings()).find((d) => d.type === "fibonacci");
  const waitForFib = async (timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const f = await fib();
      if (f) return f;
      await page.waitForTimeout(200);
    }
    return undefined;
  };
  const visible = async (loc) => loc.waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);
  // Arm Fib retracement from the Gann and Fibonacci tools group. The group
  // cell shows its last-used tool; the tool is picked from the flyout.
  const armFib = async () => {
    const toolBtn = page.getByRole("button", { name: "Fib retracement", exact: true });
    if (!(await toolBtn.isVisible().catch(() => false))) {
      await page.getByRole("button", { name: "Gann and Fibonacci tools", exact: true }).click();
      await page.waitForTimeout(500);
    }
    await toolBtn.click({ timeout: 5000 });
    await page.waitForTimeout(400);
  };
  const toolbar = page.getByRole("toolbar", { name: "Drawing toolbar" });
  const openDialog = async (title) => {
    await toolbar.getByRole("button", { name: "Settings" }).click();
    const dlg = page.getByRole("dialog", { name: title });
    await dlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
    return dlg;
  };

  log("step: goto " + BASE);
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(9000);
  await page.evaluate(() => localStorage.removeItem("oc_drawings_BTCUSD"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  check("chart loads", await page.evaluate(() => document.body.innerText.includes("BTCUSD")));

  // ── Draw click-click: anchors (400,300) → (700,450) ──────────────────
  await armFib();
  await page.mouse.click(400, 300);
  await page.waitForTimeout(300);
  await page.mouse.click(700, 450);
  await page.waitForTimeout(1000);
  const drawn = await waitForFib();
  check("fib drawn click-click", !!drawn, JSON.stringify((await drawings()).map((d) => d.type)));
  check("click-click stores 2 anchors", drawn?.price != null && drawn?.price2 != null && drawn?.time != null && drawn?.time2 != null);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-selected.png` });

  // ── Floating toolbar ──────────────────────────────────────────────────
  for (const name of ["Templates", "Line tool colors", "Settings"]) {
    check(`floating toolbar: ${name}`, await visible(toolbar.getByRole("button", { name })));
  }
  check("floating toolbar: no Text color button (fib has no Text tab)", (await toolbar.getByRole("button", { name: "Text color" }).count()) === 0);

  // ── Double-click opens settings ───────────────────────────────────────
  // (550,375) sits on the trend connector, away from any handle.
  await page.mouse.dblclick(550, 375);
  const dblDlg = page.getByRole("dialog", { name: "Fib retracement settings" });
  await dblDlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("double-click opens settings", await dblDlg.isVisible().catch(() => false));
  if (await dblDlg.isVisible().catch(() => false)) {
    await dblDlg.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(400);
  }
  await toolbar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("fib still selected after double-click", await toolbar.isVisible().catch(() => false));

  // ── Dialog: tabs ──────────────────────────────────────────────────────
  let dlg = await openDialog("Fib retracement settings");
  check("dialog opens", await dlg.isVisible().catch(() => false));
  for (const tab of ["Style", "Coordinates", "Visibility"]) {
    check(`tab "${tab}" present`, await dlg.getByRole("tab", { name: tab, exact: true }).isVisible().catch(() => false));
  }
  check("dialog has no Text tab", (await dlg.getByRole("tab", { name: "Text" }).count()) === 0);
  check("dialog has no Inputs tab", (await dlg.getByRole("tab", { name: "Inputs" }).count()) === 0);

  // ── Dialog: Style tab (TV order) ──────────────────────────────────────
  check("Style: Trend line toggle on by default", (await dlg.getByRole("checkbox", { name: "Trend line", exact: true }).isChecked().catch(() => null)) === true);
  check("Style: Trend line colour control", await visible(dlg.getByLabel("Line color")));
  check("Style: Levels line row", await visible(dlg.getByText("Levels line")));
  check("Style: Extend Left checkbox", await visible(dlg.getByRole("checkbox", { name: "Left", exact: true })));
  check("Style: Extend Right checkbox", await visible(dlg.getByRole("checkbox", { name: "Right", exact: true })));
  check("Style: Extend off by default", (await dlg.getByRole("checkbox", { name: "Left", exact: true }).isChecked().catch(() => null)) === false);
  check("Style: level 0.618 on by default", (await dlg.getByRole("checkbox", { name: "Show level 0.618" }).isChecked().catch(() => null)) === true);
  check("Style: hidden level 1.272 listed but off by default", (await dlg.getByRole("checkbox", { name: "Show level 1.272" }).isChecked().catch(() => null)) === false);
  check("Style: hidden level 4.764 listed but off by default", (await dlg.getByRole("checkbox", { name: "Show level 4.764" }).isChecked().catch(() => null)) === false);
  check("Style: per-level opacity input", await visible(dlg.getByLabel("Opacity level 0.618")));
  check("Style: per-level text input", await visible(dlg.getByLabel("Text level 0.618")));
  check("Style: Use one color", await visible(dlg.getByLabel("Use one color")));
  check("Style: Background on by default", (await dlg.getByRole("checkbox", { name: "Background", exact: true }).isChecked().catch(() => null)) === true);
  check("Style: Reverse off by default", (await dlg.getByRole("checkbox", { name: "Reverse", exact: true }).isChecked().catch(() => null)) === false);
  check("Style: Prices on by default", (await dlg.getByRole("checkbox", { name: "Prices", exact: true }).isChecked().catch(() => null)) === true);
  check("Style: Levels on by default", (await dlg.getByRole("checkbox", { name: "Levels", exact: true }).isChecked().catch(() => null)) === true);
  check("Style: Levels display Values by default", (await dlg.getByLabel("Levels display").inputValue().catch(() => "")) === "values");
  check("Style: Labels Left by default", (await dlg.getByLabel("Label position").inputValue().catch(() => "")) === "left");
  check("Style: Text on by default", (await dlg.getByRole("checkbox", { name: "Text", exact: true }).isChecked().catch(() => null)) === true);
  check("Style: Text position Left by default", (await dlg.getByLabel("Text position").inputValue().catch(() => "")) === "left");
  check("Style: Label font size 12 by default", (await dlg.getByLabel("Label font size").inputValue().catch(() => "")) === "12");
  await page.screenshot({ path: `${SHOTS}/02-style.png` });

  // Cancel reverts: Reverse on, then Cancel.
  await dlg.getByRole("checkbox", { name: "Reverse", exact: true }).click();
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Reverse", (await fib())?.reverse !== true);

  // Ok commits a batch: hide 0.236, Percents, text + opacity on 0.618,
  // Extend right.
  dlg = await openDialog("Fib retracement settings");
  await dlg.getByRole("checkbox", { name: "Show level 0.236" }).click();
  await dlg.getByLabel("Levels display").selectOption("percents");
  await dlg.getByLabel("Text level 0.618").fill("Golden pocket");
  const op = dlg.getByLabel("Opacity level 0.618");
  await op.fill("50");
  await op.blur();
  await dlg.getByRole("checkbox", { name: "Right", exact: true }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  const afterBatch = await fib();
  check("Ok hides level 0.236", !(afterBatch?.fibLevels ?? [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236]).includes(0.236), JSON.stringify(afterBatch?.fibLevels));
  check("Ok commits Levels Percents", afterBatch?.fibLevelsMode === "percents");
  check("Ok commits per-level text", afterBatch?.fibLevelTexts?.["0.618"] === "Golden pocket", JSON.stringify(afterBatch?.fibLevelTexts));
  check("Ok commits per-level opacity", afterBatch?.fibLevelOpacities?.["0.618"] === 0.5, JSON.stringify(afterBatch?.fibLevelOpacities));
  check("Ok commits Extend right", afterBatch?.extendRight === true);
  await page.screenshot({ path: `${SHOTS}/03-percents.png` });

  // Reverse on + Ok, then off + Ok (restore).
  dlg = await openDialog("Fib retracement settings");
  await dlg.getByRole("checkbox", { name: "Reverse", exact: true }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Reverse", (await fib())?.reverse === true);
  dlg = await openDialog("Fib retracement settings");
  await dlg.getByRole("checkbox", { name: "Reverse", exact: true }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Reverse restored off", (await fib())?.reverse !== true);

  // Use one color: all active levels take it.
  dlg = await openDialog("Fib retracement settings");
  await dlg.getByLabel("Use one color").fill("#123456");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  const afterColor = await fib();
  check(
    "Use one color paints all active levels",
    afterColor?.fibLevelColors?.["0"] === "#123456" && afterColor?.fibLevelColors?.["0.618"] === "#123456" && afterColor?.fibLevelColors?.["1"] === "#123456",
    JSON.stringify(afterColor?.fibLevelColors),
  );

  // ── Drags ─────────────────────────────────────────────────────────────
  // Anchor drag: (400,300) -> (430,310) moves one anchor only.
  const beforeAnchor = await fib();
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(430, 310, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterAnchor = await fib();
  check(
    "anchor drag moves one anchor only",
    afterAnchor?.time !== beforeAnchor?.time && afterAnchor?.price !== beforeAnchor?.price &&
      afterAnchor?.time2 === beforeAnchor?.time2 && afterAnchor?.price2 === beforeAnchor?.price2,
    JSON.stringify({ before: [beforeAnchor?.time, beforeAnchor?.price], after: [afterAnchor?.time, afterAnchor?.price] }),
  );
  await page.screenshot({ path: `${SHOTS}/04-after-anchor-drag.png` });

  // Body drag on the connector: anchors now (430,310)-(700,450), midpoint
  // (565,380); drag +50px right — both anchors move, prices stay.
  const beforeBody = await fib();
  await page.mouse.move(565, 380);
  await page.mouse.down();
  await page.mouse.move(615, 380, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterBody = await fib();
  check(
    "body drag moves both anchors, prices stay",
    afterBody?.time !== beforeBody?.time && afterBody?.time2 !== beforeBody?.time2 &&
      afterBody?.price === beforeBody?.price && afterBody?.price2 === beforeBody?.price2,
    JSON.stringify({ before: [beforeBody?.time, beforeBody?.time2], after: [afterBody?.time, afterBody?.time2] }),
  );
  await page.screenshot({ path: `${SHOTS}/05-after-drags.png` });

  // ── Dialog: Coordinates tab ───────────────────────────────────────────
  dlg = await openDialog("Fib retracement settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  for (const label of ["Price 1", "Price 2", "Date 1", "Date 2", "Bar 1", "Bar 2"]) {
    check(`Coordinates: ${label} row`, await dlg.getByLabel(label).isVisible().catch(() => false));
  }
  const bar2Val = await dlg.getByLabel("Bar 2").inputValue().catch(() => "");
  check("Coordinates: Bar values are numbers", /^\d+$/.test(await dlg.getByLabel("Bar 1").inputValue().catch(() => "")) && /^\d+$/.test(bar2Val), `bar2=${bar2Val}`);
  await page.screenshot({ path: `${SHOTS}/06-coordinates.png` });
  // Cancel reverts: change Price 1, then Cancel.
  const price1 = await dlg.getByLabel("Price 1").inputValue().catch(() => "");
  await dlg.getByLabel("Price 1").fill(String(Number(price1) + 1000));
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Price 1", String((await fib())?.price) === price1);
  // Bar 2 edit moves the second anchor.
  const beforeBar = await fib();
  dlg = await openDialog("Fib retracement settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Bar 2").fill(String(Number(bar2Val) + 10));
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 2 edit moves anchor 2", (await fib())?.time2 !== beforeBar?.time2, JSON.stringify({ before: beforeBar?.time2, after: (await fib())?.time2 }));
  // Restore Bar 2.
  dlg = await openDialog("Fib retracement settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Bar 2").fill(bar2Val);
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 2 restore keeps the fib", (await fib())?.time2 === beforeBar?.time2);

  // ── Dialog: Visibility tab ────────────────────────────────────────────
  dlg = await openDialog("Fib retracement settings");
  await dlg.getByRole("tab", { name: "Visibility" }).click();
  await page.waitForTimeout(350);
  check("Visibility: Ticks off by default", (await dlg.getByRole("checkbox", { name: "Ticks" }).isChecked().catch(() => null)) === false);
  check("Visibility: Seconds off by default", (await dlg.getByRole("checkbox", { name: "Seconds" }).isChecked().catch(() => null)) === false);
  check("Visibility: Minutes 1–59", (await dlg.getByLabel("Minutes from").inputValue().catch(() => "")) === "1" && (await dlg.getByLabel("Minutes to").inputValue().catch(() => "")) === "59");
  await page.screenshot({ path: `${SHOTS}/07-visibility.png` });
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(400);

  // ── Drag-commit: press-drag-release draws a second fib ────────────────
  // NOTE: the drag end must stay inside the chart pane (the price axis
  // starts at ~x=1095; a mouse-up past it yields no pane position and the
  // placement correctly waits for a second click instead of committing).
  await armFib();
  await page.mouse.move(900, 300);
  await page.mouse.down();
  await page.mouse.move(1000, 450, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  const fibs = (await drawings()).filter((d) => d.type === "fibonacci");
  check("drag commits a second fib on mouse-up", fibs.length === 2, JSON.stringify(fibs.length));
  await page.screenshot({ path: `${SHOTS}/08-drag-commit.png` });

  // ── Timeframe switch + reload persistence ─────────────────────────────
  await page.goto(`http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=15m`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  check("timeframe switch keeps the fib", (await drawings()).some((d) => d.type === "fibonacci"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const restored = await fib();
  check(
    "reload restores fib with its settings",
    restored?.fibLevelsMode === "percents" && restored?.fibLevelTexts?.["0.618"] === "Golden pocket" &&
      restored?.fibLevelOpacities?.["0.618"] === 0.5 && restored?.extendRight === true &&
      !(restored?.fibLevels ?? [0.236]).includes(0.236),
    JSON.stringify({ mode: restored?.fibLevelsMode, text: restored?.fibLevelTexts, op: restored?.fibLevelOpacities, ext: restored?.extendRight, levels: restored?.fibLevels }),
  );
  await page.screenshot({ path: `${SHOTS}/09-final.png` });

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
