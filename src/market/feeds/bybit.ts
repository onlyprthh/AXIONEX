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
 * Bybit public market data, straight from the browser.
 *
 * Adapted from TradeX `hub/server.py` (Bybit section, AGPL-3.0-only; see
 * `NOTICE.md`): `instruments-info` for the symbol list (hourly refresh,
 * most-traded first inside each group), `kline` / `mark-price-kline` /
 * `index-price-kline` for history, `publicTrade` / `tickers` websocket
 * topics for live ticks, 20 s ping, reconnect loop.
 *
 * Ticker format (TradeX's, in our id spelling): `BYBIT:BTCUSDT` = USDT
 * perpetual/futures (linear), `BYBIT:S_BTCUSDT` = spot, `BYBIT:I_BTCUSDT` =
 * inverse; suffix `.MARK` / `.INDEX` = mark-price / index-price candles.
 * Bybit blocks some countries and many cloud / data-centre IPs — when it
 * does, the provider reports offline and the composite falls through.
 */

const REST = "https://api.bybit.com";
const WS = "wss://stream.bybit.com/v5/public/";
const TF: Record<string, string> = { "1m": "1", "5m": "5", "15m": "15", "30m": "30", "1h": "60", "4h": "240", "1d": "D" };
const RECONNECT_MS = 2_000;
const PING_MS = 20_000;
const SYMBOLS_TTL_MS = 3_600_000;
const METALS = ["XAU", "XAG", "XPT", "XPD", "PAXG", "XAUT"];

export type BybitCategory = "linear" | "spot" | "inverse";
export type BybitKind = "trade" | "mark" | "index";

/** `BYBIT:S_BTCUSDT.MARK` → `{ category: "spot", symbol: "BTCUSDT", kind: "mark" }`. */
export function parseBybitTicker(id: string): { category: BybitCategory; symbol: string; kind: BybitKind } | null {
  const { exchange, ticker } = parseId(id);
  if (exchange !== "BYBIT" || !ticker) return null;
  let t = ticker;
  let kind: BybitKind = "trade";
  if (t.endsWith(".MARK")) { t = t.slice(0, -5); kind = "mark"; }
  else if (t.endsWith(".INDEX")) { t = t.slice(0, -6); kind = "index"; }
  if (t.startsWith("S_")) return { category: "spot", symbol: t.slice(2), kind };
  if (t.startsWith("I_")) return { category: "inverse", symbol: t.slice(2), kind };
  if (/^[A-Z0-9]+$/.test(t)) return { category: "linear", symbol: t, kind };
  return null;
}

interface BybitSymbolRow {
  ticker: string;
  name: string;
  group: string;
  key: string;
  category: string;
  digits: number;
}

const GROUP_ORDER = ["bybit-metal", "bybit-perp", "bybit-spot", "bybit-futures", "bybit-inverse", "bybit-mark", "bybit-index"];

function bybitGroup(cat: BybitCategory, base: string, contractType: string): string {
  if (METALS.some((m) => base.toUpperCase().startsWith(m))) return "bybit-metal";
  if (cat === "spot") return "bybit-spot";
  if (cat === "inverse") return "bybit-inverse";
  return contractType === "LinearFutures" ? "bybit-futures" : "bybit-perp";
}

function categoryOfGroup(group: string): string {
  return group === "bybit-metal" ? "commodity" : "crypto";
}

export interface BybitOptions {
  fetchImpl?: typeof fetch;
  webSocketImpl?: typeof WebSocket;
}

export function createBybitProvider(options: BybitOptions = {}): MarketProvider {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const SocketImpl = options.webSocketImpl ?? globalThis.WebSocket;

  async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(url, { signal });
    } catch (err) {
      // An abort must stay an AbortError: wrapped in a ProviderError the
      // composite would read it as a provider failure and fail over to
      // the next feed instead of stopping the load.
      if (isAbortError(err)) throw err;
      throw new ProviderError("bybit", `network error (${(err as Error).message})`);
    }
    if (!res.ok) throw new ProviderError("bybit", `HTTP ${res.status}`, res.status);
    const d = (await res.json()) as { retCode?: number; retMsg?: string; result?: T };
    if (d.retCode) throw new ProviderError("bybit", d.retMsg ?? `retCode ${d.retCode}`);
    return d.result as T;
  }

  // ── symbol list (hourly, most-traded first) ─────────────
  let symbolsCache: { at: number; rows: BybitSymbolRow[] } | null = null;
  let symbolsPromise: Promise<BybitSymbolRow[]> | null = null;

  async function loadSymbols(): Promise<BybitSymbolRow[]> {
    if (symbolsCache && Date.now() - symbolsCache.at < SYMBOLS_TTL_MS) return symbolsCache.rows;
    if (symbolsPromise) return symbolsPromise;
    symbolsPromise = (async () => {
      try {
        const out: BybitSymbolRow[] = [];
        for (const cat of ["linear", "spot", "inverse"] as BybitCategory[]) {
          const rows: Array<Record<string, unknown>> = [];
          let cursor = "";
          do {
            const page = await getJson<{ list: Array<Record<string, unknown>>; nextPageCursor?: string }>(
              `${REST}/v5/market/instruments-info?category=${cat}&limit=1000${cursor ? `&cursor=${cursor}` : ""}`,
            );
            rows.push(...page.list);
            cursor = page.nextPageCursor ?? "";
          } while (cursor);
          const tickers = await getJson<{ list: Array<{ symbol: string; turnover24h?: string }> }>(
            `${REST}/v5/market/tickers?category=${cat}`,
          );
          const turnover = new Map(tickers.list.map((t) => [t.symbol, Number(t.turnover24h ?? 0)]));
          for (const s of rows) {
            if (s.status !== "Trading") continue;
            const tick = String((s.priceFilter as { tickSize?: string } | undefined)?.tickSize ?? "0.01").replace(/0+$/, "");
            const digits = tick.includes(".") ? tick.split(".")[1]!.length : 0;
            const base = String(s.baseCoin ?? "");
            const sym = String(s.symbol ?? "");
            const group = bybitGroup(cat, base, String(s.contractType ?? ""));
            const prefix = cat === "spot" ? "S_" : cat === "inverse" ? "I_" : "";
            const label = cat === "linear" ? (s.contractType === "LinearFutures" ? "Futures" : "Perp") : cat === "spot" ? "Spot" : "Inverse";
            const row: BybitSymbolRow = {
              ticker: `BYBIT:${prefix}${sym}`,
              name: `Bybit ${label} - ${base}/${String(s.quoteCoin ?? "")}`,
              group,
              key: instrumentKeyOf(sym),
              category: categoryOfGroup(group),
              digits,
            };
            (row as { _t?: number })._t = turnover.get(sym) ?? 0;
            out.push(row);
            if (cat !== "spot") {
              const t = (row as { _t?: number })._t ?? 0;
              for (const [kind, g] of [["MARK", "bybit-mark"], ["INDEX", "bybit-index"]] as const) {
                out.push({ ...row, ticker: `${row.ticker}.${kind}`, name: `${row.name} (${kind.toLowerCase()} price)`, group: g, category: "crypto", _t: t } as BybitSymbolRow);
              }
            }
          }
        }
        out.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || ((b as { _t?: number })._t ?? 0) - ((a as { _t?: number })._t ?? 0));
        for (const r of out) delete (r as { _t?: number })._t;
        symbolsCache = { at: Date.now(), rows: out };
        feedStatus.report("bybit", "online", `${out.length} charts`);
        return out;
      } catch (err) {
        symbolsPromise = null;
        throw err;
      } finally {
        symbolsPromise = null;
      }
    })();
    return symbolsPromise;
  }

  // ── history ─────────────────────────────────────────────
  async function history(parsed: { category: BybitCategory; symbol: string; kind: BybitKind }, tf: string, limit: number, toMs?: number, signal?: AbortSignal): Promise<Candle[]> {
    const interval = TF[tf];
    if (!interval) return [];
    const ep = { trade: "kline", mark: "mark-price-kline", index: "index-price-kline" }[parsed.kind];
    const params = new URLSearchParams({
      category: parsed.category,
      symbol: parsed.symbol,
      interval,
      limit: String(Math.min(limit, 1000)),
    });
    if (toMs != null) params.set("end", String(Math.floor(toMs)));
    const result = await getJson<{ list: Array<[string, string, string, string, string, string?]> }>(
      `${REST}/v5/market/${ep}?${params.toString()}`,
      signal,
    );
    return result.list
      .slice()
      .reverse()
      .map((k) => ({
        time: Math.floor(Number(k[0]) / 1000),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: k[5] != null ? Number(k[5]) : undefined,
      }));
  }

  // ── streaming (one socket per category) ─────────────────
  const sockets = new Map<BybitCategory, WebSocket>();
  const timers = new Map<BybitCategory, ReturnType<typeof setTimeout>>();
  /** Handshake timers: one per category (see openCategory). */
  const connectTimers = new Map<BybitCategory, ReturnType<typeof setTimeout>>();
  let wanted = new Map<string, { category: BybitCategory; symbol: string; kind: BybitKind; appId: string }>();
  let emitTick: ((tick: LiveTick) => void) | null = null;

  const topicFor = (w: { category: BybitCategory; symbol: string; kind: BybitKind }): string =>
    w.kind === "trade" ? `publicTrade.${w.symbol}` : `tickers.${w.symbol}`;

  const openCategory = (cat: BybitCategory) => {
    if (sockets.has(cat) || !SocketImpl || ![...wanted.values()].some(item => item.category === cat)) return;
    const pending = timers.get(cat);
    if (pending) clearTimeout(pending);
    timers.delete(cat);
    feedStatus.report("bybit", "connecting", "connecting");
    const ws = new SocketImpl(`${WS}${cat}`);
    sockets.set(cat, ws);
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    // A handshake that never completes used to sit in CONNECTING
    // forever: openCategory() early-returns while a socket exists,
    // onclose never fires, and the reconnect never runs. Bound it like
    // the relay: drop the socket after 10 s so onclose drives the
    // reconnect like any other drop.
    const prevConnect = connectTimers.get(cat);
    if (prevConnect) clearTimeout(prevConnect);
    connectTimers.set(cat, setTimeout(() => {
      connectTimers.delete(cat);
      if (sockets.get(cat) === ws && ws.readyState !== 1) {
        try {
          ws.close();
        } catch {
          // Already gone; onclose (or its absence) decides the next step.
        }
      }
    }, 10_000));
    ws.onopen = () => {
      const connectTimer = connectTimers.get(cat);
      if (connectTimer) clearTimeout(connectTimer);
      connectTimers.delete(cat);
      const topics = [...wanted.values()].filter((w) => w.category === cat).map(topicFor);
      if (topics.length > 0) {
        try { ws.send(JSON.stringify({ op: "subscribe", args: [...new Set(topics)] })); } catch { /* closing */ }
      }
      pingTimer = setInterval(() => {
        if (ws.readyState === 1) {
          try { ws.send(JSON.stringify({ op: "ping" })); } catch { /* closing */ }
        }
      }, PING_MS);
    };
    ws.onmessage = (message: MessageEvent) => {
      let m: { topic?: string; data?: unknown; ts?: number };
      try {
        m = JSON.parse(String(message.data)) as { topic?: string; data?: unknown; ts?: number };
      } catch {
        return;
      }
      if (!m.topic) return;
      const sym = m.topic.includes(".") ? m.topic.split(".").pop()! : "";
      if (sockets.get(cat) !== ws) return;
      const hits = [...wanted.values()].filter((w) => w.category === cat && w.symbol === sym && topicFor(w) === m.topic);
      if (!hits.length) return;
      if (m.topic.startsWith("publicTrade.")) {
        const trades = Array.isArray(m.data) ? m.data as Array<{ p: string; T: number }> : [];
        for (const trade of [...trades].sort((a, b) => Number(a.T) - Number(b.T))) {
          const price = Number(trade.p), timestamp = Number(trade.T);
          if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(timestamp) || timestamp <= 0) continue;
          feedStatus.tick("bybit", "streaming");
          for (const hit of hits) emitTick?.({ symbol: hit.appId, bid: price, ask: price, timestamp, priceBasis: "last" });
        }
      } else {
        for (const hit of hits) {
          const field = hit.kind === "mark" ? "markPrice" : "indexPrice";
          const v = Number((m.data as Record<string, string> | undefined)?.[field]);
          const timestamp = Number(m.ts);
          if (!Number.isFinite(v) || v <= 0 || !Number.isFinite(timestamp) || timestamp <= 0) continue;
          feedStatus.tick("bybit", "streaming");
          emitTick?.({ symbol: hit.appId, bid: v, ask: v, timestamp, priceBasis: "last" });
        }
      }
    };
    const schedule = () => {
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = null;
      const connectTimer = connectTimers.get(cat);
      if (connectTimer) clearTimeout(connectTimer);
      connectTimers.delete(cat);
      if (sockets.get(cat) !== ws) return;
      sockets.delete(cat);
      if (![...wanted.values()].some(item => item.category === cat)) return;
      feedStatus.report("bybit", "reconnecting", "reconnecting");
      const t = setTimeout(() => {
        timers.delete(cat);
        openCategory(cat);
      }, RECONNECT_MS);
      timers.set(cat, t);
    };
    ws.onclose = schedule;
    ws.onerror = () => {
      // onclose follows; the state change happens there.
    };
  };

  const closeAll = () => {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    for (const t of connectTimers.values()) clearTimeout(t);
    connectTimers.clear();
    for (const ws of sockets.values()) {
      try { ws.close(); } catch { /* already closed */ }
    }
    sockets.clear();
  };

  return {
    id: "bybit",
    timeframes: ["1m", "5m", "15m", "30m", "1h", "4h", "1d"],

    canHandle: (id) => parseBybitTicker(id) !== null,

    async listSymbols(): Promise<FeedSymbol[]> {
      const rows = await loadSymbols();
      return rows.map((r) => ({ ticker: r.ticker, name: r.name, group: r.group, key: r.key, category: r.category }));
    },

    /**
     * TradeX's feed_status reads Bybit's health from its symbol cache
     * (bybit_symbols_cache). Our loadSymbols() is cached 1h, so this is
     * cheap after the first call — and a real fetch when the cache is cold.
     */
    async latencyProbe() {
      const result = await getJson<{list?: Array<{symbol:string;lastPrice?:string}>}>(`${REST}/v5/market/tickers?category=spot&symbol=BTCUSDT`, AbortSignal.timeout(8000));
      const quote=result.list?.find(row=>row.symbol==="BTCUSDT");
      return quote && Number(quote.lastPrice)>0 ? {ok:true,msg:"Spot quote endpoint responded"} : {ok:false,msg:"No usable BTCUSDT quote"};
    },
    async selftest(): Promise<{ ok: boolean; msg: string }> {
      try {
        const rows = await loadSymbols();
        return rows.length > 0 ? { ok: true, msg: `${rows.length} symbols` } : { ok: false, msg: "no symbols" };
      } catch (err) {
        return { ok: false, msg: (err as Error)?.message ?? "Bybit is not answering from here" };
      }
    },

    async search(query) {
      const q = query.trim().toUpperCase().replace(/^BYBIT:/, "").replace(/[^A-Z0-9]/g, "");
      if (!q) return [];
      const rows = await loadSymbols();
      const scored: Array<{ r: BybitSymbolRow; score: number }> = [];
      for (const r of rows) {
        const sym = r.ticker.replace(/^BYBIT:/, "").replace(/[^A-Z0-9]/g, "");
        let score = -1;
        if (r.key === q || sym === q) score = 0;
        else if (sym.startsWith(q)) score = 1;
        else if (sym.includes(q)) score = 2;
        else if (r.name.toUpperCase().includes(q)) score = 3;
        if (score >= 0) scored.push({ r, score });
      }
      scored.sort((a, b) => a.score - b.score || a.r.ticker.localeCompare(b.r.ticker));
      return scored.slice(0, 30).map(({ r }): SymbolSearchResult => ({
        id: r.ticker,
        symbol: r.ticker.split(":")[1]!,
        exchange: "BYBIT",
        description: r.name,
        type: r.category,
        provider: "bybit",
      }));
    },

    async resolve(id): Promise<Symbol | null> {
      const parsed = parseBybitTicker(id);
      if (!parsed) return null;
      const rows = await loadSymbols().catch(() => [] as BybitSymbolRow[]);
      const row = rows.find((r) => r.ticker.toUpperCase() === id.trim().toUpperCase());
      if (!row) return null;
      return makeSymbol({
        id: row.ticker,
        description: row.name,
        type: row.category,
        tickSize: row.digits > 0 ? 10 ** -row.digits : 0.01,
      });
    },

    async getCandles(req: CandleRequest) {
      const parsed = parseBybitTicker(req.symbol);
      const sec = timeframeSeconds(req.timeframe);
      if (!parsed || !sec || !TF[req.timeframe]) return [];
      const want = barsWanted(req);
      const pages: Candle[][] = [];
      let got = 0;
      let endMs = req.toMs != null ? Math.floor(req.toMs) : undefined;
      // Deep history, TradeX-style: up to 10 pages × 1,000 = 10,000 candles.
      for (let i = 0; i < 10 && got < want; i++) {
        // Stop between pages: no further page is ever requested after an abort.
        req.signal?.throwIfAborted();
        const asked = Math.min(1000, want - got);
        const batch = await history(parsed, req.timeframe, asked, endMs, req.signal);
        if (batch.length === 0) break;
        pages.unshift(batch);
        got += batch.length;
        const oldest = batch[0]!.time * 1000;
        if (batch.length < asked) break;
        if (req.fromMs != null && oldest <= req.fromMs) break;
        endMs = oldest - 1;
      }
      return windowCandles(cleanCandles(pages.flat()), req);
    },

    async getStats(id): Promise<QuoteStats | null> {
      const parsed = parseBybitTicker(id);
      if (!parsed) return null;
      try {
        const result = await getJson<{ list: Array<Record<string, string>> }>(
          `${REST}/v5/market/tickers?category=${parsed.category}&symbol=${parsed.symbol}`,
        );
        const d = result.list[0];
        if (!d) return null;
        const last = Number(d.lastPrice);
        if (!Number.isFinite(last)) return null;
        const prev = Number(d.prevPrice24h);
        return {
          symbol: id,
          last,
          change: Number.isFinite(prev) ? last - prev : Number(d.price24hPcnt ?? 0) * last,
          changePct: Number(d.price24hPcnt ?? 0) * 100,
          open: Number(d.prevPrice24h),
          high: Number(d.highPrice24h),
          low: Number(d.lowPrice24h),
          prevClose: Number.isFinite(prev) ? prev : undefined,
          volume: Number(d.volume24h),
          provider: "bybit",
        };
      } catch {
        return null;
      }
    },

    setInterest(ids, emit) {
      emitTick = emit;
      const next = new Map<string, { category: BybitCategory; symbol: string; kind: BybitKind; appId: string }>();
      for (const id of ids) {
        const parsed = parseBybitTicker(id);
        if (parsed) next.set(id, { ...parsed, appId: id });
      }
      const previous = [...wanted.values()];
      const prevCats = new Set(previous.map((w) => w.category));
      wanted = next;
      if (wanted.size === 0) {
        closeAll();
        // Phase 6 issue 2: connectivity and subscriptions are separate.
        // Having no symbols in interest only means this feed is not
        // serving the current instrument — it must NOT report itself
        // Disconnected, or switching symbols flips unrelated lights.
        // Its connectivity state stays as the health runner last probed it.
        return;
      }
      const cats = new Set([...wanted.values()].map((w) => w.category));
      for (const cat of cats) {
        const ws = sockets.get(cat);
        if (!ws || ws.readyState !== 1) openCategory(cat);
        else {
          const before = new Set(previous.filter((w) => w.category === cat).map(topicFor));
          const after = new Set([...wanted.values()].filter((w) => w.category === cat).map(topicFor));
          const removed = [...before].filter((t) => !after.has(t));
          const added = [...after].filter((t) => !before.has(t));
          try { if (removed.length) ws.send(JSON.stringify({ op: "unsubscribe", args: removed })); if (added.length) ws.send(JSON.stringify({ op: "subscribe", args: added })); } catch { /* closing */ }
        }
      }
      for (const cat of prevCats) {
        if (!cats.has(cat)) {
          const ws = sockets.get(cat);
          sockets.delete(cat);
          const pending = timers.get(cat);
          if (pending) clearTimeout(pending);
          timers.delete(cat);
          const connectTimer = connectTimers.get(cat);
          if (connectTimer) clearTimeout(connectTimer);
          connectTimers.delete(cat);
          try { ws?.close(); } catch { /* already closed */ }
        }
      }
    },

    dispose() {
      wanted = new Map();
      closeAll();
    },
  };
}
