/**
 * Quote-tick broadcast helpers (fix/live-candle).
 *
 * The relay's chart sessions only emit a bar message when the bar's OHLC
 * changes, so the app never saw TradingView's faster quote ticks — and the
 * live candle's close (the bid/ask mid) only moved when the book moved.
 * The quote session's last price (`lp`) changes ~2x as often as the mid,
 * so the relay now also broadcasts a lightweight `tick` message whenever
 * the quote book changes.
 *
 * Pure functions only (this file must stay importable by tests — index.ts
 * self-starts the server on import).
 */

export interface TickTriple {
  /** Last trade price. */
  lp: number;
  bid: number;
  ask: number;
}

/** True when the two triples carry the same price — the tick is a duplicate. */
export function sameTickTriple(a: TickTriple | null | undefined, b: TickTriple | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.lp === b.lp && a.bid === b.bid && a.ask === b.ask;
}

/** A triple is sendable only when every leg is a positive, sane price. */
export function validTickTriple(t: TickTriple | null | undefined): t is TickTriple {
  return (
    !!t &&
    Number.isFinite(t.lp) && t.lp > 0 &&
    Number.isFinite(t.bid) && t.bid > 0 &&
    Number.isFinite(t.ask) && t.ask >= t.bid
  );
}

/**
 * The wire form of a quote tick. `serverTime` is the quote session's
 * `lp_time` (ms) when known — the app's countdown runs on it.
 */
export function tickMessage(symbol: string, t: TickTriple, serverTime?: number): string {
  return JSON.stringify({
    type: "tick",
    symbol,
    lp: t.lp,
    bid: t.bid,
    ask: t.ask,
    ...(serverTime != null ? { serverTime } : {}),
  });
}
