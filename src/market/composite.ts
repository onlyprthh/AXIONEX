import type {
  CandleRequest,
  ConnectionState,
  HistoryShortfall,
  MarketDataSource,
  MarketEvent,
  Quote,
  SymbolSearchResponse,
  Unsubscribe,
} from "../adapter/types.ts";
import type { Candle, Symbol } from "../services/schemas.ts";
import { cleanCandles, parseId, windowCandles } from "./symbols.ts";
import { aggregateTimeframe, baseTimeframe, parseTimeframe, timeframeSeconds } from "./timeframes.ts";
import { ruleForSessionSpec, type SessionRule } from "../lib/session-calendar.ts";
import { type LiveTick, type MarketProvider, ProviderError, type QuoteStats, type SymbolSearchResult } from "./types.ts";
import { abortError, isAbortError, raceWithSignal } from "./abort.ts";
import { feedStatus, type FeedState } from "./feeds/status.ts";
import { DERIV_HISTORY_BAR_LIMIT } from "./feeds/deriv.ts";
import { runFeedHealthCheck, startFeedHealth } from "./feeds/health.ts";
import { HistoryCache, type HistoryPage } from "./historyCache.ts";
import { diagnostics } from "./diagnostics.ts";
import type { DerivTickPage, TickHistoryRequest } from "./tickVolume.ts";
import { KNOWN_PROVIDERS } from "./config.ts";
import { getFeedMode, subscribeBackupEnabled, type FeedMode } from "./backupFailover.ts";
import { resetBackupActivation, runBackupActivation } from "./backupActivation.ts";
import { resetRelayActivation, runRelayActivation } from "./relayActivation.ts";
import { TV_RELAY_PROVIDER_ID } from "./feeds/tvRelayAdapter.ts";
import {
  filterByCategory,
  filterBySource,
  groupSearchResults,
  groupSearchVariants,
  rankGroups,
  type InstrumentGroup,
} from "./feeds/instrumentSearch.ts";

/**
 * Bars at `req.timeframe` from one provider, with the shortfall when the
 * provider returned fewer base bars than the aggregation needed.
 *
 * Custom intervals are built by merging finer bars: a 67m chart needs
 * (limit + 1) × 67 1m bars for a 5,000-bar window, but the feed answers at
 * most DERIV_HISTORY_BAR_LIMIT base bars per request, so aggregation only
 * yields ~149 bars. That is a fact about the request, not a data gap — the
 * chart must say so instead of silently presenting 149 bars as the full
 * 5,000-bar window. No shortfall is reported when the window came back
 * complete, even if the feed returned fewer base bars than asked for but
 * the buckets still covered the request (boundary alignment), and never for
 * a windowed (scroll-back) request, which asks for a range, not a count.
 */
/**
 * Enrich a shortfall with the provider walk that produced it: why it
 * stopped, the coverage actually held, and whether a retry could load
 * more. A walk the provider does not report leaves the reason "unknown"
 * and no recovery claim — never an invented one.
 */
function enrichShortfall(
  p: MarketProvider,
  base: Omit<HistoryShortfall, "stopReason" | "oldestLoaded" | "newestLoaded" | "pagesTried" | "retryPossible">,
  candles: Candle[],
  providerRows: Candle[] = candles,
): HistoryShortfall {
  const walk = p.lastHistoryWalk?.(providerRows) ?? null;
  const stopReason = walk?.stopReason ?? "unknown";
  return {
    ...base,
    stopReason,
    errorMessage: walk?.errorMessage,
    budgetMs: walk?.budgetMs,
    oldestLoaded: candles.length > 0 ? candles[0]!.time * 1000 : undefined,
    newestLoaded: candles.length > 0 ? candles[candles.length - 1]!.time * 1000 : undefined,
    pagesTried: walk?.pagesTried,
    retryPossible:
      stopReason === "ended-empty-page" || stopReason === "completed"
        ? false
        : stopReason === "unknown"
          ? undefined
          : true,
  };
}

export async function candlesFromMeta(
  p: MarketProvider,
  req: CandleRequest,
  /** The symbol's session rule (or a thunk resolving it) for multi-day / multi-week aggregation. */
  sessionRule?: SessionRule | (() => SessionRule | undefined | Promise<SessionRule | undefined>),
): Promise<HistoryPage> {
  const base = baseTimeframe(req.timeframe, p.timeframes);
  if (!base) return { candles: [], shortfall: null };
  if (base === req.timeframe) {
    // D12 (ported from main): a native load that returns fewer bars than
    // requested is a shortfall too — previously only aggregated intervals
    // reported one, so a native 1d load of 260/2,000 bars showed no banner.
    // Only for an un-windowed Deriv load (a count request, not a range).
    // The walk's stop reason travels with it, so the banner can say why
    // the load stopped instead of only how many bars arrived.
    const candles = await p.getCandles(req);
    const requested = req.limit ?? 0;
    const shortfall = p.id === "deriv" && req.fromMs == null && req.toMs == null && requested > 0 && candles.length < requested
      ? enrichShortfall(p, { provider: p.id, timeframe: req.timeframe, requested, loaded: candles.length,
          baseTimeframe: base, baseRequested: requested, baseLoaded: candles.length, baseLimit: DERIV_HISTORY_BAR_LIMIT }, candles)
      : null;
    return { candles, shortfall };
  }
  const factor = Math.ceil(timeframeSeconds(req.timeframe) / timeframeSeconds(base));
  const baseRequested = req.limit != null && req.limit > 0 ? (req.limit + 1) * factor : 0;
  const original = await p.getCandles({ ...req, timeframe: base, limit: baseRequested || req.limit });
  let providerRows = original;
  let rows = cleanCandles(original);
  // The session rule is resolved lazily, after the base fetch returns:
  // the symbol resolve runs concurrently with the fetch, so by now the
  // record (and its session spec) is usually in hand. It is resolved once
  // and reused by the retry loop. Without a rule the multi-day buckets
  // fall back to the epoch grid (the old behaviour) — never a fabricated
  // session open.
  const rule = await resolveSessionRule(sessionRule, req.timeframe);
  let candles = windowCandles(aggregateTimeframe(rows, req.timeframe, rule), req);
  if (p.id === "deriv" && req.fromMs == null && req.toMs == null && req.limit != null && req.limit > 0 && rows.length >= baseRequested) {
    for (let attempt = 0; attempt < 2 && candles.length < req.limit && rows.length < DERIV_HISTORY_BAR_LIMIT; attempt++) {
      req.signal?.throwIfAborted();
      const oldest = rows[0]?.time;
      if (oldest == null || oldest <= 0) break;
      const extra = Math.min(DERIV_HISTORY_BAR_LIMIT - rows.length, Math.max(16, (req.limit - candles.length + 4) * factor));
      try {
        const earlier = await p.getCandles({ ...req, timeframe: base, limit: extra, toMs: oldest * 1000 });
        req.signal?.throwIfAborted();
        providerRows = earlier;
        const older = cleanCandles(earlier).filter(bar => bar.time < oldest);
        if (!older.length) break;
        rows = [...older.slice(-extra), ...rows];
        candles = windowCandles(aggregateTimeframe(rows, req.timeframe, rule), req);
      } catch {
        req.signal?.throwIfAborted();
        break;
      }
    }
  }
  const shortfall = req.fromMs == null && req.toMs == null && req.limit != null && req.limit > 0 && candles.length < req.limit
    ? enrichShortfall(p, { provider: p.id, timeframe: req.timeframe, requested: req.limit, loaded: candles.length,
        baseTimeframe: base, baseRequested, baseLoaded: rows.length, baseLimit: p.id === "deriv" ? DERIV_HISTORY_BAR_LIMIT : null }, candles, providerRows)
    : null;
  return { candles, shortfall };
}

/**
 * The session rule for multi-day / multi-week aggregation, resolved only
 * when the target actually needs it (a day- or week-based custom
 * interval). Any other interval returns undefined without touching the
 * thunk, so native and intraday loads pay nothing.
 */
async function resolveSessionRule(
  source: SessionRule | (() => SessionRule | undefined | Promise<SessionRule | undefined>) | undefined,
  timeframe: string,
): Promise<SessionRule | undefined> {
  const p = parseTimeframe(timeframe);
  if (!p || (p.unit !== "d" && p.unit !== "w")) return undefined;
  if (typeof source === "function") return (await source()) ?? undefined;
  return source;
}

/**
 * Bars at `req.timeframe` from one provider: asked for directly when it has
 * the interval, else built from its nearest finer native interval.
 */
export async function candlesFrom(p: MarketProvider, req: CandleRequest): Promise<Candle[]> {
  return (await candlesFromMeta(p, req)).candles;
}

/**
 * Several providers behind one `MarketDataSource`.
 *
 * Every request for a symbol goes to the providers that can handle its id, in
 * the configured order; when one throws (rate limit, unknown symbol, network)
 * or answers empty, the next one is tried. A provider that rate-limited is
 * moved to the back for a minute so every chart load doesn't pay for it.
 * Search asks every provider at once and merges the answers.
 */

const COOLDOWN_MS = 60_000;
const SEARCH_TIMEOUT_MS = 8_000;
/** One provider attempt in a failover chain may not stall the chain. */
const FIRST_USABLE_TIMEOUT_MS = 15_000;
/**
 * Symbol metadata is the session-breaks source of truth, and a cold
 * relay + startup burst can exceed a single attempt — so a failed
 * resolve retries with backoff instead of leaving the symbol spec-less
 * (session breaks then silently fell back to UTC midnight). Bounded:
 * 3 attempts, ~2 s of backoff total, then the error surfaces.
 */
const RESOLVE_ATTEMPTS = 3;
const RESOLVE_RETRY_DELAYS_MS = [500, 1500];

/**
 * A provider that ignores its AbortSignal must not hang a search or a
 * failover forever: race the attempt against a hard rejection. The abort
 * signal above stays for providers that do cooperate.
 */
// Link cancellation to an owned request controller without treating normal
// completion as cancellation. The returned cleanup releases the caller
// listener on every exit, including success, failure and timeout.
function linkRequestSignal(controller: AbortController, caller?: AbortSignal): () => void {
  if (!caller) return () => undefined;
  const abort = () => controller.abort(caller.reason);
  if (caller.aborted) {
    abort();
    return () => undefined;
  }
  caller.addEventListener("abort", abort, { once: true });
  return () => caller.removeEventListener("abort", abort);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** One row per instrument for Symbol Search, with its per-source badges. */
export interface InstrumentSearchResponse {
  groups: InstrumentGroup[];
  /** Instruments matching, before paging. */
  total: number;
  /** Providers that failed, as "provider: reason" — the others still answered. */
  errors: string[];
}

export interface LiveMarketData extends MarketDataSource {
  getHistoryPage(req: CandleRequest): Promise<HistoryPage & { provider?: string }>;
  searchSymbols(query: string, type?: string): Promise<SymbolSearchResponse>;
  resolveSymbol(symbol: string): Promise<Symbol | null>;
  getQuoteStats(symbol: string): Promise<QuoteStats | null>;
  getActiveProvider(symbol: string): string | null;
  hasFreshQuote(symbol: string): boolean;
  prefetchChartHistory(req: CandleRequest): Promise<void>;
  setPrimaryHistoryView(symbol: string, timeframe: string): void;
  /**
   * The shortfall of the last history load for `symbol` / `tf` / `limit`,
   * when the feed returned fewer bars than asked for — a custom interval
   * built from finer bars hitting the provider's per-load cap, or a native
   * load the provider truncated (Deriv daily history may end well short
   * of 2,000 bars). Null when the last load for that key was complete, or
   * when nothing was loaded yet. The chart shows this instead of silently
   * presenting the short window as the full depth.
   */
  getHistoryShortfall(symbol: string, timeframe: string, limit?: number): HistoryShortfall | null;
  /**
   * One page of historical quote ticks from the provider serving `symbol`
   * (issue #20). Only Deriv implements it; the request goes to the
   * serving provider and to no other venue, so ticks are never mixed
   * across providers. Throws when the serving provider has no
   * tick history.
   */
  fetchTicks(symbol: string, request: TickHistoryRequest, signal?: AbortSignal): Promise<DerivTickPage>;
  /**
   * Symbol Search, TradeX-style: one row per instrument with a badge per
   * source that offers it. An empty query browses the feed index (the
   * providers' `listSymbols`); a query searches every provider. `type` is a
   * category (forex, crypto, …), `source` a provider id (deriv, bybit, …).
   */
  searchInstruments(query: string, type?: string, source?: string, signal?: AbortSignal): Promise<InstrumentSearchResponse>;
  /** Called with every resolved symbol (the live adapter registers it with the paper engine). */
  onResolved(handler: (symbol: Symbol) => void): Unsubscribe;
  /**
   * Whether any provider that can serve `symbol` can build `tf` — natively,
   * or by merging its nearest finer bars. The "Change interval" box asks
   * this before switching, so an interval no provider can build gets the
   * honest not-available message instead of a blank chart.
   */
  canServeTimeframe(symbol: string, tf: string): boolean;
  /**
   * Start TradeX-style per-feed health checks (see
   * src/market/feeds/health.ts): every provider's selftest is probed
   * independently of the current symbol, immediately and then
   * periodically, so every reachable feed reads Online at the same time.
   * Returns a function that stops the checks. The toolbar calls this on
   * mount; adapters without live feeds do not implement it.
   */
  startFeedHealth(intervalMs?:number): () => void;
  /**
   * Manual connection refresh (Market connections dialog "Refresh"
   * button, 1 Dec 2026): force the ACTIVE feed to reconnect and
   * re-probe on demand instead of waiting for the next automatic
   * check. Active feed only — the inactive feed's providers are
   * never touched, so the either/or rule holds. Resolves when the
   * probe run finishes; the probe outcome is reported honestly.
   * Concurrent calls share the one in-flight refresh.
   */
  refreshActiveFeed(): Promise<void>;
  /**
   * The feed serving prices right now — "relay" normally, "backup" while
   * Backup servers are selected (see src/market/backupFailover.ts).
   * The toggle alone chooses it: never both at once, and a down feed
   * never silently switches the user to the other one. The router only
   * ever sends a symbol to the active mode's providers.
   */
  getFeedMode(): FeedMode;
  /** Notified when the active feed mode flips (relay ↔ backup). */
  onFeedModeChange(handler: (mode: FeedMode) => void): Unsubscribe;
}

export function createCompositeMarketData(providers: MarketProvider[], options: { hybrid?: boolean; backupProviders?: readonly string[] } = {}): LiveMarketData {
  const history = options.hybrid ? new HistoryCache({ latestTtlMs: 15_000 }) : null;
  const handlers = new Set<(event: MarketEvent) => void>();
  const symbolListeners = new Set<() => void>();
  const providerListeners = new Set<() => void>();
  const resolvedListeners = new Set<(symbol: Symbol) => void>();
  const resolved = new Map<string, Symbol>();
  const resolving = new Map<string, Promise<Symbol | null>>();
  const resolvedAt = new Map<string, number>();
  let freshnessTimer: ReturnType<typeof setInterval> | undefined;
  /** Which provider last served each symbol. */
  const active = new Map<string, string>();
  const cooling = new Map<string, number>();
  let interest: string[] = [];
  const lastQuote = new Map<string, LiveTick>();
  const quoteSources = new Map<string, string>();
  const statsCache = new Map<string, { at: number; value: QuoteStats }>();
  const statsFlights = new Map<string, Promise<QuoteStats | null>>();
  /** In-flight manual connection refresh (shared by concurrent callers). */
  let refreshInFlight: Promise<void> | null = null;
  let streamEnabled = true;

  const notify = (set: Set<() => void>) => {
    for (const fn of [...set]) {
      try {
        fn();
      } catch (err) {
        console.error("[market] listener threw", err);
      }
    }
  };

  const emit = (tick: LiveTick, source: string) => {
    const reject = (reason: string) => diagnostics.tick(source, tick.symbol, tick.timestamp, false, reason);
    // A tick for a symbol that left the view is routine routing, not a
    // provider failure: the relay keeps streaming a dropped symbol until
    // it hears `unsubscribe`, so its bars keep arriving after the app
    // stopped watching. It gets its own reason (see diagnostics.tick) so
    // it can never pose as a connection failure; a tick from the wrong
    // feed, or with the stream disabled, keeps the "inactive source"
    // reason below and still surfaces.
    if (!interest.includes(tick.symbol)) { reject("symbol no longer in view"); return; }
    if (!streamEnabled || providerFor(tick.symbol)?.id !== source) { reject("inactive source or subscription"); return; }
    if (![tick.bid, tick.ask, tick.timestamp].every(Number.isFinite) || tick.bid <= 0 || tick.ask < tick.bid || tick.timestamp < 0 || (options.hybrid && (tick.timestamp <= 0 || tick.timestamp > Date.now() + 5000))) { reject("invalid or future quote"); return; }
    // A tick older than 60 s is not live, whatever the provider's own
    // freshness line says (Biquote allows 300 s). Same 60 s line as the
    // "No recent quote" chip — the chart, the store and the paper engine
    // must never be fed a stale tick as if it just arrived.
    if (options.hybrid && Date.now() - tick.timestamp > 60_000) { reject("stale tick"); return; }
    const previous = lastQuote.get(tick.symbol);
    if (previous && quoteSources.get(tick.symbol) === source && (tick.timestamp < previous.timestamp || (tick.timestamp === previous.timestamp && tick.bid === previous.bid && tick.ask === previous.ask && tick.last === previous.last))) { reject("duplicate or out-of-order tick"); return; }
    diagnostics.tick(source, tick.symbol, tick.timestamp, true);
    quoteSources.set(tick.symbol, source);
    lastQuote.set(tick.symbol, { ...tick, source });
    lastTickAt = Date.now();
    refreshConnState();
    const event: MarketEvent = { type: "tick", ...tick, source };
    for (const h of [...handlers]) {
      try {
        h(event);
      } catch (err) {
        console.error("[market] subscriber threw", err);
      }
    }
  };

  /** Push a candle event to the chart (gap-fill after a reconnect). */
  const emitEvent = (event: MarketEvent) => {
    for (const h of [...handlers]) {
      try {
        h(event);
      } catch (err) {
        console.error("[market] subscriber threw", err);
      }
    }
  };

  /** Last timeframe asked for per symbol, so a gap-fill knows which bars to recover. */
  const lastTf = new Map<string, string>();
  let primaryHistoryView: { symbol: string; timeframe: string } | undefined;
  const prefetchAfter = new Map<string, number>();
  const prefetching = new Set<string>();
  /** Last tick from any provider (Yahoo / TradingView don't report status). */
  let lastTickAt = 0;
  /** Gap-fill throttle: one recovery per symbol per window. */
  const lastGapFill = new Map<string, number>();
  const GAP_FILL_THROTTLE_MS = 5_000;

  // ── Connection state (real, from the feed hub + live ticks) ────
  // Online when any feed is online or a tick arrived in the last 10 s (that
  // covers Yahoo / TradingView, which never report status); reconnecting
  // while a feed retries; otherwise disconnected. Nothing here is hardcoded.
  const connListeners = new Set<(state: ConnectionState) => void>();
  let connState: ConnectionState = "disconnected";

  /** Truncated history windows, by `symbol:timeframe:limit` — see getHistoryShortfall. */
  const shortfalls = new Map<string, HistoryShortfall>();
  const shortfallKey = (symbol: string, timeframe: string, limit?: number) =>
    `${symbol}:${timeframe}:${limit ?? ""}`;

  const hasFreshQuote = (id: string): boolean => {
    const tick = lastQuote.get(id);
    const now = Date.now();
    return streamEnabled && !!tick && tick.timestamp > 0 &&
      tick.timestamp > now - 30_000 && tick.timestamp <= now + 5000 &&
      quoteSources.get(id) === providerFor(id)?.id;
  };

  const computeConnState = (): ConnectionState => {
    if (!streamEnabled) return "disconnected";
    const snap = feedStatus.snapshot();
    if (options.hybrid) {
      if (interest.some(hasFreshQuote)) return "connected";
      const states = interest.map((id) => snap[providerFor(id)?.id ?? ""]?.state);
      if (states.includes("reconnecting")) return "reconnecting";
      if (states.includes("connecting")) return "connecting";
      return "disconnected";
    }
    const states = Object.values(snap).map((s) => s.state);
    if (states.includes("online") || Date.now() - lastTickAt < 10_000) return "connected";
    if (states.includes("reconnecting")) return "reconnecting";
    if (states.includes("connecting")) return "connecting";
    return "disconnected";
  };

  const refreshConnState = () => {
    const next = computeConnState();
    if (next === connState) return;
    connState = next;
    for (const fn of [...connListeners]) {
      try {
        fn(next);
      } catch (err) {
        console.error("[market] connection listener threw", err);
      }
    }
  };

  // ── Gap-fill on reconnect (TradeX's historical candle recovery) ──
  // When a feed comes back after a drop, the bars formed while it was away
  // are missing from the chart. Recover them: refetch the recent window at
  // the chart's timeframe and push the newest bar as a candle event — the
  // chart's own gap detection then refetches the whole window, so the gap
  // closes instead of leaving a hole. Only on a real reconnect (from
  // reconnecting/offline), never on first connect.
  const prevFeedState = new Map<string, FeedState>();
  const onFeedState = (id: string, status: ReturnType<typeof feedStatus.get>) => {
    const prev = prevFeedState.get(id);
    prevFeedState.set(id, status.state);
    refreshConnState();
    if (status.state !== "online" || (prev !== "reconnecting" && prev !== "offline")) return;
    const provider = providers.find((p) => p.id === id);
    if (!provider) return;
    for (const symbol of interest) {
      if (options.hybrid ? providerFor(symbol)?.id !== id : active.get(symbol) !== id && !provider.canHandle(symbol)) continue;
      const tf = primaryHistoryView?.symbol === symbol ? primaryHistoryView.timeframe : lastTf.get(symbol);
      if (!tf) continue;
      const last = lastGapFill.get(symbol) ?? 0;
      if (Date.now() - last < GAP_FILL_THROTTLE_MS) continue;
      lastGapFill.set(symbol, Date.now());
      void (async () => {
        try {
          const { candles: bars } = await compositeGetHistoryPage({ symbol, timeframe: tf, limit: 50 }, { background: true });
          const newest = bars[bars.length - 1];
          const currentTf = primaryHistoryView?.symbol === symbol ? primaryHistoryView.timeframe : lastTf.get(symbol);
          if (!newest || (options.hybrid && (!streamEnabled || !interest.includes(symbol) || providerFor(symbol)?.id !== id || currentTf !== tf))) return;
          emitEvent({
            type: "candle",
            symbol,
            timeframe: tf,
            open: newest.open,
            high: newest.high,
            low: newest.low,
            close: newest.close,
            volume: newest.volume,
            timestamp: newest.time * 1000,
          });
        } catch {
          // The chart's 30 s staleness watchdog is the backstop.
        }
      })();
    }
  };
  let unsubscribeFeed: (() => void) | undefined;
  /** Backup toggle subscription (the toggle alone flips the mode). */
  let unsubscribeBackupToggle: (() => void) | undefined;

  // ── Feed switch: TradingView relay OR backup servers ───────────────
  // Exactly one feed serves at a time, chosen by the Backup servers
  // toggle alone (see src/market/backupFailover.ts): OFF → TV relay,
  // ON → the old providers (Deriv first). There is no automatic
  // failover: if the chosen feed goes down it shows as down, it never
  // silently switches the user to the other feed. The mode is applied
  // whenever the toggle flips or the adapter connects; feed health
  // never flips it. A flip clears every per-symbol pin and quote
  // (never show one feed's prices as the other's), disconnects the
  // feed that stops serving, and resets that feed's status to
  // Disconnected so no stale Online lingers. On the way back to the
  // relay, every backup provider is disposed all at once.
  // No backup providers were passed → no gating at all (tests).
  const backupIds = new Set(options.backupProviders ?? []);
  const hasBackup = backupIds.size > 0;
  const modeListeners = new Set<(mode: FeedMode) => void>();
  let feedMode: FeedMode = hasBackup ? getFeedMode() : "relay";
  const modeAllowsId = (id: string): boolean =>
    !hasBackup || (feedMode === "backup" ? backupIds.has(id) : !backupIds.has(id));
  const modeAllows = (p: MarketProvider): boolean => modeAllowsId(p.id);
  const applyModeSwitch = (next: FeedMode) => {
    if (!hasBackup || next === feedMode) return;
    const prev = feedMode;
    feedMode = next;
    active.clear();
    lastQuote.clear();
    quoteSources.clear();
    statsCache.clear();
    shortfalls.clear();
    // A-006: a flip cancels every in-flight candle load. Without this, a
    // history load started on the outgoing feed resolves after the flip
    // and its post-await setActive re-pins (and re-subscribes) the feed
    // the user just left — relay prices under a Backup label.
    abortAllCandleLoads();
    // The outgoing feed goes clean immediately: its last-tick clock stays
    // "recent" for 30 s otherwise, so the monitor would show BOTH feeds
    // "Receiving prices" after the flip. Only the diagnostics recency is
    // cleared here — the hub state is deliberately left alone: reporting
    // the outgoing feed "disconnected" from inside the switch re-enters
    // the mode check while the flip is in flight, and `isRelayDown()`
    // reads a "disconnected" relay with a fresh last tick as up, which
    // flips the mode straight back. The providers report their own hub
    // state when their interest is withdrawn (the relay adapter reports
    // "disconnected" on setInterest([]), Deriv on dispose).
    for (const p of providers) {
      const isOutgoing = prev === "backup" ? backupIds.has(p.id) : !backupIds.has(p.id);
      if (!isOutgoing) continue;
      diagnostics.clearProvider(p.id);
    }
    if (prev === "backup") {
      // The relay is back: every backup provider goes offline at once.
      for (const p of providers) {
        if (!backupIds.has(p.id)) continue;
        try { p.setInterest([], () => undefined); } catch { /* already down */ }
        try { p.dispose?.(); } catch { /* already disposed */ }
      }
    }
    // The feed that stops serving is Disconnected now — its last Online
    // must not linger in the status hub while the other feed serves.
    for (const p of providers) {
      if (modeAllows(p)) continue;
      feedStatus.report(p.id, "disconnected", `not the active feed — serving: ${next === "backup" ? "Backup servers" : "TV Relay"}`);
    }
    // A switch to backup starts the staged switch-on: the monitor shows
    // "Turning on the backup servers…" and brings the providers up one by
    // one, checking each connection (see src/market/backupActivation.ts).
    // A switch back to the relay runs the mirror ceremony for the relay
    // (see src/market/relayActivation.ts): /health, a quote for the
    // current symbol, then the first live tick. The flip itself is
    // announced to the UI by the feed-mode listeners and the strip's feed
    // chip. Flipping away aborts the other side's run.
    if (next === "backup") {
      resetRelayActivation();
      runBackupActivation(providers.filter((p) => backupIds.has(p.id)));
    } else {
      resetBackupActivation();
      const relay = providers.find((p) => p.id === TV_RELAY_PROVIDER_ID);
      const quoteSymbol = interest.find((id) => relay?.canHandle(id));
      runRelayActivation(relay, quoteSymbol, () =>
        interest.some((id) => providerFor(id)?.id === TV_RELAY_PROVIDER_ID && hasFreshQuote(id)),
      );
    }
    notify(providerListeners);
    for (const fn of [...modeListeners]) {
      try { fn(next); } catch (err) { console.error("[market] feed-mode listener threw", err); }
    }
    refreshConnState();
    if (streamEnabled) applyInterest();
  };
  /** One-shot mode apply from the toggle (or on connect): the toggle alone chooses the feed. */
  const recheckMode = () => {
    if (!hasBackup || !options.hybrid) return;
    applyModeSwitch(getFeedMode());
  };

  /** Providers for an id, preferred order first, cooling-down ones last. */
  const route = (id: string): MarketProvider[] => {
    const now = Date.now();
    const able = providers.filter((p) => p.canHandle(id) && modeAllows(p));
    // An explicit provider prefix is a broker pick, not a suggestion: the
    // user chose that venue (a badge click), so no other venue may silently
    // substitute its price — that would show one venue's data under
    // another's name. Standing rule: never silently switch providers.
    // Unprefixed ids (FX:EURUSD, BTCUSD, NASDAQ:AAPL) keep full failover.
    const { exchange } = parseId(id);
    const picked = exchange ? able.find((p) => p.id === exchange.toLowerCase()) : undefined;
    const explicit = (KNOWN_PROVIDERS as readonly string[]).includes(exchange.toLowerCase());
    const list = picked ? [picked] : explicit ? [] : able;
    const preferred = active.get(id);
    return [...list].sort((a, b) => {
      const ca = (cooling.get(a.id) ?? 0) > now ? 1 : 0;
      const cb = (cooling.get(b.id) ?? 0) > now ? 1 : 0;
      if (ca !== cb) return ca - cb;
      return Number(b.id === preferred) - Number(a.id === preferred);
    });
  };

  const setActive = (id: string, provider: string) => {
    // A-006: never pin a provider the current mode does not allow. A late
    // resolve for the outgoing feed must not re-pin it — the toggle alone
    // chooses the feed, and a pin is only ever written for the serving
    // feed. (The mode switch also aborts in-flight loads; this is the
    // backstop for a load that completes despite the abort.)
    if (!modeAllowsId(provider)) return;
    if (active.get(id) === provider) return;
    active.set(id, provider);
    if (options.hybrid) {
      resolved.delete(id);
      resolvedAt.delete(id);
      void resolveSymbol(id).catch(() => undefined);
    }
    if (quoteSources.get(id) !== provider) {
      lastQuote.delete(id);
      quoteSources.delete(id);
    }
    notify(providerListeners);
    // The strip must show the ACTUAL data source (Phase 4 issue 1). The
    // live providers report their own streaming state, but a poll-based
    // provider never does — so when one of them is the provider actually
    // serving this symbol, report it here as "cached": it is serving data,
    // but via poll, not a live stream. Without this the strip read
    // "Disconnected" on every feed while the chart had candles from the
    // invisible fallback. Never "online": that word is reserved for a live
    // streaming connection. (Covers the archived Yahoo / TradingView
    // providers too; the relay and Deriv never hit this branch.)
    if (provider === "yahoo" || provider === "tradingview") {
      feedStatus.report(provider, "cached", `serving ${id} via poll`);
    }
    if (interest.includes(id)) applyInterest();
  };

  const noteFailure = (provider: string, err: unknown) => {
    if (err instanceof ProviderError && err.status === 429) cooling.set(provider, Date.now() + COOLDOWN_MS);
  };

  /** Run `op` on each provider for `id` until one gives a usable answer. */
  async function firstUsable<T>(
    id: string,
    op: (p: MarketProvider, signal?: AbortSignal) => Promise<T>,
    usable: (value: T) => boolean,
    what: string,
    candidates = route(id),
    callerSignal?: AbortSignal,
    // Deep history (base bars needed > 2,000, e.g. a 1d/2,000 load) gets a
    // longer overall deadline and a longer Deriv attempt: daily pages are
    // slow, and a short cap returns a partial window that looks exactly
    // like an upstream limit. Ported from main (090ee6a3).
    deepHistory = false,
  ): Promise<{ value: T; provider: string } | null> {
    const errors: string[] = [];
    let empty: { value: T; provider: string } | null = null;
    const deadline = Date.now() + (options.hybrid ? (deepHistory ? 36_000 : 18_000) : Number.MAX_SAFE_INTEGER);
    for (const p of candidates) {
      if (callerSignal?.aborted) throw abortError(callerSignal);
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const attempt = new AbortController();
      const unlink = linkRequestSignal(attempt, callerSignal);
      const signal = attempt.signal;
      try {
        const value = await raceWithSignal(withTimeout(op(p, signal), options.hybrid ? Math.min(remaining, what === "history" && p.id === "deriv" ? (deepHistory ? 25_000 : 11_000) : what === "metadata" ? FIRST_USABLE_TIMEOUT_MS : 6000) : (deepHistory && p.id === "deriv" ? 25_000 : FIRST_USABLE_TIMEOUT_MS), `${p.id} ${what}`), callerSignal);
        if (what === "history") diagnostics.history(p.id, true);
        if (usable(value)) return { value, provider: p.id };
        empty ??= { value, provider: p.id };
      } catch (err) {
        attempt.abort(); // Cancel incomplete upstream work, not successful attempts.
        // An aborted load is not a provider failure: never fail over to
        // the next provider — the caller asked for this load to stop.
        if (callerSignal?.aborted) throw abortError(callerSignal);
        if (isAbortError(err)) throw err;
        if (what === "history") diagnostics.history(p.id, false, (err as Error).message);
        noteFailure(p.id, err);
        errors.push((err as Error).message);
      } finally { unlink(); }
    }
    if (empty) return empty;
    if (errors.length > 0) throw new Error(`No provider could load ${what} for ${id}: ${errors.join("; ")}`);
    return null;
  }

  /**
   * Ask every provider for `query` at once, each with a hard timeout (a
   * provider that ignores its AbortSignal must not hang the search).
   * `searchSymbols` and `searchInstruments` share this; only their merging
   * differs (flat + deduped vs one row per instrument). Failures are
   * collected as "provider: reason" so the others still answer.
   */
  async function searchAllProviders(
    query: string,
    type?: string,
    callerSignal?: AbortSignal,
  ): Promise<{ settled: PromiseSettledResult<SymbolSearchResult[]>[]; errors: string[]; searched: MarketProvider[] }> {
    // Search only the active mode's providers: relay results and backup
    // results must never be mixed in one answer.
    const searchable = providers.filter(modeAllows);
    const settled = await Promise.allSettled(
      searchable.map(async (p) => {
        const controller = new AbortController();
        const unlink = linkRequestSignal(controller, callerSignal);
        const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
        try {
          return await raceWithSignal(withTimeout(p.search(query, type, controller.signal), SEARCH_TIMEOUT_MS, `${p.id} search`), callerSignal);
        } catch (error) {
          controller.abort();
          throw error;
        } finally {
          clearTimeout(timer);
          unlink();
        }
      }),
    );
    if (callerSignal?.aborted) throw abortError(callerSignal);
    const errors: string[] = [];
    settled.forEach((s, i) => {
      if (s.status === "rejected") {
        noteFailure(searchable[i]!.id, s.reason);
        const message = (s.reason as Error)?.message ?? String(s.reason);
        errors.push(message.startsWith(searchable[i]!.id) ? message : `${searchable[i]!.id}: ${message}`);
      }
    });
    return { settled, errors, searched: searchable };
  }

  const providerFor = (id: string): MarketProvider | undefined => {
    const name = active.get(id);
    // A-006: a pin for a provider the current mode does not allow is stale
    // (a flip clears pins, but a late resolve must never resurrect one) —
    // ignore it and fall through to the mode-filtered route, so ticks and
    // interest can never flow to the outgoing feed.
    const pinned = name && modeAllowsId(name)
      ? providers.find((p) => p.id === name && p.canHandle(id))
      : undefined;
    return pinned ?? route(id)[0];
  };

  function applyInterest(only?: readonly MarketProvider[]) {
    const targets = only ?? providers;
    const groups = new Map<MarketProvider, string[]>(targets.map((p) => [p, []]));
    for (const id of interest) {
      const p = providerFor(id);
      if (p && groups.has(p)) groups.get(p)!.push(id);
    }
    if (!streamEnabled) return;
    for (const [p, ids] of groups) {
      // One provider's throw must not take down the rest: the relay is
      // applied first and a failing backup provider used to abort the
      // whole loop (and, through pushInterest, wedge the interest).
      try {
        p.setInterest(ids, (tick) => emit(tick, p.id));
      } catch (err) {
        console.error(`[market] ${p.id} setInterest threw`, err);
      }
    }
  }

  async function resolveSymbol(id: string): Promise<Symbol | null> {
    const known = resolved.get(id);
    if (known && (!options.hybrid || Date.now() - (resolvedAt.get(id) ?? 0) < 300_000)) return known;
    const pinned = options.hybrid ? active.get(id) : undefined;
    const key = JSON.stringify([id, pinned]);
    let pending = resolving.get(key);
    if (!pending) {
      const candidates = route(id).filter((p) => pinned == null || p.id === pinned);
      pending = (async (): Promise<Symbol | null> => {
        let lastError: Error | null = null;
        for (let attempt = 0; attempt < RESOLVE_ATTEMPTS; attempt++) {
          try {
            const hit = await firstUsable(id, (p) => p.resolve(id), (s) => s != null, "metadata", candidates);
            const selected = options.hybrid ? active.get(id) : undefined;
            if (selected != null && hit?.provider !== selected) return null;
            const metadata = hit?.value;
            const symbol = metadata ? { ...metadata, name: id } : null;
            if (symbol) {
              resolved.set(id, symbol);
              resolvedAt.set(id, Date.now());
              while (resolved.size > 512) { const oldest = resolved.keys().next().value; if (oldest === undefined) break; resolved.delete(oldest); resolvedAt.delete(oldest); }
              for (const fn of [...resolvedListeners]) fn(symbol);
              notify(symbolListeners);
            }
            return symbol;
          } catch (err) {
            lastError = err as Error;
            if (isAbortError(err)) break;
            // A failed resolve used to vanish silently: the fire-and-
            // forget call sites swallow it, no entry was cached, and no
            // retry was ever scheduled. Record it per provider so the
            // monitor shows it, then retry with backoff.
            for (const p of candidates) diagnostics.resolve(p.id, false, lastError.message);
            if (attempt < RESOLVE_ATTEMPTS - 1) {
              await new Promise((resolve) => setTimeout(resolve, RESOLVE_RETRY_DELAYS_MS[attempt] ?? 1500));
            }
          }
        }
        throw lastError ?? new Error(`No provider could load metadata for ${id}`);
      })()
        .finally(() => resolving.delete(key));
      resolving.set(key, pending);
    }
    return pending;
  }

  /**
   * The session rule for a symbol, from its resolved record when present.
   * Otherwise joins the in-flight resolve (kicked off at the top of the
   * load) — bounded, so a slow relay cannot stall the chart: after 1.5 s
   * the caller falls back to the epoch grid for this load, and the next
   * load (the resolve is cached by then) aggregates on the session.
   */
  async function sessionRuleFor(id: string): Promise<SessionRule | undefined> {
    const known = resolved.get(id);
    if (known) return ruleForSessionSpec({ session: known.session, timezone: known.sessionTimezone }, known.category);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raced = await Promise.race([
        resolveSymbol(id).catch(() => null),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 1500);
        }),
      ]);
      if (!raced) return undefined;
      return ruleForSessionSpec({ session: raced.session, timezone: raced.sessionTimezone }, raced.category);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * Cancellation for candle loads (Phase 6 issue 3): the latest primary
   * load wins. A primary load is a fresh chart load for a symbol/timeframe
   * (no fromMs/toMs window); starting one aborts the previous primary and
   * any scroll-back / background load for another symbol/timeframe, so a
   * switch never leaves the old instrument's fetch running to deliver
   * stale bars late. Scroll-back loads (fromMs/toMs) and the gap-fill
   * recovery are side loads: they get their own controller, never abort
   * the primary, and are aborted only when a primary for another
   * symbol/timeframe starts. A caller-passed signal (React Query's) is
   * combined with the slot's own controller, so either aborts the fetch.
   */
  let candleLoad: { controller: AbortController; symbol: string; timeframe: string } | null = null;
  const candleSideLoads = new Set<{ controller: AbortController; symbol: string; timeframe: string }>();

  const abortStaleCandleLoads = (symbol: string, timeframe: string, primary: boolean) => {
    if (primary && candleLoad) {
      candleLoad.controller.abort();
      candleLoad = null;
    }
    for (const side of [...candleSideLoads]) {
      if (side.symbol !== symbol || side.timeframe !== timeframe) {
        side.controller.abort();
        candleSideLoads.delete(side);
      }
    }
  };

  // A-006: every in-flight candle load, for the mode switch only (see the
  // registration in compositeGetHistoryPage). A feed flip aborts all of
  // them so a load started on the outgoing feed can never deliver its
  // bars late — the race rejects with AbortError and the post-await
  // setActive never runs for it.
  const inFlightCandleLoads = new Set<{ controller: AbortController; symbol: string; timeframe: string }>();
  const abortAllCandleLoads = () => {
    for (const entry of [...inFlightCandleLoads]) {
      entry.controller.abort();
      inFlightCandleLoads.delete(entry);
    }
  };

  async function compositeGetHistoryPage(req: CandleRequest, opts?: { background?: boolean }): Promise<HistoryPage & { provider?: string }> {
    if (!opts?.background && req.fromMs == null && req.toMs == null) lastTf.set(req.symbol, req.timeframe);
    // Charting a symbol is reason enough to know its metadata.
    void resolveSymbol(req.symbol).catch(() => undefined);
    // A scroll-back window may legitimately be empty (weekend, pre-listing):
    // only the first provider that can serve the symbol answers it.
    const scrollBack = req.toMs != null;
    const windowed = req.fromMs != null || req.toMs != null;
    const primary = !windowed && !opts?.background;
    const controller = new AbortController();
    const unlink = linkRequestSignal(controller, req.signal);
    const signal = controller.signal;
    const entry = { controller, symbol: req.symbol, timeframe: req.timeframe };
    if (primary && !options.hybrid) {
      abortStaleCandleLoads(req.symbol, req.timeframe, true);
      candleLoad = entry;
    } else if (!options.hybrid) {
      abortStaleCandleLoads(req.symbol, req.timeframe, false);
      candleSideLoads.add(entry);
    }
    // A-006: every in-flight candle load registers here (both modes) so a
    // feed flip can abort them all. This is deliberately separate from the
    // latest-load-wins slot above: hybrid mode leaves that slot alone so
    // independent charts can load concurrently, but a mode switch is
    // global — no load started on the outgoing feed may deliver late.
    inFlightCandleLoads.add(entry);
    try {
      // The signal goes to the providers (so their fetches stop promptly)
      // and the race is the backstop: a provider that ignores its signal
      // still cannot deliver stale bars late.
      // After the first successful history load, pin the venue until the user
      // selects another provider-qualified symbol. Never splice venue histories.
      const pinned = options.hybrid ? active.get(req.symbol) : undefined;
      const candidates = pinned ? route(req.symbol).filter((p) => p.id === pinned) : route(req.symbol);
      // The aggregation shortfall rides alongside the rows: candlesFromMeta
      // reports it, and the loader unwraps the rows for the cache. A cached
      // hit never calls the loader, so the recorded shortfall comes from
      // the winning page itself (`hit.value`) — including a cached page,
      // whose shortfall must travel with its rows until a genuinely fuller
      // load arrives. A complete window clears a previously recorded
      // shortfall for the same key.
      const hit = await raceWithSignal(
        firstUsable(
          req.symbol,
          (p, attemptSignal) =>
            history
              ? history.read(p.id, { ...req, signal: attemptSignal ?? signal }, async (upstreamSignal) => {
                  const m = await candlesFromMeta(p, { ...req, signal: upstreamSignal }, () => sessionRuleFor(req.symbol));
                  return m;
                })
              : candlesFromMeta(p, { ...req, signal: attemptSignal ?? signal }, () => sessionRuleFor(req.symbol)),
          (page) => page.candles.length > 0 || scrollBack,
          "history",
          candidates,
          signal,
          candidates.some((p) => {
            if (p.id !== "deriv") return false;
            const base = baseTimeframe(req.timeframe, p.timeframes);
            const factor = base ? Math.ceil(timeframeSeconds(req.timeframe) / timeframeSeconds(base)) : 1;
            return (req.limit != null ? (req.limit + 1) * factor : 0) > 2_000;
          }),
        ),
        signal,
      );
      if (!hit) return { candles: [], shortfall: null };
      const chosen = active.get(req.symbol);
      if (options.hybrid && chosen && chosen !== hit.provider) {
        throw new ProviderError(chosen, "history source changed during request; retry on selected venue");
      }
      const { shortfall } = hit.value;
      if (shortfall?.stopReason === "ended-rate-limit") cooling.set(hit.provider, Date.now() + COOLDOWN_MS);
      if (!windowed) {
        const key = shortfallKey(req.symbol, req.timeframe, req.limit);
        if (shortfall) {
          shortfalls.set(key, shortfall);
          while (shortfalls.size > 256) shortfalls.delete(shortfalls.keys().next().value!);
        } else {
          shortfalls.delete(key);
        }
      }
      if (hit.value.candles.length > 0 && (!options.hybrid || !chosen)) setActive(req.symbol, hit.provider);
      return { ...hit.value, provider: hit.provider };
    } catch (error) {
      controller.abort();
      throw error;
    } finally {
      unlink();
      inFlightCandleLoads.delete(entry);
      if (primary) {
        if (candleLoad === entry) candleLoad = null;
      } else {
        candleSideLoads.delete(entry);
      }
    }
  }

  return {
    getSymbols: () => Promise.resolve([...resolved.values()]),

    getHistoryPage: (req: CandleRequest) => compositeGetHistoryPage(req),
    getCandles: async (req: CandleRequest) => (await compositeGetHistoryPage(req)).candles,

    async prefetchChartHistory(req) {
      const now = Date.now();
      if (!history || !streamEnabled || req.signal?.aborted || prefetching.size >= 2) return;
      const provider = providerFor(req.symbol);
      // Warm only native intervals on the preferred venue. Custom
      // aggregation and failover are reserved for deliberate chart loads.
      if (!provider || (cooling.get(provider.id) ?? 0) > now ||
          !provider.timeframes?.includes(req.timeframe) || req.limit == null || req.limit < 1 || req.limit > 500) return;
      const key = JSON.stringify([provider.id, req.symbol, req.timeframe, req.limit]);
      if (prefetching.has(key) || (prefetchAfter.get(key) ?? 0) > now) return;
      prefetching.add(key);
      prefetchAfter.set(key, now + 15_000);
      while (prefetchAfter.size > 128) prefetchAfter.delete(prefetchAfter.keys().next().value!);
      const controller = new AbortController();
      const unlink = linkRequestSignal(controller, req.signal);
      const timer = setTimeout(() => controller.abort(), 8_000);
      try {
        await history.read(provider.id, { ...req, signal: controller.signal }, (signal) =>
          candlesFromMeta(provider, { ...req, signal }));
      } catch (error) {
        if (!req.signal?.aborted && !controller.signal.aborted && !isAbortError(error)) noteFailure(provider.id, error);
        controller.abort();
      } finally {
        clearTimeout(timer);
        unlink();
        prefetching.delete(key);
      }
    },

    setPrimaryHistoryView(symbol, timeframe) {
      primaryHistoryView = { symbol, timeframe };
    },

    async getQuote(symbol: string): Promise<Quote | null> {
      void resolveSymbol(symbol).catch(() => undefined);
      const live = lastQuote.get(symbol);
      if (live && (!options.hybrid || hasFreshQuote(symbol))) return { ...live };
      if (options.hybrid) return null; // Do not fabricate a fresh quote from historical stats.
      const hit = await firstUsable(symbol, (p) => p.getStats(symbol), (s) => s != null, "a quote").catch(() => null);
      const stats = hit?.value;
      if (!stats) return null;
      // No quote time, no fresh quote: a stats price must never be
      // stamped "now". (Hybrid already returns null here.)
      if (stats.asOfMs == null) return null;
      return { symbol, bid: stats.last, ask: stats.last, timestamp: stats.asOfMs, priceBasis: "last", source: hit?.provider };
    },

    async getQuoteStats(symbol: string): Promise<QuoteStats | null> {
      if (!options.hybrid) {
        const hit = await firstUsable(symbol, (p) => p.getStats(symbol), (s) => s != null, "a quote");
        return hit?.value ?? null;
      }
      // Stats must come from the same venue as the chart when one is known.
      const pinned = active.get(symbol);
      const candidates = pinned ? route(symbol).filter((p) => p.id === pinned) : route(symbol);
      const hit = await firstUsable(symbol, (p) => {
        const key = JSON.stringify([p.id, symbol]);
        const cached = statsCache.get(key);
        if (cached && Date.now() - cached.at < 5000) return Promise.resolve({ ...cached.value });
        const pending = statsFlights.get(key);
        if (pending) return pending;
        const task = withTimeout(Promise.resolve().then(() => p.getStats(symbol)), FIRST_USABLE_TIMEOUT_MS, p.id + " stats").then((value) => {
          if (value && Number.isFinite(value.last) && value.last > 0) {
            statsCache.delete(key);
            statsCache.set(key, { at: Date.now(), value: { ...value } });
            while (statsCache.size > 128) {
              const oldest = statsCache.keys().next().value;
              if (oldest === undefined) break;
              statsCache.delete(oldest);
            }
            return value;
          }
          return null;
        }).finally(() => {
          if (statsFlights.get(key) === task) statsFlights.delete(key);
        });
        statsFlights.set(key, task);
        return task;
      }, (s) => s != null, "a quote", candidates);
      const selected = active.get(symbol);
      if (selected != null && hit?.provider !== selected) return null;
      return hit?.value ?? null;
    },

    async searchSymbols(query: string, type?: string): Promise<SymbolSearchResponse> {
      const { settled, errors, searched } = await searchAllProviders(query, type);
      const seen = new Set<string>();
      const results: SymbolSearchResult[] = [];
      // The relay's search is TradingView's own search and ranks by its
      // relevance (MSFT first for "MSF"); its order leads, then Deriv's.
      const order = searched.map((_, i) => i).sort((x, y) => Number(searched[y]!.id === "tvrelay") - Number(searched[x]!.id === "tvrelay"));
      order.forEach((i) => {
        const s = settled[i]!;
        if (s.status === "rejected") return;
        for (const r of s.value) {
          const key = r.id.toUpperCase();
          if (seen.has(key)) continue;
          seen.add(key);
          results.push(r);
        }
      });
      return { results, errors };
    },

    async searchInstruments(query: string, type?: string, source?: string, signal?: AbortSignal): Promise<InstrumentSearchResponse> {
      const q = query.trim();
      const errors: string[] = [];
      const raw: SymbolSearchResult[] = [];
      if (q) {
        // A query searches every provider at once, like searchSymbols.
        const { settled, errors: searchErrors } = await searchAllProviders(q, type, signal);
        errors.push(...searchErrors);
        for (const s of settled) {
          if (s.status === "fulfilled") raw.push(...s.value);
        }
      } else {
        // No query: browse the feed index — the active mode's providers'
        // known instruments. Providers without a list (Yahoo, TradingView)
        // are search-only and simply contribute nothing here.
        const browsable = providers.filter(modeAllows);
        const settled = await raceWithSignal(Promise.allSettled(browsable.map((p) => withTimeout(p.listSymbols?.() ?? Promise.resolve([]), SEARCH_TIMEOUT_MS, p.id + " catalogue"))), signal);
        settled.forEach((s, i) => {
          if (s.status === "rejected") {
            errors.push(`${browsable[i]!.id}: ${(s.reason as Error)?.message ?? String(s.reason)}`);
            return;
          }
          for (const sym of s.value) {
            raw.push({
              id: sym.ticker,
              symbol: sym.ticker.includes(":") ? sym.ticker.slice(sym.ticker.indexOf(":") + 1) : sym.ticker,
              exchange: browsable[i]!.id.toUpperCase(),
              description: sym.name,
              type: (sym.category ?? sym.group).toLowerCase(),
              provider: browsable[i]!.id,
            });
          }
        });
      }
      // A query lists one row per provider variant (Prtha's rule, 1 Dec
      // 2026): XAUUSD shows OANDA:XAUUSD, VANTAGE:XAUUSD, FXCM:XAUUSD, …
      // each independent with its own label, exactly like TradingView.
      // The empty-query browse list keeps the grouped row (one row per
      // instrument, badges per source).
      const groups = rankGroups(
        filterBySource(filterByCategory(q ? groupSearchVariants(raw) : groupSearchResults(raw), type ?? ""), source ?? ""),
        q,
      );
      return { groups, total: groups.length, errors };
    },

    resolveSymbol,

    getActiveProvider: (symbol: string) => active.get(symbol) ?? null,

    getHistoryShortfall: (symbol: string, timeframe: string, limit?: number) =>
      shortfalls.get(shortfallKey(symbol, timeframe, limit)) ?? null,

    getProviderCooldownRemainingMs: (provider: string) =>
      Math.max(0, (cooling.get(provider) ?? 0) - Date.now()),

    async fetchTicks(symbol: string, request: TickHistoryRequest, signal?: AbortSignal): Promise<DerivTickPage> {
      // Tick history is a per-symbol source, not the candle provider's:
      // Deriv serves frx* ticks even when another provider served the
      // candles (failover chart). Try the pinned provider first, then the
      // other route providers that offer tick history. route() already
      // returns only the picked venue for an explicitly-prefixed symbol,
      // so an explicit pick never silently substitutes another venue.
      const ordered = [providerFor(symbol), ...route(symbol)].filter(
        (p, i, a): p is MarketProvider => p != null && a.indexOf(p) === i,
      );
      for (const provider of ordered) {
        if (!provider.fetchTicks) continue;
        const page = await provider.fetchTicks(request, signal);
        return { ...page, provider: page.provider ?? provider.id };
      }
      throw new ProviderError("composite", `no tick history for ${symbol}`);
    },

    hasFreshQuote,

    getConnectionState: () => computeConnState(),

    getFeedMode: () => feedMode,

    onFeedModeChange(handler: (mode: FeedMode) => void) {
      modeListeners.add(handler);
      return () => {
        modeListeners.delete(handler);
      };
    },

    onConnectionChange(handler: (state: ConnectionState) => void) {
      if (streamEnabled) unsubscribeFeed ??= feedStatus.subscribe(onFeedState);
      connListeners.add(handler);
      return () => {
        connListeners.delete(handler);
      };
    },

    canServeTimeframe: (symbol: string, tf: string) => {
      const pinned = options.hybrid ? active.get(symbol) : undefined;
      return route(symbol).some((p) => (pinned == null || p.id === pinned) && baseTimeframe(tf, p.timeframes) !== null);
    },

    onActiveProviderChange(handler) {
      providerListeners.add(handler);
      return () => providerListeners.delete(handler);
    },

    onSymbolsChange(handler) {
      symbolListeners.add(handler);
      return () => symbolListeners.delete(handler);
    },

    onResolved(handler) {
      resolvedListeners.add(handler);
      return () => resolvedListeners.delete(handler);
    },

    subscribe(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },

    setSymbolInterest(symbols: string[]) {
      if (streamEnabled && symbols.length) unsubscribeFeed ??= feedStatus.subscribe(onFeedState);
      const next = [...new Set(symbols.filter(Boolean))];
      if (next.join(",") === interest.join(",")) return;
      interest = next;
      for (const id of lastQuote.keys()) if (!next.includes(id)) { lastQuote.delete(id); quoteSources.delete(id); }
      applyInterest();
      refreshConnState();
    },

    connect: () => { streamEnabled = true; unsubscribeFeed ??= feedStatus.subscribe(onFeedState); applyInterest(); if (options.hybrid && !freshnessTimer) freshnessTimer = setInterval(refreshConnState, 1000); if (hasBackup && !unsubscribeBackupToggle) unsubscribeBackupToggle = subscribeBackupEnabled(recheckMode); recheckMode(); refreshConnState(); },

    disconnect() {
      streamEnabled = false;
      unsubscribeFeed?.(); unsubscribeFeed = undefined;
      unsubscribeBackupToggle?.(); unsubscribeBackupToggle = undefined;
      if (freshnessTimer) clearInterval(freshnessTimer);
      freshnessTimer = undefined;
      lastQuote.clear();
      quoteSources.clear();
      history?.clear();
      prefetchAfter.clear();
      statsCache.clear();
      // One provider's throw must not abort the teardown of the rest
      // (same guard as applyInterest).
      for (const p of providers) {
        try {
          p.setInterest([], () => undefined);
        } catch (err) {
          console.error(`[market] ${p.id} setInterest threw on disconnect`, err);
        }
        try {
          p.dispose?.();
        } catch (err) {
          console.error(`[market] ${p.id} dispose threw`, err);
        }
      }
      refreshConnState();
    },

    startFeedHealth(intervalMs) {
      // Health checks probe the ACTIVE feed only: probing the inactive
      // feed would open its connection (Deriv's selftest is a live RPC)
      // and report it Online while the other feed serves — both feeds
      // online at once, which the switch forbids.
      return startFeedHealth(providers, intervalMs, (p) => modeAllows(p));
    },

    refreshActiveFeed(): Promise<void> {
      // One refresh at a time: a second tap while one is in flight
      // shares the running refresh instead of stacking reconnects.
      if (refreshInFlight) return refreshInFlight;
      refreshInFlight = (async () => {
        const activeProviders = providers.filter(modeAllows);
        if (streamEnabled) {
          // Force a fresh connection on the ACTIVE feed only: dispose
          // is each provider's own teardown (the relay drops its WS,
          // Deriv closes its socket, trade streams close theirs),
          // and re-applying the current interest rebuilds it
          // immediately instead of waiting out the reconnect backoff.
          // The gap-fill on reconnect then recovers any bars formed
          // while the stream was down, exactly as on a natural drop.
          // Inactive providers are never called — no dispose, no
          // setInterest — so the either/or rule holds through a
          // refresh: a relay-mode refresh never opens a backup
          // socket, and a backup-mode refresh never touches the relay.
          for (const p of activeProviders) {
            try { p.dispose?.(); } catch { /* a failed teardown must not block the re-subscribe */ }
          }
          applyInterest(activeProviders);
        }
        // Fresh quotes: drop the 5 s quote-stats cache so the next
        // watchlist poll fetches live quotes instead of cached rows.
        statsCache.clear();
        // Full (non-lightweight) health probe for the active feed's
        // providers, now — not the next timer cycle. The real outcome
        // lands in diagnostics and the monitor shows it; a failed
        // probe still shows failed, nothing is faked.
        await runFeedHealthCheck(activeProviders);
      })().finally(() => {
        refreshInFlight = null;
      });
      return refreshInFlight;
    },
  };
}
