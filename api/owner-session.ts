import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isApprovedOwner, OWNER_EMAIL } from "../src/owner/owner-contract.js";

const endpoint = "/api/owner-session";
const cookies = {
  flow: "__Host-axionex-oauth",
  access: "__Host-axionex-access",
  refresh: "__Host-axionex-refresh",
};
const avatarStyles = new Set(["graphite", "silver", "google"]);
const authTimeout = 5_000;

type Tokens = { access_token: string; refresh_token: string; expires_in: number };

function cookie(name: string, value: string, age: number) {
  return `${name}=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax`;
}

function appendCookies(res: ServerResponse, values: string[]) {
  const current = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", [...(Array.isArray(current) ? current : []), ...values]);
}

function clearSession(res: ServerResponse) {
  appendCookies(res, [cookie(cookies.access, "", 0), cookie(cookies.refresh, "", 0)]);
}

function token(value: unknown): value is string {
  return typeof value === "string" && value.length <= 3500 && /^[A-Za-z0-9._~-]+$/.test(value);
}

function readTokens(value: unknown): Tokens {
  if (!value || typeof value !== "object") throw new Error("Missing Auth tokens");
  const { access_token, refresh_token, expires_in } = value as Record<string, unknown>;
  if (!token(access_token) || !token(refresh_token) || typeof expires_in !== "number" ||
      !Number.isSafeInteger(expires_in) || expires_in <= 0) throw new Error("Invalid Auth tokens");
  return { access_token, refresh_token, expires_in };
}

function accessExpiry(access: string): number {
  try {
    const claims: unknown = JSON.parse(Buffer.from(access.split(".")[1] ?? "", "base64url").toString());
    const exp = (claims as { exp?: unknown } | null)?.exp;
    return typeof exp === "number" && Number.isSafeInteger(exp) ? exp : 0;
  } catch {
    return 0;
  }
}

function chartPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 1024 || !/^\/chart\/?(?:\?|$)/.test(value)) return "/chart";
  const url = new URL(value, "https://chart.invalid");
  for (const key of ["code", "error", "error_description", "error_code", "auth"]) url.searchParams.delete(key);
  return url.pathname + url.search;
}

function reply(res: ServerResponse, status: number, value: object) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(value));
}

function redirect(res: ServerResponse, location: string) {
  res.statusCode = 303;
  res.setHeader("Location", location);
  res.end();
}

export function createOwnerSessionHandler(env: NodeJS.ProcessEnv, fetchAuth: typeof fetch = fetch) {
  const allowedOrigins = new Set([
    env.AXIONEX_OWNER_ORIGIN,
    env.VERCEL_URL && `https://${env.VERCEL_URL}`,
    env.VERCEL_BRANCH_URL && `https://${env.VERCEL_BRANCH_URL}`,
  ].filter(Boolean));
  const enabled = env.AXIONEX_SERVER_SESSION === "1" ||
    (env.VERCEL_ENV === "preview" && env.VERCEL_GIT_COMMIT_REF === "cloud-core");
  async function auth(path: string, method: string, access?: string, data?: object) {
    const base = env.VITE_SUPABASE_URL;
    const key = env.VITE_SUPABASE_ANON_KEY;
    if (!base || !key || new URL(base).protocol !== "https:") throw new Error("Auth configuration unavailable");
    return fetchAuth(new URL("/auth/v1/" + path, base), {
      method, redirect: "error", signal: AbortSignal.timeout(authTimeout),
      headers: {
        apikey: key,
        ...(access && { Authorization: `Bearer ${access}` }),
        ...(data && { "Content-Type": "application/json" }),
      },
      body: data && JSON.stringify(data),
    });
  }
  async function userFor(access: string) {
    const result = await auth("user", "GET", access);
    if (result.status === 401 || result.status === 403) return null;
    if (!result.ok) throw new Error("Auth verification unavailable");
    return await result.json() as unknown;
  }
  function saveSession(res: ServerResponse, tokens: Tokens) {
    appendCookies(res, [
      cookie(cookies.access, tokens.access_token, tokens.expires_in),
      cookie(cookies.refresh, tokens.refresh_token, 30 * 24 * 60 * 60),
    ]);
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    const origin = `https://${req.headers.host}`;
    if (!enabled || !allowedOrigins.has(origin)) return reply(res, 404, { error: "Owner session route unavailable" });
    // Parse a request target against a fixed origin. Request headers never
    // choose an upstream API or an OAuth callback domain.
    let url: URL;
    try {
      url = new URL(req.url ?? endpoint, origin);
    } catch {
      return reply(res, 400, { error: "Invalid request target" });
    }
    if (url.origin !== origin || url.pathname !== endpoint) return reply(res, 404, { error: "Unknown owner session route" });
    const action = url.searchParams.get("action");
    const method = action === "callback" ? "GET" : "POST";
    if (req.method !== method) {
      res.setHeader("Allow", method);
      return reply(res, 405, { error: "Method not allowed" });
    }
    if (method === "POST" && req.headers.origin !== origin) {
      return reply(res, 403, { error: "Same-origin request required" });
    }
    const jar = new Map<string, string>();
    for (const entry of (req.headers.cookie ?? "").split(";")) {
      const part = entry.trim();
      const separator = part.indexOf("=");
      if (separator > 0) jar.set(part.slice(0, separator), part.slice(separator + 1));
    }

    try {
      if (action === "start") {
        const verifier = randomBytes(32).toString("base64url");
        const flow = Buffer.from(JSON.stringify({ verifier, next: chartPath(url.searchParams.get("next")) })).toString("base64url");
        const authorize = new URL("/auth/v1/authorize", env.VITE_SUPABASE_URL);
        if (authorize.protocol !== "https:" || !env.VITE_SUPABASE_ANON_KEY) throw new Error("Auth configuration unavailable");
        authorize.search = new URLSearchParams({
          provider: "google",
          redirect_to: `${origin}${endpoint}?action=callback`,
          code_challenge: createHash("sha256").update(verifier).digest("base64url"),
          code_challenge_method: "s256",
          login_hint: OWNER_EMAIL,
          prompt: "select_account",
        }).toString();
        appendCookies(res, [cookie(cookies.flow, flow, 600)]);
        return reply(res, 200, { url: authorize.toString() });
      }

      if (action === "callback") {
        const entry = jar.get(cookies.flow);
        const code = url.searchParams.get("code");
        appendCookies(res, [cookie(cookies.flow, "", 0)]);
        if (!token(entry) || !token(code)) return redirect(res, "/chart?auth=retry");
        let flow: { verifier?: unknown; next?: unknown };
        try {
          flow = JSON.parse(Buffer.from(entry, "base64url").toString());
        } catch {
          return redirect(res, "/chart?auth=retry");
        }
        if (!flow || typeof flow.verifier !== "string" || !/^[\w-]{43}$/.test(flow.verifier)) return redirect(res, "/chart?auth=retry");
        const result = await auth("token?grant_type=pkce", "POST", undefined, { auth_code: code, code_verifier: flow.verifier });
        if (!result.ok) return redirect(res, "/chart?auth=retry");
        const tokens = readTokens(await result.json());
        if (!isApprovedOwner(await userFor(tokens.access_token))) {
          return redirect(res, "/chart?auth=denied");
        }
        saveSession(res, tokens);
        return redirect(res, chartPath(flow.next));
      }

      if (action !== "session" && action !== "logout" && action !== "avatar") return reply(res, 404, { error: "Unknown owner session action" });
      const refresh = jar.get(cookies.refresh);
      let access = jar.get(cookies.access);
      // Unverified expiry only decides whether to attempt refresh. Owner
      // approval always comes from Supabase Auth's verified user response.
      let user = token(access) && accessExpiry(access) > Date.now() / 1000 + 60 ? await userFor(access) : null;
      if (!user && token(refresh)) {
        const result = await auth("token?grant_type=refresh_token", "POST", undefined, { refresh_token: refresh });
        if (result.ok) {
          const tokens = readTokens(await result.json());
          access = tokens.access_token;
          user = await userFor(access);
          if (isApprovedOwner(user)) saveSession(res, tokens);
        } else if (![400, 401, 403].includes(result.status)) {
          throw new Error("Auth refresh unavailable");
        }
      }
      if (!token(access) || !user) {
        // A stale refresh response must never erase a newer rotation from another request.
        if (action === "logout") {
          clearSession(res);
          return reply(res, 200, {});
        }
        return reply(res, 401, { error: "Owner sign-in required" });
      }
      if (!isApprovedOwner(user)) {
        return reply(res, 403, { error: "Verified workspace owner required" });
      }
      if (action === "logout") {
        const result = await auth("logout?scope=local", "POST", access);
        if (!result.ok && result.status !== 401) throw new Error("Auth logout unavailable");
        clearSession(res);
        return reply(res, 200, {});
      }
      if (action === "avatar") {
        const style = url.searchParams.get("style");
        if (!style || !avatarStyles.has(style)) return reply(res, 400, { error: "Invalid avatar style" });
        const result = await auth("user", "PUT", access, { data: { workstation_avatar: style } });
        if (!result.ok) throw new Error("Avatar update unavailable");
        const updated = await userFor(access);
        const metadata = (updated as { user_metadata?: { workstation_avatar?: unknown } } | null)?.user_metadata;
        if (!isApprovedOwner(updated) || metadata?.workstation_avatar !== style) throw new Error("Avatar update could not be verified");
        user = updated;
      }
      return reply(res, 200, { user, access_token: access, expires_at: accessExpiry(access) });
    } catch {
      if (action === "callback") return redirect(res, "/chart?auth=retry");
      return reply(res, 503, { error: "Owner session temporarily unavailable" });
    }
  };
}

export default createOwnerSessionHandler(process.env);
