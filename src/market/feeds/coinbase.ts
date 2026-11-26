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

/**
 * Coinbase Exchange public candles, straight from the browser.
 *
 * Ported from TradeX `hub/feeds/coinbase.py` (AGPL-3.0-only; see
 * `NOTICE.md`): USD pairs, no account, no key. Native candles M1/M5/M15/H1/
 * D1; M30 is built from M15 and H4 from H1. REST-only, so live ticks come
 * from TradeX's `poll_stream` pattern: the newest M1 candle, polled every
 * 2 s. Ids are `COINBASE:BTC-USD`.
 */

const REST = "https://api.exchange.coinbase.com/products/";
const NATIVE: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "1d": 86400 };
const BUILT: Record<string, string> = { "30m": "15m", "4h": "1h" };
const POLL_MS = 2_000;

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

  // ── poll stream (TradeX poll_stream, every 2 s) ──────────
  let wanted = new Set<string>();
  let emitTick: ((tick: LiveTick) => void) | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let fails = 0;
  const lastEmitted = new Map<string, number>();

  const stopPoll = () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  };

  const pollOnce = async () => {
    if (wanted.size === 0) return;
    const settled = await Promise.allSettled(
      [...wanted].map(async (prod) => {
        const rows = await nativeCandles(prod, "1m", 1);
        return { prod, row: rows[rows.length - 1] };
      }),
    );
    let ok = 0;
    for (const s of settled) {
      if (s.status !== "fulfilled" || !s.value.row) continue;
      ok++;
      const { prod, row } = s.value;
      const last = lastEmitted.get(prod);
      if (last === row.close && lastEmitted.get(`${prod}:t`) === row.time) continue;
      lastEmitted.set(prod, row.close);
      lastEmitted.set(`${prod}:t`, row.time);
      feedStatus.tick("coinbase", "streaming");
      emitTick?.({ symbol: `COINBASE:${prod}`, bid: row.close, ask: row.close, timestamp: row.time * 1000, priceBasis: "last" });
    }
    if (ok > 0) {
      fails = 0;
      feedStatus.report("coinbase", "online", "streaming");
    } else {
      fails++;
      if (fails >= 3) feedStatus.report("coinbase", "reconnecting", "not answering — retrying");
    }
  };

  const startPoll = () => {
    if (pollTimer) return;
    feedStatus.report("coinbase", "connecting", "connecting");
    pollTimer = setInterval(() => void pollOnce(), POLL_MS);
    void pollOnce();
  };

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

    setInterest(ids, emit) {
      emitTick = emit;
      wanted = new Set(ids.map(toCoinbaseProduct).filter((p): p is string => p !== null));
      if (wanted.size === 0) {
        stopPoll();
        // Phase 6 issue 2: no symbols in interest is a subscription state,
        // not a connectivity state — do not report Disconnected here.
        return;
      }
      startPoll();
    },

    dispose() {
      wanted = new Set();
      stopPoll();
    },
  };
}
