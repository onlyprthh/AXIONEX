import type {
  Account,
  Candle,
  ClosedPosition,
  Order,
  PlaceOrderInput,
  Position,
  Symbol,
} from "../services/schemas.ts";

/**
 * The OpenCharts adapter contract.
 *
 * This is the whole surface the terminal needs from a data and trading
 * backend. Implement it and pass it to `<OpenChartsProvider adapter={...}>` —
 * there is no need to fork the project or edit any file inside it.
 *
 * Only `marketData` is required. Without `trading` the terminal runs as a
 * read-only chart; without `storage` drawings and templates stay in the
 * browser's localStorage.
 */

export type Unsubscribe = () => void;

export type ConnectionState = "connected" | "connecting" | "reconnecting" | "disconnected";

export interface CandleRequest {
  symbol: string;
  /** "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d" | "1w" */
  timeframe: string;
  /** Most recent N bars. Omitted means "whatever you have". */
  limit?: number;
  /** Inclusive lower bound, epoch ms. Sent when the user scrolls back. */
  fromMs?: number;
  /** Exclusive upper bound, epoch ms. */
  toMs?: number;
  /**
   * Abort the in-flight fetch for this request. The composite aborts the
   * previous chart load when a new symbol/timeframe load starts (Phase 6
   * issue 3), and React Query aborts a load its query no longer needs.
   * Providers must honour it; the composite also races the fetch against
   * it, so a provider that ignores its signal still cannot deliver stale
   * bars late. Omitted: the fetch runs to completion.
   */
  signal?: AbortSignal;
}

/**
 * A history load that came back shorter than asked for.
 *
 * Custom intervals are built by merging finer bars: a 67m chart needs
 * (limit + 1) × 67 1m bars for a 5,000-bar window, but the feed answers at
 * most `baseLimit` base bars per request, so aggregation only yields a
 * fraction of the window. That is a fact about the request, not a data gap.
 */
export interface HistoryShortfall {
  provider: string;
  timeframe: string;
  /** Target bars asked for. */
  requested: number;
  /** Target bars actually delivered. */
  loaded: number;
  /** The finer interval the target was built from. */
  baseTimeframe: string;
  /** Base bars the aggregation needed. */
  baseRequested: number;
  /** Base bars the feed actually returned. */
  baseLoaded: number;
  /** The application's per-load base-bar budget for the provider, when known. */
  baseLimit: number | null;
}

export type PriceBasis = "bid-ask" | "indicative" | "last";

export interface Quote {
  symbol: string;
  bid: number;
  ask: number;
  timestamp: number;
  /** Providers with a single price may repeat it in both legacy fields. */
  priceBasis?: PriceBasis;
  source?: string;
}

/** Pushed by `marketData.subscribe`. */
export type MarketEvent =
  | ({ type: "tick"; timestamp?: number } & Omit<Quote, "timestamp">)
  | {
      type: "candle";
      symbol: string;
      timeframe: string;
      open: number;
      high: number;
      low: number;
      close: number;
      // Absent when the feed carries no volume — never 0 by default.
      volume?: number;
      timestamp: number;
    };

export interface MarketDataSource {
  /** Instruments the terminal may chart and trade. */
  getSymbols(): Promise<Symbol[]>;

  /**
   * Historical bars, oldest first.
   *
   * Honour `fromMs`/`toMs` when present — the chart's scroll-back pagination
   * walks backwards with them, and ignoring the window makes it loop.
   */
  getCandles(request: CandleRequest): Promise<Candle[]>;

  /** Current top of book, used to prime a symbol before the first tick. */
  getQuote?(symbol: string): Promise<Quote | null>;

  /**
   * Whether `tf` can be served for `symbol` — natively, or built from finer
   * bars. Omitted: assume it can (the bundled demo has no provider list).
   * The "Change interval" box asks this before switching.
   */
  canServeTimeframe?(symbol: string, tf: string): boolean;

  /** Live prices and bar updates. Return an unsubscribe function. */
  subscribe(handler: (event: MarketEvent) => void): Unsubscribe;

  /** Open the connection. Called once when the terminal mounts. */
  connect?(): void | Promise<void>;
  disconnect?(): void;

  /** Report transport health; drives the connection indicator. */
  onConnectionChange?(handler: (state: ConnectionState) => void): Unsubscribe;
  /** Current transport state, if the source tracks one. */
  getConnectionState?(): ConnectionState;

  /** Which symbols are on screen, so a feed can narrow its subscriptions. */
  setSymbolInterest?(symbols: string[]): void;

  // ── Open-universe sources (optional) ──
  // A source that can chart any instrument, rather than a fixed list,
  // implements these. `getSymbols()` then returns the symbols resolved so far.

  /** Search instruments by ticker or name; `type` narrows to stock, crypto, forex... */
  searchSymbols?(query: string, type?: string): Promise<SymbolSearchResponse>;
  /** Full metadata for one id (e.g. `NASDAQ:AAPL`), or null when nobody knows it. */
  resolveSymbol?(symbol: string): Promise<Symbol | null>;
  /** Last price and the day's change, for watchlists and symbol details. */
  getQuoteStats?(symbol: string): Promise<QuoteStats | null>;
  /** Fires when `getSymbols()` would return something new. */
  onSymbolsChange?(handler: () => void): Unsubscribe;
  /** Which underlying provider is serving a symbol now, for a status chip. */
  getActiveProvider?(symbol: string): string | null;
  onActiveProviderChange?(handler: () => void): Unsubscribe;
  /**
   * The shortfall of the last history load for `symbol` / `tf` / `limit`,
   * when the feed returned fewer bars than asked for. Omitted by sources
   * that do not report truncation (demo).
   */
  getHistoryShortfall?(symbol: string, timeframe: string, limit?: number): HistoryShortfall | null;
  /**
   * Start TradeX-style per-feed health checks (live composite only): every
   * provider's selftest is probed independently of the current symbol, so
   * every reachable feed reads Online at the same time. Returns a function
   * that stops the checks. Omitted by sources without live feeds (demo).
   */
  startFeedHealth?(): () => void;
}

export interface SymbolSearchResult {
  /** TradingView-style id, e.g. `NASDAQ:AAPL`. */
  id: string;
  symbol: string;
  exchange: string;
  description: string;
  type: string;
  currency?: string;
  country?: string;
  /** Which provider found it. */
  provider: string;
}

export interface SymbolSearchResponse {
  results: SymbolSearchResult[];
  /** Providers that failed, as "provider: reason" — the others still answered. */
  errors: string[];
}

export interface QuoteStats {
  symbol: string;
  last: number;
  /** Epoch ms the `last` price was quoted at (not the fetch time).
   * Absent = unknown age: callers must not treat the price as fresh. */
  asOfMs?: number;
  change: number;
  changePct: number;
  open?: number;
  high?: number;
  low?: number;
  prevClose?: number;
  volume?: number;
  provider: string;
  delayed?: boolean;
}

/** Pushed by `trading.subscribe`. `entity` carries the full record when available. */
export type TradingEvent =
  | { type: "position.opened"; accountId: string; positionId: string; entity?: Position }
  | {
      type: "position.updated";
      accountId: string;
      positionId: string;
      entity?: Position;
      unrealizedPnl?: number;
      quantity?: number;
      averagePrice?: number;
    }
  | { type: "position.closed"; accountId: string; positionId: string }
  | {
      type: "order.placed" | "order.filled" | "order.canceled" | "order.rejected";
      accountId: string;
      orderId: string;
      entity?: Order;
    }
  | {
      type: "account.updated";
      accountId: string;
      equity?: number;
      balance?: number;
      freeMargin?: number;
      marginUsed?: number;
    };

export interface Page<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PositionModification {
  takeProfit?: number | null;
  stopLoss?: number | null;
}

export interface OrderModification {
  price?: number;
  stopPrice?: number;
  quantity?: number;
  takeProfit?: number | null;
  stopLoss?: number | null;
}

export interface TradingGateway {
  getAccounts(): Promise<Account[]>;
  getPositions(accountId: string): Promise<Position[]>;
  getOrders(accountId: string, status?: string): Promise<Order[]>;
  getClosedPositions(accountId: string, page?: number): Promise<Page<ClosedPosition>>;

  /**
   * Submit an order. Reject with an Error whose `message` explains why — the
   * terminal shows it to the trader verbatim.
   */
  placeOrder(input: PlaceOrderInput): Promise<Order>;
  modifyOrder(orderId: string, modification: OrderModification): Promise<Order>;
  cancelOrder(orderId: string): Promise<void>;
  cancelAllOrders(accountId?: string): Promise<void>;

  closePosition(positionId: string, quantity?: number): Promise<void>;
  closeAllPositions(accountId?: string): Promise<void>;
  modifyPosition(positionId: string, modification: PositionModification): Promise<Position>;

  /** Position, order and account updates. Return an unsubscribe function. */
  subscribe(handler: (event: TradingEvent) => void): Unsubscribe;
}

/**
 * Where per-user chart state is kept: drawings, chart templates and journal
 * entries. Implement it to sync a trader's work to your own backend instead of
 * their browser. Values are JSON strings.
 *
 * Device-local preferences (sound mute, panel sizes, watchlist favourites) are
 * deliberately not routed here — they belong to the device, not the account.
 */
export interface StorageDriver {
  get(key: string): string | null | Promise<string | null>;
  set(key: string, value: string): void | Promise<void>;
  remove(key: string): void | Promise<void>;
}

export interface OpenChartsAdapter {
  /** Shown in diagnostics; helps when several adapters are in play. */
  name?: string;
  marketData: MarketDataSource;
  trading?: TradingGateway;
  storage?: StorageDriver;
}

export type {
  Account,
  Candle,
  ClosedPosition,
  Order,
  PlaceOrderInput,
  Position,
  Symbol,
};
