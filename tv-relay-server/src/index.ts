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
 *   Auth (B-001) is optional and off by default: set TV_RELAY_SECRET and
 *   the relay accepts it as the X-Relay-Secret header (REST) or a
 *   {"type":"auth","secret":...} message (WS), and rate-limits
 *   unauthenticated traffic. Nothing is rejected for lacking the secret
 *   until TV_RELAY_ENFORCE_AUTH=1 is also set (separate follow-up step,
 *   after the app is confirmed sending it); /health is always open.
 *
 *   Live bars carry the latest bid/ask book (A-007): the relay holds a
 *   quote session for every subscribed symbol and attaches its latest
 *   bid/ask to each bar message, so ticks carry the real spread instead
 *   of bid=ask=bar close. The book is the live quote at broadcast time,
 *   not the bar's own tick. Each bar also carries `serverTime` — the
 *   quote session's `lp_time` (TradingView server time of the last price,
 *   ms) — so the app's bar countdown can run on TV's clock instead of
 *   the laptop's: a laptop clock 1–2 s fast reads the countdown 1–2 s
 *   short vs tradingview.com. Omitted when the book has no `lp_time`;
 *   the app then falls back to its local clock. Bars only broadcast when
 *   the bar's OHLC changes, so the relay also broadcasts a lightweight
 *   `tick` message whenever the quote book changes (fix/live-candle):
 *   the quote's last price changes ~2x as often as the bid/ask mid, and
 *   the live candle's close tracks the last price — a tick that repeats
 *   the last price already sent (bar or tick) is never broadcast twice.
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
  type QuoteSession,
  type QuoteSubscription,
  type Timeframe,
} from "@mathieuc/tradingview";
import { WebSocket, WebSocketServer } from "ws";
import {
  AUTHENTICATED_REST_LIMITER,
  MAX_SUBSCRIBES_PER_CONNECTION,
  UNAUTHENTICATED_REST_LIMITER,
  WS_CONNECT_LIMITER,
  clientIp,
  isAuthenticatedRequest,
  isValidSecret,
  readRelayAuthConfig,
  relayAuthMode,
} from "./relay-auth.js";
import { sameTickTriple, tickMessage, validTickTriple, type TickTriple } from "./quote-tick.js";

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

// ── relay auth + rate limiting (B-001) ───────────────────────────
// Optional shared secret (TV_RELAY_SECRET); enforcement is a separate
// follow-up step (TV_RELAY_ENFORCE_AUTH=1). Until then, unauthenticated
// traffic is served but rate-limited; /health is always exempt.
const RELAY_AUTH = readRelayAuthConfig();
const unauthRestLimiter = UNAUTHENTICATED_REST_LIMITER();
const authRestLimiter = AUTHENTICATED_REST_LIMITER();
const wsConnectLimiter = WS_CONNECT_LIMITER();
// Bound the limiter maps: prune idle buckets every 10 minutes.
const limiterPrune = setInterval(() => {
  unauthRestLimiter.prune();
  authRestLimiter.prune();
  wsConnectLimiter.prune();
}, 600_000);
limiterPrune.unref();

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
  // X-Relay-Secret must be listed: the app sends the shared secret as a
  // custom header, which triggers a CORS preflight, and the browser
  // refuses the real request when the preflight does not allow the
  // header (the app then reports "relay unreachable (Failed to fetch)"
  // even though curl works fine). Found live 2 Dec 2026 after
  // enforcement was switched on.
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Relay-Secret");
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
  /**
   * Latest live bid/ask for the symbol at broadcast time (A-007), from
   * the relay's quote session — NOT the bar's own tick. Omitted when no
   * quote has arrived yet; the app then falls back to its cached book.
   */
  bid?: number;
  ask?: number;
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

// ── live quote books (A-007) ─────────────────────────────────────
// One shared quote session on the same TV client holds the latest
// bid/ask per subscribed symbol; each bar broadcast carries the book, so
// ticks have a real spread. Chart candles carry OHLCV only — the book
// never comes from a candle. Subscriptions are refcounted per symbol
// (several timeframes of one symbol share one quote subscription).
let quoteSession: QuoteSession | null = null;
let quoteClient: TradingViewClient | null = null;
const quoteBooks = new Map<string, { bid: number; ask: number; lp?: number; lpTime?: number }>();
const quoteSubs = new Map<string, QuoteSubscription>();
const quoteRefCounts = new Map<string, number>();
/**
 * Last price triple already sent to browsers for a symbol — via a bar
 * message or a quote tick. A quote tick that repeats it is a duplicate
 * and is never broadcast (fix/live-candle: the app must not apply the
 * same price twice).
 */
const lastSentTick = new Map<string, TickTriple>();

function getQuoteSession(): QuoteSession | null {
  const client = getClient();
  if (quoteSession && quoteClient === client) return quoteSession;
  // The TV client rotated (close/reopen): the old session died with it.
  // Keep the cached books (stale but better than none) and re-subscribe.
  try {
    quoteSession?.delete();
  } catch {
    // Already gone.
  }
  quoteSession = null;
  quoteSubs.clear();
  let session: QuoteSession;
  try {
    session = client.createQuoteSession({ fields: ["lp", "bid", "ask", "lp_time"] });
  } catch (err) {
    warn("[relay] could not create quote session:", (err as Error)?.message ?? err);
    return null;
  }
  quoteSession = session;
  quoteClient = client;
  session.on("error", (err) => warn("[relay] quote session error:", (err as Error)?.message ?? err));
  for (const symbol of quoteRefCounts.keys()) subscribeQuote(symbol);
  return session;
}

function subscribeQuote(symbol: string): void {
  const session = getQuoteSession();
  if (!session || quoteSubs.has(symbol)) return;
  let sub: QuoteSubscription;
  try {
    sub = session.subscribe(symbol);
  } catch (err) {
    warn(`[relay] quote subscribe failed for ${symbol}:`, (err as Error)?.message ?? err);
    return;
  }
  quoteSubs.set(symbol, sub);
  sub.on("data", (quote) => {
    if (
      Number.isFinite(quote.bid) &&
      Number.isFinite(quote.ask) &&
      (quote.bid as number) > 0 &&
      (quote.ask as number) >= (quote.bid as number)
    ) {
      // lp_time is TradingView server time of the last price (Unix
      // seconds); carried on bar messages as `serverTime` so the app's
      // bar countdown runs on TV's clock, not the laptop's.
      const lpTime = Number.isFinite(quote.lp_time) && (quote.lp_time as number) > 0 ? (quote.lp_time as number) : undefined;
      // lp is the last trade price. The live candle's close tracks lp
      // (like tradingview.com), not the bid/ask mid — lp changes ~2x as
      // often as the mid, so the candle only looks alive when the app
      // sees the quote ticks, not just the bar messages.
      const lp = Number.isFinite(quote.lp) && (quote.lp as number) > 0 ? (quote.lp as number) : undefined;
      quoteBooks.set(symbol, { bid: quote.bid as number, ask: quote.ask as number, lp, lpTime });
      broadcastTick(symbol);
    }
  });
  sub.on("error", (err) => warn(`[relay] quote ${symbol} error:`, (err as Error)?.message ?? err));
}

function ensureQuote(symbol: string): void {
  quoteRefCounts.set(symbol, (quoteRefCounts.get(symbol) ?? 0) + 1);
  subscribeQuote(symbol);
}

function releaseQuote(symbol: string): void {
  const refs = (quoteRefCounts.get(symbol) ?? 0) - 1;
  if (refs > 0) {
    quoteRefCounts.set(symbol, refs);
    return;
  }
  quoteRefCounts.delete(symbol);
  try {
    quoteSubs.get(symbol)?.close();
  } catch {
    // Already gone.
  }
  quoteSubs.delete(symbol);
  quoteBooks.delete(symbol);
}

function barMessage(feed: Feed, bar: RelayBar): string {
  const book = quoteBooks.get(feed.symbol);
  const full: RelayBar =
    book && Number.isFinite(book.bid) && Number.isFinite(book.ask) && book.bid > 0 && book.ask >= book.bid
      ? { ...bar, bid: book.bid, ask: book.ask }
      : bar;
  // TradingView server time of the last price (ms), from the quote book's
  // lp_time — the app's bar countdown extrapolates "now" from this stamp
  // instead of the laptop clock. Omitted when the book has no lp_time.
  const serverTime = book?.lpTime != null && Number.isFinite(book.lpTime) && book.lpTime > 0 ? book.lpTime * 1000 : undefined;
  return JSON.stringify({
    type: "bar",
    symbol: feed.symbol,
    timeframe: feed.timeframe,
    bar: full,
    ...(serverTime != null ? { serverTime } : {}),
  });
}

function feedKey(symbol: string, timeframe: string): string {
  return `${symbol}|${timeframe}`;
}

function broadcast(feed: Feed, bar: RelayBar): void {
  const payload = barMessage(feed, bar);
  // The bar message already conveys this price to the app: its close is
  // the last price and it carries the live book — so a quote tick with
  // the same triple right after it is a duplicate and must not be sent.
  const book = quoteBooks.get(feed.symbol);
  const triple: TickTriple = {
    lp: bar.close,
    bid: book && Number.isFinite(book.bid) && book.bid > 0 ? book.bid : bar.close,
    ask: book && Number.isFinite(book.ask) && book.ask >= book.bid ? book.ask : bar.close,
  };
  if (validTickTriple(triple)) lastSentTick.set(feed.symbol, triple);
  for (const ws of [...feed.refs]) {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }
}

/**
 * Broadcast a lightweight quote tick for a symbol — the quote session's
 * latest lp/bid/ask — to every browser watching that symbol, in any
 * timeframe. A tick is per-symbol, not per-feed, so the same socket
 * subscribed to 15m and 1m gets it exactly once. Skipped when the triple
 * repeats the last price already sent (bar or tick): the app must not
 * apply the same price twice. No-op when nobody is watching the symbol.
 */
function broadcastTick(symbol: string): void {
  const book = quoteBooks.get(symbol);
  const triple: TickTriple | null =
    book && Number.isFinite(book.lp) && (book.lp as number) > 0
      ? { lp: book.lp as number, bid: book.bid, ask: book.ask }
      : null;
  if (!validTickTriple(triple) || sameTickTriple(lastSentTick.get(symbol), triple)) return;
  const targets = new Set<WebSocket>();
  for (const feed of feeds.values()) {
    if (feed.symbol !== symbol || feed.refs.size === 0) continue;
    for (const ws of feed.refs) targets.add(ws);
  }
  if (targets.size === 0) return;
  const serverTime =
    book?.lpTime != null && Number.isFinite(book.lpTime) && book.lpTime > 0 ? book.lpTime * 1000 : undefined;
  const payload = tickMessage(symbol, triple as TickTriple, serverTime);
  for (const ws of targets) {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }
  lastSentTick.set(symbol, triple as TickTriple);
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
  ensureQuote(symbol);
  openChart(feed);
  log(`[relay] live feed opened: ${key} (active feeds: ${feeds.size})`);
  return feed;
}

function reopenFeeds(): void {
  reopenTimer = null;
  for (const feed of feeds.values()) {
    if (feed.refs.size > 0) {
      ensureQuote(feed.symbol);
      openChart(feed);
    }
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
  releaseQuote(feed.symbol);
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
  // /health is always open: Render's health check needs it, and the
  // UptimeRobot keep-alive points at it once enforcement is on.
  const authenticated = isAuthenticatedRequest(req, RELAY_AUTH);

  const run = async (): Promise<unknown> => {
    if (route === "/health") {
      return {
        status: "ok",
        uptime: process.uptime(),
        feeds: feeds.size,
        clients: wss.clients.size,
        authenticated: Boolean(CREDENTIALS),
        relayAuth: relayAuthMode(RELAY_AUTH),
      };
    }
    // Enforcement (follow-up step, off until TV_RELAY_ENFORCE_AUTH=1):
    // TV-backed routes require the shared secret.
    if (RELAY_AUTH.enforce && !authenticated) {
      throw Object.assign(new Error("relay auth required"), { status: 401 });
    }
    // Rate limit every TV-backed route. Authenticated traffic gets the
    // high bucket; unauthenticated traffic the low one — the app's own
    // traffic fits either (see relay-auth.ts for the measured numbers).
    const limiter = authenticated ? authRestLimiter : unauthRestLimiter;
    const ip = clientIp(req);
    const verdict = limiter.allow(`${authenticated ? "auth" : "ip"}:${ip}`);
    if (!verdict.allowed) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(verdict.retryAfterMs / 1000))));
      throw Object.assign(new Error("rate limited — retry later"), { status: 429 });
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
  /** True once the socket proved the shared secret (WS "auth" message). */
  relayAuthenticated?: boolean;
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
  // Bound connection floods per IP (reconnect storms still fit).
  const wsVerdict = wsConnectLimiter.allow(`ws:${clientIp(req)}`);
  if (!wsVerdict.allowed) {
    socket.write("HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\n\r\n");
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
    let msg: { type?: string; symbol?: string; timeframe?: string; secret?: unknown };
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
    // WS auth (B-001): browsers cannot set headers on a WebSocket
    // upgrade, so the app proves the shared secret with this message
    // right after open. Unknown to old servers it is just an error reply
    // and is ignored; a wrong secret is never acknowledged as such.
    if (msg.type === "auth") {
      if (isValidSecret(msg.secret, RELAY_AUTH)) {
        ws.relayAuthenticated = true;
        ws.send(JSON.stringify({ type: "authenticated" }));
      } else {
        ws.send(JSON.stringify({ type: "error", message: "auth failed" }));
      }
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
        // Enforcement (follow-up step, off until TV_RELAY_ENFORCE_AUTH=1):
        // subscribes require the secret.
        if (RELAY_AUTH.enforce && !ws.relayAuthenticated) {
          ws.send(JSON.stringify({ type: "error", message: "relay auth required" }));
          ws.close();
          return;
        }
        if ((ws.subs?.size ?? 0) >= MAX_SUBSCRIBES_PER_CONNECTION) {
          ws.send(JSON.stringify({ type: "error", message: "too many subscriptions" }));
          return;
        }
        const feed = ensureFeed(symbol, timeframe);
        feed.refs.add(ws);
        ws.subs?.add(feed);
        if (feed.lastBar) {
          ws.send(barMessage(feed, feed.lastBar));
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
  log(`[relay] relay auth: ${relayAuthMode(RELAY_AUTH)} (secret ${RELAY_AUTH.secret ? "set" : "unset"})`);
  log(`[relay] allowed origins: ${ALLOWED_ORIGINS.join(", ")}`);
});

const shutdown = () => {
  clearInterval(heartbeat);
  clearInterval(limiterPrune);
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
