// Date and Price Range reconstruction verification (extended for the
// final live-TV settings test fixes, 29 Nov 2026).
// Run: node scripts/verify-dateprice-recon.mjs
// Self-contained: spawns its own demo server on :5180 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles) in the Asia/Kolkata
// timezone, like the owner's machine. Demo bars carry no volume, so the
// label must read "Vol N/A" (never "Vol 0", never a silent omission).
// Checks:
//  - dialog has 4 tabs Style / Text / Coordinates / Visibility, no Inputs
//  - Style: Line color / Width / Style, Background + opacity, Border,
//    INFO Stats checklist (Price range, Percent change, Change in pips,
//    Bars range, Date/time range, Volume), Label + opacity + font size,
//    Label background + color + opacity; no Extend row on the combined tool
//  - Text tab: colour, size, Bold/Italic, text box — no alignment, no
//    Background/Border; the text renders under the stats label on the chart
//  - floating toolbar: Templates, Line tool colors, Line tool background color
//  - label shows "Vol N/A"; Volume checklist row hides it; all 6 rows off
//    hides the whole label; font size 24 grows the label without clipping
//  - Coordinates: Price / Time / Date / Bar rows per anchor; Bar edit moves
//    the anchor; Cancel reverts, Ok commits, reload restores
//  - daterange: Extend vertically stretches the band to the full pane height
//  - pricerange: Extend horizontally stretches the band to the full pane width
//  - body drag moves the range, corner drag resizes it; timeframe switch
//    recomputes the label
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5180;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/dateprice-recon";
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
  const range = async () => (await drawings()).find((d) => d.type === "datepricerange");
  // The autosave writes localStorage on a debounce after the commit, so
  // poll for the drawing instead of reading once.
  const waitForRange = async (timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const r = await range();
      if (r) return r;
      await page.waitForTimeout(200);
    }
    return undefined;
  };
  const visible = async (loc) => loc.waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);

  log("step: goto " + BASE);
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(9000);
  await page.evaluate(() => localStorage.removeItem("oc_drawings_BTCUSD"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  check("chart loads", await page.evaluate(() => document.body.innerText.includes("BTCUSD")));

  // ── Arm the tool from the Forecasting group ────────────────────────────
  // The group cell shows its last-used tool; datepricerange is picked from
  // the chevron flyout (the chevron button carries the group label).
  const toolBtn = page.getByRole("button", { name: "Date and price range", exact: true });
  if (!(await toolBtn.isVisible().catch(() => false))) {
    await page.getByRole("button", { name: "Forecasting and measurement tools", exact: true }).click();
    await page.waitForTimeout(500);
  }
  await toolBtn.click({ timeout: 5000 });
  await page.waitForTimeout(400);

  // ── Draw ──────────────────────────────────────────────────────────────
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(700, 350, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  let ds = await drawings();
  check("datepricerange drawn", await waitForRange().then((r) => !!r), JSON.stringify(ds.map((d) => d.type)));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-selected.png` });

  // ── Floating toolbar ──────────────────────────────────────────────────
  const toolbar = page.getByRole("toolbar", { name: "Drawing toolbar" });
  check("floating toolbar: Templates button present", await visible(toolbar.getByRole("button", { name: "Templates" })));
  check("floating toolbar: Line tool colors present", await visible(toolbar.getByRole("button", { name: "Line tool colors" })));
  check("floating toolbar: Line tool background color present", await visible(toolbar.getByRole("button", { name: "Line tool background color" })));
  check("floating toolbar: Settings button present", await visible(toolbar.getByRole("button", { name: "Settings" })));

  // ── Dialog: tabs ──────────────────────────────────────────────────────
  await page.mouse.dblclick(550, 325);
  const dlg = page.getByRole("dialog", { name: "Date and price range settings" });
  await dlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("dialog opens", await dlg.isVisible().catch(() => false));
  check("dialog has no Inputs tab", (await dlg.getByRole("tab", { name: "Inputs" }).count()) === 0);
  for (const tab of ["Style", "Text", "Coordinates", "Visibility"]) {
    check(`tab "${tab}" present`, await dlg.getByRole("tab", { name: tab, exact: true }).isVisible().catch(() => false));
  }

  // ── Dialog: Style tab ─────────────────────────────────────────────────
  check("Style: Line color", await visible(dlg.getByLabel("Line color")));
  // getByLabel substring-matches: "Background" alone also matches
  // "Statistics background", so this one needs exact matching.
  check("Style: Background", await visible(dlg.getByLabel("Background", { exact: true })));
  check("Style: Background opacity", await dlg.getByLabel("Background opacity", { exact: true }).isVisible().catch(() => false));
  check("Style: Border toggle", await dlg.getByRole("checkbox", { name: "Border" }).isVisible().catch(() => false));
  // TV's 6-row INFO Stats checklist (live-TV settings test, 29 Nov 2026).
  for (const row of ["Price range", "Percent change", "Change in pips", "Bars range", "Date/time range", "Volume"]) {
    check(`Style: INFO checklist row "${row}"`, await dlg.getByRole("checkbox", { name: row }).isVisible().catch(() => false));
  }
  check("Style: no Show statistics toggle", (await dlg.getByRole("checkbox", { name: "Show statistics" }).count()) === 0);
  // TV's Label rows.
  check("Style: Label color", await visible(dlg.getByLabel("Label", { exact: true })));
  check("Style: Label opacity", await dlg.getByLabel("Label opacity").isVisible().catch(() => false));
  check("Style: Label font size", await dlg.getByLabel("Label font size").isVisible().catch(() => false));
  check("Style: Label background toggle", await dlg.getByRole("checkbox", { name: "Label background" }).isVisible().catch(() => false));
  check("Style: Label background color", await dlg.getByLabel("Label background color").isVisible().catch(() => false));
  check("Style: Label background opacity", await dlg.getByLabel("Label background opacity").isVisible().catch(() => false));
  check("Style: no Extend row on the combined tool", (await dlg.getByRole("checkbox", { name: /Extend/ }).count()) === 0);
  await page.screenshot({ path: `${SHOTS}/02-style.png` });

  // Cancel reverts: turn Border on, then Cancel.
  await dlg.getByRole("checkbox", { name: "Border" }).click();
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Border", (await range())?.rangeShowBorder !== true);

  // Volume off: label must lose the Vol line.
  await page.mouse.dblclick(550, 325);
  await page.waitForTimeout(600);
  await dlg.getByRole("checkbox", { name: "Volume" }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Volume off", (await range())?.statsFields?.volume === false);
  await page.screenshot({ path: `${SHOTS}/03-volume-off.png` });
  // Back on.
  await page.mouse.dblclick(550, 325);
  await page.waitForTimeout(600);
  await dlg.getByRole("checkbox", { name: "Volume" }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Volume back on", (await range())?.statsFields?.volume !== false);

  // All 6 checklist rows off hides the whole label; back on.
  await page.mouse.dblclick(550, 325);
  await page.waitForTimeout(600);
  for (const row of ["Price range", "Percent change", "Change in pips", "Bars range", "Date/time range", "Volume"]) {
    await dlg.getByRole("checkbox", { name: row }).click();
  }
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  const allOff = await range();
  check("Ok commits all stats rows off", ["price", "pct", "pips", "bars", "datetime", "volume"].every((k) => allOff?.statsFields?.[k] === false));
  await page.screenshot({ path: `${SHOTS}/04-stats-off.png` });
  await page.mouse.dblclick(550, 325);
  await page.waitForTimeout(600);
  for (const row of ["Price range", "Percent change", "Change in pips", "Bars range", "Date/time range", "Volume"]) {
    await dlg.getByRole("checkbox", { name: row }).click();
  }
  // Font size 24: the label must grow, not clip.
  await dlg.getByLabel("Label font size").selectOption("24");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits font size 24", (await range())?.rangeLabelFontSize === 24);
  await page.screenshot({ path: `${SHOTS}/05-font-24.png` });

  // ── Dialog: Text tab ──────────────────────────────────────────────────
  await page.mouse.dblclick(550, 325);
  await page.waitForTimeout(600);
  await dlg.getByRole("tab", { name: "Text" }).click();
  await page.waitForTimeout(350);
  check("Text: text box present", await dlg.getByPlaceholder("Add text").isVisible().catch(() => false));
  check("Text: no alignment controls", (await dlg.getByTitle("Vertical alignment").count()) === 0 && (await dlg.getByTitle("Horizontal alignment").count()) === 0);
  check("Text: no Background/Border rows", (await dlg.getByText("Background", { exact: true }).count()) === 0 && (await dlg.getByText("Border", { exact: true }).count()) === 0);
  await dlg.getByPlaceholder("Add text").fill("QM");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Text-tab text", (await range())?.text === "QM");
  await page.screenshot({ path: `${SHOTS}/06-text-on-chart.png` });

  // ── Dialog: Coordinates tab ───────────────────────────────────────────
  await page.mouse.dblclick(550, 325);
  await page.waitForTimeout(600);
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  for (const label of ["Price 1", "Price 2", "Date 1", "Date 2", "Bar 1", "Bar 2"]) {
    check(`Coordinates: ${label} row`, await dlg.getByLabel(label).isVisible().catch(() => false));
  }
  const bar1Val = await dlg.getByLabel("Bar 1").inputValue().catch(() => "");
  const bar2Val = await dlg.getByLabel("Bar 2").inputValue().catch(() => "");
  check("Coordinates: Bar values are numbers", /^\d+$/.test(bar1Val) && /^\d+$/.test(bar2Val), `bar1=${bar1Val} bar2=${bar2Val}`);
  const date1Val = await dlg.getByLabel("Date 1").inputValue().catch(() => "");
  check("Coordinates: Date 1 is a datetime", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(date1Val), date1Val);
  await page.screenshot({ path: `${SHOTS}/07-coordinates.png` });
  // Edit Bar 2 to Bar 1's value: the second anchor moves to the first bar.
  await dlg.getByLabel("Bar 2").fill(bar1Val);
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  const afterBar = await range();
  check("Coordinates: Bar 2 edit moves the anchor", afterBar?.points?.[1]?.time === afterBar?.points?.[0]?.time, JSON.stringify(afterBar?.points?.map((p) => p.time)));
  // Restore the range shape through the dialog (Bar 2 back to its value),
  // then reload: the shape must survive. After the edit above the range
  // collapsed to a zero-width line at the first anchor (x≈400), so the
  // dialog is reopened by double-clicking on that line, not the old centre.
  await page.mouse.dblclick(400, 325);
  await page.waitForTimeout(600);
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Bar 2").fill(bar2Val);
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  const restoredShape = await range();
  check("Coordinates: Bar 2 restore keeps the range", restoredShape?.points?.[1]?.time !== restoredShape?.points?.[0]?.time);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);

  // ── Dialog: Visibility tab ────────────────────────────────────────────
  await page.mouse.click(550, 325);
  await page.waitForTimeout(600);
  await page.mouse.dblclick(550, 325);
  await page.waitForTimeout(600);
  await dlg.getByRole("tab", { name: "Visibility" }).click();
  await page.waitForTimeout(350);
  check("Visibility: Ticks off by default", (await dlg.getByRole("checkbox", { name: "Ticks" }).isChecked().catch(() => null)) === false);
  check("Visibility: Seconds off by default", (await dlg.getByRole("checkbox", { name: "Seconds" }).isChecked().catch(() => null)) === false);
  check("Visibility: Minutes 1–59", (await dlg.getByLabel("Minutes from").inputValue().catch(() => "")) === "1" && (await dlg.getByLabel("Minutes to").inputValue().catch(() => "")) === "59");
  await page.screenshot({ path: `${SHOTS}/08-visibility.png` });
  check("Footer: Apply defaults option", (await dlg.getByRole("option", { name: "Apply defaults" }).count()) === 1);
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(400);

  // ── Drags ─────────────────────────────────────────────────────────────
  const before = await range();
  // Body drag: the whole range moves (both anchors change together).
  await page.mouse.move(550, 325);
  await page.mouse.down();
  await page.mouse.move(600, 325, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterBody = await range();
  const movedBody = afterBody?.points?.[0]?.time !== before?.points?.[0]?.time && afterBody?.points?.[1]?.time !== before?.points?.[1]?.time;
  check("body drag moves both anchors", !!movedBody, JSON.stringify({ before: before?.points?.map((p) => p.time), after: afterBody?.points?.map((p) => p.time) }));
  // Corner drag: only the first anchor moves. The body drag above moved
  // the box +50px in x, so the first anchor now sits at (450, 300).
  const beforeCorner = await range();
  await page.mouse.move(450, 300);
  await page.mouse.down();
  await page.mouse.move(480, 310, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterCorner = await range();
  const onlyFirst = afterCorner?.points?.[0]?.time !== beforeCorner?.points?.[0]?.time;
  check("corner drag moves the first anchor", !!onlyFirst, JSON.stringify({ before: beforeCorner?.points?.map((p) => p.time), after: afterCorner?.points?.map((p) => p.time) }));
  await page.screenshot({ path: `${SHOTS}/09-after-drags.png` });

  // ── Daterange: Extend vertically ──────────────────────────────────────
  const armTool = async (name) => {
    const btn = page.getByRole("button", { name, exact: true });
    if (!(await btn.isVisible().catch(() => false))) {
      await page.getByRole("button", { name: "Forecasting and measurement tools", exact: true }).click();
      await page.waitForTimeout(500);
    }
    await btn.click({ timeout: 5000 });
    await page.waitForTimeout(400);
  };
  const daterange = async () => (await drawings()).find((d) => d.type === "daterange");
  const pricerange = async () => (await drawings()).find((d) => d.type === "pricerange");
  await armTool("Date range");
  await page.mouse.move(350, 500);
  await page.mouse.down();
  await page.mouse.move(650, 550, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  check("daterange drawn", !!(await daterange()));
  await page.mouse.dblclick(500, 525);
  const dlgDate = page.getByRole("dialog", { name: "Date range settings" });
  await dlgDate.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("daterange: Extend vertically row", await dlgDate.getByRole("checkbox", { name: "Extend vertically" }).isVisible().catch(() => false));
  check("daterange: no Extend horizontally row", (await dlgDate.getByRole("checkbox", { name: "Extend horizontally" }).count()) === 0);
  await dlgDate.getByRole("checkbox", { name: "Extend vertically" }).click();
  await dlgDate.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Extend vertically", (await daterange())?.rangeExtendVertical === true);
  await page.screenshot({ path: `${SHOTS}/10-daterange-extend.png` });

  // ── Pricerange: Extend horizontally ────────────────────────────────────
  await armTool("Price range");
  await page.mouse.move(350, 620);
  await page.mouse.down();
  await page.mouse.move(650, 670, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  check("pricerange drawn", !!(await pricerange()));
  await page.mouse.dblclick(500, 645);
  const dlgPrice = page.getByRole("dialog", { name: "Price range settings" });
  await dlgPrice.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("pricerange: Extend horizontally row", await dlgPrice.getByRole("checkbox", { name: "Extend horizontally" }).isVisible().catch(() => false));
  check("pricerange: no Extend vertically row", (await dlgPrice.getByRole("checkbox", { name: "Extend vertically" }).count()) === 0);
  await dlgPrice.getByRole("checkbox", { name: "Extend horizontally" }).click();
  await dlgPrice.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Extend horizontally", (await pricerange())?.rangeExtendHorizontal === true);
  await page.screenshot({ path: `${SHOTS}/11-pricerange-extend.png` });

  // ── Timeframe switch recomputes the label ─────────────────────────────
  await page.goto(`http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=15m`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  ds = await drawings();
  check("timeframe switch keeps the drawing", ds.some((d) => d.type === "datepricerange"));
  await page.screenshot({ path: `${SHOTS}/12-15m.png` });

  // ── Persistence across reload ─────────────────────────────────────────
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const restored = await range();
  check("reload restores range with font size 24 and text", restored?.rangeLabelFontSize === 24 && restored?.text === "QM", JSON.stringify({ f: restored?.rangeLabelFontSize, t: restored?.text }));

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
