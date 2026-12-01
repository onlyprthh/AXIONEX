import { describe, expect, it } from "vitest";
import {
  averageVolume30d,
  fiftyTwoWeekRange,
  performancePct,
  seasonalLines,
} from "../pages/chart/detailData.ts";

// Daily bars for the detail panel, all computed from real /history closes:
// a synthetic 3-year series (2024–2026) with a known close path, so every
// window has an exact expected value.
const DAY = 86_400_000;

function barsFor(years: number[]): { time: number; open: number; high: number; low: number; close: number; volume: number }[] {
  const bars: { time: number; open: number; high: number; low: number; close: number; volume: number }[] = [];
  for (const year of years) {
    // 260 trading days per year, close rising 1.00 -> 1.26 across the year.
    for (let d = 0; d < 260; d++) {
      const time = Date.UTC(year, 0, 1) + d * DAY;
      const close = 1 + 0.001 * d;
      bars.push({ time, open: close, high: close + 0.01, low: close - 0.01, close, volume: 1000 + d });
    }
  }
  return bars;
}

describe("detail data (from real daily history)", () => {
  it("computes performance % from real closes, per window", () => {
    const bars = barsFor([2024, 2025, 2026]);
    // Latest close is 2026 day 259: 1.259. "Now" is just after the last bar.
    const now = Date.UTC(2026, 0, 1) + 259 * DAY + DAY;
    const perf = performancePct(bars, now);
    // Windows anchor to the latest complete bar's date (day 259), not
    // wall-clock now: 1W is the close 7 days earlier (day 252) = 1.252,
    // 1M the close 30 days earlier (day 229) = 1.229.
    expect(perf["1W"]).toBeCloseTo(((1.259 - 1.252) / 1.252) * 100, 6);
    // 1M: close 30 days earlier (day 229) = 1.229
    expect(perf["1M"]).toBeCloseTo(((1.259 - 1.229) / 1.229) * 100, 6);
    // 1Y: close 365 days earlier = 2025 day 259-ish -> 1.259 (same point last year, 260-day years)
    expect(perf["1Y"]).toBeCloseTo(0, 6);
    // YTD: last close of 2025 = 1.259 -> 0
    expect(perf.YTD).toBeCloseTo(0, 6);
  });

  it("ignores the still-forming current daily bar — its live close must not wobble the windows", () => {
    const bars = barsFor([2024, 2025, 2026]);
    const now = Date.UTC(2026, 0, 1) + 259 * DAY + DAY;
    const forming = {
      time: Date.UTC(2026, 0, 1) + 260 * DAY,
      open: 2.0,
      high: 2.01,
      low: 1.99,
      close: 2.0,
      volume: 50,
    };
    // The forming bar's close (2.0) would double every window if it
    // counted as "latest"; dropping it leaves every window unchanged,
    // and the value is the same at any wall-clock time that day.
    expect(performancePct([...bars, forming], now)).toEqual(performancePct(bars, now));
    expect(performancePct([...bars, forming], now + 12 * 3_600_000)).toEqual(performancePct(bars, now));
  });

  it("returns null per window when the history does not reach that far", () => {
    const bars = barsFor([2026]).slice(-10);
    const now = Date.UTC(2026, 0, 1) + 259 * DAY + DAY;
    const perf = performancePct(bars, now);
    expect(perf["1W"]).not.toBeNull();
    expect(perf["1M"]).toBeNull();
    expect(perf["1Y"]).toBeNull();
    expect(perf.YTD).toBeNull();
  });

  it("takes the 52-week range from real highs/lows only", () => {
    const bars = barsFor([2024, 2025, 2026]);
    const now = Date.UTC(2026, 0, 1) + 259 * DAY + DAY;
    const range = fiftyTwoWeekRange(bars, now);
    // The window starts 18 Sep 2025, after the last 2025 bar (17 Sep),
    // so it holds only the 2026 bars: low 1.000 − 0.01, high 1.259 + 0.01.
    expect(range?.low).toBeCloseTo(0.99, 6);
    expect(range?.high).toBeCloseTo(1.269, 6);
  });

  it("returns null for the 52-week range with no bars in the window", () => {
    expect(fiftyTwoWeekRange([], Date.now())).toBeNull();
  });

  it("averages the last 30 daily volumes, never inventing one", () => {
    const bars = barsFor([2026]);
    // Last 30 volumes: 1000+230 .. 1000+259 -> mean 1244.5
    expect(averageVolume30d(bars)).toBeCloseTo(1244.5, 6);
    expect(averageVolume30d([])).toBeNull();
    expect(averageVolume30d([{ time: 1, close: 1 }])).toBeNull();
  });

  it("draws one seasonal line per year, only with at least two years", () => {
    const lines = seasonalLines(barsFor([2024, 2025, 2026]));
    expect(lines?.map((l) => l.year)).toEqual([2024, 2025, 2026]);
    expect(lines?.[0]?.points).toHaveLength(260);
    expect(lines?.[0]?.points[0]?.x).toBeCloseTo(0, 3);
    expect(seasonalLines(barsFor([2026]))).toBeNull();
    expect(seasonalLines([])).toBeNull();
  });
});

describe("detail data from relay-shaped bars (time in Unix seconds)", () => {
  // Regression: the live relay returns bar times in SECONDS (TradingView
  // UDF), while the helpers work in ms. Before the fix, seconds bars
  // made performance 0.00% for every window (the reference close was the
  // latest close), the 52-week range null and seasonals a single 1970
  // line. The same series in seconds must give the same answers as in ms.
  const secondsBars = barsFor([2024, 2025, 2026]).map((b) => ({ ...b, time: Math.floor(b.time / 1000) }));
  const now = Date.UTC(2026, 0, 1) + 259 * DAY + DAY;

  it("computes real performance % from seconds bars, not 0.00%", () => {
    const perf = performancePct(secondsBars, now);
    expect(perf["1W"]).toBeCloseTo(((1.259 - 1.252) / 1.252) * 100, 6);
    expect(perf["1M"]).toBeCloseTo(((1.259 - 1.229) / 1.229) * 100, 6);
    expect(perf["1Y"]).toBeCloseTo(0, 6);
    expect(perf.YTD).toBeCloseTo(0, 6);
  });

  it("takes the 52-week range from seconds bars", () => {
    const range = fiftyTwoWeekRange(secondsBars, now);
    expect(range?.low).toBeCloseTo(0.99, 6);
    expect(range?.high).toBeCloseTo(1.269, 6);
  });

  it("draws seasonal lines from seconds bars", () => {
    const lines = seasonalLines(secondsBars);
    expect(lines?.map((l) => l.year)).toEqual([2024, 2025, 2026]);
    expect(lines?.[0]?.points).toHaveLength(260);
  });

  it("matches the ms-bars answers exactly", () => {
    const ms = barsFor([2024, 2025, 2026]);
    expect(performancePct(secondsBars, now)).toEqual(performancePct(ms, now));
    expect(fiftyTwoWeekRange(secondsBars, now)).toEqual(fiftyTwoWeekRange(ms, now));
    expect(seasonalLines(secondsBars)?.map((l) => l.year)).toEqual(
      seasonalLines(ms)?.map((l) => l.year),
    );
  });
});
