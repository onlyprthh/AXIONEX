import { expect, test } from "@playwright/test";
test("Axionex overview has real local interactions and no market requests", async ({page,baseURL}) => {
  const access=process.env.NEXUS_BROWSER_ACCESS_URL;
  if(access){if(new URL(access).origin!==new URL(baseURL!).origin)throw Error("Preview access URL must match test origin");await page.goto(access);}
  const requests:string[]=[];const errors:string[]=[];
  page.on("request",req=>requests.push(req.url()));page.on("pageerror",e=>errors.push(e.message));
  expect((await page.goto("/overview.html"))?.status()).toBe(200);
  await expect(page.getByRole("heading",{name:/Analyze.*Plan.*Refine/})).toBeVisible();
  await page.getByRole("button",{name:"Volume profiles",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Understand the distribution"})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Precision without clutter"})).toBeHidden();
  await page.getByRole("link",{name:/02 Analysis/}).click();
  await expect(page.getByRole("heading",{name:"Precision without clutter"})).toBeVisible();
  await page.getByRole("button",{name:"Data",exact:true}).click();
  await expect(page.locator(".road:visible")).toHaveCount(1);
  await page.getByRole("button",{name:"All",exact:true}).click();
  await expect(page.locator(".road:visible")).toHaveCount(5);
  await expect(page.getByRole("link",{name:/Enter workspace/})).toHaveAttribute("href","./chart/");
  expect(requests.every(url=>new URL(url).origin===new URL(baseURL!).origin)).toBe(true);
  expect(requests.some(url=>/\/assets\/.*\.js|\/auth\/|\/api\/market\//.test(url))).toBe(false);
  for(const width of [1440,768,390,320]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);}
  await page.getByText("Does Axionex execute live orders?",{exact:true}).click();
  await expect(page.getByText(/does not submit real orders/)).toBeVisible();
  expect(errors).toEqual([]);
});
