/**
 * The ONE price-digit rule for every surface.
 *
 * Before this module three rules competed, and the same price rendered
 * with different decimals in different places:
 *
 * - the chart (`getPipDigits` in `src/pages/trading/utils.ts`): name-based
 *   JPY/XAU -> 3, BTC/ETH -> 2, default 5, max()ed with tick-derived
 *   decimals and floored at 2;
 * - `priceDigits` (`src/pages/chart/shared.ts`): a magnitude heuristic
 *   (EURUSD 1.09 -> 3 digits) used bare by the paper-trading panel and
 *   the Object Tree data window whenever no tick was passed;
 * - `digitsFromTickSize` (`shared.ts`): tick -> decimals, honoured only
 *   where callers remembered to pass it — so XAUUSD showed 2 digits in
 *   the watchlist (tick 0.01) while the chart showed 3.
 *
 * `priceDigitsFor` is the chart's rule, verbatim, with the magnitude
 * heuristic kept only as a last resort for an instrument with neither a
 * tick size nor a recognisable name. Every surface calls this one
 * function, so a price renders with the same digits in the watchlist,
 * the details card, the paper-trading panel, the data window and the
 * chart legend. `getPipDigits` is now a thin wrapper over it, so the
 * chart's rendered digits are unchanged by construction.
 */

/** What `priceDigitsFor` needs: a tick size and/or a symbol id. */
export interface PriceDigitsInfo {
  /** Tick size (price step), as a number or string — never a digit count. */
  tickSize?: number | string | null;
  /** Full symbol id, e.g. `"OANDA:XAUUSD"` — matched by substring, like the chart. */
  symbol?: string | null;
  /** Same as `symbol`; `Symbol` records carry the id in `name`. */
  name?: string | null;
}

/** Decimals for a tick size, exactly as the chart computed them. */
function tickSizeDecimals(tickSize: number | string): number {
  const s = String(tickSize);
  if (!s.includes(".")) return 0;
  const frac = s.split(".")[1]!;
  return frac.replace(/0+$/, "").length || frac.length;
}

/** Name-derived decimals, exactly as the chart computed them. */
function symbolNameDecimals(symbolName?: string | null): number {
  if (!symbolName) return 5;
  const n = symbolName.toUpperCase();
  if (n.includes("JPY") || n.includes("XAU") || n.includes("GOLD")) return 3;
  if (n.includes("BTC") || n.includes("ETH")) return 2;
  if (n.includes("US30") || n.includes("SPX") || n.includes("NAS") || n.includes("DAX")) return 2;
  return 5;
}

/** Magnitude heuristic, exactly as `priceDigits` computed it — last resort only. */
function magnitudeDigits(v: number): number {
  const a = Math.abs(v);
  if (a >= 1000) return 2;
  if (a >= 10) return 2;
  if (a >= 1) return 3;
  if (a >= 0.01) return 4;
  return 6;
}

/**
 * Decimals for `price` on the instrument described by `info`.
 * `info` may be a `{ tickSize, symbol }`/`{ tickSize, name }` record
 * (a `Symbol` fits as-is), or a bare symbol id string.
 *
 * - Tick size known: max(tick-derived, name-derived, 2) — the chart's
 *   rule, so a forex tick of 0.0001 still shows 5 decimals and XAUUSD
 *   still shows 3, never 2.
 * - Name known, no tick: the name-derived digits (EURUSD -> 5).
 * - Neither known: the magnitude heuristic on `price`; with no price
 *   either, the default 5.
 */
export function priceDigitsFor(info: PriceDigitsInfo | string | null | undefined, price?: number): number {
  const tickSize = typeof info === "string" ? undefined : info?.tickSize;
  const name = typeof info === "string" ? info : (info?.symbol ?? info?.name ?? undefined);
  const nameDecimals = symbolNameDecimals(name);
  if (tickSize) {
    return Math.max(tickSizeDecimals(tickSize), nameDecimals, 2);
  }
  if (name) return nameDecimals;
  if (price != null && Number.isFinite(price)) return magnitudeDigits(price);
  return 5;
}
