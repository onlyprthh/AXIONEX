import type { CandleRequest } from "../../adapter/types.ts";
import type { Candle, Symbol } from "../../services/schemas.ts";
import {
  barsWanted,
  cleanCandles,
  makeSymbol,
  parseId,
  timeframeSeconds,
  windowCandles,
} from "../symbols.ts";
import { baseTimeframe } from "../timeframes.ts";
import {
  type LiveTick,
  type MarketProvider,
  ProviderError,
  type QuoteStats,
  type SymbolSearchResult,
} from "../types.ts";
import { isAbortError } from "../abort.ts";
import { feedStatus } from "./status.ts";
import type { FeedSymbol } from "./manifest.ts";
import { resampleBars } from "./bars.ts";
import { DERIV_STATIC, instrumentKeyOfSymbol } from "./deriv.ts";

/**
 * Biquote, straight from the browser — the Deriv FAILOVER for FX, metals
 * and crypto. Never the primary: Deriv is tried first for every symbol,
 * and the composite only reaches this provider when Deriv throws or
 * answers empty.
 *
 * Provenance (read before trusting a price): every quote comes from a
 * single MT5 broker CFD feed ("MetaTrader 5 (Broker 1)") for the FX /
 * metals / crypto instruments served here — NOT exchange data, NOT
 * licensed exchange data, NOT tradable here. Biquote as a service
 * aggregates third-party sources (broker feeds, crypto/derivatives
 * venues, public dealer rates — Terms of Use, "What the data is"), so
 * other Biquote instruments may come from other sources; only the
 * served universe is pinned to the MT5 feed. Prices are indicative:
 * they may be delayed, interrupted, incomplete or wrong (Terms of Use),
 * and use may also be subject to the original sources' terms. OHLC
 * history is partly bootstrapped from Yahoo Finance (Biquote's own
 * docs say so). Free use is allowed by Biquote's Terms of Use
 * (https://biquote.io/terms.html): display and caching in your own
 * product are fine; reselling/redistributing the raw feed, or presenting
 * it as exchange-licensed data, is not. No key, no signup, no SLA.
 * 15,000 req/min per IP; the SignalR stream is unmetered. CORS is open.
 *
 * REST: `GET /api/{SYMBOL}` for quotes, `GET /api/{SYMBOL}/ohlc` for
 * candles. Bars are mid-price; `volume` is always 0 for FX, so it maps to
 * undefined (N/A), never 0 — `tickVolume` is the only volume-like field
 * and the Candle type has nowhere to put it. History is a rolling window,
 * not an archive (newest 300 M1, 288 M5, 192 M15/M30, 168 H1, 180 H4,
 * 500 D1) — deep scrollback returns fewer bars; that is reported
 * honestly, never padded or fabricated. The still-open bar (`isOpen`) is
 * kept, like Deriv/Kraken keep theirs: the chart updates it with live
 * ticks. Native intervals are 1m 5m 15m 30m 1h 4h 1d; anything else is
 * built by resampling finer bars, never by substituting the nearest
 * interval.
 *
 * Live: SignalR hub `https://biquote.io/hubs/tick` (`Subscribe`,
 * `ReceiveTick`). `@microsoft/signalr` is loaded with a dynamic import
 * inside the hub factory, so it ships as a lazy chunk and never lands in
 * the first-load bundle. The hub negotiates its transport (WebSockets,
 * then SSE, then long polling) — forcing WebSockets would break on
 * networks whose proxy blocks the upgrade. When the hub cannot start,
 * a batched REST poll (`/api/latest`, every 5 s) takes over and the feed
 * reports "cached", never "online": online means live hub ticks only.
 * A closed market returns its last price with `marketState: "closed"`;
 * that is rendered as "market closed — last price", never as live.
 * `timestamp` (ISO 8601 UTC) is the only clock parsed — never the MT5
 * `time` string, which `new Date()` cannot parse reliably.
 *
 * The symbol universe is Deriv's FX/metals/crypto list (the failover
 * role is Deriv's universe): every FX pair and metal in it was quoting
 * on `GET /api/active` on 27 Nov 2026, while 13 of Deriv's 20 crypto
 * pairs were not — those still map here, and a 404 from Biquote fails
 * over cleanly to the next provider instead of returning junk. Nothing
 * here builds pickers on `/api/active`: only ~280 of ~1,700 catalogue
 * instruments quote at any moment.
 */

const REST = "https://biquote.io/api";
const HUB_URL = "https://biquote.io/hubs/tick";

/** Native intervals, exactly as the OHLC endpoint lists them. */
const NATIVE_TFS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;
/** Newest bars kept per interval — a rolling window, not an archive. */
/** Live the server returns window + 1 when over-asked (the prepended open
 *  bar): M1 301, M5 289, M15 193, H1 169 for limit=500 on 27 Nov 2026. The
 *  caps below are the documented windows; one bar may go unfetched on a
 *  maximally deep request — never padded, never fabricated. */
const ROLLING_WINDOW: Record<string, number> = {
  "1m": 300,
  "5m": 288,
  "15m": 192,
  "30m": 192,
  "1h": 168,
  "4h": 180,
  "1d": 500,
};
/** REST poll cadence while the hub is down; a 429 backs off instead. */
const POLL_MS = 5_000;
/** A quote older than this is stale, never live (also the `allowStale=false` line). */
const STALE_AFTER_S = 300;

export interface BiquoteTick {
  symbol: string;
  bid: number;
  ask: number;
  mid?: number;
  last?: number;
  volume?: number;
  timestamp: string;
  /** MT5 native clock — never parsed, `timestamp` is the clock. */
  time?: string;
  source?: string;
  high?: number;
  low?: number;
  dayDiffPercent?: number;
  description?: string;
  marketState?: string;
  stale?: boolean;
  quoteAgeSeconds?: number;
  lastQuoteAt?: string;
}

export interface BiquoteBar {
  openTime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Always 0 for FX — mapped to undefined (N/A), never 0. */
  volume: number;
  tickVolume?: number;
  isOpen?: boolean;
}

interface BiquoteStatic {
  pair: string;
  display: string;
  category: "forex" | "commodity" | "crypto";
  tickSize: number;
}

/** Deriv's FX/metals/crypto universe, without its volatility indices. */
const STATIC: BiquoteStatic[] = DERIV_STATIC.flatMap((s): BiquoteStatic[] =>
  s.category === "index"
    ? []
    : [{ pair: instrumentKeyOfSymbol(s.symbol), display: s.display, category: s.category, tickSize: s.tickSize }],
);

const STATIC_BY_PAIR = new Map(STATIC.map((s) => [s.pair, s]));

/**
 * An app id as a bare Biquote symbol, or null when Biquote does not offer
 * it. `BIQUOTE:EURUSD` is direct; `FX:EURUSD`, `DERIV:frxEURUSD` and bare
 * `EURUSD` map to the same pair, so the instrument survives a source
 * switch. Crypto is 6 letters too (`BTCUSD`), and it is in the static
 * set like every other pair — no frx/cry prefix exists on this feed.
 */
export function toBiquoteSymbol(id: string): string | null {
  const { exchange, ticker } = parseId(id);
  let pair: string | null = null;
  if (exchange === "BIQUOTE") {
    pair = ticker;
  } else if (exchange === "DERIV") {
    const m = /^(?:FRX|CRY)([A-Z]{6,})$/.exec(ticker);
    pair = m ? m[1]! : null;
  } else if (exchange === "FX" || exchange === "CRYPTO" || exchange === "") {
    pair = /^[A-Z]{6}$/.test(ticker) ? ticker : null;
  }
  return pair && STATIC_BY_PAIR.has(pair) ? pair : null;
}

/** Minimal surface of a SignalR HubConnection used here. */
export interface BiquoteHub {
  start(): Promise<void>;
  stop(): Promise<void>;
  invoke(method: string, ...args: unknown[]): Promise<unknown>;
  on(method: string, handler: (tick: BiquoteTick) => void): void;
  onreconnected?(handler: () => void): void;
  onclose?(handler: (error?: Error) => void): void;
}

/** The real hub, built lazily so SignalR stays out of the first-load bundle. */
async function defaultHubFactory(): Promise<BiquoteHub> {
  const signalR = await import("@microsoft/signalr");
  const connection = new signalR.HubConnectionBuilder()
    // withCredentials: false is load-bearing: SignalR defaults to
    // credentials "include", and Biquote's CORS preflight answers
    // without Access-Control-Allow-Credentials, so the browser blocks
    // negotiation ("...must be 'true' when the request's credentials
    // mode is 'include'"). The feed needs no auth or cookies at all —
    // a plain fetch POST negotiates fine from the same browser.
    .withUrl(HUB_URL, { withCredentials: false })
    .withAutomaticReconnect()
    .build();
  return connection as unknown as BiquoteHub;
}

export interface BiquoteOptions {
  fetchImpl?: typeof fetch;
  /** Test seam: a fake hub instead of the lazy SignalR one. */
  hubFactory?: () => Promise<BiquoteHub>;
  /** REST poll cadence while the hub is down (test seam; default 5 s). */
  pollMs?: number;
}

export function createBiquoteProvider(options: BiquoteOptions = {}): MarketProvider {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const pollMs = options.pollMs ?? POLL_MS;
  /** Until when a 429 told us to back off (Retry-After, seconds). */
  let retryAfterUntil = 0;

  async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
    if (Date.now() < retryAfterUntil) {
      throw new ProviderError("biquote", "rate limited — backing off", 429);
    }
    let res: Response;
    try {
      res = await doFetch(url, { signal });
    } catch (err) {
      // An abort must stay an AbortError: wrapped in a ProviderError the
      // composite would read it as a provider failure and fail over to
      // the next feed instead of stopping the load.
      if (isAbortError(err)) throw err;
      throw new ProviderError("biquote", `network error (${(err as Error).message})`);
    }
    if (res.status === 429) {
      // Honour Retry-After; the composite also cools a 429 provider down
      // for a minute, so one burst cannot stall every chart load.
      const after = Number(res.headers.get("Retry-After"));
      const waitS = Number.isFinite(after) && after > 0 ? after : 60;
      retryAfterUntil = Date.now() + waitS * 1000;
      throw new ProviderError("biquote", `rate limited — retry after ${waitS}s`, 429);
    }
    // Unknown symbol, or one that has not quoted in over 7 days — NOT
    // what a closed market returns (that is 200 + marketState "closed").
    if (res.status === 404) throw new ProviderError("biquote", "unknown symbol, or no quote in 7 days", 404);
    if (!res.ok) throw new ProviderError("biquote", `HTTP ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  /** Bid/ask/mid + timestamp out of a quote/tick, or null when unusable. */
  function parseQuote(t: BiquoteTick): { bid: number; ask: number; mid: number; timestampMs: number } | null {
    const bid = Number(t.bid);
    const ask = Number(t.ask);
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) return null;
    const mid = Number(t.mid);
    const timestampMs = Date.parse(t.timestamp);
    if (!Number.isFinite(timestampMs) || timestampMs <= 0) return null;
    return { bid, ask, mid: Number.isFinite(mid) && mid > 0 ? mid : (bid + ask) / 2, timestampMs };
  }

  /**
   * Fresh enough to present as live. Hub ticks carry no marketState /
   * stale / quoteAgeSeconds — only the REST quote does — so the ISO
   * timestamp's age is the guard there. A closed or stale quote is never
   * live, whatever its price.
   */
  function isFreshTick(t: BiquoteTick): boolean {
    if (t.marketState === "closed" || t.stale === true) return false;
    if (t.quoteAgeSeconds != null && t.quoteAgeSeconds > STALE_AFTER_S) return false;
    const ms = Date.parse(t.timestamp);
    return Number.isFinite(ms) && Date.now() - ms <= STALE_AFTER_S * 1000;
  }

  async function fetchOhlc(
    pair: string,
    tf: string,
    want: number,
    fromMs?: number,
    toMs?: number,
    signal?: AbortSignal,
  ): Promise<Candle[]> {
    // The rolling window caps what exists: ask for no more than it holds.
    // A deep request returns fewer bars — never padded, never fabricated.
    const limit = Math.min(Math.max(1, want), ROLLING_WINDOW[tf] ?? 100);
    const q = new URLSearchParams({ interval: tf, limit: String(limit) });
    if (fromMs != null) q.set("from", new Date(fromMs).toISOString());
    if (toMs != null) q.set("to", new Date(toMs).toISOString());
    const d = await getJson<{ bars?: BiquoteBar[] }>(`${REST}/${pair}/ohlc?${q}`, signal);
    const rows = Array.isArray(d.bars) ? d.bars : [];
    // Bars are mid-price, newest first. `volume` is always 0 for FX, so
    // it maps to undefined (N/A) — the Candle type has no tickVolume
    // field, so that count is dropped, not invented as volume.
    return rows.map((b) => ({
      time: Math.floor(Date.parse(b.openTime) / 1000),
      open: Number(b.open),
      high: Number(b.high),
      low: Number(b.low),
      close: Number(b.close),
      volume: undefined,
    }));
  }

  // ── live stream (SignalR hub, REST poll while it is down) ───────
  let wanted = new Map<string, string>(); // app id -> biquote pair
  let emitTick: ((tick: LiveTick) => void) | null = null;
  let hub: BiquoteHub | null = null;
  let hubStarting: Promise<void> | null = null;
  let hubLive = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let pollFails = 0;
  const lastEmitted = new Map<string, { timestamp: number; mid: number }>();

  const status = (state: Parameters<typeof feedStatus.report>[1], msg: string) => feedStatus.report("biquote", state, msg);

  const stopPoll = () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  };

  const resubscribe = async () => {
    if (!hub || wanted.size === 0) return;
    try {
      // Server-side extras for dropped pairs are filtered locally in
      // onTick, so re-subscribing the whole current set is enough.
      await hub.invoke("Subscribe", [...new Set(wanted.values())]);
    } catch {
      // SignalR reconnects on its own; the next reconnect re-subscribes.
    }
  };

  const onHubDown = (msg: string) => {
    hub = null;
    hubLive = false;
    if (wanted.size === 0) return;
    status("reconnecting", msg);
    startPoll();
  };

  const startHub = () => {
    if (hubLive || hubStarting) return;
    status("connecting", "connecting");
    const factory = options.hubFactory ?? defaultHubFactory;
    hubStarting = (async () => {
      const next = await factory();
      next.on("ReceiveTick", onTick);
      // SignalR does not re-subscribe after a reconnect — do it here.
      next.onreconnected?.(() => {
        hubLive = true;
        stopPoll();
        void resubscribe();
      });
      next.onclose?.(() => onHubDown("connection closed"));
      await next.start();
      hub = next;
      hubLive = true;
      hubStarting = null;
      stopPoll();
      await resubscribe();
    })();
    void hubStarting.catch((err: unknown) => {
      hubStarting = null;
      hub = null;
      hubLive = false;
      onHubDown((err as Error)?.message ?? "hub unavailable");
    });
  };

  const emitFresh = (tick: BiquoteTick): boolean => {
    if (typeof tick?.symbol !== "string") return false;
    const pair = tick.symbol.toUpperCase();
    const parsed = parseQuote(tick);
    if (!parsed || !isFreshTick(tick)) return false;
    const prev = lastEmitted.get(pair);
    if (prev && prev.timestamp === parsed.timestampMs && prev.mid === parsed.mid) return false;
    lastEmitted.set(pair, { timestamp: parsed.timestampMs, mid: parsed.mid });
    let emitted = false;
    for (const [id, p] of wanted) {
      if (p !== pair) continue;
      emitTick?.({ symbol: id, bid: parsed.bid, ask: parsed.ask, timestamp: parsed.timestampMs, priceBasis: "bid-ask" });
      emitted = true;
    }
    return emitted;
  };

  const onTick = (tick: BiquoteTick) => {
    // Online only on live hub ticks: this is the one place the feed
    // claims "online". A stale or closed quote is dropped, never live.
    if (emitFresh(tick)) feedStatus.tick("biquote", "streaming");
  };

  const pollOnce = async () => {
    if (wanted.size === 0 || hubLive) return;
    const pairs = [...new Set(wanted.values())];
    const q = pairs.map((p) => `symbols=${encodeURIComponent(p)}`).join("&");
    let ticks: BiquoteTick[];
    try {
      // /api/latest answers a map keyed by symbol ({ EURUSD: {...} }),
      // not an array — accept both shapes, never trust the docs' silence.
      const d = await getJson<BiquoteTick[] | Record<string, BiquoteTick>>(`${REST}/latest?${q}`);
      ticks = Array.isArray(d) ? d : Object.values(d ?? {});
      if (ticks.length === 0) throw new ProviderError("biquote", "unexpected latest response");
    } catch (err) {
      pollFails++;
      if (pollFails >= 3) status("reconnecting", (err as Error)?.message ?? "not answering — retrying");
      // The hub does not retry a failed start on its own: give it
      // another chance every ~30 s of polling while it stays down.
      if (pollFails % 6 === 0) startHub();
      return;
    }
    let ok = 0;
    let closed = false;
    for (const tick of ticks) {
      if (tick?.marketState === "closed" || tick?.stale === true) closed = true;
      if (emitFresh(tick)) ok++;
    }
    if (ok > 0) {
      pollFails = 0;
      // REST-poll-only is "cached", never "online": there is no live
      // stream behind these ticks, exactly like Yahoo / TradingView.
      status("cached", "serving via REST poll — no live stream");
    } else if (closed) {
      // Market closed — last price: say so, never present it as live.
      status("cached", "market closed — last price");
    }
  };

  const startPoll = () => {
    if (pollTimer) return;
    pollFails = 0;
    pollTimer = setInterval(() => void pollOnce(), pollMs);
    void pollOnce();
  };

  return {
    id: "biquote",
    timeframes: NATIVE_TFS,

    canHandle: (id) => toBiquoteSymbol(id) !== null,

    listSymbols(): Promise<FeedSymbol[]> {
      return Promise.resolve(
        STATIC.map((s): FeedSymbol => ({
          ticker: `BIQUOTE:${s.pair}`,
          name: `${s.display} (Biquote)`,
          group: s.category,
          key: s.pair,
          category: s.category,
        })),
      );
    },

    /**
     * A single quote fetch: ok only when Biquote actually answers with a
     * usable bid/ask. This is a liveness probe, not a stats fetch:
     * allowStale=false makes a closed/stale market answer 404 instead of
     * a last price, so a Friday-night quote can never read healthy.
     * The health runner reports Cached (not Online) for a passing
     * REST probe — only live hub ticks claim Online (onTick).
     */
    async selftest(): Promise<{ ok: boolean; msg: string }> {
      try {
        const tick = await getJson<BiquoteTick>(`${REST}/EURUSD?allowStale=false`);
        const parsed = parseQuote(tick);
        if (!parsed) return { ok: false, msg: "no usable quote" };
        if (tick.marketState === "closed" || tick.stale === true) {
          return { ok: false, msg: "market closed — last price" };
        }
        if (tick.quoteAgeSeconds != null && tick.quoteAgeSeconds > STALE_AFTER_S) {
          return { ok: false, msg: "stale quote" };
        }
        const state = tick.marketState ?? (tick.stale ? "stale" : "open");
        return { ok: true, msg: `EURUSD ${parsed.mid} (${state})` };
      } catch (err) {
        return { ok: false, msg: (err as Error)?.message ?? "Biquote is not answering from here" };
      }
    },

    search(query) {
      const q = query.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!q) return Promise.resolve([]);
      const scored: Array<{ s: BiquoteStatic; score: number }> = [];
      for (const s of STATIC) {
        const name = s.display.toUpperCase().replace(/[^A-Z0-9]/g, "");
        let score = -1;
        if (s.pair === q) score = 0;
        else if (s.pair.startsWith(q)) score = 1;
        else if (name.includes(q)) score = 2;
        if (score >= 0) scored.push({ s, score });
      }
      scored.sort((a, b) => a.score - b.score || a.s.pair.localeCompare(b.s.pair));
      return Promise.resolve(
        scored.slice(0, 30).map(({ s }): SymbolSearchResult => ({
          id: `BIQUOTE:${s.pair}`,
          symbol: s.pair,
          exchange: "BIQUOTE",
          description: `${s.display} (Biquote)`,
          type: s.category,
          provider: "biquote",
        })),
      );
    },

    resolve(id): Promise<Symbol | null> {
      const pair = toBiquoteSymbol(id);
      if (!pair) return Promise.resolve(null);
      const found = STATIC_BY_PAIR.get(pair);
      if (!found) return Promise.resolve(null);
      return Promise.resolve(
        makeSymbol({
          id: `BIQUOTE:${pair}`,
          description: `${found.display} (Biquote)`,
          type: found.category,
          tickSize: found.tickSize,
        }),
      );
    },

    async getCandles(req: CandleRequest) {
      const pair = toBiquoteSymbol(req.symbol);
      const sec = timeframeSeconds(req.timeframe);
      if (!pair || !sec) return [];
      const want = barsWanted(req);
      const base = baseTimeframe(req.timeframe, NATIVE_TFS);
      if (!base) return [];
      const fromMs = req.fromMs != null ? Math.floor(req.fromMs) : undefined;
      const toMs = req.toMs != null ? Math.floor(req.toMs) : undefined;
      if (base === req.timeframe) {
        const rows = await fetchOhlc(pair, base, want, fromMs, toMs, req.signal);
        return windowCandles(cleanCandles(rows), req);
      }
      // Built intervals: fetch the finer native bars and resample them —
      // never substitute the nearest interval (a 45m chart is 45m bars).
      const factor = Math.ceil(sec / timeframeSeconds(base));
      const rows = await fetchOhlc(pair, base, want * factor + factor, fromMs, toMs, req.signal);
      return windowCandles(resampleBars(cleanCandles(rows), req.timeframe), req);
    },

    async getStats(id): Promise<QuoteStats | null> {
      const pair = toBiquoteSymbol(id);
      if (!pair) return null;
      try {
        // No allowStale=false here: stats want the last price even when
        // the market is closed; liveness is a tick concern, not a stats
        // one. `last` is always 0 for FX, so the mid is the single price.
        const [tick, daily] = await Promise.all([
          getJson<BiquoteTick>(`${REST}/${pair}`),
          fetchOhlc(pair, "1d", 2).catch(() => [] as Candle[]),
        ]);
        const parsed = parseQuote(tick);
        if (!parsed) return null;
        // fetchOhlc returns newest-first; prevClose is the close of the
        // bar before the newest, so sort oldest-first first (Deriv's
        // history already arrives that way — ours does not).
        const days = cleanCandles(daily);
        const prevClose = days.length > 1 ? days[days.length - 2]!.close : days[0]?.open;
        const change = prevClose != null ? parsed.mid - prevClose : 0;
        const dayHigh = Number(tick.high);
        const dayLow = Number(tick.low);
        return {
          symbol: `BIQUOTE:${pair}`,
          last: parsed.mid,
          asOfMs: parsed.timestampMs,
          delayed: !hubLive,
          change,
          changePct: prevClose ? (change / prevClose) * 100 : 0,
          open: days[days.length - 1]?.open,
          high: Number.isFinite(dayHigh) ? dayHigh : days[days.length - 1]?.high,
          low: Number.isFinite(dayLow) ? dayLow : days[days.length - 1]?.low,
          prevClose,
          volume: undefined,
          provider: "biquote",
        };
      } catch {
        return null;
      }
    },

    setInterest(ids, emit) {
      emitTick = emit;
      const next = new Map<string, string>();
      for (const id of ids) {
        const pair = toBiquoteSymbol(id);
        if (pair) next.set(id, pair);
      }
      wanted = next;
      if (wanted.size === 0) {
        stopPoll();
        const h = hub;
        hub = null;
        hubLive = false;
        hubStarting = null;
        if (h) void h.stop().catch(() => undefined);
        // Phase 6 issue 2: no symbols in interest is a subscription
        // state, not a connectivity state — do not report Disconnected.
        return;
      }
      if (hubLive) {
        void resubscribe();
        return;
      }
      startHub();
    },

    dispose() {
      wanted.clear();
      stopPoll();
      const h = hub;
      hub = null;
      hubLive = false;
      hubStarting = null;
      if (h) void h.stop().catch(() => undefined);
    },
  };
}
