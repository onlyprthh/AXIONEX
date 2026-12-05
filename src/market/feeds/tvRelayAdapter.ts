/**
 * tvRelay adapter — the primary live + historical feed.
 *
 * Talks to the standalone `tv-relay-server` (Render, or
 * http://localhost:8787 in dev), which runs `@mathieuc/tradingview` on
 * the server side. The browser never touches TradingView directly.
 *
 *   history  GET {base}/history?symbol=&timeframe=&range=  -> series.setData
 *   live     WS  {wsBase}/stream subscribe                 -> series.update
 *            (via ticks: the chart aggregates ticks into the live bar,
 *            exactly like the Deriv path)
 *   search   GET {base}/symbols?q=
 *   resolve  GET {base}/symbol?symbol=
 *   stats    GET {base}/quotes?symbols=
 *
 * Base URL comes from `VITE_TV_RELAY_URL` (default http://localhost:8787
 * in local dev). `https://` becomes `wss://` and `http://` becomes `ws://`
 * for the stream. No price data is ever sent to Supabase.
 *
 * Auth (B-001): when `VITE_TV_RELAY_SECRET` is set, every REST call
 * carries it as the `X-Relay-Secret` header and the stream proves it
 * with a {"type":"auth"} message right after open (browsers cannot set
 * headers on a WebSocket upgrade). Unset, the adapter sends nothing and
 * the relay serves it as an unauthenticated client, as today.
 *
 * Spread (A-007): live bars carry the relay's latest bid/ask book, so
 * ticks are emitted with priceBasis "bid-ask" and the paper engine fills
 * BUY at ask / SELL at bid. When a bar arrives without a book, the
 * adapter merges the latest /quotes book cached from getStats (fresh
 * < 60 s); only when no book is known at all does it fall back to
 * bid=ask=close ("last"), as before.
 */

import type { CandleRequest } from "../../adapter/types.ts";
import type { Candle, Symbol } from "../../services/schemas.ts";
import { barsWanted, cleanCandles, makeSymbol, parseId, tickFromPricescale, windowCandles } from "../symbols.ts";
import { STANDARD_TIMEFRAMES } from "../timeframes.ts";
import { type LiveTick, type MarketProvider, ProviderError, type QuoteStats, type SymbolSearchResult } from "../types.ts";
import { feedStatus } from "./status.ts";

export const TV_RELAY_PROVIDER_ID = "tvrelay";
export const TV_RELAY_DEFAULT_URL = "http://localhost:8787";

/** The resolutions the relay serves natively (2m/10m are built from 1m/5m). */
export const TV_RELAY_TIMEFRAMES = STANDARD_TIMEFRAMES.filter((tf) => tf !== "2m" && tf !== "10m");

/** Last timeframe the chart asked for, per symbol — the stream has no other way to know it. */
const DEFAULT_STREAM_TIMEFRAME = "15m";
/** The relay caps one history load at 5,000 bars (its own server-side cap). */
const HISTORY_MAX_BARS = 5000;

/**
 * Bounded in-memory history cache (F5). The relay fetches from
 * TradingView on every /history request (~1 s warm, far more on a cold
 * session), so toggling 15m -> 1h -> 15m paid the full fetch twice.
 * A switch-back inside the TTL is served instantly, with no /history
 * call. A cached last bar may be up to a TTL stale — the chart's live
 * path corrects it within a tick: when the cached bars land, the data
 * effect replays the buffered live candle over the last bar, and ticks
 * keep updating it after that. Only successful non-empty responses are
 * cached, never errors or empty windows, so a transient relay failure
 * can't poison it. The cache lives on the provider instance, which the
 * app creates once (Workstation holds it in useState).
 */
export const HISTORY_CACHE_TTL_MS = 90_000;
export const HISTORY_CACHE_MAX_ENTRIES = 8;

export function relayBaseUrl(raw?: string): string {
  const value = (raw ?? import.meta.env.VITE_TV_RELAY_URL ?? TV_RELAY_DEFAULT_URL).trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProviderError(TV_RELAY_PROVIDER_ID, `VITE_TV_RELAY_URL is not a valid URL: "${value}"`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProviderError(TV_RELAY_PROVIDER_ID, `VITE_TV_RELAY_URL must be http(s): "${value}"`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ProviderError(TV_RELAY_PROVIDER_ID, "VITE_TV_RELAY_URL must be a bare origin (no credentials, query or hash)");
  }
  return url.origin;
}

/** `http://host:8787` -> `ws://host:8787/stream` (and https -> wss). */
export function httpToWsUrl(base: string): string {
  const url = new URL(relayBaseUrl(base));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return `${url.origin}/stream`;
}

export interface RelayBar {
  time: number; // Unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  /**
   * Latest live bid/ask for the symbol at broadcast time (A-007), from
   * the relay's quote session — NOT the bar's own tick. Absent until the
   * relay's first quote arrives; the adapter then uses its cached book.
   */
  bid?: number;
  ask?: number;
}

/** A relay bar is already in the app's candle shape (time in seconds); never invent volume. */
export function mapRelayBar(bar: RelayBar): Candle {
  const candle: Candle = { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
  if (typeof bar.volume === "number" && Number.isFinite(bar.volume) && bar.volume > 0) candle.volume = bar.volume;
  return candle;
}

interface RelaySearchRow {
  id: string;
  exchange: string;
  symbol: string;
  description: string;
  type: string;
  currency?: string;
  country?: string;
}

interface RelaySymbolInfo {
  description?: string;
  type?: string;
  pricescale?: number;
  minmov?: number;
  /** The exchange the relay's TradingView record attributes this symbol to (e.g. "FXCM" for FX:EURUSD). */
  exchange?: string;
  /**
   * The exchange TradingView lists the symbol under (e.g. "NASDAQ" for
   * NASDAQ:AAPL, "BINANCE" for BINANCE:BTCUSDT, "TVC" for TVC:DXY). This
   * is the DISPLAY exchange — distinct from `exchange`, which is the data
   * source ("Cboe One" for AAPL). The generic forex bucket lists as "FX".
   */
  listed_exchange?: string;
  /**
   * TradingView's session string for this symbol (e.g. "1700-1700" for
   * FX:GBPUSD, "1800-1700|1800-1645:6" for FX:XAUUSD, "24x7" for crypto).
   * Session breaks derive their rule from this, not from the category.
   */
  session?: string;
  /** IANA timezone of `session` (e.g. "America/New_York", "Etc/UTC"). */
  timezone?: string;
}

interface RelayQuote {
  lp?: number;
  lp_time?: number;
  ch?: number;
  chp?: number;
  bid?: number;
  ask?: number;
  volume?: number;
  open_price?: number;
  high_price?: number;
  low_price?: number;
  prev_close_price?: number;
}

/** One relay quote -> the app's QuoteStats, or null when it carries no usable last price. */
export function toQuoteStats(id: string, q: RelayQuote | undefined): QuoteStats | null {
  if (!q || q.lp == null || !Number.isFinite(q.lp)) return null;
  const asOfMs = q.lp_time != null && Number.isFinite(q.lp_time) ? q.lp_time * 1000 : undefined;
  // A quote is "delayed" only when it is actually stale. The relay's
  // anonymous TradingView feed is live for FX/metals/crypto (verified
  // tick-for-tick against tradingview.com), so a fresh quote must never
  // be labelled delayed. Same 60s freshness bound the health classifier
  // uses for its recent/aging line; no timestamp means we cannot prove
  // freshness, so that stays delayed.
  const delayed = asOfMs == null || Date.now() - asOfMs > 60_000;
  return {
    symbol: id,
    last: q.lp,
    asOfMs,
    // No `?? 0`: when the relay omits ch/chp the change is unknown, and
    // every consumer renders "—" for it — a fabricated 0.00% would be
    // invented data.
    change: q.ch,
    changePct: q.chp,
    open: q.open_price,
    high: q.high_price,
    low: q.low_price,
    prevClose: q.prev_close_price,
    volume: q.volume,
    bid: q.bid != null && Number.isFinite(q.bid) ? q.bid : undefined,
    ask: q.ask != null && Number.isFinite(q.ask) ? q.ask : undefined,
    provider: TV_RELAY_PROVIDER_ID,
    delayed,
  };
}

export interface TvRelayOptions {
  fetchImpl?: typeof fetch;
  /** Override the base URL (tests); defaults to VITE_TV_RELAY_URL. */
  baseUrl?: string;
  /** Override the shared secret (tests); defaults to VITE_TV_RELAY_SECRET. */
  secret?: string;
}

/** A usable bid/ask book, or null when either side is missing/invalid. */
export function validBook(bid: unknown, ask: unknown): { bid: number; ask: number } | null {
  if (typeof bid !== "number" || typeof ask !== "number") return null;
  if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) return null;
  return { bid, ask };
}

/** Books are fresh for 60 s — the watchlist /quotes poll refreshes them every 10 s. */
export const BOOK_FRESH_MS = 60_000;

export function createTvRelayProvider(options: TvRelayOptions = {}): MarketProvider {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const base = relayBaseUrl(options.baseUrl);
  // B-001: the shared secret, when configured. Never logged; sent only
  // to the relay (header on REST, auth message on WS).
  const relaySecret = (options.secret ?? import.meta.env.VITE_TV_RELAY_SECRET ?? "").trim() || undefined;

  let ws: WebSocket | null = null;
  let interest: string[] = [];
  let emitTick: ((tick: LiveTick) => void) | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** Fires when a handshake never completes (see connect()). */
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectDelayMs = 1000;
  let lastPongAt = 0;
  /** Timeframe per symbol, from the most recent getCandles call. */
  const timeframes = new Map<string, string>();
  /** F5 history cache (see HISTORY_CACHE_TTL_MS): symbol + timeframe +
   * window -> the windowed candles, insertion-ordered for eviction. */
  const historyCache = new Map<string, { atMs: number; candles: Candle[] }>();
  const historyCacheKey = (req: CandleRequest, range: number): string =>
    [req.symbol, req.timeframe, range, req.fromMs ?? "", req.toMs ?? ""].join("|");
  /**
   * Latest known bid/ask per symbol (A-007 fallback). Fed by bar books
   * and by the batched /quotes results in flushStatsBatch; a tick merges
   * the freshest entry when its own bar carries no book.
   */
  const latestBook = new Map<string, { bid: number; ask: number; atMs: number }>();
  const freshBook = (symbol: string): { bid: number; ask: number } | null => {
    const book = latestBook.get(symbol);
    if (!book || Date.now() - book.atMs > BOOK_FRESH_MS) return null;
    return { bid: book.bid, ask: book.ask };
  };

  const relayGet = async <T>(path: string, params: Record<string, string | number | undefined>, signal?: AbortSignal): Promise<T> => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
    let res: Response;
    try {
      res = await doFetch(`${base}${path}?${q.toString()}`, {
        signal,
        redirect: "error",
        ...(relaySecret ? { headers: { "X-Relay-Secret": relaySecret } } : {}),
      });
    } catch (err) {
      if ((err as Error).name === "AbortError") throw err;
      throw new ProviderError(TV_RELAY_PROVIDER_ID, `relay unreachable (${(err as Error).message})`);
    }
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // Keep the status line.
      }
      throw new ProviderError(TV_RELAY_PROVIDER_ID, message, res.status);
    }
    try {
      return (await res.json()) as T;
    } catch {
      throw new ProviderError(TV_RELAY_PROVIDER_ID, "relay returned invalid JSON", 502);
    }
  };

  /**
   * (symbol, timeframe) pairs actually subscribed on the live socket. The
   * relay keeps a subscription until it hears `unsubscribe` or the socket
   * dies, so dropping a symbol (or changing its timeframe) without telling
   * the server leaves a stale feed streaming — and every one of its bars
   * lands in the composite as a rejected tick ("symbol no longer in
   * view"). Stale feeds also count toward the relay's 32-subscribe cap.
   * Cleared whenever the socket dies; a reconnect re-subscribes only the
   * current interest.
   */
  const subscribed = new Map<string, Set<string>>();

  const sendSubscribe = (symbol: string, timeframe: string) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const tfs = subscribed.get(symbol);
    if (tfs?.has(timeframe)) return; // Already live on the server.
    ws.send(JSON.stringify({ type: "subscribe", symbol, timeframe }));
    const next = tfs ?? new Set<string>();
    next.add(timeframe);
    subscribed.set(symbol, next);
  };

  /** Unsubscribe every tracked timeframe for a symbol, except `except`. */
  const sendUnsubscribe = (symbol: string, except?: string) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const tfs = subscribed.get(symbol);
    if (!tfs || tfs.size === 0) return;
    for (const tf of [...tfs]) {
      if (tf === except) continue;
      ws.send(JSON.stringify({ type: "unsubscribe", symbol, timeframe: tf }));
      tfs.delete(tf);
    }
    if (tfs.size === 0) subscribed.delete(symbol);
  };

  const sendSubscriptions = () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    for (const symbol of interest) {
      sendSubscribe(symbol, timeframes.get(symbol) ?? DEFAULT_STREAM_TIMEFRAME);
    }
  };

  const stopTimers = () => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    if (connectTimer) clearTimeout(connectTimer);
    connectTimer = null;
  };

  const scheduleReconnect = () => {
    if (reconnectTimer || interest.length === 0) return;
    feedStatus.report(TV_RELAY_PROVIDER_ID, "reconnecting", `relay stream dropped — retrying in ${Math.round(reconnectDelayMs / 1000)}s`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, reconnectDelayMs);
    // Cap at 10s (was 30s): the relay is a free Render instance that takes
    // ~30s to cold-start, and a 30s backoff could leave the client idle for
    // up to another 30s AFTER the instance woke. A failed WS handshake is
    // one cheap HTTP upgrade, so retrying every ≤10s bounds the post-wake
    // wait without hammering anything.
    reconnectDelayMs = Math.min(10_000, reconnectDelayMs * 2);
  };

  // ── Batched stats ──────────────────────────────────────────────────
  // The watchlist asks for all 16 symbols at once (useQuoteStats) and the
  // composite calls getStats once per symbol. Issuing 16 single-symbol
  // /quotes requests in parallel starved the tail: the relay serializes
  // them (~3.5–6s each under 16-way concurrency), so the tail never
  // answered inside the composite's 6s per-attempt timeout and those rows
  // stayed "—" forever. Coalesce every getStats call made on the same tick
  // into ONE batched /quotes?symbols=a,b,c request (~1–2s for all 16,
  // verified live). A call that arrives while a batch is already in flight
  // starts a new batch; each caller still gets its own symbol's result.
  interface StatsWaiter {
    resolve: (value: QuoteStats | null) => void;
    reject: (reason: unknown) => void;
  }
  let statsBatch: { symbols: Set<string>; waiters: Map<string, StatsWaiter[]> } | null = null;
  const flushStatsBatch = () => {
    const batch = statsBatch;
    statsBatch = null;
    if (!batch || batch.symbols.size === 0) return;
    // Bound the batch: a /quotes request that never answers (cold relay,
    // stalled connection) used to leave every waiter hanging forever and
    // the watchlist rows stuck on "—" with no error. The 8 s timeout
    // rejects the waiters so the poll surfaces the failure and retries.
    relayGet<Record<string, RelayQuote>>("/quotes", { symbols: [...batch.symbols].join(",") }, AbortSignal.timeout(8000)).then(
      (quotes) => {
        for (const [id, waiters] of batch.waiters) {
          const stat = toQuoteStats(id, quotes[id]);
          // A-007: every batched quote refreshes the cached book the tick
          // stream merges when a bar arrives without one.
          const book = stat ? validBook(stat.bid, stat.ask) : null;
          if (book) latestBook.set(id, { ...book, atMs: Date.now() });
          for (const waiter of waiters) waiter.resolve(stat);
        }
      },
      (err: unknown) => {
        for (const waiters of batch.waiters.values()) {
          for (const waiter of waiters) waiter.reject(err);
        }
      },
    );
  };

  const connect = () => {
    if (interest.length === 0 || typeof WebSocket === "undefined") return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    feedStatus.report(TV_RELAY_PROVIDER_ID, "connecting", "connecting to relay stream");
    let socket: WebSocket;
    try {
      socket = new WebSocket(httpToWsUrl(base));
    } catch (err) {
      feedStatus.report(TV_RELAY_PROVIDER_ID, "offline", `relay stream failed (${(err as Error).message})`);
      scheduleReconnect();
      return;
    }
    ws = socket;
    lastPongAt = Date.now();
    // A handshake that never completes (cold relay, stalled upgrade)
    // used to sit in CONNECTING forever: connect() early-returns while
    // a socket is CONNECTING, onclose never fires, and the reconnect
    // never runs — no ticks and no retry, while the monitor shows
    // "Connecting". Bound it: drop the socket after 10 s so onclose
    // drives the reconnect like any other drop.
    if (connectTimer) clearTimeout(connectTimer);
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (ws === socket && socket.readyState !== WebSocket.OPEN) {
        try {
          socket.close();
        } catch {
          // Already gone; onclose (or its absence) decides the next step.
        }
      }
    }, 10_000);
    socket.onopen = () => {
      if (ws !== socket) return;
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = null;
      reconnectDelayMs = 1000;
      // B-001: prove the shared secret first (browsers cannot set
      // headers on a WebSocket upgrade). An old relay answers with an
      // "unknown message type" error and carries on — harmless.
      if (relaySecret) {
        try {
          socket.send(JSON.stringify({ type: "auth", secret: relaySecret }));
        } catch {
          // Socket closing; onclose drives the reconnect.
        }
      }
      sendSubscriptions();
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        if (ws !== socket) return;
        if (Date.now() - lastPongAt > 60_000) {
          // Server heartbeat lost: drop the socket so reconnect rebuilds it.
          try { socket.close(); } catch { /* already gone */ }
          return;
        }
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "ping" }));
      }, 25_000);
    };
    socket.onmessage = (event: MessageEvent) => {
      if (ws !== socket) return;
      let msg: { type?: string; symbol?: string; timeframe?: string; bar?: RelayBar; serverTime?: number; lp?: number; bid?: number; ask?: number };
      try {
        msg = JSON.parse(String(event.data)) as typeof msg;
      } catch {
        return; // Ignore malformed upstream messages.
      }
      if (msg.type === "pong") {
        lastPongAt = Date.now();
        return;
      }
      // Quote tick (fix/live-candle): the relay broadcasts one whenever
      // the quote session's lp/bid/ask changes — between bar messages.
      // The live candle's close tracks `lp` (the last price), which
      // changes ~2x as often as the bid/ask mid; the tick still carries
      // the book, so the spread and paper fills are untouched.
      if (msg.type === "tick") {
        if (!msg.symbol) return;
        const lp = msg.lp;
        const bid = msg.bid;
        const ask = msg.ask;
        if (!Number.isFinite(lp) || (lp as number) <= 0) return;
        if (!Number.isFinite(bid) || !Number.isFinite(ask) || (bid as number) <= 0 || (ask as number) < (bid as number)) return;
        const book = { bid: bid as number, ask: ask as number };
        latestBook.set(msg.symbol, { ...book, atMs: Date.now() });
        const serverTime =
          typeof msg.serverTime === "number" && Number.isFinite(msg.serverTime) && msg.serverTime > 0 ? msg.serverTime : undefined;
        feedStatus.tick(TV_RELAY_PROVIDER_ID, `streaming ${msg.symbol}`);
        emitTick?.({ symbol: msg.symbol, bid: book.bid, ask: book.ask, timestamp: Date.now(), priceBasis: "bid-ask", serverTime, last: lp as number });
        return;
      }
      if (msg.type !== "bar" || !msg.bar || !msg.symbol) return;
      const close = msg.bar.close;
      if (!Number.isFinite(close) || close <= 0) return;
      // A-007: prefer the book the bar itself carries (live quote at
      // broadcast time); else merge the latest cached /quotes book; only
      // when no book is known at all fall back to bid=ask=close ("last").
      // The bar's close is the last price; timestamped on arrival so the
      // composite's 60 s freshness check sees a live tick, not a bar-open
      // time that can be up to a whole timeframe old.
      const barBook = validBook(msg.bar.bid, msg.bar.ask);
      if (barBook) latestBook.set(msg.symbol, { ...barBook, atMs: Date.now() });
      const book = barBook ?? freshBook(msg.symbol);
      // TradingView server time of the last price (ms), carried on the bar
      // message — the countdown runs on this clock, not the laptop's.
      // Invalid or absent stays undefined; downstream falls back to local.
      const serverTime =
        typeof msg.serverTime === "number" && Number.isFinite(msg.serverTime) && msg.serverTime > 0 ? msg.serverTime : undefined;
      feedStatus.tick(TV_RELAY_PROVIDER_ID, `streaming ${msg.symbol}`);
      if (book) {
        emitTick?.({ symbol: msg.symbol, bid: book.bid, ask: book.ask, timestamp: Date.now(), priceBasis: "bid-ask", serverTime, last: close });
      } else {
        emitTick?.({ symbol: msg.symbol, bid: close, ask: close, timestamp: Date.now(), priceBasis: "last", serverTime, last: close });
      }
    };
    socket.onclose = () => {
      if (ws !== socket) return;
      ws = null;
      subscribed.clear(); // Server drops every subscription with the socket.
      stopTimers();
      if (interest.length > 0) scheduleReconnect();
    };
    socket.onerror = () => {
      // onclose follows and drives the reconnect.
    };
  };

  const disconnect = () => {
    stopTimers();
    subscribed.clear();
    if (ws) {
      const socket = ws;
      ws = null;
      try { socket.close(); } catch { /* already gone */ }
    }
  };

  return {
    id: TV_RELAY_PROVIDER_ID,
    timeframes: TV_RELAY_TIMEFRAMES,

    canHandle: (id) => {
      const { exchange, ticker } = parseId(id);
      if (!exchange || !ticker) return false;
      // DERIV: ids belong to the Deriv feed; YAHOO: is not a real exchange.
      return exchange !== "YAHOO" && exchange !== "DERIV";
    },

    async selftest() {
      try {
        await relayGet<{ status: string }>("/health", {}, AbortSignal.timeout(8000));
        const quotes = await relayGet<Record<string, RelayQuote>>("/quotes", { symbols: "FX:EURUSD" }, AbortSignal.timeout(8000));
        const q = quotes["FX:EURUSD"];
        if (!q || typeof q.lp !== "number" || !Number.isFinite(q.lp) || q.lp <= 0) {
          return { ok: false, msg: "relay responded without a usable quote" };
        }
        // REST probe only: reachable, not proof of a live stream.
        return { ok: true, msg: "relay reachable; last price available (not proof of live ticks)" };
      } catch (err) {
        return { ok: false, msg: (err as Error).message || "TV relay unreachable" };
      }
    },

    async latencyProbe() {
      try {
        await relayGet<{ status: string }>("/health", {}, AbortSignal.timeout(5000));
        return { ok: true, msg: "relay reachable" };
      } catch (err) {
        return { ok: false, msg: (err as Error).message || "TV relay unreachable" };
      }
    },

    async search(query, type, signal) {
      const q = query.trim();
      if (!q) return [];
      // TradingView's search API rejects `commodity` and `fund` as type
      // filters (HTTP 400 — verified live against the relay 1 Dec 2026:
      // `/symbols?q=XAUUSD&type=commodity` and `?type=fund` both 400, while
      // `cfd` returns the commodity rows and `stock` the fund rows).
      // Commodities are CFDs in TV's data model and funds surface under
      // `stock`; the rows still carry their own type ("commodity"/"fund"),
      // so the client's category filter is unaffected.
      const relayType = type === "commodity" ? "cfd" : type === "fund" ? "stock" : type;
      const rows = await relayGet<RelaySearchRow[]>("/symbols", { q, type: relayType }, signal);
      return rows.map(
        (r): SymbolSearchResult => ({
          id: r.id || `${r.exchange}:${r.symbol}`,
          symbol: r.symbol,
          exchange: r.exchange,
          description: r.description,
          type: r.type,
          currency: r.currency,
          country: r.country,
          provider: TV_RELAY_PROVIDER_ID,
        }),
      );
    },

    async resolve(id): Promise<Symbol | null> {
      const info = await relayGet<RelaySymbolInfo>("/symbol", { symbol: id });
      return makeSymbol({
        id,
        description: info.description,
        type: info.type,
        tickSize: tickFromPricescale(info.pricescale, info.minmov),
        exchange: info.exchange,
        listedExchange: info.listed_exchange,
        session: info.session,
        sessionTimezone: info.timezone,
      });
    },

    async getCandles(req: CandleRequest): Promise<Candle[]> {
      timeframes.set(req.symbol, req.timeframe);
      // A timeframe switch must re-subscribe the live stream at the new
      // resolution even when the symbol interest itself did not change —
      // and unsubscribe the old resolution, or the relay keeps streaming
      // both and the stale feed counts toward the 32-subscribe cap.
      if (ws?.readyState === WebSocket.OPEN && interest.includes(req.symbol)) {
        sendUnsubscribe(req.symbol, req.timeframe);
        sendSubscribe(req.symbol, req.timeframe);
      }
      const range = Math.min(barsWanted(req), HISTORY_MAX_BARS);
      // F5: a switch-back inside the TTL needs no /history call — the
      // live stream above already re-subscribed, so the live bar keeps
      // updating while the cached bars paint. A fresh array each time:
      // callers must not be able to mutate the cached entry.
      const cacheKey = historyCacheKey(req, range);
      const cached = historyCache.get(cacheKey);
      if (cached && Date.now() - cached.atMs <= HISTORY_CACHE_TTL_MS) {
        historyCache.delete(cacheKey);
        historyCache.set(cacheKey, cached);
        return [...cached.candles];
      }
      const params: Record<string, string | number | undefined> = {
        symbol: req.symbol,
        timeframe: req.timeframe,
        range,
      };
      if (req.fromMs != null) params.from = Math.floor(req.fromMs / 1000);
      if (req.toMs != null) params.to = Math.floor(req.toMs / 1000) - 1;
      let body: { bars: RelayBar[] };
      try {
        body = await relayGet<{ bars: RelayBar[] }>("/history", params, req.signal);
      } catch (err) {
        // No bars in a scroll-back window is an empty answer, not a failure.
        if (err instanceof ProviderError && err.status === 404 && req.toMs != null) return [];
        throw err;
      }
      const candles = windowCandles(cleanCandles((body.bars ?? []).map(mapRelayBar)), req);
      if (candles.length > 0) {
        // Store a copy: the returned array belongs to the caller.
        historyCache.set(cacheKey, { atMs: Date.now(), candles: [...candles] });
        while (historyCache.size > HISTORY_CACHE_MAX_ENTRIES) {
          const oldest = historyCache.keys().next().value;
          if (oldest === undefined) break;
          historyCache.delete(oldest);
        }
      }
      return candles;
    },

    async getStats(id): Promise<QuoteStats | null> {
      // Join the pending batch (or start one): it flushes on the next
      // microtask, so all concurrent callers from one poll share a single
      // batched /quotes request instead of 16 serialized single-symbol ones.
      if (!statsBatch) {
        statsBatch = { symbols: new Set(), waiters: new Map() };
        queueMicrotask(flushStatsBatch);
      }
      const batch = statsBatch;
      batch.symbols.add(id);
      const waiters = batch.waiters.get(id) ?? [];
      batch.waiters.set(id, waiters);
      return new Promise<QuoteStats | null>((resolve, reject) => {
        waiters.push({ resolve, reject });
      });
    },

    setInterest(ids, emit) {
      emitTick = emit;
      const next = [...new Set(ids.filter(Boolean))];
      const removed = interest.filter((id) => !next.includes(id));
      const changed = next.length !== interest.length || next.some((id, i) => id !== interest[i]);
      interest = next;
      if (interest.length === 0) {
        disconnect();
        feedStatus.report(TV_RELAY_PROVIDER_ID, "disconnected", "no symbols in view");
        return;
      }
      if (!ws || ws.readyState === WebSocket.CLOSED) connect();
      else if (changed) sendSubscriptions();
      // Tell the relay what left the view: it keeps a subscription until
      // it hears `unsubscribe` (or the socket dies), so without this every
      // bar of a dropped symbol keeps arriving and the composite rejects
      // it — and the stale feeds count toward the 32-subscribe cap.
      // No-op while the socket is still connecting: nothing was ever
      // subscribed on it, and onopen subscribes only the current interest.
      for (const id of removed) sendUnsubscribe(id);
    },

    dispose() {
      // The composite calls dispose() on every disconnect — including
      // React StrictMode's mount/unmount/remount in dev — and then calls
      // setInterest() again on the same instance. So dispose() only stops
      // the stream; it must not permanently brick the provider the way a
      // `disposed` flag would. A later setInterest() revives it.
      interest = [];
      emitTick = null;
      disconnect();
      feedStatus.report(TV_RELAY_PROVIDER_ID, "disconnected", "relay adapter disposed");
    },
  };
}
