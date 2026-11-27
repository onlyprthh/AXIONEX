import { describe, expect, it } from "vitest";
import { getHistory } from "../services/demo/candles.ts";

/**
 * Demo history must never hang: a symbol with no bundled series (e.g. EURUSD
 * in demo mode) returns [] for a native interval instead of recursing into
 * itself forever, and custom intervals aggregate from genuine finer bars.
 */
describe("demo candles", () => {
  it("returns [] for a symbol with no bundled series, without hanging", async () => {
    await expect(getHistory("EURUSD", "1h")).resolves.toEqual([]);
    await expect(getHistory("EURUSD", "67m")).resolves.toEqual([]);
  });

  it("aggregates a custom interval from genuine finer bars", async () => {
    const bars = await getHistory("BTCUSD", "67m");
    expect(bars.length).toBeGreaterThan(0);
    // 67m bars are 67 minutes apart within a day; the day's last bucket is
    // partial (23:27–24:00), so the overnight gap is 1980s, and empty
    // buckets are skipped (multiples of 4020s).
    for (let i = 1; i < bars.length; i++) {
      const gap = bars[i]!.time - bars[i - 1]!.time;
      expect(gap === 67 * 60 || gap === 1980 || gap % (67 * 60) === 0).toBe(true);
      expect(bars[i]!.time).toBeGreaterThan(bars[i - 1]!.time);
    }
    // OHLC is genuine: high >= open/close >= low on every bar.
    for (const b of bars) {
      expect(b.high).toBeGreaterThanOrEqual(Math.max(b.open, b.close));
      expect(b.low).toBeLessThanOrEqual(Math.min(b.open, b.close));
    }
  });

  it("aggregates 7D from daily bars, not week bars", async () => {
    const bars = await getHistory("BTCUSD", "7d");
    expect(bars.length).toBeGreaterThan(0);
    for (let i = 1; i < bars.length; i++) {
      expect(bars[i]!.time - bars[i - 1]!.time).toBe(7 * 86_400);
    }
  });
});
