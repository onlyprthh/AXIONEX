import { expect, test } from "@playwright/test";

test("cloud chart opens from a deep link and requests icons when opened", async ({ page, baseURL }) => {
  const access = process.env.NEXUS_BROWSER_ACCESS_URL;
  if (access) {
    if (new URL(access).origin !== new URL(baseURL!).origin) throw new Error("Preview access URL must match the test origin");
    await page.goto(access);
  }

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
