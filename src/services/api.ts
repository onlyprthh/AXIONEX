import type { Quote } from "../adapter/types.ts";
import { getAdapter } from "../adapter/registry.ts";
import type {
  OrderModification,
  PositionModification,
  QuoteStats,
  SymbolSearchResponse,
} from "../adapter/types.ts";
import { uid } from "../lib/uid.ts";
import { getSupabaseUserId } from "./supabase.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import type { AccountMetricsResponse } from "./api/auth.ts";
import type {
  CreateJournalEntryInput,
  JournalEntriesResponse,
  JournalEntry,
  UpdateJournalEntryInput,
} from "./api/journal.ts";
import type { MarketDataCandlesPayload } from "./api/market-data.ts";
import type { Account, Candle, Order, PlaceOrderInput, Position, Symbol } from "./schemas.ts";

/**
 * Internal data facade.
 *
 * Everything in the terminal reads and writes through this object, and every
 * method here resolves against whatever adapter is installed (see
 * `src/adapter/`). Applications never implement this shape — they implement
 * the much smaller `OpenChartsAdapter` contract, and this layer maps it onto
 * the calls the UI has always made.
 *
 * Keeping the mapping in one place means the public contract can stay small and
 * stable while the internals are free to change.
 */

export const API_BASE = "";

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 0, code = "API_ERROR") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** Trading is optional in the contract; tell the caller plainly when it is absent. */
function trading() {
  const gateway = getAdapter().trading;
  if (!gateway) {
    throw new ApiError(
      "This OpenCharts adapter provides market data only — trading is not available.",
      501,
      "TRADING_UNSUPPORTED",
    );
  }
  return gateway;
}

// ── Storage-backed user data ──────────────────────────────
// Drawings, chart templates and journal entries go through the adapter's
// storage driver so an integrator can keep them with the user's account.

async function readJSON<T>(key: string, fallback: T): Promise<T> {
  const storage = getAdapter().storage;
  if (!storage) return fallback;
  try {
    const raw = await storage.get(key);
    if (raw == null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

async function writeJSON(key: string, value: unknown): Promise<void> {
  const storage = getAdapter().storage;
  if (!storage) return;
  try {
    await storage.set(key, JSON.stringify(value));
  } catch {
    // A full or unavailable store must not break the interaction that
    // triggered the write; the value simply does not persist.
  }
}

const DRAW_KEY = (symbol: string) => {
  const owner = getSupabaseUserId();
  return owner ? "oc_drawings_user_" + encodeURIComponent(owner) + "_" + symbol : "oc_drawings_" + symbol;
};
const JOURNAL_KEY = "oc_journal_entries";
const drawingWrites = new Map<string, Promise<unknown>>();
function mutateDrawingList(key: string, update: (list: DrawingLine[]) => DrawingLine[]): Promise<void> {
  const prior = drawingWrites.get(key) ?? Promise.resolve();
  const next = prior.catch(() => undefined).then(async () => {
    const list = await readJSON<DrawingLine[]>(key, []);
    await writeJSON(key, update(Array.isArray(list) ? list : []));
  });
  drawingWrites.set(key, next);
  void next.finally(() => { if (drawingWrites.get(key) === next) drawingWrites.delete(key); });
  return next;
}
const chartDrawings = {
  list: async (symbol: string): Promise<DrawingLine[]> => {
    const key = DRAW_KEY(symbol);
    await drawingWrites.get(key);
    const list = await readJSON<DrawingLine[]>(key, []);
    return Array.isArray(list) ? list : [];
  },
  save: async (symbol: string, _timeframe: string, drawing: DrawingLine) => {
    await mutateDrawingList(DRAW_KEY(symbol), (rows) => [...rows.filter((d) => d.id !== drawing.id), drawing]);
    return { saved: true };
  },
  remove: async (drawingId: string, symbol?: string) => {
    const keys = symbol ? [DRAW_KEY(symbol)] : (await api.getSymbols()).map((s) => DRAW_KEY(s.name));
    await Promise.all(keys.map((key) => mutateDrawingList(key, (rows) => rows.filter((d) => d.id !== drawingId))));
    return { deleted: true };
  },
  clear: async (symbol: string) => {
    await mutateDrawingList(DRAW_KEY(symbol), () => []);
    return { cleared: true };
  },
};

// ── Derived responses ─────────────────────────────────────

function metricsFrom(account: Account): AccountMetricsResponse {
  return {
    accountId: account.id,
    equity: account.equity,
    balance: account.balance,
    freeMargin: account.freeMargin,
    marginUsed: account.margin,
    floatingPnl: account.equity - account.balance,
    dailyPnl: 0,
    ddDaily: null,
    ddDailyMax: null,
    ddTotal: null,
    ddTotalMax: null,
    ddTrailing: null,
    ddTrailingMax: null,
    trailingDrawdownFloor: null,
    trailingDrawdownPeak: null,
    trailingDrawdownMode: null,
    trailingDrawdownTrailMode: null,
    trailingDrawdownFloorLocked: false,
    trailingDrawdownTrailToBreakeven: false,
    profitTargetPercent: null,
    profitTargetProgress: 0,
    minTradingDays: null,
    tradingDaysCompleted: 0,
    minDaysProgress: 0,
    status: account.status,
    phase: account.phase,
    highWaterMark: account.balance,
    startingBalance: account.template?.startingBalance ?? account.balance,
    currency: "USD",
    lastMarkTs: new Date().toISOString(),
  } as AccountMetricsResponse;
}

const candlesPayload = (candles: Candle[]): MarketDataCandlesPayload => ({
  candles: candles.map((c) => ({ ...c, timestamp: c.time * 1000 })),
  metadata: { isPartial: false, backfillQueued: false, historicalCoverageStart: null },
});

const DEMO_USER = {
  id: "demo-user",
  email: "demo@opencharts.dev",
  firstName: "Demo",
  lastName: "Trader",
  roles: ["trader"],
  status: "ACTIVE",
  createdAt: new Date().toISOString(),
};

type AuthResponse = { accessToken: string; refreshToken: string; user: typeof DEMO_USER };
const authResponse = (): AuthResponse => ({
  accessToken: "local",
  refreshToken: "local",
  user: DEMO_USER,
});

export const api = {
  // ── Session ──
  // OpenCharts ships no authentication: the host application owns identity and
  // decides what its adapter exposes. These keep the existing store happy.
  login: (_email: string, _password: string): Promise<AuthResponse> =>
    Promise.resolve(authResponse()),
  demoLogin: (): Promise<AuthResponse> => Promise.resolve(authResponse()),
  completeMfaLogin: (_token: string, _code: string): Promise<AuthResponse> =>
    Promise.resolve(authResponse()),
  logout: (_refreshToken?: string) => Promise.resolve({ success: true }),
  refreshToken: (_token: string) =>
    Promise.resolve({ accessToken: "local", refreshToken: "local" }),

  // ── Market data ──
  getSymbols: async (): Promise<Symbol[]> => getAdapter().marketData.getSymbols(),

  getCandles: async (
    symbol: string,
    timeframe: string,
    limit?: number,
    range?: { fromMs?: number; toMs?: number },
    signal?: AbortSignal,
  ): Promise<Candle[]> =>
    getAdapter().marketData.getCandles({
      symbol,
      timeframe,
      limit,
      fromMs: range?.fromMs,
      toMs: range?.toMs,
      signal,
    }),

  getCandlesWithMeta: async (
    symbol: string,
    timeframe: string,
    limit?: number,
    range?: { fromMs?: number; toMs?: number },
    signal?: AbortSignal,
  ): Promise<MarketDataCandlesPayload> =>
    api.getCandles(symbol, timeframe, limit, range, signal).then(candlesPayload),

  /**
   * Search instruments. Sources with an open universe search their providers;
   * a fixed-list source (the demo) is filtered locally.
   */
  searchSymbols: async (query: string, type?: string): Promise<SymbolSearchResponse> => {
    const md = getAdapter().marketData;
    if (md.searchSymbols) return md.searchSymbols(query, type);
    const q = query.trim().toLowerCase();
    const symbols = await md.getSymbols();
    return {
      errors: [],
      results: symbols
        .filter(
          (s) =>
            (!q || s.name.toLowerCase().includes(q) || (s.displayName ?? "").toLowerCase().includes(q)) &&
            (!type || s.category.toLowerCase() === type.toLowerCase()),
        )
        .map((s) => ({
          id: s.name,
          symbol: s.name,
          exchange: "",
          description: s.displayName ?? s.name,
          type: s.category.toLowerCase(),
          provider: "demo",
        })),
    };
  },

  /** Metadata for one symbol id; also makes it appear in getSymbols(). */
  resolveSymbol: async (symbol: string): Promise<Symbol | null> => {
    const md = getAdapter().marketData;
    if (md.resolveSymbol) return md.resolveSymbol(symbol);
    return (await md.getSymbols()).find((s) => s.name === symbol) ?? null;
  },

  /** Last price and day change. Without provider stats, derived from daily bars. */
  getQuoteStats: async (symbol: string): Promise<QuoteStats | null> => {
    const md = getAdapter().marketData;
    if (md.getQuoteStats) return md.getQuoteStats(symbol);
    const bars = await md.getCandles({ symbol, timeframe: "1d", limit: 2 });
    const today = bars[bars.length - 1];
    if (!today) return null;
    const quote = await md.getQuote?.(symbol);
    const last = quote && quote.bid > 0 ? (quote.bid + quote.ask) / 2 : today.close;
    const prevClose = bars.length > 1 ? bars[bars.length - 2]!.close : today.open;
    const change = last - prevClose;
    return {
      symbol,
      last,
      change,
      changePct: prevClose ? (change / prevClose) * 100 : 0,
      open: today.open,
      high: Math.max(today.high, last),
      low: Math.min(today.low, last),
      prevClose,
      volume: today.volume,
      provider: getAdapter().name ?? "adapter",
    };
  },

  getTick: async (symbol: string): Promise<Quote> => {
    const quote = await getAdapter().marketData.getQuote?.(symbol);
    return quote ?? { symbol, bid: 0, ask: 0, timestamp: Date.now() };
  },

  /** No calendar provider in the contract; hosts render their own if they have one. */
  getEconomicCalendar: (_currencies: string[], _from?: string, _to?: string) =>
    Promise.resolve([]),

  // ── Accounts ──
  // These are `async` so a missing gateway (or a throwing one) rejects rather
  // than throwing synchronously past the caller's .catch().
  getMyAccounts: async (): Promise<Account[]> => trading().getAccounts(),
  getAccountMetrics: async (accountId: string): Promise<AccountMetricsResponse> => {
    const accounts = await trading().getAccounts();
    const account = accounts.find((a) => a.id === accountId) ?? accounts[0];
    if (!account) throw new ApiError("No trading account available", 404, "NO_ACCOUNT");
    return metricsFrom(account);
  },

  // ── Trading ──
  getPositions: async (accountId: string): Promise<Position[]> =>
    trading().getPositions(accountId),
  getOrders: async (accountId: string, status?: string): Promise<Order[]> =>
    trading().getOrders(accountId, status),
  getClosedPositions: async (accountId: string, page = 1) =>
    trading().getClosedPositions(accountId, page),

  placeOrder: async (input: PlaceOrderInput): Promise<Order> => trading().placeOrder(input),
  modifyOrder: async (orderId: string, modification: OrderModification): Promise<Order> =>
    trading().modifyOrder(orderId, modification),
  cancelOrder: async (orderId: string) => {
    await trading().cancelOrder(orderId);
    return { success: true };
  },
  cancelAllOrders: async (accountId?: string) => {
    await trading().cancelAllOrders(accountId);
    return { success: true };
  },
  closePosition: async (positionId: string, quantity?: number) => {
    await trading().closePosition(positionId, quantity);
    return { success: true };
  },
  closeAllPositions: async (accountId?: string) => {
    await trading().closeAllPositions(accountId);
    return { success: true };
  },
  modifyPosition: async (
    positionId: string,
    modification: PositionModification,
  ): Promise<Position> => trading().modifyPosition(positionId, modification),

  // ── Chart persistence ──
  chartDrawings,
  getPreferences: (): Promise<Record<string, string> | null> => Promise.resolve(null),
  savePreferences: (_prefs: Record<string, string>) => Promise.resolve({ success: true }),

  // ── Trade journal ──
  getJournalEntries: async (
    accountId: string,
    opts?: { limit?: number; symbol?: string },
  ): Promise<JournalEntriesResponse> => {
    const all = await readJSON<JournalEntry[]>(JOURNAL_KEY, []);
    let entries = (Array.isArray(all) ? all : []).filter((e) => e.accountId === accountId);
    if (opts?.symbol) entries = entries.filter((e) => e.symbolName === opts.symbol);
    const total = entries.length;
    if (opts?.limit != null && opts.limit > 0) entries = entries.slice(0, opts.limit);
    return { entries, total };
  },
  createJournalEntry: async (data: CreateJournalEntryInput): Promise<JournalEntry> => {
    const entry: JournalEntry = {
      id: uid(),
      accountId: data.accountId,
      positionId: data.positionId ?? null,
      symbolName: data.symbolName ?? null,
      side: data.side ?? null,
      entryPrice: data.entryPrice ?? null,
      exitPrice: data.exitPrice ?? null,
      pnl: data.pnl ?? null,
      emotion: data.emotion ?? null,
      setupType: null,
      rating: data.rating ?? null,
      tags: data.tags ?? [],
      notes: data.notes ?? "",
      createdAt: new Date().toISOString(),
    };
    const all = await readJSON<JournalEntry[]>(JOURNAL_KEY, []);
    await writeJSON(JOURNAL_KEY, [entry, ...(Array.isArray(all) ? all : [])]);
    return entry;
  },
  updateJournalEntry: async (
    id: string,
    data: UpdateJournalEntryInput,
  ): Promise<JournalEntry | null> => {
    const all = await readJSON<JournalEntry[]>(JOURNAL_KEY, []);
    const list = Array.isArray(all) ? [...all] : [];
    const idx = list.findIndex((e) => e.id === id);
    if (idx < 0) return null;
    const updated: JournalEntry = {
      ...list[idx]!,
      ...(data.emotion !== undefined ? { emotion: data.emotion } : {}),
      ...(data.rating !== undefined ? { rating: data.rating } : {}),
      ...(data.tags !== undefined ? { tags: data.tags } : {}),
      ...(data.notes !== undefined ? { notes: data.notes } : {}),
    };
    list[idx] = updated;
    await writeJSON(JOURNAL_KEY, list);
    return updated;
  },
  deleteJournalEntry: async (id: string) => {
    const all = await readJSON<JournalEntry[]>(JOURNAL_KEY, []);
    const list = Array.isArray(all) ? all : [];
    await writeJSON(
      JOURNAL_KEY,
      list.filter((e) => e.id !== id),
    );
    return { success: true };
  },

};
