/* Headless verification for the Settings new batch v6 (items 3, 4, 5):
 * 3. Canvas grid-line controls: grid picker opens with Opacity 20% + Line
 *    style (solid/dashed/dotted) and NO Thickness; picking a colour /
 *    opacity / style changes the chart grid live (red pixels sampled from
 *    the chart's own canvases); unchecking a grid direction hides its lines
 *    live and greys out that row's button.
 * 4. Opacity slider: the thumb position IS the value — measured from a
 *    screenshot of the slider (white ring pixels) at 100% (far right edge)
 *    and 20% (near the left); the track is full-width, not the old 120px.
 * 5. Events tab: no visible "Click here to learn more about events" text
 *    link; a grey "?" circle next to the "All ideas" dropdown with tooltip
 *    "Click here to learn more" and href .../43000694285/; rows match the
 *    live-verified list. Also: Canvas Background picker has NO Opacity
 *    section, and the Alerts volume slider still works at 120px.
 * Run: node scripts/verify-dialog-v6.mjs (dev server must be on :5173)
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

async function shot(page, name) {
  await page.screenshot({ path: `${SHOTS}/${name}` });
  console.log("saved", name);
}

/** Count pure-red pixels across every canvas on the page (the chart grid, once set to #ff0000 at 100%). */
async function countRedPixels(page) {
  return await page.evaluate(() => {
    let total = 0;
    for (const cv of document.querySelectorAll("canvas")) {
      const w = cv.width;
      const h = cv.height;
      if (!w || !h || w > 5000 || h > 5000) continue;
      const off = document.createElement("canvas");
      off.width = w;
      off.height = h;
      const ctx = off.getContext("2d");
      if (!ctx) continue;
      try {
        ctx.drawImage(cv, 0, 0);
        const data = ctx.getImageData(0, 0, w, h).data;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] > 220 && data[i + 1] < 100 && data[i + 2] < 100) total++;
        }
      } catch {
        continue;
      }
    }
    return total;
  });
}

/**
 * Measure the opacity thumb's centre from a screenshot clip of the slider:
 * the thumb is a white 12px ring on a dark/checker track, so the centroid of
 * near-white pixels in the clip is the thumb centre. Returns the centre in
 * clip coordinates plus the clip's offset, so callers can compare against
 * the input's bounding box.
 */
async function measureThumb(page, inputBox) {
  const clip = {
    x: Math.max(0, inputBox.x - 4),
    y: Math.max(0, inputBox.y - 2),
    width: inputBox.width + 8,
    height: inputBox.height + 4,
  };
  const buf = await page.screenshot({ clip });
  const dataUrl = `data:image/png;base64,${buf.toString("base64")}`;
  const found = await page.evaluate(async (url) => {
    const img = new Image();
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = rej;
      img.src = url;
    });
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let sumX = 0;
    let n = 0;
    let minX = 1e9;
    let maxX = -1;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) {
          sumX += x;
          n++;
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
        }
      }
    }
    if (!n) return null;
    // Span centre is robust against anti-aliasing skewing the centroid.
    return { centerX: (minX + maxX) / 2, centroid: sumX / n, span: maxX - minX + 1, whitePixels: n, width: c.width };
  }, dataUrl);
  if (!found) return null;
  // Screenshot pixels == CSS pixels here (deviceScaleFactor 1 in headless shell).
  return { ...found, pageX: clip.x + found.centerX };
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("console", (msg) => { if (msg.type() === "error") errors.push(`console: ${msg.text()}`); });
page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));

await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);
await page.getByTitle("Settings").first().click();
await page.waitForTimeout(1200);
const dialog = page.getByRole("dialog", { name: "Settings" });
check("Settings dialog open", (await dialog.count()) === 1);
const box = await dialog.boundingBox();
check("Dialog is fixed 750x562", !!box && Math.round(box.width) === 750 && Math.round(box.height) === 562,
  box ? `${Math.round(box.width)}x${Math.round(box.height)}` : "no box");

// ── Item 3: grid picker ───────────────────────────────────────────────
await dialog.getByRole("button", { name: "Canvas", exact: true }).click();
await page.waitForTimeout(500);
const vGridBtn = dialog.getByRole("button", { name: "Vertical grid lines color" });
const hGridBtn = dialog.getByRole("button", { name: "Horizontal grid lines color" });
const gridBtnBox = await vGridBtn.boundingBox();
check("Grid button is ~70px wide, dark #27282A", !!gridBtnBox && Math.abs(gridBtnBox.width - 70) <= 2,
  gridBtnBox ? `width=${gridBtnBox.width.toFixed(1)}` : "no box");
const gridBtnBg = await vGridBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
check("Grid button background is #27282A", gridBtnBg === "rgb(39, 40, 42)", gridBtnBg);
await vGridBtn.click();
await page.waitForTimeout(600);
const picker = await page.evaluate(() => {
  const pct = document.querySelector('input[aria-label="Opacity percent"]');
  const slider = document.querySelector('input[aria-label="Opacity"]');
  const grid = document.querySelectorAll('button[aria-label^="Pick color #"]').length;
  const text = document.body.innerText;
  return {
    pct: pct ? pct.value : null,
    sliderValue: slider ? slider.value : null,
    sliderWidth: slider ? Math.round(slider.getBoundingClientRect().width) : null,
    grid,
    hasThickness: text.includes("Thickness"),
    hasLineStyle: text.includes("Line style"),
    solid: !!document.querySelector('button[aria-label="Line style Solid"]'),
    dashed: !!document.querySelector('button[aria-label="Line style Dashed"]'),
    dotted: !!document.querySelector('button[aria-label="Line style Dotted"]'),
    solidPressed: document.querySelector('button[aria-label="Line style Solid"]')?.getAttribute("aria-pressed"),
  };
});
console.log("grid picker:", JSON.stringify(picker));
check("Grid picker: Opacity reads 20%", picker.pct === "20%", String(picker.pct));
check("Grid picker: 80-swatch palette", picker.grid === 80, `found ${picker.grid}`);
check("Grid picker: Line style solid/dashed/dotted, solid selected", picker.hasLineStyle && picker.solid && picker.dashed && picker.dotted && picker.solidPressed === "true", JSON.stringify(picker));
check("Grid picker: NO Thickness section", !picker.hasThickness);
check("Grid picker: opacity track is full-width (not the old 120px)", !!picker.sliderWidth && picker.sliderWidth > 160, `width=${picker.sliderWidth}`);
await shot(page, "tv-grid-picker-v6.png");

// ── Item 4: opacity thumb at 100% = far right edge ────────────────────
// Pick pure red, then set opacity to 100% via the percent box.
await page.getByRole("button", { name: "Pick color #ff0000" }).click();
await page.waitForTimeout(300);
await page.fill('input[aria-label="Opacity percent"]', "100%");
await page.waitForTimeout(700);
const pct100 = await page.evaluate(() => document.querySelector('input[aria-label="Opacity percent"]')?.value);
check("Opacity percent reads 100% after typing", pct100 === "100%", String(pct100));
await shot(page, "tv-opacity-v6.png");
const sliderBox = await page.locator('input[aria-label="Opacity"]').boundingBox();
const thumb100 = sliderBox ? await measureThumb(page, sliderBox) : null;
console.log("thumb@100%:", JSON.stringify(thumb100), "track:", JSON.stringify(sliderBox));
if (thumb100 && sliderBox) {
  // Thumb centre at 100% is 6px left of the track's right edge (12px thumb).
  const expected = sliderBox.x + sliderBox.width - 6;
  check("Opacity thumb at 100% sits at the far right edge", Math.abs(thumb100.pageX - expected) <= 5,
    `measured centre x=${thumb100.pageX.toFixed(1)} expected ${expected.toFixed(1)} (track right ${Math.round(sliderBox.x + sliderBox.width)})`);
  check("Opacity thumb is ~12px wide (CSS 12px; screenshot span loses the AA edge column)", thumb100.span >= 10 && thumb100.span <= 13, `span=${thumb100.span}px`);
} else {
  check("Opacity thumb at 100% measurable from screenshot", false, "no white thumb pixels found");
}

// ── Item 3 (live): red grid, dashed, then hide/show ──────────────────
const redSolid = await countRedPixels(page);
console.log("red pixels, solid red grid @100%:", redSolid);
check("Live grid: red grid lines render on the chart", redSolid > 10000, `red pixels=${redSolid}`);
await page.getByRole("button", { name: "Line style Dashed" }).click();
await page.waitForTimeout(700);
const redDashed = await countRedPixels(page);
console.log("red pixels, dashed red grid:", redDashed);
check("Live grid: dashed style changes the rendered grid (fewer red pixels than solid)", redDashed > 1000 && redDashed < redSolid,
  `dashed=${redDashed} solid=${redSolid}`);
await page.getByRole("button", { name: "Line style Solid" }).click();
await page.waitForTimeout(500);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

await dialog.getByRole("checkbox", { name: "Vertical grid lines" }).click();
await page.waitForTimeout(700);
check("Unchecking Vertical grid greys out its button", await vGridBtn.isDisabled());
const redNoVert = await countRedPixels(page);
console.log("red pixels, vertical grid off:", redNoVert);
check("Live grid: hiding vertical lines removes their red pixels", redNoVert > 500 && redNoVert < redSolid,
  `no-vert=${redNoVert} solid=${redSolid}`);
await dialog.getByRole("checkbox", { name: "Horizontal grid lines" }).click();
await page.waitForTimeout(700);
check("Unchecking Horizontal grid greys out its button", await hGridBtn.isDisabled());
const redNone = await countRedPixels(page);
console.log("red pixels, both grids off:", redNone);
check("Live grid: hiding both directions leaves (almost) no red grid", redNone < 2000, `both-off=${redNone}`);
await dialog.getByRole("checkbox", { name: "Vertical grid lines" }).click();
await dialog.getByRole("checkbox", { name: "Horizontal grid lines" }).click();
await page.waitForTimeout(700);
const redBack = await countRedPixels(page);
console.log("red pixels, both grids back on:", redBack);
check("Live grid: re-checking both restores the red grid", redBack > 10000, `restored=${redBack}`);

// ── Item 4: opacity thumb at 20% = near the left ──────────────────────
await vGridBtn.click();
await page.waitForTimeout(600);
await page.fill('input[aria-label="Opacity percent"]', "20%");
await page.waitForTimeout(500);
const sliderBox20 = await page.locator('input[aria-label="Opacity"]').boundingBox();
const thumb20 = sliderBox20 ? await measureThumb(page, sliderBox20) : null;
console.log("thumb@20%:", JSON.stringify(thumb20), "track:", JSON.stringify(sliderBox20));
if (thumb20 && sliderBox20) {
  const expected = sliderBox20.x + 6 + 0.2 * (sliderBox20.width - 12);
  check("Opacity thumb at 20% sits near the left", Math.abs(thumb20.pageX - expected) <= 5,
    `measured centre x=${thumb20.pageX.toFixed(1)} expected ${expected.toFixed(1)}`);
} else {
  check("Opacity thumb at 20% measurable from screenshot", false, "no white thumb pixels found");
}
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

// ── Item 4: Background picker has NO Opacity ──────────────────────────
await dialog.getByRole("button", { name: "Background color" }).click();
await page.waitForTimeout(600);
const bgPicker = await page.evaluate(() => {
  const grid = document.querySelectorAll('button[aria-label^="Pick color #"]').length;
  const opacity = !!document.querySelector('input[aria-label="Opacity"]');
  const pct = !!document.querySelector('input[aria-label="Opacity percent"]');
  const addCustom = !!Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "Add custom color");
  return { grid, opacity, pct, addCustom };
});
console.log("background picker:", JSON.stringify(bgPicker));
check("Background picker: 80-swatch palette", bgPicker.grid === 80, `found ${bgPicker.grid}`);
check("Background picker: NO Opacity slider", !bgPicker.opacity);
check("Background picker: NO Opacity percent box", !bgPicker.pct);
check("Background picker: custom colours available", bgPicker.addCustom);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

// ── Item 4 (regression): volume sliders still 120px ───────────────────
await dialog.getByRole("button", { name: "Alerts", exact: true }).click();
await page.waitForTimeout(500);
const volBox = await page.locator('input[aria-label="Alert volume"]').boundingBox();
check("Alert volume slider still 120px wide (tv-slider untouched)", !!volBox && Math.abs(volBox.width - 120) <= 1,
  volBox ? `width=${volBox.width.toFixed(1)}` : "no box");

// ── Item 5: Events tab ────────────────────────────────────────────────
await dialog.getByRole("button", { name: "Events", exact: true }).click();
await page.waitForTimeout(500);
const events = await dialog.evaluate((el) => {
  const text = el.innerText;
  const link = el.querySelector('a[aria-label="Learn more about events"]');
  const linkBox = link ? link.getBoundingClientRect() : null;
  const checkboxState = {};
  el.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    const label = cb.closest("label");
    const name = label ? label.textContent.trim() : "";
    checkboxState[name] = { checked: cb.checked, disabled: cb.disabled };
  });
  const ideasDropdown = el.querySelector('button[aria-label="Ideas"]');
  return {
    hasTextLink: text.includes("Click here to learn more about events"),
    linkHref: link ? link.getAttribute("href") : null,
    linkTitle: link ? link.getAttribute("title") : null,
    linkSize: linkBox ? `${Math.round(linkBox.width)}x${Math.round(linkBox.height)}` : null,
    ideasDropdown: ideasDropdown ? { text: ideasDropdown.textContent.trim(), disabled: ideasDropdown.disabled } : null,
    checkboxState,
    hasSessionSwatch: !!el.querySelector('button[aria-label="Session breaks color"]'),
    hasEventsSwatch: !!el.querySelector('button[aria-label="Events breaks color"]'),
  };
});
console.log("events:", JSON.stringify(events));
check("Events: NO visible 'learn more about events' text link", !events.hasTextLink);
check("Events: '?' link points to 43000694285", events.linkHref === "https://www.tradingview.com/support/solutions/43000694285/", String(events.linkHref));
check("Events: '?' tooltip is exactly 'Click here to learn more'", events.linkTitle === "Click here to learn more", String(events.linkTitle));
check("Events: '?' icon is ~18px", events.linkSize === "18x18", String(events.linkSize));
check("Events: Ideas dropdown shows 'All ideas' and is disabled", !!events.ideasDropdown && events.ideasDropdown.text === "All ideas" && events.ideasDropdown.disabled, JSON.stringify(events.ideasDropdown));
for (const name of ["Ideas", "Session breaks", "Economic events", "Only future events", "Events breaks", "Latest news", "News notification"]) {
  const st = events.checkboxState[name];
  check(`Events: row '${name}' present and unchecked`, !!st && st.checked === false, JSON.stringify(st));
}
check("Events: 'Only future events' disabled until Economic events is on", events.checkboxState["Only future events"]?.disabled === true, JSON.stringify(events.checkboxState["Only future events"]));
check("Events: 'Events breaks' disabled until Economic events is on", events.checkboxState["Events breaks"]?.disabled === true, JSON.stringify(events.checkboxState["Events breaks"]));
check("Events: Session breaks swatch present", events.hasSessionSwatch);
check("Events: Events breaks swatch present", events.hasEventsSwatch);
await shot(page, "tv-events-v6.png");

// ── Revert everything (Cancel restores the open-time snapshot) ───────
await page.getByRole("button", { name: "Cancel" }).click();
await page.waitForTimeout(500);
check("Dialog closed after Cancel", (await page.getByRole("dialog", { name: "Settings" }).count()) === 0);

await page.close();
await browser.close();
console.log("page errors:", errors.length ? errors.slice(0, 8) : "none (excluding known egress blocks)");
console.log(failures.length ? `FAILURES: ${failures.join(" | ")}` : "ALL CHECKS PASSED");
process.exit(failures.length ? 1 : 0);
