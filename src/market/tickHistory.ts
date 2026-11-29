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
  /** Provider id that served this page (e.g. "deriv") — stamped by the
   * provider itself or by the composite fallback, so the profile
   * provenance can name the tick source instead of the candle provider. */
  provider?: string;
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
/**
 * At most this many pages per profile. Deriv's new API silently caps a
 * `ticks_history` response at 2,000 ticks (verified live 29 Nov 2026:
 * count=5000 and count=2000 over the same window both returned the
 * latest 2,000 ticks), so 10 pages could only ever fetch 20,000 ticks
 * and the 50,000-tick budget below was unreachable. 25 pages × 2,000
 * reaches it; a short page is never treated as exhaustion (see
 * backfillTicks), so the page budget is the real backstop.
 */
export const TICK_MAX_PAGES = 25;
/** At most this many ticks per profile; past it the result is truncated. */
export const TICK_MAX_TICKS = 50_000;

