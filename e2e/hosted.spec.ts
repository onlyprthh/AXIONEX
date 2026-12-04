import { expect, test, type Page } from "@playwright/test";
import { chartRoute, fixtureAuthHost, fixtureOwnerId, mockHosted, openHosted } from "./hosted-fixtures";

test.skip(process.env.NEXUS_BROWSER_HOSTED !== "1", "Requires the local owner-enabled fixture build");

// After a reload the shell mounts asynchronously: the outbox drain can
// finish (and a write poll resolve) before TradingPage's keydown listener
// exists, so a bare Control+k is swallowed. Wait for the hosted shell to
// be ready before driving the command palette.
async function waitHostedReady(page: Page) {
  await page.locator(".nexus-shell").waitFor();
  await page.locator(".nexus-startup").waitFor({ state: "hidden" });
  await page.locator(".nexus-chart-surface canvas").first().waitFor();
}

async function runCommand(page: Page, title: string, keyboard = true) {
  await page.keyboard.press("Control+k");
  const search = page.getByRole("combobox", { name: "Search workspace commands" });
  await search.fill(title);
  const option = page.getByRole("option").filter({ hasText: title });
  await expect(option).toHaveAttribute("aria-selected", "true");
  if (keyboard) await search.press("Enter");
  else await option.click();
}

test("renews a fixture owner session, reopens on the same origin and denies a non-owner claim", async ({ page, context, browser, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!, true, true);
  await openHosted(page);
  expect(fixture.refreshes()).toBeGreaterThan(0);
  const second = await context.newPage();
  await openHosted(second);
  await expect(second.getByRole("button", { name: "Sign in with Google" })).toHaveCount(0);
  const denied = await browser.newContext({ baseURL });
  try {
    await mockHosted(denied, baseURL!, false);
    const rejected = await denied.newPage();
    const privateRequests: string[] = [];
    rejected.on("request", request => {
      const url = new URL(request.url());
      // A-036 addendum: the chart opens without a login page, so market
      // data is public chart data now. The security boundary is owner-only
      // access to private data (Supabase drawings/prefs), not static
      // assets and not the market feed.
      if (url.origin === fixtureAuthHost && url.pathname.startsWith("/rest/v1/")) privateRequests.push(url.pathname);
    });
    await rejected.goto(chartRoute);
    // The denied session is cleared from storage, so the chart opens
    // unsigned-in with no owner data — and the header sign-in explains why.
    await expect(rejected.locator(".nexus-shell")).toBeVisible();
    await expect(rejected.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await rejected.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(rejected.getByRole("alert")).toContainText("no workstation access");
    expect(privateRequests).toHaveLength(0);
  } finally {
    await denied.close();
  }
});

test("denies a cached approved owner when the Auth server revokes the claim", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  fixture.setServerOwner(false);
  const privateRequests: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin === fixtureAuthHost && url.pathname.startsWith("/rest/v1/")) privateRequests.push(url.pathname);
  });
  await page.goto(chartRoute);
  // The revoked session is cleared from storage, so the chart opens
  // unsigned-in with no owner data — and the header sign-in explains why.
  await expect(page.locator(".nexus-shell")).toBeVisible();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("no workstation access");
  expect(privateRequests).toHaveLength(0);
});

test("data window shows the latest bar immediately and follows the crosshair", async ({ page, context, baseURL }) => {
  await mockHosted(context, baseURL!);
  await openHosted(page);
  await runCommand(page, "Object inspector");
  const inspector = page.locator(".nexus-inspector-panel");
  await inspector.getByRole("button", { name: "Data window" }).click();
  const close = inspector.getByText("Close", { exact: true }).locator("..");
  await expect(close).toHaveText(/Close\s*[\d,.]+/);
  const latest = await close.textContent();
  const chart = (await page.locator(".nexus-chart-surface canvas").first().boundingBox())!;
  await page.mouse.move(chart.x + chart.width * 0.35, chart.y + chart.height * 0.5);
  await expect(close).not.toHaveText(latest!);
  await page.mouse.move(chart.x - 5, chart.y + chart.height * 0.5);
  await expect(close).toHaveText(latest!);
});

test("an in-place non-owner account switch denies access and restores owner drawings on return", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await openHosted(page);
  const chart = page.locator(".nexus-chart-surface canvas").first();
  const firstChart = await chart.elementHandle();
  const rect = (await chart.boundingBox())!;
  await page.keyboard.press("Alt+h");
  await page.mouse.click(rect.x + rect.width * 0.5, rect.y + rect.height * 0.4);
  await runCommand(page, "Object inspector");
  const drawing = page.locator(".nexus-inspector-panel").getByText("Horizontal line", { exact: true });
  await expect(drawing).toBeVisible();

  await fixture.switchOwner(page, "22222222-2222-4222-8222-222222222222");
  await expect.poll(() => firstChart!.evaluate(element => element.isConnected)).toBe(false);
  // The workspace remounts for the new identity and stays open
  // unsigned-in; the owner's drawings are gone and the header sign-in
  // explains the denial.
  await expect(page.locator(".nexus-shell")).toBeVisible();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("no workstation access");
  await expect(drawing).toHaveCount(0);
  await page.keyboard.press("Escape");

  await fixture.switchOwner(page, fixtureOwnerId);
  await waitHostedReady(page);
  await runCommand(page, "Object inspector");
  await expect(drawing).toBeVisible();
});

test("keeps the primary chart through modes, restores focus and persists cancellable dimensions", async ({ page, context, baseURL }) => {
  await mockHosted(context, baseURL!);
  await openHosted(page);
  const primary = await page.locator(".nexus-chart-surface canvas").first().elementHandle();
  const launch = page.getByRole("button", { name: "Open workspace commands" });
  await launch.click();
  const search = page.getByRole("combobox", { name: "Search workspace commands" });
  const close = page.getByRole("button", { name: "Close", exact: true });
  await expect(search).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search).toBeFocused();
  const first = await search.getAttribute("aria-activedescendant");
  await search.press("ArrowDown");
  await expect(search).not.toHaveAttribute("aria-activedescendant", first!);
  await page.keyboard.press("Escape");
  await expect(launch).toBeFocused();

  await runCommand(page, "Chart focus");
  await expect(page.locator(".nexus-shell")).toHaveAttribute("data-focus", "true");
  await runCommand(page, "Four-market overview", false);
  await expect(page.locator(".nexus-chart-surface .grid-cols-2")).toBeVisible();
  await runCommand(page, "Analysis workspace");
  await expect(page.locator(".nexus-chart-surface .grid-cols-2")).toHaveCount(0);
  expect(await primary!.evaluate(element => element.isConnected)).toBe(true);
  const resize = page.getByRole("separator", { name: "Resize watchlist panel" });
  await resize.focus();
  const before = Number(await resize.getAttribute("aria-valuenow"));
  await resize.press("ArrowLeft");
  await expect(resize).toHaveAttribute("aria-valuenow", String(before + 16));
  const rect = (await resize.boundingBox())!;
  await page.mouse.move(rect.x + 2, rect.y + 100);
  await page.mouse.down();
  await page.mouse.move(rect.x - 50, rect.y + 100);
  await expect(resize).toHaveAttribute("aria-valuenow", String(before + 68));
  await resize.dispatchEvent("pointercancel", { pointerId: 1, bubbles: true });
  await page.mouse.up();
  await expect(resize).toHaveAttribute("aria-valuenow", String(before + 16));
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("nexus_workspace_layout_v1")!).sideWidth)).toBe(before + 16);
  await page.reload();
  await expect(resize).toHaveAttribute("aria-valuenow", String(before + 16));
});

test("previews chart settings, allows chart input, and imports only selected workspace settings", async ({ page, context, baseURL }) => {
  await mockHosted(context, baseURL!);
  await openHosted(page);
  await runCommand(page, "Chart settings");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const wick = dialog.getByRole("checkbox", { name: "Wick", exact: true });
  await expect(wick).toBeChecked();
  await wick.uncheck();
  await expect(wick).not.toBeChecked();
  const chart = page.locator(".nexus-chart-surface canvas").first();
  const rect = (await chart.boundingBox())!;
  const x = rect.x + 80;
  const y = rect.y + 220;
  await page.mouse.move(x, y);
  expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".nexus-chart-surface"), { x, y })).toBe(true);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await runCommand(page, "Chart settings");
  await expect(wick).toBeChecked();
  await wick.uncheck();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await runCommand(page, "Chart settings");
  await expect(wick).not.toBeChecked();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  const downloaded = page.waitForEvent("download");
  await runCommand(page, "Export workspace");
  expect((await downloaded).suggestedFilename()).toBe("nexus-workspace.json");
  await runCommand(page, "Import workspace");
  const importer = page.getByRole("dialog", { name: "Import workspace" });
  const input = importer.getByLabel("Workspace file");
  await input.setInputFiles({ name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await expect(importer.getByRole("alert")).toHaveText("This file is not a supported NEXUS workspace.");
  await input.setInputFiles({ name: "workspace.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
    format: "nexus-workspace", version: 1, layout: { mode: "analysis", sideWidth: 340, bottomHeight: 260 },
    theme: "light", appearance: { showWicks: true },
  })) });
  await importer.getByRole("button", { name: "Apply workspace" }).click();
  await expect(page.locator("html")).toHaveClass("light");
  await expect(page.getByRole("separator", { name: "Resize watchlist panel" })).toHaveAttribute("aria-valuenow", "340");
  await runCommand(page, "Chart settings");
  await expect(wick).toBeChecked();
  await expect(dialog.locator("..").locator("..")).toHaveAttribute("data-theme", "light");
});

test("draws both profiles, preserves them through interval changes, undo and reload", async ({ page, context, baseURL }) => {
  await mockHosted(context, baseURL!);
  await page.addInitScript(() => {
    const labels = new Set<string>();
    Object.assign(window, { fixtureCanvasLabels: labels });
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, width) {
      if (/estimate|volume unavailable|volume data unavailable/i.test(text)) labels.add(text);
      return width === undefined ? fillText.call(this, text, x, y) : fillText.call(this, text, x, y, width);
    };
  });
  await openHosted(page);
  const chart = page.locator(".nexus-chart-surface canvas").first();
  const rect = (await chart.boundingBox())!;
  const choose = async (name: string) => {
    await page.getByRole("button", { name: "Forecasting and measurement tools" }).click();
    await page.getByRole("button", { name, exact: true }).click();
  };
  await choose("Fixed range volume profile");
  await page.mouse.click(rect.x + rect.width * 0.24, rect.y + rect.height * 0.28);
  await page.mouse.click(rect.x + rect.width * 0.58, rect.y + rect.height * 0.59);
  await expect.poll(() => page.evaluate(() => Array.from((window as unknown as { fixtureCanvasLabels: Set<string> }).fixtureCanvasLabels))).toContain("OHLCV estimate");
  await choose("Anchored volume profile");
  await page.mouse.click(rect.x + rect.width * 0.7, rect.y + rect.height * 0.35);
  await runCommand(page, "Object inspector");
  const inspector = page.locator(".nexus-inspector-panel");
  await expect(inspector.getByText("Fixed range volume profile", { exact: true })).toBeVisible();
  const avp = inspector.getByText("Anchored volume profile", { exact: true });
  await expect(avp).toBeVisible();
  await runCommand(page, "Undo drawing");
  await expect(avp).toHaveCount(0);
  await runCommand(page, "Redo drawing");
  await expect(avp).toBeVisible();
  await page.locator('[aria-label="Starred intervals"]').getByRole("button", { name: "15 minutes", exact: true }).click();
  await expect(avp).toBeVisible();
  await page.reload();
  await expect(avp).toBeVisible();
});

test("reports socket loss and reconnection, then isolates replay from the live quote", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await openHosted(page);
  const health = page.locator(".nexus-quote-health");
  await expect(health).toHaveAttribute("data-health", "recent");
  fixture.closeConnection();
  await expect(health).toHaveAttribute("data-health", "reconnecting");
  await expect(health).toHaveAttribute("data-health", "recent");
  await context.setOffline(true);
  await expect(health).toHaveAttribute("data-health", "offline");
  await context.setOffline(false);
  await runCommand(page, "Start replay");
  await expect(health).toHaveAttribute("data-health", "replay");
  const disabledCommand = page.getByRole("option").filter({ hasText: "Open paper trading" });
  await page.keyboard.press("Control+k");
  await expect(disabledCommand).toBeDisabled();
  await page.keyboard.press("Escape");
  await runCommand(page, "Exit replay");
  await expect(health).not.toHaveAttribute("data-health", "replay");
});

test("serializes a replay profile across owner tabs and preserves the first tab's trade", async ({ page, context, baseURL }) => {
  await mockHosted(context, baseURL!);
  await openHosted(page);
  const second = await context.newPage();
  await openHosted(second);
  const firstBar = async (tab: Page) => {
    await tab.getByRole("toolbar", { name: "Bar replay" }).getByRole("button", { name: "Replay timing" }).click();
    await tab.getByText("Select the first available date", { exact: true }).click();
  };
  const panel = page.locator(".nexus-bottom-panel");
  await runCommand(page, "Start replay");
  await firstBar(page);
  await page.getByRole("button", { name: "Replay Trading" }).click();
  await panel.getByRole("button", { name: "Buy", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Positions 1", exact: true })).toBeVisible();

  await runCommand(second, "Start replay");
  await firstBar(second);
  await expect(second.getByRole("alert").filter({ hasText: "Finish the replay in the other tab first" })).toBeVisible();
  await expect(second.getByRole("toolbar", { name: "Bar replay" }).getByRole("button", { name: /^Play/ })).toBeDisabled();

  await runCommand(page, "Exit replay");
  await expect(page.getByRole("toolbar", { name: "Bar replay" })).toHaveCount(0);
  await firstBar(second);
  await second.getByRole("button", { name: "Replay Trading" }).click();
  const nextPanel = second.locator(".nexus-bottom-panel");
  await nextPanel.getByRole("button", { name: "History 1", exact: true }).click();
  await expect(nextPanel.getByRole("row").filter({ hasText: "Replay ended" })).toHaveCount(1);
  await expect(nextPanel.getByRole("row").filter({ hasText: "Replay ended" })).toContainText("Long");
});

test("marks unsupported volume on mark-price candles", async ({ page, context, baseURL }) => {
  await mockHosted(context, baseURL!);
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, width) {
      if (text === "Volume data unavailable") document.documentElement.dataset.fixtureMissingVolume = "true";
      return width === undefined ? fillText.call(this, text, x, y) : fillText.call(this, text, x, y, width);
    };
  });
  await openHosted(page, "/chart/?symbol=BYBIT%3ABTCUSDT.MARK&interval=5");
  const rect = (await page.locator(".nexus-chart-surface canvas").first().boundingBox())!;
  await page.getByRole("button", { name: "Forecasting and measurement tools" }).click();
  await page.getByRole("button", { name: "Anchored volume profile", exact: true }).click();
  await page.mouse.click(rect.x + rect.width * 0.58, rect.y + rect.height * 0.4);
  await expect(page.locator("html")).toHaveAttribute("data-fixture-missing-volume", "true");
});

test("keeps a failed drawing write in the owner outbox and acknowledges a retry", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await openHosted(page);
  fixture.setWritable(false);
  const plot = (await page.locator(".nexus-chart-surface canvas").first().boundingBox())!;
  await page.keyboard.press("Alt+h");
  await page.mouse.click(plot.x + plot.width * 0.55, plot.y + plot.height * 0.4);
  // Per-entry outbox keys (Issue #19): each entry lives under its own
  // `...:entry:<seq>:<id>` key — scan the entry prefix, not the old
  // single-array key.
  const pendingDrawing = () => page.evaluate((owner) => Object.keys(localStorage).some(key =>
    key.startsWith("nexus-sync-v1:") && key.includes(`:${owner}:entry:`) && (localStorage.getItem(key)?.includes("drawing_id") ?? false)), fixtureOwnerId);
  await expect.poll(pendingDrawing).toBe(true);
  await expect.poll(() => fixture.writes.some(write => write.path.endsWith("/drawings"))).toBe(true);
  expect(fixture.savedDrawings()).toHaveLength(0);
  await runCommand(page, "Cloud synchronization status");
  const queue = page.getByRole("dialog", { name: "Sync diagnostics" }).locator("details").filter({ has: page.getByText("Save queue & recovery", { exact: true }) });
  const retry = queue.getByRole("button", { name: "Retry now" });
  if (!await retry.isVisible()) await queue.locator("summary").click();
  await expect(retry).toBeEnabled();
  fixture.setWritable(true);
  await retry.click();
  await expect.poll(pendingDrawing).toBe(false);
  await expect.poll(() => fixture.savedDrawings().filter(row => row.user_id === fixtureOwnerId && row.symbol === "BYBIT:BTCUSDT" && !row.deleted_at).length).toBe(1);
});

test("reports a rejected browser outbox write without acknowledging cloud sync", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await openHosted(page);
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (this === localStorage && key.startsWith("nexus-sync-v1:") && key.includes(":entry:")) {
        document.documentElement.dataset.fixtureQuotaRejected = "true";
        throw new DOMException("Fixture storage quota exceeded", "QuotaExceededError");
      }
      setItem.call(this, key, value);
    };
    window.addEventListener("supabase-sync-status", (event) => {
      const { state, detail } = (event as CustomEvent<{ state: string; detail: string }>).detail;
      if ((state === "offline" && detail.includes("queued batch could not be stored")) || state === "supabase") {
        document.documentElement.dataset.fixtureSyncState = state;
      }
    });
  });
  const plot = (await page.locator(".nexus-chart-surface canvas").first().boundingBox())!;
  await page.keyboard.press("Alt+h");
  await page.mouse.click(plot.x + plot.width * 0.55, plot.y + plot.height * 0.4);
  await expect(page.locator("html")).toHaveAttribute("data-fixture-quota-rejected", "true");
  await expect(page.locator("html")).toHaveAttribute("data-fixture-sync-state", "offline");
  expect(fixture.writes.filter((write) => write.path.endsWith("/drawings"))).toHaveLength(0);
});

test("exposes blocked alarm audio and waits for manual dismissal", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await context.addInitScript(() => Object.defineProperty(window, "AudioContext", { value: undefined }));
  await openHosted(page);
  await runCommand(page, "Create price alert");
  const dialog = page.getByRole("dialog", { name: "Price alerts" });
  await dialog.getByRole("combobox", { name: "Condition" }).selectOption("above");
  await dialog.getByRole("spinbutton", { name: "Target price" }).fill("60200");
  await dialog.getByRole("button", { name: "Create alert" }).click();
  await expect(dialog.getByText("Armed", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  const time = Date.now();
  fixture.emitTick(60160, time);
  fixture.emitTick(60220, time + 1);
  fixture.emitTick(60160, time + 2);
  const alarm = page.getByRole("alert", { name: "Active price alarms" });
  await expect(alarm).toContainText("Alarm audio unavailable");
  await alarm.getByRole("button", { name: "Enable sound" }).click();
  await expect(alarm).toBeVisible();
  await alarm.getByRole("button", { name: "Stop alarm" }).click();
  await expect(alarm).toHaveCount(0);
});

test("adds and switches watchlist symbols safely, reveals row removal and preserves favorite order", async ({ page, context, baseURL }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await mockHosted(context, baseURL!);
  await openHosted(page);
  await runCommand(page, "Add watchlist symbols");
  const search = page.getByRole("dialog", { name: "Add symbols" });
  const query = search.getByPlaceholder("Symbol, name, or keyword");
  for (const ticker of ["ETHUSDT", "SOLUSDT"]) {
    await query.fill(ticker);
    const first = search.locator("[data-symbol-key]").first();
    await expect(first).toHaveAttribute("data-symbol-key", ticker.replace(/USDT$/, "USD"));
    await first.click();
    await expect(search).toBeVisible();
  }
  await search.getByRole("button", { name: "Close", exact: true }).click();
  const eth = page.locator("[data-nexus-watch-row]").filter({ hasText: "ETHUSDT" }).first();
  const sol = page.locator("[data-nexus-watch-row]").filter({ hasText: "SOLUSDT" }).first();
  await expect(eth).toBeVisible();
  await expect(sol).toBeVisible();
  const symbolButton = page.locator("#header-toolbar-symbol-search");
  for (const [row, ticker] of [[sol, "SOLUSDT"], [eth, "ETHUSDT"], [sol, "SOLUSDT"]] as const) {
    await row.click();
    await expect(symbolButton).toHaveText(ticker);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  expect(pageErrors).toEqual([]);
  await eth.hover();
  const remove = eth.getByRole("button", { name: /Remove.*from watchlist/ });
  await expect(remove).toHaveCSS("opacity", "1");
  await remove.click();
  await expect(eth).toHaveCount(0);
  await expect(sol).toBeVisible();

  await page.getByRole("button", { name: "Trend line tools" }).click();
  const menu = page.getByRole("menu");
  await menu.getByRole("button", { name: "Star Extended line" }).click();
  await menu.getByRole("button", { name: "Star Horizontal line" }).click();
  await page.keyboard.press("Escape");
  const favorites = page.getByRole("toolbar", { name: "Starred drawing tools" });
  const extended = favorites.getByRole("button", { name: "Extended line", exact: true });
  const horizontal = favorites.getByRole("button", { name: "Horizontal line", exact: true });
  const from = (await extended.boundingBox())!;
  const to = (await horizontal.boundingBox())!;
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  await page.mouse.click(x, y);
  await page.mouse.down();
  await expect(extended).toHaveAttribute("data-reordering","true");
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2 + 90, { steps: 3 });
  await page.mouse.up();
  await expect(extended).not.toHaveAttribute("data-reordering","true");
  const order = () => favorites.locator("[data-starred-tool]").evaluateAll(items => items.map(item => item.getAttribute("data-starred-tool")));
  await expect.poll(order).toEqual(["horizontal", "extended"]);
  // A regular hold-and-drag must also work on touchpads that do not emit a double press.
  const first=(await horizontal.boundingBox())!, second=(await extended.boundingBox())!;
  await page.mouse.move(first.x+first.width/2,first.y+first.height/2);
  await page.mouse.down();
  await page.mouse.move(second.x+second.width/2,second.y+second.height/2,{steps:6});
  await expect(horizontal).toHaveAttribute("data-reordering","true");
  await page.mouse.up();
  await expect(horizontal).not.toHaveAttribute("data-reordering","true");
  await expect.poll(order).toEqual(["extended", "horizontal"]);
  await page.reload();
  await expect.poll(order).toEqual(["extended", "horizontal"]);
});

test("routes the remaining commands and requires confirmation despite a device-level one-click opt-in", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await page.addInitScript(() => localStorage.setItem("oneClickTrading", "true"));
  await openHosted(page);
  for (const [command, name] of [["Change instrument", "Symbol Search"], ["Indicators", "Indicator library"], ["Keyboard shortcuts", "Keyboard shortcuts"]] as const) {
    await runCommand(page, command);
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
  }
  await runCommand(page, "Open watchlist");
  const resize = page.getByRole("separator", { name: "Resize watchlist panel" });
  await resize.press("ArrowLeft");
  await expect(resize).toHaveAttribute("aria-valuenow", "276");
  await runCommand(page, "Reset panel dimensions");
  await expect(resize).toHaveAttribute("aria-valuenow", "260");
  await runCommand(page, "Reset chart view");
  const theme = await page.locator("html").getAttribute("class");
  await runCommand(page, "Switch appearance");
  await expect(page.locator("html")).not.toHaveClass(theme!);

  await runCommand(page, "Open paper trading");
  const paper = page.locator(".nexus-bottom-panel");
  await expect(paper).toContainText("Paper Trading");
  await paper.getByRole("button", { name: "Buy", exact: true }).click();
  await expect(page.getByText("Confirm BUY Order", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("Confirm BUY Order", { exact: true })).toHaveCount(0);
  expect(fixture.writes.filter(write => /\/paper_(orders|positions)$/.test(write.path))).toHaveLength(0);
});

test("two tabs, one crossing: exactly one alarm sounds and trigger_count is 1", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await openHosted(page);
  // Second tab, SAME context (same origin + localStorage partition).
  const second = await context.newPage();
  await openHosted(second);

  // Create one "above 60200" alert on BTCUSDT from the first tab.
  await runCommand(page, "Create price alert");
  const dialog = page.getByRole("dialog", { name: "Price alerts" });
  await dialog.getByRole("combobox", { name: "Condition" }).selectOption("above");
  await dialog.getByRole("spinbutton", { name: "Target price" }).fill("60200");
  await dialog.getByRole("button", { name: "Create alert" }).click();
  await expect(dialog.getByText("Armed", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();

  // The second tab must see the armed alert too (storage-event refresh, G3).
  await runCommand(second, "Create price alert");
  const dialog2 = second.getByRole("dialog", { name: "Price alerts" });
  await expect(dialog2.getByText("Armed", { exact: true })).toBeVisible();
  await dialog2.getByRole("button", { name: "Close", exact: true }).click();

  // One crossing, delivered to both tabs by the same fixture tick stream.
  const time = Date.now();
  fixture.emitTick(60160, time);
  fixture.emitTick(60220, time + 1);

  const alarm1 = page.getByRole("alert", { name: "Active price alarms" });
  const alarm2 = second.getByRole("alert", { name: "Active price alarms" });
  // Exactly one tab shows the banner. (Which one is unspecified — the lock
  // winner depends on tick delivery order; assert the XOR, not the winner.)
  await expect.poll(async () => (await alarm1.count()) + (await alarm2.count())).toBe(1);

  // Exactly one trigger recorded: the alert row is disabled with trigger_count 1.
  const fired = await page.evaluate((owner) => {
    const key = Object.keys(localStorage).find((name) =>
      name.startsWith("nexus:alerts:v1:scope:") && name.endsWith(":" + owner),
    );
    const raw = key ? localStorage.getItem(key) : null;
    if (!raw) return null;
    const rows = (JSON.parse(raw) as { rows?: Array<{ enabled: boolean; trigger_count: number }> }).rows ?? [];
    return rows.filter((r) => !r.enabled && r.trigger_count === 1).length;
  }, fixtureOwnerId);
  expect(fired).toBe(1);

  // Clean up: stop the alarm so it does not leak into the next test.
  const winner = (await alarm1.count()) ? page : second;
  await winner.getByRole("alert", { name: "Active price alarms" })
    .getByRole("button", { name: "Stop alarm" }).click();
  await expect(winner.getByRole("alert", { name: "Active price alarms" })).toHaveCount(0);
});

test("interrupted autosave survives reload (drawing + prefs)", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await openHosted(page);
  // Draw a trendline, then reload immediately — no wait for the drain.
  const plot = (await page.locator(".nexus-chart-surface canvas").first().boundingBox())!;
  await page.keyboard.press("Alt+h");
  await page.mouse.click(plot.x + plot.width * 0.55, plot.y + plot.height * 0.4);
  await page.reload();
  // The write survived the reload and reached the cloud (or the outbox
  // drained on the reloaded page's retry loop).
  await expect.poll(() => fixture.writes.some(write => write.path.endsWith("/drawings"))).toBe(true);
  await waitHostedReady(page);

  // Prefs twin: change a chart preference, reload immediately (inside
  // the 350 ms debounce) — the unload flush must persist it.
  await runCommand(page, "Chart settings");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const wick = dialog.getByRole("checkbox", { name: "Wick", exact: true });
  await expect(wick).toBeChecked();
  await wick.uncheck();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await page.reload();
  await waitHostedReady(page);
  await runCommand(page, "Chart settings");
  await expect(page.getByRole("dialog", { name: "Settings" }).getByRole("checkbox", { name: "Wick", exact: true })).not.toBeChecked();
});

test("reconnect re-arms alerts (browser)", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await openHosted(page);
  await runCommand(page, "Create price alert");
  const dialog = page.getByRole("dialog", { name: "Price alerts" });
  await dialog.getByRole("combobox", { name: "Condition" }).selectOption("above");
  await dialog.getByRole("spinbutton", { name: "Target price" }).fill("60200");
  await dialog.getByRole("button", { name: "Create alert" }).click();
  await expect(dialog.getByText("Armed", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  const health = page.locator(".nexus-quote-health");
  fixture.closeConnection();
  await expect(health).toHaveAttribute("data-health", "reconnecting");
  await expect(health).toHaveAttribute("data-health", "recent");
  // Fresh baseline after reconnect: a crossing now fires exactly once.
  const time = Date.now();
  fixture.emitTick(60160, time);
  fixture.emitTick(60220, time + 1);
  const alarm = page.getByRole("alert", { name: "Active price alarms" });
  await expect(alarm).toHaveCount(1);
  await alarm.getByRole("button", { name: "Stop alarm" }).click();
  await expect(alarm).toHaveCount(0);
});

test("cloud ack is recorded in the diagnostics ledger with latency", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await openHosted(page);
  // Save a drawing so the drawings table gets an ack.
  const plot = (await page.locator(".nexus-chart-surface canvas").first().boundingBox())!;
  await page.keyboard.press("Alt+h");
  await page.mouse.click(plot.x + plot.width * 0.55, plot.y + plot.height * 0.4);
  await expect.poll(() => fixture.writes.some(write => write.path.endsWith("/drawings"))).toBe(true);
  // The per-table ledger key is scoped to the verified project and owner.
  const scope = "nexus-sync-v1:" + encodeURIComponent(fixtureAuthHost) + ":" + fixtureOwnerId;
  const key = "nexus:sync:ack:v1:" + encodeURIComponent(scope) + ":drawings";
  const readLatency = () => page.evaluate((storageKey) => {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    return (JSON.parse(raw) as { lastAckDurationMs?: number | null }).lastAckDurationMs ?? null;
  }, key);
  await expect.poll(readLatency).toBeGreaterThanOrEqual(0);
  // The per-category section is collapsed by design on healthy sync.
  await runCommand(page, "Cloud synchronization status");
  const category = page.getByRole("dialog", { name: "Sync diagnostics" }).locator("details").filter({ has: page.locator("summary").filter({ hasText: "Saved data by category" }) });
  const drawingsRow = category.getByRole("group", { name: "Drawings", exact: true });
  if (!await drawingsRow.isVisible()) await category.locator("summary").click();
  await expect(drawingsRow.getByText(/Save took \d+ ms/)).toBeVisible();
  const latency = await readLatency();
  expect(latency).not.toBeNull();
  await expect(drawingsRow.getByText(new RegExp(`Save took ${latency} ms`))).toBeVisible();
});

test("session restore keeps alarms", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
  await openHosted(page);
  await runCommand(page, "Create price alert");
  const dialog = page.getByRole("dialog", { name: "Price alerts" });
  await dialog.getByRole("combobox", { name: "Condition" }).selectOption("above");
  await dialog.getByRole("spinbutton", { name: "Target price" }).fill("60200");
  await dialog.getByRole("button", { name: "Create alert" }).click();
  await expect(dialog.getByText("Armed", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  const time = Date.now();
  fixture.emitTick(60160, time);
  fixture.emitTick(60220, time + 1);
  const alarm = page.getByRole("alert", { name: "Active price alarms" });
  await expect(alarm).toBeVisible();
  // Reload: the unacknowledged alarm banner reappears with no new tick.
  // (Audio is suspended until a gesture after reload — assert the banner,
  // never the sound.)
  await page.reload();
  await expect(page.getByRole("alert", { name: "Active price alarms" })).toBeVisible();
  await page.getByRole("alert", { name: "Active price alarms" }).getByRole("button", { name: "Stop alarm" }).click();
  await expect(page.getByRole("alert", { name: "Active price alarms" })).toHaveCount(0);
});


test("rapidly reverses workspace panel transitions without replacing the chart", async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await mockHosted(context, baseURL!);
  await openHosted(page);
  await waitHostedReady(page);
  const canvas = await page.locator(".nexus-chart-surface canvas").first().elementHandle();
  const rail = page.getByRole("navigation", { name: "Workspace panels" });
  const markets = rail.getByRole("button", { name: "Markets", exact: true });
  const objects = rail.getByRole("button", { name: "Objects", exact: true });
  const trading = rail.getByRole("button", { name: "Paper trading", exact: true });
  await objects.click();
  await markets.click();
  await objects.click();
  await expect(objects).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Object tree" })).toBeVisible();
  await page.locator(".nexus-chart-surface").evaluate(el => {
    const state = { sizes: new Set<string>(), observer: null as ResizeObserver | null };
    state.observer = new ResizeObserver(entries => { for (const e of entries) state.sizes.add(`${Math.floor(e.contentRect.width)}x${Math.floor(e.contentRect.height)}`); });
    state.observer.observe(el);
    Object.assign(el, { __axionexResizeProbe: state });
  });
  await trading.click();
  await expect(page.locator(".axionex-order-motion")).toHaveCSS("width", "318px");
  await expect(page.locator(".axionex-order-motion > .axionex-panel-inner")).toHaveCSS("opacity", "1");
  const sizes = await page.locator(".nexus-chart-surface").evaluate(el => {
    const probe = (el as HTMLElement & { __axionexResizeProbe: { sizes: Set<string>; observer: ResizeObserver } }).__axionexResizeProbe;
    probe.observer.disconnect(); return [...probe.sizes];
  });
  expect(sizes.length).toBeLessThanOrEqual(2); // before and after, no intermediate widths/heights
  await trading.click();
  await trading.click();
  await expect(trading).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".axionex-order-motion")).toHaveCSS("width", "318px");
  await expect(page.locator(".nexus-order-surface")).toHaveCount(1);
  await trading.click();
  await expect(page.locator(".axionex-order-motion")).toHaveCount(0);
  await expect(page.locator(".nexus-order-surface")).toHaveCount(0);
  expect(await canvas!.evaluate(el => el.isConnected)).toBe(true);
  const alerts = rail.getByRole("button", { name: "Alerts", exact: true });
  await alerts.click();
  await expect(page.getByRole("dialog", { name: "Price alerts" })).toBeVisible();
  await alerts.click();
  await expect(page.getByRole("dialog", { name: "Price alerts" })).toHaveCount(0);
  await alerts.click();
  await expect(page.getByRole("dialog", { name: "Price alerts" })).toBeVisible();
  await markets.click();
  await expect(page.getByRole("dialog", { name: "Price alerts" })).toHaveCount(0);
  await expect(markets).toHaveAttribute("aria-pressed", "true");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await trading.click();
  await expect(page.locator(".axionex-order-motion > .axionex-panel-inner")).toHaveCSS("animation-name", "none");
});

test("hosted workstation uses one toolbar and a functional left app rail", async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await mockHosted(context, baseURL!);
  await openHosted(page);
  await expect(page.locator(".nexus-unified-toolbar")).toHaveCount(1);
  await expect(page.locator(".nexus-command")).toHaveCount(0);
  const rail = page.getByRole("navigation", { name: "Workspace panels" });
  await expect(rail).toBeVisible();
  const toolbar = page.locator(".nexus-unified-toolbar");
  await expect(toolbar.getByRole("toolbar", { name: "Chart toolbar" })).toBeVisible();
  await expect(toolbar.locator(".nexus-quote-health")).toBeVisible();
  // Layout v2: the feed lights + sync chip moved out of the toolbar into
  // the status bar's right end.
  const statusbar = page.locator(".ax-statusbar");
  await expect(statusbar.locator(".nexus-command-feeds")).toBeVisible();
  await expect(statusbar.locator(".nexus-sync-chip")).toBeVisible();
  await expect(toolbar.getByRole("navigation", { name: "Workspace panels" })).toHaveCount(0);
  for (const name of ["Markets", "Alerts", "Objects", "Paper trading", "Order ticket", "Focus", "Open workspace commands"]) {
    await expect(rail.getByRole("button", { name, exact: true })).toBeVisible();
  }
  const market = rail.getByRole("button", { name: "Markets", exact: true });
  const objects = rail.getByRole("button", { name: "Objects", exact: true });
  await objects.click();
  await expect(objects).toHaveAttribute("aria-pressed", "true");
  await market.click();
  await expect(market).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".nexus-inspector-panel")).toBeVisible();
  const inspector = (await page.locator(".nexus-inspector-panel").boundingBox())!;
  const railBox = (await rail.boundingBox())!;
  // Layout v2: the app rail is the far-left column and the inspector is an
  // overlay drawer on the chart's right edge.
  expect(railBox.x).toBeLessThanOrEqual(5);
  expect(inspector.x + inspector.width).toBeGreaterThanOrEqual(1595);
  await rail.getByRole("button", { name: "Focus", exact: true }).click();
  await expect(page.locator(".nexus-inspector-panel")).toBeHidden();
  await rail.getByRole("button", { name: "Exit focus" }).click();
  await expect(page.locator(".nexus-inspector-panel")).toBeVisible();
  await rail.getByRole("button", { name: "Open workspace commands" }).click();
  await expect(page.getByRole("combobox", { name: "Search workspace commands" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(toolbar).toBeVisible();
  await expect(rail).toBeVisible();
  await expect(toolbar.locator(".nexus-quote-health")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(toolbar).toBeVisible();
  await expect(rail).toBeHidden();
  await toolbar.getByRole("button", { name: "Open workspace commands" }).click();
  await expect(page.getByRole("combobox", { name: "Search workspace commands" })).toBeVisible();
});


test("renames a watchlist and section and keeps the renamed catalog after reload", async ({ page, context, baseURL }) => {
  await mockHosted(context, baseURL!);
  await openHosted(page);
  const panel = page.locator(".nexus-inspector-panel");
  await panel.getByRole("button", { name: "Rename watchlist", exact: true }).click();
  const name = panel.getByRole("textbox", { name: "Watchlist name" });
  await name.fill("FX Majors");
  await name.press("Enter");
  await expect(panel.getByRole("button", { name: "Watchlists", exact: true })).toContainText("FX Majors");
  await panel.getByRole("button", { name: "Rename section SECTION 1", exact: true }).click();
  const section = panel.getByRole("textbox", { name: "Section name" });
  await section.fill("Core FX");
  const saved = page.waitForResponse(response => response.url().includes("/rest/v1/watchlists") && response.request().method() === "POST" && response.ok() && (response.request().postData() ?? "").includes("Core FX"));
  await section.press("Enter");
  await expect(panel.getByRole("button", { name: "Core FX", exact: true })).toBeVisible();
  await saved;
  await page.reload();
  await waitHostedReady(page);
  await expect(panel.getByRole("button", { name: "Watchlists", exact: true })).toContainText("FX Majors");
  await expect(panel.getByRole("button", { name: "Core FX", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Watchlists", exact: true }).click();
  await expect(page.getByRole("button", { name: /^forex(?:\s|$)/i })).toHaveCount(0);
});


test("precision terminal keeps readable watchlist typography and a single toolbar", async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await mockHosted(context, baseURL!);
  await openHosted(page);
  await expect(page.locator(".nexus-unified-toolbar")).toHaveCount(1);
  const header = page.getByTestId("watchlist-header");
  await expect(header).toHaveCSS("font-size", "12px");
  const symbol = page.locator(".nexus-watch-symbol").first();
  await expect(symbol).toBeVisible();
  await expect(symbol).toHaveCSS("font-weight", "550");
  await expect(page.locator(".nexus-detail-price")).toHaveCSS("flex-direction", "column");
  await expect(page.locator(".nexus-workspace-rail")).toBeVisible();
});

test("keeps feed access and selected quote columns usable in a phone inspector", async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockHosted(context, baseURL!);
  await openHosted(page);
  const sources = page.getByRole("button", { name: "Market data sources" });
  await sources.click();
  await expect(page.getByRole("button", { name: /market infrastructure monitor/i })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sources).toHaveAttribute("aria-expanded", "false");
  await runCommand(page, "Open watchlist");
  const panel = page.locator(".nexus-inspector-panel");
  await expect(panel).toBeVisible();
  const tracks = (selector: string) => panel.locator(selector).first().evaluate(el =>
    [...el.children].map(cell => Math.round(cell.getBoundingClientRect().right)));
  expect(await tracks("[data-nexus-watch-row]")).toEqual(await tracks("[data-testid=watchlist-header]"));
  await panel.getByRole("button", { name: "Close inspector" }).click();
  await expect(panel).toBeHidden();
  await expect(page.locator(".nexus-chart-surface canvas").first()).toBeVisible();
});

test("a delayed module shows no startup overlay (A-036)", async ({ page, context, baseURL }) => {
  await mockHosted(context, baseURL!);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/assets/OwnerAccess-*.js", async route => {
    await held;
    await route.continue();
  });
  await page.goto(chartRoute, { waitUntil: "domcontentloaded" });
  try {
    // While the access module is held there is no loading page at all:
    // no boot splash, no startup overlay, no "Checking workstation
    // access" text — the workspace simply appears once the chunk lands.
    await expect(page.locator(".axionex-boot")).toHaveCount(0);
    await expect(page.locator(".nexus-startup")).toHaveCount(0);
    await expect(page.getByText(/Checking workstation access/)).toHaveCount(0);
  } finally {
    release();
  }
  await waitHostedReady(page);
  await expect(page.locator(".axionex-boot")).toHaveCount(0);
  await expect(page.locator(".nexus-startup")).toHaveCount(0);
});


test("slow candle history does not hold the full-screen startup overlay", async ({ page, context, baseURL }) => {
  await mockHosted(context, baseURL!);
  let releaseHistory!: () => void;
  const holdHistory = new Promise<void>(resolve => { releaseHistory = resolve; });
  await page.route(/https:\/\/api\.bybit\.com\/.*kline/, async route => {
    await holdHistory;
    await route.fallback();
  });
  try {
    await page.goto(chartRoute);
    await page.locator(".nexus-shell").waitFor();
    await expect(page.locator(".nexus-startup")).toHaveCount(0, { timeout: 1000 });
  } finally {
    releaseHistory();
  }
});


test("starred drawing selection colors only the selected glyph", async ({ page, context, baseURL }) => {
  await mockHosted(context, baseURL!);
  await openHosted(page);
  await page.getByRole("button", { name: "Trend line tools" }).click();
  const menu = page.getByRole("menu");
  await menu.getByRole("button", { name: "Star Extended line" }).click();
  await menu.getByRole("button", { name: "Star Horizontal line" }).click();
  await page.keyboard.press("Escape");
  const bar=page.getByRole("toolbar", {name:"Starred drawing tools"});
  const extended=bar.getByRole("button",{name:"Extended line",exact:true});
  const horizontal=bar.getByRole("button",{name:"Horizontal line",exact:true});
  await extended.click();
  await expect(extended).toHaveAttribute("aria-pressed","true");
  await expect(extended.locator("svg")).toHaveCSS("color","rgb(41, 98, 255)");
  await expect(extended).toHaveCSS("background-color","rgba(0, 0, 0, 0)");
  await expect(extended).toHaveCSS("box-shadow","none");
  await horizontal.click();
  await expect(horizontal).toHaveAttribute("aria-pressed","true");
  await expect(horizontal.locator("svg")).toHaveCSS("color","rgb(41, 98, 255)");
  await expect(horizontal).toHaveCSS("background-color","rgba(0, 0, 0, 0)");
  await expect(extended).toHaveAttribute("aria-pressed","false");
  await expect(extended.locator("svg")).not.toHaveCSS("color","rgb(41, 98, 255)");
});


test("chart context alert opens the same sidebar price alert panel with the clicked level",async({page,context,baseURL})=>{
  await mockHosted(context,baseURL!);
  await openHosted(page);
  await waitHostedReady(page);
  const chart=page.getByLabel("Chart",{exact:true}).first();
  const bounds=await chart.boundingBox();
  expect(bounds).not.toBeNull();
  await chart.click({button:"right",position:{x:Math.round(bounds!.width*0.35),y:Math.round(bounds!.height*0.45)}});
  const menu=page.getByRole("menu",{name:"Chart actions"});
  const action=menu.getByRole("button",{name:/Add alert on .* at /});
  const label=await action.innerText();
  const price=label.match(/ at ([\d.]+)/)?.[1];
  expect(price).toBeTruthy();
  await action.click();
  const dialog=page.getByRole("dialog",{name:"Price alerts"});
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("spinbutton",{name:"Target price"})).toHaveValue(price!);
  const sidebar=page.getByRole("button",{name:"Alerts",exact:true});
  await expect(sidebar).toHaveAttribute("aria-pressed","true");
  await sidebar.click();
  await expect(dialog).toHaveCount(0);
  await sidebar.click();
  await expect(dialog).toBeVisible();
});


test("right-click cancels an armed tool and restores the chart menu on the next right-click",async({page,context,baseURL})=>{
  await mockHosted(context,baseURL!);
  await openHosted(page);
  await waitHostedReady(page);
  await page.getByRole("button",{name:"Trend line tools"}).click();
  await page.getByRole("menu").getByRole("button",{name:"Star Extended line"}).click();
  await page.keyboard.press("Escape");
  const tool=page.getByRole("toolbar",{name:"Starred drawing tools"}).getByRole("button",{name:"Extended line",exact:true});
  await tool.click();
  await expect(tool).toHaveAttribute("aria-pressed","true");
  const chart=page.getByLabel("Chart",{exact:true}).first();
  const bounds=(await chart.boundingBox())!;
  const position={x:Math.round(bounds.width*.35),y:Math.round(bounds.height*.55)};
  await chart.click({button:"right",position});
  await expect(tool).toHaveAttribute("aria-pressed","false");
  const menu=page.getByRole("menu",{name:"Chart actions"});
  await expect(menu).toHaveCount(0);
  await chart.click({button:"right",position});
  await expect(menu).toBeVisible();
});


test("multi-chart layouts keep independent slots, duplicate symbols, and active-only toolbar controls",async({page,context,baseURL})=>{
  await mockHosted(context,baseURL!);
  await openHosted(page);
  await waitHostedReady(page);
  const choose=async(label:string)=>{
    await page.getByRole("button",{name:"Chart layouts",exact:true}).click();
    await page.getByText(label,{exact:true}).click();
  };
  const slots=page.locator("[data-pane-index]");
  for(const [label,count] of [["2 charts · side by side",2],["2 charts · stacked",2],["3 charts · side by side",3],["3 charts · split",3],["4 charts · grid",4]] as const){
    await choose(label);
    await expect(slots).toHaveCount(count);
  }
  const first=page.locator('[data-pane-index="0"]');
  const second=page.locator('[data-pane-index="1"]');
  const original=await first.getAttribute("data-pane-symbol");
  const originalTF=await first.getAttribute("data-pane-timeframe");
  const canvas=first.getByLabel("Chart",{exact:true});
  const firstHandle=await canvas.elementHandle();
  await expect(canvas).toHaveAttribute("data-chart-engine","full");
  await page.getByRole("button",{name:"Select chart 2",exact:true}).click();
  await expect(second).toHaveAttribute("data-pane-active","true");
  await expect(first).toHaveAttribute("data-pane-active","false");
  expect(await canvas.evaluate((element,old)=>element===old,firstHandle)).toBe(true);
  await expect(second.getByLabel("Chart",{exact:true})).toHaveAttribute("data-chart-engine","full");
  await page.getByRole("button",{name:"Chart layouts",exact:true}).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button",{name:"Change symbol in chart 1",exact:true}).click();
  await expect(first).toHaveAttribute("data-pane-active","true");
  const search=page.getByRole("dialog",{name:"Symbol Search"});
  await search.getByPlaceholder("Symbol, name, or keyword").fill("ETHUSDT");
  await search.locator('[data-symbol-key="ETHUSD"]').click();
  await expect(first).toHaveAttribute("data-pane-symbol","BYBIT:ETHUSDT");
  await page.getByRole("button",{name:"Change symbol in chart 2",exact:true}).click();
  await search.getByPlaceholder("Symbol, name, or keyword").fill("ETHUSDT");
  await search.locator('[data-symbol-key="ETHUSD"]').click();
  await expect(first).toHaveAttribute("data-pane-symbol","BYBIT:ETHUSDT");
  await expect(second).toHaveAttribute("data-pane-symbol","BYBIT:ETHUSDT");
  const firstChart=first.getByLabel("Chart",{exact:true});
  const secondChart=second.getByLabel("Chart",{exact:true});
  const before=Number(await secondChart.getAttribute("data-drawing-count"));
  await expect(firstChart).toHaveAttribute("data-drawing-count",String(before));
  const plot=(await secondChart.locator("canvas").first().boundingBox())!;
  await page.keyboard.press("Alt+h");
  await page.mouse.click(plot.x+plot.width*.55,plot.y+plot.height*.4);
  await expect(secondChart).toHaveAttribute("data-drawing-count",String(before+1));
  await expect(firstChart).toHaveAttribute("data-drawing-count",String(before+1));
  const epoch=await secondChart.getAttribute("data-chart-epoch");
  await first.getByRole("button",{name:"Select chart 1",exact:true}).click();
  await expect(secondChart).toHaveAttribute("data-chart-epoch",epoch!);
  await expect(firstChart).toHaveAttribute("data-drawing-count",String(before+1));
  await expect(first).toHaveAttribute("data-pane-timeframe",originalTF!);
  expect(original).toBeTruthy();
  await choose("1 chart");
  await expect(slots).toHaveCount(1);
});
