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
  await expect(icons).toBeVisible();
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
  const cdp = await context.newCDPSession(page);
  const deadline = Date.now() + duration;
  const sampleEvery = Math.min(5 * 60_000, duration / 5);
  let firstBytes = 0;
  let peakBytes = 0;
  let samples = 0;
  do {
    await expect(chart).toBeVisible();
    expect(errors).toEqual([]);
    const { usedSize } = await cdp.send("Runtime.getHeapUsage");
    if (samples === 0) firstBytes = usedSize;
    peakBytes = Math.max(peakBytes, usedSize);
    samples++;
    const delay = Math.min(sampleEvery, deadline - Date.now());
    if (delay <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
  } while (true);

  console.log(JSON.stringify({ hours, samples, firstBytes, peakBytes }));
});
