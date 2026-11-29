import { expect, test } from "@playwright/test";
test("compact product overview preserves useful content and real navigation", async ({page,baseURL}) => {
  const access=process.env.NEXUS_BROWSER_ACCESS_URL;
  if(access){if(new URL(access).origin!==new URL(baseURL!).origin)throw Error("Preview access URL must match test origin");await page.goto(access);}
  const requests:string[]=[];const errors:string[]=[];
  page.on("request",req=>requests.push(req.url()));page.on("pageerror",e=>errors.push(e.message));
  expect((await page.goto("/overview.html"))?.status()).toBe(200);
  await expect(page.getByRole("heading",{name:/Your analysis.*Your workspace/})).toBeVisible();
  await expect(page.getByRole("link",{name:/Enter workspace/})).toHaveAttribute("href","./chart/");
  await expect(page.locator(".features article")).toHaveCount(3);
  await page.getByText("Upcoming improvements",{exact:true}).click();
  await expect(page.getByText("Planned, without guaranteed release dates.")).toBeVisible();
  await page.getByText("Data and execution limitations",{exact:true}).click();
  await expect(page.getByText(/Paper trades are simulations/)).toBeVisible();
  await expect(page.getByText("Planned, without guaranteed release dates.")).toBeHidden();
  for(const width of [1440,768,390,320]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);}
  expect(requests.every(url=>new URL(url).origin===new URL(baseURL!).origin)).toBe(true);
  expect(requests.some(url=>/\/assets\/.*\.js|\/auth\/|\/api\/market\//.test(url))).toBe(false);
  expect(errors).toEqual([]);
});
