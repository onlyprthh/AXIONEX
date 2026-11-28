/** Transport-level quote tick contract. No chart or rendering dependencies. */
export interface DerivTick {
  /** Epoch seconds (Deriv `history.times` are integer seconds). */
  time: number;
  price: number;
}

/** One page of `ticks_history` style "ticks", oldest first after sorting. */
export interface DerivTickPage {
  ticks: DerivTick[];
  pipSize?: number;
}

export interface TickHistoryRequest {
  /** Deriv underlying symbol, e.g. `frxEURUSD`. */
  symbol: string;
  /** Inclusive lower bound, epoch seconds. */
  start: number;
  /** Inclusive upper bound, epoch seconds. */
  end: number;
  /** Upper limit on ticks to receive in this page. */
  count?: number;
}

/**
 * One page fetcher: the Deriv provider implements this over its socket.
 * The backfill walker below calls it once per page, in series, so a
 * >60-day-old range stays inside Deriv's 30 req/min bucket.
 */
export type TickPageFetcher = (
  req: TickHistoryRequest,
  signal?: AbortSignal,
) => Promise<DerivTickPage>;

/** How many ticks one `ticks_history` page asks for (the legacy default). */
export const TICK_PAGE_COUNT = 5000;
/** At most this many pages per profile (mirrors the 10-page candle cap). */
export const TICK_MAX_PAGES = 10;
/** At most this many ticks per profile; past it the result is truncated. */
export const TICK_MAX_TICKS = 50_000;

