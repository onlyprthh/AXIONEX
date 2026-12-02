import { describe, expect, it } from "vitest";
import type { CandleRequest } from "../adapter/types.ts";
import { candlesFromMeta, createCompositeMarketData } from "../market/composite.ts";
import { ruleForSessionSpec } from "../lib/session-calendar.ts";
import { makeSymbol } from "../market/symbols.ts";
import type { MarketProvider } from "../market/types.ts";
import type { Candle } from "../services/schemas.ts";

// Real FX:GBPUSD 1d bars from the relay (live fetch, 2 Dec 2026), one
// session-week: every bar opens at the FX session open, 22:00 UTC, and a
// Sunday 22:00 bar is MONDAY's session.
const WEEK: Candle[] = [
  { time: 1794175200, open: 1.33413, high: 1.34438, low: 1.33399, close: 1.34405, volume: 206418 },
  { time: 1794261600, open: 1.34405, high: 1.34593, low: 1.3312, close: 1.33431, volume: 232475 },
  { time: 1794348000, open: 1.33431, high: 1.33556, low: 1.32663, close: 1.32727, volume: 198918 },
  { time: 1794434400, open: 1.32727, high: 1.32824, low: 1.32212, close: 1.32339, volume: 494536 },
  { time: 1794520800, open: 1.32339, high: 1.3251, low: 1.32009, close: 1.32028, volume: 240669 },
];
const FX_RULE = ruleForSessionSpec({ session: "1700-1700", timezone: "America/New_York" });

function relayLikeProvider(getCandles: (req: CandleRequest) => Promise<Candle[]>): MarketProvider {
  return {
    id: "tvrelay",
    timeframes: ["1m", "5m", "15m", "1h", "1d", "1w"],
    canHandle: () => true,
    search: async () => [],
    resolve: async (s) => makeSymbol({ id: s, session: "1700-1700", sessionTimezone: "America/New_York" }),
    getCandles,
    getStats: async () => null,
    setInterest: () => undefined,
  };
}

describe("multi-day session buckets through the composite (A-010)", () => {
  it("candlesFromMeta aggregates 2D on the session when the rule is passed", async () => {
    const p = relayLikeProvider(async (req) => (req.timeframe === "1d" ? WEEK : []));
    const page = await candlesFromMeta(p, { symbol: "FX:GBPUSD", timeframe: "2d", limit: 10 }, FX_RULE);
    expect(page.candles.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume])).toEqual([
      [1794175200, 1.33413, 1.34593, 1.3312, 1.33431, 438893],
      [1794348000, 1.33431, 1.33556, 1.32212, 1.32339, 693454],
      [1794520800, 1.32339, 1.3251, 1.32009, 1.32028, 240669],
    ]);
  });

  it("candlesFromMeta falls back to the epoch grid without a rule", async () => {
    const p = relayLikeProvider(async (req) => (req.timeframe === "1d" ? WEEK : []));
    const page = await candlesFromMeta(p, { symbol: "FX:GBPUSD", timeframe: "2d", limit: 10 });
    // Epoch 2-day floor: Saturday 7 Nov 00:00 UTC, not the 22:00 session open.
    expect(page.candles[0]!.time).toBe(Date.UTC(2026, 10, 7) / 1000);
  });

  it("getHistoryPage derives the rule from the resolved symbol record", async () => {
    const p = relayLikeProvider(async (req) => (req.timeframe === "1d" ? WEEK : []));
    const md = createCompositeMarketData([p]);
    const page = await md.getHistoryPage({ symbol: "FX:GBPUSD", timeframe: "2d", limit: 10 });
    // The composite resolved FX:GBPUSD (session 1700-1700 NY) and the 2D
    // bars came back session-anchored, with no rule passed by the caller.
    expect(page.candles.map((c) => c.time)).toEqual([1794175200, 1794348000, 1794520800]);
    expect(page.candles[0]).toEqual({
      time: 1794175200,
      open: 1.33413,
      high: 1.34593,
      low: 1.3312,
      close: 1.33431,
      volume: 438893,
    });
  });
});
