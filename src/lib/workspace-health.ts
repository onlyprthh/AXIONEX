import type { FeedState } from "../market/feeds/status.ts";
import { marketStatusAt, zonedParts, type SymbolSessions } from "../market/session.ts";
import { barEndSec, isTimeframe } from "../market/timeframes.ts";

export type QuoteHealth = "replay" | "offline" | "closed" | "reconnecting" | "waiting" | "cached" | "delayed" | "recent" | "aging";

export function quoteAgeMs(timestamp: number | undefined, now: number): number | null {
  if (timestamp == null || !Number.isFinite(timestamp) || timestamp <= 0 || !Number.isFinite(now)) return null;
  const ms = timestamp < 1e12 ? timestamp * 1000 : timestamp;
  if (ms > now + 5000) return null;
  return Math.max(0, now - ms);
}

/** A known session is authoritative. Use the standard NY FX week only for FX. */
export function scheduledClosure(sessions: SymbolSessions | null, category: string | undefined, now: number): string | null {
  if (sessions) {
    const status = marketStatusAt(sessions, now);
    if (status === "holiday") return "Exchange holiday";
    return status === "close" ? "Outside exchange trading hours" : null;
  }
  if (category?.toLowerCase() !== "forex") return null;
  const { dow, minute } = zonedParts(now, "America/New_York");
  const nyClose = 17 * 60;
  return dow === 6 || (dow === 5 && minute >= nyClose) || (dow === 0 && minute < nyClose)
    ? "Standard FX weekend hours (New York time)"
    : null;
}

/** One market-closure policy for health, banners and candle lifecycle. A
 * serving provider's explicit notice wins; a recent event can contradict
 * a generic calendar estimate. Unknown is not equivalent to confirmed open. */
export function resolveMarketClosure(notice: string | null, schedule: string | null, age: number | null): string | null {
  return notice ?? (age === null || age > 60_000 ? schedule : null);
}

/** An elapsed wall-clock interval does not prove that a candle is trading.
 * Only a recent event inside this actual candle establishes an active bar.
 * Return no deadline for closed, offline, expired or unconfirmed bars.
 * Never synthesize a quote or modify the provider's OHLC/timestamps. */
export function activeCandleRemainingSeconds({ barStart, timeframe, timestamp, now, closure, online }: {
  barStart: number; timeframe: string; timestamp?: number; now: number;
  closure: string | null; online: boolean;
}): number | null {
  if (!online || closure || !isTimeframe(timeframe) || !Number.isFinite(barStart) || barStart <= 0) return null;
  const age = quoteAgeMs(timestamp, now);
  if (timestamp == null || age === null || age > 60_000) return null;
  const quoteMs = timestamp < 1e12 ? timestamp * 1000 : timestamp;
  const end = barEndSec(barStart, timeframe);
  const nowSec = now / 1000;
  const eventSec = quoteMs / 1000;
  if (!Number.isFinite(end) || end <= barStart || nowSec < barStart || nowSec >= end || eventSec < barStart || eventSec >= end) return null;
  return end - nowSec;
}

export function classifyQuote({ replay, networkOnline, feedState, closed, timestamp, delayed, now }: {
  replay: boolean; networkOnline: boolean; closed?: boolean; feedState?: FeedState;
  timestamp?: number; delayed?: boolean; now: number;
}): QuoteHealth {
  if (replay) return "replay";
  if (!networkOnline) return "offline";
  if (closed) return "closed";
  if (feedState === "offline" || feedState === "disconnected") return "offline";
  if (feedState === "reconnecting") return "reconnecting";
  if (delayed) return "delayed";
  if (feedState === "cached") return "cached";
  const age = quoteAgeMs(timestamp, now);
  if (age === null) return "waiting";
  return age > 60_000 ? "aging" : "recent";
}

export function formatQuoteAge(age: number | null): string {
  if (age === null) return "No quote timestamp";
  if (age < 1000) return "Just now";
  if (age < 60_000) return Math.floor(age / 1000) + "s ago";
  if (age < 3_600_000) return Math.floor(age / 60_000) + "m ago";
  return Math.floor(age / 3_600_000) + "h ago";
}
