// Curve reconstruction verification.
// Run: node scripts/verify-curve-recon.mjs
// Self-contained: spawns its own demo server on :5184 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles) in the Asia/Kolkata
// timezone, like the owner's machine.
// Checks:
//  - dialog has 3 tabs Style / Coordinates / Visibility, titled "Curve",
//    NO Text tab (TV's Curve help page has no Text tab)
//  - Style (TV order): Left end / Right end (Normal/Arrow), Extend
//    Left/Right, Background + Fill colour/opacity, Reset control point
//  - floating toolbar: Templates, Line tool colors, Line tool background
//    color, Settings — and NO Text color button
//  - click-click draws a curve with 2 anchors + 1 stored control point;
//    drag also commits, with the drag end as point 2 + stored control point
//  - control-point drag bends the curve without moving the anchors;
//    anchor drag moves one anchor; body drag moves the whole curve
//  - Background on fills under the arc; Extend left stretches the arc to
//    the pane's left edge; arrow ends draw arrowheads at the anchors
//  - Coordinates: Price / Time / Date / Bar rows for anchors AND control
//    points (Price 1/2/3); Bar 3 edit moves the control point; Cancel
//    reverts, Ok commits, reload restores
//  - double curve briefly: title "Double curve", 2 control handles,
//    Price 4 row; timeframe switch keeps the drawings
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5184;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/curve-recon";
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
  const curve = async () => (await drawings()).find((d) => d.type === "curve");
  const dcurve = async () => (await drawings()).find((d) => d.type === "doublecurve");
  const waitForCurve = async (timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const c = await curve();
      if (c) return c;
      await page.waitForTimeout(200);
    }
    return undefined;
  };
  const visible = async (loc) => loc.waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);
  // Arm a tool from the Geometric shapes group flyout. The group cell shows
  // its last-used tool; the tool is picked from the chevron flyout.
  const armTool = async (name) => {
    const toolBtn = page.getByRole("button", { name, exact: true });
    if (!(await toolBtn.isVisible().catch(() => false))) {
      await page.getByRole("button", { name: "Geometric shapes", exact: true }).click();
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

  // ── Arm the curve and draw click-click ───────────────────────────────
  // Anchors (400,300) and (700,450); the default control point lands at
  // the chord midpoint pushed sideways: (527.5, 420).
  await armTool("Curve");
  await page.mouse.click(400, 300);
  await page.waitForTimeout(300);
  await page.mouse.click(700, 450);
  await page.waitForTimeout(1000);
  const drawn = await waitForCurve();
  check("curve drawn click-click", !!drawn, JSON.stringify((await drawings()).map((d) => d.type)));
  check("click-click stores 2 anchors + 1 control point", drawn?.points?.length === 2 && drawn?.controlPoints?.length === 1, JSON.stringify({ pts: drawn?.points?.length, cp: drawn?.controlPoints?.length }));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-selected.png` });

  // ── Floating toolbar ──────────────────────────────────────────────────
  for (const name of ["Templates", "Line tool colors", "Line tool background color", "Settings"]) {
    check(`floating toolbar: ${name}`, await visible(toolbar.getByRole("button", { name })));
  }
  check("floating toolbar: no Text color button (curve has no Text tab)", (await toolbar.getByRole("button", { name: "Text color" }).count()) === 0);

  // ── Double-click opens settings ───────────────────────────────────────
  // (459,371) sits on the first quad of the arc, away from any handle.
  await page.mouse.dblclick(459, 371);
  const dblDlg = page.getByRole("dialog", { name: "Curve settings" });
  await dblDlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("double-click opens settings", await dblDlg.isVisible().catch(() => false));
  if (await dblDlg.isVisible().catch(() => false)) {
    await dblDlg.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(400);
  }
  await toolbar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("curve still selected after double-click", await toolbar.isVisible().catch(() => false));

  // ── Dialog: tabs ──────────────────────────────────────────────────────
  let dlg = await openDialog("Curve settings");
  check("dialog opens", await dlg.isVisible().catch(() => false));
  for (const tab of ["Style", "Coordinates", "Visibility"]) {
    check(`tab "${tab}" present`, await dlg.getByRole("tab", { name: tab, exact: true }).isVisible().catch(() => false));
  }
  check("dialog has no Text tab", (await dlg.getByRole("tab", { name: "Text" }).count()) === 0);
  check("dialog has no Inputs tab", (await dlg.getByRole("tab", { name: "Inputs" }).count()) === 0);

  // ── Dialog: Style tab ─────────────────────────────────────────────────
  check("Style: Left end Normal by default", (await dlg.getByLabel("Left end").inputValue().catch(() => "")) === "normal");
  check("Style: Right end Normal by default", (await dlg.getByLabel("Right end").inputValue().catch(() => "")) === "normal");
  check("Style: Extend Left checkbox", await visible(dlg.getByRole("checkbox", { name: "Left" })));
  check("Style: Extend Right checkbox", await visible(dlg.getByRole("checkbox", { name: "Right" })));
  check("Style: Extend off by default", (await dlg.getByRole("checkbox", { name: "Left" }).isChecked().catch(() => null)) === false);
  check("Style: Background toggle", await visible(dlg.getByRole("checkbox", { name: "Background" })));
  check("Style: Background off by default", (await dlg.getByRole("checkbox", { name: "Background" }).isChecked().catch(() => null)) === false);
  check("Style: Fill color disabled while Background off", await dlg.getByLabel("Fill color").isDisabled().catch(() => false));
  check("Style: Fill opacity", await visible(dlg.getByLabel("Fill opacity")));
  check("Style: Reset control point button", await visible(dlg.getByRole("button", { name: "Reset control point" })));
  await page.screenshot({ path: `${SHOTS}/02-style.png` });

  // Cancel reverts: Left end Arrow, then Cancel.
  await dlg.getByLabel("Left end").selectOption("arrow");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Left end Arrow", (await curve())?.arrowStart !== true);

  // Left end Arrow + Ok.
  dlg = await openDialog("Curve settings");
  await dlg.getByLabel("Left end").selectOption("arrow");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Left end Arrow", (await curve())?.arrowStart === true);
  await page.screenshot({ path: `${SHOTS}/03-arrows.png` });

  // ── Drags ─────────────────────────────────────────────────────────────
  // Control-point drag: the square handle sits at (528,420) on the arc.
  // Drag it 50px down; the anchors must not move.
  const beforeCtrl = await curve();
  await page.mouse.move(528, 420);
  await page.mouse.down();
  await page.mouse.move(528, 470, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterCtrl = await curve();
  check(
    "control-point drag bends the curve, anchors stay",
    afterCtrl?.controlPoints?.[0]?.price !== beforeCtrl?.controlPoints?.[0]?.price &&
      afterCtrl?.time === beforeCtrl?.time && afterCtrl?.time2 === beforeCtrl?.time2 &&
      afterCtrl?.price === beforeCtrl?.price && afterCtrl?.price2 === beforeCtrl?.price2,
    JSON.stringify({ beforeCp: beforeCtrl?.controlPoints?.[0], afterCp: afterCtrl?.controlPoints?.[0] }),
  );
  await page.screenshot({ path: `${SHOTS}/04-control-drag.png` });

  // Anchor drag: (400,300) -> (430,310) moves one anchor only.
  const beforeAnchor = await curve();
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(430, 310, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterAnchor = await curve();
  check(
    "anchor drag moves one anchor only",
    afterAnchor?.time !== beforeAnchor?.time && afterAnchor?.price !== beforeAnchor?.price &&
      afterAnchor?.time2 === beforeAnchor?.time2 && afterAnchor?.price2 === beforeAnchor?.price2 &&
      afterAnchor?.controlPoints?.[0]?.time === beforeAnchor?.controlPoints?.[0]?.time,
    JSON.stringify({ before: [beforeAnchor?.time, beforeAnchor?.price], after: [afterAnchor?.time, afterAnchor?.price] }),
  );

  // Body drag: the arc now runs a=(430,310), b=(700,450), c=(528,470);
  // its first quad passes through (470,413). Drag +50px right.
  const beforeBody = await curve();
  await page.mouse.move(470, 413);
  await page.mouse.down();
  await page.mouse.move(520, 413, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterBody = await curve();
  check(
    "body drag moves anchors and control point together",
    afterBody?.time !== beforeBody?.time && afterBody?.time2 !== beforeBody?.time2 &&
      afterBody?.controlPoints?.[0]?.time !== beforeBody?.controlPoints?.[0]?.time &&
      afterBody?.price === beforeBody?.price && afterBody?.price2 === beforeBody?.price2,
    JSON.stringify({ before: [beforeBody?.time, beforeBody?.time2], after: [afterBody?.time, afterBody?.time2] }),
  );
  await page.screenshot({ path: `${SHOTS}/05-after-drags.png` });

  // ── Background on + Ok ────────────────────────────────────────────────
  dlg = await openDialog("Curve settings");
  await dlg.getByRole("checkbox", { name: "Background" }).click();
  check("Style: Fill color enabled once Background on", await dlg.getByLabel("Fill color").isEnabled().catch(() => false));
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Background on", (await curve())?.showBackground === true);
  await page.screenshot({ path: `${SHOTS}/06-background.png` });

  // ── Extend left + Ok ──────────────────────────────────────────────────
  dlg = await openDialog("Curve settings");
  await dlg.getByRole("checkbox", { name: "Left", exact: true }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Extend left", (await curve())?.extendLeft === true);
  await page.screenshot({ path: `${SHOTS}/07-extend-left.png` });

  // ── Dialog: Coordinates tab ───────────────────────────────────────────
  dlg = await openDialog("Curve settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  for (const label of ["Price 1", "Price 2", "Price 3", "Date 1", "Date 2", "Date 3", "Bar 1", "Bar 2", "Bar 3"]) {
    check(`Coordinates: ${label} row`, await dlg.getByLabel(label).isVisible().catch(() => false));
  }
  const bar1Val = await dlg.getByLabel("Bar 1").inputValue().catch(() => "");
  const bar2Val = await dlg.getByLabel("Bar 2").inputValue().catch(() => "");
  const bar3Val = await dlg.getByLabel("Bar 3").inputValue().catch(() => "");
  check("Coordinates: Bar values are numbers", /^\d+$/.test(bar1Val) && /^\d+$/.test(bar2Val) && /^\d+$/.test(bar3Val), `bar1=${bar1Val} bar2=${bar2Val} bar3=${bar3Val}`);
  await page.screenshot({ path: `${SHOTS}/08-coordinates.png` });
  // Cancel reverts: change Price 1, then Cancel.
  const price1 = await dlg.getByLabel("Price 1").inputValue().catch(() => "");
  await dlg.getByLabel("Price 1").fill(String(Number(price1) + 1000));
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Price 1", String((await curve())?.price) === price1);
  // Bar 3 edit moves the control point.
  const beforeBar = await curve();
  dlg = await openDialog("Curve settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Bar 3").fill(String(Number(bar3Val) + 10));
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 3 edit moves the control point", (await curve())?.controlPoints?.[0]?.time !== beforeBar?.controlPoints?.[0]?.time, JSON.stringify({ before: beforeBar?.controlPoints?.[0]?.time, after: (await curve())?.controlPoints?.[0]?.time }));
  // Restore Bar 3.
  dlg = await openDialog("Curve settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Bar 3").fill(bar3Val);
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 3 restore keeps the curve", (await curve())?.controlPoints?.[0]?.time === beforeBar?.controlPoints?.[0]?.time);

  // ── Dialog: Visibility tab ────────────────────────────────────────────
  dlg = await openDialog("Curve settings");
  await dlg.getByRole("tab", { name: "Visibility" }).click();
  await page.waitForTimeout(350);
  check("Visibility: Ticks off by default", (await dlg.getByRole("checkbox", { name: "Ticks" }).isChecked().catch(() => null)) === false);
  check("Visibility: Seconds off by default", (await dlg.getByRole("checkbox", { name: "Seconds" }).isChecked().catch(() => null)) === false);
  check("Visibility: Minutes 1–59", (await dlg.getByLabel("Minutes from").inputValue().catch(() => "")) === "1" && (await dlg.getByLabel("Minutes to").inputValue().catch(() => "")) === "59");
  await page.screenshot({ path: `${SHOTS}/09-visibility.png` });
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(400);

  // ── Reset control point ───────────────────────────────────────────────
  dlg = await openDialog("Curve settings");
  await dlg.getByRole("button", { name: "Reset control point" }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Reset control point clears the stored bend", (await curve())?.controlPoints === undefined, JSON.stringify((await curve())?.controlPoints));

  // ── Drag-commit: press-drag-release draws a second curve ──────────────
  // NOTE: the drag end must stay inside the chart pane (the price axis
  // starts at ~x=1095; a mouse-up past it yields no pane position and the
  // placement correctly waits for a second click instead of committing).
  await armTool("Curve");
  await page.mouse.move(900, 300);
  await page.mouse.down();
  await page.mouse.move(1000, 450, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  const curves = (await drawings()).filter((d) => d.type === "curve");
  check("drag commits a second curve on mouse-up", curves.length === 2, JSON.stringify(curves.map((d) => d.points?.length)));
  check("drag-committed curve stores its control point", curves[1]?.controlPoints?.length === 1, JSON.stringify(curves[1]?.controlPoints?.length));
  await page.screenshot({ path: `${SHOTS}/10-drag-commit.png` });

  // ── Double curve ──────────────────────────────────────────────────────
  await armTool("Double curve");
  await page.mouse.click(400, 600);
  await page.waitForTimeout(300);
  await page.mouse.click(700, 750);
  await page.waitForTimeout(1000);
  const dc = await dcurve();
  check("double curve drawn with 2 control points", !!dc && dc.controlPoints?.length === 2, JSON.stringify(dc?.controlPoints?.length));
  const dcDlg = await openDialog("Double curve settings");
  check("double curve dialog titled Double curve", await dcDlg.isVisible().catch(() => false));
  check("double curve dialog has no Text tab", (await dcDlg.getByRole("tab", { name: "Text" }).count()) === 0);
  await dcDlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  check("double curve Coordinates has Price 4 row", await dcDlg.getByLabel("Price 4").isVisible().catch(() => false));
  await page.screenshot({ path: `${SHOTS}/11-doublecurve.png` });
  await dcDlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(400);

  // ── Timeframe switch + reload persistence ─────────────────────────────
  await page.goto(`http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=15m`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  check("timeframe switch keeps the drawings", (await drawings()).some((d) => d.type === "curve") && (await drawings()).some((d) => d.type === "doublecurve"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const restored = await curve();
  check(
    "reload restores curve with its settings",
    restored?.arrowStart === true && restored?.showBackground === true && restored?.extendLeft === true,
    JSON.stringify({ arrow: restored?.arrowStart, bg: restored?.showBackground, ext: restored?.extendLeft }),
  );
  await page.screenshot({ path: `${SHOTS}/12-final.png` });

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
