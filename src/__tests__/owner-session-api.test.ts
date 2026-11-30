// @vitest-environment node
import { createHash } from "node:crypto";
import { createServer, request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOwnerSessionHandler } from "../../api/owner-session.ts";
import { OWNER_EMAIL, OWNER_ID } from "../owner/owner-contract.ts";

const origin = "https://preview.example.test";
const owner = { id: OWNER_ID, email: OWNER_EMAIL, app_metadata: { nexus_owner: true }, user_metadata: {} };

function tokens(id: string) {
  const claims = Buffer.from(JSON.stringify({ sub: OWNER_ID, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
  return { access_token: `header.${claims}.${id}`, refresh_token: `refresh-${id}`, expires_in: 3600 };
}

function cookiePairs(response: Response) {
  return response.headers.getSetCookie().map(value => value.split(";")[0]);
}

function assertSecureCookies(response: Response) {
  for (const value of response.headers.getSetCookie()) {
    expect(value).toMatch(/^__Host-axionex-/);
    expect(value).toContain("; Path=/;");
    expect(value).toContain("; Secure; HttpOnly; SameSite=Lax");
    expect(value).not.toContain("Domain=");
  }
}

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function fixture(upstream: typeof fetch, enabled = true) {
  const handler = createOwnerSessionHandler({
    VITE_SUPABASE_URL: "https://supabase.example.test",
    VITE_SUPABASE_ANON_KEY: "publishable-test",
    AXIONEX_OWNER_ORIGIN: origin,
    AXIONEX_SERVER_SESSION: enabled ? "1" : "0",
  }, upstream);
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  close = () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture server missing port");
  return (query: string, options: { cookie?: string; method?: string; origin?: string; host?: string } = {}) =>
    new Promise<Response>((resolve, reject) => {
      // fetch supplies the URL's authority as Host; use node:http to exercise
      // the production host check without changing the network destination.
      const req = request({
        hostname: "127.0.0.1", port: address.port, path: `/api/owner-session?${query}`,
        method: options.method ?? "POST",
        headers: {
          Host: options.host ?? new URL(origin).host,
          Origin: options.origin ?? origin,
          ...(options.cookie && { Cookie: options.cookie }),
        },
      }, res => {
        const chunks: Buffer[] = [];
        res.on("data", chunk => chunks.push(Buffer.from(chunk)));
        res.on("error", reject);
        res.on("end", () => {
          const headers = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
          resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers }));
        });
      });
      req.on("error", reject);
      req.end();
    });
}

describe("same-origin owner Auth API", () => {
  it("exchanges PKCE server-side, restores the owner, rotates refresh, and signs out", async () => {
    const first = tokens("first");
    const renewed = tokens("renewed");
    let challenge = "";
    let avatar: string | undefined;
    const upstream = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const access = new Headers(init?.headers).get("Authorization");
      expect(url.origin).toBe("https://supabase.example.test");
      if (url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "pkce") {
        const { auth_code, code_verifier } = JSON.parse(String(init?.body));
        expect(auth_code).toBe("provider-code");
        expect(createHash("sha256").update(code_verifier).digest("base64url")).toBe(challenge);
        return Response.json(first);
      }
      if (url.pathname === "/auth/v1/token") {
        expect(url.searchParams.get("grant_type")).toBe("refresh_token");
        expect(JSON.parse(String(init?.body))).toEqual({ refresh_token: first.refresh_token });
        return Response.json(renewed);
      }
      if (url.pathname === "/auth/v1/logout") {
        expect(access).toBe(`Bearer ${renewed.access_token}`);
        expect(url.searchParams.get("scope")).toBe("local");
        return new Response(null, { status: 204 });
      }
      expect(url.pathname).toBe("/auth/v1/user");
      expect([`Bearer ${first.access_token}`, `Bearer ${renewed.access_token}`]).toContain(access);
      if (init?.method === "PUT") avatar = JSON.parse(String(init.body)).data.workstation_avatar;
      return Response.json({ ...owner, user_metadata: { workstation_avatar: avatar } });
    });
    const send = await fixture(upstream);
    const start = await send("action=start&next=%2Fchart%3Fsymbol%3DBTCUSD");
    expect(start.status).toBe(200);
    assertSecureCookies(start);
    expect(start.headers.get("Cache-Control")).toContain("no-store");
    const authorize = new URL((await start.json()).url);
    challenge = authorize.searchParams.get("code_challenge") ?? "";
    expect(challenge).toHaveLength(43);
    expect(authorize.searchParams.get("redirect_to")).toBe(origin + "/api/owner-session?action=callback");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("s256");

    const callback = await send("action=callback&code=provider-code", { method: "GET", cookie: cookiePairs(start)[0] });
    expect(callback.status).toBe(303);
    expect(callback.headers.get("Location")).toBe("/chart?symbol=BTCUSD");
    assertSecureCookies(callback);
    expect(await callback.text()).toBe("");
    const current = cookiePairs(callback).slice(1);
    const restored = await send("action=session", { cookie: current.join("; ") });
    expect(restored.status).toBe(200);
    expect(restored.headers.getSetCookie()).toEqual([]);
    expect(await restored.json()).toMatchObject({ user: owner, access_token: first.access_token });
    const refresh = await send("action=session", { cookie: current[1] });
    expect(refresh.status).toBe(200);
    assertSecureCookies(refresh);
    expect(await refresh.json()).toEqual({
      user: owner, access_token: renewed.access_token, expires_at: expect.any(Number),
    });
    const updated = await send("action=avatar&style=silver", { cookie: cookiePairs(refresh).join("; ") });
    expect((await updated.json()).user.user_metadata.workstation_avatar).toBe("silver");
    const logout = await send("action=logout", { cookie: cookiePairs(refresh).join("; ") });
    expect(logout.status).toBe(200);
    expect(logout.headers.getSetCookie().every(value => value.includes("Max-Age=0"))).toBe(true);
    expect((await send("action=session")).status).toBe(401);
  });

  it("rejects cross-origin writes, untrusted hosts, missing PKCE and unapproved users", async () => {
    const upstream = vi.fn<typeof fetch>(async input =>
      new URL(String(input)).pathname === "/auth/v1/user"
        ? Response.json({ ...owner, app_metadata: {} })
        : Response.json(tokens("unapproved")));
    const send = await fixture(upstream);
    expect((await send("action=start", { origin: "https://other.example.test" })).status).toBe(403);
    expect((await send("action=start", { host: "other.example.test" })).status).toBe(404);
    const missing = await send("action=callback&code=provider-code", { method: "GET" });
    expect(missing.headers.get("Location")).toBe("/chart?auth=retry");
    expect(upstream).not.toHaveBeenCalled();
    const start = await send("action=start&next=https%3A%2F%2Fother.example.test");
    const denied = await send("action=callback&code=provider-code", { method: "GET", cookie: cookiePairs(start)[0] });
    expect(denied.headers.get("Location")).toBe("/chart?auth=denied");
    expect(cookiePairs(denied)).toEqual(["__Host-axionex-oauth="]);
    expect((await send("action=session", { cookie: `__Host-axionex-access=${tokens("unapproved").access_token}` })).status).toBe(403);
  });

  it("leaves the browser cookies intact on temporary failures and disables the endpoint outside rollout", async () => {
    const upstream = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }));
    const send = await fixture(upstream);
    const error = await send("action=session", { cookie: "__Host-axionex-refresh=issued-token" });
    expect(error.status).toBe(503);
    expect(error.headers.getSetCookie()).toEqual([]);
    await close?.();
    close = undefined;
    const disabled = await fixture(upstream, false);
    expect((await disabled("action=session")).status).toBe(404);
  });
});
