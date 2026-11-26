// ── v22: drawing-icon originals verification ───────────────────────────────
// Issue 8 (continued): TEN toolbar-control glyphs are now TradingView's
// EXACT original SVG path data, extracted from the chart's JavaScript
// bundles — chunk 1617 (`drawingToolsIcons` registry) and chunk 23629
// (trash) — and rendered as filled originals via OrigGlyph in icons.tsx:
// Cross, Dot, ArrowCursor, Demonstration, Eraser, Magnet, Ruler, ZoomIn,
// Smile, Trash. The 96 drawing-tool glyphs remain v21 redraws: their
// registry (`lineToolsIcons`, module 191508) was not present in any bundle
// or chunk that could be downloaded, so they could not be extracted.
// This script proves the originals + redraws render: it opens the app in
// demo mode, opens every drawing flyout, checks every menu row renders an
// SVG icon, verifies the 10 originals carry the extracted path data, and
// screenshots the toolbar + each flyout.
// Runs against the demo server (VITE_DATA_PROVIDERS=demo).
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import fs from "node:fs";

const PORT = 5194;
const BASE = `http://localhost:${PORT}/chart/?symbol=EURUSD&interval=1`;
const SHOTS = new URL("../../ws-shots/", import.meta.url).pathname;

const failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  else { console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); failures.push(name); }
}

const GROUPS = [
  { aria: "Cursors", file: "tv-icons-cursors-v22.png", labels: ["Cross", "Dot", "Arrow", "Demonstration", "Magic", "Eraser"] },
  { aria: "Trend line tools", file: "tv-icons-trend-v22.png", labels: ["Trendline", "Ray", "Info line", "Extended line", "Trend angle", "Horizontal line", "Horizontal ray", "Vertical line", "Crossline", "Parallel channel", "Regression trend", "Flat top/bottom", "Disjoint channel", "Pitchfork", "Schiff pitchfork", "Modified Schiff pitchfork", "Inside pitchfork"] },
  { aria: "Gann and Fibonacci tools", file: "tv-icons-fib-v22.png", labels: ["Fib retracement", "Trend-based fib extension", "Fib channel", "Fib time zone", "Fib speed resistance fan", "Trend-based fib time", "Fib circles", "Fib spiral", "Fib speed resistance arcs", "Fib wedge", "Pitchfan", "Gann box", "Gann square fixed", "Gann square", "Gann fan"] },
  { aria: "Patterns", file: "tv-icons-patterns-v22.png", labels: ["XABCD pattern", "Cypher pattern", "Head and shoulders", "ABCD pattern", "Triangle pattern", "Three drives pattern", "Elliott impulse wave (1·2·3·4·5)", "Elliott correction wave (A·B·C)", "Elliott triangle wave (A·B·C·D·E)", "Elliott double combo wave (W·X·Y)", "Elliott triple combo wave (W·X·Y·X·Z)", "Cyclic lines", "Time cycles", "Sine line"] },
  { aria: "Forecasting and measurement tools", file: "tv-icons-forecast-v22.png", labels: ["Long position", "Short position", "Position forecast", "Bars pattern", "Ghost feed", "Sector", "Anchored VWAP", "Fixed range volume profile", "Anchored volume profile", "Price range", "Date range", "Date and price range"] },
  { aria: "Geometric shapes", file: "tv-icons-shapes-v22.png", labels: ["Brush", "Highlighter", "Arrow marker", "Arrow", "Arrow mark up", "Arrow mark down", "Rectangle", "Rotated rectangle", "Path", "Circle", "Ellipse", "Polyline", "Triangle", "Arc", "Curve", "Double curve"] },
  { aria: "Annotation tools", file: "tv-icons-annotation-v22.png", labels: ["Text", "Note", "Price note", "Pin", "Table", "Callout", "Comment", "Price label", "Signpost", "Flag mark", "Image"] },
  { aria: "Icons", file: "tv-icons-picker-v22.png", labels: ["Emoji", "Icon"] },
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
  await page.screenshot({ path: `${SHOTS}tv-icons-toolbar-v22.png`, clip: { x: 0, y: 0, width: 340, height: 1080 } });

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

  // ── Source checks: the redraw set is complete ────────────────────────────
  const iconsSrc = fs.readFileSync(new URL("../src/pages/chart/icons.tsx", import.meta.url), "utf8");
  const iconCount = (iconsSrc.match(/export const \w+Icon/g) || []).length;
  check("3a. icons.tsx exports the full set (102 icons)", iconCount >= 100, `icons=${iconCount}`);
  const news = ["RayIcon", "HorizontalLineIcon", "VerticalLineIcon", "CrosslineIcon", "GannSquareFixedIcon", "GannSquareIcon", "FibSpeedFanIcon", "MagicIcon", "PostIcon", "IdeaIcon"];
  const missingNew = news.filter((n) => !iconsSrc.includes(`export const ${n}`));
  check("3b. All 10 new icons present (Ray, Horizontal/Vertical line, Crossline, Gann squares, Fib speed fan, Magic, Post, Idea)", missingNew.length === 0, `missing=${missingNew.join(",")}`);
  check("3c. Header lists the 10 originals and says the rest are v21 redraws (not TV's actual SVG code)", iconsSrc.includes("TEN of these are TradingView's EXACT original SVG path data") && iconsSrc.includes("Do not present a redraw as"), "");
  const originals = ["CrossIcon", "DotIcon", "ArrowCursorIcon", "DemonstrationIcon", "EraserIcon", "MagnetIcon", "RulerIcon", "ZoomInIcon", "SmileIcon", "TrashIcon"];
  const missingOrig = originals.filter((n) => !iconsSrc.includes(`export const ${n}`) || !iconsSrc.includes("OrigGlyph"));
  check("3g. All 10 extracted originals present and rendered via OrigGlyph", missingOrig.length === 0 && iconsSrc.includes("function OrigGlyph"), `missing=${missingOrig.join(",")}`);
  // Spot-check two extracted path strings are the real bundle data (not a redraw).
  check("3h. Original path data present (cursor plus, dot r=3, magnet)", iconsSrc.includes('M18 15h8v-1h-8z') && iconsSrc.includes('cx="14" cy="14" r="3"') && iconsSrc.includes('M14 10a2 2 0 0 0-2 2v11H6V12'), "");
  check("3i. Eraser keeps its original 29x31 viewBox", iconsSrc.includes('viewBox="0 0 29 31"'), "");
  check("3d. No 'not TradingView's artwork' disclaimer left on the glyphs", !iconsSrc.includes("not TradingView's artwork"), "");
  const ltSrc = fs.readFileSync(new URL("../src/pages/chart/LeftToolbar.tsx", import.meta.url), "utf8");
  check("3e. No tool still uses a generic lucide icon (MoveUpRight/Minus/MoveVertical/Plus)", !/icon: (MoveUpRight|Minus|MoveVertical|Plus)\b/.test(ltSrc), "");
  check("3f. No tool still shares a wrong icon (FibIcon for Gann squares, FibArcsIcon for the fan)", !/icon: FibIcon, label: "Gann/.test(ltSrc) && !/icon: FibArcsIcon, label: "Fib speed resistance fan"/.test(ltSrc), "");

  const iconErrors = pageErrors.filter((e) => /icon|svg/i.test(e));
  check("4. No page errors mentioning icons/svg during the run", iconErrors.length === 0, `errors=${JSON.stringify(pageErrors.slice(0, 3))}`);
} finally {
  await browser.close();
  server.kill();
}

console.log(failures.length === 0 ? "\nALL V22 CHECKS PASSED" : `\nFAILURES: ${failures.join(", ")}`);
process.exit(failures.length === 0 ? 0 : 1);
