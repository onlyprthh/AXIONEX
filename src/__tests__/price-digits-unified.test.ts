import { describe, expect, it } from "vitest";
import { priceDigitsFor } from "../lib/price-digits.ts";
import { getPipDigits } from "../pages/trading/utils.ts";
import { priceDigits } from "../pages/chart/shared.ts";

// One digit rule for every surface (system-audit sweep, follow-up item 1):
// the watchlist row, the details card, the paper-trading panel, the data
// window and the chart legend must all render the same price with the same
// decimals. The chart's rule is the truth source — `getPipDigits` is a
// wrapper over `priceDigitsFor`, so agreement with it is agreement with
// the chart.

const CASES = [
  // [symbol, tickSize, last, expected digits]
  ["OANDA:EURUSD", 0.00001, 1.08723, 5],
  ["OANDA:XAUUSD", 0.01, 2650.12, 3],
  ["BINANCE:BTCUSD", 0.01, 97432.5, 2],
  ["OANDA:USDJPY", 0.001, 159.72, 3],
] as const;

describe("priceDigitsFor unifies the three digit rules", () => {
  it("watchlist row, paper panel and chart legend agree per instrument", () => {
    for (const [symbol, tickSize, last, digits] of CASES) {
      // Watchlist row / details card: tick size + symbol id.
      expect(priceDigitsFor({ tickSize, symbol }, last)).toBe(digits);
      // Paper-trading panel / data window: symbol name only (no tick stored).
      expect(priceDigitsFor(symbol, last)).toBe(digits);
      // Chart legend: getPipDigits (the chart's own rule).
      expect(getPipDigits({ tickSize }, symbol)).toBe(digits);
    }
  });

  it("the magnitude heuristic is unreachable for known instruments", () => {
    // The old bare calls rendered EURUSD as "1.087" and XAUUSD as "2650.12".
    expect(priceDigits(1.08723)).toBe(3);
    expect(priceDigits(2650.12)).toBe(2);
    expect(priceDigitsFor("OANDA:EURUSD", 1.08723)).toBe(5);
    expect(priceDigitsFor("OANDA:XAUUSD", 2650.12)).toBe(3);
  });

  it("a forex tick of 0.0001 still shows 5 decimals, like the chart", () => {
    expect(getPipDigits({ tickSize: 0.0001 }, "OANDA:EURUSD")).toBe(5);
    expect(priceDigitsFor({ tickSize: 0.0001, symbol: "OANDA:EURUSD" }, 1.0872)).toBe(5);
  });

  it("falls back to the magnitude heuristic only for unknown instruments", () => {
    expect(priceDigitsFor(undefined, 150.25)).toBe(2);
    expect(priceDigitsFor(undefined, 0.5)).toBe(4);
    expect(priceDigitsFor(undefined, 0.000123)).toBe(6);
    // With nothing at all, the default is 5 — the chart's no-name default.
    expect(priceDigitsFor(undefined)).toBe(5);
    expect(getPipDigits()).toBe(5);
  });

  it("accepts a Symbol record as-is (name + tickSize)", () => {
    expect(priceDigitsFor({ name: "OANDA:XAUUSD", tickSize: 0.01 }, 2650.12)).toBe(3);
    expect(priceDigitsFor({ name: "FX:EURUSD", tickSize: 0.00001 }, 1.08723)).toBe(5);
  });
});
