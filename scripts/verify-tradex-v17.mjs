// TradeX Phase 2 verify v17 — feed set, connection-status strip, rebuilt
// Symbol Search. Prtha, 26 Nov 2026 (TradeX go-ahead 05:21 IST).
//
// What is under test (local copy, `agent/tradex-phase2` work, NOT pushed):
//  (1) DATA LAYER: Deriv + Bybit + Binance + Coinbase + Kraken + OKX as
//      browser-side TypeScript providers on TradeX's plugin contract
//      (MANIFEST, symbols(), history(), selftest(), stream or 2s poll),
//      Deriv primary, MT5 skipped (cloud-only rule), AGPL notices kept.
//  (2) CONNECTION-STATUS STRIP: one light per source (DER / BYB / BIN /
//      CB / KRK / OKX) driven by REAL feed state — never hardcoded green.
//  (3) SYMBOL SEARCH REBUILT on TradeX's model (hub/symbol_search.js):
//      title, 7 tabs, count line, "All sources" filter, RECENT, ALL
//      SYMBOLS with per-source badges, 60/page scroll paging, 70ms
//      debounce with sequence numbers, keyboard nav, footer hints,
//      type-to-open from the chart. OUR dark theme, not TradeX yellow.
//
// Live-data honesty (probed from this VM 26 Nov 2026, ~07:10 IST + 02:20 IST):
//  curl reaches Coinbase / Kraken / OKX REST (200); Binance REST 451 and
//  Bybit REST 403 (blocked — TradeX warns cloud IPs get blocked); Deriv
//  WS unreachable. BUT the headless browser here has NO external network
//  at all — every fetch fails (ERR_TUNNEL_CONNECTION_FAILED, even
//  api.github.com); only the Yahoo / TradingView bridge answers. So the
//  live checks assert the strip shows EXACTLY the honest pattern — a
//  picked venue is contacted (connecting/reconnecting) and never faked
//  Online — and "Online" itself must be verified on Prtha's machine.
//  The OKX check probes reachability from inside the page and requires
//  the strip to match it.
// Self-contained: spawns its own demo server on :5179 and its own live
// server on :5180, then kills both. BASE convention is v10/v12/v14/v15:
// strip an embedded query, append ours.
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";

let BASE = process.env.VERIFY_BASE || "http://localhost:5179/chart/";
const SHOTS = process.env.SHOTS_DIR || "/home/hatch/workspace/ws-shots";
const REPO = "/home/hatch/workspace/TradingView";
const DEMO_PORT = 5179;
const LIVE_PORT = 5180;

const browser = await chromium.launch({ headless: true });
let failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  else { console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); failures.push(name); }
}

async function waitReady(url, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await fetch(url); if (r.ok) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function loadChart(page, base, symbol, interval, networkidle = true) {
  const b = base.split("?")[0];
  await page.goto(`${b}?symbol=${symbol}&interval=${interval}`, {
    waitUntil: networkidle ? "networkidle" : "domcontentloaded", timeout: 60000,
  });
  await page.waitForTimeout(9000);
}

// ── Strip + dialog readers ──────────────────────────────────────────────
/** [{id, state, text}] for every source light in the strip. */
async function stripState(page) {
  return await page.evaluate(() => {
    const strip = document.querySelector('[data-testid="feed-status-strip"]');
    if (!strip) return null;
    return [...strip.querySelectorAll("[data-testid^='feed-status-']")].map((el) => ({
      id: el.getAttribute("data-feed"),
      state: el.getAttribute("data-state"),
      text: (el.textContent || "").trim(),
    }));
  });
}

async function dialogOpen(page) {
  return await page.evaluate(() => !!document.querySelector('[aria-label="Symbol Search"]'));
}

/** Title, tabs, count line, source select, footer, rows + badges. */
async function dialogInfo(page) {
  return await page.evaluate(() => {
    const dlg = document.querySelector('[aria-label="Symbol Search"]');
    if (!dlg) return null;
    const text = dlg.innerText;
    const tabs = [...dlg.querySelectorAll("button[aria-selected]")].map((b) => b.textContent.trim());
    const count = (text.match(/[\d,]+ [a-z ]*symbols[^\n]*/i) || [null])[0];
    const select = dlg.querySelector("select");
    const rows = [...dlg.querySelectorAll("[data-symbol-key]")].map((r) => ({
      key: r.getAttribute("data-symbol-key"),
      badges: [...r.querySelectorAll("button[title^='Open at']")].map((b) => ({
        short: b.textContent.trim(),
        at: b.getAttribute("title"),
      })),
    }));
    const input = dlg.querySelector("input");
    return {
      title: (dlg.querySelector("span")?.textContent || "").trim(),
      tabs, count,
      sourceValue: select ? select.value : null,
      sourceOptions: select ? [...select.querySelectorAll("option")].map((o) => o.textContent.trim()) : [],
      // innerText reflects the CSS `uppercase` transform: "RECENT".
      hasRecent: /^\s*RECENT\s*$/m.test(text),
      hasAllSymbols: /^\s*ALL SYMBOLS\s*$/m.test(text),
      footerType: text.includes("Simply start typing while on the chart to pull up this search box"),
      footerKeys: text.includes("move") && text.includes("Enter") && text.includes("Esc"),
      errorsLine: text.includes("Some providers did not answer"),
      errorsText: (text.match(/Some providers did not answer[^\n]*/i) || [null])[0],
      inputValue: input ? input.value : null,
      rows,
    };
  });
}

/**
 * Wait until the Symbol Search dialog has populated (7 tabs + at least one
 * row) — the browse index takes a few seconds to resolve in demo mode, so a
 * fixed sleep reads an empty dialog (title "6 symbols", no tabs/rows).
 * Polls dialogInfo; returns the last read on timeout.
 */
async function waitDialogReady(page, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const info = await dialogInfo(page);
    if (info && info.tabs.length === 7 && info.rows.length > 0) return info;
    await new Promise((r) => setTimeout(r, 500));
  }
  return await dialogInfo(page);
}

/** Type a letter on the chart (type-to-open) and wait for the dialog. */
async function openSearchByTyping(page, letter = "b") {
  await page.mouse.click(700, 500);
  await page.waitForTimeout(400);
  await page.keyboard.press(letter);
  await page.waitForTimeout(1500);
  return await dialogOpen(page);
}

async function setDialogQuery(page, q) {
  await page.click('[aria-label="Symbol Search"] input');
  await page.keyboard.press("Control+a");
  if (q) {
    await page.keyboard.type(q, { delay: 30 });
  } else {
    // Typing "" types nothing — clear the query with Backspace instead.
    await page.keyboard.press("Backspace");
  }
  await page.waitForTimeout(2500);
}

async function closeDialog(page) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(800);
}

/** Click a source badge on a row, e.g. clickBadge(page, "BTCUSD", "CB"). */
async function clickBadge(page, key, short) {
  return await page.evaluate(({ key, short }) => {
    const row = document.querySelector(`[data-symbol-key="${key}"]`);
    if (!row) return false;
    const btn = [...row.querySelectorAll("button[title^='Open at']")].find((b) => b.textContent.trim() === short);
    if (!btn) return false;
    btn.click();
    return true;
  }, { key, short });
}

async function waitStripState(page, id, wanted, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const strip = await stripState(page);
    const s = strip?.find((x) => x.id === id);
    if (s && wanted.includes(s.state)) return s.state;
    await new Promise((r) => setTimeout(r, 500));
  }
  const strip = await stripState(page);
  return strip?.find((x) => x.id === id)?.state ?? "missing";
}

let demo = null;
let live = null;
try {
  // ── Demo server :5179 ────────────────────────────────────────────────
  console.log("setup: starting demo server on :5179…");
  demo = spawn("npx", ["vite", "--port", String(DEMO_PORT), "--strictPort"], {
    cwd: REPO, env: { ...process.env, VITE_DATA_PROVIDERS: "demo" }, stdio: "ignore", detached: true,
  });
  if (!(await waitReady(`http://localhost:${DEMO_PORT}/`))) throw new Error("demo server did not come up");

  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
  page.on("pageerror", (err) => console.log("PAGEERROR (demo):", String(err).slice(0, 300)));

  // ── 1. Demo: strip shows all eight sources, honestly Disconnected ─────
  // Phase 4 (revised): the lights moved into the top toolbar's right area
  // (dot + 3-letter code, TradeX's presentation) and the two poll-based
  // fallbacks (YAH / TRA) are shown too — eight lights, not six. The
  // state word is in the tooltip and in data-state, not in the text.
  console.log("\n== 1. Demo strip (no live feed contacted) ==");
  // Load ETHUSD first, so picking BTCUSD below is an observable change.
  await loadChart(page, `http://localhost:${DEMO_PORT}/chart/`, "ETHUSD", 60);
  const stripDemo = await stripState(page);
  console.log("strip:", stripDemo ? JSON.stringify(stripDemo) : "NOT FOUND");
  check("1a. Toolbar shows all eight sources (DER BYB BIN CB KRK OKX YAH TRA)", !!stripDemo && stripDemo.length === 8 &&
    ["deriv", "bybit", "binance", "coinbase", "kraken", "okx", "yahoo", "tradingview"].every((id) => stripDemo.some((s) => s.id === id)),
    stripDemo ? stripDemo.map((s) => `${s.id}=${s.state}`).join(" ") : "no strip");
  check("1b. In demo mode every light reads Disconnected — nothing faked green", !!stripDemo &&
    stripDemo.every((s) => ["idle", "disconnected"].includes(s.state)),
    stripDemo ? stripDemo.map((s) => `${s.id}=${s.state}`).join(" ") : "no strip");

  // ── 2. Demo: type-to-open + dialog structure ─────────────────────────
  console.log("\n== 2. Symbol Search structure (demo) ==");
  const opened = await openSearchByTyping(page, "b");
  check("2a. Typing 'b' on the chart opens Symbol Search with 'B' in the box", opened, opened ? "" : "dialog did not open");
  // Type-to-open leaves "B" in the box: clear it to see the browse index.
  await setDialogQuery(page, "");
  await waitDialogReady(page);
  const info0 = await dialogInfo(page);
  console.log("dialog:", info0 ? JSON.stringify({ ...info0, rows: info0.rows.slice(0, 3) }) : "NOT FOUND");
  check("2b. Title is 'Symbol Search'", !!info0 && info0.title === "Symbol Search", info0?.title);
  check("2c. Seven tabs: All / Stocks / Funds / Forex / Crypto / Indices / Commodities", !!info0 &&
    JSON.stringify(info0.tabs) === JSON.stringify(["All", "Stocks", "Funds", "Forex", "Crypto", "Indices", "Commodities"]),
    info0 ? info0.tabs.join(", ") : "no dialog");
  check("2d. Count line present ('6 symbols' — the demo browse index)", !!info0 && /6 symbols/.test(info0.count || ""), info0?.count);
  check("2e. 'All sources' filter present", !!info0 && info0.sourceOptions.includes("All sources"),
    info0 ? info0.sourceOptions.join(", ") : "no dialog");
  check("2f. Footer hints present (type-to-open + ↑ ↓ move / Enter open / Esc close)", !!info0 && info0.footerType && info0.footerKeys);
  check("2g. Browse shows the demo index (BTCUSD ETHUSD SOLUSD BNBUSD XRPUSD ADAUSD)", !!info0 &&
    ["BTCUSD", "ETHUSD", "SOLUSD", "BNBUSD", "XRPUSD", "ADAUSD"].every((k) => info0.rows.some((r) => r.key === k)),
    info0 ? info0.rows.map((r) => r.key).join(", ") : "no dialog");
  check("2h. Rows carry a source badge (DEM in demo mode)", !!info0 &&
    info0.rows.some((r) => r.badges.some((b) => b.short === "DEM")),
    info0 ? JSON.stringify(info0.rows[0]?.badges) : "no dialog");
  await page.screenshot({ path: `${SHOTS}/tv-tradex-search-demo-v17.png` });

  // ── 3. Demo: tabs, search, pick, Recent, keyboard nav ───────────────
  console.log("\n== 3. Tabs, search, pick, Recent, keyboard (demo) ==");
  await page.evaluate(() => {
    const dlg = document.querySelector('[aria-label="Symbol Search"]');
    const btn = [...dlg.querySelectorAll("button[aria-selected]")].find((b) => b.textContent.trim() === "Crypto");
    btn.click();
  });
  await page.waitForTimeout(1500);
  let info = await dialogInfo(page);
  check("3a. Crypto tab: 6 crypto symbols", !!info && /6 crypto symbols/.test(info.count || ""), info?.count);
  await page.evaluate(() => {
    const dlg = document.querySelector('[aria-label="Symbol Search"]');
    const btn = [...dlg.querySelectorAll("button[aria-selected]")].find((b) => b.textContent.trim() === "Forex");
    btn.click();
  });
  await page.waitForTimeout(1500);
  info = await dialogInfo(page);
  check("3b. Forex tab in demo: honest empty state, no fake forex rows", !!info && info.rows.length === 0,
    info ? `rows=${info.rows.length} count=${info.count}` : "no dialog");
  // Back to All, search ETH, pick the BTCUSD row instead (row click).
  await page.evaluate(() => {
    const dlg = document.querySelector('[aria-label="Symbol Search"]');
    const btn = [...dlg.querySelectorAll("button[aria-selected]")].find((b) => b.textContent.trim() === "All");
    btn.click();
  });
  await setDialogQuery(page, "eth");
  info = await dialogInfo(page);
  check("3c. Search 'eth': one row, ETHUSD, count line says matching", !!info && info.rows.length === 1 &&
    info.rows[0].key === "ETHUSD" && /matching "ETH"/i.test(info.count || ""),
    info ? JSON.stringify(info.rows) + " | " + info.count : "no dialog");
  await setDialogQuery(page, "");
  await page.waitForTimeout(500);
  const picked = await page.evaluate(() => {
    const row = document.querySelector('[data-symbol-key="BTCUSD"]');
    if (!row) return false;
    row.click();
    return true;
  });
  await page.waitForTimeout(1500);
  check("3d. Row click opens the symbol and closes the dialog", picked && !(await dialogOpen(page)),
    picked ? `title=${await page.title()}` : "no BTCUSD row");
  check("3e. Chart title now shows BTCUSD", (await page.title()).includes("BTCUSD"), await page.title());
  // Reopen: RECENT must list BTCUSD on top of ALL SYMBOLS (empty query —
  // type-to-open leaves a letter in the box, which hides Recent).
  await openSearchByTyping(page, "b");
  await setDialogQuery(page, "");
  await waitDialogReady(page);
  info = await dialogInfo(page);
  check("3f. Reopening shows RECENT with BTCUSD above ALL SYMBOLS", !!info && info.hasRecent && info.hasAllSymbols &&
    info.rows.some((r) => r.key === "BTCUSD"), info ? `recent=${info.hasRecent} all=${info.hasAllSymbols}` : "no dialog");
  await page.screenshot({ path: `${SHOTS}/tv-tradex-search-recent-v17.png` });
  // Keyboard: search XRP, ArrowDown, Enter opens it.
  await setDialogQuery(page, "xrp");
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  check("3g. Keyboard: ArrowDown + Enter opens XRPUSD and closes the dialog", !(await dialogOpen(page)) &&
    (await page.title()).includes("XRPUSD"), `title=${await page.title()}`);
  await closeDialog(page);
  await page.close();

  // ── Live server :5180 (default providers: deriv first) ──────────────
  console.log("\nsetup: starting live server on :5180 (default providers)…");
  live = spawn("npx", ["vite", "--port", String(LIVE_PORT), "--strictPort"], {
    cwd: REPO, env: { ...process.env }, stdio: "ignore", detached: true,
  });
  if (!(await waitReady(`http://localhost:${LIVE_PORT}/`))) throw new Error("live server did not come up");

  const livePage = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
  livePage.on("pageerror", (err) => console.log("PAGEERROR (live):", String(err).slice(0, 300)));

  // ── 4. Live: Deriv blocked here → strip must NOT show it Online ─────
  console.log("\n== 4. Live strip on EURUSD (Deriv primary, blocked in this VM) ==");
  await loadChart(livePage, `http://localhost:${LIVE_PORT}/chart/`, "FX:EURUSD", 60, false);
  await livePage.waitForTimeout(20000); // Deriv WS attempts + 2.5s reconnect loop
  let stripLive = await stripState(livePage);
  console.log("live strip:", stripLive ? JSON.stringify(stripLive) : "NOT FOUND");
  const der = stripLive?.find((s) => s.id === "deriv");
  check("4a. Deriv is NOT Online here (reconnecting/offline — the WS is blocked from this VM)", !!der &&
    ["reconnecting", "offline", "disconnected"].includes(der.state), der ? der.text : "no DER light");
  check("4b. Untouched feeds are never Online here (probed and unreachable → Offline, or never contacted → Disconnected)", !!stripLive &&
    ["bybit", "binance", "coinbase", "kraken", "okx"].every((id) => {
      const s = stripLive.find((x) => x.id === id);
      return s && ["offline", "disconnected", "idle", "reconnecting", "connecting"].includes(s.state);
    }),
    stripLive ? stripLive.map((s) => `${s.id}=${s.state}`).join(" ") : "no strip");

  // ── 5. Live: search BTC — badges for the reachable feeds ─────────────
  console.log("\n== 5. Live search 'BTC' ==");
  await openSearchByTyping(livePage, "b");
  await setDialogQuery(livePage, "BTC");
  info = await dialogInfo(livePage);
  console.log("live BTC:", info ? JSON.stringify(info.rows) + " | errors=" + info.errorsLine : "NOT FOUND");
  const btcRow = info?.rows.find((r) => r.key === "BTCUSD");
  check("5a. BTCUSD row found in live search", !!btcRow, info ? info.rows.map((r) => r.key).join(", ") : "no dialog");
  check("5b. BTCUSD carries CB / KRK / OKX badges (static lists, reachable feeds)", !!btcRow &&
    ["CB", "KRK", "OKX"].every((s) => btcRow.badges.some((b) => b.short === s)),
    btcRow ? JSON.stringify(btcRow.badges) : "no row");
  check("5c. Blocked providers report honestly ('Some providers did not answer')", !!info && info.errorsLine,
    info ? `errorsLine=${info.errorsLine}` : "no dialog");
  await livePage.screenshot({ path: `${SHOTS}/tv-tradex-search-live-v17.png` });

  // ── 6. Live: badge picks switch the source; strip follows reality ───
  // This VM's browser reaches NOTHING external (see header), so no feed
  // can go Online here — what the checks prove is the honest half: the
  // pick switches the symbol to that venue, the venue is actually
  // contacted (connecting/reconnecting — never "disconnected", which
  // would mean the pick was silently handed to another venue), and the
  // light is never faked green. Online itself needs Prtha's machine.
  console.log("\n== 6. Badge picks: Coinbase → Kraken → OKX → Binance → Deriv ==");
  const clickedCB = await clickBadge(livePage, "BTCUSD", "CB");
  await livePage.waitForTimeout(8000); // Coinbase polls every 2s
  const cbState = await waitStripState(livePage, "coinbase", ["connecting", "reconnecting", "offline"], 12000);
  const cbTitle = await livePage.title();
  check("6a. Coinbase badge switches the chart to COINBASE:BTC-USD and the venue is contacted (connecting/reconnecting, never faked Online — this VM's browser reaches nothing external)", clickedCB && cbTitle.includes("BTC-USD") && ["connecting", "reconnecting", "offline"].includes(cbState),
    `clicked=${clickedCB} cb=${cbState} title=${cbTitle}`);
  await livePage.screenshot({ path: `${SHOTS}/tv-tradex-strip-coinbase-v17.png` });

  // Strip click opens the search filtered to that source. Click via the
  // DOM (a Playwright click is intercepted if the dialog is still open).
  if (await dialogOpen(livePage)) await closeDialog(livePage);
  await livePage.evaluate(() => document.querySelector('[data-testid="feed-status-kraken"]').click());
  await livePage.waitForTimeout(1500);
  info = await dialogInfo(livePage);
  check("6b. Clicking a strip light opens Symbol Search filtered to that source (kraken)", !!info && info.sourceValue === "kraken",
    info ? `sourceValue=${info.sourceValue}` : "dialog did not open");
  await closeDialog(livePage);

  await openSearchByTyping(livePage, "b");
  await setDialogQuery(livePage, "BTC");
  const clickedKRK = await clickBadge(livePage, "BTCUSD", "KRK");
  await livePage.waitForTimeout(8000);
  const krkState = await waitStripState(livePage, "kraken", ["connecting", "reconnecting", "offline"], 12000);
  const krkTitle = await livePage.title();
  // Before the route pin this read "disconnected": failover silently
  // handed the pick to Yahoo/TradingView. Pinned, Kraken itself is
  // contacted — its poll fails here, so it reads reconnecting, honestly.
  check("6c. Kraken badge switches the chart to KRAKEN:XBTUSD and Kraken itself is contacted (connecting/reconnecting — not 'disconnected', i.e. not silently handed to another venue)", clickedKRK && krkTitle.includes("XBTUSD") && ["connecting", "reconnecting", "offline"].includes(krkState),
    `clicked=${clickedKRK} krk=${krkState} title=${krkTitle}`);

  // OKX: browser CORS is unverified by curl — probe from inside the page
  // and require the strip to match the probe, whatever it says.
  await openSearchByTyping(livePage, "b");
  await setDialogQuery(livePage, "BTC");
  const clickedOKX = await clickBadge(livePage, "BTCUSD", "OKX");
  await livePage.waitForTimeout(8000);
  const okxProbe = await livePage.evaluate(async () => {
    try {
      const r = await fetch("https://www.okx.com/api/v5/public/time", { method: "GET" });
      return r.ok ? "ok" : `http-${r.status}`;
    } catch (e) { return `fetch-error:${String(e).slice(0, 60)}`; }
  });
  const okxState = await waitStripState(livePage, "okx", ["online", "offline", "reconnecting"], 12000);
  console.log(`OKX probe from the page: ${okxProbe}; strip: ${okxState}`);
  check("6d. OKX light matches the in-page probe (online iff the browser can reach OKX — CORS check)", clickedOKX &&
    ((okxProbe === "ok" && okxState === "online") || (okxProbe !== "ok" && okxState !== "online")),
    `clicked=${clickedOKX} probe=${okxProbe} strip=${okxState}`);

  await openSearchByTyping(livePage, "b");
  await setDialogQuery(livePage, "BTC");
  info = await dialogInfo(livePage);
  const btcRow2 = info?.rows.find((r) => r.key === "BTCUSD");
  const hasBinBadge = !!btcRow2?.badges.some((b) => b.short === "BIN");
  const binState = await waitStripState(livePage, "binance", ["offline", "reconnecting", "disconnected"], 12000);
  // Binance's search endpoint is 451 from this VM, so no BIN badge exists
  // to click — the honest outcome is: no badge, light not Online, and the
  // failure named in the errors line (not a silent green light).
  check("6e. Binance is honestly unavailable here: no BIN badge (its search is 451), light NOT Online, failure named in the errors line", !hasBinBadge && binState !== "online" && !!info?.errorsText?.toLowerCase().includes("binance"),
    `hasBinBadge=${hasBinBadge} bin=${binState} errors=${info?.errorsText}`);
  await closeDialog(livePage);

  await openSearchByTyping(livePage, "b");
  await setDialogQuery(livePage, "EUR");
  info = await dialogInfo(livePage);
  const eurRow = info?.rows.find((r) => r.key === "EURUSD");
  check("6f. EURUSD row found in live search", !!eurRow, info ? info.rows.map((r) => r.key).join(", ") : "no dialog");
  const clickedDER = eurRow ? await clickBadge(livePage, "EURUSD", "DER") : false;
  await livePage.waitForTimeout(8000);
  const derState = await waitStripState(livePage, "deriv", ["reconnecting", "offline", "disconnected"], 12000);
  check("6g. Deriv badge: light is NOT Online here (WS blocked from this VM)", clickedDER && derState !== "online",
    `clicked=${clickedDER} der=${derState}`);
  await livePage.screenshot({ path: `${SHOTS}/tv-tradex-strip-live-v17.png` });
  await livePage.close();
} finally {
  console.log("\nteardown: stopping :5179 and :5180 servers…");
  for (const s of [demo, live]) {
    if (!s) continue;
    try { process.kill(-s.pid, "SIGTERM"); } catch { s.kill("SIGTERM"); }
  }
  await new Promise((r) => setTimeout(r, 2000));
}

console.log(failures.length ? `\nFAILURES: ${failures.join(" | ")}` : "\nALL V17 TRADEX CHECKS PASSED");
await browser.close();
process.exit(failures.length ? 1 : 0);
