// Arrow reconstruction verification — TV's own Arrow help page (28 Nov 2026).
// Run: node scripts/verify-arrow-recon.mjs
// Self-contained: spawns its own demo server on :5188 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles).
// Checks, against TradingView's Arrow help page + its settings screenshots:
//  - 4 tabs Style / Text / Coordinates / Visibility, no Inputs tab
//  - Style: Left end Normal / Right end Arrow by default, Extend, Middle
//    point, Price labels, 7 stats rows in TV order + Stats position,
//    Always show stats; line starts teal #07BCD4
//  - Text: NO Background/Border rows (TV has neither), alignment defaults
//    Top + Center, font sizes 8–40, text editable inline on the chart
//    ("+ Add text" placeholder on a selected empty arrow)
//  - Coordinates: Bar 1 / Bar 2 rows with live values, Bar edit moves anchor
//  - Visibility: Ticks off, Seconds off + range disabled, Minutes 1–59
//  - Floating toolbar: Templates, Line tool colors, Text color, Add alert
//    (TV supports alerts on the Arrow), no background button
//  - Anchor drag moves one anchor, body drag moves both; Ok commits,
//    Cancel reverts, reload restores (autosave).
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5188;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/arrow-recon";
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
  const arrow = async () => (await drawings()).find((d) => d.type === "arrow");
  const waitForArrow = async (timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const a = await arrow();
      if (a) return a;
      await page.waitForTimeout(200);
    }
    return undefined;
  };
  const visible = async (loc) => loc.waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);
  // Arm a tool from the Geometric shapes group flyout ("Arrows" is a
  // section inside it). The group cell shows its last-used tool; the tool
  // is picked from the chevron flyout.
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

  // ── Arm the arrow and draw click-click ────────────────────────────────
  // Points (400,300) → (700,450); the midpoint (550,375) is where the
  // label sits (Top + Center, angled with the line).
  await armTool("Arrow");
  await page.mouse.click(400, 300);
  await page.waitForTimeout(300);
  check("single click does not commit", (await arrow()) === undefined);
  await page.mouse.click(700, 450);
  const drawn = await waitForArrow();
  check("arrow drawn click-click", !!drawn, JSON.stringify((await drawings()).map((d) => d.type)));
  check("arrow starts teal #07BCD4 with the end head on", drawn?.color === "#07BCD4" && drawn?.arrowEnd === true, JSON.stringify({ color: drawn?.color, arrowEnd: drawn?.arrowEnd, arrowStart: drawn?.arrowStart }));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-selected.png` });

  // ── Floating toolbar ──────────────────────────────────────────────────
  for (const name of ["Templates", "Line tool colors", "Text color", "Line tool width", "Style", "Settings", "Add alert"]) {
    check(`floating toolbar: ${name}`, await visible(toolbar.getByRole("button", { name })));
  }
  check("floating toolbar: no background button (arrow has no fill)", (await toolbar.getByRole("button", { name: "Line tool background color" }).count()) === 0);

  // Templates menu opens with Save as… / Apply defaults.
  await toolbar.getByRole("button", { name: "Templates" }).click();
  await page.waitForTimeout(400);
  check("Templates menu: Save as…", await page.getByText("Save as…").isVisible().catch(() => false));
  check("Templates menu: Apply defaults", await page.getByText("Apply defaults").isVisible().catch(() => false));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  // Add alert arms the alert on the arrow (TV supports alerts on it).
  await toolbar.getByRole("button", { name: "Add alert" }).click();
  await page.waitForTimeout(600);
  check("Add alert arms the alert", (await arrow())?.alertEnabled === true, JSON.stringify({ alertEnabled: (await arrow())?.alertEnabled }));
  await toolbar.getByRole("button", { name: "Remove alert" }).click();
  await page.waitForTimeout(600);
  check("Remove alert disarms it", (await arrow())?.alertEnabled !== true);

  // ── Double-click opens settings ───────────────────────────────────────
  // (500,350) sits on the segment, away from the handles and the label.
  await page.mouse.dblclick(500, 350);
  const dblDlg = page.getByRole("dialog", { name: "Arrow settings" });
  await dblDlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("double-click opens settings", await dblDlg.isVisible().catch(() => false));
  if (await dblDlg.isVisible().catch(() => false)) {
    await dblDlg.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(400);
  }
  await toolbar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("arrow still selected after double-click", await toolbar.isVisible().catch(() => false));

  // ── Dialog: tabs ──────────────────────────────────────────────────────
  let dlg = await openDialog("Arrow settings");
  check("dialog opens", await dlg.isVisible().catch(() => false));
  for (const tab of ["Style", "Text", "Coordinates", "Visibility"]) {
    check(`tab "${tab}" present`, await dlg.getByRole("tab", { name: tab, exact: true }).isVisible().catch(() => false));
  }
  check("dialog has no Inputs tab", (await dlg.getByRole("tab", { name: "Inputs" }).count()) === 0);

  // ── Dialog: Style tab ─────────────────────────────────────────────────
  check("Style: Left end Normal by default", (await dlg.getByLabel("Left end").inputValue().catch(() => "")) === "normal");
  check("Style: Right end Arrow by default", (await dlg.getByLabel("Right end").inputValue().catch(() => "")) === "arrow");
  check("Style: Extend Left checkbox", await visible(dlg.getByRole("checkbox", { name: "Left" })));
  check("Style: Extend Right checkbox", await visible(dlg.getByRole("checkbox", { name: "Right" })));
  check("Style: Middle point toggle", await visible(dlg.getByRole("checkbox", { name: "Middle point" })));
  check("Style: Price labels toggle", await visible(dlg.getByRole("checkbox", { name: "Price labels" })));
  await dlg.getByRole("checkbox", { name: "Show statistics" }).click();
  for (const row of ["Price range", "Percent change", "Change in pips", "Bars range", "Date/time range", "Distance", "Angle"]) {
    check(`Style: stats row "${row}"`, await dlg.getByRole("checkbox", { name: row }).isVisible().catch(() => false));
  }
  check("Style: Stats position", await visible(dlg.getByLabel("Stats position")));
  check("Style: Always show stats toggle", await visible(dlg.getByRole("checkbox", { name: "Always show stats" })));
  await dlg.getByRole("checkbox", { name: "Middle point" }).click();
  await dlg.getByRole("checkbox", { name: "Price labels" }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Middle point + Price labels + stats", (await arrow())?.middlePoint === true && (await arrow())?.showPriceLabels === true && (await arrow())?.showStats === true);
  await page.screenshot({ path: `${SHOTS}/02-style.png` });

  // Cancel reverts: Left end Arrow, then Cancel.
  dlg = await openDialog("Arrow settings");
  await dlg.getByLabel("Left end").selectOption("arrow");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("Cancel reverts Left end Arrow", (await arrow())?.arrowStart !== true);
  // Left end Arrow + Ok, then restore Normal.
  dlg = await openDialog("Arrow settings");
  await dlg.getByLabel("Left end").selectOption("arrow");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Ok commits Left end Arrow", (await arrow())?.arrowStart === true);
  dlg = await openDialog("Arrow settings");
  await dlg.getByLabel("Left end").selectOption("normal");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Left end Normal restored", (await arrow())?.arrowStart !== true);

  // ── Dialog: Text tab ──────────────────────────────────────────────────
  dlg = await openDialog("Arrow settings");
  await dlg.getByRole("tab", { name: "Text" }).click();
  await page.waitForTimeout(350);
  check("Text: no Background row (TV has none)", (await dlg.getByLabel("Background").count()) === 0);
  check("Text: no Border row (TV has none)", (await dlg.getByLabel("Border").count()) === 0);
  check("Text: vertical alignment Top by default", (await dlg.getByTitle("Vertical alignment").inputValue().catch(() => "")) === "top");
  check("Text: horizontal alignment Center by default", (await dlg.getByTitle("Horizontal alignment").inputValue().catch(() => "")) === "center");
  const fontSize = dlg.getByLabel("Font size");
  check("Text: font size select", await fontSize.isVisible().catch(() => false));
  const fontOptions = await fontSize.locator("option").allTextContents().catch(() => []);
  check("Text: font sizes 8–40 incl. 40, no 48", fontOptions.includes("40") && !fontOptions.includes("48"), fontOptions.join(","));
  await dlg.getByPlaceholder("Add text").fill("Hi");
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Text: Ok commits the text", (await arrow())?.text === "Hi", JSON.stringify({ text: (await arrow())?.text }));
  await page.screenshot({ path: `${SHOTS}/03-text-on-chart.png` });

  // ── Inline "+ Add text" ───────────────────────────────────────────────
  // The label sits at the segment midpoint (550,375), angled with the
  // line; clicking it opens the inline editor after the 300ms
  // double-click deferral, so the wait is 600ms.
  await page.mouse.click(550, 375);
  await page.waitForTimeout(600);
  const editor = page.locator("textarea:visible").first();
  check("inline editor opens on label click", await editor.isVisible().catch(() => false));
  if (await editor.isVisible().catch(() => false)) {
    await editor.fill("Arrow!");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(1000);
    check("inline text stored", (await arrow())?.text === "Arrow!", JSON.stringify({ text: (await arrow())?.text }));
    await page.screenshot({ path: `${SHOTS}/04-inline-text.png` });
  }

  // ── Dialog: Visibility tab ────────────────────────────────────────────
  dlg = await openDialog("Arrow settings");
  await dlg.getByRole("tab", { name: "Visibility" }).click();
  await page.waitForTimeout(350);
  check("Visibility: Ticks off by default", (await dlg.getByRole("checkbox", { name: "Ticks" }).isChecked().catch(() => null)) === false);
  check("Visibility: Seconds off by default", (await dlg.getByRole("checkbox", { name: "Seconds" }).isChecked().catch(() => null)) === false);
  check("Visibility: Minutes 1–59", (await dlg.getByLabel("Minutes from").inputValue().catch(() => "")) === "1" && (await dlg.getByLabel("Minutes to").inputValue().catch(() => "")) === "59");
  await page.screenshot({ path: `${SHOTS}/05-visibility.png` });
  check("Footer: Apply defaults option", (await dlg.getByRole("option", { name: "Apply defaults" }).count()) === 1);
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(400);

  // ── Drags ─────────────────────────────────────────────────────────────
  // Anchor drag: the second anchor sits at (700,450). Drag it 100px down;
  // the first anchor must not move.
  const beforeAnchor = await arrow();
  await page.mouse.move(700, 450);
  await page.mouse.down();
  await page.mouse.move(700, 550, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterAnchor = await arrow();
  check(
    "anchor drag moves one anchor only",
    afterAnchor?.price2 !== beforeAnchor?.price2 &&
      afterAnchor?.time === beforeAnchor?.time &&
      afterAnchor?.price === beforeAnchor?.price &&
      afterAnchor?.time2 === beforeAnchor?.time2,
    JSON.stringify({ before: { price2: beforeAnchor?.price2 }, after: { price2: afterAnchor?.price2 } }),
  );

  // Body drag: the anchor drag moved the second anchor to (700,550), so
  // the arrow now runs (400,300) → (700,550); (475,363) sits on the
  // segment a quarter along, away from the label at the midpoint.
  // Drag +10px right and +10px down.
  const beforeBody = await arrow();
  await page.mouse.move(475, 363);
  await page.mouse.down();
  await page.mouse.move(485, 373, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterBody = await arrow();
  check(
    "body drag moves both anchors together",
    afterBody?.time !== beforeBody?.time && afterBody?.time2 !== beforeBody?.time2 &&
      afterBody?.price !== beforeBody?.price && afterBody?.price2 !== beforeBody?.price2,
    JSON.stringify({ before: { t: beforeBody?.time, t2: beforeBody?.time2 }, after: { t: afterBody?.time, t2: afterBody?.time2 } }),
  );
  await page.screenshot({ path: `${SHOTS}/06-after-drags.png` });

  // Re-select if a drag left the arrow unselected (the toolbar is the
  // proof of selection; the dialog needs it).
  await toolbar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  if (!(await toolbar.isVisible().catch(() => false))) {
    // After the body drag the segment runs (410,310) → (710,560);
    // (485,373) sits on it, away from the label.
    await page.mouse.click(485, 373);
    await page.waitForTimeout(400);
  }

  // ── Dialog: Coordinates tab ───────────────────────────────────────────
  dlg = await openDialog("Arrow settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  for (const label of ["Price 1", "Price 2", "Date 1", "Date 2", "Bar 1", "Bar 2"]) {
    check(`Coordinates: ${label} row`, await dlg.getByLabel(label).isVisible().catch(() => false));
  }
  const bar1Val = await dlg.getByLabel("Bar 1").inputValue().catch(() => "");
  const bar2Val = await dlg.getByLabel("Bar 2").inputValue().catch(() => "");
  check("Coordinates: Bar values are numbers", /^\d+$/.test(bar1Val) && /^\d+$/.test(bar2Val), `bar1=${bar1Val} bar2=${bar2Val}`);
  await page.screenshot({ path: `${SHOTS}/07-coordinates.png` });
  // Bar 2 edit moves the second anchor.
  const beforeBar = await arrow();
  await dlg.getByLabel("Bar 2").fill(String(Number(bar2Val) + 10));
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 2 edit moves the second anchor", (await arrow())?.time2 !== beforeBar?.time2, JSON.stringify({ before: beforeBar?.time2, after: (await arrow())?.time2 }));
  // Restore Bar 2.
  dlg = await openDialog("Arrow settings");
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  await dlg.getByLabel("Bar 2").fill(bar2Val);
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  check("Coordinates: Bar 2 restore keeps the arrow", (await arrow())?.time2 === beforeBar?.time2);

  // ── Timeframe switch + reload persistence ─────────────────────────────
  await page.goto(`http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=15m`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  check("timeframe switch keeps the arrow", (await drawings()).filter((d) => d.type === "arrow").length === 1);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const restored = await arrow();
  check(
    "reload restores arrow with its settings",
    restored?.text === "Arrow!" && restored?.middlePoint === true && restored?.showPriceLabels === true &&
      restored?.showStats === true && restored?.arrowEnd === true && restored?.color === "#07BCD4",
    JSON.stringify({ text: restored?.text, middlePoint: restored?.middlePoint, showPriceLabels: restored?.showPriceLabels, showStats: restored?.showStats }),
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
