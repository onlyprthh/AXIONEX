import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getAdapter, hasAdapter, onAdapterChange } from "../adapter/registry.ts";
import { api } from "../services/api.ts";
import type { Candle, Symbol } from "../services/schemas.ts";
import { useTradingStore } from "../services/store.tsx";
import { getConfiguredProviders } from "./config.ts";
import { isAggregateListingExchange, selectCanonicalListingExchange } from "./exchangeLabel.ts";
import { TV_RELAY_PROVIDER_ID, relayBaseUrl } from "./feeds/tvRelayAdapter.ts";
import { readLastKnownStats, writeLastKnownStats } from "./lastKnownStats.ts";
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
 * First-load stagger: the first stats batch must settle before the
 * per-symbol resolves and daily history fire. On mount the app used to
 * fire ~21 concurrent TradingView sessions in the relay (16 /symbol
 * resolves, daily history, chart history, stats, WS), which serialize
 * at ~3.5–6s each — the rows landed at 20–45s. Deferring the resolves
 * and history until the stats batch has landed leaves ~3 sessions in
 * the initial burst, so the rows' /quotes is not queued behind ~18
 * other sessions. The flag flips on first settle (success or final
 * failure), so a dead feed never blocks the resolves forever.
 *
 * Priming is per symbol, not global: a watchlist switch brings symbols
 * no batch has covered yet, and those stay gated behind the new list's
 * stats batch even though the first load primed the old list. A global
 * flag reset in an effect would race the child effects (they run first),
 * so the gate reads the primed set at render time instead.
 */
let statsPrimed = false;
const primedSymbols = new Set<string>();
const statsPrimedListeners = new Set<() => void>();
function markStatsPrimed(symbols?: readonly string[]): void {
  for (const s of symbols ?? []) primedSymbols.add(s);
  statsPrimed = true;
  for (const listener of [...statsPrimedListeners]) listener();
}
/** Re-arm the first-load stagger (test seam). */
function resetStatsPrimed(): void {
  statsPrimed = false;
  primedSymbols.clear();
  for (const listener of [...statsPrimedListeners]) listener();
}
/** Test seam: re-arm the first-load stagger. */
export function resetStatsPrimedForTests(): void {
  resetStatsPrimed();
}
export function useStatsPrimed(symbol?: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      statsPrimedListeners.add(onChange);
      return () => {
        statsPrimedListeners.delete(onChange);
      };
    },
    () => (symbol ? primedSymbols.has(symbol) : statsPrimed),
    () => (symbol ? primedSymbols.has(symbol) : statsPrimed),
  );
}

/** The feed mode the adapter is serving under right now ("relay" / "backup" / null). */
function currentFeedMode(): string | null {
  if (!hasAdapter()) return null;
  return getAdapter().marketData.getFeedMode?.() ?? null;
}

/**
 * Symbol Search, TradeX-style: one row per instrument with a badge per
 * source that offers it. 70 ms debounce and sequence numbers, so an older
 * answer that arrives late is dropped (TradeX `symbol_search.js`).
 *
 * Live mode asks the composite's `searchInstruments` (feed index for an
 * empty query, every provider for a query). Adapters without it fall back to
 * the existing provider search, grouped the same way.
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
  // Fixed-list adapter: the existing search, grouped the same way.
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
  const primed = useStatsPrimed(id);
  const { data, isLoading, error } = useQuery({
    queryKey: ["market", "resolve", id, provider],
    queryFn: () => api.resolveSymbol(id),
    // Deferred until the first stats batch lands (see useStatsPrimed):
    // a resolve is a TradingView session in the relay, and 16 of them
    // fired on mount used to queue the rows' /quotes behind them. The
    // rows fall back to the 3-digit precision heuristic meanwhile, so
    // nothing looks wrong while waiting.
    enabled: !!id && primed,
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
 *
 * Resilience — a 1200-bar history fetched right after the first stats
 * batch lands inside the first-load burst, and the relay's TradingView
 * connection rate-limits there (HTTP 502 "WebSocket error: Unexpected
 * server response: 429"). With `retry: 1` and no refetch, the query
 * then sat in error state for the whole 10-minute stale window while
 * the chart's own history — which refetches on an interval — recovered
 * in seconds, so the details card showed "needs daily history" even
 * though the chart had daily candles. So: retry 3 with exponential
 * backoff, and keep refetching every 5s while there are still no bars
 * (the same pattern the chart's candle queries use). The moment the
 * relay recovers, the panel fills in. Once bars arrive the interval
 * stops; daily bars don't move intraday.
 */
export function useSymbolDaily(symbol: string): {
  bars: Candle[];
  loading: boolean;
  /** The last load error, or null — the panel shows a retry affordance for it. */
  error: string | null;
  refetch: () => void;
} {
  const provider = useActiveProvider(symbol);
  const primed = useStatsPrimed(symbol);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["market", "daily", symbol, provider],
    queryFn: () => api.getCandles(symbol, "1d", 1200),
    // Deferred like the resolves: a 1200-bar history is a TradingView
    // session, and the first stats batch goes ahead of it.
    enabled: !!symbol && primed,
    staleTime: 10 * 60_000,
    retry: 3,
    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 8000),
    refetchInterval: (query) => (query.state.data?.length ? false : 5000),
  });
  return {
    bars: data ?? [],
    loading: isLoading,
    error: error ? (error as Error).message : null,
    refetch: () => void refetch(),
  };
}

/**
 * Last price and day change for a list of symbols (watchlist columns, symbol
 * details). Polled every 10s; `last` and the change follow live ticks between
 * polls.
 *
 * First-load behaviour: while the first poll is pending, the hook serves
 * the last-known stats cached from the previous successful poll (see
 * lastKnownStats.ts), flagged via `lastKnown` so the UI labels them —
 * never presented as live, and cleared the moment fresh stats arrive.
 * The first settle (success or final failure) also primes the
 * first-load stagger (see useStatsPrimed).
 *
 * Freshness is per symbol: `placeholderData` carries the previous list's
 * batch across a watchlist switch, and that batch covers none of the new
 * symbols — so a symbol counts as fresh only when `data` itself carries
 * it, and every other symbol falls back to the last-known cache instead
 * of rendering empty. The cache is time-bounded (10 minutes) and
 * re-read whenever the requested symbols or the serving feed change.
 */
export const LAST_KNOWN_MAX_AGE_MS = 10 * 60_000;

export function useQuoteStats(symbols: string[]): {
  stats: Record<string, QuoteStats>;
  /** True when `stats` are last-known (cached) values shown while the first poll is pending. */
  lastKnown: boolean;
  /** The first stats-poll failure message, or null — surfaced, never swallowed. */
  error: string | null;
} {
  const key = useMemo(() => [...new Set(symbols)].sort(), [symbols]);
  const keyJson = JSON.stringify(key);
  const feedMode = useFeedMode();
  // Re-read the last-known cache whenever the requested symbols or the
  // serving feed change — a mount-once read kept serving the previous
  // list's (or feed's) cache after a switch.
  const [cacheState, setCacheState] = useState(() => ({ keyJson, feedMode, cached: readLastKnownStats() }));
  if (cacheState.keyJson !== keyJson || cacheState.feedMode !== feedMode) {
    setCacheState({ keyJson, feedMode, cached: readLastKnownStats() });
  }
  const { cached } = cacheState;
  const [statsError, setStatsError] = useState<string | null>(null);
  const { data, status, isPlaceholderData } = useQuery({
    // The feed mode is part of the key: relay and backup stats are never
    // interchangeable, and flipping feeds must not reuse the other feed's
    // rows (the feed-mode gate in lastKnownStats.ts stays as well).
    queryKey: ["market", "stats", feedMode, ...key],
    queryFn: async () => {
      const settled = await Promise.allSettled(key.map((s) => api.getQuoteStats(s)));
      const out: Record<string, QuoteStats> = {};
      let firstError: string | null = null;
      settled.forEach((r, i) => {
        if (r.status === "fulfilled" && r.value) out[key[i]!] = r.value;
        else if (r.status === "rejected" && firstError === null) {
          firstError = r.reason instanceof Error ? r.reason.message : String(r.reason);
        }
      });
      setStatsError(firstError);
      return out;
    },
    enabled: key.length > 0,
    refetchInterval: STATS_POLL_MS,
    staleTime: STATS_POLL_MS / 2,
    placeholderData: (prev) => prev,
  });

  // The first stats batch has settled (or finally failed): the deferred
  // resolves and history may fire now. Placeholder data does not count:
  // while the new list's batch is still in flight the carried-over batch
  // reads as "success", and marking primed on it would fire the new
  // resolves before the new batch lands.
  useEffect(() => {
    if (status !== "pending" && !isPlaceholderData) markStatsPrimed(key);
  }, [status, isPlaceholderData, key]);

  // Cache every successful poll so the next cold load has real
  // last-known prices to show while the first poll is pending.
  useEffect(() => {
    if (data && Object.keys(data).length > 0) writeLastKnownStats(data, currentFeedMode());
  }, [data]);

  const ticks = useTradingStore((s) => s.ticks);
  // Serve the last-known cache only while no fresh data exists for these
  // symbols, and only when it was saved under the feed mode serving now.
  // The cache is time-bounded: entries older than LAST_KNOWN_MAX_AGE_MS
  // are dropped instead of sticking as a "last known — updating…" banner
  // on a dead poll (savedAt was written but never read).
  const mode = currentFeedMode();
  const usableCache = useMemo(() => {
    if (!cached) return {};
    // eslint-disable-next-line react-hooks/purity -- the cache's age is render-time data: it is evaluated when the stats are read, exactly like the health chip.
    if (cached.savedAt > 0 && Date.now() - cached.savedAt > LAST_KNOWN_MAX_AGE_MS) return {};
    if (cached.feedMode != null && mode != null && cached.feedMode !== mode) return {};
    const out: Record<string, QuoteStats> = {};
    for (const s of key) {
      const c = cached.stats[s];
      if (c) out[s] = c;
    }
    return out;
  }, [cached, key, mode]);
  const { merged, lastKnown } = useMemo(() => {
    const out: Record<string, QuoteStats> = {};
    let stale = false;
    for (const s of key) {
      // Freshness is per symbol: a carried-over placeholder batch for a
      // previous list covers none of these symbols, so each symbol falls
      // back to its own last-known entry instead of rendering empty.
      const base = data?.[s] ?? usableCache[s];
      if (!base) continue;
      const fromCache = data?.[s] == null;
      const tick = ticks[s];
      // A stored tick can be arbitrarily old after a disconnect — never
      // merge one older than 60 s (same line as the health chip).
      const tickFresh =
        !!tick &&
        tick.bid > 0 &&
        (!tick.source || tick.source === base.provider) &&
        // eslint-disable-next-line react-hooks/purity -- freshness is render-time data: the tick's age is evaluated when the stats are read, exactly like the health chip.
        Date.now() - (tick.timestamp < 1e12 ? tick.timestamp * 1000 : tick.timestamp) <= 60_000;
      if (!tickFresh) {
        // Cached stats are returned verbatim (no tick merge): a ticking
        // price would contradict the "last known" label.
        if (fromCache) stale = true;
        out[s] = base;
        continue;
      }
      // A fresh live tick proves the feed is live even when the stats
      // poll is down, so a tick-merged cached row never carries the
      // stale banner either — its price moves with the live tick.
      const last = (tick.bid + tick.ask) / 2;
      // Re-derive the change from the reference close, so it moves with the price.
      // When the feed carries neither a reference close nor a change (the
      // relay omits ch/chp and prev_close_price), the change stays unknown —
      // never NaN (`last - undefined`) and never an invented 0.
      const prev = base.prevClose ?? (base.change != null ? base.last - base.change : undefined);
      const change = prev != null ? last - prev : undefined;
      const changePct =
        prev != null && prev !== 0 && change != null ? (change / prev) * 100 : base.changePct;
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
        changePct,
        high: base.high != null ? Math.max(base.high, last) : undefined,
        low: base.low != null ? Math.min(base.low, last) : undefined,
      };
    }
    return { merged: out, lastKnown: stale };
  }, [key, data, ticks, usableCache]);
  return { stats: merged, lastKnown, error: statsError };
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
    // Record the dedup AFTER the call succeeds. The old order recorded
    // it first, so a throw inside setSymbolInterest wedged the interest
    // permanently — the relay was never contacted again — until some
    // owner changed the union. A failed push stays retryable.
    try {
      md.setSymbolInterest?.(union);
    } catch (err) {
      console.error("[market] setSymbolInterest threw; the next interest change retries it", err);
      return;
    }
    lastMarketData = md;
    lastInterest = key;
  });
}

/** Stream live prices for these symbols while the calling component is mounted. */
export function useMarketInterest(symbols: string[], priority: "chart" | "alerts" | "background" = "background"): void {
  const owner = useId();
  const key = JSON.stringify([...new Set(symbols.filter(Boolean))]);
  useEffect(() => {
    interestByOwner.set(owner, { symbols: JSON.parse(key) as string[], priority: priority === "chart" ? 0 : priority === "alerts" ? 1 : 2 });
    pushInterest();
    // An adapter swap (re-mount, mid-session replacement) must re-apply
    // the interest to the new adapter: the dedup above compares against
    // the previous adapter, so a swap already re-pushes, but only if a
    // push runs — nothing else re-runs on a swap, so listen for it here.
    const offAdapter = onAdapterChange(() => pushInterest());
    return () => {
      offAdapter();
      interestByOwner.delete(owner);
      pushInterest();
    };
  }, [owner, key, priority]);
}

/** Which feed is serving prices right now ("relay" or "backup"), live: re-reads when the switch flips. */
export function useFeedMode(): "relay" | "backup" {
  const subscribe = useCallback((onChange: () => void) => {
    // An adapter swap must re-read the mode from the new adapter: the
    // feed-mode listener belongs to the old adapter, so subscribe to
    // swaps too (the same pattern useMarketInterest already uses).
    const offAdapter = onAdapterChange(() => onChange());
    if (!hasAdapter()) return offAdapter;
    const offFeed = getAdapter().marketData.onFeedModeChange?.(onChange) ?? (() => undefined);
    return () => {
      offFeed();
      offAdapter();
    };
  }, []);
  const read = useCallback(() => {
    if (!hasAdapter()) return "relay" as const;
    return getAdapter().marketData.getFeedMode?.() ?? ("relay" as const);
  }, []);
  return useSyncExternalStore(subscribe, read, read);
}

/** Which provider is serving `symbol` right now (null until its history loads). */
export function useActiveProvider(symbol: string): string | null {  const subscribe = useCallback((onChange: () => void) => {
    // As in useFeedMode: an adapter swap re-reads from the new adapter.
    const offAdapter = onAdapterChange(() => onChange());
    if (!hasAdapter()) return offAdapter;
    const offProvider = getAdapter().marketData.onActiveProviderChange?.(onChange) ?? (() => undefined);
    return () => {
      offProvider();
      offAdapter();
    };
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
 * waiting for the staleness watchdog. No-op on adapters without modes.
 */
export function useBackupFailoverSync(): void {
  const qc = useQueryClient();
  // The adapter can be swapped mid-session (re-mount, replacement): the
  // feed-mode listener is bound to the adapter captured at mount, so
  // re-bind when the adapter changes instead of keeping the stale one.
  const [adapterGen, setAdapterGen] = useState(0);
  useEffect(() => onAdapterChange(() => setAdapterGen((n) => n + 1)), []);
  useEffect(() => {
    if (!hasAdapter()) return;
    const md = getAdapter().marketData;
    if (!md.onFeedModeChange) return;
    // Every notification is a real flip (the composite only notifies on
    // a change), so every one refetches from the new feed. The candles
    // came from the other feed — and so did the stats and resolves, so
    // all three invalidate; the stats key carries the feed mode, so the
    // old feed's rows are never reused as the new feed's.
    return md.onFeedModeChange(() => {
      void qc.invalidateQueries({ queryKey: ["candles"] });
      void qc.invalidateQueries({ queryKey: ["market", "stats"] });
      void qc.invalidateQueries({ queryKey: ["market", "resolve"] });
    });
  }, [qc, adapterGen]);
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
  // Sessions come from the relay's TradingView symbol info — only while
  // the relay is the active feed. In backup mode the relay is not
  // serving, so no relay request is made at all (null, honestly).
  // Deferred like the resolves: the /symbol fetch is a TradingView
  // session, and the first stats batch goes ahead of it.
  const primed = useStatsPrimed(symbol);
  const feedMode = useFeedMode();
  const { data } = useQuery({
    queryKey: ["market", "tv-sessions", symbol],
    enabled: getConfiguredProviders().includes("tvrelay") && primed && feedMode === "relay",
    queryFn: async (): Promise<SymbolSessions | null> => {
      // A-018 live-failures: the relay enforces auth on every route
      // except /health — without the secret this fetch 401s and the
      // countdown sessions (the session-breaks fallback when symbol
      // metadata never arrives) are always null.
      const relaySecret = import.meta.env.VITE_TV_RELAY_SECRET?.trim() || undefined;
      const res = await fetch(`${relayBaseUrl()}/symbol?symbol=${encodeURIComponent(symbol)}`, {
        redirect: "error",
        ...(relaySecret ? { headers: { "X-Relay-Secret": relaySecret } } : {}),
      });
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
