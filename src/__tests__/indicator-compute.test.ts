import { describe, it, expect } from "vitest";
import { computeIndicators } from "../lib/indicator-compute.ts";
import { sma, type CandleData } from "../lib/indicators.ts";
const bars: CandleData[] = Array.from({ length: 60 }, (_, i) => ({ time: i + 1, open: i + 1, high: i + 2, low: i, close: i + 1, volume: i + 1 }));
describe("shared indicator calculation", () => {
  it("matches the existing math and skips hidden indicators", () => {
    const results = computeIndicators(bars, [{ type: "SMA", settings: { params: { period: 5 } } }, { type: "EMA", settings: { hidden: true } }]);
    expect(results.SMA).toEqual(sma(bars, 5));
    expect(results.EMA).toBeUndefined();
  });
  it("never fabricates VWAP from missing volume", () => {
    const indicators = [{ type: "VWAP" as const, settings: {} }];
    expect(computeIndicators(bars.map((c) => ({ ...c, volume: undefined })), indicators).VWAP).toEqual([]);
    expect(computeIndicators(bars, indicators).VWAP?.length).toBe(bars.length);
  });
});

 it("resets VWAP at the daily boundary and refuses incomplete volume", () => {
   const result = computeIndicators([{time: 1, open: 1, high: 1, low: 1, close: 1, volume: 10}, {time: 86401, open: 3, high: 3, low: 3, close: 3, volume: 1}, {time: 86402, open: 4, high: 4, low: 4, close: 4}], [{type:"VWAP", settings:{}}]);
   expect(result.VWAP).toEqual([{time:1,value:1},{time:86401,value:3}]);
 });
