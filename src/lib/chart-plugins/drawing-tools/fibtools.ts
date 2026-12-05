/**
 * Fibonacci retracement / extension levels: TradingView's factory default
 * levels and colours (line-tool-trend-based-fib-extension). The Fib
 * retracement tool and the 2-point Fib extension share this table; the
 * other Fib/Gann variants were removed by owner order (6 Dec 2026) and
 * their renderers, hit tests and level tables went with them.
 */

// TradingView palette names used by these defaults.
const GRAY = "#808080";
const RED = "#f23645";
const ORANGE = "#ff9800";
const IGUANA = "#4caf50";
const MINTY = "#089981";
const SKY = "#00bcd4";
const BLUE = "#2962ff";
const PURPLE = "#9c27b0";
const PINK = "#e91e63";

/** [coeff, visible, colour] — the fib retracement / extension / channel table. */
export const FIB_LEVELS_TV: [number, boolean, string][] = [
  [0, true, GRAY],
  [0.236, true, RED],
  [0.382, true, ORANGE],
  [0.5, true, IGUANA],
  [0.618, true, MINTY],
  [0.786, true, SKY],
  [1, true, GRAY],
  [1.618, true, BLUE],
  [2.618, true, RED],
  [3.618, true, PURPLE],
  [4.236, true, PINK],
  [1.272, false, ORANGE],
  [1.414, false, RED],
  [2.272, false, ORANGE],
  [2.414, false, IGUANA],
  [2, false, MINTY],
  [3, false, SKY],
  [3.272, false, GRAY],
  [3.414, false, BLUE],
  [4, false, RED],
  [4.272, false, PURPLE],
  [4.414, false, PINK],
  [4.618, false, ORANGE],
  [4.764, false, MINTY],
];

/**
 * The SDK colour for a fib coefficient, visible or hidden (FIB_LEVELS_TV).
 * A custom-added hidden level (e.g. 1.272) takes its TV colour instead of
 * the generic blue fallback — the visible table alone does not know it.
 */
export function fibLevelColor(level: number): string | undefined {
  return FIB_LEVELS_TV.find((l) => l[0] === level)?.[2];
}
