import type { ServerResponse } from "node:http";
import type { Connect, Plugin } from "vite";
import { createQuoteWatchLifecycle } from "./quote-watch-lifecycle.js";
import { createRequestLifetime } from "./request-lifetime.js";

/**
 * Server half of the live market-data layer, mounted under `/api/market` by
 * both `vite` (dev) and `vite preview`.
 *
 * Two providers cannot run in a browser:
 *   - Yahoo Finance blocks cross-origin requests and wants a cookie + crumb.
 *   - TradingView-API (Mathieu2301, unofficial) has to set an `Origin` header
 *     on its websocket, which browsers forbid.
 * Both are reached from here and served to the page as plain JSON, with live
 * TradingView quotes streamed as Server-Sent Events. Binance needs no bridge.
 *
 *   GET /api/market/health
 *   GET /api/market/yahoo/search?q=&type=
 *   GET /api/market/yahoo/chart?symbol=&interval=&range=|period1=&period2=
 *   GET /api/market/tv/search?q=&type=
 *   GET /api/market/tv/symbol?symbol=
 *   GET /api/market/tv/candles?symbol=&timeframe=&count=&from=&to=   (seconds)
 *   GET /api/market/tv/quotes?symbols=a,b
 *   GET /api/market/tv/stream?symbols=a,b                            (SSE)
 *
 * Errors come back as `{ error, status }` with a 4xx/5xx status so the page
 * falls back to the next provider.
 */

export interface MarketBridgeOptions {
  /** Enabled providers (parsed VITE_DATA_PROVIDERS). */
  providers: string[];
  /** TradingView `sessionid` / `sessionid_sign` cookies — server-only, optional. */
  tvSession?: string;
  tvSignature?: string;
}

class BridgeError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

// ── Yahoo ──────────────────────────────────────────────────

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const YAHOO_HOST = "https://query2.finance.yahoo.com";
const CRUMB_TTL_MS = 30 * 60_000;
/** After a 429, answer straight away for a while instead of hammering Yahoo. */
const YAHOO_COOLDOWN_MS = 60_000;

function createYahoo() {
  let session: { cookie: string; crumb: string; at: number } | null = null;
  let sessionPromise: Promise<{ cookie: string; crumb: string; at: number }> | null = null;
  let coolUntil = 0;

  async function handshake() {
    // fc.yahoo.com answers 404 but sets the A3 cookie the crumb is tied to.
    const first = await fetch("https://fc.yahoo.com/", { headers: { "User-Agent": UA }, redirect: "manual", signal: AbortSignal.timeout(10_000) });
    const cookie = first.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const res = await fetch(`${YAHOO_HOST}/v1/test/getcrumb`, {
      headers: { "User-Agent": UA, ...(cookie ? { Cookie: cookie } : {}) },
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    const crumb = (await res.text()).trim();
    if (!res.ok || !crumb || crumb.includes(" ")) {
      throw new BridgeError(`Yahoo refused the session (HTTP ${res.status}${crumb ? `: ${crumb.slice(0, 60)}` : ""})`, res.status === 429 ? 429 : 502);
    }
    return { cookie, crumb, at: Date.now() };
  }

  async function getSession(fresh: boolean) {
    if (!fresh && session && Date.now() - session.at < CRUMB_TTL_MS) return session;
    sessionPromise ??= handshake().finally(() => {
      sessionPromise = null;
    });
    session = await sessionPromise;
    return session;
  }

  async function get(path: string, params: URLSearchParams): Promise<unknown> {
    if (Date.now() < coolUntil) {
      throw new BridgeError("Yahoo is rate-limiting this IP (cooling down)", 429);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      let s: { cookie: string; crumb: string } | null = null;
      try {
        s = await getSession(attempt > 0);
      } catch (err) {
        if (err instanceof BridgeError && err.status === 429) coolUntil = Date.now() + YAHOO_COOLDOWN_MS;
        throw err;
      }
      const q = new URLSearchParams(params);
      q.set("crumb", s.crumb);
      const res = await fetch(`${YAHOO_HOST}${path}?${q.toString()}`, {
        headers: { "User-Agent": UA, Cookie: s.cookie, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      if (res.ok) return res.json();
      if ((res.status === 401 || res.status === 403 || res.status === 429) && attempt === 0) continue;
      if (res.status === 429) coolUntil = Date.now() + YAHOO_COOLDOWN_MS;
      const text = (await res.text().catch(() => "")).slice(0, 200);
      throw new BridgeError(`Yahoo HTTP ${res.status}${text ? `: ${text}` : ""}`, res.status === 404 ? 404 : res.status === 429 ? 429 : 502);
    }
    throw new BridgeError("Yahoo request failed", 502);
  }

  return {
    search: (q: string) =>
      get("/v1/finance/search", new URLSearchParams({ q, quotesCount: "25", newsCount: "0", listsCount: "0", enableFuzzyQuery: "false" })),
    chart: (symbol: string, params: URLSearchParams) =>
      get(`/v8/finance/chart/${encodeURIComponent(symbol)}`, params),
  };
}

// ── TradingView-API ────────────────────────────────────────

type TvData = typeof import("@mathieuc/tradingview/data");


/** Our interval → TradingView's resolution: minutes as a count, then D / W / M. */
function tvResolution(tf: string): string {
  const m = /^(\d+)(m|h|d|w|M)$/.exec(tf);
  if (!m) return tf;
  const n = Number(m[1]);
  switch (m[2]) {
    case "m":
      return String(n);
    case "h":
      return String(n * 60);
    case "d":
      return `${n}D`;
    case "w":
      return `${n}W`;
    default:
      return `${n}M`;
  }
}

function createTradingView(opts: MarketBridgeOptions) {
  const credentials = opts.tvSession ? { session: opts.tvSession, signature: opts.tvSignature } : undefined;
  let libs: Promise<TvData> | null = null;
  const load = () => {
    libs ??= import("@mathieuc/tradingview/data")
      .catch((err: unknown) => {
        libs = null;
        throw new BridgeError(`@mathieuc/tradingview is not installed (${(err as Error).message})`, 501);
      });
    return libs;
  };

  // One-shot data operations own their upstream sessions and connections.
  // The library closes those resources on success, error and cancellation.
  // Do not keep an idle websocket alive across serverless requests.
  const run = async <T>(signal: AbortSignal, fn: (data: TvData) => Promise<T>): Promise<T> => {
    try {
      const data = await load();
      signal.throwIfAborted();
      return await fn(data);
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      const e = err as { code?: string; message?: string };
      const status = signal.aborted || e.code === "TIMEOUT" || e.code === "ABORTED" ? 504 :
        e.code === "SYMBOL_ERROR" || e.code === "NO_DATA" || e.code === "QUOTE_ERROR" ? 404 : 502;
      throw new BridgeError(`TradingView: ${e.code ? `${e.code} ` : ""}${e.message ?? String(err)}`, status);
    }
  };
  const connectionOptions = (signal: AbortSignal) => ({ signal, timeoutMs: 24_000, ...(credentials ? { credentials } : {}) });

  // ── live quotes: one watcher for the union of every open stream ──
  const listeners = new Map<string, Set<ServerResponse>>();
  const sendStream = (res: ServerResponse, frame: string) => {
    if (res.destroyed || res.writableEnded) return;
    // End a slow stream rather than accumulating an unbounded write buffer.
    if (!res.write(frame)) res.destroy();
  };
  const broadcast = (symbol: string, payload: unknown) => {
    const set = listeners.get(symbol);
    if (!set) return;
    const line = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of set) sendStream(res, line);
  };
  const lifecycle = createQuoteWatchLifecycle(async (symbols, isCurrent, signal) => {
    const data = await load();
    signal.throwIfAborted();
    return data.watchQuotes(
      { symbols, fields: ["lp", "lp_time", "bid", "ask", "ch", "chp", "volume", "open_price", "high_price", "low_price", "prev_close_price"], signal, timeoutMs: 15_000, ...(credentials ? { credentials } : {}) },
      {
        onData: (symbol, quote) => { if (isCurrent()) broadcast(symbol, { symbol, ...quote }); },
        onError: () => { if (isCurrent()) console.warn("[market-bridge] TradingView stream error"); },
      },
    );
  }, () => console.warn("[market-bridge] TradingView watcher lifecycle error"));
  const restart = () => lifecycle.setSymbols([...listeners.keys()]);

  return {
    search: (signal: AbortSignal, q: string, type?: string) =>
      run(signal, data => data.searchMarkets(q, { signal, ...(type ? { type } : {}) })),
    symbol: (signal: AbortSignal, symbol: string) => run(signal, data => data.getSymbolInfo({ symbol, ...connectionOptions(signal) })),
    quotes: (signal: AbortSignal, symbols: string[]) => run(signal, data => data.getQuotes({ symbols, ...connectionOptions(signal) })),
    candles: (signal: AbortSignal, symbol: string, timeframe: string, count?: number, from?: number, to?: number) =>
      run(signal, data =>
        data.getCandles({
          symbol,
          timeframe: tvResolution(timeframe),
          ...connectionOptions(signal),
          ...(from != null ? { from, maxCount: 20_000 } : { count: count ?? 300 }),
          ...(to != null ? { to } : {}),
        }),
      ),
    stream(symbols: string[], res: ServerResponse) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "private, no-store, no-transform",
        Connection: "keep-alive",
      });
      res.write(": connected\n\n");
      for (const s of symbols) {
        if (!listeners.has(s)) listeners.set(s, new Set());
        listeners.get(s)!.add(res);
      }
      restart();
      const ping = setInterval(() => sendStream(res, ": ping\n\n"), 15_000);
      const cleanup = () => {
        clearInterval(ping);
        for (const s of symbols) {
          const set = listeners.get(s);
          set?.delete(res);
          if (set && set.size === 0) listeners.delete(s);
        }
        restart();
        res.off("close", cleanup);
        res.off("finish", cleanup);
      };
      res.once("close", cleanup);
      res.once("finish", cleanup);
    },
  };
}

// ── routing ────────────────────────────────────────────────

function num(v: string | null): number | undefined {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function list(v: string | null): string[] {
  return (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 100);
}

export function createMarketMiddleware(opts: MarketBridgeOptions): Connect.NextHandleFunction {
  const yahoo = opts.providers.includes("yahoo") ? createYahoo() : null;
  const tv = opts.providers.includes("tradingview") ? createTradingView(opts) : null;

  return (req, res, next) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/api/market/")) return next();
    const route = url.pathname.slice("/api/market/".length).replace(/\/$/, "");
    const p = url.searchParams;
    const lifetime = route.startsWith("tv/") && route !== "tv/stream" ? createRequestLifetime(res, 25_000) : null;

    const handle = async (): Promise<unknown> => {
      if (route === "health") return { providers: opts.providers, yahoo: !!yahoo, tradingview: !!tv };

      if (route.startsWith("yahoo/")) {
        if (!yahoo) throw new BridgeError("yahoo is not in VITE_DATA_PROVIDERS", 404);
        if (route === "yahoo/search") return yahoo.search(p.get("q") ?? "");
        if (route === "yahoo/chart") {
          const symbol = p.get("symbol");
          if (!symbol) throw new BridgeError("symbol is required", 400);
          const q = new URLSearchParams();
          for (const k of ["interval", "range", "period1", "period2", "includePrePost", "events"]) {
            const v = p.get(k);
            if (v) q.set(k, v);
          }
          return yahoo.chart(symbol, q);
        }
      }

      if (route.startsWith("tv/")) {
        if (!tv) throw new BridgeError("tradingview is not in VITE_DATA_PROVIDERS", 404);
        if (route === "tv/search" && lifetime) return tv.search(lifetime.signal, p.get("q") ?? "", p.get("type") || undefined);
        if (route === "tv/symbol" && lifetime) {
          const symbol = p.get("symbol");
          if (!symbol) throw new BridgeError("symbol is required", 400);
          return tv.symbol(lifetime.signal, symbol);
        }
        if (route === "tv/quotes" && lifetime) {
          const symbols = [...new Set(list(p.get("symbols")))];
          if (!symbols.length) throw new BridgeError("symbols are required", 400);
          return tv.quotes(lifetime.signal, symbols);
        }
        if (route === "tv/candles" && lifetime) {
          const symbol = p.get("symbol");
          const timeframe = p.get("timeframe") ?? "1d";
          if (!symbol) throw new BridgeError("symbol is required", 400);
          return tv.candles(lifetime.signal, symbol, timeframe, num(p.get("count")), num(p.get("from")), num(p.get("to")));
        }
        if (route === "tv/stream") {
          const symbols = [...new Set(list(p.get("symbols")))];
          if (!symbols.length) throw new BridgeError("symbols are required", 400);
          if (res.destroyed || res.writableEnded) return undefined;
          tv.stream(symbols, res);
          return undefined;
        }
      }
      throw new BridgeError(`unknown route ${route}`, 404);
    };

    handle()
      .then((body) => {
        if (body !== undefined && !res.headersSent) sendJson(res, 200, body);
      })
      .catch((err: unknown) => {
        const status = err instanceof BridgeError ? err.status : 502;
        if (!res.headersSent) sendJson(res, status, { error: (err as Error).message, status });
      })
      .finally(() => lifetime?.dispose());
  };
}

/** Vite plugin: serve `/api/market/*` from `vite` and `vite preview`. */
export function marketBridge(opts: MarketBridgeOptions): Plugin {
  const middleware = createMarketMiddleware(opts);
  return {
    name: "market-bridge",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
