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
import { instrumentKeyOf } from "./instrumentSearch.ts";

/**
 * Kraken public OHLC, straight from the browser.
 *
 * Ported from TradeX `hub/feeds/kraken.py` (AGPL-3.0-only; see `NOTICE.md`):
 * USD pairs, no account, no key. Kraken returns only the newest 720 candles
 * per timeframe, so scroll-back stops there. REST-only, so live ticks come
 * from TradeX's `poll_stream` pattern: the newest 1m candle, polled every
 * 2 s. Ids are `KRAKEN:XBTUSD` (Kraken spells Bitcoin XBT).
 */

const REST = "https://api.kraken.com/0/public/OHLC";
const TICKER_REST = "https://api.kraken.com/0/public/Ticker";
const TF: Record<string, number> = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440 };
const POLL_MS = 2_000;
/** Kraken returns at most this many candles per timeframe. */
const MAX_CANDLES = 720;

const PAIRS: Array<[string, string, string]> = [
  ["XBTUSD", "BTC", "Bitcoin"], ["ETHUSD", "ETH", "Ethereum"], ["SOLUSD", "SOL", "Solana"],
  ["XRPUSD", "XRP", "XRP"], ["XDGUSD", "DOGE", "Dogecoin"], ["ADAUSD", "ADA", "Cardano"],
  ["LINKUSD", "LINK", "Chainlink"], ["LTCUSD", "LTC", "Litecoin"], ["AVAXUSD", "AVAX", "Avalanche"],
  ["PAXGUSD", "PAXG", "Gold token PAXG (not gold spot)"],
];

const BY_KEY = new Map(PAIRS.map(([pair, base, name]) => [base, { pair, name }]));

/** `KRAKEN:XBTUSD` / `KRAKEN:BTCUSD` → Kraken pair `XBTUSD`, or null. */
export function toKrakenPair(id: string): string | null {
  const { exchange, ticker } = parseId(id);
  if (exchange !== "KRAKEN" || !ticker) return null;
  const clean = ticker.replace(/[^A-Z0-9]/g, "");
  if (PAIRS.some(([p]) => p === clean)) return clean;
  // BTCUSD / DOGEUSD spellings map to Kraken's XBTUSD / XDGUSD.
  const hit = BY_KEY.get(clean.replace(/USD$/, ""));
  return hit ? hit.pair : null;
}

export interface KrakenOptions {
  fetchImpl?: typeof fetch;
}

export function createKrakenProvider(options: KrakenOptions = {}): MarketProvider {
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
      throw new ProviderError("kraken", `network error (${(err as Error).message})`);
    }
    if (!res.ok) throw new ProviderError("kraken", `HTTP ${res.status}`, res.status);
    const d = (await res.json()) as { error?: string[] } & T;
    if (Array.isArray(d.error) && d.error.length > 0) throw new ProviderError("kraken", d.error.join("; "));
    return d;
  }

  async function fetchOhlc(pair: string, tf: string, signal?: AbortSignal): Promise<Candle[]> {
    const interval = TF[tf];
    if (!interval) return [];
    const d = await getJson<{ result: Record<string, Array<[number, string, string, string, string, string, string, number]> | number> }>(
      `${REST}?pair=${pair}&interval=${interval}`,
      signal,
    );
    const rows = Object.entries(d.result).find(([k]) => k !== "last")?.[1];
    if (!Array.isArray(rows)) return [];
    return rows.map((r) => ({
      time: Math.floor(Number(r[0])),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[6]),
    }));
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
      [...wanted].map(async (pair) => {
        const rows = await fetchOhlc(pair, "1m");
        return { pair, row: rows[rows.length - 1] };
      }),
    );
    let ok = 0;
    for (const s of settled) {
      if (s.status !== "fulfilled" || !s.value.row) continue;
      ok++;
      const { pair, row } = s.value;
      if (lastEmitted.get(pair) === row.time) continue;
      lastEmitted.set(pair, row.time);
      feedStatus.tick("kraken", "streaming");
      emitTick?.({ symbol: `KRAKEN:${pair}`, bid: row.close, ask: row.close, timestamp: row.time * 1000, priceBasis: "last" });
    }
    if (ok > 0) {
      fails = 0;
      feedStatus.report("kraken", "online", "streaming");
    } else {
      fails++;
      if (fails >= 3) feedStatus.report("kraken", "reconnecting", "not answering — retrying");
    }
  };

  const startPoll = () => {
    if (pollTimer) return;
    feedStatus.report("kraken", "connecting", "connecting");
    pollTimer = setInterval(() => void pollOnce(), POLL_MS);
    void pollOnce();
  };

  return {
    id: "kraken",
    timeframes: ["1m", "5m", "15m", "30m", "1h", "4h", "1d"],

    canHandle: (id) => toKrakenPair(id) !== null,

    listSymbols(): Promise<FeedSymbol[]> {
      return Promise.resolve(
        PAIRS.map(([pair, , name]): FeedSymbol => ({
          ticker: `KRAKEN:${pair}`,
          name: `${name} / US Dollar (Kraken)`,
          group: "crypto",
          key: instrumentKeyOf(pair),
          category: "crypto",
        })),
      );
    },

    /**
     * TradeX's kraken selftest: 3 M1 candles for KRK_XBTUSD. Our
     * listSymbols() is a hardcoded pair list, so it cannot probe health —
     * only a real candle fetch can.
     */
    async selftest(): Promise<{ ok: boolean; msg: string }> {
      try {
        const rows = await fetchOhlc("XBTUSD", "1m");
        return rows.length > 0
          ? { ok: true, msg: `${rows.length} candles, last close ${rows[rows.length - 1]!.close}` }
          : { ok: false, msg: "no candles" };
      } catch (err) {
        return { ok: false, msg: (err as Error)?.message ?? "Kraken is not answering from here" };
      }
    },

    search(query) {
      const q = query.trim().toUpperCase().replace(/^KRAKEN:/, "").replace(/[^A-Z0-9]/g, "");
      if (!q) return Promise.resolve([]);
      const scored: Array<{ pair: string; base: string; name: string; score: number }> = [];
      for (const [pair, base, name] of PAIRS) {
        const key = instrumentKeyOf(pair);
        let score = -1;
        if (key === q || pair === q) score = 0;
        else if (base === q) score = 1;
        else if (pair.startsWith(q) || key.startsWith(q)) score = 2;
        else if (name.toUpperCase().includes(q)) score = 3;
        if (score >= 0) scored.push({ pair, base, name, score });
      }
      scored.sort((a, b) => a.score - b.score || a.pair.localeCompare(b.pair));
      return Promise.resolve(
        scored.slice(0, 30).map(({ pair, name }): SymbolSearchResult => ({
          id: `KRAKEN:${pair}`,
          symbol: pair,
          exchange: "KRAKEN",
          description: `${name} / US Dollar (Kraken)`,
          type: "crypto",
          currency: "USD",
          provider: "kraken",
        })),
      );
    },

    resolve(id): Promise<Symbol | null> {
      const pair = toKrakenPair(id);
      if (!pair) return Promise.resolve(null);
      const found = PAIRS.find(([p]) => p === pair);
      if (!found) return Promise.resolve(null);
      return Promise.resolve(
        makeSymbol({
          id: `KRAKEN:${pair}`,
          description: `${found[2]} / US Dollar (Kraken)`,
          type: "crypto",
          tickSize: 0.01,
        }),
      );
    },

    async getCandles(req: CandleRequest) {
      const pair = toKrakenPair(req.symbol);
      const sec = timeframeSeconds(req.timeframe);
      if (!pair || !sec || !TF[req.timeframe]) return [];
      const rows = await fetchOhlc(pair, req.timeframe, req.signal);
      const toS = req.toMs != null ? Math.floor(req.toMs / 1000) : undefined;
      const filtered = toS != null ? rows.filter((c) => c.time <= toS) : rows;
      return windowCandles(cleanCandles(filtered.slice(-Math.min(barsWanted(req), MAX_CANDLES))), req);
    },

    async getStats(id): Promise<QuoteStats | null> {
      const pair = toKrakenPair(id);
      if (!pair) return null;
      try {
        const d = await getJson<{ result: Record<string, { c?: [string]; o?: string; h?: [string]; l?: [string]; v?: [string]; p?: [string] }> }>(
          `${TICKER_REST}?pair=${pair}`,
        );
        const t = Object.values(d.result)[0];
        if (!t?.c) return null;
        const last = Number(t.c[0]);
        if (!Number.isFinite(last)) return null;
        const open = Number(t.o);
        return {
          symbol: `KRAKEN:${pair}`,
          last,
          change: Number.isFinite(open) ? last - open : 0,
          changePct: Number.isFinite(open) && open > 0 ? ((last - open) / open) * 100 : 0,
          open: Number.isFinite(open) ? open : undefined,
          high: Number(t.h?.[0]),
          low: Number(t.l?.[0]),
          prevClose: Number.isFinite(open) ? open : undefined,
          volume: Number(t.v?.[0]),
          provider: "kraken",
        };
      } catch {
        return null;
      }
    },

    setInterest(ids, emit) {
      emitTick = emit;
      wanted = new Set(ids.map(toKrakenPair).filter((p): p is string => p !== null));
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
