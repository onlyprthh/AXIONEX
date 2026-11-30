import type { QuoteStats } from "./types.ts";

/**
 * Last-known quote stats, cached in localStorage so a cold first load
 * shows real (labelled) prices instead of "—" while the first poll is
 * pending. The cache is only ever a placeholder: it is cleared the
 * moment fresh stats arrive, it is never presented as live, and it is
 * never invented — only stats a real poll returned are stored.
 *
 * The record also stores the feed mode it was saved under ("relay" /
 * "backup" / null when the adapter has no modes). A cache saved under
 * one mode is never reused under the other, so flipping to Backup
 * servers can never show relay prices as last-known (or vice versa).
 */

export const LAST_KNOWN_STATS_KEY = "axionex:last-known-stats:v1";

export interface LastKnownStats {
  savedAt: number;
  feedMode: string | null;
  stats: Record<string, QuoteStats>;
}

function isQuoteStats(value: unknown): value is QuoteStats {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as QuoteStats).last === "number" &&
    Number.isFinite((value as QuoteStats).last) &&
    typeof (value as QuoteStats).symbol === "string"
  );
}

export function readLastKnownStats(): LastKnownStats | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(LAST_KNOWN_STATS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastKnownStats>;
    if (!parsed || typeof parsed !== "object" || !parsed.stats || typeof parsed.stats !== "object") return null;
    const stats: Record<string, QuoteStats> = {};
    for (const [symbol, s] of Object.entries(parsed.stats)) {
      if (isQuoteStats(s)) stats[symbol] = s;
    }
    if (Object.keys(stats).length === 0) return null;
    return {
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
      feedMode: typeof parsed.feedMode === "string" ? parsed.feedMode : null,
      stats,
    };
  } catch {
    // Corrupt or unreadable cache: ignore it, never crash the load.
    return null;
  }
}

/**
 * Merge `stats` into the stored record (a 1-symbol detail poll must not
 * wipe the 16-symbol watchlist cache). A record saved under a different
 * feed mode is replaced, not merged.
 */
export function writeLastKnownStats(stats: Record<string, QuoteStats>, feedMode: string | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    const existing = readLastKnownStats();
    const merged =
      existing && existing.feedMode === feedMode ? { ...existing.stats, ...stats } : { ...stats };
    const payload: LastKnownStats = { savedAt: Date.now(), feedMode, stats: merged };
    localStorage.setItem(LAST_KNOWN_STATS_KEY, JSON.stringify(payload));
  } catch {
    // Storage full or unavailable — the cache is a nicety, never fatal.
  }
}
