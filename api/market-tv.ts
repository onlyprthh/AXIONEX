import type { IncomingMessage, ServerResponse } from "node:http";
import { createMarketMiddleware } from "../server/market-bridge.ts";

const middleware = createMarketMiddleware({ providers: ["tradingview"], tvSession: process.env.TV_SESSIONID, tvSignature: process.env.TV_SESSIONID_SIGN });
const actions = new Set(["search", "symbol", "candles", "quotes", "stream"]);
const owner = "7d25ea41-6e15-4047-b12c-6aa4f4e17dd7";

function error(res: ServerResponse, status: number, message: string): void {
  if (res.writableEnded || res.destroyed) return;
  if (!res.headersSent) {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify({ error: message }));
  } else res.end();
}

async function isOwner(req: IncomingMessage): Promise<boolean> {
  const authorization = req.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return false;
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Owner verification is not configured");
  const endpoint = new URL("/auth/v1/user", url);
  if (endpoint.protocol !== "https:") throw new Error("Invalid auth endpoint");
  const response = await fetch(endpoint, { headers: { Authorization: authorization, apikey: key }, signal: AbortSignal.timeout(5000), redirect: "error" });
  if (response.status === 401 || response.status === 403) return false;
  if (!response.ok) throw new Error("Owner verification unavailable");
  const user = await response.json() as { id?: string; app_metadata?: { nexus_owner?: boolean } };
  return user.id === owner && user.app_metadata?.nexus_owner === true;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "GET") { error(res, 405, "GET required"); return; }
  try {
    if (!await isOwner(req)) { error(res, 401, "Verified workspace owner required"); return; }
  } catch { error(res, 503, "Owner verification unavailable"); return; }
  if (res.destroyed) return;
  const url = new URL(req.url ?? "/", "http://localhost");
  const action = url.pathname.startsWith("/api/market/tv/") ? url.pathname.split("/").filter(Boolean).at(-1) : url.searchParams.get("bridgeAction");
  if (!action || !actions.has(action)) { error(res, 404, "Unknown market endpoint"); return; }
  url.searchParams.delete("bridgeAction");
  const symbols = url.searchParams.get("symbols");
  if (symbols && symbols.split(",").length > 100) { error(res, 400, "Too many symbols"); return; }
  if (url.search.length > 8192) { error(res, 400, "Request too large"); return; }
  const count = url.searchParams.get("count");
  if (count && (!Number.isInteger(Number(count)) || Number(count) < 1 || Number(count) > 20000)) { error(res, 400, "Invalid candle count"); return; }
  req.url = "/api/market/tv/" + action + url.search;
  await new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); res.off("finish", done); res.off("close", done); resolve(); };
    const timer = setTimeout(() => {
      if (action === "stream" && res.headersSent) res.end();
      else error(res, 504, "Market bridge timed out");
    }, action === "stream" ? 45000 : 30000);
    res.once("finish", done);
    res.once("close", done);
    middleware(req, res, () => error(res, 404, "Market route not found"));
  });
}
