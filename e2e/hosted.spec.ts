import { expect, test, type Page } from "@playwright/test";
import { chartRoute, mockHosted, openHosted } from "./hosted-fixtures";

test.skip(process.env.NEXUS_BROWSER_HOSTED !== "1", "Requires the local owner-enabled fixture build");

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
    await rejected.goto(chartRoute);
    await expect(rejected.getByRole("alert")).toContainText("no workstation access");
    await expect(rejected.locator(".nexus-shell")).toHaveCount(0);
  } finally {
    await denied.close();
  }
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
  const pendingDrawing = () => page.evaluate(() => Object.keys(localStorage).some(key =>
    key.startsWith("nexus-sync-v1:") && key.includes("11111111-1111-4111-8111-111111111111") && (localStorage.getItem(key)?.includes("drawing_id") ?? false)));
  await expect.poll(pendingDrawing).toBe(true);
  fixture.setWritable(true);
  await runCommand(page, "Cloud synchronization status");
  await page.getByRole("button", { name: "Retry now" }).click();
  await expect.poll(pendingDrawing).toBe(false);
  expect(fixture.writes.some(write => write.path.endsWith("/drawings") && JSON.stringify(write.body).includes("11111111-1111-4111-8111-111111111111"))).toBe(true);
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
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 3 });
  await page.mouse.up();
  const order = () => favorites.locator("[data-starred-tool]").evaluateAll(items => items.map(item => item.getAttribute("data-starred-tool")));
  await expect.poll(order).toEqual(["horizontal", "extended"]);
  await page.reload();
  await expect.poll(order).toEqual(["horizontal", "extended"]);
});

test("routes the remaining commands and leaves the paper account unchanged when order confirmation is cancelled", async ({ page, context, baseURL }) => {
  const fixture = await mockHosted(context, baseURL!);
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
  expect(fixture.writes.filter(write => /\/(orders|positions)$/.test(write.path))).toHaveLength(0);
});
