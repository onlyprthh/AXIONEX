// Path reconstruction verification.
// Run: node scripts/verify-path-recon.mjs
// Self-contained: spawns its own demo server on :5186 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles) in the Asia/Kolkata
// timezone, like the owner's machine.
// Checks:
//  - dialog has 3 tabs Style / Coordinates / Visibility, titled "Path",
//    NO Text tab (TV has no Text tab for Path; TEXT_TOOLS excludes it)
//  - Style (TV order): Line colour/width/style, Left end (Normal/Arrow),
//    Right end (Normal/Arrow, Arrow by default)
//  - floating toolbar: Templates, Line tool colors, Settings — and NO Text
//    color button, NO background button
//  - click-click-click-double-click draws a 3-point path ending in an
//    arrow; Esc finishes a second path; a single click does not commit
//  - vertex drag moves one point only; body drag moves all points together
//  - Coordinates: Price / Time / Date / Bar rows for every pivot point
//    (Point 1/2/3); Bar edit moves the point; Cancel reverts, Ok commits,
//    reload restores
//  - timeframe switch keeps the drawings
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5186;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/path-recon";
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
  const path = async () => (await drawings()).find((d) => d.type === "path");
  const waitForPath = async (timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const p = await path();
      if (p) return p;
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

  // ── Arm the path and draw click-click-click-double-click ──────────────
  // Points (400,300), (600,250), (700,400); the double-click's second click
  // adds a duplicate final point, dropped on finish — 3 points stored.
  await armTool("Path");
  await page.mouse.click(400, 300);
  await page.waitForTimeout(300);
  await page.mouse.click(600, 250);
  await page.waitForTimeout(300);
  check("single clicks do not commit", (await path()) === undefined);
  await page.mouse.click(700, 400);
  await page.waitForTimeout(300);
  check("three clicks still do not commit", (await path()) === undefined);
  await page.mouse.dblclick(700, 400);
  const drawn = await waitForPath();
  check("path drawn click-click-click-double-click", !!drawn, JSON.stringify((await drawings()).map((d) => d.type)));
  check("path stores 3 pivot points", drawn?.points?.length === 3, JSON.stringify(drawn?.points?.length));
  check("path ends in an arrow by default", drawn?.arrowEnd === true, JSON.stringify({ arrowEnd: drawn?.arrowEnd, arrowStart: drawn?.arrowStart }));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-selected.png` });

  // ── Floating toolbar ──────────────────────────────────────────────────
  for (const name of ["Templates", "Line tool colors", "Settings"]) {
    check(`floating toolbar: ${name}`, await visible(toolbar.getByRole("button", { name })));
  }
  check("floating toolbar: no Text color button (path has no Text tab)", (await toolbar.getByRole("button", { name: "Text color" }).count()) === 0);
  check("floating toolbar: no background button (path has no fill)", (await toolbar.getByRole("button", { name: "Line tool background color" }).count()) === 0);

  // ── Double-click opens settings ───────────────────────────────────────
  // (500,275) sits on the first segment, away from any handle.
  await page.mouse.dblclick(500, 275);
  const dblDlg = page.getByRole("dialog", { name: "Path settings" });
  await dblDlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("double-click opens settings", await dblDlg.isVisible().catch(() => false));
  if (await dblDlg.isVisible().catch(() => false)) {
    await dblDlg.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(400);
  }
  await toolbar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("path still selected after double-click", await toolbar.isVisible().catch(() => false));

  // ── Dialog: tabs ──────────────────────────────────────────────────────
  let dlg = await openDialog("Path settings");
  check("dialog opens", await dlg.isVisible().catch(() => false));
  for (const tab of ["Style", "Coordinates", "Visibility"]) {
    check(`tab "${tab}" present`, await dlg.getByRole("tab", { name: tab, exact: true }).isVisible().catch(() => false));
  }
  check("dialog has no Text tab", (await dlg.getByRole("tab", { name: "Text" }).count()) === 0);
  check("dialog has no Inputs tab", (await dlg.getByRole("tab", { name: "Inputs" }).count()) === 0);

  // ── Dialog: Style tab ─────────────────────────────────────────────────
  check("Style: Left end Normal by default", (await dlg.getByLabel("Left end").inputValue().catch(() => "")) === "normal");
  check("Style: Right end Arrow by default", (await dlg.getByLabel("Right end").inputValue().catch(() => "")) === "arrow");
  check("Style: Line color row", await visible(dlg.getByLabel("Line color")));
  check("Style: Width row", await dlg.locator('button[title="2px"]').isVisible().catch(() => false));
  await page.screenshot({ path: `${SHOTS}/02-style.png` });

  // Cancel reverts: Left end Arrow, then Cancel.
  await dlg.getByLabel("Left end").selectOption("arrow");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Left end Arrow", (await path())?.arrowStart !== true);

  // Left end Arrow + Right end Normal + Ok.
  dlg = await openDialog("Path settings");
  await dlg.getByLabel("Left end").selectOption("arrow");
  await dlg.getByLabel("Right end").selectOption("normal");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Left end Arrow", (await path())?.arrowStart === true);
  check("Ok commits Right end Normal", (await path())?.arrowEnd === false);
  await page.screenshot({ path: `${SHOTS}/03-arrows.png` });

  // Restore Right end Arrow for the reload check.
  dlg = await openDialog("Path settings");
  await dlg.getByLabel("Right end").selectOption("arrow");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Right end Arrow restored", (await path())?.arrowEnd === true);

  // ── Drags ─────────────────────────────────────────────────────────────
  // Vertex drag: the middle vertex sits at (600,250). Drag it 50px down;
  // the other two points must not move.
  const beforeVertex = await path();
  await page.mouse.move(600, 250);
  await page.mouse.down();
  await page.mouse.move(600, 300, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterVertex = await path();
  check(
    "vertex drag moves one point only",
    afterVertex?.points?.[1]?.price !== beforeVertex?.points?.[1]?.price &&
      afterVertex?.points?.[0]?.time === beforeVertex?.points?.[0]?.time &&
      afterVertex?.points?.[0]?.price === beforeVertex?.points?.[0]?.price &&
      afterVertex?.points?.[2]?.time === beforeVertex?.points?.[2]?.time &&
      afterVertex?.points?.[2]?.price === beforeVertex?.points?.[2]?.price,
    JSON.stringify({ before: beforeVertex?.points?.[1], after: afterVertex?.points?.[1] }),
  );

  // Body drag: the path now runs (400,300), (600,300), (700,400); the
  // second segment's midpoint is (650,350). Drag +30px right.
  const beforeBody = await path();
  await page.mouse.move(650, 350);
  await page.mouse.down();
  await page.mouse.move(680, 350, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterBody = await path();
  check(
    "body drag moves all points together",
    afterBody?.points?.every((p, i) => p.time !== beforeBody?.points?.[i]?.time && p.price === beforeBody?.points?.[i]?.price),
    JSON.stringify({ before: beforeBody?.points?.map((p) => p.time), after: afterBody?.points?.map((p) => p.time) }),
  );
  await page.screenshot({ path: `${SHOTS}/04-after-drags.png` });

  // ── Dialog: Coordinates tab ───────────────────────────────────────────
  dlg = await openDialog("Path settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  for (const label of ["Price 1", "Price 2", "Price 3", "Date 1", "Date 2", "Date 3", "Bar 1", "Bar 2", "Bar 3"]) {
    check(`Coordinates: ${label} row`, await dlg.getByLabel(label).isVisible().catch(() => false));
  }
  const bar1Val = await dlg.getByLabel("Bar 1").inputValue().catch(() => "");
  const bar2Val = await dlg.getByLabel("Bar 2").inputValue().catch(() => "");
  const bar3Val = await dlg.getByLabel("Bar 3").inputValue().catch(() => "");
  check("Coordinates: Bar values are numbers", /^\d+$/.test(bar1Val) && /^\d+$/.test(bar2Val) && /^\d+$/.test(bar3Val), `bar1=${bar1Val} bar2=${bar2Val} bar3=${bar3Val}`);
  await page.screenshot({ path: `${SHOTS}/05-coordinates.png` });
  // Cancel reverts: change Price 1, then Cancel.
  const price1 = await dlg.getByLabel("Price 1").inputValue().catch(() => "");
  await dlg.getByLabel("Price 1").fill(String(Number(price1) + 1000));
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Price 1", String((await path())?.price) === price1);
  // Bar 2 edit moves the middle point.
  const beforeBar = await path();
  dlg = await openDialog("Path settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Bar 2").fill(String(Number(bar2Val) + 10));
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 2 edit moves the middle point", (await path())?.points?.[1]?.time !== beforeBar?.points?.[1]?.time, JSON.stringify({ before: beforeBar?.points?.[1]?.time, after: (await path())?.points?.[1]?.time }));
  // Restore Bar 2.
  dlg = await openDialog("Path settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Bar 2").fill(bar2Val);
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 2 restore keeps the path", (await path())?.points?.[1]?.time === beforeBar?.points?.[1]?.time);

  // ── Dialog: Visibility tab ────────────────────────────────────────────
  dlg = await openDialog("Path settings");
  await dlg.getByRole("tab", { name: "Visibility" }).click();
  await page.waitForTimeout(350);
  check("Visibility: Ticks off by default", (await dlg.getByRole("checkbox", { name: "Ticks" }).isChecked().catch(() => null)) === false);
  check("Visibility: Seconds off by default", (await dlg.getByRole("checkbox", { name: "Seconds" }).isChecked().catch(() => null)) === false);
  check("Visibility: Minutes 1–59", (await dlg.getByLabel("Minutes from").inputValue().catch(() => "")) === "1" && (await dlg.getByLabel("Minutes to").inputValue().catch(() => "")) === "59");
  await page.screenshot({ path: `${SHOTS}/06-visibility.png` });
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(400);

  // ── Esc finishes a second path ────────────────────────────────────────
  await armTool("Path");
  await page.mouse.click(900, 500);
  await page.waitForTimeout(300);
  await page.mouse.click(1000, 450);
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(800);
  const paths = (await drawings()).filter((d) => d.type === "path");
  check("Esc finishes a second path", paths.length === 2, JSON.stringify(paths.map((d) => d.points?.length)));
  check("Esc-finished path has 2 points", paths[1]?.points?.length === 2, JSON.stringify(paths[1]?.points?.length));
  await page.screenshot({ path: `${SHOTS}/07-esc-path.png` });

  // ── Timeframe switch + reload persistence ─────────────────────────────
  await page.goto(`http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=15m`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  check("timeframe switch keeps the paths", (await drawings()).filter((d) => d.type === "path").length === 2);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const restored = await path();
  check(
    "reload restores path with its settings",
    restored?.arrowStart === true && restored?.arrowEnd === true && restored?.points?.length === 3,
    JSON.stringify({ arrowStart: restored?.arrowStart, arrowEnd: restored?.arrowEnd, pts: restored?.points?.length }),
  );
  await page.screenshot({ path: `${SHOTS}/08-final.png` });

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
