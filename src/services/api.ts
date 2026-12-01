import type { Quote, StorageDriver } from "../adapter/types.ts";
import { getAdapter, hasAdapter } from "../adapter/registry.ts";
import type {
  HistoryShortfall,
  OrderModification,
  PositionModification,
  QuoteStats,
  SymbolSearchResponse,
} from "../adapter/types.ts";
import { uid } from "../lib/uid.ts";
import { workspaceDrawingKey, workspaceScope } from "./workspace-scope.ts";
import { drawingsEqual } from "../lib/drawing-equals.ts";
import { getLockManager } from "../lib/web-locks.ts";
import {
  getJournalEntries,
  journalCollection,
  journalEntryToRow,
  loadJournal,
} from "./persistence.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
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

/** Account risk-rule metrics, as the challenge-level lines read them. */
export interface AccountMetricsResponse {
  accountId: string;
  equity: number;
  balance: number;
  freeMargin: number;
  marginUsed: number;
  floatingPnl: number;
  dailyPnl: number;
  ddDaily: number | null;
  ddDailyMax: number | null;
  ddTotal: number | null;
  ddTotalMax: number | null;
  ddTrailing: number | null;
  ddTrailingMax: number | null;
  trailingDrawdownFloor: number | null;
  trailingDrawdownPeak: number | null;
  trailingDrawdownMode: string | null;
  trailingDrawdownTrailMode: string | null;
  trailingDrawdownFloorLocked: boolean;
  trailingDrawdownTrailToBreakeven: boolean;
  profitTargetPercent: number | null;
  profitTargetProgress: number;
  minTradingDays: number | null;
  tradingDaysCompleted: number;
  minDaysProgress: number;
  status: string;
  phase: string | null;
  highWaterMark: number | null;
  startingBalance: number;
  currency: string;
  lastMarkTs: string | null;
}

/** A trade-journal entry (persisted through the central persistence layer). */
export interface JournalEntry {
  id: string;
  accountId: string;
  positionId?: string | null;
  symbolName?: string | null;
  side?: "BUY" | "SELL" | string | null;
  entryPrice?: number | null;
  exitPrice?: number | null;
  pnl?: number | null;
  emotion?: string | null;
  setupType?: string | null;
  rating?: number | null;
  tags: string[];
  notes: string;
  createdAt: string;
}

export interface JournalEntriesResponse {
  entries: JournalEntry[];
  total: number;
}

export interface CreateJournalEntryInput {
  accountId: string;
  positionId?: string;
  symbolName?: string;
  side?: string;
  entryPrice?: number;
  exitPrice?: number;
  pnl?: number;
  emotion?: string;
  rating?: number;
  tags?: string[];
  notes?: string;
}

export interface UpdateJournalEntryInput {
  emotion?: string;
  rating?: number;
  tags?: string[];
  notes?: string;
}

/** One history candle, as the chart-history query returns it. */
export interface MarketDataCandle {
  time: number;
  timestamp: number | string;
  open: number;
  high: number;
  low: number;
  close: number;
  // Absent when the feed carries no volume — never 0 by default.
  volume?: number;
}

export interface MarketDataCandleMetadata {
  historicalCoverageStart: number | null;
  isPartial: boolean;
  backfillQueued: boolean;
  /**
   * The history load came back shorter than asked for (a custom interval
   * built from finer bars hitting the provider's per-request cap). Null
   * when the window is complete. Deliberately separate from `isPartial`:
   * a capped window is permanent, not a backfill in progress, so it must
   * not trigger the 3 s partial-data refetch.
   */
  historyShortfall?: HistoryShortfall | null;
  /** Actual venue that returned these candles, when the adapter reports it. */
  historyProvider?: string;
  /**
   * Milliseconds until the shortfall's provider may be tried again for new
   * history (a rate-limit cooldown), 0 / null when it is not cooling down.
   * The diagnostic shows this honestly instead of a spinner while the
   * engine waits. Absent when the source does not cool providers down.
   */
  historyCooldownMs?: number | null;
}

export interface MarketDataCandlesPayload {
  candles: MarketDataCandle[];
  metadata: MarketDataCandleMetadata;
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

type DrawingStorageFailure = "corrupted" | "unavailable" | "permission-denied" | "capacity-exhausted";
type DrawingRead =
  | { status: "found"; rows: DrawingLine[] }
  | { status: "not-found" }
  | { status: DrawingStorageFailure };

const drawingStorageMessages: Record<DrawingStorageFailure, string> = {
  corrupted: "Drawing storage is corrupted",
  unavailable: "Drawing storage is unavailable",
  "permission-denied": "Access to drawing storage was denied",
  "capacity-exhausted": "Drawing storage capacity was exhausted",
};

function storageFailure(error: unknown): DrawingStorageFailure {
  if (typeof error === "object" && error && "name" in error) {
    if (error.name === "SecurityError" || error.name === "NotAllowedError") return "permission-denied";
    if (error.name === "QuotaExceededError") return "capacity-exhausted";
  }
  return "unavailable";
}

function isStoredDrawing(value: unknown): value is DrawingLine {
  if (!value || typeof value !== "object") return false;
  const drawing = value as Partial<DrawingLine>;
  return typeof drawing.id === "string" && typeof drawing.type === "string";
}

async function readDrawingList(storage: StorageDriver | undefined, key: string): Promise<DrawingRead> {
  if (!storage) return { status: "unavailable" };
  let raw: string | null;
  try {
    raw = await storage.get(key);
  } catch (error) {
    return { status: storageFailure(error) };
  }
  if (raw === null) return { status: "not-found" };
  try {
    const rows: unknown = JSON.parse(raw);
    return Array.isArray(rows) && rows.every(isStoredDrawing)
      ? { status: "found", rows }
      : { status: "corrupted" };
  } catch {
    return { status: "corrupted" };
  }
}

const drawingWrites = new Map<string, Promise<void>>();
type DrawingMutation = {
  update: (rows: DrawingLine[]) => DrawingLine[] | null;
  resolve: (ok: boolean) => void;
};
const drawingBatches = new Map<string, { storage: StorageDriver | undefined; jobs: DrawingMutation[] }>();

/** Coalesce same-turn mutations under a single cross-tab lock and storage commit. */
function mutateDrawingList(key: string, update: DrawingMutation["update"]): Promise<boolean> {
  const storage = getAdapter().storage;
  return new Promise((resolve) => {
    const queued = drawingBatches.get(key);
    if (queued && queued.storage === storage) {
      queued.jobs.push({ update, resolve });
      return;
    }
    const jobs: DrawingMutation[] = [{ update, resolve }];
    const batch = { storage, jobs };
    drawingBatches.set(key, batch);
    const removeBatch = () => {
      if (drawingBatches.get(key) === batch) drawingBatches.delete(key);
    };
    const apply = async () => {
      removeBatch();
      const result = await readDrawingList(storage, key);
      if (!storage || (result.status !== "found" && result.status !== "not-found")) {
        jobs.forEach((job) => job.resolve(false));
        return;
      }
      let rows = result.status === "found" ? result.rows : [];
      const applied: DrawingMutation[] = [];
      for (const job of jobs) {
        try {
          const next = job.update(rows);
          if (next === null) job.resolve(false);
          else {
            rows = next;
            applied.push(job);
          }
        } catch {
          job.resolve(false);
        }
      }
      if (!applied.length) return;
      await storage.set(key, JSON.stringify(rows));
      applied.forEach((job) => job.resolve(true));
    };
    const next = (drawingWrites.get(key) ?? Promise.resolve()).then(() => {
      const locks = getLockManager();
      return locks ? locks.request(key, apply) : apply();
    }).catch(() => {
      removeBatch();
      jobs.forEach((job) => job.resolve(false));
    });
    drawingWrites.set(key, next);
    void next.then(() => {
      if (drawingWrites.get(key) === next) drawingWrites.delete(key);
    });
  });
}
const chartDrawings = {
  list: async (symbol: string): Promise<DrawingLine[]> => {
    const key = workspaceDrawingKey(symbol);
    const storage = getAdapter().storage;
    await drawingWrites.get(key);
    const result = await readDrawingList(storage, key);
    if (result.status === "found") return result.rows;
    if (result.status === "not-found") return [];
    throw new ApiError(drawingStorageMessages[result.status], 0, result.status);
  },
  save: async (symbol: string, _timeframe: string, drawing: DrawingLine) => {
    const saved = await mutateDrawingList(workspaceDrawingKey(symbol), (rows) => [...rows.filter((d) => d.id !== drawing.id), drawing]);
    return { saved };
  },
  saveMany:async(symbol:string,_timeframe:string,drawings:DrawingLine[])=>{
    const saved=await mutateDrawingList(workspaceDrawingKey(symbol),rows=>{const byId=new Map(rows.map(d=>[d.id,d]));for(const drawing of drawings)byId.set(drawing.id,drawing);return [...byId.values()];});
    return {saved};
  },
  removeMany:async(symbol:string,ids:ReadonlySet<string>)=>{
    const deleted=await mutateDrawingList(workspaceDrawingKey(symbol),rows=>rows.filter(d=>!ids.has(d.id)));
    return {deleted};
  },
  remove: async (drawingId: string, symbol?: string) => {
    const scope = workspaceScope();
    const symbols = symbol ? [symbol] : (await api.getSymbols()).map((s) => s.name);
    const keys = symbols.map((name) => workspaceDrawingKey(name, scope));
    const results = await Promise.all(keys.map((key) => mutateDrawingList(key, (rows) => rows.filter((d) => d.id !== drawingId))));
    return { deleted: results.every(Boolean) };
  },
  /**
   * Replace the whole drawing list for a symbol in one serialized write.
   * Used by the Phase 3 data migration after merging anonymous + signed-in
   * + cloud drawings: the merged set becomes the signed-in local copy, so
   * the app reads it from the signed-in key (never the anonymous key) from
   * then on. Serialized through the same per-key queue as save/remove, so
   * it cannot interleave with a drawing edit.
   */
  replaceAll: async (symbol: string, drawings: DrawingLine[], expected: DrawingLine[]) => {
    const scope = workspaceScope();
    const saved = await mutateDrawingList(workspaceDrawingKey(symbol, scope), (current) =>
      workspaceScope() === scope && JSON.stringify(current) === JSON.stringify(expected) ? [...drawings] : null,
    );
    return { saved };
  },
  reconcileRemote: async (symbol: string, before: DrawingLine[], after: DrawingLine[]) => {
    const scope = workspaceScope();
    const oldById = new Map(before.map(d => [d.id, d]));
    const newById = new Map(after.map(d => [d.id, d]));
    const ids = new Set([...oldById.keys(), ...newById.keys()]);
    return mutateDrawingList(workspaceDrawingKey(symbol, scope), rows => {
      if (workspaceScope() !== scope) return null;
      const map = new Map(rows.map(d => [d.id, d]));
      let changed = false;
      for (const id of ids) {
        const old = oldById.get(id), next = newById.get(id), current = map.get(id);
        if (old && next && drawingsEqual(old, next)) continue;
        // A changed cache entry belongs to another writer. Never overwrite it.
        if (current && (!old || !drawingsEqual(current, old))) continue;
        if (next) { map.set(id, next); changed = true; }
        else if (current) { map.delete(id); changed = true; }
      }
      return changed ? [...map.values()] : null;
    });
  },
  clear: async (symbol: string) => {
    const cleared = await mutateDrawingList(workspaceDrawingKey(symbol), () => []);
    return { cleared };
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
  metadata: { isPartial: false, backfillQueued: false, historicalCoverageStart: null, historyShortfall: null },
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
  ): Promise<MarketDataCandlesPayload> => {
    const md = getAdapter().marketData;
    const req = { symbol, timeframe, limit, fromMs: range?.fromMs, toMs: range?.toMs, signal };
    // A source change or overlapping range must not attach another request's
    // diagnostic to these bars. Prefer the atomic contract, retaining the
    // legacy optional getter only for older third-party adapters.
    const page = md.getHistoryPage
      ? await md.getHistoryPage(req)
      : { candles: await md.getCandles(req),
          shortfall: range?.fromMs == null && range?.toMs == null ? md.getHistoryShortfall?.(symbol, timeframe, limit) ?? null : null,
          provider: undefined };
    signal?.throwIfAborted();
    if (!hasAdapter() || getAdapter().marketData !== md) throw new DOMException("Market data source changed", "AbortError");
    const historyCooldownMs = page.shortfall ? md.getProviderCooldownRemainingMs?.(page.shortfall.provider) ?? null : null;
    const payload = candlesPayload(page.candles);
    return { ...payload, metadata: { ...payload.metadata, historyShortfall: page.shortfall, historyCooldownMs, historyProvider: page.provider } };
  },

  /**
   * Search instruments. Sources with an open universe search their providers;
   * a fixed-list source is filtered locally.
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
          provider: "",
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
      asOfMs: today.time < 1e12 ? today.time * 1000 : today.time,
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
  // Persisted through the central persistence layer (Supabase
  // `journal_entries` when signed in, local cache otherwise). The old
  // localStorage key `oc_journal_entries` is imported once by the layer.
  getJournalEntries: async (
    accountId: string,
    opts?: { limit?: number; symbol?: string },
  ): Promise<JournalEntriesResponse> => {
    await loadJournal();
    let entries = getJournalEntries().filter((e) => e.accountId === accountId);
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
    await journalCollection.save(journalEntryToRow(entry));
    return entry;
  },
  updateJournalEntry: async (
    id: string,
    data: UpdateJournalEntryInput,
  ): Promise<JournalEntry | null> => {
    const current = getJournalEntries().find((e) => e.id === id);
    if (!current) return null;
    const updated: JournalEntry = {
      ...current,
      ...(data.emotion !== undefined ? { emotion: data.emotion } : {}),
      ...(data.rating !== undefined ? { rating: data.rating } : {}),
      ...(data.tags !== undefined ? { tags: data.tags } : {}),
      ...(data.notes !== undefined ? { notes: data.notes } : {}),
    };
    await journalCollection.save(journalEntryToRow(updated));
    return updated;
  },
  deleteJournalEntry: async (id: string) => {
    await journalCollection.remove(id);
    return { success: true };
  },

};
