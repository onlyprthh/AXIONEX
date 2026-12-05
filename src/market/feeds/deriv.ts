import type { CandleRequest, HistoryStopReason, HistoryWalkInfo } from "../../adapter/types.ts";
import type { Candle, Symbol } from "../../services/schemas.ts";
import {
  barsWanted,
  cleanCandles,
  makeSymbol,
  parseId,
  timeframeSeconds,
  toTradingViewSymbolId,
  windowCandles,
} from "../symbols.ts";
import {
  type LiveTick,
  type MarketProvider,
  ProviderError,
  type QuoteStats,
  type SymbolSearchResult,
} from "../types.ts";
import { abortError, combineSignals, raceWithSignal } from "../abort.ts";
import { diagnostics } from "../diagnostics.ts";
import { feedStatus } from "./status.ts";
import type { FeedSymbol } from "./manifest.ts";
import { DerivHistoryPool } from "./derivHistoryPool.ts";
import {
  TICK_PAGE_COUNT,
  type DerivTick,
  type DerivTickPage,
  type TickHistoryRequest,
} from "../tickHistory.ts";

export type { DerivTick, DerivTickPage, TickHistoryRequest };

/**
 * Deriv, straight from the browser — the primary feed.
 *
 * Adapted from TradeX `hub/server.py` (Deriv section, AGPL-3.0-only; see
 * `NOTICE.md`): `active_symbols` for the symbol list, `ticks_history`
 * candles for history, `ticks` subscribe for live quotes. The browser
 * can use the legacy public socket or the Options API public socket.
 *
 * Ids are `DERIV:<underlying>` (e.g. `DERIV:frxEURUSD`), and the provider
 * also serves the app's `FX:EURUSD` / bare `EURUSD` ids, so the instrument
 * stays the same when the source switches. Deriv returns no volume — it
 * stays missing (never 0).
 *
 * A single connection shares subscriptions across consumers. Heartbeats
 * detect an unresponsive socket, and retries are bounded with jitter.
 */

const WS_URL = "wss://ws.derivws.com/websockets/v3";
const PUBLIC_WS_URL = "wss://api.derivws.com/trading/v1/options/ws/public";
const PING_MS = 20_000;
const RECONNECT_MS = 2_500;
const RECONNECT_MAX_MS = 30_000;
const CLOSED_RETRY_MS = 60_000;
const OPEN_TIMEOUT_MS = 8_000;
const RPC_TIMEOUT_MS = 12_000;
/** Deriv answers at most this many candles per `ticks_history` reply. */
const PAGE = 1000;
/** Limit work per history load, not an upstream entitlement or retention claim.
 * Deep custom intervals need more base bars than native chart intervals.
 * Bounded exact-window batches use independent historical sockets in production. */
const MAX_PAGES = 48;
const HISTORY_PARALLELISM = 3;
const HISTORY_BUDGET_MS = 9_500;
const DEEP_HISTORY_BUDGET_MS = 23_000;
export const DERIV_HISTORY_BAR_LIMIT = 32_000;
/**
 * One `ticks_history` style "ticks" page asks for this many ticks (the
 * legacy default; the request schema sets no maximum). The backfill
 * walker in tickVolume.ts pages backwards in these windows.
 */
export const DERIV_TICK_PAGE_COUNT = TICK_PAGE_COUNT;

/**
 * Parse a `ticks_history` style "ticks" `history` payload into ticks.
 * Deriv returns parallel `prices[]` / `times[]` arrays (integer epoch
 * seconds, 1-second resolution) plus `pip_size`, and NO volume field
 * anywhere — a tick is a quote tick, one record per price change. Pairs
 * are kept only when both halves are finite and the price is positive;
 * a length mismatch truncates to the shorter array rather than pairing
 * across it. The result is ascending by time (Array.sort is stable, so
 * ticks sharing one second keep the server's order — they are never
 * deduped by second).
 */
export function parseDerivTicksHistory(value: unknown): DerivTick[] {
  if (!value || typeof value !== "object") return [];
  const prices = (value as { prices?: unknown }).prices;
  const times = (value as { times?: unknown }).times;
  if (!Array.isArray(prices) || !Array.isArray(times)) return [];
  const n = Math.min(prices.length, times.length);
  const ticks: DerivTick[] = [];
  for (let i = 0; i < n; i++) {
    const price = historyNumber(prices[i]);
    const time = historyNumber(times[i]);
    if (!Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(time) || time <= 0) continue;
    ticks.push({ time, price });
  }
  ticks.sort((a, b) => a.time - b.time);
  return ticks;
}
/** Symbol list refresh, like TradeX's hourly refresh. */
const SYMBOLS_TTL_MS = 3_600_000;

export function derivAppId(): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return env?.VITE_DERIV_APP_ID || env?.NEXT_PUBLIC_DERIV_APP_ID || "1089";
}

interface DerivStatic {
  symbol: string;
  display: string;
  category: "forex" | "commodity" | "crypto" | "index";
  tickSize: number;
}

const FOREX: Array<[string, number]> = [
  ["EURUSD", 0.00001], ["GBPUSD", 0.00001], ["USDJPY", 0.001], ["AUDUSD", 0.00001],
  ["USDCAD", 0.00001], ["USDCHF", 0.00001], ["NZDUSD", 0.00001], ["EURGBP", 0.00001],
  ["EURJPY", 0.001], ["GBPJPY", 0.001], ["AUDJPY", 0.001], ["EURCHF", 0.00001],
  ["EURAUD", 0.00001], ["EURNZD", 0.00001], ["GBPCHF", 0.00001], ["AUDCAD", 0.00001],
  ["AUDNZD", 0.00001], ["CADJPY", 0.001], ["CHFJPY", 0.001], ["EURCAD", 0.00001],
  ["GBPCAD", 0.00001], ["NZDJPY", 0.001], ["USDMXN", 0.0001], ["USDZAR", 0.0001],
  ["USDTRY", 0.0001], ["USDPLN", 0.00001], ["USDSEK", 0.0001], ["USDNOK", 0.0001],
  ["USDSGD", 0.00001], ["USDHKD", 0.00001],
];

const METALS: Array<[string, string, number]> = [
  ["XAUUSD", "Gold", 0.01], ["XAGUSD", "Silver", 0.001],
  ["XPTUSD", "Platinum", 0.01], ["XPDUSD", "Palladium", 0.01],
];

const CRYPTO: Array<[string, number]> = [
  ["BTCUSD", 0.01], ["ETHUSD", 0.01], ["SOLUSD", 0.01], ["XRPUSD", 0.0001],
  ["LTCUSD", 0.01], ["ADAUSD", 0.0001], ["DOGEUSD", 0.00001], ["DOTUSD", 0.001],
  ["AVAXUSD", 0.001], ["LINKUSD", 0.001], ["BCHUSD", 0.01], ["XLMUSD", 0.00001],
  ["EOSUSD", 0.0001], ["ETCUSD", 0.001], ["TRXUSD", 0.00001], ["XMRUSD", 0.01],
  ["ZECUSD", 0.01], ["BNBUSD", 0.01], ["MATICUSD", 0.0001], ["UNIUSD", 0.001],
];

const VOLATILITY: Array<[string, string]> = [
  ["R_10", "Volatility 10 Index"], ["R_25", "Volatility 25 Index"],
  ["R_50", "Volatility 50 Index"], ["R_75", "Volatility 75 Index"],
  ["R_100", "Volatility 100 Index"],
];

/** The static universe: used when `active_symbols` cannot be reached. */
export const DERIV_STATIC: DerivStatic[] = [
  ...FOREX.map(([pair, tickSize]): DerivStatic => ({ symbol: `frx${pair}`, display: `${pair.slice(0, 3)}/${pair.slice(3)}`, category: "forex", tickSize })),
  ...METALS.map(([pair, display, tickSize]): DerivStatic => ({ symbol: `frx${pair}`, display, category: "commodity", tickSize })),
  ...CRYPTO.map(([pair, tickSize]): DerivStatic => ({ symbol: `cry${pair}`, display: `${pair.slice(0, 3)}/${pair.slice(3)}`, category: "crypto", tickSize })),
  ...VOLATILITY.map(([symbol, display]): DerivStatic => ({ symbol, display, category: "index", tickSize: 0.01 })),
];

const STATIC_BY_SYMBOL = new Map(DERIV_STATIC.map((s) => [s.symbol, s]));

/**
 * An app id as a Deriv underlying symbol, or null when Deriv does not offer
 * it. `DERIV:frxEURUSD` is direct; `FX:EURUSD` and bare `EURUSD` map to the
 * same underlying, so the instrument survives a source switch.
 */
export function toDerivSymbol(id: string): string | null {
  const { exchange, ticker } = parseId(id);
  if (exchange === "DERIV") {
    // Deriv symbols are case-sensitive (`frxEURUSD`, `R_100`); parseId
    // uppercases, so read the raw spelling back out of the id.
    const raw = id.slice(id.indexOf(":") + 1);
    const m = /^(frx|cry)([A-Z]{6,})$/i.exec(raw);
    if (m) return `${m[1]!.toLowerCase()}${m[2]!.toUpperCase()}`;
    if (/^R_\d+$/i.test(raw)) return raw.toUpperCase();
    return /^[A-Z0-9_]+$/i.test(raw) ? raw : null;
  }
  if (exchange === "FX" || exchange === "") {
    if (/^[A-Z]{6}$/.test(ticker)) {
      // Crypto first: BTCUSD is 6 letters too, and it is cryBTCUSD, not frx.
      const cry = `cry${ticker}`;
      if (STATIC_BY_SYMBOL.has(cry)) return cry;
      // Any other 6-letter pair is still a Deriv forex symbol.
      return `frx${ticker}`;
    }
    if (ticker === "XAUUSD" || ticker === "XAGUSD" || ticker === "XPTUSD" || ticker === "XPDUSD") {
      return `frx${ticker}`;
    }
    const cry = `cry${ticker}`;
    if (STATIC_BY_SYMBOL.has(cry)) return cry;
  }
  return null;
}

interface DerivCandleRow {
  epoch: number;
  open: string | number;
  high: string | number;
  low: string | number;
  close: string | number;
}

function historyReplyError(error: { code?: string; message?: string }): ProviderError {
  const message = error.code ? `${error.code}: ${error.message ?? ""}`.trim() : (error.message ?? "ticks_history failed");
  return new ProviderError("deriv", message, /rate.?limit|too many requests/i.test(message) ? 429 : undefined);
}

/** Number(null) and Number("") are zero, not real market observations. */
function historyNumber(value: unknown): number {
  return typeof value === "number" || (typeof value === "string" && value.trim() !== "") ? Number(value) : NaN;
}

interface ActiveSymbolRow {
  symbol?: string;
  display_name?: string;
  underlying_symbol?: string;
  underlying_symbol_name?: string;
  market?: string;
  exchange_is_open?: boolean;
  pip_size?: number;
  pip?: number | string;
}

export interface DerivOptions {
  webSocketImpl?: typeof WebSocket;
  /** 0 selects the legacy shared transport for compatibility fixtures. */
  historyConnections?: number;
  /** Test override for the per-load deadline. */
  historyBudgetMs?: number;
  appId?: string;
  /** Explicit transport override; hosted builds prefer the supported public API. */
  transport?: "legacy" | "public";
}

export function createDerivProvider(options: DerivOptions = {}): MarketProvider {
  const SocketImpl = options.webSocketImpl ?? globalThis.WebSocket;
  const appId = options.appId ?? derivAppId();
  let lastWalk: HistoryWalkInfo | null = null;
  const walksByResult = new WeakMap<Candle[], HistoryWalkInfo>();
  const resultOf = (walk: HistoryWalk, req: CandleRequest): Candle[] => {
    const rows = windowCandles(walk.rows, req);
    if (walk.info) walksByResult.set(rows, walk.info);
    return rows;
  };
  const configuredTransport = import.meta.env.VITE_DERIV_TRANSPORT;
  const transport = options.transport ?? (configuredTransport === "public" || configuredTransport === "legacy"
    ? configuredTransport
    : import.meta.env.MODE === "cloud" ? "public" : "legacy");
  const wsUrl = transport === "public" ? PUBLIC_WS_URL : `${WS_URL}?app_id=${encodeURIComponent(appId)}`;

  // Production uses independent history workers. Existing injected socket
  // fixtures opt into the new transport explicitly.
  const historyConnections = options.historyConnections ?? (options.webSocketImpl ? 0 : HISTORY_PARALLELISM);
  // The composite disconnects on React StrictMode cleanup and may later
  // reconnect the same adapter. Dispose old workers, then lazily create
  // fresh workers on the next request, rather than retaining a closed pool.
  let historyPool: DerivHistoryPool | null = null;
  const historyRpc = (request: Record<string, unknown>, signal?: AbortSignal) => {
    if (!SocketImpl || historyConnections <= 0) return rpc(request, signal);
    if (signal?.aborted) return Promise.reject(abortError(signal));
    historyPool ??= new DerivHistoryPool(SocketImpl, wsUrl, historyConnections, RPC_TIMEOUT_MS);
    return historyPool.request(request, signal);
  };

  let socket: WebSocket | null = null;
  let openPromise: Promise<void> | null = null;
  let reqId = 0;
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  const subscribing = new Map<number, { symbol: string; timer: ReturnType<typeof setTimeout> }>();
  const subscriptions = new Map<string, string>(); // underlying -> server stream id
  const closedRetries = new Map<string, ReturnType<typeof setTimeout>>();
  let wanted = new Map<string, Set<string>>(); // underlying -> app aliases
  let reconnectAttempts = 0;
  let emitTick: ((tick: LiveTick) => void) | null = null;
  let symbolsCache: { at: number; rows: DerivStatic[]; authoritative: boolean; stale?: boolean } | null = null;
  let symbolsPromise: Promise<DerivStatic[]> | null = null;
  let everConnected = false;
  // Native bars are provider-scoped and memory-only. A fresh overlapping
  // response is required before reusing older bars from a previous load.
  const resumeHistory = new Map<string, { at: number; bars: Candle[] }>();
  const RESUME_TTL_MS = 180_000;
  const RESUME_MAX_BARS = 64_000;
  // A provider that ignores explicit bounds must not be probed with more
  // parallel windows on every interval switch. Remember this per instrument
  // and native granularity, with a bounded lifetime and capacity.
  const sequentialHistoryUntil = new Map<string, number>();
  const sequentialKey = (symbol: string, sec: number) => JSON.stringify([symbol, sec]);
  function preferSequential(symbol: string, sec: number): void {
    const key = sequentialKey(symbol, sec);
    sequentialHistoryUntil.delete(key);
    sequentialHistoryUntil.set(key, Date.now() + RESUME_TTL_MS);
    while (sequentialHistoryUntil.size > 64) sequentialHistoryUntil.delete(sequentialHistoryUntil.keys().next().value!);
  }
  function rememberHistory(key: string, bars: Candle[]): void {
    if (!bars.length) return;
    resumeHistory.delete(key);
    resumeHistory.set(key, { at: Date.now(), bars: bars.map(bar => ({ ...bar })) });
    let total = [...resumeHistory.values()].reduce((sum, entry) => sum + entry.bars.length, 0);
    while (total > RESUME_MAX_BARS || resumeHistory.size > 8) {
      const oldest = resumeHistory.keys().next().value;
      if (oldest === undefined) break;
      total -= resumeHistory.get(oldest)!.bars.length;
      resumeHistory.delete(oldest);
    }
  }

  const status = (state: Parameters<typeof feedStatus.report>[1], msg: string) => feedStatus.report("deriv", state, msg);

  const clearPing = () => {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
  };

  const clearSubscriptions = () => {
    for (const { timer } of subscribing.values()) clearTimeout(timer);
    subscribing.clear();
    subscriptions.clear();
    for (const timer of closedRetries.values()) clearTimeout(timer);
    closedRetries.clear();
  };

  const failPending = (err: Error) => {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    pending.clear();
  };

  const connect = (): Promise<void> => {
    if (socket && socket.readyState === 1) return Promise.resolve();
    if (openPromise) return openPromise;
    if (!SocketImpl) return Promise.reject(new ProviderError("deriv", "no WebSocket in this environment"));
    status(everConnected ? "reconnecting" : "connecting", everConnected ? "reconnecting" : "connecting");
    let ws: WebSocket;
    try {
      ws = new SocketImpl(wsUrl);
    } catch {
      // A constructor exception must not permanently cache a rejected opener.
      status("offline", "WebSocket initialization failed");
      return Promise.reject(new ProviderError("deriv", "WebSocket initialization failed"));
    }
    openPromise = new Promise<void>((resolve, reject) => {
      socket = ws;
      let lastInboundAt = Date.now();
      const openTimer = setTimeout(() => {
        if (socket === ws) {
          onGone();
          try { ws.close(); } catch { /* already closing */ }
        }
      }, OPEN_TIMEOUT_MS);
      ws.onopen = () => {
        if (socket !== ws) return;
        clearTimeout(openTimer);
        everConnected = true;
        lastInboundAt = Date.now();
        status("online", "streaming");
        pingTimer = setInterval(() => {
          if (socket === ws && ws.readyState === 1) {
            if (Date.now() - lastInboundAt > 3 * PING_MS) {
              disconnect(ws);
              return;
            }
            try { ws.send(JSON.stringify({ ping: 1 })); } catch { /* socket going away */ }
          }
        }, PING_MS);
        // Re-subscribe after a reconnect, like TradeX's stream loops.
        for (const sym of wanted.keys()) {
          subscribeSymbol(sym);
        }
        resolve();
      };
      ws.onmessage = (message: MessageEvent) => {
        if (socket !== ws) return;
        let m: Record<string, unknown>;
        try {
          m = JSON.parse(String(message.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!m || typeof m !== "object") return;
        lastInboundAt = Date.now();
        reconnectAttempts = 0;
        const rid = m.req_id as number | undefined;
        if (rid != null && pending.has(rid)) {
          const p = pending.get(rid)!;
          pending.delete(rid);
          clearTimeout(p.timer);
          p.resolve(m);
          return;
        }
        const attempt = rid == null ? undefined : subscribing.get(rid);
        const streamId = (m.subscription as { id?: unknown } | undefined)?.id;
        if (rid != null && attempt) {
          const { symbol: upstream, timer } = attempt;
          clearTimeout(timer);
          subscribing.delete(rid);
          if (typeof streamId === "string" && streamId) {
            if (!wanted.has(upstream)) {
              forget(streamId);
              return;
            }
            subscriptions.set(upstream, streamId);
          }
          const error = m.error as { code?: string; message?: string } | undefined;
          if (error) {
            const aliases = wanted.get(upstream);
            if (error.code === "MarketIsClosed") {
              for (const id of aliases ?? []) diagnostics.marketClosed("deriv", id, error.message || "Market closed");
            }
            // Non-closure subscription errors also need a bounded retry.
            // Keep other symbols connected rather than restarting their streams.
            if (aliases?.size) {
              closedRetries.set(upstream, setTimeout(() => {
                closedRetries.delete(upstream);
                if (socket === ws && wanted.has(upstream)) subscribeSymbol(upstream);
              }, CLOSED_RETRY_MS));
            }
          }
        }
        if (m.msg_type === "tick") {
          const tick = m.tick as { quote?: number | string; epoch?: number; symbol?: string } | undefined;
          if (!tick || tick.quote == null || tick.epoch == null || !tick.symbol) return;
          if (typeof streamId === "string" && subscriptions.get(tick.symbol) !== streamId) return;
          const quote = Number(tick.quote);
          const epoch = Number(tick.epoch);
          if (!Number.isFinite(quote) || quote <= 0 || !Number.isFinite(epoch) || epoch <= 0) return;
          for (const id of wanted.get(tick.symbol) ?? []) {
            diagnostics.clearMarketClosed("deriv", id);
            feedStatus.tick("deriv", "streaming");
            emitTick?.({ symbol: id, bid: quote, ask: quote, timestamp: epoch * 1000, priceBasis: "indicative" });
          }
        }
      };
      const onGone = () => {
        clearTimeout(openTimer);
        if (socket !== ws) {
          reject(new ProviderError("deriv", "connection replaced"));
          return;
        }
        clearPing();
        clearSubscriptions();
        socket = null;
        openPromise = null;
        failPending(new ProviderError("deriv", "connection lost"));
        // The opener must settle too: without this reject, a socket that
        // dies before opening (blocked network, bad app id) leaves
        // connect() — and every rpc/search/candle call behind it — pending
        // forever, and the composite never fails over. Settling is
        // first-wins, so this is a no-op when the socket opened already.
        reject(new ProviderError("deriv", "connection lost"));
        if (wanted.size > 0) {
          status("reconnecting", "connection lost — retrying");
          scheduleReconnect();
        } else {
          status("disconnected", "disconnected");
        }
      };
      ws.onclose = onGone;
      ws.onerror = () => {
        // onclose follows an error; the state change happens there.
        if (socket === ws && wanted.size === 0) status("offline", "Deriv is not answering from here");
      };
    });
    return openPromise;
  };

  const send = (req: Record<string, unknown>): void => {
    if (!socket || socket.readyState !== 1) throw new ProviderError("deriv", "not connected");
    socket.send(JSON.stringify(req));
  };

  function scheduleReconnect(): void {
    if (reconnectTimer || wanted.size === 0) return;
    const ceiling = Math.min(RECONNECT_MAX_MS, RECONNECT_MS * 2 ** Math.min(reconnectAttempts++, 4));
    const delay = ceiling * (0.75 + Math.random() * 0.25);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (wanted.size > 0) void connect().catch(scheduleReconnect);
    }, delay);
  }

  function disconnect(ws: WebSocket): void {
    try { ws.close(); } catch { /* already closing */ }
  }

  function forget(streamId: string): void {
    try { send({ forget: streamId }); } catch { /* socket closing */ }
  }

  function subscribeSymbol(symbol: string): void {
    if (subscriptions.has(symbol) || [...subscribing.values()].some((attempt) => attempt.symbol === symbol)) return;
    const id = ++reqId;
    const ws = socket;
    try {
      send({ ticks: symbol, subscribe: 1, req_id: id });
      const timer = setTimeout(() => {
        // A stream may have been established even if its acknowledgment
        // never arrived. Reconnect before retrying to release it upstream.
        if (ws && socket === ws) disconnect(ws);
      }, RPC_TIMEOUT_MS);
      subscribing.set(id, { symbol, timer });
    } catch {
      // The reconnect handler re-establishes the current subscriptions.
    }
  }

  function rpc(req: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    // The shared socket may still be connecting: race the connect so an
    // aborted call settles promptly instead of waiting out the 8 s open
    // timeout. The connect itself is shared and keeps running for other
    // callers — only this call's wait is cut short.
    return raceWithSignal(connect(), signal).then(
      () =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          if (signal?.aborted) {
            reject(abortError(signal));
            return;
          }
          const id = ++reqId;
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new ProviderError("deriv", "request timed out"));
          }, RPC_TIMEOUT_MS);
          const onAbort = () => {
            // Drop the pending entry so a late reply is ignored, then
            // settle now — the caller must not wait out the RPC timeout.
            clearTimeout(timer);
            pending.delete(id);
            reject(abortError(signal));
          };
          signal?.addEventListener("abort", onAbort, { once: true });
          // Settle through wrappers so a normal reply / socket failure
          // also drops the abort listener instead of leaking it.
          const settle =
            <T,>(fn: (v: T) => void) =>
            (v: T) => {
              signal?.removeEventListener("abort", onAbort);
              fn(v);
            };
          pending.set(id, { resolve: settle(resolve), reject: settle(reject), timer });
          try {
            send({ ...req, req_id: id });
          } catch (err) {
            clearTimeout(timer);
            pending.delete(id);
            signal?.removeEventListener("abort", onAbort);
            reject(err as Error);
          }
        }),
    );
  }

  function staticSymbols(): DerivStatic[] {
    return DERIV_STATIC;
  }

  // TradeX's deriv_load_symbols (hub/server.py): a symbol whose market is
  // not one of forex / commodities / cryptocurrency / indices is skipped
  // (DERIV_GROUP.get(market) is None → continue). Shared by loadSymbols()
  // and selftest() so both count the same universe.
  const DERIV_MARKETS: Record<string, DerivStatic["category"]> = {
    forex: "forex",
    commodities: "commodity",
    cryptocurrency: "crypto",
    indices: "index",
  };

  function normalizeSymbols(value: unknown): DerivStatic[] {
    if (!Array.isArray(value)) return [];
    return (value as ActiveSymbolRow[]).flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const symbol = row.symbol ?? row.underlying_symbol;
      const market = row.market;
      if (typeof symbol !== "string" || !symbol || typeof market !== "string" || !Object.prototype.hasOwnProperty.call(DERIV_MARKETS, market)) return [];
      const category = DERIV_MARKETS[market]!;
      const display = row.display_name ?? row.underlying_symbol_name ?? symbol;
      const pip = Number(row.pip_size ?? row.pip);
      return [{ symbol, display, category, tickSize: Number.isFinite(pip) && pip > 0 ? pip : STATIC_BY_SYMBOL.get(symbol)?.tickSize ?? 0.00001 }];
    });
  }

  async function loadSymbols(): Promise<DerivStatic[]> {
    if (symbolsCache && Date.now() - symbolsCache.at < (symbolsCache.authoritative && !symbolsCache.stale ? SYMBOLS_TTL_MS : 60_000)) return symbolsCache.rows;
    if (symbolsPromise) return symbolsPromise;
    symbolsPromise = (async () => {
      try {
        const r = await rpc({ active_symbols: "brief" });
        const mapped = normalizeSymbols(r.active_symbols);
        if (mapped.length > 0) {
          symbolsCache = { at: Date.now(), rows: mapped, authoritative: true };
          status("online", `${mapped.length} symbols`);
          return mapped;
        }
      } catch {
        // Unreachable from here (the VM blocks Deriv): the static universe
        // still answers search/resolve so the dialog stays functional.
      } finally {
        symbolsPromise = null;
      }
      // Retain the last verified catalogue on a transient failure. Retry
      // discovery in one minute, not an hour; the static list is only a hint.
      const previous = symbolsCache;
      symbolsCache = { at: Date.now(), rows: previous?.authoritative ? previous.rows : staticSymbols(), authoritative: previous?.authoritative ?? false, stale: true };
      return symbolsCache.rows;
    })();
    return symbolsPromise;
  }

  async function fetchCandles(
    symbol: string,
    granularity: number,
    count: number,
    end?: number | "latest",
    start?: number,
    signal?: AbortSignal,
    exactWindow = false,
  ): Promise<Candle[]> {
    const req: Record<string, unknown> = {
      ticks_history: symbol,
      style: "candles",
      granularity,
      count,
      end: transport === "public" && typeof end === "number" ? String(end) : end ?? "latest",
      ...(exactWindow ? {} : { adjust_start_time: 1 }),
    };
    if (start != null) req.start = start;
    const r = await historyRpc(req, signal);
    const err = r.error as { code?: string; message?: string } | undefined;
    if (err) throw historyReplyError(err);
    if (!Array.isArray(r.candles)) throw new ProviderError("deriv", "malformed candle response");
    const rows = r.candles as DerivCandleRow[];
    const bars = rows.map((c) => {
      const time = historyNumber(c?.epoch);
      const open = historyNumber(c?.open);
      const high = historyNumber(c?.high);
      const low = historyNumber(c?.low);
      const close = historyNumber(c?.close);
      if (!Number.isSafeInteger(time) || time <= 0 ||
        ![open, high, low, close].every(v => Number.isFinite(v) && v > 0) ||
        high < Math.max(open, close) || low > Math.min(open, close)) {
        // Reject the page rather than creating a hidden hole or a zero-price
        // candle. The backfill retains already verified newer pages.
        throw new ProviderError("deriv", "malformed candle row");
      }
      return { time, open, high, low, close, volume: undefined };
    });
    return bars;
  }

  const close = () => {
    historyPool?.dispose();
    historyPool = null;
    resumeHistory.clear();
    sequentialHistoryUntil.clear();
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    reconnectAttempts = 0;
    clearPing();
    clearSubscriptions();
    const ws = socket;
    socket = null;
    openPromise = null;
    failPending(new ProviderError("deriv", "closed"));
    if (ws) disconnect(ws);
  };

  /**
   * One page of historical quote ticks (`ticks_history`, style "ticks").
   * No auth, explicit start/end, no `adjust_start_time` — the window is
   * requested exactly as given, so a closed-market stretch comes back
   * empty instead of silently shifting. The caller (tickVolume's
   * backfill walker) pages backwards from `end` in these windows.
   * Accepts an app id (`FX:EURUSD`) or a raw underlying (`frxEURUSD`).
   */
  async function fetchTicks(
    req: TickHistoryRequest,
    signal?: AbortSignal,
  ): Promise<DerivTickPage> {
    const symbol = toDerivSymbol(req.symbol) ?? req.symbol;
    const r = await historyRpc(
      {
        ticks_history: symbol,
        style: "ticks",
        start: Math.floor(req.start),
        end: transport === "public" ? String(Math.floor(req.end)) : Math.floor(req.end),
        count: req.count ?? TICK_PAGE_COUNT,
      },
      signal,
    );
    const err = r.error as { code?: string; message?: string } | undefined;
    if (err) throw historyReplyError(err);
    const history = r.history as { times?: unknown; prices?: unknown } | undefined;
    if (!Array.isArray(history?.times) || !Array.isArray(history?.prices) ||
        history.times.length !== history.prices.length) {
      throw new ProviderError("deriv", "malformed tick history response");
    }
    const pip = r.pip_size == null ? NaN : Number(r.pip_size);
    // ticks_history reports decimal places; active_symbols reports a price
    // increment. Preserve fractional legacy fixtures for compatibility.
    const pipSize = Number.isInteger(pip) && pip >= 0 && pip <= 12 ? Number("1e-" + pip) :
      Number.isFinite(pip) && pip > 0 && pip < 1 ? pip : undefined;
    const ticks = parseDerivTicksHistory(history);
    if (ticks.length !== history.times.length) throw new ProviderError("deriv", "malformed tick history row");
    return { ticks, pipSize, provider: "deriv" };
  }

  return {
    id: "deriv",
    timeframes: ["1m", "2m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "4h", "8h", "1d"],
    fetchTicks,

    canHandle: (id) => toDerivSymbol(id) !== null,

    async listSymbols(): Promise<FeedSymbol[]> {
      const rows = await loadSymbols();
      return rows.map((s) => ({
        // The catalogue is served under TradingView ids (30 Nov 2026):
        // the same pair the relay serves, so a backup failover never
        // renames the instrument. The Deriv underlying (`frxEURUSD`)
        // stays internal — `toDerivSymbol` maps the TV id back to it.
        ticker: toTradingViewSymbolId(`DERIV:${s.symbol}`),
        name: `${s.display} (Deriv)`,
        group: s.category,
        key: instrumentKeyOfSymbol(s.symbol),
        category: s.category,
      }));
    },

    /**
     * TradeX's feed_status reads Deriv's health from its symbol cache
     * (deriv_symbols_cache). Our listSymbols() falls back to the static
     * universe when the socket is blocked, so it would always answer —
     * a health probe must test the live socket instead. A direct
     * active_symbols RPC: ok only when Deriv actually answers.
     */
    async selftest(): Promise<{ ok: boolean; msg: string; live?: boolean }> {
      try {
        const r = await rpc({ active_symbols: "brief" });
        const n = normalizeSymbols(r.active_symbols).length;
        return n > 0 ? { ok: true, msg: `${n} symbols`, live: true } : { ok: false, msg: "no symbols" };
      } catch (err) {
        return { ok: false, msg: (err as Error)?.message ?? "Deriv is not answering from here" };
      }
    },

    async search(query) {
      const q = query.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!q) return [];
      const rows = await loadSymbols();
      const scored: Array<{ s: DerivStatic; score: number }> = [];
      for (const s of rows) {
        const key = instrumentKeyOfSymbol(s.symbol);
        const name = s.display.toUpperCase().replace(/[^A-Z0-9]/g, "");
        let score = -1;
        if (key === q) score = 0;
        else if (key.startsWith(q)) score = 1;
        else if (name.startsWith(q) || name.includes(q)) score = 2;
        else if (key.includes(q)) score = 3;
        if (score >= 0) scored.push({ s, score });
      }
      scored.sort((a, b) => a.score - b.score || a.s.symbol.localeCompare(b.s.symbol));
      return scored.slice(0, 30).map(({ s }): SymbolSearchResult => {
        // TradingView id for the instrument (see listSymbols above);
        // volatility indices have no TV equivalent and keep `DERIV:R_*`.
        const tvId = toTradingViewSymbolId(`DERIV:${s.symbol}`);
        const { exchange, ticker } = parseId(tvId);
        return {
          id: tvId,
          symbol: ticker,
          exchange,
          description: `${s.display} (Deriv)`,
          type: s.category,
          provider: "deriv",
        };
      });
    },

    async resolve(id): Promise<Symbol | null> {
      const sym = toDerivSymbol(id);
      if (!sym) return null;
      const rows = await loadSymbols();
      const found = rows.find((s) => s.symbol === sym) ?? (symbolsCache?.authoritative ? undefined : STATIC_BY_SYMBOL.get(sym));
      if (!found) return null;
      return makeSymbol({
        // Resolved under the TradingView id (see listSymbols above), so
        // the chart, the paper engine and the watchlist all see the same
        // instrument id whichever feed served it.
        id: toTradingViewSymbolId(`DERIV:${sym}`),
        description: `${found.display} (Deriv)`,
        type: found.category,
        tickSize: found.tickSize,
      });
    },

    async getCandles(req: CandleRequest) {
      const symbol = toDerivSymbol(req.symbol);
      const sec = timeframeSeconds(req.timeframe);
      if (!symbol || !sec) return [];
      const want = barsWanted(req);
      const endMs = req.toMs != null ? Math.floor(req.toMs) : undefined;
      const startMs = req.fromMs != null ? Math.floor(req.fromMs) : undefined;
      // A 2,000-bar load is a deep load: it gets the deep budget (23 s),
      // not the 9.5 s budget — daily pages are slow, and a 9.5 s cap can
      // return a partial window that looks exactly like an upstream limit.
      const budgetMs = options.historyBudgetMs ?? (want >= PAGE * 2 ? DEEP_HISTORY_BUDGET_MS : HISTORY_BUDGET_MS);
      const deadline = Date.now() + budgetMs;
      let confirmedClosed = false;
      try {
        const walk = await fetchWindow(symbol, sec, want, endMs, startMs, req.signal, deadline);
        if (walk.rows.length > 0 || endMs != null) return resultOf(walk, req);
      } catch (err) {
        if (err instanceof ProviderError && /MarketIsClosed/i.test(err.message)) confirmedClosed = true;
        if (endMs != null || !(err instanceof ProviderError) || !/MarketIsClosed/i.test(err.message)) throw err;
      }
      // During scheduled and holiday closures, both Deriv transports can
      // withhold "latest" history. Ask for the same instrument at a bounded
      // explicit end, letting adjust_start_time find the last traded bars.
      const backfillEnd = Date.now() - 60_000;
      const walk = await fetchWindow(symbol, sec, want, backfillEnd, startMs, req.signal, deadline);
      // These are frozen pre-closure bars, not live data: record the same
      // notice the subscribe path records so the legend pill (via
      // useMarketClosure) can say so instead of leaving the chart to look live.
      // Only on a confirmed closure — an unrelated first-attempt failure
      // must not claim the market is closed.
      if (confirmedClosed) diagnostics.marketClosed("deriv", req.symbol, "Market closed — last traded bars");
      return resultOf(walk, req);
    },

    lastHistoryWalk: (rows) => rows ? walksByResult.get(rows) ?? null : lastWalk,

    async getStats(id): Promise<QuoteStats | null> {
      const symbol = toDerivSymbol(id);
      if (!symbol) return null;
      try {
        const [tickRes, dailyResult] = await Promise.all([
          rpc({ ticks: symbol }),
          fetchCandles(symbol, 86400, 2, "latest").catch(() => [] as Candle[]),
        ]);
        const tick = tickRes.tick as { quote?: number | string; epoch?: number | string } | undefined;
        const error = tickRes.error as { code?: string; message?: string } | undefined;
        const closed = error?.code === "MarketIsClosed";
        let daily = cleanCandles(dailyResult);
        if (closed) {
          diagnostics.marketClosed("deriv", id, error?.message || "Market closed");
          if (daily.length < 2) {
            daily = cleanCandles(await fetchCandles(symbol, 86400, 2, Math.floor(Date.now() / 1000) - 60).catch(() => [] as Candle[]));
          }
        }
        const snapshot = closed && (!Number.isFinite(Number(tick?.quote)) || Number(tick?.quote) <= 0);
        // A candle close is historical, not a quote. Do not assign it a
        // fabricated tick timestamp or use an unknown previous close.
        if (snapshot && daily.length < 2) return null;
        const last = snapshot ? daily[daily.length - 1]!.close : Number(tick?.quote);
        const epoch = Number(tick?.epoch);
        const asOfMs = !snapshot && Number.isFinite(epoch) && epoch > 0 ? epoch * 1000 : undefined;
        if (!Number.isFinite(last) || last <= 0) return null;
        // With fewer than 2 daily bars there is no previous close:
        // today's open is not a previous close, so prevClose stays
        // undefined instead of borrowing days[0].open. (change keeps
        // the 0 fallback the other providers use until QuoteStats can
        // carry an absent change — see the sweep report.)
        const prevClose = daily.length > 1 ? daily[daily.length - 2]!.close : undefined;
        const change = prevClose != null ? last - prevClose : 0;
        return {
          symbol: `DERIV:${symbol}`,
          last,
          asOfMs,
          ...(snapshot ? { delayed: true } : {}),
          change,
          changePct: prevClose ? (change / prevClose) * 100 : 0,
          open: daily[daily.length - 1]?.open,
          high: daily[daily.length - 1]?.high,
          low: daily[daily.length - 1]?.low,
          prevClose,
          provider: "deriv",
        };
      } catch {
        return null;
      }
    },

    setInterest(ids, emit) {
      emitTick = emit;
      const next = new Map<string, Set<string>>();
      for (const id of ids) {
        const sym = toDerivSymbol(id);
        if (!sym) continue;
        let aliases = next.get(sym);
        if (!aliases) next.set(sym, aliases = new Set());
        aliases.add(id);
      }
      const previous = wanted;
      wanted = next;
      for (const [symbol, aliases] of previous) {
        const remaining = next.get(symbol);
        for (const id of aliases) {
          if (!remaining?.has(id)) diagnostics.clearMarketClosed("deriv", id);
        }
        if (remaining) continue;
        const retry = closedRetries.get(symbol);
        if (retry) clearTimeout(retry);
        closedRetries.delete(symbol);
        const streamId = subscriptions.get(symbol);
        if (!streamId) continue; // Any late acknowledgment is canceled in onmessage.
        subscriptions.delete(symbol);
        forget(streamId);
      }
      if (wanted.size === 0) {
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = null;
        reconnectAttempts = 0;
        // History and discovery may still be using this socket.
        return;
      }
      if (socket?.readyState !== 1) {
        if (reconnectTimer) return;
        void connect().catch((err: unknown) => {
          if (wanted.size === 0 || reconnectTimer) return;
          status("reconnecting", (err as Error).message ?? "Deriv is not answering from here");
          scheduleReconnect();
        });
      } else {
        for (const sym of wanted.keys()) if (!previous.has(sym)) subscribeSymbol(sym);
      }
    },

    dispose() {
      for (const aliases of wanted.values()) {
        for (const id of aliases) diagnostics.clearMarketClosed("deriv", id);
      }
      wanted.clear();
      close();
    },
  };

  /**
   * History walk result: the verified bars plus *why* the walk stopped.
   * A short page is normal across session gaps, weekends, holidays and
   * provider-side limits — it is never, by itself, end of history. The
   * walker keeps asking backwards until the count is met, an empty page
   * proves there is nothing older, the page budget runs out, or an error
   * stops it. Partial rows are always preserved, never thrown away.
   */
  interface HistoryWalk {
    rows: Candle[];
    info?: HistoryWalkInfo;
    stopReason: HistoryStopReason;
    pagesTried: number;
    errorMessage?: string;
  }

  function walkErrorReason(err: unknown): { stopReason: HistoryStopReason; errorMessage: string } {
    // ProviderError already prefixes its message with "deriv: " — strip it
    // so the diagnostic does not repeat the provider name.
    const message = ((err as Error)?.message ?? String(err)).replace(/^deriv:\s*/i, "");
    if (err instanceof ProviderError && err.status === 429) return { stopReason: "ended-rate-limit", errorMessage: message };
    if (/malformed candle/.test(message)) return { stopReason: "ended-malformed-page", errorMessage: message };
    if (/history deadline exceeded/.test(message)) return { stopReason: "ended-deadline", errorMessage: message };
    return { stopReason: "ended-error", errorMessage: message };
  }

  async function fetchWindow(
    symbol: string,
    sec: number,
    want: number,
    endMs?: number,
    startMs?: number,
    signal?: AbortSignal,
    deadline = Date.now() + HISTORY_BUDGET_MS,
  ): Promise<HistoryWalk> {
    const startedAt = Date.now();
    const resumeKey = want >= PAGE * 2 && endMs == null && startMs == null ? sequentialKey(symbol, sec) : null;
    const cached = resumeKey ? resumeHistory.get(resumeKey) : undefined;
    const finish = (walk: HistoryWalk): HistoryWalk => {
      lastWalk = { stopReason: walk.stopReason, pagesTried: walk.pagesTried, errorMessage: walk.errorMessage, budgetMs: deadline - startedAt };
      if (resumeKey) rememberHistory(resumeKey, walk.rows);
      return { ...walk, info: lastWalk };
    };
    want = Math.min(want, DERIV_HISTORY_BAR_LIMIT);
    const rows = new Map<number, Candle>();
    let pagesTried = 0;
    let observedPageSize = 0;
    let end: number | "latest" = endMs != null ? Math.ceil(endMs / 1000) - 1 : "latest";
    for (let i = 0; i < MAX_PAGES && rows.size < want; i++) {
      signal?.throwIfAborted();
      const remaining = Math.min(deadline - Date.now(), HISTORY_BUDGET_MS);
      if (remaining <= 0) {
        if (rows.size) return finish({ rows: cleanCandles([...rows.values()]).slice(-want), stopReason: "ended-deadline", pagesTried });
        throw new ProviderError("deriv", "history deadline exceeded");
      }
      const pageController = new AbortController();
      const timer = setTimeout(() => pageController.abort(), remaining);
      let batch: Candle[];
      try {
        pagesTried++;
        batch = cleanCandles(await fetchCandles(symbol, sec, Math.min(PAGE, want - rows.size), end,
          startMs != null && i === 0 ? Math.floor(startMs / 1000) : undefined,
          combineSignals(signal, pageController.signal)));
      } catch (error) {
        // Caller cancellation is never converted into a successful load.
        signal?.throwIfAborted();
        if (!rows.size) {
          const reason = pageController.signal.aborted
            ? { stopReason: "ended-deadline" as const, errorMessage: "history deadline exceeded" }
            : walkErrorReason(error);
          lastWalk = { ...reason, pagesTried, budgetMs: deadline - startedAt };
          if (pageController.signal.aborted) throw new ProviderError("deriv", "history deadline exceeded");
          throw error;
        }
        // Preserve only real, already received bars; the composite exposes
        // any count shortfall. An older page must not erase usable history.
        const reason = pageController.signal.aborted ? { stopReason: "ended-deadline" as const, errorMessage: "history deadline exceeded" } : walkErrorReason(error);
        return finish({ rows: cleanCandles([...rows.values()]).slice(-want), ...reason, pagesTried });
      } finally { clearTimeout(timer); pageController.abort(); }
      const bounded = batch.filter(bar => (end === "latest" || bar.time <= end)
        && (startMs == null || bar.time * 1000 >= startMs));
      if (!bounded.length) {
        // A nonempty response that never reaches the requested older end
        // is not evidence that the requested history was exhausted.
        const requestedEnd = end;
        const wrongEnd = requestedEnd !== "latest" && batch.length > 0 && batch.every(bar => bar.time > requestedEnd);
        return finish({ rows: cleanCandles([...rows.values()]).slice(-want), stopReason: wrongEnd ? "ended-error" : "ended-empty-page",
          ...(wrongEnd ? { errorMessage: "Deriv did not return candles before the requested cursor" } : {}), pagesTried });
      }
      let added = 0;
      for (const bar of bounded) if (!rows.has(bar.time)) { rows.set(bar.time, bar); added++; }
      if (!added) {
        return finish({ rows: cleanCandles([...rows.values()]).slice(-want), stopReason: "ended-empty-page", pagesTried });
      }
      let oldest = bounded[0]!.time;
      if (i === 0 && cached && Date.now() - cached.at < RESUME_TTL_MS && cached.bars[cached.bars.length - 1]!.time <= bounded[bounded.length - 1]!.time && cached.bars.some(bar => rows.has(bar.time))) {
        for (const bar of cached.bars) if (bar.time < oldest) rows.set(bar.time, { ...bar });
        oldest = Math.min(oldest, cached.bars[0]!.time);
      }
      observedPageSize = Math.max(observedPageSize, bounded.length);
      if (startMs != null && oldest * 1000 <= startMs) {
        return finish({ rows: cleanCandles([...rows.values()]).slice(-want), stopReason: rows.size >= want ? "completed" : "ended-empty-page", pagesTried });
      }
      // Short pages are normal across session gaps or provider-side limits.
      // Continue only backwards, with a strictly decreasing exclusive cursor.
      end = oldest - 1;
      if (want >= PAGE * 2 && startMs == null && rows.size < want && (observedPageSize >= PAGE || i >= 1) &&
          (sequentialHistoryUntil.get(sequentialKey(symbol, sec)) ?? 0) <= Date.now()) {
        // A successful recent page anchors older disjoint windows. Unlike
        // count-only guesses, explicit bounds prevent weekend adjustment
        // from shifting a window into its neighbour. Never jump across a
        // failed window or let a late result replace newer bars. The window
        // width stays a full page: a short anchor page (e.g. 260 bars) must
        // never set a 260-wide window.
        const older = await fetchOlderWindows(symbol, sec, want, end, rows, signal, deadline, MAX_PAGES - i - 1, Math.min(PAGE, observedPageSize), () => { pagesTried++; });
        return finish({
          rows: cleanCandles([...rows.values()]).slice(-want),
          stopReason: rows.size >= want ? "completed" : older.stopReason,
          errorMessage: older.errorMessage,
          pagesTried,
        });
      }
    }
    return finish({
      rows: cleanCandles([...rows.values()]).slice(-want),
      // Every early exit above returns explicitly; reaching here means the
      // page budget (MAX_PAGES) ran out before the count was met.
      stopReason: rows.size >= want ? "completed" : "ended-budget",
      pagesTried,
    });
  }

  /** Recover from an ignored/empty exact window with the documented count +
   * end request. Re-anchor at the oldest accepted candle, not the speculative
   * parallel cursor. Only verified older timestamps enter the map. A provider
   * that still returns newer data stops honestly; no gaps are manufactured. */
  async function fetchOlderByCursor(
    symbol: string, sec: number, want: number, rows: Map<number, Candle>,
    signal: AbortSignal | undefined, deadline: number, pagesLeft: number,
    countPage: () => void,
  ): Promise<{ stopReason: HistoryStopReason; errorMessage?: string }> {
    preferSequential(symbol, sec);
    let cursor = Infinity;
    for (const time of rows.keys()) cursor = Math.min(cursor, time - 1);
    while (rows.size < want && pagesLeft > 0 && cursor > 0 && Number.isFinite(cursor)) {
      signal?.throwIfAborted();
      const remaining = Math.min(deadline - Date.now(), HISTORY_BUDGET_MS);
      if (remaining <= 0) return { stopReason: "ended-deadline" };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), remaining);
      let batch: Candle[];
      try {
        pagesLeft--;
        countPage();
        batch = cleanCandles(await fetchCandles(symbol, sec, Math.min(PAGE, want - rows.size), cursor, undefined, combineSignals(signal, controller.signal)));
      } catch (error) {
        signal?.throwIfAborted();
        return controller.signal.aborted ? { stopReason: "ended-deadline" } : walkErrorReason(error);
      } finally { clearTimeout(timer); controller.abort(); }
      signal?.throwIfAborted();
      const valid = batch.filter(bar => bar.time <= cursor && !rows.has(bar.time));
      if (!valid.length) return batch.length
        ? { stopReason: "ended-error", errorMessage: "Deriv did not return candles before the requested cursor" }
        : { stopReason: "ended-empty-page" };
      for (const bar of valid) rows.set(bar.time, bar);
      cursor = valid[0]!.time - 1;
    }
    return { stopReason: rows.size >= want ? "completed" : pagesLeft <= 0 ? "ended-budget" : "ended-empty-page" };
  }

  async function fetchOlderWindows(
    symbol: string,
    sec: number,
    want: number,
    cursor: number,
    rows: Map<number, Candle>,
    signal: AbortSignal | undefined,
    deadline: number,
    pagesLeft: number,
    width: number,
    countPage: () => void,
  ): Promise<{ stopReason: HistoryStopReason; errorMessage?: string }> {
    while (pagesLeft > 0 && rows.size < want && cursor > 0) {
      signal?.throwIfAborted();
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { stopReason: "ended-deadline" };
      const windows = [];
      const n = Math.min(HISTORY_PARALLELISM, pagesLeft, Math.max(1, Math.ceil((want - rows.size) / width)));
      for (let i = 0; i < n && cursor > 0; i++) {
        const end = cursor;
        const start = Math.max(0, end - width * sec + 1);
        windows.push({ start, end });
        cursor = start - 1;
      }
      pagesLeft -= windows.length;
      const controller = new AbortController();
      // The finally below aborts the controller as cleanup, so the
      // deadline flag must be captured here — checking
      // `controller.signal.aborted` later would always read true.
      let batchTimedOut = false;
      const timer = setTimeout(() => { batchTimedOut = true; controller.abort(); }, remaining);
      let results: PromiseSettledResult<Candle[]>[];
      try {
        const batchSignal = combineSignals(signal, controller.signal);
        results = await Promise.allSettled(windows.map(({ start, end }) => {
          countPage();
          return fetchCandles(symbol, sec, PAGE, end, start, batchSignal, true);
        }));
      } finally { clearTimeout(timer); controller.abort(); }
      signal?.throwIfAborted();
      // Commit newest-to-oldest regardless of response order. Failed windows
      // stop the backfill; no non-contiguous older page is stitched past them.
      for (let i = 0; i < results.length && rows.size < want; i++) {
        let result = results[i]!;
        const window = windows[i]!;
        if (result.status === "rejected") {
          // The batch controller aborting is the walk's deadline, not a
          // provider error — unless the caller cancelled first.
          if (batchTimedOut && !signal?.aborted) return { stopReason: "ended-deadline" };
          const reason = walkErrorReason(result.reason);
          if (pagesLeft <= 0 || deadline <= Date.now() || !/connection lost|connection replaced|request timed out|not connected|WebSocket initialization failed/i.test(reason.errorMessage)) return reason;
          pagesLeft--;
          countPage();
          const retry = new AbortController();
          const retryTimer = setTimeout(() => retry.abort(), Math.max(0, deadline - Date.now()));
          try {
            result = { status: "fulfilled", value: await fetchCandles(symbol, sec, PAGE, window.end, window.start, combineSignals(signal, retry.signal), true) };
          } catch (error) {
            signal?.throwIfAborted();
            return retry.signal.aborted ? { stopReason: "ended-deadline" } : walkErrorReason(error);
          } finally { clearTimeout(retryTimer); retry.abort(); }
        }
        const valid = cleanCandles(result.value).filter(bar => bar.time >= window.start && bar.time <= window.end);
        // Do not jump past a failed or empty explicit window. Discard its
        // speculative older siblings and retry with a strictly older cursor.
        // Closed sessions can legitimately have no bars in the exact range;
        // count-based history can cross that closure without assuming a gap.
        if (!valid.length) {
          const limited = results.slice(i + 1).find(r => r.status === "rejected" && walkErrorReason(r.reason).stopReason === "ended-rate-limit");
          if (limited?.status === "rejected") return walkErrorReason(limited.reason);
          return fetchOlderByCursor(symbol, sec, want, rows, signal, deadline, pagesLeft, countPage);
        }
        for (const bar of valid) if (!rows.has(bar.time)) rows.set(bar.time, bar);
      }
    }
    if (rows.size >= want) return { stopReason: "completed" };
    return { stopReason: pagesLeft <= 0 ? "ended-budget" : "ended-empty-page" };
  }
}

/** `frxEURUSD` → `EURUSD`, `cryBTCUSD` → `BTCUSD`, `R_100` → `R_100`. */
export function instrumentKeyOfSymbol(symbol: string): string {
  const m = /^(?:FRX|CRY)([A-Z]{6,})$/.exec(symbol.toUpperCase());
  return m ? m[1]! : symbol.toUpperCase();
}
