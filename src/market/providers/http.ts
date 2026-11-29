import { ProviderError } from "../types.ts";
import { hostedTvBridge } from "../bridge-config.ts";

/** Base URL of the market bridge (server/market-bridge.ts), honouring Vite's `base`. */
export function bridgeUrl(path: string): string {
  if (path.startsWith("tv/")) {
    const hosted = hostedTvBridge(import.meta.env.VITE_TV_BRIDGE_URL as string | undefined);
    if (hosted) return `${hosted}/${path}`;
  }
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
  return `${base}/api/market/${path}`;
}

/** Owner session is sent only to our own Vercel API, never to an external bridge. */
export function nativeTvBridge(): boolean {
  return import.meta.env.MODE === "cloud" && import.meta.env.VITE_TV_NATIVE_BRIDGE === "1" && !hostedTvBridge(import.meta.env.VITE_TV_BRIDGE_URL as string | undefined);
}
export function nativeTvHeaders(): Record<string, string> {
  if (!nativeTvBridge()) return {};
  try {
    const url = new URL(import.meta.env.VITE_SUPABASE_URL as string);
    const session = JSON.parse(localStorage.getItem("sb-" + url.hostname.split(".")[0] + "-auth-token") ?? "null") as { access_token?: unknown } | null;
    const token = session?.access_token;
    return typeof token === "string" && token.trim() && !/\s/.test(token) ? { Authorization: "Bearer " + token } : {};
  } catch { return {}; }
}

/** GET JSON from the bridge; bridge errors become ProviderErrors carrying the status. */
export async function bridgeGet<T>(
  provider: string,
  path: string,
  params: Record<string, string | number | undefined>,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<T> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  const needsOwner = provider === "tradingview" && nativeTvBridge();
  const headers = needsOwner ? nativeTvHeaders() : undefined;
  if (needsOwner && !headers?.Authorization) throw new ProviderError(provider, "Owner session required for native market bridge", 401);
  let res: Response;
  try {
    res = await fetchImpl(`${bridgeUrl(path)}?${q.toString()}`, { signal, headers, redirect: needsOwner ? "error" : undefined });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ProviderError(provider, `bridge unreachable (${(err as Error).message})`);
  }
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Not JSON (e.g. the static host has no bridge): keep the status.
      if (res.status === 404) message = "market bridge endpoint not available";
    }
    throw new ProviderError(provider, message, res.status);
  }
  try { return (await res.json()) as T; }
  catch { throw new ProviderError(provider, "market bridge returned invalid JSON", 502); }
}
