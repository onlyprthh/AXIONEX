import { expect, test } from "@playwright/test";
test("product overview works independently of the trading terminal and has no horizontal page overflow", async ({ page, baseURL }) => {
  const access = process.env.NEXUS_BROWSER_ACCESS_URL;
  if (access) {
    if (new URL(access).origin !== new URL(baseURL!).origin) throw new Error("Preview access URL must match the test origin");
    await page.goto(access);
  }
  const requests: string[] = [];
  page.on("request", req => requests.push(req.url()));
  const response = await page.goto("/overview.html");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: /Precision is the edge/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Built to evolve/ })).toBeVisible();
  await expect(page.getByText("PLANNED", { exact: true })).toHaveCount(6);
  await expect(page.getByRole("link", { name: /Enter workspace/ })).toHaveAttribute("href", "./chart/");
  expect(requests.every(url => new URL(url).origin === new URL(baseURL!).origin)).toBe(true);
  expect(requests.some(url => /\/assets\/.*\.js|\/auth\/|\/api\/market\//.test(url))).toBe(false);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await page.getByText("Does Axionex execute live orders?", { exact: true }).click();
  await expect(page.getByText(/does not submit real orders/)).toBeVisible();
});
