import { TICK_MAX_TICKS, type BackfillResult } from "./tickVolume.ts";
import { abortError, raceWithSignal } from "./abort.ts";

export interface TickCacheOptions {
  maxEntries?: number;
  /** Total number of cached quote observations across all ranges. */
  maxTicks?: number;
  /** TTL for a live-anchored range (its end keeps moving). */
  latestTtlMs?: number;
  /** TTL for a historical range (end < now − 24 h): ticks are immutable. */
  historicalTtlMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

interface Entry {
  value: BackfillResult;
  /** Provider the cached ticks came from (key[0]); a hit whose stored
   *  provider differs from the requested one is treated as a miss. */
  provider: string;
  expires: number;
}

interface Flight {
  controller: AbortController;
  promise: Promise<BackfillResult>;
  users: number;
  settled: boolean;
}

/** Cache key: [provider, derivSymbol, rangeStartSec, rangeEndSec]. */
export type TickCacheKey = [string, string, number, number];

function keyOf(key: TickCacheKey): string {
  return JSON.stringify(key);
}

/**
 * In-memory, source-scoped LRU and concurrent request coalescing for
 * Deriv tick backfills, mirroring HistoryCache. No persistence,
 * redistribution or stale-on-error fallback. Each caller owns its
 * cancellation; the upstream aborts only when the last leaves.
 *
 * A provider/instrument/timeframe switch never reuses ticks across
 * instruments: the key carries the provider and the Deriv symbol, so a
 * switch simply misses. Call `invalidate` to drop one drawing's entry
 * (e.g. after a drag settles on a new range) or `clear` for a full reset.
 */
export class TickCache {
  private readonly entries = new Map<string, Entry>();
  private readonly flights = new Map<string, Flight>();
  private readonly maxEntries: number;
  private readonly maxTicks: number;
  private tickCount = 0;
  private readonly now: () => number;
  private readonly latestTtl: number;
  private readonly historicalTtl: number;
  private readonly timeoutMs: number;

  constructor(options: TickCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 64);
    this.maxTicks = Math.max(1, options.maxTicks ?? 200_000);
    this.now = options.now ?? Date.now;
    this.latestTtl = options.latestTtlMs ?? 30_000;
    this.historicalTtl = options.historicalTtlMs ?? 3_600_000;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  private delete(k: string): void {
    const entry = this.entries.get(k);
    if (entry) this.tickCount -= entry.value.ticks.length;
    this.entries.delete(k);
  }

  private trim(): void {
    while (this.entries.size > this.maxEntries || this.tickCount > this.maxTicks) {
      const first = this.entries.keys().next().value;
      if (first === undefined) break;
      this.delete(first);
    }
  }

  private put(key: TickCacheKey, rangeEndSec: number, value: BackfillResult): void {
    if (!value.ticks.length || value.ticks.length > this.maxTicks) return;
    const k = keyOf(key);
    this.delete(k);
    const historical = rangeEndSec * 1000 < this.now() - 86_400_000;
    const ttl = value.truncated ? this.latestTtl : historical ? this.historicalTtl : this.latestTtl;
    this.entries.set(k, { value, provider: key[0], expires: this.now() + ttl });
    this.tickCount += value.ticks.length;
    this.trim();
  }

  async read(
    key: TickCacheKey,
    load: (signal: AbortSignal) => Promise<BackfillResult>,
    signal?: AbortSignal,
  ): Promise<BackfillResult> {
    if (signal?.aborted) throw abortError(signal);
    const k = keyOf(key);
    const cached = this.entries.get(k);
    if (cached) {
      this.delete(k);
      if (cached.expires > this.now() && cached.provider === key[0]) {
        this.entries.set(k, cached);
        this.tickCount += cached.value.ticks.length;
        return cached.value;
      }
    }
    let flight = this.flights.get(k);
    if (!flight) {
      const controller = new AbortController();
      const task: Flight = { controller, users: 0, settled: false, promise: Promise.resolve({ ticks: [], requestsUsed: 0, truncated: false }) };
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error("tick backfill timed out"));
          controller.abort();
        }, this.timeoutMs);
      });
      task.promise = Promise.race([
        raceWithSignal(
          Promise.resolve().then(() => {
            if (controller.signal.aborted) throw abortError(controller.signal);
            return load(controller.signal);
          }),
          controller.signal,
        ),
        deadline,
      ])
        .then((value) => {
          if (!controller.signal.aborted) this.put(key, key[3], value);
          return value;
        })
        .finally(() => {
          if (timeout !== undefined) clearTimeout(timeout);
          task.settled = true;
          if (this.flights.get(k) === task) this.flights.delete(k);
        });
      flight = task;
      this.flights.set(k, flight);
    }
    flight.users++;
    try {
      return await raceWithSignal(flight.promise, signal);
    } finally {
      flight.users--;
      if (flight.users === 0 && !flight.settled) {
        if (this.flights.get(k) === flight) this.flights.delete(k);
        flight.controller.abort();
      }
    }
  }

  /**
   * Incremental live-tick append (P4): add newly observed quote ticks to
   * a cached live-anchored entry and return the merged page, or null when
   * there is no usable entry (no entry, expired, wrong provider, or a
   * historical range — historical ticks are immutable and never appended
   * to). Ticks already present (same second + price) are not duplicated.
   * The caller recomputes the profile from the merged ticks; no refetch.
   */
  appendTicks(key: TickCacheKey, ticks: readonly { time: number; price: number }[]): BackfillResult | null {
    if (!ticks.length) return null;
    const k = keyOf(key);
    const entry = this.entries.get(k);
    if (!entry || entry.provider !== key[0] || entry.expires <= this.now()) return null;
    const rangeEndSec = key[3];
    if (rangeEndSec * 1000 < this.now() - 86_400_000) return null; // historical: immutable
    const seen = new Set(entry.value.ticks.map((t) => `${t.time}:${t.price}`));
    const fresh = ticks.filter((t) => {
      const id = `${t.time}:${t.price}`;
      if (!Number.isSafeInteger(t.time) || t.time < key[2] || t.time > key[3] || !Number.isFinite(t.price) || t.price <= 0 || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (!fresh.length) return null;
    const merged = [...entry.value.ticks, ...fresh].sort((a, b) => a.time - b.time);
    const limit = Math.min(TICK_MAX_TICKS, this.maxTicks);
    const bounded = merged.slice(-limit);
    const value = { ...entry.value, ticks: bounded, truncated: entry.value.truncated || bounded.length < merged.length };
    // Refresh LRU order but preserve expiry so a live stream cannot keep
    // an incomplete historical fetch cached forever.
    this.delete(k);
    this.entries.set(k, { ...entry, value });
    this.tickCount += bounded.length;
    this.trim();
    return value;
  }

  invalidate(key: TickCacheKey): void {
    const k = keyOf(key);
    this.delete(k);
    const flight = this.flights.get(k);
    if (flight) { this.flights.delete(k); flight.controller.abort(); }
  }

  clear(): void {
    this.entries.clear();
    this.tickCount = 0;
    for (const flight of this.flights.values()) flight.controller.abort();
    this.flights.clear();
  }
}

/**
 * Session cache for profile tick backfills, shared by the chart.
 *
 * The walk timeout is 120 s, not the 30 s default: a full 25-page walk
 * pages serially through Deriv and legitimately exceeds 30 s on a
 * degraded feed, and progress streams to the chart meanwhile — the user
 * sees a partial profile long before the walk finishes, so the timeout
 * only guards a genuinely stuck flight.
 */
export const profileTickCache = new TickCache({ timeoutMs: 120_000 });
