import { expect, test } from "@playwright/test";
import { chartRoute, fixtureAuthHost, fixtureOwnerId, mockHosted, openHosted } from "./hosted-fixtures";

test.skip(process.env.AXIONEX_BROWSER_SERVER_SESSION !== "1", "Requires the server-session fixture build");

test("starts same-origin Google sign-in and restores, refreshes, and signs out across tabs", async ({ context, page, baseURL }) => {
  const origin = baseURL!;
  await mockHosted(context, origin);
  await context.addInitScript(expectedOrigin => {
    if (location.origin !== expectedOrigin) return;
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === "sb-nexus-fixture-auth-token") {
        document.documentElement.dataset.legacyAuthRead = "true";
        throw new Error("Legacy auth storage read");
      }
      return read.call(this, key);
    };
  }, origin);

  let active = false;
  let sessions = 0;
  let signedOut = 0;
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  const payload = Buffer.from(JSON.stringify({ sub: fixtureOwnerId, exp: expires_at })).toString("base64url");
  const user = { id: fixtureOwnerId, email: "cyberproggrame@gmail.com", app_metadata: { nexus_owner: true },
    user_metadata: { full_name: "Fixture Owner", workstation_avatar: "graphite" } };

  await context.route(`${fixtureAuthHost}/auth/v1/authorize?*`, route => {
    active = true;
    return route.fulfill({ status: 303, headers: { Location: origin + chartRoute } });
  });
  await context.route(`${origin}/api/owner-session?*`, route => {
    const request = route.request();
    const url = new URL(request.url());
    expect(request.method()).toBe("POST");
    expect(request.headers().origin).toBe(origin);
    switch (url.searchParams.get("action")) {
      case "start":
        expect(url.searchParams.get("next")).toBe(chartRoute);
        return route.fulfill({ json: { url: `${fixtureAuthHost}/auth/v1/authorize?provider=google` } });
      case "session":
        if (!active) return route.fulfill({ status: 401, json: {} });
        sessions++;
        return route.fulfill({ json: { user, expires_at, access_token: `header.${payload}.fixture-${sessions}` } });
      case "logout":
        active = false;
        signedOut++;
        return route.fulfill({ json: {} });
      default:
        return route.fulfill({ status: 404, json: {} });
    }
  });

  const cloudAuthCalls: string[] = [];
  const cloudTokens: string[] = [];
  context.on("request", request => {
    const url = new URL(request.url());
    if (url.origin !== fixtureAuthHost) return;
    if (url.pathname === "/auth/v1/token" || url.pathname === "/auth/v1/user") cloudAuthCalls.push(url.pathname);
    if (url.pathname.startsWith("/rest/v1/")) cloudTokens.push(request.headers().authorization ?? "");
  });
  await page.goto(chartRoute);
  // A-036 addendum: no login page — the chart opens straight away and
  // sign-in lives in the header.
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(page.locator(".nexus-shell")).toBeVisible();
  await expect.poll(() => cloudTokens.some(value => /^Bearer header\./.test(value))).toBe(true);
  await page.reload();
  await expect(page.locator(".nexus-shell")).toBeVisible();
  const second = await context.newPage();
  await openHosted(second);

  const previous = sessions;
  await second.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => sessions).toBeGreaterThan(previous);
  await second.getByRole("button", { name: "Account profile" }).click();
  await second.getByText("Sign out", { exact: true }).click();
  // The chart stays open after sign-out; the header offers sign-in again.
  await expect(second.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-legacy-auth-read");
  await expect(second.locator("html")).not.toHaveAttribute("data-legacy-auth-read");
  expect(signedOut).toBe(1);
  expect(cloudAuthCalls).toEqual([]);
});
