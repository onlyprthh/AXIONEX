import { describe, expect, it } from "vitest";
import { fmtPrice, fmtSigned, fmtSignedPct } from "../pages/chart/detailFormat.ts";
import { digitsFromTickSize, priceDigits } from "../pages/chart/shared.ts";

// Regression: the detail panel showed EURUSD as "1 USD", change "−0",
// Bid/Ask "1" and Day's range "1–1" because the symbol's tick SIZE
// (0.00001) was passed where a digit COUNT belongs — priceDigits
// returned it verbatim and toLocaleString floored it to 0 decimals.
describe("detail price formatting at full precision", () => {
  it("ignores a tick size passed as a digit count", () => {
    // A 0.00001 step is not "0.00001 decimals": it must fall back to the
    // magnitude heuristic instead of formatting to 0 decimals.
    expect(priceDigits(1.08723, 0.00001)).toBe(3);
    expect(priceDigits(159.72, 0.01)).toBe(2);
    expect(fmtPrice(1.08723, priceDigits(1.08723, 0.00001))).toBe("1.087");
  });

  it("honours a real integer digit count", () => {
    expect(priceDigits(1.08723, 5)).toBe(5);
    expect(priceDigits(1.08723, 0)).toBe(0);
  });

  it("converts a tick step to decimals", () => {
    expect(digitsFromTickSize(0.00001)).toBe(5); // EURUSD: pricescale 100000
    expect(digitsFromTickSize(0.0001)).toBe(4);
    expect(digitsFromTickSize(0.01)).toBe(2); // USDJPY, XAUUSD
    expect(digitsFromTickSize(0.25)).toBe(2);
    expect(digitsFromTickSize(1)).toBe(0);
    expect(digitsFromTickSize(undefined)).toBeUndefined();
    expect(digitsFromTickSize(null)).toBeUndefined();
    expect(digitsFromTickSize(0)).toBeUndefined();
    expect(digitsFromTickSize(-0.01)).toBeUndefined();
  });

  it("formats the detail price, change, bid/ask and ranges at full precision", () => {
    const d = digitsFromTickSize(0.00001)!;
    expect(fmtPrice(1.08723, d)).toBe("1.08723");
    expect(fmtSigned(-0.00626, d)).toBe("−0.00626");
    expect(fmtSigned(0.00626, d)).toBe("0.00626");
    expect(fmtPrice(1.08713, d)).toBe("1.08713"); // bid
    expect(fmtPrice(1.08714, d)).toBe("1.08714"); // ask
    expect(fmtPrice(1.08638, d)).toBe("1.08638"); // day low
    expect(fmtPrice(1.09399, d)).toBe("1.09399"); // day high
    expect(fmtSignedPct(-0.57)).toBe("−0.57%");
  });
});
