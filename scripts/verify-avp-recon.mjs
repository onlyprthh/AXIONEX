// AVP reconstruction verification.
// Run: node scripts/verify-avp-recon.mjs
// Self-contained: spawns its own demo server on :5188 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles) in the Asia/Kolkata
// timezone, like the owner's machine. Demo BTCUSD carries traded volume, so
// the tick-backfill path does NOT fire here — it is covered by unit tests
// (profile-tick-backfill.test.tsx) and the issue #20 browser evidence.
// Checks:
//  - single click commits an AVP (TV: "Click on the chart to select the
//    point from which you'd like to start your calculation"), 1 anchor
//  - dialog has 4 tabs Inputs / Style / Coordinates / Visibility, titled
//    "Anchored volume profile", NO Text tab (TV has none for profiles)
//  - Inputs (TV order, AVP help page): Rows layout, Row size, Volume,
//    Value area volume — NO Extend right (TV's AVP page lists none; the
//    toggle was a dead control for anchored profiles)
//  - Style (TV order): Volume profile, Values, Width (% of the box) = 96,
//    Placement, Up/Down volume, Value area up/down, VAH, VAL, POC,
//    Histogram box; NO dead Line colour/width/style rows
//  - floating toolbar: Templates, Settings, background button — and NO
//    Line tool colors / Line tool width / Style buttons
//  - Delta mode, Placement Right, Values numbers, Width % — Ok commits,
//    Cancel reverts, reload restores
//  - Coordinates: Price 1 / Time 1 / Date 1 / Bar 1 only (no Price 2);
//    Bar 1 edit moves the anchor
//  - body drag moves the single anchor; no second anchor is invented
//  - progressive: on 1m the profile keeps rendering as new bars print
//    (POC line present before/after a new bar, no page errors, anchor
//    time unchanged); timeframe switch keeps the drawing
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5188;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/avp-recon";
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
  const avp = async () => (await drawings()).find((d) => d.type === "avp");
  const waitForAvp = async (timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const p = await avp();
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
  // The POC line + label are drawn in the POC colour (black #000000 since
  // the profile-depth pass P4, 29 Nov 2026 — the old gold #c7ac79 scan
  // below went stale with it). Scan the chart canvases for a long
  // horizontal run of near-black pixels: the POC line is a 1.5px solid
  // line spanning the profile width, while the dark-grey background,
  // grid lines and vertical black candle wicks never form a long
  // horizontal black run. Proves the profile is rendered (and
  // re-rendered) without reading the canvas.
  const hasPocLine = () => page.evaluate(() => {
    for (const cv of document.querySelectorAll("canvas")) {
      try {
        const ctx = cv.getContext("2d");
        if (!ctx) continue;
        const { data, width, height } = ctx.getImageData(0, 0, cv.width, cv.height);
        for (let y = 0; y < height; y++) {
          let run = 0;
          for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            // Opaque (alpha >= 200) near-black: the overlay canvas is
            // transparent where nothing is drawn, and transparent pixels
            // also read as RGB 0,0,0 — alpha is what separates the line
            // from the empty canvas.
            if (data[i] <= 8 && data[i + 1] <= 8 && data[i + 2] <= 8 && data[i + 3] >= 200) {
              if (++run >= 100) return true;
            } else run = 0;
          }
        }
      } catch { /* detached or unreadable canvas */ }
    }
    return false;
  });

  log("step: goto " + BASE);
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(9000);
  await page.evaluate(() => localStorage.removeItem("oc_drawings_BTCUSD"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  check("chart loads", await page.evaluate(() => document.body.innerText.includes("BTCUSD")));

  // ── Arm AVP and draw with ONE click ───────────────────────────────────
  await armTool("Anchored volume profile");
  await page.mouse.click(400, 300);
  const drawn = await waitForAvp();
  check("avp commits on a single click", !!drawn, JSON.stringify((await drawings()).map((d) => d.type)));
  check("avp stores 1 anchor", drawn?.points?.length === 1 && drawn?.time != null && drawn?.price != null,
    JSON.stringify({ points: drawn?.points?.length, time: drawn?.time, price: drawn?.price }));
  await page.waitForTimeout(800);
  check("avp renders (POC line on canvas)", await hasPocLine());
  await page.screenshot({ path: `${SHOTS}/01-selected.png` });

  // ── Floating toolbar ──────────────────────────────────────────────────
  for (const name of ["Templates", "Settings", "Line tool background color"]) {
    check(`floating toolbar: ${name}`, await visible(toolbar.getByRole("button", { name })));
  }
  for (const name of ["Line tool colors", "Line tool width", "Style", "Text color"]) {
    check(`floating toolbar: no ${name} (dead for profiles)`, (await toolbar.getByRole("button", { name }).count()) === 0);
  }

  // ── Double-click opens settings ───────────────────────────────────────
  // The AVP box hugs the right edge (x ~880..pane edge); (1000, 450) is
  // inside it, away from the anchor handle.
  await page.mouse.dblclick(1000, 450);
  const dblDlg = page.getByRole("dialog", { name: "Anchored volume profile settings" });
  await dblDlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("double-click opens settings", await dblDlg.isVisible().catch(() => false));
  if (await dblDlg.isVisible().catch(() => false)) {
    await dblDlg.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(400);
  }
  await toolbar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("avp still selected after double-click", await toolbar.isVisible().catch(() => false));

  // ── Dialog: tabs ──────────────────────────────────────────────────────
  let dlg = await openDialog("Anchored volume profile settings");
  check("dialog opens", await dlg.isVisible().catch(() => false));
  for (const tab of ["Inputs", "Style", "Coordinates", "Visibility"]) {
    check(`tab "${tab}" present`, await dlg.getByRole("tab", { name: tab, exact: true }).isVisible().catch(() => false));
  }
  check("dialog has no Text tab", (await dlg.getByRole("tab", { name: "Text" }).count()) === 0);

  // ── Dialog: Inputs tab (TV order, AVP help page) ─────────────────────
  for (const label of ["Rows layout", "Row size", "Volume", "Value area volume"]) {
    check(`Inputs: ${label}`, await dlg.getByLabel(label, { exact: true }).isVisible().catch(() => false));
  }
  check("Inputs: NO Extend right row (TV's AVP page lists none)", (await dlg.getByText("Extend right").count()) === 0);
  check("Inputs: Rows layout is Number of Rows", (await dlg.getByLabel("Rows layout", { exact: true }).inputValue().catch(() => "")) === "rows");
  check("Inputs: Row size is 24", (await dlg.getByLabel("Row size", { exact: true }).inputValue().catch(() => "")) === "24");
  check("Inputs: Volume is Up/Down", (await dlg.getByLabel("Volume", { exact: true }).inputValue().catch(() => "")) === "upDown");
  check("Inputs: Value area volume is 70", (await dlg.getByLabel("Value area volume", { exact: true }).inputValue().catch(() => "")) === "70");
  await page.screenshot({ path: `${SHOTS}/02-inputs.png` });

  // Cancel reverts: Row size 48, then Cancel.
  await dlg.getByLabel("Row size").fill("48");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Row size 48", (await avp())?.profileRows !== 48);

  // Row size 48 + Value area volume 80 + Ok.
  dlg = await openDialog("Anchored volume profile settings");
  await dlg.getByLabel("Row size").fill("48");
  await dlg.getByLabel("Value area volume").fill("80");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Row size 48", (await avp())?.profileRows === 48, JSON.stringify((await avp())?.profileRows));
  check("Ok commits Value area volume 80", (await avp())?.profileValueArea === 80, JSON.stringify((await avp())?.profileValueArea));
  await page.screenshot({ path: `${SHOTS}/03-rows-48.png` });

  // ── Dialog: Style tab (TV order) ──────────────────────────────────────
  dlg = await openDialog("Anchored volume profile settings");
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  for (const label of ["Volume profile", "Values", "Width (% of the box)", "Placement", "Up volume", "Down volume", "Value area up", "Value area down", "VAH", "VAL", "POC", "Histogram box"]) {
    check(`Style: ${label}`, await dlg.getByText(label, { exact: true }).isVisible().catch(() => false));
  }
  check("Style: no Line color row", (await dlg.getByText("Line color").count()) === 0);
  check("Style: no Width row", (await dlg.getByText("Width", { exact: true }).count()) === 0);
  check("Style: no Line style row", (await dlg.getByText("Line style").count()) === 0);
  check("Style: Width (% of the box) is 96 (AVP default)", (await dlg.getByLabel("Width (% of the box)", { exact: true }).inputValue().catch(() => "")) === "96");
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
  check("Ok commits Delta mode", (await avp())?.profileVolumeMode === "delta", JSON.stringify((await avp())?.profileVolumeMode));
  check("Ok commits Values off", (await avp())?.profileShowValues === false, JSON.stringify((await avp())?.profileShowValues));
  check("Ok commits Width 50%", (await avp())?.profileWidth === 0.5, JSON.stringify((await avp())?.profileWidth));
  await page.screenshot({ path: `${SHOTS}/05-delta-values.png` });

  // Placement Right + Values back on + Ok.
  dlg = await openDialog("Anchored volume profile settings");
  await dlg.getByRole("tab", { name: "Style" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Placement", { exact: true }).selectOption("right");
  await dlg.getByRole("checkbox", { name: "Values" }).check();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Placement Right", (await avp())?.profilePlacement === "right", JSON.stringify((await avp())?.profilePlacement));
  check("Ok commits Values on", (await avp())?.profileShowValues === true, JSON.stringify((await avp())?.profileShowValues));
  await page.screenshot({ path: `${SHOTS}/06-placement-right.png` });

  // ── Dialog: Coordinates tab (single anchor) ──────────────────────────
  // Live-TV settings test (29 Nov 2026): TV shows ONLY "#1 (bar)" for
  // AVP — bar borders, no Price/Time/Date rows.
  dlg = await openDialog("Anchored volume profile settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  check("Coordinates: #1 (bar) row", await dlg.getByLabel("#1 (bar)", { exact: true }).isVisible().catch(() => false));
  check("Coordinates: no #2 (bar) row (single anchor)", (await dlg.getByLabel("#2 (bar)", { exact: true }).count()) === 0);
  check("Coordinates: no Price 1 row", (await dlg.getByLabel("Price 1", { exact: true }).count()) === 0);
  check("Coordinates: no Date 1 row", (await dlg.getByLabel("Date 1", { exact: true }).count()) === 0);
  const bar1Val = await dlg.getByLabel("#1 (bar)").inputValue().catch(() => "");
  check("Coordinates: Bar 1 is a number", /^\d+$/.test(bar1Val), `bar1=${bar1Val}`);
  await page.screenshot({ path: `${SHOTS}/07-coordinates.png` });
  // Cancel reverts: change Bar 1, then Cancel.
  const beforeCancel = await avp();
  await dlg.getByLabel("#1 (bar)").fill(String(Number(bar1Val) + 10));
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Bar 1", (await avp())?.time === beforeCancel?.time,
    JSON.stringify({ before: beforeCancel?.time, after: (await avp())?.time }));
  // Bar 1 edit moves the anchor.
  const beforeBar = await avp();
  dlg = await openDialog("Anchored volume profile settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("#1 (bar)").fill(String(Number(bar1Val) + 10));
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 1 edit moves the anchor", (await avp())?.time !== beforeBar?.time,
    JSON.stringify({ before: beforeBar?.time, after: (await avp())?.time }));
  // Restore Bar 1.
  dlg = await openDialog("Anchored volume profile settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("#1 (bar)").fill(bar1Val);
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 1 restore keeps the profile", (await avp())?.time === beforeBar?.time);

  // ── Body drag: slides the single anchor, invents no second ───────────
  const beforeBody = await avp();
  await page.mouse.move(1000, 450);
  await page.mouse.down();
  await page.mouse.move(1030, 450, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterBody = await avp();
  check(
    "body drag moves the single anchor, price rides along, no second anchor",
    afterBody?.time !== beforeBody?.time &&
      afterBody?.price === beforeBody?.price &&
      (afterBody?.points?.length ?? 0) === 1,
    JSON.stringify({ before: [beforeBody?.time, beforeBody?.price], after: [afterBody?.time, afterBody?.price, afterBody?.points?.length] }),
  );
  await page.screenshot({ path: `${SHOTS}/08-after-body-drag.png` });

  // ── Dialog: Visibility tab ────────────────────────────────────────────
  dlg = await openDialog("Anchored volume profile settings");
  await dlg.getByRole("tab", { name: "Visibility" }).click();
  await page.waitForTimeout(350);
  check("Visibility: Ticks off by default", (await dlg.getByRole("checkbox", { name: "Ticks" }).isChecked().catch(() => null)) === false);
  check("Visibility: Minutes 1–59", (await dlg.getByLabel("Minutes from").inputValue().catch(() => "")) === "1" && (await dlg.getByLabel("Minutes to").inputValue().catch(() => "")) === "59");
  await page.screenshot({ path: `${SHOTS}/09-visibility.png` });
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(400);

  // ── Progressive: 1m, wait for a new bar to print ─────────────────────
  await page.goto(`http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=1m`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  check("timeframe switch keeps the profile", (await drawings()).filter((d) => d.type === "avp").length === 1);
  const anchorBeforeWait = await avp();
  check("profile renders on 1m (POC line on canvas)", await hasPocLine());
  await page.screenshot({ path: `${SHOTS}/10-1m-before.png` });
  log("step: waiting 75s for a new 1m bar to print");
  await page.waitForTimeout(75000);
  const anchorAfterWait = await avp();
  check("anchor time unchanged as new bars arrive", anchorAfterWait?.time === anchorBeforeWait?.time,
    JSON.stringify({ before: anchorBeforeWait?.time, after: anchorAfterWait?.time }));
  check("profile still renders after new bars (POC line on canvas)", await hasPocLine());
  check("no page errors during the live wait", errors.length === 0, JSON.stringify(errors.slice(0, 3)));
  await page.screenshot({ path: `${SHOTS}/11-1m-after.png` });

  // ── Timeframe switch + reload persistence ─────────────────────────────
  await page.goto(`http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=15m`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  check("timeframe switch keeps the profile", (await drawings()).filter((d) => d.type === "avp").length === 1);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const restored = await avp();
  check(
    "reload restores profile with its settings",
    restored?.profileRows === 48 && restored?.profileValueArea === 80 &&
      restored?.profileVolumeMode === "delta" && restored?.profileShowValues === true &&
      restored?.profileWidth === 0.5 && restored?.profilePlacement === "right" &&
      restored?.profileExtendRight === undefined,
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
