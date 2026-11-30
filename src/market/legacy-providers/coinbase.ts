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
import {
  type MarketProvider,
  ProviderError,
  type QuoteStats,
  type SymbolSearchResult,
} from "../types.ts";
import { isAbortError } from "../abort.ts";
import { createRecentTradesPoll } from "../feeds/recentTradesPoll.ts";
import { createTradeStream } from "../feeds/tradeStream.ts";
import type { FeedSymbol } from "../feeds/manifest.ts";
import { resampleBars } from "../feeds/bars.ts";

/**
 * Coinbase Exchange public candles, straight from the browser.
 *
 * Ported from TradeX `hub/feeds/coinbase.py` (AGPL-3.0-only; see
 * `NOTICE.md`): USD pairs, no account, no key. Native candles M1/M5/M15/H1/
 * D1; M30 is built from M15 and H4 from H1. Recent trades use the
 * public product ticker's last-trade price and event timestamp. Ids are `COINBASE:BTC-USD`.
 */

const REST = "https://api.exchange.coinbase.com/products/";
const NATIVE: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "1d": 86400 };
const BUILT: Record<string, string> = { "30m": "15m", "4h": "1h" };

const COINS: Array<[string, string]> = [
  ["BTC", "Bitcoin"], ["ETH", "Ethereum"], ["SOL", "Solana"], ["XRP", "XRP"],
  ["DOGE", "Dogecoin"], ["ADA", "Cardano"], ["LINK", "Chainlink"], ["LTC", "Litecoin"],
  ["AVAX", "Avalanche"], ["PAXG", "Gold token PAXG (not gold spot)"],
];

/** `COINBASE:BTC-USD` / `COINBASE:BTCUSD` → `BTC-USD`, or null. */
export function toCoinbaseProduct(id: string): string | null {
  const { exchange, ticker } = parseId(id);
  if (exchange !== "COINBASE" || !ticker) return null;
  const m = /^([A-Z]+)-?(USD|USDT|EUR|GBP)$/.exec(ticker);
  if (!m) return null;
  const quote = m[2] === "USDT" ? "USD" : m[2];
  return `${m[1]}-${quote}`;
}

export interface CoinbaseOptions {
  fetchImpl?: typeof fetch;
  webSocketImpl?: typeof WebSocket;
}

export function createCoinbaseProvider(options: CoinbaseOptions = {}): MarketProvider {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(url, { signal });
    } catch (err) {
      // An abort must stay an AbortError: wrapped in a ProviderError the
      // composite would read it as a provider failure and fail over to
      // the next feed instead of stopping the load.
      if (isAbortError(err)) throw err;
      throw new ProviderError("coinbase", `network error (${(err as Error).message})`);
    }
    if (!res.ok) throw new ProviderError("coinbase", `HTTP ${res.status}`, res.status);
    const d = (await res.json()) as T & { message?: string };
    if (typeof d === "object" && d !== null && "message" in d && typeof (d as { message?: unknown }).message === "string") {
      throw new ProviderError("coinbase", (d as { message: string }).message);
    }
    return d;
  }

  const iso = (t: number): string => new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

  /** Newest-first rows `[time, low, high, open, close, volume]`, oldest first out. */
  async function nativeCandles(prod: string, tf: string, want: number, toS?: number, signal?: AbortSignal): Promise<Candle[]> {
    const g = NATIVE[tf]!;
    let end = (toS ?? Math.floor(Date.now() / 1000)) + g;
    const out: Array<[number, number, number, number, number, number]> = [];
    for (let i = 0; i < 40 && out.length < want; i++) {
      // Stop between pages: no further page is ever requested after an abort.
      signal?.throwIfAborted();
      const start = end - 300 * g;
      const rows = await getJson<Array<[number, number, number, number, number, number]>>(
        `${REST}${prod}/candles?granularity=${g}&start=${iso(start)}&end=${iso(end)}`,
        signal,
      );
      if (!Array.isArray(rows) || rows.length === 0) break;
      out.push(...rows);
      end = Math.floor(rows[rows.length - 1]![0]) - g;
    }
    const dedup = [...new Map(out.map((r) => [Math.floor(r[0]), r])).values()].sort((a, b) => a[0] - b[0]);
    const filtered = toS != null ? dedup.filter((r) => r[0] <= toS) : dedup;
    return filtered.slice(-want).map((r) => ({
      time: Math.floor(r[0]),
      open: Number(r[3]),
      high: Number(r[2]),
      low: Number(r[1]),
      close: Number(r[4]),
      volume: Number(r[5]),
    }));
  }

  async function history(prod: string, tf: string, limit: number, toMs?: number, signal?: AbortSignal): Promise<Candle[]> {
    const want = Math.min(limit, 5000);
    const toS = toMs != null ? Math.floor(toMs / 1000) : undefined;
    if (BUILT[tf]) {
      const base = BUILT[tf]!;
      const k = timeframeSeconds(tf) / timeframeSeconds(base);
      return resampleBars(await nativeCandles(prod, base, want * k + k, toS, signal), tf).slice(-want);
    }
    if (!NATIVE[tf]) return [];
    return nativeCandles(prod, tf, want, toS, signal);
  }

  const recentTrades = createRecentTradesPoll("coinbase", toCoinbaseProduct, async (product, signal) => {
    const trade = await getJson<{ price?: string; time?: string }>(`${REST}${product}/ticker`, signal);
    return { price: Number(trade.price), timestamp: Date.parse(trade.time ?? "") };
  });

  const stream = createTradeStream({
    provider: "coinbase", url: "wss://ws-feed.exchange.coinbase.com",
    map: toCoinbaseProduct,
    subscribe: products => ({ type: "subscribe", product_ids: products, channels: ["ticker", "heartbeat"] }),
    decode: message => {
      const m = message as { type?: string; product_id?: string; price?: string; time?: string };
      return m.type === "ticker" && m.product_id ? [{ product: m.product_id, price: Number(m.price), timestamp: Date.parse(m.time ?? "") }] : [];
    },
    fallback: recentTrades, socket: options.webSocketImpl ?? (options.fetchImpl ? undefined : globalThis.WebSocket),
  });

  return {
    id: "coinbase",
    timeframes: ["1m", "5m", "15m", "1h", "1d"],

    canHandle: (id) => toCoinbaseProduct(id) !== null,

    listSymbols(): Promise<FeedSymbol[]> {
      return Promise.resolve(
        COINS.map(([c, n]): FeedSymbol => ({
          ticker: `COINBASE:${c}-USD`,
          name: `${n} / US Dollar (Coinbase)`,
          group: "crypto",
          key: `${c}USD`,
          category: "crypto",
        })),
      );
    },

    /**
     * TradeX's coinbase selftest: 3 M1 candles for CB_BTC-USD. Our
     * listSymbols() is a hardcoded coin list, so it cannot probe health —
     * only a real candle fetch can.
     */
    async selftest(): Promise<{ ok: boolean; msg: string }> {
      try {
        const rows = await history("BTC-USD", "1m", 3);
        return rows.length > 0
          ? { ok: true, msg: `${rows.length} candles, last close ${rows[rows.length - 1]!.close}` }
          : { ok: false, msg: "no candles" };
      } catch (err) {
        return { ok: false, msg: (err as Error)?.message ?? "Coinbase is not answering from here" };
      }
    },

    search(query) {
      const q = query.trim().toUpperCase().replace(/^COINBASE:/, "").replace(/[^A-Z0-9]/g, "");
      if (!q) return Promise.resolve([]);
      const scored: Array<{ c: string; n: string; score: number }> = [];
      for (const [c, n] of COINS) {
        let score = -1;
        if (c === q) score = 0;
        else if (c.startsWith(q)) score = 1;
        else if (n.toUpperCase().includes(q)) score = 2;
        else if (`${c}USD`.includes(q)) score = 3;
        if (score >= 0) scored.push({ c, n, score });
      }
      scored.sort((a, b) => a.score - b.score || a.c.localeCompare(b.c));
      return Promise.resolve(
        scored.slice(0, 30).map(({ c, n }): SymbolSearchResult => ({
          id: `COINBASE:${c}-USD`,
          symbol: `${c}-USD`,
          exchange: "COINBASE",
          description: `${n} / US Dollar (Coinbase)`,
          type: "crypto",
          currency: "USD",
          provider: "coinbase",
        })),
      );
    },

    resolve(id): Promise<Symbol | null> {
      const prod = toCoinbaseProduct(id);
      if (!prod) return Promise.resolve(null);
      const base = prod.split("-")[0]!;
      const coin = COINS.find(([c]) => c === base);
      if (!coin) return Promise.resolve(null);
      return Promise.resolve(
        makeSymbol({
          id: `COINBASE:${prod}`,
          description: `${coin[1]} / US Dollar (Coinbase)`,
          type: "crypto",
          tickSize: 0.01,
        }),
      );
    },

    async getCandles(req: CandleRequest) {
      const prod = toCoinbaseProduct(req.symbol);
      const sec = timeframeSeconds(req.timeframe);
      if (!prod || !sec) return [];
      const rows = await history(prod, req.timeframe, barsWanted(req), req.toMs != null ? Math.floor(req.toMs) : undefined, req.signal);
      return windowCandles(cleanCandles(rows), req);
    },

    async getStats(id): Promise<QuoteStats | null> {
      const prod = toCoinbaseProduct(id);
      if (!prod) return null;
      try {
        const [ticker, stats] = await Promise.all([
          getJson<{ price: string }>(`${REST}${prod}/ticker`),
          getJson<{ open: string; high: string; low: string; volume: string }>(`${REST}${prod}/stats`),
        ]);
        const last = Number(ticker.price);
        if (!Number.isFinite(last)) return null;
        const open = Number(stats.open);
        return {
          symbol: `COINBASE:${prod}`,
          last,
          change: Number.isFinite(open) ? last - open : 0,
          changePct: Number.isFinite(open) && open > 0 ? ((last - open) / open) * 100 : 0,
          open: Number.isFinite(open) ? open : undefined,
          high: Number(stats.high),
          low: Number(stats.low),
          prevClose: Number.isFinite(open) ? open : undefined,
          volume: Number(stats.volume),
          provider: "coinbase",
        };
      } catch {
        return null;
      }
    },

    ...stream,
  };
}
