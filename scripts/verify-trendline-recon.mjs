// Trendline reconstruction verification — live-TV settings (28 Nov 2026).
// Run: node scripts/verify-trendline-recon.mjs
// Self-contained: spawns its own demo server on :5179 (VITE_DATA_PROVIDERS=demo),
// then kills it. Uses BTCUSD (demo has no forex candles).
// Checks, against the owner's marked trendline on live TradingView:
//  - 4 tabs Style / Text / Coordinates / Visibility, no Inputs tab
//  - Style: Left/Right end (Normal/Arrow), Middle point, Price labels,
//    line opacity, 7 stats rows in TV order + Stats position incl. Auto
//  - Text: NO Background/Border rows (TV has neither), text opacity slider,
//    font sizes 8–40, dialog-only text (NO "+ Add text" on the chart)
//  - Coordinates: Bar 1 / Bar 2 rows with live values
//  - Visibility: Ticks off, Seconds off + range disabled, Minutes 1–59
//  - Footer Template menu: "Apply defaults" option; floating toolbar
//    Templates button opens Save as… / Apply defaults
//  - Ok commits, Cancel reverts, reload restores (autosave).
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import fs from "node:fs";

const REPO = "/home/hatch/workspace/TradingView-testmain";
const DEMO_PORT = 5179;
const BASE = `http://localhost:${DEMO_PORT}/chart/?symbol=BTCUSD&interval=5m`;
const SHOTS = "/home/hatch/workspace/ws-shots/trendline-recon";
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  const errors = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${String(err).slice(0, 200)}`));
  page.on("console", (msg) => { if (msg.type() === "error") errors.push(`console: ${msg.text().slice(0, 200)}`); });
  const drawings = () => page.evaluate(() => JSON.parse(localStorage.getItem("oc_drawings_BTCUSD") ?? "[]"));

  log("step: goto " + BASE);
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(9000);
  await page.evaluate(() => localStorage.removeItem("oc_drawings_BTCUSD"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  check("chart loads", await page.evaluate(() => document.body.innerText.includes("BTCUSD")));

  // ── Draw ──────────────────────────────────────────────────────────────
  await page.mouse.click(700, 450);
  await page.keyboard.press("Alt+T");
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(700, 350, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  let ds = await drawings();
  check("trendline drawn", ds.some((d) => d.type === "trendline"), JSON.stringify(ds.map((d) => d.type)));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-selected.png` });

  // ── Floating toolbar ──────────────────────────────────────────────────
  const floatingToolbar = page.getByRole("toolbar", { name: "Drawing toolbar" });
  const toolbar = floatingToolbar.getByRole("button", { name: "Templates" });
  check("floating toolbar: Templates button present", await toolbar.isVisible().catch(() => false));
  if (await toolbar.isVisible().catch(() => false)) {
    await toolbar.click();
    await page.waitForTimeout(400);
    check("floating toolbar: Templates menu shows Save as…", await page.getByText("Save as…").isVisible().catch(() => false));
    check("floating toolbar: Templates menu shows Apply defaults", await page.getByText("Apply defaults").isVisible().catch(() => false));
    await page.screenshot({ path: `${SHOTS}/02-templates-menu.png` });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }

  // ── Dialog: Style tab ─────────────────────────────────────────────────
  await page.mouse.dblclick(550, 325);
  const dlg = page.getByRole("dialog", { name: "Trendline settings" });
  await dlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  check("dialog opens", await dlg.isVisible().catch(() => false));
  check("dialog has no Inputs tab", (await dlg.getByRole("tab", { name: "Inputs" }).count()) === 0);
  for (const tab of ["Style", "Text", "Coordinates", "Visibility"]) {
    check(`tab "${tab}" present`, await dlg.getByRole("tab", { name: tab, exact: true }).isVisible().catch(() => false));
  }
  check("Style: Left end select", await dlg.getByLabel("Left end").isVisible().catch(() => false));
  check("Style: Right end select", await dlg.getByLabel("Right end").isVisible().catch(() => false));
  check("Style: Middle point toggle", await dlg.getByRole("checkbox", { name: "Middle point" }).isVisible().catch(() => false));
  check("Style: Price labels toggle", await dlg.getByRole("checkbox", { name: "Price labels" }).isVisible().catch(() => false));
  check("Style: Line opacity slider", await dlg.getByLabel("Line opacity").isVisible().catch(() => false));
  await dlg.getByRole("checkbox", { name: "Show statistics" }).click();
  await page.waitForTimeout(300);
  for (const row of ["Price range", "Percent change", "Change in pips", "Bars range", "Date/time range", "Distance", "Angle"]) {
    check(`Style: stats row "${row}"`, await dlg.getByRole("checkbox", { name: row }).isVisible().catch(() => false));
  }
  // Options of a closed <select> are not "visible" — check presence instead.
  check("Style: Stats position has Auto", (await dlg.locator('select[aria-label="Stats position"] option[value="auto"]').count()) === 1);
  check("Style: Always show stats toggle", await dlg.getByRole("checkbox", { name: "Always show stats" }).isVisible().catch(() => false));
  await page.screenshot({ path: `${SHOTS}/03-style.png` });
  // Cancel reverts the stats toggle.
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  ds = await drawings();
  check("Cancel reverts stats", ds.find((d) => d.type === "trendline")?.showStats !== true);

  // ── Dialog: Text tab ──────────────────────────────────────────────────
  await page.mouse.dblclick(550, 325);
  await page.waitForTimeout(600);
  await dlg.getByRole("tab", { name: "Text" }).click();
  await page.waitForTimeout(350);
  check("Text: NO Background row (TV has none)", (await dlg.getByLabel("Background").count()) === 0);
  check("Text: NO Border row (TV has none)", (await dlg.getByLabel("Border").count()) === 0);
  check("Text: text opacity slider", await dlg.getByLabel("Text opacity").isVisible().catch(() => false));
  const fontSize = dlg.getByLabel("Font size");
  check("Text: font size select", await fontSize.isVisible().catch(() => false));
  const fontOptions = await fontSize.locator("option").allTextContents().catch(() => []);
  check("Text: font sizes 8–40 incl. 40, no 48", fontOptions.includes("40") && !fontOptions.includes("48"), fontOptions.join(","));
  await dlg.getByPlaceholder("Add text").fill("QM");
  await page.screenshot({ path: `${SHOTS}/04-text.png` });
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(600);
  ds = await drawings();
  check("Text: dialog text saved", ds.find((d) => d.type === "trendline")?.text === "QM", JSON.stringify(ds.find((d) => d.type === "trendline")?.text));
  await page.screenshot({ path: `${SHOTS}/05-text-on-chart.png` });

  // ── Dialog: Coordinates tab ───────────────────────────────────────────
  await page.mouse.dblclick(550, 325);
  await page.waitForTimeout(600);
  await dlg.getByRole("tab", { name: "Coordinates" }).click();
  await page.waitForTimeout(350);
  const bar1 = dlg.getByLabel("Bar 1");
  const bar2 = dlg.getByLabel("Bar 2");
  check("Coordinates: Bar 1 row", await bar1.isVisible().catch(() => false));
  check("Coordinates: Bar 2 row", await bar2.isVisible().catch(() => false));
  const bar1Val = await bar1.inputValue().catch(() => "");
  const bar2Val = await bar2.inputValue().catch(() => "");
  check("Coordinates: Bar values are numbers", /^\d+$/.test(bar1Val) && /^\d+$/.test(bar2Val), `bar1=${bar1Val} bar2=${bar2Val}`);
  await page.screenshot({ path: `${SHOTS}/06-coordinates.png` });

  // ── Dialog: Visibility tab ────────────────────────────────────────────
  await dlg.getByRole("tab", { name: "Visibility" }).click();
  await page.waitForTimeout(350);
  check("Visibility: Ticks off by default", (await dlg.getByRole("checkbox", { name: "Ticks" }).isChecked().catch(() => null)) === false);
  const seconds = dlg.getByRole("checkbox", { name: "Seconds" });
  check("Visibility: Seconds off by default", (await seconds.isChecked().catch(() => null)) === false);
  check("Visibility: Seconds range disabled while off", await dlg.getByLabel("Seconds from").isDisabled().catch(() => false));
  check("Visibility: Minutes 1–59", (await dlg.getByLabel("Minutes from").inputValue().catch(() => "")) === "1" && (await dlg.getByLabel("Minutes to").inputValue().catch(() => "")) === "59");
  check("Visibility: Hours 1–24", (await dlg.getByLabel("Hours to").inputValue().catch(() => "")) === "24");
  check("Visibility: Days 1–366", (await dlg.getByLabel("Days to").inputValue().catch(() => "")) === "366");
  await page.screenshot({ path: `${SHOTS}/07-visibility.png` });
  // Footer Template menu.
  check("Footer: Apply defaults option", (await dlg.getByRole("option", { name: "Apply defaults" }).count()) === 1);
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(400);

  // ── No inline text on the chart ───────────────────────────────────────
  await page.mouse.click(665, 325);
  await page.waitForTimeout(600);
  const editorVisible = await page.locator("textarea").first().isVisible().catch(() => false);
  check("NO inline editor opens on trendline label click", !editorVisible);

  // ── Stats + price labels on the chart ─────────────────────────────────
  await page.mouse.dblclick(550, 325);
  await page.waitForTimeout(600);
  await dlg.getByRole("checkbox", { name: "Show statistics" }).click();
  await dlg.getByRole("checkbox", { name: "Middle point" }).click();
  await dlg.getByRole("checkbox", { name: "Price labels" }).click();
  await dlg.getByRole("button", { name: "Ok" }).click();
  await page.waitForTimeout(700);
  ds = await drawings();
  const tl = ds.find((d) => d.type === "trendline");
  check("Ok commits stats + middle point + price labels", tl?.showStats === true && tl?.middlePoint === true && tl?.showPriceLabels === true, JSON.stringify({ s: tl?.showStats, m: tl?.middlePoint, p: tl?.showPriceLabels }));
  await page.screenshot({ path: `${SHOTS}/08-stats-midpoint-labels.png` });

  // ── Persistence across reload ─────────────────────────────────────────
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  ds = await drawings();
  const restored = ds.find((d) => d.type === "trendline");
  check("reload restores trendline with text + stats", restored?.text === "QM" && restored?.showStats === true, JSON.stringify({ t: restored?.text, s: restored?.showStats }));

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
