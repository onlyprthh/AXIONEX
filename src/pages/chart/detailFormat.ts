/**
 * Symbol-detail number formatting.
 *
 * One rule everywhere, carried over from the existing code
 * (`src/lib/volume-format.ts`): a missing volume is "N/A", never 0 and
 * never an estimate. A missing quote altogether (no `QuoteStats` yet)
 * renders "—" — that is "no data", not a zero volume.
 */
import { compactVolume } from "../../lib/volume-format.ts";
import { priceDigits } from "./shared.ts";

export { compactVolume, priceDigits };

/** Fixed-decimal price, en-US grouping. */
export function fmtPrice(value: number, digits: number): string {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** Signed change with the TradingView minus sign. */
export function fmtSigned(value: number, digits: number): string {
  return `${value < 0 ? "−" : ""}${fmtPrice(Math.abs(value), digits)}`;
}

export function fmtSignedPct(value: number): string {
  return `${value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}%`;
}
