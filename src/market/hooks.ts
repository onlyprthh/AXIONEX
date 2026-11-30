import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getAdapter, hasAdapter } from "../adapter/registry.ts";
import { api } from "../services/api.ts";
import type { Candle, Symbol } from "../services/schemas.ts";
import { useTradingStore } from "../services/store.tsx";
import { getConfiguredProviders } from "./config.ts";
import { isAggregateListingExchange, selectCanonicalListingExchange } from "./exchangeLabel.ts";
import { TV_RELAY_PROVIDER_ID, relayBaseUrl } from "./feeds/tvRelayAdapter.ts";
import { parseId } from "./symbols.ts";
import type { SymbolSessions } from "./session.ts";
import type { QuoteStats } from "./types.ts";
import {
  filterBySource,
  groupSearchResults,
  rankGroups,
  type InstrumentGroup,
} from "./feeds/instrumentSearch.ts";

const INSTRUMENT_DEBOUNCE_MS = 70;
const STATS_POLL_MS = 10_000;

/**
 * Symbol Search, TradeX-style: one row per instrument with a badge per
 * source that offers it. 70 ms debounce and sequence numbers, so an older
 * answer that arrives late is dropped (TradeX `symbol_search.js`).
 *
 * Live mode asks the composite's `searchInstruments` (feed index for an
 * empty query, every provider for a query). Demo mode falls back to the
 * existing provider search, grouped the same way.
 */
export function useInstrumentSearch(
  query: string,
  category?: string,
  source?: string,
): { groups: InstrumentGroup[]; total: number; loading: boolean; errors: string[] } {
  const requested = query.trim();
  const [debounced, setDebounced] = useState(requested);
  const [state, setState] = useState<{
    query: string; category?: string; source?: string;
    groups: InstrumentGroup[]; total: number; errors: string[];
  } | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(requested), INSTRUMENT_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [requested]);

  useEffect(() => {
    const seq = ++seqRef.current;
    const controller = new AbortController();
    let cancelled = false;
    const key = { query: debounced, category, source };
    void (async () => {
      try {
        const res = await fetchInstruments(debounced, category, source, controller.signal);
        if (cancelled || seq !== seqRef.current) return;
        setState({ ...key, ...res });
      } catch (err) {
        if (cancelled || seq !== seqRef.current) return;
        setState({ ...key, groups: [], total: 0, errors: [err instanceof Error ? err.message : String(err)] });
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [debounced, category, source]);

  // A response is selectable only for the inputs that produced it. During
  // the debounce window, the old result must not be clickable or reachable
  // through Enter, even if its provider request has already completed.
  if (!state || state.query !== requested || state.category !== category || state.source !== source) {
    return { groups: [], total: 0, errors: [], loading: true };
  }
  return { groups: state.groups, total: state.total, errors: state.errors, loading: false };
}

async function fetchInstruments(
  query: string,
  category?: string,
  source?: string,
  signal?: AbortSignal,
): Promise<{ groups: InstrumentGroup[]; total: number; errors: string[] }> {
  if (!hasAdapter()) return { groups: [], total: 0, errors: [] };
  const md = getAdapter().marketData as unknown as {
    searchInstruments?: (q: string, type?: string, src?: string, signal?: AbortSignal) => Promise<{
      groups: InstrumentGroup[];
      total: number;
      errors: string[];
    }>;
  };
  if (typeof md.searchInstruments === "function") {
    return md.searchInstruments(query, category, source, signal);
  }
  // Demo / fixed-list adapter: the existing search, grouped the same way.
  const res = await api.searchSymbols(query, category);
  const groups = rankGroups(filterBySource(groupSearchResults(res.results), source ?? ""), query);
  return { groups, total: groups.length, errors: res.errors };
}

/**
 * Metadata for one symbol id. Resolving registers it, so it then shows up in
 * `useSymbols()` and the paper engine can trade it.
 */
export function useResolvedSymbol(id: string): {
  symbol: Symbol | undefined;
  loading: boolean;
  error: string | null;
} {
  const provider = useActiveProvider(id);
  const { data, isLoading, error } = useQuery({
    queryKey: ["market", "resolve", id, provider],
    queryFn: () => api.resolveSymbol(id),
    enabled: !!id,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  return {
    symbol: data ?? undefined,
    loading: isLoading,
    error: error ? (error as Error).message : data === null ? `Unknown symbol ${id}` : null,
  };
}

/**
 * TradingView's display provider for a generic-bucket symbol — one listed
 * under an aggregate feed ("FX" / "FX_IDC") rather than a real exchange.
 * Resolved from TradingView's own search (the relay's /symbols, in
 * TradingView's ranking order): the first listing for that exact ticker
 * whose id is not an aggregate feed (see `selectCanonicalListingExchange`
 * — verified live: OANDA for EURUSD, GBPUSD, USDJPY, AUDUSD, USDCAD,
 * EURJPY, EURGBP, USDCHF; TV's ranking puts Vantage first for XAUUSD).
 *
 * Fires only in TradingView (relay) mode for bucket-listed symbols; every
 * other symbol resolves its label from its record with no network call.
 * Cached 10 minutes per ticker. Returns "" while loading and when the
 * search finds no listing — never an invented name.
 */
export function useCanonicalListingExchange(
  symbol: string,
  listedExchange: string | null | undefined,
  providerId: string | null,
): { exchange: string; loading: boolean } {
  const { ticker } = parseId(symbol);
  const isRelay = providerId == null || providerId === TV_RELAY_PROVIDER_ID;
  const needed = isRelay && isAggregateListingExchange(listedExchange) && ticker !== "";
  const { data, isLoading } = useQuery({
    queryKey: ["market", "canonical-exchange", ticker],
    queryFn: async () => {
      const res = await api.searchSymbols(ticker);
      return selectCanonicalListingExchange(res.results, ticker);
    },
    enabled: needed,
    staleTime: 10 * 60_000,
    retry: 1,
  });
  return { exchange: needed ? (data ?? "") : "", loading: needed && isLoading };
}

/**
 * Daily history for one symbol (the symbol-detail panel's ranges,
 * performance and seasonals): up to 1200 daily bars — about 4½ years —
 * from the live relay. Cached 10 minutes; daily bars only move once a
 * day, so no polling. An empty array means the history could not be
 * loaded (the panel shows honest empty states, never invented bars).
 */
export function useSymbolDaily(symbol: string): { bars: Candle[]; loading: boolean } {
  const provider = useActiveProvider(symbol);
  const { data, isLoading } = useQuery({
    queryKey: ["market", "daily", symbol, provider],
    queryFn: () => api.getCandles(symbol, "1d", 1200),
    enabled: !!symbol,
    staleTime: 10 * 60_000,
    retry: 1,
  });
  return { bars: data ?? [], loading: isLoading };
}

/**
 * Last price and day change for a list of symbols (watchlist columns, symbol
 * details). Polled every 10s; `last` and the change follow live ticks between
 * polls.
 */
export function useQuoteStats(symbols: string[]): Record<string, QuoteStats> {
  const key = useMemo(() => [...new Set(symbols)].sort(), [symbols]);
  const { data } = useQuery({
    queryKey: ["market", "stats", ...key],
    queryFn: async () => {
      const settled = await Promise.allSettled(key.map((s) => api.getQuoteStats(s)));
      const out: Record<string, QuoteStats> = {};
      settled.forEach((r, i) => {
        if (r.status === "fulfilled" && r.value) out[key[i]!] = r.value;
      });
      return out;
    },
    enabled: key.length > 0,
    refetchInterval: STATS_POLL_MS,
    staleTime: STATS_POLL_MS / 2,
    placeholderData: (prev) => prev,
  });

  const ticks = useTradingStore((s) => s.ticks);
  return useMemo(() => {
    const out: Record<string, QuoteStats> = {};
    for (const s of key) {
      const base = data?.[s];
      const tick = ticks[s];
      if (!base) continue;
      // A stored tick can be arbitrarily old after a disconnect — never
      // merge one older than 60 s (same line as the health chip).
      // eslint-disable-next-line react-hooks/purity -- freshness is render-time data: the tick's age is evaluated when the stats are read, exactly like the health chip.
      if (!tick || !(tick.bid > 0) || (tick.source && tick.source !== base.provider) || Date.now() - (tick.timestamp < 1e12 ? tick.timestamp * 1000 : tick.timestamp) > 60_000) {
        out[s] = base;
        continue;
      }
      const last = (tick.bid + tick.ask) / 2;
      // Re-derive the change from the reference close, so it moves with the price.
      const prev = base.prevClose ?? base.last - base.change;
      const change = last - prev;
      // A "last"-only tick (the relay's bar stream stamps bid = ask = close)
      // carries only a last price: it moves `last` but must not clobber the
      // real bid/ask from /quotes, which the stats poll refreshes. Ticks
      // that carry a real spread keep overwriting bid/ask as before; and
      // when /quotes itself carries no bid/ask, the pills stay empty —
      // never an invented spread.
      const lastOnly = tick.priceBasis === "last";
      out[s] = {
        ...base,
        last,
        asOfMs: tick.timestamp < 1e12 ? tick.timestamp * 1000 : tick.timestamp,
        change,
        bid: lastOnly ? base.bid : tick.bid,
        ask: lastOnly ? base.ask : tick.ask,
        changePct: prev ? (change / prev) * 100 : base.changePct,
        high: base.high != null ? Math.max(base.high, last) : undefined,
        low: base.low != null ? Math.min(base.low, last) : undefined,
      };
    }
    return out;
  }, [key, data, ticks]);
}

// Interest from every mounted component, unioned, so a watchlist and a chart
// don't overwrite each other's subscriptions.
const interestByOwner = new Map<string, { symbols: string[]; priority: number }>();
let lastInterest = "";
let lastMarketData: ReturnType<typeof getAdapter>["marketData"] | undefined;
let interestScheduled = false;

function pushInterest(): void {
  if (interestScheduled) return;
  interestScheduled = true;
  queueMicrotask(() => {
    interestScheduled = false;
    if (!hasAdapter()) return;
    const md = getAdapter().marketData;
    const owners = [...interestByOwner.values()].sort((a, b) => a.priority - b.priority);
    const union = [...new Set(owners.flatMap((owner) => owner.symbols))];
    const key = JSON.stringify(union);
    if (md === lastMarketData && key === lastInterest) return;
    lastMarketData = md;
    lastInterest = key;
    md.setSymbolInterest?.(union);
  });
}

/** Stream live prices for these symbols while the calling component is mounted. */
export function useMarketInterest(symbols: string[], priority: "chart" | "alerts" | "background" = "background"): void {
  const owner = useId();
  const key = JSON.stringify([...new Set(symbols.filter(Boolean))]);
  useEffect(() => {
    interestByOwner.set(owner, { symbols: JSON.parse(key) as string[], priority: priority === "chart" ? 0 : priority === "alerts" ? 1 : 2 });
    pushInterest();
    return () => {
      interestByOwner.delete(owner);
      pushInterest();
    };
  }, [owner, key, priority]);
}

/** Which provider is serving `symbol` right now (null until its history loads). */
export function useActiveProvider(symbol: string): string | null {  const subscribe = useCallback((onChange: () => void) => {
    if (!hasAdapter()) return () => undefined;
    return getAdapter().marketData.onActiveProviderChange?.(onChange) ?? (() => undefined);
  }, []);
  const read = useCallback(() => {
    if (!hasAdapter()) return null;
    const md = getAdapter().marketData;
    return md.getActiveProvider ? md.getActiveProvider(symbol) : (getAdapter().name ?? null);
  }, [symbol]);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Backup-servers failover, React side: when the active feed mode flips
 * (TV relay ↔ backup servers), the chart's candles came from the other
 * feed, so invalidate every candle query and let them reload from the
 * feed that is serving now. The data-layer switch itself happens in the
 * composite; this only makes the chart pick it up at once instead of
 * waiting for the staleness watchdog. No-op on adapters without modes
 * (demo).
 */
export function useBackupFailoverSync(): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!hasAdapter()) return;
    const md = getAdapter().marketData;
    if (!md.onFeedModeChange) return;
    // Every notification is a real flip (the composite only notifies on
    // a change), so every one refetches the candles from the new feed.
    return md.onFeedModeChange(() => {
      void qc.invalidateQueries({ queryKey: ["candles"] });
    });
  }, [qc]);
}

interface TvSubsession {
  id: string;
  session: string;
  "session-display"?: string;
}

interface TvSymbolInfo {
  timezone?: string;
  session?: string;
  session_display?: string;
  session_holidays?: string;
  subsessions?: TvSubsession[];
}

/**
 * A symbol's trading sessions from the relay's TradingView symbol info
 * (the regular session, the pre-market / post-market / night sub-sessions,
 * the holidays), for the legend's market status. Null until known, or when
 * TradingView does not know the symbol.
 */
export function useSymbolSessions(symbol: string): SymbolSessions | null {
  const { data } = useQuery({
    queryKey: ["market", "tv-sessions", symbol],
    enabled: getConfiguredProviders().includes("tvrelay"),
    queryFn: async (): Promise<SymbolSessions | null> => {
      const res = await fetch(`${relayBaseUrl()}/symbol?symbol=${encodeURIComponent(symbol)}`, { redirect: "error" });
      if (!res.ok) return null;
      const info = (await res.json()) as TvSymbolInfo;
      if (!info.timezone || !(info.session_display ?? info.session)) return null;
      const sub = (id: string) => {
        const s = info.subsessions?.find((x) => x.id === id);
        return s ? (s["session-display"] ?? s.session) : undefined;
      };
      return {
        timezone: info.timezone,
        session: (info.session_display ?? info.session)!,
        preMarket: sub("premarket"),
        postMarket: sub("postmarket"),
        night: sub("night"),
        holidays: info.session_holidays,
      };
    },
    staleTime: 6 * 60 * 60_000,
    retry: 1,
  });
  return data ?? null;
}
