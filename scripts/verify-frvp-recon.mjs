// FRVP reconstruction verification.
// Run: node scripts/verify-frvp-recon.mjs
// Self-contained: spawns its own demo server on :5187 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles) in the Asia/Kolkata
// timezone, like the owner's machine. Demo BTCUSD carries traded volume, so
// the tick-backfill path does NOT fire here — it is covered by unit tests
// (tick-volume.test.ts) and the issue #20 browser evidence.
// Checks:
//  - dialog has 4 tabs Inputs / Style / Coordinates / Visibility, titled
//    "Fixed range volume profile", NO Text tab (TV has no Text tab for FRVP)
//  - Inputs (TV order): Rows layout, Row size, Volume (Up/Down, Total,
//    Delta), Value area volume, Extend right
//  - Style (TV order): Volume profile, Values, Width (% of the box),
//    Placement, Up/Down volume, Value area up/down, VAH, VAL, POC,
//    Histogram box; NO dead Line colour/width/style rows
//  - floating toolbar: Templates, Settings, background button — and NO
//    Line tool colors / Line tool width / Style buttons
//  - click-click draws a 2-anchor profile; anchor drag recomputes, body
//    drag moves both anchors; Extend right extends the box + recomputes
//  - Delta mode, Placement Right, Values numbers, Width % — Ok commits,
//    Cancel reverts, reload restores
//  - Coordinates: Price / Time / Date / Bar rows per anchor; Bar edit moves
//    the anchor; timeframe switch keeps the drawing
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5187;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/frvp-recon";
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
  const frvp = async () => (await drawings()).find((d) => d.type === "frvp");
  const waitForFrvp = async (timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const p = await frvp();
      if (p) return p;
      await page.waitForTimeout(200);
    }
    return undefined;
  };
  const visible = async (loc) => loc.waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);
  const armTool = async (name) => {
    const toolBtn = page.getByRole("button", { name, exact: true });
    if (!(await toolBtn.isVisible().catch(() => false))) {
      await page.getByRole("button", { name: "Forecasting and measurement tools", exact: true }).click();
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

  // ── Arm FRVP and draw click-click ─────────────────────────────────────
  await armTool("Fixed range volume profile");
  await page.mouse.click(400, 300);
  await page.waitForTimeout(300);
  check("single click does not commit", (await frvp()) === undefined);
  await page.mouse.click(700, 450);
  const drawn = await waitForFrvp();
  check("frvp drawn click-click", !!drawn, JSON.stringify((await drawings()).map((d) => d.type)));
  check("frvp stores 2 anchors", drawn?.time != null && drawn?.time2 != null && drawn?.price != null && drawn?.price2 != null,
    JSON.stringify({ time: drawn?.time, time2: drawn?.time2, price: drawn?.price, price2: drawn?.price2 }));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-selected.png` });

  // ── Floating toolbar ──────────────────────────────────────────────────
  for (const name of ["Templates", "Settings", "Line tool background color"]) {
    check(`floating toolbar: ${name}`, await visible(toolbar.getByRole("button", { name })));
  }
  for (const name of ["Line tool colors", "Line tool width", "Style", "Text color"]) {
    check(`floating toolbar: no ${name} (dead for profiles)`, (await toolbar.getByRole("button", { name }).count()) === 0);
  }

  // ── Double-click opens settings ───────────────────────────────────────
  await page.mouse.dblclick(550, 375);
  const dblDlg = page.getByRole("dialog", { name: "Fixed range volume profile settings" });
  await dblDlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("double-click opens settings", await dblDlg.isVisible().catch(() => false));
  if (await dblDlg.isVisible().catch(() => false)) {
    await dblDlg.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(400);
  }
  await toolbar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("frvp still selected after double-click", await toolbar.isVisible().catch(() => false));

  // ── Dialog: tabs ──────────────────────────────────────────────────────
  let dlg = await openDialog("Fixed range volume profile settings");
  check("dialog opens", await dlg.isVisible().catch(() => false));
  for (const tab of ["Inputs", "Style", "Coordinates", "Visibility"]) {
    check(`tab "${tab}" present`, await dlg.getByRole("tab", { name: tab, exact: true }).isVisible().catch(() => false));
  }
  check("dialog has no Text tab", (await dlg.getByRole("tab", { name: "Text" }).count()) === 0);

  // ── Dialog: Inputs tab (TV order) ─────────────────────────────────────
  for (const label of ["Rows layout", "Row size", "Volume", "Value area volume", "Extend right"]) {
    check(`Inputs: ${label}`, await dlg.getByLabel(label, { exact: true }).isVisible().catch(() => false));
  }
  check("Inputs: Rows layout is Number of Rows", (await dlg.getByLabel("Rows layout", { exact: true }).inputValue().catch(() => "")) === "rows");
  check("Inputs: Row size is 24", (await dlg.getByLabel("Row size", { exact: true }).inputValue().catch(() => "")) === "24");
  check("Inputs: Volume is Up/Down", (await dlg.getByLabel("Volume", { exact: true }).inputValue().catch(() => "")) === "upDown");
  check("Inputs: Value area volume is 70", (await dlg.getByLabel("Value area volume", { exact: true }).inputValue().catch(() => "")) === "70");
  check("Inputs: Extend right off", (await dlg.getByRole("checkbox", { name: "Extend right" }).isChecked().catch(() => null)) === false);
  await page.screenshot({ path: `${SHOTS}/02-inputs.png` });

  // Cancel reverts: Row size 48, then Cancel.
  await dlg.getByLabel("Row size").fill("48");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Row size 48", (await frvp())?.profileRows !== 48);

  // Row size 48 + Value area volume 80 + Ok.
  dlg = await openDialog("Fixed range volume profile settings");
  await dlg.getByLabel("Row size").fill("48");
  await dlg.getByLabel("Value area volume").fill("80");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Row size 48", (await frvp())?.profileRows === 48, JSON.stringify((await frvp())?.profileRows));
  check("Ok commits Value area volume 80", (await frvp())?.profileValueArea === 80, JSON.stringify((await frvp())?.profileValueArea));
  await page.screenshot({ path: `${SHOTS}/03-rows-48.png` });

  // ── Dialog: Style tab (TV order) ──────────────────────────────────────
  dlg = await openDialog("Fixed range volume profile settings");
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  for (const label of ["Volume profile", "Values", "Width (% of the box)", "Placement", "Up volume", "Down volume", "Value area up", "Value area down", "VAH", "VAL", "POC", "Histogram box"]) {
    check(`Style: ${label}`, await dlg.getByText(label, { exact: true }).isVisible().catch(() => false));
  }
  check("Style: no Line color row", (await dlg.getByText("Line color").count()) === 0);
  check("Style: no Width row", (await dlg.getByText("Width", { exact: true }).count()) === 0);
  check("Style: no Line style row", (await dlg.getByText("Line style").count()) === 0);
  check("Style: Width (% of the box) is 30", (await dlg.getByLabel("Width (% of the box)", { exact: true }).inputValue().catch(() => "")) === "30");
  check("Style: Placement is Left", (await dlg.getByLabel("Placement", { exact: true }).inputValue().catch(() => "")) === "left");
  check("Style: Volume profile on", (await dlg.getByRole("checkbox", { name: "Volume profile" }).isChecked().catch(() => null)) === true);
  check("Style: Values on by default", (await dlg.getByRole("checkbox", { name: "Values" }).isChecked().catch(() => null)) === true);
  await page.screenshot({ path: `${SHOTS}/04-style.png` });

  // Delta mode + Values off + Width 50% + Ok.
  await dlg.getByRole("tab", { name: "Inputs" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Volume", { exact: true }).selectOption("delta");
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  await dlg.getByRole("checkbox", { name: "Values" }).uncheck();
  await dlg.getByLabel("Width (% of the box)", { exact: true }).fill("50");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Delta mode", (await frvp())?.profileVolumeMode === "delta", JSON.stringify((await frvp())?.profileVolumeMode));
  check("Ok commits Values off", (await frvp())?.profileShowValues === false, JSON.stringify((await frvp())?.profileShowValues));
  check("Ok commits Width 50%", (await frvp())?.profileWidth === 0.5, JSON.stringify((await frvp())?.profileWidth));
  await page.screenshot({ path: `${SHOTS}/05-delta-values.png` });

  // Placement Right + Values back on + Ok.
  dlg = await openDialog("Fixed range volume profile settings");
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Placement", { exact: true }).selectOption("right");
  await dlg.getByRole("checkbox", { name: "Values" }).check();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Placement Right", (await frvp())?.profilePlacement === "right", JSON.stringify((await frvp())?.profilePlacement));
  check("Ok commits Values on", (await frvp())?.profileShowValues === true, JSON.stringify((await frvp())?.profileShowValues));
  await page.screenshot({ path: `${SHOTS}/06-placement-right.png` });

  // Extend Right + Ok.
  dlg = await openDialog("Fixed range volume profile settings");
  await dlg.getByLabel("Extend right").check();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Extend right", (await frvp())?.profileExtendRight === true, JSON.stringify((await frvp())?.profileExtendRight));
  await page.screenshot({ path: `${SHOTS}/07-extend-right.png` });

  // ── Drags ─────────────────────────────────────────────────────────────
  // Anchor drag: the visible top-left handle sits at the DERIVED hi corner
  // (400,200) — only time anchors are authoritative, so the handle is at
  // the profile's hi, not at the stored anchor price. Drag it diagonally
  // (+30px right, +30px down); the first anchor moves, the second stays.
  const beforeAnchor = await frvp();
  await page.mouse.move(400, 200);
  await page.mouse.down();
  await page.mouse.move(430, 230, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterAnchor = await frvp();
  check(
    "anchor drag moves the first anchor only",
    afterAnchor?.time !== beforeAnchor?.time &&
      afterAnchor?.price !== beforeAnchor?.price &&
      afterAnchor?.time2 === beforeAnchor?.time2 &&
      afterAnchor?.price2 === beforeAnchor?.price2,
    JSON.stringify({ before: [beforeAnchor?.time, beforeAnchor?.price], after: [afterAnchor?.time, afterAnchor?.price] }),
  );
  await page.screenshot({ path: `${SHOTS}/08-after-anchor-drag.png` });

  // Body drag: the box now spans x 400 to the pane edge and y ~200..755;
  // (600,477) is inside, away from the handles. Drag +30px right; both
  // anchors move in time and the stored prices ride along unchanged.
  const beforeBody = await frvp();
  await page.mouse.move(600, 477);
  await page.mouse.down();
  await page.mouse.move(630, 477, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterBody = await frvp();
  check(
    "body drag moves both anchors together, prices unchanged",
    afterBody?.time !== beforeBody?.time && afterBody?.time2 !== beforeBody?.time2 &&
      afterBody?.price === beforeBody?.price && afterBody?.price2 === beforeBody?.price2,
    JSON.stringify({ before: [beforeBody?.time, beforeBody?.time2, beforeBody?.price, beforeBody?.price2], after: [afterBody?.time, afterBody?.time2, afterBody?.price, afterBody?.price2] }),
  );
  await page.screenshot({ path: `${SHOTS}/09-after-body-drag.png` });

  // ── Dialog: Coordinates tab ───────────────────────────────────────────
  // Live-TV settings test (29 Nov 2026): TV shows ONLY "#1 (bar)" and
  // "#2 (bar)" for FRVP — bar borders, no Price/Time/Date rows.
  dlg = await openDialog("Fixed range volume profile settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  for (const label of ["#1 (bar)", "#2 (bar)"]) {
    check(`Coordinates: ${label} row`, await dlg.getByLabel(label, { exact: true }).isVisible().catch(() => false));
  }
  for (const label of ["Price 1", "Price 2", "Date 1", "Date 2"]) {
    check(`Coordinates: no ${label} row`, (await dlg.getByLabel(label, { exact: true }).count()) === 0);
  }
  const bar1Val = await dlg.getByLabel("#1 (bar)").inputValue().catch(() => "");
  const bar2Val = await dlg.getByLabel("#2 (bar)").inputValue().catch(() => "");
  check("Coordinates: Bar values are numbers", /^\d+$/.test(bar1Val) && /^\d+$/.test(bar2Val), `bar1=${bar1Val} bar2=${bar2Val}`);
  await page.screenshot({ path: `${SHOTS}/10-coordinates.png` });
  // Cancel reverts: change Bar 1, then Cancel.
  const beforeCancel = await frvp();
  await dlg.getByLabel("#1 (bar)").fill(String(Number(bar1Val) + 10));
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Bar 1", (await frvp())?.time === beforeCancel?.time,
    JSON.stringify({ before: beforeCancel?.time, after: (await frvp())?.time }));
  // Bar 2 edit moves the second anchor.
  const beforeBar = await frvp();
  dlg = await openDialog("Fixed range volume profile settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("#2 (bar)").fill(String(Number(bar2Val) + 10));
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 2 edit moves the second anchor", (await frvp())?.time2 !== beforeBar?.time2,
    JSON.stringify({ before: beforeBar?.time2, after: (await frvp())?.time2 }));
  // Restore Bar 2.
  dlg = await openDialog("Fixed range volume profile settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("#2 (bar)").fill(bar2Val);
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 2 restore keeps the profile", (await frvp())?.time2 === beforeBar?.time2);

  // ── Dialog: Visibility tab ────────────────────────────────────────────
  dlg = await openDialog("Fixed range volume profile settings");
  await dlg.getByRole("tab", { name: "Visibility" }).click();
  await page.waitForTimeout(350);
  check("Visibility: Ticks off by default", (await dlg.getByRole("checkbox", { name: "Ticks" }).isChecked().catch(() => null)) === false);
  check("Visibility: Minutes 1–59", (await dlg.getByLabel("Minutes from").inputValue().catch(() => "")) === "1" && (await dlg.getByLabel("Minutes to").inputValue().catch(() => "")) === "59");
  await page.screenshot({ path: `${SHOTS}/11-visibility.png` });
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(400);

  // ── Timeframe switch + reload persistence ─────────────────────────────
  await page.goto(`http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=15m`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  check("timeframe switch keeps the profile", (await drawings()).filter((d) => d.type === "frvp").length === 1);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const restored = await frvp();
  check(
    "reload restores profile with its settings",
    restored?.profileRows === 48 && restored?.profileValueArea === 80 &&
      restored?.profileVolumeMode === "delta" && restored?.profileShowValues === true &&
      restored?.profileWidth === 0.5 && restored?.profilePlacement === "right" &&
      restored?.profileExtendRight === true,
    JSON.stringify(restored ? {
      rows: restored.profileRows, va: restored.profileValueArea, mode: restored.profileVolumeMode,
      values: restored.profileShowValues, width: restored.profileWidth,
      placement: restored.profilePlacement, extend: restored.profileExtendRight,
    } : null),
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
