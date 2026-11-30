/**
 * tv-relay-server — standalone TradingView relay for the Onlyprthh workstation.
 *
 * One shared `@mathieuc/tradingview` client multiplexes chart sessions to
 * TradingView; the browser talks to this server only, over plain HTTP +
 * WebSocket. No frontend code lives here, nothing is stored, and no price
 * data is ever sent to Supabase (Supabase stays auth / drawings / templates
 * / journal autosave only).
 *
 *   GET  /health                                   -> { status: "ok", uptime }
 *   GET  /symbols?q=...&type=...                  -> TradingView symbol search
 *   GET  /symbol?symbol=BINANCE:BTCUSDT           -> symbol info (sessions, scale)
 *   GET  /quotes?symbols=A,B                      -> last price / day stats
 *   GET  /history?symbol=...&timeframe=15m&range=500[&from=&to=]
 *                                                    -> OHLCV bars, oldest first,
 *                                                       time in Unix seconds
 *   WS   /stream  { type: "subscribe", symbol, timeframe }
 *                  { type: "unsubscribe", symbol, timeframe }
 *                  -> { type: "bar", symbol, timeframe, bar }
 *                     + 25 s heartbeat ping/pong
 *
 * Timeframes accept the app's form ("1m", "15m", "1h", "4h", "1d", "1w",
 * "1M") and TradingView's bare-minute form ("15", "60").
 *
 * Auth is optional: set TV_SESSION (+ TV_SIGNATURE) to use a TradingView
 * account's data entitlements; without them the server runs in anonymous
 * public mode (delayed / limited intraday history). Never commit those
 * values — Render holds them as sync:false env vars.
 */

import http, { type IncomingMessage, type ServerResponse } from "node:http";
import {
  TradingViewClient,
  createProxy,
  getCandles,
  getQuotes,
  getSymbolInfo,
  searchMarkets,
  type Candle,
  type ChartSession,
  type Credentials,
  type MarketType,
  type Timeframe,
} from "@mathieuc/tradingview";
import { WebSocket, WebSocketServer } from "ws";

// ── config ───────────────────────────────────────────────────

const PORT = Number(process.env.PORT ?? 8787);
const TV_SESSION = process.env.TV_SESSION?.trim() || undefined;
const TV_SIGNATURE = process.env.TV_SIGNATURE?.trim() || undefined;
const CREDENTIALS: Credentials | undefined = TV_SESSION
  ? { session: TV_SESSION, ...(TV_SIGNATURE ? { signature: TV_SIGNATURE } : {}) }
  : undefined;

/**
 * Optional HTTP CONNECT proxy for the TradingView connection, e.g.
 * `TV_PROXY_URL=http://127.0.0.1:18080`. Only needed on networks whose
 * egress forces a proxy (this dev VM); Render connects directly, so it
 * stays unset in production.
 */
const PROXY_URL = process.env.TV_PROXY_URL?.trim() || undefined;
const PROXY = PROXY_URL ? createProxy(PROXY_URL) : undefined;

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ??
  "http://localhost:5173,http://localhost:4173,https://*.vercel.app")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const HEARTBEAT_MS = 25_000;
const HISTORY_TIMEOUT_MS = 30_000;
const HISTORY_MAX_BARS = 5000;
const CHART_HISTORY_BARS = 300;

const log = (...args: unknown[]) => console.log(`[${new Date().toISOString()}]`, ...args);
const warn = (...args: unknown[]) => console.warn(`[${new Date().toISOString()}]`, ...args);

// ── origins / CORS ───────────────────────────────────────────

function isOriginAllowed(origin: string | null | undefined): boolean {
  if (!origin) return true; // curl, server-to-server, health checks
  if (ALLOWED_ORIGINS.includes("*")) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const host = url.host.toLowerCase();
  for (const entry of ALLOWED_ORIGINS) {
    if (entry === "*") return true;
    if (entry.startsWith("https://*.")) {
      const suffix = entry.slice("https://*".length).toLowerCase(); // ".vercel.app"
      if (url.protocol === "https:" && host.endsWith(suffix)) return true;
      continue;
    }
    if (entry.startsWith("http://*.") || entry.startsWith("https://*.")) {
      const suffix = entry.slice(entry.indexOf("*.") + 1).toLowerCase();
      if (host.endsWith(suffix)) return true;
      continue;
    }
    try {
      if (new URL(entry).origin.toLowerCase() === url.origin.toLowerCase()) return true;
    } catch {
      // Ignore a malformed ALLOWED_ORIGINS entry.
    }
  }
  return false;
}

function applyCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

// ── timeframes ───────────────────────────────────────────────

/**
 * App timeframe ("15m", "1h", "1d", "1w", "1M") or bare minutes ("15")
 * -> TradingView resolution ("15", "60", "D", "W", "M").
 */
export function toTvTimeframe(tf: string): Timeframe {
  const trimmed = tf.trim();
  if (/^\d+$/.test(trimmed)) return trimmed as Timeframe;
  const m = /^(\d+)(m|h|d|w|M)$/.exec(trimmed);
  if (!m) throw new Error(`unsupported timeframe "${tf}"`);
  const n = Number(m[1]);
  switch (m[2]) {
    case "m":
      return String(n) as Timeframe;
    case "h":
      return String(n * 60) as Timeframe;
    case "d":
      return (n === 1 ? "D" : `${n}D`) as Timeframe;
    case "w":
      return (n === 1 ? "W" : `${n}W`) as Timeframe;
    default:
      return (n === 1 ? "M" : `${n}M`) as Timeframe;
  }
}

// ── bar shape ────────────────────────────────────────────────

export interface RelayBar {
  time: number; // Unix seconds, bar open time
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number; // omitted when the feed carries none — never invented as 0
}

function toRelayBar(c: Candle): RelayBar | null {
  if (![c.time, c.open, c.high, c.low, c.close].every(Number.isFinite)) return null;
  const bar: RelayBar = { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close };
  if (Number.isFinite(c.volume) && c.volume > 0) bar.volume = c.volume;
  return bar;
}

function sameBar(a: RelayBar | null, b: RelayBar | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.time === b.time &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.volume === b.volume
  );
}

// ── shared TradingView client ────────────────────────────────

let client: TradingViewClient | null = null;
let reopenTimer: ReturnType<typeof setTimeout> | null = null;

function getClient(): TradingViewClient {
  if (client && !client.isClosed) return client;
  const next = new TradingViewClient({
    ...(PROXY ? { transport: PROXY.transport, fetch: PROXY.fetch } : {}),
    ...(CREDENTIALS ? { credentials: CREDENTIALS } : {}),
  });
  client = next;
  next.on("error", (err) => warn("[relay] TradingView client error:", (err as Error)?.message ?? err));
  next.on("close", () => {
    if (client !== next) return;
    client = null;
    warn("[relay] TradingView connection closed — reopening live charts");
    if (reopenTimer) clearTimeout(reopenTimer);
    reopenTimer = setTimeout(reopenFeeds, 1000);
  });
  return next;
}

// ── live feeds: one chart session per symbol+timeframe ───────

interface Feed {
  key: string;
  symbol: string;
  timeframe: string; // app form, as the browser asked for it
  refs: Set<WebSocket>;
  chart: ChartSession | null;
  lastBar: RelayBar | null;
}

const feeds = new Map<string, Feed>();

function feedKey(symbol: string, timeframe: string): string {
  return `${symbol}|${timeframe}`;
}

function broadcast(feed: Feed, bar: RelayBar): void {
  const payload = JSON.stringify({ type: "bar", symbol: feed.symbol, timeframe: feed.timeframe, bar });
  for (const ws of [...feed.refs]) {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }
}

function pushLast(feed: Feed): void {
  const chart = feed.chart;
  if (!chart || chart.isDeleted) return;
  const bar = chart.lastCandle ? toRelayBar(chart.lastCandle) : null;
  if (!bar || sameBar(bar, feed.lastBar)) return;
  feed.lastBar = bar;
  broadcast(feed, bar);
}

function openChart(feed: Feed): void {
  try {
    feed.chart?.delete();
  } catch {
    // Already gone.
  }
  feed.chart = null;
  let chart: ChartSession;
  try {
    chart = getClient().createChart();
  } catch (err) {
    warn(`[relay] could not create chart for ${feed.key}:`, (err as Error)?.message ?? err);
    return;
  }
  feed.chart = chart;
  chart.on("update", () => pushLast(feed));
  chart.on("seriesCompleted", () => pushLast(feed));
  chart.on("error", (err) => warn(`[relay] chart ${feed.key} error:`, (err as Error)?.message ?? err));
  try {
    chart.setMarket(feed.symbol, { timeframe: toTvTimeframe(feed.timeframe), count: CHART_HISTORY_BARS });
  } catch (err) {
    warn(`[relay] setMarket failed for ${feed.key}:`, (err as Error)?.message ?? err);
  }
}

function ensureFeed(symbol: string, timeframe: string): Feed {
  const key = feedKey(symbol, timeframe);
  const existing = feeds.get(key);
  if (existing) return existing;
  const feed: Feed = { key, symbol, timeframe, refs: new Set(), chart: null, lastBar: null };
  feeds.set(key, feed);
  openChart(feed);
  log(`[relay] live feed opened: ${key} (active feeds: ${feeds.size})`);
  return feed;
}

function reopenFeeds(): void {
  reopenTimer = null;
  for (const feed of feeds.values()) {
    if (feed.refs.size > 0) openChart(feed);
  }
}

function releaseFeed(feed: Feed, ws: WebSocket): void {
  feed.refs.delete(ws);
  if (feed.refs.size > 0) return;
  try {
    feed.chart?.delete();
  } catch {
    // Already gone.
  }
  feeds.delete(feed.key);
  log(`[relay] live feed closed: ${feed.key} (active feeds: ${feeds.size})`);
}

// ── HTTP helpers ─────────────────────────────────────────────

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function numParam(url: URL, name: string): number | undefined {
  const raw = url.searchParams.get(name);
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ── HTTP routes ──────────────────────────────────────────────

async function handleHistory(url: URL): Promise<unknown> {
  const symbol = url.searchParams.get("symbol")?.trim();
  if (!symbol) throw Object.assign(new Error('query param "symbol" is required'), { status: 400 });
  const timeframe = url.searchParams.get("timeframe")?.trim() || "15m";
  const range = Math.min(HISTORY_MAX_BARS, Math.max(1, numParam(url, "range") ?? 500));
  const from = numParam(url, "from");
  const to = numParam(url, "to");
  let tvTf: Timeframe;
  try {
    tvTf = toTvTimeframe(timeframe);
  } catch (err) {
    throw Object.assign(err as Error, { status: 400 });
  }
  const candles = await getCandles({
    symbol,
    timeframe: tvTf,
    ...(from != null ? { from, maxCount: 20_000 } : { count: range }),
    ...(to != null ? { to } : {}),
    ...(CREDENTIALS ? { credentials: CREDENTIALS } : {}),
    ...(PROXY ? { clientOptions: PROXY } : {}),
    timeoutMs: HISTORY_TIMEOUT_MS,
  });
  const bars = candles
    .map(toRelayBar)
    .filter((b): b is RelayBar => b !== null)
    .sort((a, b) => a.time - b.time);
  return { symbol, timeframe, bars };
}

async function handleSymbols(url: URL): Promise<unknown> {
  const q = url.searchParams.get("q")?.trim();
  if (!q) throw Object.assign(new Error('query param "q" is required'), { status: 400 });
  const type = url.searchParams.get("type")?.trim() || undefined;
  const results = await searchMarkets(q, {
    ...(type ? { type: type as MarketType } : {}),
    ...(PROXY ? { fetch: PROXY.fetch } : {}),
  });
  return results.map((r) => ({
    id: r.id,
    exchange: r.exchange,
    symbol: r.symbol,
    description: r.description,
    type: r.type,
    currency: r.currency,
    country: r.country,
  }));
}

async function handleSymbol(url: URL): Promise<unknown> {
  const symbol = url.searchParams.get("symbol")?.trim();
  if (!symbol) throw Object.assign(new Error('query param "symbol" is required'), { status: 400 });
  return getSymbolInfo({
    symbol,
    ...(CREDENTIALS ? { credentials: CREDENTIALS } : {}),
    ...(PROXY ? { clientOptions: PROXY } : {}),
    timeoutMs: HISTORY_TIMEOUT_MS,
  });
}

async function handleQuotes(url: URL): Promise<unknown> {
  const symbols = (url.searchParams.get("symbols") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 100);
  if (!symbols.length) throw Object.assign(new Error('query param "symbols" is required'), { status: 400 });
  return getQuotes({
    symbols,
    fields: ["lp", "lp_time", "bid", "ask", "ch", "chp", "volume", "open_price", "high_price", "low_price", "prev_close_price"],
    ...(CREDENTIALS ? { credentials: CREDENTIALS } : {}),
    ...(PROXY ? { clientOptions: PROXY } : {}),
    timeoutMs: HISTORY_TIMEOUT_MS,
  });
}

const server = http.createServer((req, res) => {
  applyCors(req, res);
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  const url = new URL(req.url ?? "/", "http://localhost");
  const route = url.pathname.replace(/\/$/, "") || "/";

  const run = async (): Promise<unknown> => {
    if (route === "/health") {
      return {
        status: "ok",
        uptime: process.uptime(),
        feeds: feeds.size,
        clients: wss.clients.size,
        authenticated: Boolean(CREDENTIALS),
      };
    }
    if (route === "/symbols") return handleSymbols(url);
    if (route === "/symbol") return handleSymbol(url);
    if (route === "/quotes") return handleQuotes(url);
    if (route === "/history") return handleHistory(url);
    throw Object.assign(new Error(`unknown route ${route}`), { status: 404 });
  };

  run()
    .then((body) => {
      if (body !== undefined) sendJson(res, 200, body);
    })
    .catch((err: unknown) => {
      const status = (err as { status?: number }).status ?? 502;
      warn(`[relay] ${req.method} ${url.pathname} -> ${status}: ${errorMessage(err)}`);
      sendJson(res, status, { error: errorMessage(err), status });
    });
});

// ── WebSocket /stream ─────────────────────────────────────────

const wss = new WebSocketServer({ noServer: true });

interface ClientSocket extends WebSocket {
  isAlive?: boolean;
  subs?: Set<Feed>;
}

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname !== "/stream") {
    socket.destroy();
    return;
  }
  const origin = req.headers.origin;
  if (origin && !isOriginAllowed(origin)) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

wss.on("connection", (rawWs: WebSocket) => {
  const ws = rawWs as ClientSocket;
  ws.isAlive = true;
  ws.subs = new Set();
  ws.on("pong", () => {
    ws.isAlive = true;
  });
  ws.on("error", (err) => warn("[relay] socket error:", errorMessage(err)));

  const cleanup = () => {
    for (const feed of [...(ws.subs ?? [])]) releaseFeed(feed, ws);
    ws.subs?.clear();
  };
  ws.on("close", cleanup);

  ws.on("message", (data) => {
    let msg: { type?: string; symbol?: string; timeframe?: string };
    try {
      msg = JSON.parse(String(data)) as typeof msg;
    } catch {
      ws.send(JSON.stringify({ type: "error", message: "invalid JSON" }));
      return;
    }
    if (msg.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }
    if (msg.type === "subscribe" || msg.type === "unsubscribe") {
      const symbol = msg.symbol?.trim();
      const timeframe = msg.timeframe?.trim() || "15m";
      if (!symbol) {
        ws.send(JSON.stringify({ type: "error", message: "subscribe needs a symbol" }));
        return;
      }
      try {
        toTvTimeframe(timeframe); // validate before subscribing
      } catch {
        ws.send(JSON.stringify({ type: "error", message: `unsupported timeframe "${timeframe}"` }));
        return;
      }
      if (msg.type === "subscribe") {
        const feed = ensureFeed(symbol, timeframe);
        feed.refs.add(ws);
        ws.subs?.add(feed);
        if (feed.lastBar) {
          ws.send(JSON.stringify({ type: "bar", symbol: feed.symbol, timeframe: feed.timeframe, bar: feed.lastBar }));
        }
        ws.send(JSON.stringify({ type: "subscribed", symbol, timeframe }));
      } else {
        for (const feed of [...(ws.subs ?? [])]) {
          if (feed.symbol === symbol && feed.timeframe === timeframe) {
            releaseFeed(feed, ws);
            ws.subs?.delete(feed);
          }
        }
        ws.send(JSON.stringify({ type: "unsubscribed", symbol, timeframe }));
      }
      return;
    }
    ws.send(JSON.stringify({ type: "error", message: `unknown message type "${msg.type ?? ""}"` }));
  });
});

// 25 s heartbeat: ping every socket, drop the ones that never pong, so
// Render never drops idle sockets silently and dead tabs stop holding feeds.
const heartbeat = setInterval(() => {
  for (const rawWs of wss.clients) {
    const ws = rawWs as ClientSocket;
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {
      ws.terminate();
    }
  }
}, HEARTBEAT_MS);
heartbeat.unref();

// ── start / shutdown ─────────────────────────────────────────

server.listen(PORT, () => {
  log(`[relay] listening on :${PORT} (authenticated: ${Boolean(CREDENTIALS)})`);
  log(`[relay] allowed origins: ${ALLOWED_ORIGINS.join(", ")}`);
});

const shutdown = () => {
  clearInterval(heartbeat);
  for (const feed of [...feeds.values()]) {
    try {
      feed.chart?.delete();
    } catch {
      // Already gone.
    }
  }
  feeds.clear();
  void client?.close().catch(() => undefined);
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
