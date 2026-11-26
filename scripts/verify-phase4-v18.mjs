// Phase 4 verification — v18 (5 fixes + TradeX extras).
//
// Checks, all in a real browser (demo + live servers):
//   (1) Provider status — toolbar lights (TradeX per-feed health), all
//       reachable feeds Online at once; honest offline/cached states.
//   (2) Symbol Search — real descriptions, flag icons, multi-source badges
//       from TradeX's mechanism, synthetics excluded (count << 4,167).
//   (3) Drawing icons — distinct glyph per trend-menu tool, 17 rows /
//       3 sections matching live TradingView (check #7).
//   (4) Chart spacing — price scale refits after a sideways pan (no stale
//       empty bands).
//   (5) Pill — exactly one black label band at the right edge, newest bar
//       visible (filled 2-line pill) and panned off-screen (outlined
//       1-line last-visible label).
//   (6) TradeX extras — deep-history cap (10,000 bars) is covered by the
//       Binance unit test; the browser pan in (4) exercises the deep load.
//       Gap-fill after reconnect is in the composite (refetch last 50 bars).
//
// Self-contained: spawns its own demo server on :5193 (VITE_DATA_PROVIDERS
// =demo) and a live server on :5194, runs the checks, then kills both.
// Ports 5193/5194 are free (v14–v17 use 5176–5180; the v18 probes used
// 5191/5192).
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";

const REPO = "/home/hatch/workspace/TradingView";
const SHOTS = process.env.SHOTS_DIR || "/home/hatch/workspace/ws-shots";
const DEMO_PORT = 5193;
const LIVE_PORT = 5194;

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`  PASS ${name}${detail ? ` — ${detail}` : ""}`); }
  else { failed++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`); }
}
async function waitReady(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return true; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}
function spawnVite(port, env) {
  return spawn("npx", ["vite", "--port", String(port), "--strictPort"], {
    cwd: REPO, env: { ...process.env, ...env }, stdio: "ignore", detached: true,
  });
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
page.on("pageerror", (err) => console.log("PAGEERROR:", String(err).slice(0, 200)));

let demo = null, live = null;
try {
  console.log("setup: starting demo server on :5193 and live server on :5194…");
  demo = spawnVite(DEMO_PORT, { VITE_DATA_PROVIDERS: "demo" });
  live = spawnVite(LIVE_PORT, {});
  if (!(await waitReady(`http://localhost:${DEMO_PORT}/`))) throw new Error("demo server did not come up");
  if (!(await waitReady(`http://localhost:${LIVE_PORT}/`))) throw new Error("live server did not come up");
  const DEMO = `http://localhost:${DEMO_PORT}/chart/`;
  const LIVE = `http://localhost:${LIVE_PORT}/chart/`;

  async function loadChart(base, symbol, interval, waitMs = 9000) {
    await page.goto(`${base}?symbol=${symbol}&interval=${interval}`, { waitUntil: "networkidle", timeout: 60000 });
    await page.waitForTimeout(waitMs);
  }

  // ── Shared readers ───────────────────────────────────────────────────
  /** Strip lights: id + state + visible text + tooltip, from the DOM. */
  async function stripState(pg) {
    return await pg.evaluate(() => {
      const strip = document.querySelector('[data-testid="feed-status-strip"]');
      if (!strip) return null;
      return [...strip.querySelectorAll("[data-feed]")].map((el) => ({
        id: el.getAttribute("data-feed"),
        state: el.getAttribute("data-state"),
        text: (el.textContent || "").trim(),
        title: el.getAttribute("title") || "",
      }));
    });
  }
  /** Where the strip lives: inside the chart toolbar, compact, header band. */
  async function stripPlacement(pg) {
    return await pg.evaluate(() => {
      const strip = document.querySelector('[data-testid="feed-status-strip"]');
      if (!strip) return null;
      const r = strip.getBoundingClientRect();
      const inToolbar = !!strip.closest('[role="toolbar"]');
      const undo = [...document.querySelectorAll("button[title='Undo']")][0];
      const undoRect = undo ? undo.getBoundingClientRect() : null;
      return {
        inToolbar,
        top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height),
        undoRight: undoRect ? Math.round(undoRect.right) : null,
        undoTop: undoRect ? Math.round(undoRect.top) : null,
      };
    });
  }
  /** The price-scale axis zone and the main pane zone. */
  async function axisZone(pg) {
    return await pg.evaluate(() => {
      for (const cv of document.querySelectorAll("canvas")) {
        const r = cv.getBoundingClientRect();
        if (r.width >= 60 && r.width <= 110 && r.height > 400) {
          return { x0: Math.round(r.x), x1: Math.round(r.x + r.width), y0: Math.round(r.y), y1: Math.round(r.y + r.height) };
        }
      }
      return null;
    });
  }
  async function paneZone(pg) {
    return await pg.evaluate(() => {
      for (const cv of document.querySelectorAll("canvas")) {
        const r = cv.getBoundingClientRect();
        if (r.width > 800 && r.height > 400) {
          return { x0: Math.round(r.x), x1: Math.round(r.x + r.width), y0: Math.round(r.y), y1: Math.round(r.y + r.height) };
        }
      }
      return null;
    });
  }
  /** Candle band: empty space above/below the candles (% of pane height). */
  async function candleBand(pg, zone) {
    return await pg.evaluate(({ x0, x1, y0, y1 }) => {
      const candlePx = (r, g, b, a) =>
        a > 200 && ((r < 80 && g < 80 && b < 80) || (r >= 120 && r <= 170 && g >= 175 && g <= 210 && b >= 230 && b <= 255));
      let top = -1, bottom = -1;
      for (const cv of document.querySelectorAll("canvas")) {
        const r = cv.getBoundingClientRect();
        if (r.width < 800 || r.height < 400) continue;
        const ctx = cv.getContext("2d");
        if (!ctx) continue;
        const sx = cv.width / r.width, sy = cv.height / r.height;
        for (let y = y0; y <= y1; y++) {
          const cy = Math.round((y - r.y) * sy);
          if (cy < 0 || cy >= cv.height) continue;
          const xa = Math.round((x0 - r.x) * sx), xb = Math.round((x1 - r.x) * sx);
          const img = ctx.getImageData(xa, cy, xb - xa, 1).data;
          let n = 0;
          for (let i = 0; i < img.length; i += 4) if (candlePx(img[i], img[i + 1], img[i + 2], img[i + 3])) n++;
          if (n >= 3) { if (top < 0) top = y; bottom = y; }
        }
      }
      const h = y1 - y0;
      return {
        emptyTopPct: top < 0 ? 100 : Math.round(((top - y0) / h) * 1000) / 10,
        emptyBottomPct: bottom < 0 ? 100 : Math.round(((y1 - bottom) / h) * 1000) / 10,
      };
    }, zone);
  }
  /** Outlined label (panned state only): the last-visible-bar label is a
   *  light box (chart-bg fill) with a thin border — NOT a black band, so
   *  blackBands cannot see it. Its top and bottom border rows are long
   *  (>= 40px) runs of non-background pixels, inset from the zone's left
   *  edge (start >= 10), ~12-22px apart. The price line's runs start at
   *  x=0 and are excluded by the inset. Used only in the panned state,
   *  where there is no filled pill to confuse it. */
  async function outlinedLabels(pg, zone) {
    return await pg.evaluate((zone) => {
      const labels = [];
      for (const cv of document.querySelectorAll("canvas")) {
        const r = cv.getBoundingClientRect();
        if (r.height < 400) continue;
        const ctx = cv.getContext("2d");
        if (!ctx) continue;
        const sx = cv.width / r.width, sy = cv.height / r.height;
        const x0 = Math.max(Math.round((zone.x0 - 10 - r.x) * sx), 0);
        const x1 = Math.min(Math.round((zone.x1 + 5 - r.x) * sx), cv.width);
        if (x1 - x0 < 40) continue;
        const bg = ctx.getImageData(x0, 5, 1, 1).data;
        const isBg = (rr, g, b) => Math.abs(rr - bg[0]) < 14 && Math.abs(g - bg[1]) < 14 && Math.abs(b - bg[2]) < 14;
        const borderRows = [];
        for (let y = 0; y < cv.height; y++) {
          const img = ctx.getImageData(x0, y, x1 - x0, 1).data;
          let run = 0, best = 0, bestStart = -1, curStart = -1;
          for (let x = 0; x < x1 - x0; x++) {
            const i = x * 4;
            if (img[i + 3] > 200 && !isBg(img[i], img[i + 1], img[i + 2])) {
              if (run === 0) curStart = x;
              run++;
              if (run > best) { best = run; bestStart = curStart; }
            } else run = 0;
          }
          if (best >= 40 && bestStart >= 10) borderRows.push(y);
        }
        // Pair border rows 12-22px apart into outlined labels.
        let i = 0;
        while (i < borderRows.length) {
          let paired = false;
          for (let j = i + 1; j < borderRows.length; j++) {
            const gap = borderRows[j] - borderRows[i];
            if (gap >= 12 && gap <= 22) {
              labels.push({ top: borderRows[i], bottom: borderRows[j], height: gap + 1 });
              i = j + 1;
              paired = true;
              break;
            }
            if (gap > 22) break;
          }
          if (!paired) i++;
        }
      }
      return labels;
    }, zone);
  }
  /** Black label bands in the axis zone (the pill / outlined label).
   *  Rows with >= 35 black px are pill rows (the 58px-wide pill and its
   *  outline borders; the axis LABELS are dark text, ~9px tall and at most
   *  ~25 black px/row, so they never qualify). Rows are grouped into a
   *  label allowing gaps up to 15px: the filled pill's price-text rows dip
   *  below the threshold (white text on black), and the outlined label is
   *  only a thin border — its top and bottom border rows are ~14px apart
   *  with text rows between. Each group is one label. */
  async function blackBands(pg, zone) {
    return await pg.evaluate((zone) => {
      const black = (r, g, b, a) => a > 200 && r < 40 && g < 40 && b < 40;
      const counts = [];
      for (const cv of document.querySelectorAll("canvas")) {
        const r = cv.getBoundingClientRect();
        if (r.height < 400) continue;
        const ctx = cv.getContext("2d");
        if (!ctx) continue;
        const sx = cv.width / r.width, sy = cv.height / r.height;
        const x0 = Math.max(Math.round((zone.x0 - 10 - r.x) * sx), 0);
        const x1 = Math.min(Math.round((zone.x1 + 5 - r.x) * sx), cv.width);
        if (x1 - x0 < 40) continue;
        const rows = [];
        for (let y = 0; y < cv.height; y++) {
          const img = ctx.getImageData(x0, y, x1 - x0, 1).data;
          let n = 0;
          for (let i = 0; i < img.length; i += 4) if (black(img[i], img[i + 1], img[i + 2], img[i + 3])) n++;
          rows.push(n);
        }
        // Merge this canvas's rows into the shared counts (max per row).
        for (let y = 0; y < rows.length; y++) {
          if (counts[y] === undefined || rows[y] > counts[y]) counts[y] = rows[y];
        }
      }
      // Group pill rows (>= 35) into labels, tolerating gaps <= 20px: the
      // filled pill's price-text rows dip below the threshold (white text
      // on black), and the outlined label is only a thin border — its top
      // and bottom border rows are ~17px apart with text rows between.
      // (Axis labels are ~47px apart, so they never merge.)
      const labels = [];
      let start = -1, last = -1, maxCount = 0;
      for (let y = 0; y < counts.length; y++) {
        if ((counts[y] || 0) >= 35) {
          if (start < 0) start = y;
          last = y;
          if (counts[y] > maxCount) maxCount = counts[y];
        } else if (start >= 0 && y - last > 20) {
          labels.push({ top: start, bottom: last, height: last - start + 1, maxBlack: maxCount });
          start = -1; maxCount = 0;
        }
      }
      if (start >= 0) labels.push({ top: start, bottom: last, height: last - start + 1, maxBlack: maxCount });
      return labels.filter((b) => b.height >= 8 && b.maxBlack >= 35);
    }, zone);
  }
  /** Drag the chart horizontally (sideways pan) by dx px, in steps.
   *  Positive dx (mouse RIGHT) moves the view BACK in time (older bars);
   *  negative dx (mouse LEFT) moves it toward the future (empty space
   *  beyond the newest bar). So a "sideways pan" that reveals older bars
   *  — and that pushes the newest bar off-screen — drags RIGHT. */
  async function dragChart(pg, dx) {
    const pane = await paneZone(pg);
    const cx = Math.round((pane.x0 + pane.x1) / 2);
    const cy = Math.round((pane.y0 + pane.y1) / 2);
    await pg.mouse.move(cx, cy);
    await pg.mouse.down();
    const steps = Math.max(10, Math.round(Math.abs(dx) / 20));
    for (let i = 1; i <= steps; i++) {
      await pg.mouse.move(cx + Math.round((dx * i) / steps), cy);
      await pg.waitForTimeout(16);
    }
    await pg.mouse.up();
    await pg.waitForTimeout(1200);
  }

  // ── 1. Provider status — toolbar lights ──────────────────────────────
  console.log("\n== 1. Provider status (toolbar lights, TradeX health) ==");
  await loadChart(DEMO, "BTCUSD", 60);
  const place = await stripPlacement(page);
  console.log("strip placement:", JSON.stringify(place));
  check("1a. Strip lives INSIDE the top toolbar (not a separate row)", !!place && place.inToolbar && place.top < 60 && place.height < 40,
    place ? `top=${place.top} height=${place.height} inToolbar=${place.inToolbar}` : "no strip");
  check("1b. Strip is compact and sits right of Undo/Redo (width < 600, left > undo right)", !!place && place.width < 600 && place.left > (place.undoRight || 0),
    place ? `left=${place.left} width=${place.width} undoRight=${place.undoRight}` : "no strip");
  const stripDemo = await stripState(page);
  console.log("demo strip:", stripDemo ? stripDemo.map((s) => `${s.id}=${s.state}`).join(" ") : "NOT FOUND");
  check("1c. All eight sources present (DER BYB BIN CB KRK OKX YAH TRA)", !!stripDemo && stripDemo.length === 8 &&
    ["deriv", "bybit", "binance", "coinbase", "kraken", "okx", "yahoo", "tradingview"].every((id) => stripDemo.some((s) => s.id === id)),
    stripDemo ? stripDemo.map((s) => s.id).join(",") : "no strip");
  check("1d. Demo: every light reads Disconnected — nothing faked green", !!stripDemo &&
    stripDemo.every((s) => ["idle", "disconnected"].includes(s.state)),
    stripDemo ? stripDemo.map((s) => `${s.id}=${s.state}`).join(" ") : "no strip");
  check("1e. Lights show dot + short code only (no state word in the text); the state word is in the tooltip", !!stripDemo &&
    stripDemo.every((s) => /^[A-Z]{2,3}$/.test(s.text) && /Disconnected|Online|Offline|Cached|Reconnecting|Connecting/i.test(s.title)),
    stripDemo ? stripDemo.map((s) => `${s.text}:"${s.title.slice(0, 30)}"`).join(" | ") : "no strip");

  // Live: the health runner probes each feed independently on mount.
  console.log("\n-- live EURUSD (health pass + fallback serving) --");
  await loadChart(LIVE, "EURUSD", 60, 25000);
  const stripLive = await stripState(page);
  console.log("live strip:", stripLive ? stripLive.map((s) => `${s.id}=${s.state}`).join(" ") : "NOT FOUND");
  const serving = stripLive ? stripLive.find((s) => s.id === "yahoo" || s.id === "tradingview") : null;
  // NOTE: the live EURUSD chart has NO candles in this VM (Yahoo is 429 at
  // the edge, Deriv is unreachable, the TradingView bridge does not serve
  // forex here), so no fallback is actually serving and none may read
  // "Cached" — the strip must stay honest about that. The positive case
  // (a fallback that IS serving reads "Cached") is covered by the unit
  // test "reports a poll-based fallback as Cached …" in
  // src/__tests__/market-composite.test.ts.
  check("1f. Live: with no fallback able to serve EURUSD here, the fallbacks honestly read Idle — the strip never fakes a serving state", !!stripLive &&
    ["yahoo", "tradingview"].every((id) => {
      const s = stripLive.find((x) => x.id === id);
      return s && ["idle", "disconnected"].includes(s.state);
    }),
    stripLive ? stripLive.map((s) => `${s.id}=${s.state}`).join(" ") : "no strip");
  check("1g. Live: health runner probed the REST feeds — they read Offline (probed), not Idle (never contacted)", !!stripLive &&
    ["bybit", "binance", "coinbase", "kraken", "okx"].every((id) => {
      const s = stripLive.find((x) => x.id === id);
      return s && s.state === "offline";
    }),
    stripLive ? stripLive.map((s) => `${s.id}=${s.state}`).join(" ") : "no strip");
  check("1h. Live: Deriv reads Reconnecting (actively retrying) — a failed probe does not clobber a live retry", !!stripLive &&
    stripLive.some((s) => s.id === "deriv" && s.state === "reconnecting"),
    stripLive ? stripLive.map((s) => `${s.id}=${s.state}`).join(" ") : "no strip");

  // ── 2. Symbol Search ─────────────────────────────────────────────────
  console.log("\n== 2. Symbol Search (TradeX mechanism) ==");
  async function dialogInfo(pg) {
    // The dialog is [role="dialog"][aria-label="Symbol Search"] (v17's
    // selector); there is no data-testid on the dialog container.
    return await pg.evaluate(() => {
      const dlg = document.querySelector('[aria-label="Symbol Search"]');
      if (!dlg) return null;
      const rows = [...dlg.querySelectorAll("[data-symbol-key]")];
      const text = dlg.innerText;
      const countMatch = text.match(/([\d,]+)\s+symbols?/i);
      const tabs = [...dlg.querySelectorAll("button[aria-selected]")].map((b) => b.textContent.trim());
      return {
        count: countMatch ? parseInt(countMatch[1].replace(/,/g, ""), 10) : null,
        tabs,
        rows: rows.map((r) => {
          const key = r.getAttribute("data-symbol-key");
          // Second line: <span class="truncate">{description}</span>.
          const desc = r.querySelector("span.truncate")?.textContent?.trim() ?? null;
          const badges = [...r.querySelectorAll("button[title^='Open at']")].map((b) => b.textContent.trim());
          const flagCircles = r.querySelectorAll(".ring-1").length;
          return { key, description: desc, badges, flagCircles };
        }),
      };
    });
  }
  async function dialogOpen(pg) {
    return await pg.evaluate(() => !!document.querySelector('[aria-label="Symbol Search"]'));
  }
  async function waitDialogReady(pg, timeoutMs = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const info = await dialogInfo(pg);
      if (info && info.tabs.length === 7 && info.rows.length > 0) return info;
      await new Promise((r) => setTimeout(r, 500));
    }
    return await dialogInfo(pg);
  }
  async function openSearchByTyping(pg) {
    // v17's pattern: click the chart, press ONE letter (type-to-open), then
    // the dialog's input takes the rest of the query.
    const pane = await paneZone(pg);
    const cx = Math.round((pane.x0 + pane.x1) / 2);
    const cy = Math.round((pane.y0 + pane.y1) / 2);
    await pg.mouse.click(cx, cy);
    await pg.waitForTimeout(400);
    await pg.keyboard.press("e");
    await pg.waitForTimeout(1500);
    return await dialogOpen(pg);
  }
  async function setDialogQuery(pg, q) {
    await pg.click('[aria-label="Symbol Search"] input');
    await pg.keyboard.press("Control+a");
    if (q) {
      await pg.keyboard.type(q, { delay: 30 });
    } else {
      await pg.keyboard.press("Backspace");
    }
    await pg.waitForTimeout(2500);
  }
  async function closeDialog(pg) {
    await pg.keyboard.press("Escape");
    await pg.waitForTimeout(800);
  }
  const opened = await openSearchByTyping(page);
  check("2a. Symbol Search opens by typing on the chart", opened);
  // Set the full query now that the dialog is open.
  if (opened) await setDialogQuery(page, "EUR");
  const search = await dialogInfo(page);
  const eur = search?.rows.find((r) => r.key === "EURUSD");
  console.log("search count:", search?.count, "| EURUSD row:", JSON.stringify(eur));
  check("2b. EURUSD row has a real description — 'Euro / U.S. Dollar' (not 'EUR/USD (Deriv)')", !!eur && eur.description === "Euro / U.S. Dollar",
    eur ? `description="${eur.description}"` : "no EURUSD row");
  check("2c. EURUSD row carries a DER badge (multi-source badge from TradeX's mechanism)", !!eur && eur.badges.includes("DER"),
    eur ? `badges=${eur.badges.join(",")}` : "no EURUSD row");
  check("2d. EURUSD row shows two flag circles (not the grey disc)", !!eur && eur.flagCircles >= 2,
    eur ? `flagCircles=${eur.flagCircles}` : "no EURUSD row");
  check("2e. Browse count is far below 4,167 (synthetics excluded by TradeX's filter)", search && search.count != null && search.count < 1000,
    search ? `count=${search.count}` : "no count");
  // The synthetic filter is proven by the BROWSE list, not by an explicit
  // search: typing "BOOM" queries TradingView's own live search (via the
  // bridge), and TradingView legitimately lists BOOM synthetics — so it
  // returns them. The filter's job is the browse index: Deriv's 4,167
  // symbols (incl. ~2,700 synthetics) must not flood the browse. The
  // curated R_* volatility indices in the static fallback are pre-existing
  // and stay; BOOM/CRASH must not appear in the browse.
  await setDialogQuery(page, "");
  const browse = await dialogInfo(page);
  const synthInBrowse = (browse?.rows || []).filter((r) => /BOOM|CRASH/i.test(r.key));
  check("2f. Browse list contains no BOOM/CRASH synthetic rows (TradeX filter keeps them out of the index)", !!browse && synthInBrowse.length === 0,
    browse ? `browseRows=${browse.rows.length} synthetics=${synthInBrowse.map((r) => r.key).join(",") || "none"}` : "no dialog");
  await page.screenshot({ path: `${SHOTS}/tv-phase4-search-v18.png` });
  await closeDialog(page);

  // ── 3. Drawing icons ─────────────────────────────────────────────────
  console.log("\n== 3. Drawing icons (trend menu) ==");
  async function flyoutBox(pg) {
    return await pg.evaluate(() => {
      const m = document.querySelector('div[role="menu"].tv-plate');
      if (!m) return null;
      const r = m.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), text: m.innerText };
    });
  }
  async function flyoutIcons(pg) {
    // For each row in the trend flyout: label + the icon SVG markup.
    return await pg.evaluate(() => {
      const m = document.querySelector('div[role="menu"].tv-plate');
      if (!m) return null;
      const rows = [];
      for (const el of m.querySelectorAll("[role='menuitem'], button, [data-tool]")) {
        const label = (el.textContent || "").trim().replace(/\s+/g, " ");
        const svg = el.querySelector("svg");
        if (!label || !svg) continue;
        rows.push({ label, icon: svg.outerHTML.replace(/class="[^"]*"/g, "") });
      }
      return rows;
    });
  }
  async function openTrendMenu(pg) {
    const btn = pg.locator('button[aria-label="Trend line tools"]');
    if ((await btn.count()) === 0) return false;
    const box = await btn.first().boundingBox();
    if (!box) return false;
    await pg.mouse.move(box.x + 20, box.y + 19);
    await pg.waitForTimeout(400);
    await btn.first().click();
    await pg.waitForTimeout(900);
    return true;
  }
  await loadChart(DEMO, "BTCUSD", 60);
  const trendOpened = await openTrendMenu(page);
  check("3a. Trend menu opens beside the left toolbar", trendOpened && (await flyoutBox(page)) !== null);
  const menu = await flyoutBox(page);
  const icons = await flyoutIcons(page);
  const expectedRows = ["Trendline", "Ray", "Info line", "Extended line", "Trend angle", "Horizontal line", "Horizontal ray", "Vertical line", "Crossline",
    "Parallel channel", "Regression trend", "Flat top/bottom", "Disjoint channel",
    "Pitchfork", "Schiff pitchfork", "Modified Schiff pitchfork", "Inside pitchfork"];
  const menuLabels = (icons || []).map((r) => r.label.split("Alt")[0].trim());
  const missing = expectedRows.filter((l) => !menuLabels.some((m) => m.startsWith(l)));
  console.log("menu rows:", menuLabels.length, "| missing:", missing.join(",") || "none");
  check("3b. Trend menu has all 17 rows in 3 sections (Lines / Channels / Pitchforks, as live TV check #7)", !!menu &&
    /LINES/.test(menu.text) && /CHANNELS/.test(menu.text) && /PITCHFORKS/.test(menu.text) &&
    icons && icons.length === 17 && missing.length === 0,
    menu ? `rows=${icons?.length} sections=${["LINES", "CHANNELS", "PITCHFORKS"].filter((s) => menu.text.includes(s)).join(",")}` : "no menu");
  const iconBy = (label) => icons?.find((r) => r.label.startsWith(label))?.icon;
  const channelIcons = ["Parallel channel", "Regression trend", "Flat top/bottom", "Disjoint channel"].map(iconBy);
  const pitchIcons = ["Pitchfork", "Schiff pitchfork", "Modified Schiff pitchfork", "Inside pitchfork"].map(iconBy);
  const distinct = (arr) => new Set(arr.filter(Boolean)).size;
  console.log("channels distinct:", distinct(channelIcons), "/4 | pitchforks distinct:", distinct(pitchIcons), "/4");
  check("3c. The 4 channel tools each have a distinct icon (were all 'Equal')", channelIcons.every(Boolean) && distinct(channelIcons) === 4);
  check("3d. The 4 pitchfork tools each have a distinct icon (were all 'Spline')", pitchIcons.every(Boolean) && distinct(pitchIcons) === 4);
  check("3e. Info line / Trend angle / Extended line / Horizontal ray each have their own icon (were TrendLineIcon)", 
    ["Info line", "Trend angle", "Extended line", "Horizontal ray"].every((l) => iconBy(l) && iconBy(l) !== iconBy("Trendline")),
    `trendline=${(iconBy("Trendline") || "").slice(0, 40)}…`);
  await page.screenshot({ path: `${SHOTS}/tv-phase4-drawing-menu-v18.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);

  // ── 4. Chart spacing — refit after a sideways pan ───────────────────
  console.log("\n== 4. Chart spacing (refit after sideways pan) ==");
  const pane0 = await paneZone(page);
  const band0 = await candleBand(page, pane0);
  console.log(`baseline: empty top=${band0.emptyTopPct}% bottom=${band0.emptyBottomPct}%`);
  check("4a. Baseline: candles fill the pane (empty top+bottom <= 20%)", band0.emptyTopPct + band0.emptyBottomPct <= 20,
    `top=${band0.emptyTopPct}% bottom=${band0.emptyBottomPct}%`);
  // Pan back ~375 bars (3 x +500px RIGHT — mouse right = back in time).
  // BTC's price differs a lot there, so a stale range would leave big
  // empty bands (or cut the candles off).
  for (let i = 0; i < 3; i++) await dragChart(page, 500);
  const pane1 = await paneZone(page);
  const band1 = await candleBand(page, pane1);
  console.log(`after 1500px sideways pan: empty top=${band1.emptyTopPct}% bottom=${band1.emptyBottomPct}%`);
  check("4b. After the sideways pan the price scale refits — candles still fill the pane (empty top/bottom each <= 15%)",
    band1.emptyTopPct <= 15 && band1.emptyBottomPct <= 15,
    `top=${band1.emptyTopPct}% bottom=${band1.emptyBottomPct}%`);
  await page.screenshot({ path: `${SHOTS}/tv-phase4-spacing-v18.png` });

  // ── 5. Pill — exactly one label band ─────────────────────────────────
  console.log("\n== 5. Pill (exactly one label, price + countdown) ==");
  await loadChart(DEMO, "BTCUSD", 60);
  const zone = await axisZone(page);
  const bandsBase = await blackBands(page, zone);
  console.log("baseline bands:", JSON.stringify(bandsBase));
  check("5a. Newest bar visible: exactly ONE black band (the filled pill)", bandsBase.length === 1,
    `bands=${bandsBase.length} ${bandsBase.map((b) => `h=${b.height}`).join(",")}`);
  check("5b. The pill is the 2-line form (~31px: price + countdown)", bandsBase.length === 1 && bandsBase[0].height >= 28 && bandsBase[0].height <= 34,
    bandsBase.length ? `height=${bandsBase[0].height}` : "no band");
  // Drag RIGHT so the newest bar moves off-screen to the right.
  await dragChart(page, 200);
  const bandsPan = await blackBands(page, zone);
  const outlinedPan = await outlinedLabels(page, zone);
  console.log("panned black bands:", JSON.stringify(bandsPan), "| outlined labels:", JSON.stringify(outlinedPan));
  check("5c. Newest bar panned off-screen: the filled pill is GONE (no black band) and exactly ONE outlined label draws — no duplicate", bandsPan.length === 0 && outlinedPan.length === 1,
    `blackBands=${bandsPan.length} outlined=${outlinedPan.length} ${outlinedPan.map((b) => `h=${b.height}`).join(",")}`);
  check("5d. The outlined label is the 1-line form (~15-22px, no countdown in it)", outlinedPan.length === 1 && outlinedPan[0].height >= 12 && outlinedPan[0].height <= 22,
    outlinedPan.length ? `height=${outlinedPan[0].height}` : "no outlined label");
  await page.screenshot({ path: `${SHOTS}/tv-phase4-pill-v18.png` });

  console.log(`\n== v18 RESULT: ${passed} passed, ${failed} failed ==`);
  if (failed > 0) process.exitCode = 1;
} finally {
  if (demo) { try { process.kill(-demo.pid); } catch { /* already dead */ } }
  if (live) { try { process.kill(-live.pid); } catch { /* already dead */ } }
  await browser.close();
}
