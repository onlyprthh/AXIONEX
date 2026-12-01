import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getAdapter, hasAdapter } from "../adapter/registry.ts";
import { api } from "./api";
import type { JournalEntriesResponse } from "./api/journal";
import type { MarketDataCandlesPayload } from "./api/market-data";
import type {
  Candle,
  ClosedPosition,
  Order,
  PlaceOrderInput,
  Position,
  Symbol,
} from "./schemas";

// ── Query Key Factories ─────────────────────────────────

export const queryKeys = {
  accounts: {
    all: ["accounts"] as const,
    mine: () => [...queryKeys.accounts.all, "mine"] as const,
    detail: (id: string) => [...queryKeys.accounts.all, id] as const,
    stats: (id: string) => [...queryKeys.accounts.all, id, "stats"] as const,
    ledger: (id: string, page: number) => [...queryKeys.accounts.all, id, "ledger", page] as const,
    equity: (id: string) => [...queryKeys.accounts.all, id, "equity"] as const,
  },
  trading: {
    positions: (accountId: string) => ["positions", accountId] as const,
    orders: (accountId: string, status?: string) => ["orders", accountId, status] as const,
    fills: (accountId: string, page: number) => ["fills", accountId, page] as const,
    closedPositions: (accountId: string, page: number) =>
      ["closedPositions", accountId, page] as const,
  },
  market: {
    symbols: ["symbols"] as const,
    candles: (symbol: string, tf: string) => ["candles", symbol, tf] as const,
    economicCalendar: (currencies: string[]) => ["economicCalendar", ...currencies] as const,
  },
} as const;

export function usePositions(accountId: string | null) {
  return useQuery<Position[]>({
    queryKey: queryKeys.trading.positions(accountId!),
    queryFn: () => api.getPositions(accountId!),
    enabled: !!accountId,
    // WS push (MarketDataBridge setQueryData) is the primary update path.
    // 10s staleTime prevents the cache from being considered stale during burst fills,
    // so rapid invalidations don't all trigger fresh fetches.
    // 30s refetchInterval is a safety-net sync in case a WS event is missed; it is
    // NOT the primary update mechanism and must not be lowered back to 2s.
    staleTime: 10_000,
    refetchInterval: 30_000,
    refetchOnWindowFocus: false,
  });
}

/** Cross-account total open position count */

export function useOrders(accountId: string | null, status?: string) {
  return useQuery<Order[]>({
    queryKey: queryKeys.trading.orders(accountId!, status),
    queryFn: () => api.getOrders(accountId!, status),
    enabled: !!accountId,
    staleTime: 10_000,
    refetchInterval: 30_000,
    refetchOnWindowFocus: false,
  });
}

export function useClosedPositions(accountId: string | null, page = 1) {
  return useQuery<{
    data: ClosedPosition[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  }>({
    queryKey: queryKeys.trading.closedPositions(accountId!, page),
    queryFn: () => api.getClosedPositions(accountId!, page),
    enabled: !!accountId,
    staleTime: 30_000,
  });
}

export function useSymbols() {
  // Open-universe sources grow their symbol list as symbols are resolved.
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!hasAdapter()) return;
    return getAdapter().marketData.onSymbolsChange?.(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.market.symbols });
    });
  }, [queryClient]);
  return useQuery<Symbol[]>({
    queryKey: queryKeys.market.symbols,
    queryFn: () => api.getSymbols(),
    staleTime: 5 * 60_000, // 5min
  });
}

export interface EconomicCalendarEvent {
  id: string;
  time: string;
  currency: string;
  impact: "low" | "medium" | "high";
  event: string;
  forecast?: string;
  previous?: string;
  actual?: string;
  country: string;
}

export function useEconomicCalendar(currencies: string[]) {
  return useQuery<EconomicCalendarEvent[]>({
    queryKey: queryKeys.market.economicCalendar(currencies),
    queryFn: async () => {
      const now = new Date();
      const from = new Date(now);
      from.setDate(from.getDate() - 14);
      const to = new Date(now);
      to.setDate(to.getDate() + 14);
      const res = await api.getEconomicCalendar(
        currencies,
        from.toISOString().split("T")[0],
        to.toISOString().split("T")[0],
      );
      return res as EconomicCalendarEvent[];
    },
    enabled: currencies.length > 0,
    staleTime: 10 * 60_000, // refresh every 10min
  });
}

function candleOptions(symbol: string, timeframe: string, limit?: number) {
  return queryOptions({
    queryKey: [...queryKeys.market.candles(symbol, timeframe), limit ?? "auto"],
    // React Query aborts this signal when the query is cancelled — a symbol
    // or timeframe switch, an unmount, a refetch of the same key — so the
    // in-flight history fetch stops instead of running on and delivering
    // stale bars (Phase 6 issue 3). The composite combines it with its own
    // latest-load-wins controller.
    queryFn: ({ signal }) => api.getCandlesWithMeta(symbol, timeframe, limit, undefined, signal),
    staleTime: 30_000,
    // Keep small previously visited chart windows available for fast returns.
    // Deep windows keep the existing shorter retention to limit memory.
    gcTime: limit != null && limit <= 500 ? 15 * 60_000 : 5 * 60_000,
    // No bars yet: keep trying every 5 s. A cold relay 502s the first
    // loads (a new TradingView session / rate limit), and the old
    // 5-minute interval left the chart blank until the next cycle — or
    // a click — while the watchlist already ticked. Once bars arrive the
    // interval goes back to 5 minutes (3 s while the window is partial),
    // exactly like the daily-history query's no-data refetch.
    refetchInterval: (query) => (!query.state.data?.candles.length ? 5_000 : query.state.data?.metadata?.isPartial ? 3_000 : 5 * 60_000),
  });
}

export function useCandles(symbol: string, timeframe: string, limit?: number) {
  return useQuery({
    ...candleOptions(symbol, timeframe, limit),
    select: (data) => data.candles as Candle[],
    // Keep previously-fetched candles visible while a new depth query (different
    // limit in the key) is in-flight. Without this, switching from firstPaint
    // → deep limit causes a momentary empty array, which lets a live WS candle
    // paint as the only bar before history arrives.
    // Only for the same symbol and timeframe: another chart's candles would
    // stand in for this one's, and its first live price would be merged into
    // their last bar (a huge red / green candle until the history arrives).
    placeholderData: (prev, prevQuery) => {
      const k = prevQuery?.queryKey;
      return k && k[1] === symbol && k[2] === timeframe ? prev : undefined;
    },
  });
}

/**
 * Give the first window a chance to arrive on a slow connection before
 * deepening. Re-entering a cached view uses its deep window immediately.
 */
export function useChartHistoryState(symbol: string, timeframe: string, firstLimit: number, deepLimit: number, enabled = true): { data: MarketDataCandlesPayload | undefined; loading: boolean } {
  const client = useQueryClient();
  const [deepenedFor, setDeepenedFor] = useState<string | null>(null);
  const key = JSON.stringify([symbol, timeframe]);
  const deepOptions = candleOptions(symbol, timeframe, deepLimit);
  const cachedDeep = client.getQueryData(deepOptions.queryKey);
  const deep = useQuery({
    ...deepOptions,
    enabled: enabled && (deepenedFor === key || !!cachedDeep?.candles.length),
    refetchInterval: (query) => {
      // No bars yet: keep trying every 5 s (same first-load recovery as
      // the first window — a failed first load must not sit blank until
      // the 5-minute cycle).
      if (!query.state.data?.candles.length) return 5_000;
      const metadata = query.state.data?.metadata;
      if (metadata?.isPartial) return 3_000;
      const shortfall = metadata?.historyShortfall;
      if (shortfall && shortfall.retryPossible !== false && shortfall.baseLimit != null && shortfall.baseRequested <= shortfall.baseLimit && query.state.dataUpdateCount < 4) return Math.max(65_000, metadata?.historyCooldownMs ?? 0);
      return 5 * 60_000;
    },
  });
  const hasDeep = !!deep.data?.candles.length;
  const first = useQuery({ ...candleOptions(symbol, timeframe, firstLimit), enabled: enabled && !hasDeep });
  const hasFirst = !!first.data?.candles.length;
  useEffect(() => {
    if (!enabled || !hasFirst || hasDeep || deepenedFor === key || firstLimit === deepLimit) return;
    // Start the deeper request at the next paint opportunity, only after
    // the first window has arrived. No fixed 400 ms sleep.
    const frame = window.requestAnimationFrame(() => setDeepenedFor(key));
    return () => window.cancelAnimationFrame(frame);
  }, [enabled, hasFirst, hasDeep, deepenedFor, key, firstLimit, deepLimit]);
  const loading = deep.isFetching || first.isFetching;
  if (deep.data && first.data && deep.data.metadata.historyProvider === first.data.metadata.historyProvider && deep.data.candles.length < first.data.candles.length) {
    const shortfall = deep.data.metadata.historyShortfall;
    const firstBar = first.data.candles[0];
    const lastBar = first.data.candles.at(-1);
    return { data: { ...first.data, metadata: { ...first.data.metadata,
      historyCooldownMs: deep.data.metadata.historyCooldownMs,
      historyShortfall: shortfall ? { ...shortfall, loaded: first.data.candles.length,
        oldestLoaded: firstBar ? firstBar.time * 1000 : undefined,
        newestLoaded: lastBar ? lastBar.time * 1000 : undefined } : null } }, loading };
  }
  return { data: hasDeep ? deep.data : first.data, loading };
}

export function useChartHistory(symbol: string, timeframe: string, firstLimit: number, deepLimit: number): MarketDataCandlesPayload | undefined {
  return useChartHistoryState(symbol, timeframe, firstLimit, deepLimit).data;
}

export function useAccountMetrics(accountId: string | null) {
  return useQuery({
    queryKey: ["account-metrics", accountId] as const,
    queryFn: () => api.getAccountMetrics(accountId!),
    enabled: !!accountId,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

export function usePlaceOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PlaceOrderInput) => api.placeOrder(input),
    onSuccess: (_data, vars) => {
      // Optimistically refetch orders and positions
      qc.invalidateQueries({
        queryKey: queryKeys.trading.orders(vars.accountId),
      });
      qc.invalidateQueries({
        queryKey: queryKeys.trading.positions(vars.accountId),
      });
      qc.invalidateQueries({
        queryKey: queryKeys.accounts.detail(vars.accountId),
      });
    },
  });
}

export function useCancelOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId }: { orderId: string; accountId: string }) => api.cancelOrder(orderId),
    onMutate: async ({ orderId, accountId }) => {
      // Optimistic update: remove order from list
      await qc.cancelQueries({ queryKey: queryKeys.trading.orders(accountId) });
      const prev = qc.getQueryData<Order[]>(queryKeys.trading.orders(accountId));
      if (prev) {
        qc.setQueryData(
          queryKeys.trading.orders(accountId),
          prev.map((o) => (o.id === orderId ? { ...o, status: "CANCELLED" } : o)),
        );
      }
      return { prev };
    },
    onError: (_err, { accountId }, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKeys.trading.orders(accountId), ctx.prev);
    },
    onSettled: (_data, _err, { accountId }) => {
      qc.invalidateQueries({ queryKey: queryKeys.trading.orders(accountId) });
    },
  });
}

export function useClosePosition() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      positionId,
      quantity,
    }: {
      positionId: string;
      accountId: string;
      quantity?: number;
    }) => api.closePosition(positionId, quantity),
    onSuccess: (_data, { accountId }) => {
      qc.invalidateQueries({
        queryKey: queryKeys.trading.positions(accountId),
      });
      qc.invalidateQueries({ queryKey: queryKeys.accounts.detail(accountId) });
      qc.invalidateQueries({ queryKey: ["fills", accountId] });
    },
  });
}

export function useCloseAllPositions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) => api.closeAllPositions(accountId),
    onSuccess: (_data, accountId) => {
      qc.invalidateQueries({
        queryKey: queryKeys.trading.positions(accountId),
      });
      qc.invalidateQueries({ queryKey: queryKeys.accounts.detail(accountId) });
    },
  });
}

export function useJournalEntries(accountId: string | null, opts?: { symbol?: string }) {
  return useQuery<JournalEntriesResponse>({
    queryKey: ["journal", accountId, opts?.symbol] as const,
    queryFn: () => api.getJournalEntries(accountId!, { limit: 100, symbol: opts?.symbol }),
    enabled: !!accountId,
    staleTime: 10_000,
  });
}

export function useCreateJournalEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Parameters<typeof api.createJournalEntry>[0]) =>
      api.createJournalEntry(data),
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ["journal", vars.accountId] }),
  });
}

export function useUpdateJournalEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...data
    }: {
      id: string;
      accountId: string;
      emotion?: string;
      rating?: number;
      tags?: string[];
      notes?: string;
    }) => api.updateJournalEntry(id, data),
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ["journal", vars.accountId] }),
  });
}

export function useDeleteJournalEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; accountId: string }) => api.deleteJournalEntry(id),
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ["journal", vars.accountId] }),
  });
}

