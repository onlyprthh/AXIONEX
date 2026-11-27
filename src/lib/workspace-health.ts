import type { FeedState } from "../market/feeds/status.ts";
export type QuoteHealth = "replay" | "offline" | "waiting" | "cached" | "delayed" | "recent" | "aging";
export function quoteAgeMs(timestamp: number | undefined, now: number): number | null {
  if (timestamp == null || !Number.isFinite(timestamp) || timestamp <= 0 || !Number.isFinite(now)) return null;
  const ms = timestamp < 1e12 ? timestamp * 1000 : timestamp;
  // Large future timestamps are invalid, not evidence of a fresh quote.
  if (ms > now + 5000) return null;
  return Math.max(0, now - ms);
}
export function classifyQuote({ replay, networkOnline, feedState, timestamp, delayed, now }: {
  replay: boolean; networkOnline: boolean; feedState?: FeedState;
  timestamp?: number; delayed?: boolean; now: number;
}): QuoteHealth {
  if (replay) return "replay";
  if (!networkOnline || feedState === "offline" || feedState === "disconnected") return "offline";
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
