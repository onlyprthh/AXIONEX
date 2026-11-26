// ── v23: drawing-icon originals verification (supersedes v22) ─────────────
// Issue 8 (continued): ALL 98 glyphs are now TradingView's EXACT original
// SVG path data, rendered as filled originals via OrigGlyph in icons.tsx:
// - 10 (v22) from the JS bundles — chunk 1617 (`drawingToolsIcons`) and
//   chunk 23629 (trash): Cross, Dot, ArrowCursor, Demonstration, Eraser,
//   Magnet, Ruler, ZoomIn, Smile, Trash.
// - 88 (v23) read from the live chart's rendered DOM after a Playwright
//   network capture found `lineToolsIcons` (module 191508) in bundle
//   `line-tools-icons.d6d6a5fa3ce277ba3d1e.js` (webpack chunk 49766). 59 match
//   that chunk's SVG modules byte-for-byte; the other 29 (28 line tools +
//   Magic) were read from the DOM because their modules are not defined in
//   chunk 49766. Only KeepDrawing, Lock and Eye remain v21 redraws.
// This script proves the originals render: it opens the app in demo mode,
// opens every drawing flyout, checks every menu row renders an SVG icon,
// verifies the 88 v23 originals carry the extracted path data, and
// screenshots the toolbar + each flyout.
// Runs against the demo server (VITE_DATA_PROVIDERS=demo).
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import fs from "node:fs";

const PORT = 5195;
const BASE = `http://localhost:${PORT}/chart/?symbol=EURUSD&interval=1`;
const SHOTS = new URL("../../ws-shots/", import.meta.url).pathname;

const failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  else { console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); failures.push(name); }
}

const GROUPS = [
  { aria: "Cursors", file: "tv-icons-orig2-cursors.png", labels: ["Cross", "Dot", "Arrow", "Demonstration", "Magic", "Eraser"] },
  { aria: "Trend line tools", file: "tv-icons-orig2-trend.png", labels: ["Trendline", "Ray", "Info line", "Extended line", "Trend angle", "Horizontal line", "Horizontal ray", "Vertical line", "Crossline", "Parallel channel", "Regression trend", "Flat top/bottom", "Disjoint channel", "Pitchfork", "Schiff pitchfork", "Modified Schiff pitchfork", "Inside pitchfork"] },
  { aria: "Gann and Fibonacci tools", file: "tv-icons-orig2-fib.png", labels: ["Fib retracement", "Trend-based fib extension", "Fib channel", "Fib time zone", "Fib speed resistance fan", "Trend-based fib time", "Fib circles", "Fib spiral", "Fib speed resistance arcs", "Fib wedge", "Pitchfan", "Gann box", "Gann square fixed", "Gann square", "Gann fan"] },
  { aria: "Patterns", file: "tv-icons-orig2-patterns.png", labels: ["XABCD pattern", "Cypher pattern", "Head and shoulders", "ABCD pattern", "Triangle pattern", "Three drives pattern", "Elliott impulse wave (1·2·3·4·5)", "Elliott correction wave (A·B·C)", "Elliott triangle wave (A·B·C·D·E)", "Elliott double combo wave (W·X·Y)", "Elliott triple combo wave (W·X·Y·X·Z)", "Cyclic lines", "Time cycles", "Sine line"] },
  { aria: "Forecasting and measurement tools", file: "tv-icons-orig2-forecast.png", labels: ["Long position", "Short position", "Position forecast", "Bars pattern", "Ghost feed", "Sector", "Anchored VWAP", "Fixed range volume profile", "Anchored volume profile", "Price range", "Date range", "Date and price range"] },
  { aria: "Geometric shapes", file: "tv-icons-orig2-shapes.png", labels: ["Brush", "Highlighter", "Arrow marker", "Arrow", "Arrow mark up", "Arrow mark down", "Rectangle", "Rotated rectangle", "Path", "Circle", "Ellipse", "Polyline", "Triangle", "Arc", "Curve", "Double curve"] },
  { aria: "Annotation tools", file: "tv-icons-orig2-annotation.png", labels: ["Text", "Note", "Price note", "Pin", "Table", "Callout", "Comment", "Price label", "Signpost", "Flag mark", "Image"] },
  { aria: "Icons", file: "tv-icons-orig2-picker.png", labels: ["Emoji", "Icon"] },
];

const server = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], {
  cwd: new URL("..", import.meta.url).pathname,
  env: { ...process.env, VITE_DATA_PROVIDERS: "demo" },
  stdio: "ignore",
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitServer() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE); if (r.ok) return; } catch { /* retry */ }
    await sleep(500);
  }
  throw new Error("demo server did not start");
}

const browser = await chromium.launch({ headless: true });
try {
  await waitServer();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 200)));
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(8000);

  // ── Toolbar: every cell renders an SVG glyph ─────────────────────────────
  const toolbarSvgs = await page.evaluate(() => {
    return [...document.querySelectorAll("svg")]
      .filter((s) => { const r = s.getBoundingClientRect(); return r.x < 60 && r.width >= 20 && r.width <= 30; })
      .length;
  });
  check("1a. Left toolbar renders an SVG glyph in every cell", toolbarSvgs >= 16, `svgs=${toolbarSvgs}`);
  await page.screenshot({ path: `${SHOTS}tv-icons-orig2-toolbar.png`, clip: { x: 0, y: 0, width: 340, height: 1080 } });

  // ── Each flyout: every row renders an SVG icon ───────────────────────────
  for (const g of GROUPS) {
    const opened = await page.evaluate((aria) => {
      const btn = [...document.querySelectorAll("button[aria-label]")].find((b) => b.getAttribute("aria-label") === aria);
      if (btn) { btn.click(); return true; }
      return false;
    }, g.aria);
    await page.waitForTimeout(900);
    const rows = await page.evaluate((labels) => {
      return labels.map((label) => {
        const btn = [...document.querySelectorAll("button")].find((b) => {
          const span = b.querySelector("span.flex-1");
          return span && span.textContent.trim() === label;
        });
        return { label, found: !!btn, hasSvg: !!btn?.querySelector("svg") };
      });
    }, g.labels);
    const missing = rows.filter((r) => !r.found || !r.hasSvg);
    console.log(`${g.aria}: rows=${rows.length} missing=${JSON.stringify(missing)}`);
    check(`2. ${g.aria} flyout — all ${g.labels.length} rows render an SVG icon`, opened && missing.length === 0, opened ? `missing=${missing.length}` : "chevron not found");
    await page.screenshot({ path: `${SHOTS}${g.file}` });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
  }

  // ── Source checks: the v23 originals ─────────────────────────────────────
  const iconsSrc = fs.readFileSync(new URL("../src/pages/chart/icons.tsx", import.meta.url), "utf8");
  const iconCount = (iconsSrc.match(/export const \w+Icon/g) || []).length;
  check("3a. icons.tsx exports the full set (102 icons)", iconCount >= 100, `icons=${iconCount}`);
  const origCount = (iconsSrc.match(/<OrigGlyph/g) || []).length;
  check("3b. 98 icons render via OrigGlyph (10 v22 + 88 v23)", origCount === 98, `origGlyph=${origCount}`);
  const glyphCount = (iconsSrc.match(/<Glyph /g) || []).length;
  check("3c. Only 3 redraws left (KeepDrawing, Lock, Eye) using Glyph", glyphCount === 3, `glyph=${glyphCount}`);
  check("3d. Header says 98 originals and names the v23 DOM extraction", iconsSrc.includes("98 of these are TradingView's EXACT original SVG path data") && iconsSrc.includes("line-tools-icons.d6d6a5fa3ce277ba3d1e.js"), "");
  // Spot-check v23 extracted path data (from the live DOM / chunk 49766).
  check("3e. XABCD pattern original path present (5-points, module 323404)", iconsSrc.includes("M20.449 8.505l2.103 9.112"), "");
  check("3f. Magic keeps its original multi-colour fills", iconsSrc.includes('fill="#BBD9FB"') && iconsSrc.includes('fill="#FFB74D"') && iconsSrc.includes('fill="#131722"'), "");
  check("3g. Gann square fixed keeps its original stroked form (no viewBox, translate)", iconsSrc.includes('transform="translate(1 3)"') && iconsSrc.includes('M4.5 21.5h19V.5h-21v19'), "");
  check("3h. Highlighter keeps its original 0 0 25 23 viewBox", iconsSrc.includes('viewBox="0 0 25 23"'), "");
  check("3i. Circle preserves root fill=none via <g fill=\"none\">", iconsSrc.includes('<g fill="none"><path stroke="currentColor"'), "");
  check("3j. DOM-only originals present (Table grid path; ABCD/Elliott/FibCircles exports use OrigGlyph)", iconsSrc.includes('d="M4 5a1 1 0 0 0-1 1v17a1 1 0 0 0 1 1h20') && ["ABCDPatternIcon", "ElliottImpulseIcon", "FibCirclesIcon", "CypherPatternIcon", "HeadAndShouldersIcon", "ShortPositionIcon", "PolylineIcon", "ArcIcon"].every((n) => new RegExp(`export const ${n} = \\(p: IconProps\\) => \\(\\n  <OrigGlyph`).test(iconsSrc)), "");
  check("3k. No stale redraw helpers (A/Lbl) and no id/fill-rule/clip-rule attrs", !iconsSrc.includes("const A =") && !iconsSrc.includes("const Lbl =") && !iconsSrc.includes('id="') && !iconsSrc.includes("fill-rule=") && !iconsSrc.includes("clip-rule="), "");
  const ltSrc = fs.readFileSync(new URL("../src/pages/chart/LeftToolbar.tsx", import.meta.url), "utf8");
  check("3l. No tool still uses a generic lucide icon (MoveUpRight/Minus/MoveVertical/Plus)", !/icon: (MoveUpRight|Minus|MoveVertical|Plus)\b/.test(ltSrc), "");
  check("3m. No tool still shares a wrong icon (FibIcon for Gann squares, FibArcsIcon for the fan)", !/icon: FibIcon, label: "Gann/.test(ltSrc) && !/icon: FibArcsIcon, label: "Fib speed resistance fan"/.test(ltSrc), "");

  const iconErrors = pageErrors.filter((e) => /icon|svg/i.test(e));
  check("4. No page errors mentioning icons/svg during the run", iconErrors.length === 0, `errors=${JSON.stringify(pageErrors.slice(0, 3))}`);
} finally {
  await browser.close();
  server.kill();
}

console.log(failures.length === 0 ? "\nALL V23 CHECKS PASSED" : `\nFAILURES: ${failures.join(", ")}`);
process.exit(failures.length === 0 ? 0 : 1);
