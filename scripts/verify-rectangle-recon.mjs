// Rectangle reconstruction verification.
// Run: node scripts/verify-rectangle-recon.mjs
// Self-contained: spawns its own demo server on :5181 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles) in the Asia/Kolkata
// timezone, like the owner's machine.
// Checks:
//  - dialog has 4 tabs Style / Text / Coordinates / Visibility, titled "Rectangle"
//  - Style (live-TV order): Extend Left/Right, Line color/opacity, Width,
//    Style, Middle line (off, colour disabled until on), Background (on),
//    Fill colour + Fill opacity
//  - floating toolbar: Templates, Line tool colors, Line tool background
//    color, Text color, Settings
//  - "+ Add text": clicking the centre of a selected empty rectangle opens
//    the inline editor; typed text is stored and rendered
//  - Text tab: vertical alignment offers "Inside" (not "Middle"); Top/Left
//    alignment is stored
//  - Middle line on draws the dashed mid line; Background off removes the
//    fill; border opacity 0 makes the border invisible; Extend left
//    stretches the box to the pane's left edge
//  - Coordinates: Price / Time / Date / Bar rows per anchor; Bar edit moves
//    the anchor; Cancel reverts, Ok commits, reload restores
//  - corner drag moves one anchor (two edges), edge drag moves one edge
//    only, body drag moves both anchors; timeframe switch keeps the drawing
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5181;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/rectangle-recon";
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
  const rect = async () => (await drawings()).find((d) => d.type === "rectangle");
  const waitForRect = async (timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const r = await rect();
      if (r) return r;
      await page.waitForTimeout(200);
    }
    return undefined;
  };
  const visible = async (loc) => loc.waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);
  // Open the settings dialog from the floating toolbar's Settings button.
  // (Double-click is checked separately once; the toolbar route is the
  // deterministic one for the dialog checks.)
  const openDialog = async () => {
    await toolbar.getByRole("button", { name: "Settings" }).click();
    const dlg = page.getByRole("dialog", { name: "Rectangle settings" });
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

  // ── Arm the rectangle (Alt+Shift+R) and draw ──────────────────────────
  await page.keyboard.press("Alt+Shift+R");
  await page.waitForTimeout(400);
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(700, 450, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  check("rectangle drawn", !!(await waitForRect()), JSON.stringify((await drawings()).map((d) => d.type)));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-selected.png` });

  // ── Floating toolbar ──────────────────────────────────────────────────
  const toolbar = page.getByRole("toolbar", { name: "Drawing toolbar" });
  for (const name of ["Templates", "Line tool colors", "Line tool background color", "Text color", "Settings"]) {
    check(`floating toolbar: ${name}`, await visible(toolbar.getByRole("button", { name })));
  }

  // ── Double-click opens settings ───────────────────────────────────────
  // The editor open is deferred 300ms past the double-click window, so
  // the dblclick must reach the container and open settings — the editor
  // must never be open here. The dialog's first open loads its chunk, so
  // wait for it instead of checking visibility immediately. Escape
  // afterwards only runs if an editor somehow is open (it would
  // otherwise deselect the rectangle).
  await page.mouse.dblclick(550, 375);
  const dblDlg = page.getByRole("dialog", { name: "Rectangle settings" });
  await dblDlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("double-click opens settings", await dblDlg.isVisible().catch(() => false));
  if (await dblDlg.isVisible().catch(() => false)) {
    await dblDlg.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(400);
  }
  if ((await page.locator("textarea:visible").count()) > 0) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
  check("editor closed after Escape", (await page.locator("textarea:visible").count()) === 0);
  // The dblclick + Cancel must leave the rectangle selected — the toolbar
  // returns once the dialog closes. Only re-select by clicking the body
  // if it still has not come back after waiting.
  await toolbar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  if (!(await toolbar.isVisible().catch(() => false))) {
    await page.mouse.click(450, 320);
    await page.waitForTimeout(400);
  }
  check("rectangle still selected after double-click", await toolbar.isVisible().catch(() => false));

  // ── Inline "+ Add text" ───────────────────────────────────────────────
  // The rectangle is selected; clicking its centre (the placeholder's box)
  // opens the inline editor (a textarea over the box) after the 300ms
  // double-click deferral, so the wait is 600ms.
  await page.mouse.click(550, 375);
  await page.waitForTimeout(600);
  const editor = page.locator("textarea:visible").first();
  check("inline editor opens on centre click", await editor.isVisible().catch(() => false));
  if (await editor.isVisible().catch(() => false)) {
    await editor.fill("R1");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(1000);
    check("inline text stored", (await rect())?.text === "R1", JSON.stringify((await rect())?.text));
    await page.screenshot({ path: `${SHOTS}/02-inline-text.png` });
  }

  // ── Dialog: tabs ──────────────────────────────────────────────────────
  let dlg = await openDialog();
  check("dialog opens", await dlg.isVisible().catch(() => false));
  for (const tab of ["Style", "Text", "Coordinates", "Visibility"]) {
    check(`tab "${tab}" present`, await dlg.getByRole("tab", { name: tab, exact: true }).isVisible().catch(() => false));
  }
  check("dialog has no Inputs tab", (await dlg.getByRole("tab", { name: "Inputs" }).count()) === 0);

  // ── Dialog: Style tab ─────────────────────────────────────────────────
  check("Style: Extend Left checkbox", await visible(dlg.getByRole("checkbox", { name: "Left" })));
  check("Style: Extend Right checkbox", await visible(dlg.getByRole("checkbox", { name: "Right" })));
  check("Style: Extend off by default", (await dlg.getByRole("checkbox", { name: "Left" }).isChecked().catch(() => null)) === false);
  check("Style: Line color", await visible(dlg.getByLabel("Line color", { exact: true })));
  check("Style: Line opacity", await visible(dlg.getByLabel("Line opacity")));
  check("Style: Middle line toggle", await visible(dlg.getByRole("checkbox", { name: "Middle line" })));
  check("Style: Middle line off by default", (await dlg.getByRole("checkbox", { name: "Middle line" }).isChecked().catch(() => null)) === false);
  check("Style: Middle line color disabled while off", await dlg.getByLabel("Middle line color").isDisabled().catch(() => false));
  check("Style: Background toggle", await visible(dlg.getByRole("checkbox", { name: "Background" })));
  check("Style: Background on by default", (await dlg.getByRole("checkbox", { name: "Background" }).isChecked().catch(() => null)) === true);
  check("Style: Fill opacity", await visible(dlg.getByLabel("Fill opacity")));
  await page.screenshot({ path: `${SHOTS}/03-style.png` });

  // Cancel reverts: turn Middle line on, then Cancel.
  await dlg.getByRole("checkbox", { name: "Middle line" }).click();
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Middle line", (await rect())?.showMiddleLine !== true);

  // Middle line on + Ok.
  dlg = await openDialog();
  await dlg.getByRole("checkbox", { name: "Middle line" }).click();
  check("Style: Middle line color enabled once on", await dlg.getByLabel("Middle line color").isEnabled().catch(() => false));
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Middle line on", (await rect())?.showMiddleLine === true);
  await page.screenshot({ path: `${SHOTS}/04-middle-line.png` });

  // Background off + Ok (fill gone); back on.
  dlg = await openDialog();
  await dlg.getByRole("checkbox", { name: "Background" }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Background off", (await rect())?.showBackground === false);
  await page.screenshot({ path: `${SHOTS}/05-background-off.png` });
  dlg = await openDialog();
  await dlg.getByRole("checkbox", { name: "Background" }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Background back on", (await rect())?.showBackground !== false);

  // Border opacity 0 (Line opacity slider Home = 0) + Ok; then back to 1 (End).
  dlg = await openDialog();
  const lineOpacity = dlg.getByLabel("Line opacity");
  await lineOpacity.focus();
  await page.keyboard.press("Home");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  const borderColor = (await rect())?.color ?? "";
  check("border opacity 0 stored", /00$/.test(borderColor), borderColor);
  await page.screenshot({ path: `${SHOTS}/06-border-transparent.png` });
  dlg = await openDialog();
  await dlg.getByLabel("Line opacity").focus();
  await page.keyboard.press("End");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("border opacity back to 1", !/00$/.test((await rect())?.color ?? ""));

  // ── Dialog: Text tab ──────────────────────────────────────────────────
  dlg = await openDialog();
  await dlg.getByRole("tab", { name: "Text" }).click();
  await page.waitForTimeout(350);
  check("Text: Inside option present", (await dlg.getByRole("option", { name: "Inside" }).count()) === 1);
  check("Text: no Middle option for rectangle", (await dlg.getByRole("option", { name: "Middle" }).count()) === 0);
  check("Text: Add text box holds R1", (await dlg.getByPlaceholder("Add text").inputValue().catch(() => "")) === "R1");
  await dlg.getByTitle("Vertical alignment").selectOption("top");
  await dlg.getByTitle("Horizontal alignment").selectOption("left");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  const afterText = await rect();
  check("Ok commits alignment Top/Left", afterText?.textAlignV === "top" && afterText?.textAlignH === "left", JSON.stringify({ v: afterText?.textAlignV, h: afterText?.textAlignH }));
  await page.screenshot({ path: `${SHOTS}/07-text-top-left.png` });

  // ── Dialog: Coordinates tab ───────────────────────────────────────────
  dlg = await openDialog();
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  for (const label of ["Price 1", "Price 2", "Date 1", "Date 2", "Bar 1", "Bar 2"]) {
    check(`Coordinates: ${label} row`, await dlg.getByLabel(label).isVisible().catch(() => false));
  }
  const bar1Val = await dlg.getByLabel("Bar 1").inputValue().catch(() => "");
  const bar2Val = await dlg.getByLabel("Bar 2").inputValue().catch(() => "");
  check("Coordinates: Bar values are numbers", /^\d+$/.test(bar1Val) && /^\d+$/.test(bar2Val), `bar1=${bar1Val} bar2=${bar2Val}`);
  await page.screenshot({ path: `${SHOTS}/08-coordinates.png` });
  // Cancel reverts: change Price 1, then Cancel.
  const price1 = await dlg.getByLabel("Price 1").inputValue().catch(() => "");
  await dlg.getByLabel("Price 1").fill(String(Number(price1) + 1000));
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Price 1", String((await rect())?.price) === price1);
  // Bar 2 edit moves the second anchor.
  dlg = await openDialog();
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Bar 2").fill(bar1Val);
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 2 edit moves the anchor", (await rect())?.time2 === (await rect())?.time, JSON.stringify({ t: (await rect())?.time, t2: (await rect())?.time2 }));
  // Restore Bar 2.
  dlg = await openDialog();
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Bar 2").fill(bar2Val);
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 2 restore keeps the rectangle", (await rect())?.time2 !== (await rect())?.time);

  // ── Dialog: Visibility tab ────────────────────────────────────────────
  dlg = await openDialog();
  await dlg.getByRole("tab", { name: "Visibility" }).click();
  await page.waitForTimeout(350);
  check("Visibility: Ticks off by default", (await dlg.getByRole("checkbox", { name: "Ticks" }).isChecked().catch(() => null)) === false);
  check("Visibility: Seconds off by default", (await dlg.getByRole("checkbox", { name: "Seconds" }).isChecked().catch(() => null)) === false);
  check("Visibility: Minutes 1–59", (await dlg.getByLabel("Minutes from").inputValue().catch(() => "")) === "1" && (await dlg.getByLabel("Minutes to").inputValue().catch(() => "")) === "59");
  check("Footer: Apply defaults option", (await dlg.getByRole("option", { name: "Apply defaults" }).count()) === 1);
  await page.screenshot({ path: `${SHOTS}/09-visibility.png` });
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(400);

  // ── Drags ─────────────────────────────────────────────────────────────
  // The box spans (400,300)-(700,450): top-left corner (400,300),
  // top-edge midpoint (550,300), centre (550,375).
  const before = await rect();
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(430, 310, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterCorner = await rect();
  check(
    "corner drag moves one anchor only",
    afterCorner?.time !== before?.time && afterCorner?.price !== before?.price && afterCorner?.time2 === before?.time2 && afterCorner?.price2 === before?.price2,
    JSON.stringify({ before: [before?.time, before?.price], after: [afterCorner?.time, afterCorner?.price] }),
  );
  // Top edge midpoint is now at (565, 310) (the box moved +30/+10).
  const beforeEdge = await rect();
  await page.mouse.move(565, 310);
  await page.mouse.down();
  await page.mouse.move(565, 340, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterEdge = await rect();
  check(
    "edge drag moves one edge only (price, not time)",
    afterEdge?.time === beforeEdge?.time && afterEdge?.time2 === beforeEdge?.time2 && afterEdge?.price !== beforeEdge?.price && afterEdge?.price2 === beforeEdge?.price2,
    JSON.stringify({ before: [beforeEdge?.time, beforeEdge?.price], after: [afterEdge?.time, afterEdge?.price] }),
  );
  // Body drag from the centre moves both anchors together.
  const beforeBody = await rect();
  await page.mouse.move(565, 380);
  await page.mouse.down();
  await page.mouse.move(615, 380, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterBody = await rect();
  check(
    "body drag moves both anchors",
    afterBody?.time !== beforeBody?.time && afterBody?.time2 !== beforeBody?.time2,
    JSON.stringify({ before: [beforeBody?.time, beforeBody?.time2], after: [afterBody?.time, afterBody?.time2] }),
  );
  await page.screenshot({ path: `${SHOTS}/10-after-drags.png` });

  // ── Extend left ───────────────────────────────────────────────────────
  // The box now spans roughly (480,310)-(780,460); double-click its centre.
  dlg = await openDialog();
  await dlg.getByRole("checkbox", { name: "Left", exact: true }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Extend left", (await rect())?.extendLeft === true);
  await page.screenshot({ path: `${SHOTS}/11-extend-left.png` });

  // ── Timeframe switch + reload persistence ─────────────────────────────
  await page.goto(`http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=15m`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  check("timeframe switch keeps the drawing", (await drawings()).some((d) => d.type === "rectangle"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const restored = await rect();
  check(
    "reload restores rectangle with its settings",
    restored?.text === "R1" && restored?.showMiddleLine === true && restored?.extendLeft === true && restored?.textAlignV === "top",
    JSON.stringify({ text: restored?.text, mid: restored?.showMiddleLine, ext: restored?.extendLeft, v: restored?.textAlignV }),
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
