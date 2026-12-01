import type { CandleRequest } from "../../adapter/types.ts";
import type { Candle, Symbol } from "../../services/schemas.ts";
import { barsWanted, cleanCandles, makeSymbol, parseId, tickFromPricescale, timeframeSeconds, windowCandles } from "../symbols.ts";
import {
  type LiveTick,
  type MarketProvider,
  ProviderError,
  type QuoteStats,
  type SymbolSearchResult,
} from "../types.ts";
import { STANDARD_TIMEFRAMES } from "../timeframes.ts";

const TV_TIMEFRAMES = STANDARD_TIMEFRAMES.filter((tf) => tf !== "2m" && tf !== "10m");
import { bridgeGet, bridgeUrl, nativeTvBridge, nativeTvHeaders } from "../providers/http.ts";

/**
 * TradingView's own feed via the unofficial Mathieu2301/TradingView-API
 * library, run by the market bridge (it needs a websocket `Origin` header a
 * browser can't set). Handles any `EXCHANGE:TICKER` id.
 *
 * Opt-in and at your own risk: it is not an official API, it can break when
 * TradingView changes its protocol, and using it may conflict with
 * TradingView's terms. Anonymous access gets limited intraday history.
 */

interface TvSearchResult {
  id: string;
  exchange: string;
  symbol: string;
  description: string;
  type: string;
  currency?: string;
  country?: string;
}

interface TvSymbolInfo {
  pro_name?: string;
  full_name?: string;
  description?: string;
  type?: string;
  pricescale?: number;
  minmov?: number;
}

interface TvQuote {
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

/** Live quotes arrive as SSE; reopen the stream at most this often when interest changes. */
const RESUBSCRIBE_DEBOUNCE_MS = 250;

export interface TradingViewOptions {
  fetchImpl?: typeof fetch;
  eventSourceImpl?: typeof EventSource;
}

export function createTradingViewProvider(options: TradingViewOptions = {}): MarketProvider {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const SourceImpl = options.eventSourceImpl ?? globalThis.EventSource;

  let source: EventSource | null = null;
  let nativeController: AbortController | null = null;
  let streaming = "";
  let pending: ReturnType<typeof setTimeout> | null = null;
  let emitTick: ((tick: LiveTick) => void) | null = null;

  const handleQuote = (raw: string, ids: string[]) => {
    try {
      const q = JSON.parse(raw) as TvQuote & { symbol?: string };
      if (!q.symbol || !ids.includes(q.symbol)) return;
      const lp = q.lp;
      const quoted = (v: number | undefined) => (v != null && Number.isFinite(v) && v > 0 ? v : undefined);
      const bookBid = quoted(q.bid);
      const bookAsk = quoted(q.ask);
      const hasBook = bookBid != null && bookAsk != null && bookAsk >= bookBid;
      const bid = hasBook ? bookBid : lp;
      const ask = hasBook ? bookAsk : lp;
      if (bid == null || ask == null || !Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) return;
      const rawTime = Number(q.lp_time);
      if (!Number.isFinite(rawTime) || rawTime <= 0) return;
      emitTick?.({ symbol: q.symbol, bid, ask, timestamp: rawTime > 1e12 ? rawTime : rawTime * 1000, priceBasis: hasBook ? "bid-ask" : "last" });
    } catch { /* Ignore malformed upstream messages. */ }
  };

  // Native EventSource cannot attach the owner bearer token. Fetch SSE only
  // on our same-origin Vercel route; the external bridge keeps EventSource.
  async function streamNative(ids: string[], key: string, controller: AbortController) {
    const signal = controller.signal;
    let failures = 0;
    while (!signal.aborted) {
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        const headers = nativeTvHeaders();
        // Keep interest across auth renewal, but never open an anonymous
        // request against the owner-only bridge.
        if (!headers.Authorization) throw new Error("Owner session required");
        const response = await doFetch(bridgeUrl("tv/stream") + "?symbols=" + encodeURIComponent(key), {
          headers: { ...headers, Accept: "text/event-stream" }, signal, cache: "no-store", redirect: "error",
        });
        if (!response.ok || !response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
          await response.body?.cancel().catch(() => undefined);
          throw new Error("Streaming bridge unavailable");
        }
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          if (buffer.length > 1_000_000) throw new Error("Oversized stream frame");
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            if (signal.aborted) break;
            const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
            if (data) { handleQuote(data, ids); failures = 0; }
          }
        }
      } catch { failures = Math.min(failures + 1, 5); }
      finally { await reader?.cancel().catch(() => undefined); reader?.releaseLock(); }
      if (signal.aborted) break;
      await new Promise<void>(resolve => {
        const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
        const timer = setTimeout(finish, Math.min(30000, 1000 * 2 ** failures));
        signal.addEventListener("abort", finish, { once: true });
        if (signal.aborted) finish();
      });
    }
  }

  const reopen = (ids: string[]) => {
    const key = [...new Set(ids)].sort().join(",");
    if (key === streaming && (source || nativeController)) return;
    source?.close();
    source = null;
    nativeController?.abort();
    nativeController = null;
    streaming = key;
    if (!key) return;
    if (nativeTvBridge()) {
      const controller = new AbortController();
      nativeController = controller;
      void streamNative(ids, key, controller);
      return;
    }
    if (!SourceImpl) return;
    const es = new SourceImpl(bridgeUrl("tv/stream") + "?symbols=" + encodeURIComponent(key));
    source = es;
    es.onmessage = (event: MessageEvent) => {
      if (source === es) handleQuote(String(event.data), ids);
    };
  };

  return {
    id: "tradingview",
    // The resolutions an anonymous session serves: our standard list less 2m
    // and 10m, which (like "7m") it answers with `custom_resolution`, so
    // those are built from 1m / 5m bars.
    timeframes: TV_TIMEFRAMES,

    canHandle: (id) => {
      const { exchange, ticker } = parseId(id);
      return !!exchange && !!ticker && exchange !== "YAHOO";
    },

    async selftest() {
      const id = "FX:EURUSD";
      try {
        const quotes = await bridgeGet<Record<string, TvQuote>>("tradingview", "tv/quotes", { symbols: id }, doFetch, AbortSignal.timeout(8000));
        const q = quotes[id];
        if (!q || typeof q.lp !== "number" || !Number.isFinite(q.lp) || q.lp <= 0) {
          return { ok: false, msg: "bridge responded without the requested usable quote" };
        }
        return { ok: true, msg: "bridge reachable; last price available (not proof of live ticks)" };
      } catch (err) {
        return { ok: false, msg: (err as Error).message || "TradingView bridge unreachable" };
      }
    },

    async search(query, type, signal) {
      const q = query.trim();
      if (!q) return [];
      const rows = await bridgeGet<TvSearchResult[]>("tradingview", "tv/search", { q, type }, doFetch, signal);
      return rows.map(
        (r): SymbolSearchResult => ({
          id: r.id || `${r.exchange}:${r.symbol}`,
          symbol: r.symbol,
          exchange: r.exchange,
          description: r.description,
          type: r.type,
          currency: r.currency,
          country: r.country,
          provider: "tradingview",
        }),
      );
    },

    async resolve(id): Promise<Symbol | null> {
      const info = await bridgeGet<TvSymbolInfo>("tradingview", "tv/symbol", { symbol: id }, doFetch);
      return makeSymbol({
        // Keep the id the user asked for so routing and URLs stay stable.
        id,
        description: info.description,
        type: info.type,
        tickSize: tickFromPricescale(info.pricescale, info.minmov),
      });
    },

    async getCandles(req: CandleRequest): Promise<Candle[]> {
      if (!timeframeSeconds(req.timeframe)) return [];
      const params: Record<string, string | number | undefined> = {
        symbol: req.symbol,
        timeframe: req.timeframe,
      };
      if (req.fromMs != null) params.from = Math.floor(req.fromMs / 1000);
      else params.count = Math.min(barsWanted(req), 20_000);
      // `to` is the newest bar time the server returns (inclusive); toMs is exclusive.
      if (req.toMs != null) params.to = Math.floor(req.toMs / 1000) - 1;
      let rows: Candle[];
      try {
        rows = await bridgeGet<Candle[]>("tradingview", "tv/candles", params, doFetch, req.signal);
      } catch (err) {
        // No bars in a scroll-back window is an empty answer, not a failure.
        if (err instanceof ProviderError && err.status === 404 && req.toMs != null) return [];
        throw err;
      }
      return windowCandles(cleanCandles(rows), req);
    },

    async getStats(id): Promise<QuoteStats | null> {
      const quotes = await bridgeGet<Record<string, TvQuote>>("tradingview", "tv/quotes", { symbols: id }, doFetch);
      const q = quotes[id];
      if (!q || q.lp == null || !Number.isFinite(q.lp)) return null;
      return {
        symbol: id,
        last: q.lp,
        // No `?? 0`: an omitted ch/chp is an unknown change, rendered "—".
        change: q.ch,
        changePct: q.chp,
        open: q.open_price,
        high: q.high_price,
        low: q.low_price,
        prevClose: q.prev_close_price,
        volume: q.volume,
        provider: "tradingview",
        delayed: true,
      };
    },

    setInterest(ids, emit) {
      emitTick = emit;
      if (pending) clearTimeout(pending);
      pending = setTimeout(() => {
        pending = null;
        reopen(ids);
      }, RESUBSCRIBE_DEBOUNCE_MS);
    },

    dispose() {
      if (pending) clearTimeout(pending);
      pending = null;
      source?.close();
      source = null;
      nativeController?.abort();
      nativeController = null;
      streaming = "";
    },
  };
}
