import type { CandleRequest, HistoryShortfall } from "../adapter/types.ts";
import type { Candle } from "../services/schemas.ts";
import { abortError, raceWithSignal } from "./abort.ts";

export interface HistoryPage {
  candles: Candle[];
  shortfall: HistoryShortfall | null;
}

interface Entry { page: HistoryPage; expires: number }
interface Flight { controller: AbortController; promise: Promise<HistoryPage>; users: number; settled: boolean }

function copyPage(page: HistoryPage): HistoryPage {
  return {
    candles: page.candles.map((row) => ({ ...row })),
    shortfall: page.shortfall && { ...page.shortfall },
  };
}

export interface HistoryCacheOptions {
  maxBars?: number;
  maxEntries?: number;
  latestTtlMs?: number;
  historicalTtlMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

/** In-memory, source-scoped LRU and concurrent request coalescing.
 * No persistence, redistribution or stale-on-error fallback. Each caller
 * owns its cancellation; the upstream aborts only when the last leaves.
 */
export class HistoryCache {
  private readonly entries = new Map<string, Entry>();
  private readonly flights = new Map<string, Flight>();
  private bars = 0;
  private readonly maxBars: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly latestTtl: number;
  private readonly historicalTtl: number;
  private readonly timeoutMs: number;

  constructor(options: HistoryCacheOptions = {}) {
    this.maxBars = options.maxBars ?? 50_000;
    this.maxEntries = options.maxEntries ?? 64;
    this.now = options.now ?? Date.now;
    this.latestTtl = options.latestTtlMs ?? 1500;
    this.historicalTtl = options.historicalTtlMs ?? 60_000;
    this.timeoutMs = options.timeoutMs ?? 27_000;
  }

  private key(provider: string, req: CandleRequest): string {
    return JSON.stringify([provider, req.symbol, req.timeframe, req.limit ?? null, req.fromMs ?? null, req.toMs ?? null]);
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.bars -= entry.page.candles.length;
    this.entries.delete(key);
  }

  private put(key: string, req: CandleRequest, page: HistoryPage): void {
    if (!page.candles.length || page.candles.length > this.maxBars) return;
    this.delete(key);
    // Deep loads (limit ≥ 500) and short loads keep the historical TTL
    // (60 s), not the 1.5 s latest TTL: a 2,000-bar deep load is otherwise
    // effectively uncached after 1.5 s and every refetch re-pays the full
    // walk. A cached short page keeps travelling with its shortfall, so a
    // refetch never presents the partial window as complete.
    const deep = (req.limit ?? 0) >= 500 || page.shortfall != null;
    const ttl = deep || (req.toMs != null && req.toMs < this.now() - 86_400_000) ? this.historicalTtl : this.latestTtl;
    this.entries.set(key, { page: copyPage(page), expires: this.now() + ttl });
    this.bars += page.candles.length;
    while (this.entries.size > this.maxEntries || this.bars > this.maxBars) {
      const first = this.entries.keys().next().value;
      if (first === undefined) break;
      this.delete(first);
    }
  }

  async read(provider: string, req: CandleRequest, load: (signal: AbortSignal) => Promise<HistoryPage>): Promise<HistoryPage> {
    if (req.signal?.aborted) throw abortError(req.signal);
    const key = this.key(provider, req);
    const cached = this.entries.get(key);
    if (cached) {
      this.delete(key);
      if (cached.expires > this.now()) {
        this.entries.set(key, cached);
        this.bars += cached.page.candles.length;
        return copyPage(cached.page);
      }
    }
    let flight = this.flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      const task: Flight = { controller, users: 0, settled: false, promise: Promise.resolve({ candles: [], shortfall: null }) };
      // The shared timeout also terminates providers that ignore abort.
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(provider + " history timed out"));
          controller.abort();
        }, this.timeoutMs);
      });
      task.promise = Promise.race([raceWithSignal(Promise.resolve().then(() => {
        if (controller.signal.aborted) throw abortError(controller.signal);
        return load(controller.signal);
      }), controller.signal), deadline]).then((page) => {
        if (!controller.signal.aborted) this.put(key, req, page);
        return page;
      }).finally(() => {
        if (timeout !== undefined) clearTimeout(timeout);
        task.settled = true;
        if (this.flights.get(key) === task) this.flights.delete(key);
      });
      flight = task;
      this.flights.set(key, task);
    }
    flight.users++;
    try {
      return copyPage(await raceWithSignal(flight.promise, req.signal));
    } finally {
      flight.users--;
      if (flight.users === 0 && !flight.settled) {
        if (this.flights.get(key) === flight) this.flights.delete(key);
        flight.controller.abort();
      }
    }
  }

  clear(): void {
    this.entries.clear();
    this.bars = 0;
    for (const flight of this.flights.values()) flight.controller.abort();
    this.flights.clear();
  }
}
