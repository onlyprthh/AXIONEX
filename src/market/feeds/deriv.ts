import type { CandleRequest, HistoryStopReason, HistoryWalkInfo } from "../../adapter/types.ts";
import type { Candle, Symbol } from "../../services/schemas.ts";
import {
  barsWanted,
  cleanCandles,
  makeSymbol,
  parseId,
  timeframeSeconds,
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
import {
  TICK_PAGE_COUNT,
  type DerivTick,
  type DerivTickPage,
  type TickHistoryRequest,
} from "../tickVolume.ts";

export type { DerivTick, DerivTickPage, TickHistoryRequest };

/**
 * Deriv, straight from the browser — the primary feed.
 *
 * Adapted from TradeX `hub/server.py` (Deriv section, AGPL-3.0-only; see
 * `NOTICE.md`): `active_symbols` for the symbol list, `ticks_history`
 * candles for history, `ticks` subscribe for live quotes. The socket is the
 * public one (`wss://ws.derivws.com/websockets/v3`, app id from
 * `VITE_DERIV_APP_ID` / `NEXT_PUBLIC_DERIV_APP_ID`, default 1089) — it lives
 * in the browser, never in a serverless function.
 *
 * Ids are `DERIV:<underlying>` (e.g. `DERIV:frxEURUSD`), and the provider
 * also serves the app's `FX:EURUSD` / bare `EURUSD` ids, so the instrument
 * stays the same when the source switches. Deriv returns no volume — it
 * stays missing (never 0).
 *
 * Behaviour kept from the workstation feed: 20 s ping, 2500 ms
 * auto-reconnect, `forget_all` on switch/unmount, and a MarketIsClosed
 * fallback that asks for history at a bounded end time.
 */

const WS_URL = "wss://ws.derivws.com/websockets/v3";
const PUBLIC_WS_URL = "wss://api.derivws.com/trading/v1/options/ws/public";
const PING_MS = 20_000;
const RECONNECT_MS = 2_500;
const CLOSED_RETRY_MS = 60_000;
const OPEN_TIMEOUT_MS = 8_000;
const RPC_TIMEOUT_MS = 12_000;
/** Deriv answers at most this many candles per `ticks_history` reply. */
const PAGE = 1000;
/**
 * Limit work per history load, not an upstream entitlement or retention
 * claim. 48 pages × 1,000 = 32,000 base bars per load: deep custom
 * intervals need more base bars than native chart intervals, and a 2,000-bar
 * daily load needs room to walk past short pages instead of stopping at the
 * first one. Bounded exact-window batches run on the existing multiplexed
 * socket (3 concurrent RPCs); there is no separate history pool — see the
 * pool decision in `docs/market-data-limits.md`.
 */
const MAX_PAGES = 48;
const HISTORY_PARALLELISM = 3;
const HISTORY_BUDGET_MS = 9_500;
const DEEP_HISTORY_BUDGET_MS = 23_000;
/**
 * How many base bars one history load can ever return: 48 pages × 1,000.
 * A custom interval built from finer bars (e.g. 67m from 1m) needs
 * (limit + 1) × 67 base bars for a 5,000-bar window — 335,067 — so it can
 * only ever reach a fraction of it through this cap. Callers that aggregate
 * from Deriv use this to say so honestly instead of presenting the short
 * window as the full depth.
 */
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
    const price = Number(prices[i]);
    const time = Number(times[i]);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(time) || time <= 0) continue;
    ticks.push({ time: Math.floor(time), price });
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

interface ActiveSymbolRow {
  symbol?: string;
  display_name?: string;
  underlying_symbol?: string;
  underlying_symbol_name?: string;
  market?: string;
  exchange_is_open?: boolean;
  pip_size?: number;
}

export interface DerivOptions {
  webSocketImpl?: typeof WebSocket;
  appId?: string;
  /** New unauthenticated endpoint; keep legacy default until live verification. */
  transport?: "legacy" | "public";
  /**
   * Override the per-load history time budget (ms) — a test knob so the
   * deadline path can be exercised without waiting out the real 9.5 s /
   * 23 s budgets. Production callers omit it.
   */
  historyBudgetMs?: number;
}

export function createDerivProvider(options: DerivOptions = {}): MarketProvider {
  const SocketImpl = options.webSocketImpl ?? globalThis.WebSocket;
  const appId = options.appId ?? derivAppId();
  const historyBudgetOverride = options.historyBudgetMs;
  /** Outcome of the most recent history walk, for `lastHistoryWalk`. */
  let lastWalk: HistoryWalkInfo | null = null;
  // Pages the parallel older-window pass sent; fetchWindow adds them to its
  // own count. Reset at the start of every fetchOlderWindows call.
  // (Declared here, not beside fetchWindow: the walker functions sit after
  // the provider's `return`, so a `let` there would never execute.)
  let olderPagesTried = 0;
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const transport = options.transport ?? (env?.VITE_DERIV_TRANSPORT === "public" ? "public" : "legacy");
  const wsUrl = transport === "public" ? PUBLIC_WS_URL : `${WS_URL}?app_id=${encodeURIComponent(appId)}`;

  let socket: WebSocket | null = null;
  let openPromise: Promise<void> | null = null;
  let reqId = 0;
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  const subscriptions = new Map<number, string>();
  const closedRetries = new Map<string, ReturnType<typeof setTimeout>>();
  let wanted = new Map<string, string>(); // app id -> deriv symbol
  let emitTick: ((tick: LiveTick) => void) | null = null;
  let symbolsCache: { at: number; rows: DerivStatic[] } | null = null;
  let symbolsPromise: Promise<DerivStatic[]> | null = null;
  let everConnected = false;

  const status = (state: Parameters<typeof feedStatus.report>[1], msg: string) => feedStatus.report("deriv", state, msg);

  const clearPing = () => {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
  };

  const clearSubscriptions = () => {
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
        status("online", "streaming");
        pingTimer = setInterval(() => {
          if (socket === ws && ws.readyState === 1) {
            try { ws.send(JSON.stringify({ ping: 1 })); } catch { /* socket going away */ }
          }
        }, PING_MS);
        // Re-subscribe after a reconnect, like TradeX's stream loops.
        for (const sym of new Set(wanted.values())) {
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
        const rid = m.req_id as number | undefined;
        if (rid != null && pending.has(rid)) {
          const p = pending.get(rid)!;
          pending.delete(rid);
          clearTimeout(p.timer);
          p.resolve(m);
          return;
        }
        const upstream = rid == null ? undefined : subscriptions.get(rid);
        if (rid != null && upstream) {
          subscriptions.delete(rid);
          const error = m.error as { code?: string; message?: string } | undefined;
          if (error?.code === "MarketIsClosed") {
            const aliases = [...wanted].filter(([, symbol]) => symbol === upstream).map(([id]) => id);
            for (const id of aliases) diagnostics.marketClosed("deriv", id, error.message || "Market closed");
            if (aliases.length) {
              closedRetries.set(upstream, setTimeout(() => {
                closedRetries.delete(upstream);
                if (socket === ws && [...wanted.values()].includes(upstream)) subscribeSymbol(upstream);
              }, CLOSED_RETRY_MS));
            }
          }
        }
        if (m.msg_type === "tick") {
          const tick = m.tick as { quote?: number | string; epoch?: number; symbol?: string } | undefined;
          if (!tick || tick.quote == null || tick.epoch == null || !tick.symbol) return;
          const quote = Number(tick.quote);
          const epoch = Number(tick.epoch);
          if (!Number.isFinite(quote) || quote <= 0 || !Number.isFinite(epoch) || epoch <= 0) return;
          for (const [id, underlying] of wanted) {
            if (underlying !== tick.symbol) continue;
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
          if (reconnectTimer) clearTimeout(reconnectTimer);
          reconnectTimer = setTimeout(() => {
            void connect().catch(() => {
              // connect() reports the failure; the next attempt is scheduled
              // by the close handler of the failed socket.
            });
          }, RECONNECT_MS);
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

  function subscribeSymbol(symbol: string): void {
    const id = ++reqId;
    try {
      send({ ticks: symbol, subscribe: 1, req_id: id });
      subscriptions.set(id, symbol);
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
      const pip = Number(row.pip_size);
      return [{ symbol, display, category, tickSize: Number.isFinite(pip) && pip > 0 ? pip : STATIC_BY_SYMBOL.get(symbol)?.tickSize ?? 0.00001 }];
    });
  }

  async function loadSymbols(): Promise<DerivStatic[]> {
    if (symbolsCache && Date.now() - symbolsCache.at < SYMBOLS_TTL_MS) return symbolsCache.rows;
    if (symbolsPromise) return symbolsPromise;
    symbolsPromise = (async () => {
      try {
        const r = await rpc({ active_symbols: "brief" });
        const mapped = normalizeSymbols(r.active_symbols);
        if (mapped.length > 0) {
          symbolsCache = { at: Date.now(), rows: mapped };
          status("online", `${mapped.length} symbols`);
          return mapped;
        }
      } catch {
        // Unreachable from here (the VM blocks Deriv): the static universe
        // still answers search/resolve so the dialog stays functional.
      } finally {
        symbolsPromise = null;
      }
      // Cache the static fallback too (same TTL): without this, every
      // search re-pays the connect-failure latency before falling back,
      // so a search can time out even though the fallback is ready.
      // The TTL refresh re-tries active_symbols, so a recovered Deriv
      // replaces the static list within the hour.
      symbolsCache = { at: Date.now(), rows: staticSymbols() };
      return symbolsCache.rows;
    })();
    return symbolsPromise;
  }

/**
 * A `ticks_history` error as a typed `ProviderError`: rate-limit replies
 * carry status 429 so the composite cools Deriv for 60 s and can fail over
 * instead of silently returning a partial window. Anything else keeps no
 * status, exactly as before.
 */
function historyReplyError(error: { code?: string; message?: string }): ProviderError {
  const message = error.code ? `${error.code}: ${error.message ?? ""}`.trim() : (error.message ?? "ticks_history failed");
  return new ProviderError("deriv", message, /rate.?limit|too many requests/i.test(message) ? 429 : undefined);
}

/** Number(null) and Number("") are zero, not real market observations. */
function historyNumber(value: unknown): number {
  return typeof value === "number" || (typeof value === "string" && value.trim() !== "") ? Number(value) : NaN;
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
      end: end ?? "latest",
      // Exact windows (explicit start/end) must not shift: omit
      // adjust_start_time so a weekend/holiday window comes back empty
      // instead of silently sliding into its neighbour.
      ...(exactWindow ? {} : { adjust_start_time: 1 }),
    };
    if (start != null) req.start = start;
    const r = await rpc(req, signal);
    const err = r.error as { code?: string; message?: string } | undefined;
    if (err) throw historyReplyError(err);
    if (!Array.isArray(r.candles)) throw new ProviderError("deriv", "malformed candle response");
    const rows = r.candles as DerivCandleRow[];
    return rows.map((c) => {
      const time = historyNumber(c?.epoch);
      const open = historyNumber(c?.open);
      const high = historyNumber(c?.high);
      const low = historyNumber(c?.low);
      const close = historyNumber(c?.close);
      if (
        !Number.isSafeInteger(time) || time <= 0 ||
        ![open, high, low, close].every((v) => Number.isFinite(v) && v > 0) ||
        high < Math.max(open, close) || low > Math.min(open, close)
      ) {
        // Reject the page rather than creating a hidden hole or a
        // zero-price candle. The walker keeps already verified newer pages
        // and records the stop reason; the composite reports it honestly.
        throw new ProviderError("deriv", "malformed candle row");
      }
      return { time, open, high, low, close, volume: undefined };
    });
  }

  const close = () => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    clearPing();
    clearSubscriptions();
    const ws = socket;
    socket = null;
    openPromise = null;
    failPending(new ProviderError("deriv", "closed"));
    if (ws) {
      try {
        ws.send(JSON.stringify({ forget_all: ["ticks"] }));
      } catch { /* already closed */ }
      try { ws.close(); } catch { /* already closed */ }
    }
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
    const r = await rpc(
      {
        ticks_history: symbol,
        style: "ticks",
        start: Math.floor(req.start),
        end: Math.floor(req.end),
        count: req.count ?? TICK_PAGE_COUNT,
      },
      signal,
    );
    const err = r.error as { code?: string; message?: string } | undefined;
    if (err) throw new ProviderError("deriv", err.code ? `${err.code}: ${err.message ?? ""}`.trim() : (err.message ?? "ticks_history failed"));
    const pip = Number(r.pip_size);
    return {
      ticks: parseDerivTicksHistory(r.history),
      pipSize: Number.isFinite(pip) && pip > 0 ? pip : undefined,
    };
  }

  return {
    id: "deriv",
    timeframes: ["1m", "5m", "15m", "30m", "1h", "4h", "1d"],
    fetchTicks,

    canHandle: (id) => toDerivSymbol(id) !== null,

    async listSymbols(): Promise<FeedSymbol[]> {
      const rows = await loadSymbols();
      return rows.map((s) => ({
        ticker: `DERIV:${s.symbol}`,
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
      return scored.slice(0, 30).map(({ s }): SymbolSearchResult => ({
        id: `DERIV:${s.symbol}`,
        symbol: s.symbol,
        exchange: "DERIV",
        description: `${s.display} (Deriv)`,
        type: s.category,
        provider: "deriv",
      }));
    },

    async resolve(id): Promise<Symbol | null> {
      const sym = toDerivSymbol(id);
      if (!sym) return null;
      const rows = await loadSymbols();
      const found = rows.find((s) => s.symbol === sym) ?? STATIC_BY_SYMBOL.get(sym);
      if (!found) return null;
      return makeSymbol({
        id: `DERIV:${sym}`,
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
      const budgetMs = historyBudgetOverride ?? (want >= PAGE * 2 ? DEEP_HISTORY_BUDGET_MS : HISTORY_BUDGET_MS);
      const deadline = Date.now() + budgetMs;
      let confirmedClosed = false;
      try {
        const walk = await fetchWindow(symbol, sec, want, endMs, startMs, req.signal, deadline);
        if (walk.rows.length > 0 || endMs != null) return windowCandles(walk.rows, req);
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
      // notice the subscribe path records so WorkspaceHealth /
      // useMarketClosure can say so instead of leaving the chart to look live.
      // Only on a confirmed closure — an unrelated first-attempt failure
      // must not claim the market is closed.
      if (confirmedClosed) diagnostics.marketClosed("deriv", req.symbol, "Market closed — last traded bars");
      return windowCandles(walk.rows, req);
    },

    lastHistoryWalk: () => lastWalk,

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
        const prevClose = daily.length > 1 ? daily[daily.length - 2]!.close : daily[0]?.open;
        const change = prevClose != null ? last - prevClose : 0;
        return {
          symbol: `DERIV:${symbol}`,
          last,
          change,
          changePct: prevClose ? (change / prevClose) * 100 : 0,
          open: daily[daily.length - 1]?.open,
          high: daily[daily.length - 1]?.high,
          low: daily[daily.length - 1]?.low,
          prevClose,
          provider: "deriv",
          asOfMs,
          ...(snapshot ? { delayed: true } : {}),
        };
      } catch {
        return null;
      }
    },

    setInterest(ids, emit) {
      emitTick = emit;
      const next = new Map<string, string>();
      for (const id of ids) {
        const sym = toDerivSymbol(id);
        if (sym) next.set(id, sym);
      }
      const previous = new Set(wanted.values());
      for (const id of wanted.keys()) {
        if (!next.has(id)) diagnostics.clearMarketClosed("deriv", id);
      }
      const desired = new Set(next.values());
      const added = [...desired].filter((sym) => !previous.has(sym));
      const removed = [...previous].filter((sym) => !desired.has(sym));
      wanted = next;
      if (wanted.size === 0) {
        if (previous.size > 0) close();
        // Phase 6 issue 2: no symbols in interest is a subscription state,
        // not a connectivity state — do not report Disconnected here.
        // Its connectivity stays as the health runner last probed it.
        return;
      }
      if (!socket || socket.readyState !== 1) {
        void connect().then(() => {
          // connect() re-subscribes `wanted`; nothing more to do here.
        }).catch((err: unknown) => {
          if (wanted.size === 0) return;
          status("reconnecting", (err as Error).message ?? "Deriv is not answering from here");
          if (reconnectTimer) clearTimeout(reconnectTimer);
          reconnectTimer = setTimeout(() => void connect().catch(() => undefined), RECONNECT_MS);
        });
      } else {
        // forget_all cancels retained subscriptions too. Re-establish every
        // desired upstream subscription when removing an underlying symbol.
        if (removed.length > 0) {
          clearSubscriptions();
          try { send({ forget_all: ["ticks"] }); } catch { /* reconnecting */ }
        }
        for (const sym of removed.length > 0 ? desired : added) subscribeSymbol(sym);
      }
    },

    dispose() {
      for (const id of wanted.keys()) diagnostics.clearMarketClosed("deriv", id);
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
    const finish = (walk: HistoryWalk): HistoryWalk => {
      lastWalk = { stopReason: walk.stopReason, pagesTried: walk.pagesTried, errorMessage: walk.errorMessage, budgetMs: deadline - startedAt };
      return walk;
    };
    want = Math.min(want, DERIV_HISTORY_BAR_LIMIT);
    const rows = new Map<number, Candle>();
    let pagesTried = 0;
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
        const reason = walkErrorReason(error);
        return finish({ rows: cleanCandles([...rows.values()]).slice(-want), ...reason, pagesTried });
      } finally { clearTimeout(timer); pageController.abort(); }
      const bounded = batch.filter(bar => (end === "latest" || bar.time <= end)
        && (startMs == null || bar.time * 1000 >= startMs));
      if (!bounded.length) {
        return finish({ rows: cleanCandles([...rows.values()]).slice(-want), stopReason: "ended-empty-page", pagesTried });
      }
      let added = 0;
      for (const bar of bounded) if (!rows.has(bar.time)) { rows.set(bar.time, bar); added++; }
      if (!added) {
        return finish({ rows: cleanCandles([...rows.values()]).slice(-want), stopReason: "ended-empty-page", pagesTried });
      }
      const oldest = bounded[0]!.time;
      if (startMs != null && oldest * 1000 <= startMs) {
        return finish({ rows: cleanCandles([...rows.values()]).slice(-want), stopReason: rows.size >= want ? "completed" : "ended-empty-page", pagesTried });
      }
      // Short pages are normal across session gaps or provider-side limits.
      // Continue only backwards, with a strictly decreasing exclusive cursor.
      end = oldest - 1;
      if (want >= PAGE * 2 && startMs == null && rows.size < want) {
        // A successful recent page anchors older disjoint windows. Unlike
        // count-only guesses, explicit bounds prevent weekend adjustment
        // from shifting a window into its neighbour. Never jump across a
        // failed window or let a late result replace newer bars. The window
        // width stays a full page: a short anchor page (e.g. 260 bars) must
        // never set a 260-wide window.
        const older = await fetchOlderWindows(symbol, sec, want, end, rows, signal, deadline, MAX_PAGES - i - 1, PAGE);
        return finish({
          rows: cleanCandles([...rows.values()]).slice(-want),
          stopReason: rows.size >= want ? "completed" : older.stopReason,
          errorMessage: older.errorMessage,
          pagesTried: pagesTried + olderPagesTried,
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
  ): Promise<{ stopReason: HistoryStopReason; errorMessage?: string }> {
    olderPagesTried = 0;
    let emptyWindows = 0;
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
          olderPagesTried++;
          return fetchCandles(symbol, sec, PAGE, end, start, batchSignal, true);
        }));
      } finally { clearTimeout(timer); controller.abort(); }
      signal?.throwIfAborted();
      // Commit newest-to-oldest regardless of response order. Failed windows
      // stop the backfill; no non-contiguous older page is stitched past them.
      for (let i = 0; i < results.length; i++) {
        const result = results[i]!;
        if (result.status === "rejected") {
          // The batch controller aborting is the walk's deadline, not a
          // provider error — unless the caller cancelled first.
          if (batchTimedOut && !signal?.aborted) return { stopReason: "ended-deadline" };
          return walkErrorReason(result.reason);
        }
        const window = windows[i]!;
        const valid = cleanCandles(result.value).filter(bar => bar.time >= window.start && bar.time <= window.end);
        // An upstream response outside its explicit bounds is not proof of
        // an empty session. Stop instead of skipping a potentially valid gap.
        if (!valid.length && result.value.length) {
          return { stopReason: "ended-error", errorMessage: "Deriv returned bars outside the requested window" };
        }
        emptyWindows = valid.length ? 0 : emptyWindows + 1;
        if (emptyWindows >= 4) return { stopReason: "ended-empty-page" };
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
