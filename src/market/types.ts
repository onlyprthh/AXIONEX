import type { CandleRequest, HistoryWalkInfo, Quote, QuoteStats, SymbolSearchResult } from "../adapter/types.ts";
import type { FeedSymbol } from "./feeds/manifest.ts";
import type { DerivTickPage, TickHistoryRequest } from "./tickVolume.ts";

export type { QuoteStats, SymbolSearchResponse, SymbolSearchResult } from "../adapter/types.ts";
import type { Candle, Symbol } from "../services/schemas.ts";

export type LiveTick = Quote;

/**
 * One market-data source. The composite asks every provider that `canHandle`
 * an id, in the configured order, and moves on when one throws or comes back
 * empty — so a provider should throw rather than return junk.
 */
export interface MarketProvider {
  readonly id: string;
  /** The intervals served natively; others are built from these. Omitted: any. */
  readonly timeframes?: readonly string[];
  canHandle(id: string): boolean;
  search(query: string, type?: string, signal?: AbortSignal): Promise<SymbolSearchResult[]>;
  resolve(id: string): Promise<Symbol | null>;
  /**
   * The provider's known instruments, in TradeX's `symbols()` shape — the
   * browse index for Symbol Search. Omitted for search-only sources (Yahoo,
   * TradingView); their instruments still appear through `search`.
   */
  listSymbols?(): Promise<FeedSymbol[]>;
  getCandles(request: CandleRequest): Promise<Candle[]>;
  /**
   * The outcome of this provider's most recent history walk (stop reason,
   * pages tried), so the composite can report *why* a load came back short
   * instead of only how many bars arrived. Null before any history load.
   * Omitted by providers that do not track their walks.
   */
  lastHistoryWalk?(result?: Candle[]): HistoryWalkInfo | null;
  getStats(id: string): Promise<QuoteStats | null>;
  /**
   * One page of historical quote ticks for a volume profile (issue #20).
   * Only Deriv implements it: its candles carry no volume, so a profile
   * over a Deriv range counts observed quote ticks per price bin instead.
   * The ticks are never traded volume and are never written into
   * `Candle.volume`. Omitted by every other provider.
   */
  fetchTicks?(request: TickHistoryRequest, signal?: AbortSignal): Promise<DerivTickPage>;
  /**
   * TradeX's plugin `selftest()`: a small independent health probe for this
   * feed — NOT the symbol it happens to be serving. Deriv / Bybit /
   * Binance answer their symbol/market list (TradeX's feed_status reads
   * the symbol caches); Coinbase / Kraken / OKX fetch 3 M1 candles for
   * their canonical symbol (TradeX's per-plugin selftest). The feed-health
   * runner calls this for every feed at once, so every reachable provider
   * reads Online at the same time.
   *
   * `live` says whether a passing probe proves a live stream behind the
   * price. Only a probe that itself uses a live connection (Deriv's WS
   * RPC) may set it; a REST/cached probe (Biquote quote, Bybit symbol
   * list, Coinbase/Kraken/OKX candles, Binance exchangeInfo) must leave
   * it unset/false, and the health runner then reports Cached, never
   * Online. Reachability is not liveness.
   */
  selftest?(): Promise<{ ok: boolean; msg: string; live?: boolean }>;
  /** Lightweight fresh network check, never a cached catalogue. */
  latencyProbe?(): Promise<{ ok: boolean; msg: string; live?: boolean }>;
  /**
   * The ids this provider should stream now (replaces the previous set).
   * Ticks go to `emit`; an empty list stops streaming.
   */
  setInterest(ids: string[], emit: (tick: LiveTick) => void): void;
  dispose?(): void;
}

/** Thrown for a provider-side failure the composite should fall back from. */
export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    readonly status?: number,
  ) {
    super(`${provider}: ${message}`);
    this.name = "ProviderError";
  }
}
