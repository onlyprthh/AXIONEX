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
 * OKX public market data, straight from the browser.
 *
 * Ported from TradeX `hub/feeds/okx.py` (AGPL-3.0-only; see `NOTICE.md`):
 * spot pairs quoted in USDT, no account, no key. `candles` for the newest
 * 300, `history-candles` (paged by `after`) for scroll-back. REST-only, so
 * live ticks come from TradeX's `poll_stream` pattern: the 24h ticker,
 * polled every 2 s. Ids are `OKX:BTC-USDT`.
 */

const REST = "https://www.okx.com/api/v5/market/";
const TF: Record<string, string> = {
  "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1H", "4h": "4H", "1d": "1Dutc",
};
const POLL_MS = 2_000;

const COINS: Array<[string, string]> = [
  ["BTC", "Bitcoin"], ["ETH", "Ethereum"], ["SOL", "Solana"], ["XRP", "XRP"],
  ["DOGE", "Dogecoin"], ["ADA", "Cardano"], ["LINK", "Chainlink"], ["LTC", "Litecoin"],
  ["AVAX", "Avalanche"], ["BNB", "BNB"], ["TON", "Toncoin"],
  ["PAXG", "Gold token PAXG (not gold spot)"],
];

/** `OKX:BTC-USDT` / `OKX:BTCUSDT` → `BTC-USDT`, or null. */
export function toOkxInstId(id: string): string | null {
  const { exchange, ticker } = parseId(id);
  if (exchange !== "OKX" || !ticker) return null;
  const m = /^([A-Z]+)-?(USDT|USD)$/.exec(ticker);
  if (!m) return null;
  return `${m[1]}-USDT`;
}

export interface OkxOptions {
  fetchImpl?: typeof fetch;
}

export function createOkxProvider(options: OkxOptions = {}): MarketProvider {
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
      throw new ProviderError("okx", `network error (${(err as Error).message})`);
    }
    if (!res.ok) throw new ProviderError("okx", `HTTP ${res.status}`, res.status);
    const d = (await res.json()) as { code?: string; msg?: string; data?: T };
    if (d.code !== "0") throw new ProviderError("okx", d.msg ?? `code ${d.code}`);
    return d.data as T;
  }

  type OkxRow = [string, string, string, string, string, string, ...unknown[]];

  async function rows(path: string, inst: string, tf: string, limit: number, after?: number, signal?: AbortSignal): Promise<OkxRow[]> {
    const bar = TF[tf];
    if (!bar) return [];
    const url = `${REST}${path}?instId=${inst}&bar=${bar}&limit=${limit}` + (after != null ? `&after=${after}` : "");
    return getJson<OkxRow[]>(url, signal);
  }

  async function history(inst: string, tf: string, limit: number, toMs?: number, signal?: AbortSignal): Promise<Candle[]> {
    const want = Math.min(limit, 5000);
    let out: OkxRow[] = [];
    let after = toMs != null ? Math.floor(toMs) + 1 : undefined;
    if (after == null) {
      out = await rows("candles", inst, tf, Math.min(300, want), undefined, signal);
      after = out.length > 0 ? Number(out[out.length - 1]![0]) : undefined;
    }
    while (out.length < want && after != null) {
      // Stop between pages: no further page is ever requested after an abort.
      signal?.throwIfAborted();
      const batch = await rows("history-candles", inst, tf, 100, after, signal);
      if (batch.length === 0) break;
      out = out.concat(batch);
      after = Number(batch[batch.length - 1]![0]);
    }
    return out
      .slice(0, want)
      .reverse()
      .map((r) => ({
        time: Math.floor(Number(r[0]) / 1000),
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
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
      [...wanted].map(async (inst) => {
        const data = await getJson<Array<{ last: string; ts: string }>>(`${REST}ticker?instId=${inst}`);
        return { inst, row: data[0] };
      }),
    );
    let ok = 0;
    for (const s of settled) {
      if (s.status !== "fulfilled" || !s.value.row?.last) continue;
      ok++;
      const { inst, row } = s.value;
      const price = Number(row.last);
      const ts = Number(row.ts);
      if (!Number.isFinite(price)) continue;
      if (lastEmitted.get(inst) === ts) continue;
      lastEmitted.set(inst, ts);
      feedStatus.tick("okx", "streaming");
      emitTick?.({ symbol: `OKX:${inst}`, bid: price, ask: price, timestamp: ts, priceBasis: "last" });
    }
    if (ok > 0) {
      fails = 0;
      feedStatus.report("okx", "online", "streaming");
    } else {
      fails++;
      if (fails >= 3) feedStatus.report("okx", "reconnecting", "not answering — retrying");
    }
  };

  const startPoll = () => {
    if (pollTimer) return;
    feedStatus.report("okx", "connecting", "connecting");
    pollTimer = setInterval(() => void pollOnce(), POLL_MS);
    void pollOnce();
  };

  return {
    id: "okx",
    timeframes: ["1m", "5m", "15m", "30m", "1h", "4h", "1d"],

    canHandle: (id) => toOkxInstId(id) !== null,

    listSymbols(): Promise<FeedSymbol[]> {
      return Promise.resolve(
        COINS.map(([c, n]): FeedSymbol => ({
          ticker: `OKX:${c}-USDT`,
          name: `${n} / Tether (OKX)`,
          group: "crypto",
          key: instrumentKeyOf(`${c}-USDT`),
          category: "crypto",
        })),
      );
    },

    /**
     * TradeX's okx selftest: 3 M1 candles for OKX_BTC-USDT. Our
     * listSymbols() is a hardcoded coin list, so it cannot probe health —
     * only a real candle fetch can.
     */
    async selftest(): Promise<{ ok: boolean; msg: string }> {
      try {
        const rows = await history("BTC-USDT", "1m", 3);
        return rows.length > 0
          ? { ok: true, msg: `${rows.length} candles, last close ${rows[rows.length - 1]!.close}` }
          : { ok: false, msg: "no candles" };
      } catch (err) {
        return { ok: false, msg: (err as Error)?.message ?? "OKX is not answering from here" };
      }
    },

    search(query) {
      const q = query.trim().toUpperCase().replace(/^OKX:/, "").replace(/[^A-Z0-9]/g, "");
      if (!q) return Promise.resolve([]);
      const scored: Array<{ c: string; n: string; score: number }> = [];
      for (const [c, n] of COINS) {
        let score = -1;
        if (c === q) score = 0;
        else if (c.startsWith(q)) score = 1;
        else if (n.toUpperCase().includes(q)) score = 2;
        else if (`${c}USDT`.includes(q)) score = 3;
        if (score >= 0) scored.push({ c, n, score });
      }
      scored.sort((a, b) => a.score - b.score || a.c.localeCompare(b.c));
      return Promise.resolve(
        scored.slice(0, 30).map(({ c, n }): SymbolSearchResult => ({
          id: `OKX:${c}-USDT`,
          symbol: `${c}-USDT`,
          exchange: "OKX",
          description: `${n} / Tether (OKX)`,
          type: "crypto",
          currency: "USDT",
          provider: "okx",
        })),
      );
    },

    resolve(id): Promise<Symbol | null> {
      const inst = toOkxInstId(id);
      if (!inst) return Promise.resolve(null);
      const base = inst.split("-")[0]!;
      const coin = COINS.find(([c]) => c === base);
      if (!coin) return Promise.resolve(null);
      return Promise.resolve(
        makeSymbol({
          id: `OKX:${inst}`,
          description: `${coin[1]} / Tether (OKX)`,
          type: "crypto",
          tickSize: 0.01,
        }),
      );
    },

    async getCandles(req: CandleRequest) {
      const inst = toOkxInstId(req.symbol);
      const sec = timeframeSeconds(req.timeframe);
      if (!inst || !sec || !TF[req.timeframe]) return [];
      const rows = await history(inst, req.timeframe, barsWanted(req), req.toMs != null ? Math.floor(req.toMs) : undefined, req.signal);
      return windowCandles(cleanCandles(rows), req);
    },

    async getStats(id): Promise<QuoteStats | null> {
      const inst = toOkxInstId(id);
      if (!inst) return null;
      try {
        const data = await getJson<Array<{ last: string; open24h: string; high24h: string; low24h: string; vol24h: string }>>(
          `${REST}ticker?instId=${inst}`,
        );
        const t = data[0];
        if (!t?.last) return null;
        const last = Number(t.last);
        if (!Number.isFinite(last)) return null;
        const open = Number(t.open24h);
        return {
          symbol: `OKX:${inst}`,
          last,
          change: Number.isFinite(open) ? last - open : 0,
          changePct: Number.isFinite(open) && open > 0 ? ((last - open) / open) * 100 : 0,
          open: Number.isFinite(open) ? open : undefined,
          high: Number(t.high24h),
          low: Number(t.low24h),
          prevClose: Number.isFinite(open) ? open : undefined,
          volume: Number(t.vol24h),
          provider: "okx",
        };
      } catch {
        return null;
      }
    },

    setInterest(ids, emit) {
      emitTick = emit;
      wanted = new Set(ids.map(toOkxInstId).filter((p): p is string => p !== null));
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
