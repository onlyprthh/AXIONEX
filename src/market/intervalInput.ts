import type { Timeframe } from "./timeframes.ts";

/**
 * What the user typed in the "Change interval" box, TradingView's way.
 *
 * A plain number is minutes (3 → 3 minutes, 45 → 45 minutes, 90 → 90
 * minutes); the display normalises by basic calculation, so 60 becomes
 * 1 hour and 120 becomes 2 hours. A suffix picks the unit: 2h → 2 hours,
 * 1D/2d/5d → days, 1w/2w/3w/4w → weeks — and in THIS box `m` means month
 * (1m → 1 month, 2m → 2 months), never minutes. 120 and 2h are the same
 * interval. Anything else (letters, 0, decimals, seconds) is not an
 * interval.
 */

export interface ParsedInterval {
  /** The interval to switch the chart to. */
  tf: Timeframe;
  /** Spelled out, as under the input: "45 minutes", "1 hour", "2 months". */
  label: string;
}

const WORDS: Record<string, string> = {
  m: "minute",
  h: "hour",
  d: "day",
  w: "week",
  M: "month",
};

export function formatIntervalLabel(tf: Timeframe): string {
  const m = /^(\d+)(m|h|d|w|M)$/.exec(tf);
  if (!m) return tf;
  const n = Number(m[1]);
  const word = WORDS[m[2]!]!;
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Parse what the user typed; null when it is empty or not an interval. */
export function parseIntervalInput(raw: string): ParsedInterval | null {
  const text = raw.trim();
  if (!text) return null;
  const m = /^(\d+)\s*([hHdDwWmM])?$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const suffix = m[2]?.toLowerCase();
  if (!suffix) {
    // Plain number = minutes, normalised to hours when it divides evenly.
    if (n % 60 === 0) {
      const tf = `${n / 60}h` as Timeframe;
      return { tf, label: formatIntervalLabel(tf) };
    }
    const tf = `${n}m` as Timeframe;
    return { tf, label: formatIntervalLabel(tf) };
  }
  if (suffix === "m") {
    // In this box `m` is a month, never minutes.
    const tf = `${n}M` as Timeframe;
    return { tf, label: formatIntervalLabel(tf) };
  }
  const tf = `${n}${suffix}` as Timeframe;
  return { tf, label: formatIntervalLabel(tf) };
}
