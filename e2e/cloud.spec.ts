import { expect, test, type Page } from "@playwright/test";

async function openPreview(page: Page, baseURL: string | undefined) {
  const access = process.env.NEXUS_BROWSER_ACCESS_URL;
  if (access) {
    if (new URL(access).origin !== new URL(baseURL!).origin) throw new Error("Preview access URL must match the test origin");
    try {
      await page.goto(access);
    } catch {
      throw new Error("Could not establish authorized preview access");
    }
  }
}

test("cloud chart opens from a deep link and requests icons when opened", async ({ page, baseURL }) => {
  await openPreview(page, baseURL);

  const pageErrors: string[] = [];
  const boundaryErrors: string[] = [];
  page.on("console", message => { if (message.type() === "error" && /ErrorBoundary|adapter failed to load|Uncaught/.test(message.text())) boundaryErrors.push(message.text()); });
  const bridgeRequests: string[] = [];
  const iconRequests: string[] = [];
  page.on("pageerror", (error) => { pageErrors.push(error.message); });
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/market/")) bridgeRequests.push(pathname);
    if (pathname.includes("/assets/IconsPicker-")) iconRequests.push(pathname);
  });

  const response = await page.goto("/chart/?symbol=FX%3AEURUSD&interval=5");
  expect(response?.status()).toBe(200);
  const icons = page.getByRole("button", { name: "Icon", exact: true });
  try {
    await expect(icons).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".nexus-startup")).toHaveCount(0, { timeout: 15_000 });
  } catch (error) {
    console.error("Cloud startup diagnostics", JSON.stringify({ url: page.url(), title: await page.title(), body: (await page.locator("body").innerText()).slice(0, 2000), pageErrors, boundaryErrors }));
    throw error;
  }
  await expect(page).toHaveTitle(/^EURUSD/);
  expect(iconRequests).toHaveLength(0);

  await icons.click();
  await expect(page.getByRole("button", { name: "Emojis", exact: true })).toBeVisible();
  expect(iconRequests).toHaveLength(1);

  const refresh = await page.reload();
  expect(refresh?.status()).toBe(200);
  await expect(icons).toBeVisible();
  await expect(page).toHaveTitle(/^EURUSD/);
  expect(bridgeRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(boundaryErrors).toEqual([]);
});

test("cloud chart remains responsive during the configured soak", async ({ page, context, baseURL }) => {
  test.skip(process.env.NEXUS_BROWSER_SOAK !== "1", "Enable the dedicated long-running run");
  const hours = Number(process.env.NEXUS_BROWSER_SOAK_HOURS ?? 72);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 72) throw new Error("Soak duration must be between zero and 72 hours");
  const duration = hours * 60 * 60 * 1000;
  test.setTimeout(duration + 60_000);

  await openPreview(page, baseURL);

  const errors: string[] = [];
  page.on("pageerror", (error) => { errors.push(error.message); });
  await page.goto("/chart/?symbol=FX%3AEURUSD&interval=5");
  const chart = page.locator("canvas").first();
  const intervals = page.locator('[aria-label="Starred intervals"]');
  const cdp = await context.newCDPSession(page);
  const deadline = Date.now() + duration;
  const sampleEvery = Math.min(5 * 60_000, duration / 8);
  const samples: { beforeGcBytes: number; afterGcBytes: number }[] = [];
  do {
    await expect(chart).toBeVisible();
    const target = intervals.getByRole("button", { name: samples.length % 2 ? "5 minutes" : "15 minutes", exact: true });
    await target.click();
    const rect = (await chart.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    expect(errors).toEqual([]);
    const before = await cdp.send("Runtime.getHeapUsage");
    await cdp.send("HeapProfiler.collectGarbage");
    const after = await cdp.send("Runtime.getHeapUsage");
    samples.push({ beforeGcBytes: before.usedSize, afterGcBytes: after.usedSize });
    const delay = Math.min(sampleEvery, deadline - Date.now());
    if (delay <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
  } while (true);

  console.log(JSON.stringify({ hours, samples }));
});
