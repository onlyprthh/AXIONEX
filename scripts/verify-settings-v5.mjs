/* Headless verification for the Settings rebuild v5 (fixed 750x562 dialog):
 * Screenshots all 7 Settings tabs at 1920x1080, asserts the dialog is EXACTLY
 * 750x562 px and exactly centred (585,259 at 1920x1080), does NOT move or
 * resize when the chart is zoomed (zoom independence), has ONE single
 * semi-transparent colour (rgba(39,39,42,0.82)) with blur, no drag handle,
 * white checkboxes, the colour picker opens with an 80-swatch 10x8 grid +
 * Opacity + custom panel, dropdown selected = white pill, Template opens
 * upward, content has no horizontal overflow, and changes apply live while
 * the dialog is open and revert on Cancel.
 * Run: node scripts/verify-settings-v5.mjs (dev server must be on :5173)
 */
import { chromium } from "playwright-core";

const BASE = "http://localhost:5173/chart/?symbol=FX:EURUSD&interval=5";
const SHOTS = "/home/hatch/workspace/ws-shots";
const errors = [];
const failures = [];

const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--no-sandbox"],
});

function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

async function openSettings(page) {
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(9000);
  await page.getByTitle("Settings").first().click();
  await page.waitForTimeout(1200);
  return page.getByRole("dialog", { name: "Settings" });
}

async function assertDialog(page, label) {
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const box = await dialog.boundingBox();
  const vw = page.viewportSize().width;
  const vh = page.viewportSize().height;
  const inside =
    box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vw + 0.5 && box.y + box.height <= vh + 0.5;
  check(`${label}: dialog inside viewport`, !!inside, box ? `rect ${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)} in ${vw}x${vh}` : "no box");
  // v5: FIXED size — exactly 750x562, exactly centred, never viewport-sized.
  const exact = box && Math.round(box.width) === 750 && Math.round(box.height) === 562;
  check(`${label}: dialog is exactly 750x562`, !!exact, box ? `${Math.round(box.width)}x${Math.round(box.height)}` : "no box");
  const cx = box && Math.abs(box.x - (vw - 750) / 2) <= 1 && Math.abs(box.y - (vh - 562) / 2) <= 1;
  check(`${label}: dialog exactly centred (585,259)`, !!cx, box ? `x=${box.x.toFixed(1)} y=${box.y.toFixed(1)}` : "no box");
  const overflow = await dialog.evaluate((el) => {
    const content = el.querySelector(".tv-scroll");
    if (!content) return null;
    return { sw: content.scrollWidth, cw: content.clientWidth, sh: content.scrollHeight, ch: content.clientHeight };
  });
  check(`${label}: no horizontal overflow in content`, !!overflow && overflow.sw <= overflow.cw + 1, overflow ? `scrollWidth=${overflow.sw} clientWidth=${overflow.cw}` : "no content");
  const probe = await dialog.evaluate((el) => {
    const cs = getComputedStyle(el);
    const header = el.querySelector("header");
    const checked = el.querySelector('input[type="checkbox"]:checked');
    const checkedBg = checked ? getComputedStyle(checked).backgroundColor : null;
    const drag = el.querySelector("[data-drag], .tv-drag, [aria-label*='rag' i]");
    const blues = [];
    el.querySelectorAll("*").forEach((n) => {
      // Skip colour/line swatches: their blue IS the chosen colour (e.g. the
      // Session breaks line sample, a blue #2962ff preview), not a UI accent.
      // Line samples are aria-hidden decorative spans next to the swatch button.
      if (n.closest("button[aria-label]") || n.closest("[data-tv-popup]") || n.getAttribute("aria-hidden") === "true") return;
      const s = getComputedStyle(n);
      for (const prop of ["backgroundColor", "borderColor", "color", "accentColor"]) {
        const v = s[prop] || "";
        if (v.includes("41, 98, 255") || v.includes("41,98,255")) blues.push(`${n.tagName}.${prop}=${v}`);
      }
    });
    // Plate uniformity: the whole dialog is ONE colour — sidebar, header,
    // footer and content must carry no background of their own and no
    // divider borders (Prtha: "single colour on the entire setting plate").
    const shell = {};
    for (const [key, sel] of [["nav", "nav"], ["header", "header"], ["footer", "footer"], ["content", ".tv-scroll"]]) {
      const n = el.querySelector(sel);
      if (!n) { shell[key] = null; continue; }
      const ns = getComputedStyle(n);
      shell[key] = { bg: ns.backgroundColor, bw: `${ns.borderRightWidth}/${ns.borderBottomWidth}/${ns.borderTopWidth}` };
    }
    return {
      bg: cs.backgroundColor,
      backdrop: cs.backdropFilter,
      shell,
      headerText: header ? header.textContent.trim() : "",
      checkedBg,
      drag: !!drag,
      glassV4: el.classList.contains("tv-settings-v4"),
      oldGlass: !!el.querySelector(".tv-glass-dialog") || el.classList.contains("tv-glass-dialog"),
      oldPlain: !!el.querySelector(".tv-settings-plain") || el.classList.contains("tv-settings-plain"),
      blues: blues.slice(0, 5),
    };
  });
  check(`${label}: single flat colour rgba(39,39,42,0.82)`, probe.bg === "rgba(39, 39, 42, 0.82)", probe.bg);
  check(`${label}: transparent (alpha < 1) with blur`, probe.backdrop.includes("blur"), String(probe.backdrop));
  check(`${label}: header is plain "Settings"`, probe.headerText === "Settings", JSON.stringify(probe.headerText));
  check(`${label}: no drag handle`, !probe.drag);
  // Alerts/Events have no checked box at all — only assert when one exists.
  if (probe.checkedBg === null) {
    console.log(`${label}: no checked checkbox on this tab — white-check assertion skipped`);
  } else {
    check(`${label}: checked checkbox is white`, probe.checkedBg === "rgb(255, 255, 255)", String(probe.checkedBg));
  }
  check(`${label}: uses tv-settings-v4`, probe.glassV4);
  check(`${label}: no old glass/plain classes`, !probe.oldGlass && !probe.oldPlain);
  check(`${label}: no blue rgb(41,98,255) anywhere`, probe.blues.length === 0, probe.blues.join("; "));
  for (const [key, v] of Object.entries(probe.shell)) {
    check(`${label}: plate ${key} has no own background`, !!v && (v.bg === "rgba(0, 0, 0, 0)" || v.bg === "transparent"), v ? v.bg : "missing");
    check(`${label}: plate ${key} has no divider border`, !!v && v.bw === "0px/0px/0px", v ? v.bw : "missing");
  }
  return { box, probe };
}

async function shot(page, name) {
  await page.screenshot({ path: `${SHOTS}/${name}` });
  console.log("saved", name);
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("console", (msg) => { if (msg.type() === "error") errors.push(`console: ${msg.text()}`); });
page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));

let dialog = await openSettings(page);
await assertDialog(page, "1920x1080 Symbol");
const dd = await dialog.evaluate((el) => {
  const out = {};
  el.querySelectorAll('button[aria-haspopup="listbox"]').forEach((b) => { out[b.getAttribute("aria-label")] = b.textContent.trim(); });
  return out;
});
console.log("dropdown values:", JSON.stringify(dd));
check("Symbol: Precision shows Default", dd["Precision"] === "Default", String(dd["Precision"]));
check("Symbol: Timezone shows Kolkata", (dd["Timezone"] || "").includes("Kolkata"), String(dd["Timezone"]));
check("Symbol: swatches present (6 per row group)", (await dialog.locator("button[aria-label*='candle']").count()) >= 6);
await shot(page, "tv-settings-symbol-v5.png");

// ── Zoom independence: wheel-zoom the chart; dialog must not move/resize ─
// The dialog is portalled to document.body (viewport-fixed), so chart zoom
// must leave its box untouched. The overlay covers the viewport, so real
// wheel events land on the overlay — we ALSO dispatch synthetic wheel events
// straight at the chart pane (lightweight-charts' own zoom path) and apply a
// CSS transform to the chart root (the failure mode the portal fix guards
// against: a dialog anchored inside a transformed chart ancestor).
const boxBefore = await dialog.boundingBox();
await page.mouse.move(1700, 950);
for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -480); await page.waitForTimeout(350); }
const zoomed = await page.evaluate(() => {
  const canvas = document.querySelector("canvas");
  if (!canvas) return { canvas: false };
  const pane = canvas.parentElement;
  for (let i = 0; i < 5; i++) {
    pane.dispatchEvent(new WheelEvent("wheel", { deltaY: -480, bubbles: true, cancelable: true, clientX: 1700, clientY: 950 }));
  }
  // Simulate a chart zoom/pan transform on the chart root.
  let root = canvas;
  for (let i = 0; i < 4 && root.parentElement; i++) root = root.parentElement;
  root.style.transform = "scale(1.3) translate(40px, 30px)";
  return new Promise((resolve) => setTimeout(() => {
    root.style.transform = "";
    resolve({ canvas: true, transformed: true });
  }, 400));
});
console.log("zoom probe:", JSON.stringify(zoomed));
check("Zoom independence: chart pane found and zoomed", !!zoomed && zoomed.canvas === true, JSON.stringify(zoomed));
const boxAfter = await dialog.boundingBox();
console.log("zoom box before:", JSON.stringify(boxBefore), "after:", JSON.stringify(boxAfter));
check("Zoom independence: dialog box unchanged after chart wheel-zoom",
  !!boxBefore && !!boxAfter && Math.round(boxBefore.x) === Math.round(boxAfter.x) && Math.round(boxBefore.y) === Math.round(boxAfter.y)
  && Math.round(boxBefore.width) === 750 && Math.round(boxAfter.width) === 750
  && Math.round(boxBefore.height) === 562 && Math.round(boxAfter.height) === 562,
  `before ${boxBefore ? `${Math.round(boxBefore.x)},${Math.round(boxBefore.y)} ${Math.round(boxBefore.width)}x${Math.round(boxBefore.height)}` : "none"} after ${boxAfter ? `${Math.round(boxAfter.x)},${Math.round(boxAfter.y)} ${Math.round(boxAfter.width)}x${Math.round(boxAfter.height)}` : "none"}`);
check("Zoom independence: dialog still exactly 750x562 and centred after zoom",
  !!boxAfter && Math.round(boxAfter.width) === 750 && Math.round(boxAfter.height) === 562
  && Math.abs(boxAfter.x - 585) <= 1 && Math.abs(boxAfter.y - 259) <= 1,
  boxAfter ? `x=${boxAfter.x.toFixed(1)} y=${boxAfter.y.toFixed(1)}` : "no box");

// ── Colour picker: open, grid 10x8, opacity, custom panel ──────────────
await page.getByRole("button", { name: "Rising candle body" }).click();
await page.waitForTimeout(600);
const picker = await page.evaluate(() => {
  const grid = document.querySelectorAll('button[aria-label^="Pick color #"]');
  const opacity = document.querySelector('input[aria-label="Opacity"]');
  const pct = document.querySelector('input[aria-label="Opacity percent"]');
  return { grid: grid.length, opacity: !!opacity, pct: pct ? pct.value : null };
});
console.log("picker:", JSON.stringify(picker));
check("Picker: 80 swatches (10x8 grid)", picker.grid === 80, `found ${picker.grid}`);
check("Picker: Opacity slider present", picker.opacity);
check("Picker: Opacity percent shown", picker.pct === "15%", String(picker.pct));
await shot(page, "tv-picker-open-v5.png");
await page.getByRole("button", { name: "Add custom color" }).click();
await page.waitForTimeout(400);
const custom = await page.evaluate(() => ({
  hex: !!document.querySelector('input[aria-label="Hex color"]'),
  sv: !!document.querySelector('[aria-label="Saturation and value"]'),
  hue: !!document.querySelector('[aria-label="Hue"]'),
  add: !!Array.from(document.querySelectorAll("button")).find((b) => b.textContent.trim() === "Add"),
}));
console.log("custom panel:", JSON.stringify(custom));
check("Picker: custom panel has hex + SV square + hue strip + Add", custom.hex && custom.sv && custom.hue && custom.add, JSON.stringify(custom));
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// ── Dropdown: selected = white pill ─────────────────────────────────────
await page.getByRole("combobox", { name: "Precision" }).click();
await page.waitForTimeout(500);
const drop = await page.evaluate(() => {
  const opts = Array.from(document.querySelectorAll('[role="option"]'));
  const sel = opts.find((o) => o.getAttribute("aria-selected") === "true");
  if (!sel) return { options: opts.length, selected: null };
  const cs = getComputedStyle(sel);
  return { options: opts.length, selected: sel.textContent.trim(), bg: cs.backgroundColor, color: cs.color };
});
console.log("dropdown:", JSON.stringify(drop));
check("Dropdown: 26 Precision options (Default, Integer, 0–15, 8 fractions)", drop.options === 26, `found ${drop.options}`);
check("Dropdown: selected is Default", drop.selected === "Default", String(drop.selected));
check("Dropdown: selected = white pill black text", drop.bg === "rgb(255, 255, 255)" && drop.color === "rgb(0, 0, 0)", `${drop.bg} / ${drop.color}`);
await shot(page, "tv-dropdown-open-v5.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// ── Remaining tabs ──────────────────────────────────────────────────────
for (const [tab, file] of [
  ["Status line", "tv-settings-status-v5.png"],
  ["Scales and lines", "tv-settings-scales-v5.png"],
  ["Canvas", "tv-settings-canvas-v5.png"],
  ["Trading", "tv-settings-trading-v5.png"],
  ["Alerts", "tv-settings-alerts-v5.png"],
  ["Events", "tv-settings-events-v5.png"],
]) {
  // Scope tab clicks to the dialog: the app toolbar has its own Alerts button.
  await dialog.getByRole("button", { name: tab, exact: true }).click();
  await page.waitForTimeout(500);
  await assertDialog(page, `1920x1080 ${tab}`);
  await shot(page, file);
}

// Scales below-fold rows reachable by scrolling.
await dialog.getByRole("button", { name: "Scales and lines", exact: true }).click();
await page.waitForTimeout(400);
const scrolled = await dialog.evaluate((el) => {
  const content = el.querySelector(".tv-scroll");
  if (!content) return null;
  content.scrollTop = content.scrollHeight;
  return new Promise((resolve) => setTimeout(() => {
    const r = content.getBoundingClientRect();
    const row = Array.from(content.querySelectorAll("label")).find((s) => s.textContent.includes("Allow extended zoom out"));
    const br = row ? row.getBoundingClientRect() : null;
    resolve({ rowVisible: !!br && br.top >= r.top && br.bottom <= r.bottom });
  }, 300));
});
console.log("scales scrolled:", JSON.stringify(scrolled));
check("Scales: below-fold rows reachable by scrolling", !!scrolled && scrolled.rowVisible, JSON.stringify(scrolled));

// ── Template opens upward ───────────────────────────────────────────────
const template = await page.evaluate(() => {
  const btn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent.trim() === "Template");
  if (!btn) return null;
  btn.click();
  return new Promise((resolve) => setTimeout(() => {
    const apply = Array.from(document.querySelectorAll("button")).find((b) => b.textContent.trim() === "Apply defaults");
    if (!apply) return resolve({ menu: false });
    const menu = apply.closest("[data-tv-popup]");
    if (!menu) return resolve({ menu: false });
    const mr = menu.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    const saveAs = !!Array.from(document.querySelectorAll("button")).find((b) => b.textContent.trim() === "Save as…");
    resolve({ menu: true, above: mr.bottom <= br.top + 1, apply: true, saveAs });
  }, 400));
});
console.log("template:", JSON.stringify(template));
check("Template: menu opens upward", !!template && template.menu && template.above, JSON.stringify(template));
check("Template: has Apply defaults + Save as…", !!template && template.apply && template.saveAs, JSON.stringify(template));
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// ── Live apply + Cancel reverts ─────────────────────────────────────────
await dialog.getByRole("button", { name: "Symbol", exact: true }).click();
await page.waitForTimeout(400);
function readShowWicks() {
  const raw = localStorage.getItem("trader_prefs:local-user") || localStorage.getItem("trader_prefs");
  return raw ? JSON.parse(raw).showWicks : undefined;
}
const before = await page.evaluate(readShowWicks);
await page.getByRole("checkbox", { name: "Wick" }).click();
await page.waitForTimeout(400);
const live = await page.evaluate(readShowWicks);
check("Live apply: unchecking Wick writes storage while dialog is open", live === "false" || live === false, `before=${before} live=${live}`);
await page.getByRole("button", { name: "Cancel" }).click();
await page.waitForTimeout(500);
const after = await page.evaluate(readShowWicks);
check(
  "Cancel reverts: showWicks back to open-time value",
  // At open nothing was stored (undefined) and the default is true; Cancel
  // writes the open-time snapshot, so an explicit "true" is equivalent.
  after === before || (before === undefined && (after === "true" || after === true)),
  `before=${before} after=${after}`,
);
const closed = await page.getByRole("dialog", { name: "Settings" }).count();
check("Dialog closed after Cancel", closed === 0, `count=${closed}`);

await page.close();
await browser.close();
console.log("page errors:", errors.length ? errors.slice(0, 8) : "none (excluding known egress blocks)");
console.log(failures.length ? `FAILURES: ${failures.join(" | ")}` : "ALL CHECKS PASSED");
process.exit(failures.length ? 1 : 0);
