import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { CandlestickData, Time } from "lightweight-charts";
import { shouldRefitOnWidthChange } from "../lib/chart-panes.ts";
import { defaultInitialBarSpan, defaultPriceRange, visibleBarsRange, visibleFitRange } from "../pages/trading/utils.ts";
import { retainServedHistory } from "../services/queries.ts";
import type { MarketDataCandle } from "../services/api.ts";

// A-036 + A-037 (3 Dec 2026, owner's screenshots):
// - A-036: no loading page anywhere — the static boot splash in index.html
//   and the React startup overlay are gone.
// - A-037: after switching back to the tab, GBPUSD came back with the
//   Long Position's boxes stretched across the whole chart and candles
//   missing mid-range; BTCUSD 1h loaded into a flat blown-out view
//   (price scale 50,000–66,000, candles small in a big empty lavender
//   pane) instead of the tight view (57,000–63,500) with the candles
//   filling the chart. Root cause: the default price fit used bars
//   outside the visible range — the all-loaded-bars fallback over the
//   deep history — and a shorter refetch could shrink the served history
//   below a drawing's entry bar.

function bars(n: number, mk: (i: number) => { low: number; high: number }): CandlestickData<Time>[] {
  const out: CandlestickData<Time>[] = [];
  const t0 = 1763400000; // ~Nov 17 2026, 1h grid
  for (let i = 0; i < n; i++) {
    const { low, high } = mk(i);
    out.push({ time: (t0 + i * 3600) as Time, open: (low + high) / 2, high, low, close: (low + high) / 2 });
  }
  return out;
}

function candle(i: number, close: number): MarketDataCandle {
  const time = 1763400000 + i * 3600;
  return { time, timestamp: time * 1000, open: close, high: close, low: close, close };
}

function candleRange(n: number, fromIdx: number): MarketDataCandle[] {
  return Array.from({ length: n }, (_, k) => candle(fromIdx + k, 50000 + k));
}

// BTCUSD 1h as in the owner's screenshots: 400 first-paint bars; bars
// 0..41 (Nov 17–19) peak at 66,000; the visible bars 42..399 peak at
// 64,500 (Nov 24) and trough at 50,700 (Dec 3 crash).
function btcFirstPaint(): CandlestickData<Time>[] {
  return bars(400, (i) => {
    if (i < 42) return { low: 62000, high: 66000 };
    if (i >= 390) return { low: 50700, high: 53000 };
    return { low: 57100, high: 64500 };
  });
}

const MARGINS = { top: 0.07, bottom: 0.04 };

describe("A-037 default price fit uses the visible bars only", () => {
  it("fits the visible BTCUSD bars (50,700–64,500), not the deep history (50,000–66,000)", () => {
    const data = btcFirstPaint();
    const win = visibleFitRange(data, { from: 42, to: 405 }, 2180);
    expect(win).toEqual({ low: 50700, high: 64500 });
    expect(visibleBarsRange(data, 42, 405)).toEqual({ low: 50700, high: 64500 });
    const fitted = defaultPriceRange((win!.low + win!.high) / 2, 0.01, MARGINS, win!.high - win!.low, 1000);
    expect(fitted).toEqual({ min: 50700, max: 64500 });
  });

  it("never falls back to the whole loaded history when the visible window is empty", () => {
    // Deep history: 1000 bars whose extremes are 50,000 / 66,000.
    const deep = bars(1000, (i) => {
      if (i < 600) return { low: 50000, high: 66000 };
      if (i >= 990) return { low: 50700, high: 53000 };
      return { low: 57100, high: 64500 };
    });
    // A degenerate visible range (zero-width at first paint, or a range
    // past the end of the data) used to fit all 1000 bars -> the blown-out
    // 50,000–66,000 window. Now it fits the last 240 bars the view is
    // about to show.
    const win = visibleFitRange(deep, { from: 2000, to: 2000 }, 2180);
    expect(win).toEqual({ low: 50700, high: 64500 });
    const fitted = defaultPriceRange((win!.low + win!.high) / 2, 0.01, MARGINS, win!.high - win!.low, 1000);
    expect(fitted.min).toBeGreaterThan(50000);
    expect(fitted.max).toBeLessThan(66000);
  });

  it("falls back to the last 240 bars when the width is not known yet", () => {
    const data = btcFirstPaint();
    expect(visibleFitRange(data, null)).toEqual({ low: 50700, high: 64500 });
    expect(visibleFitRange(data, { from: 500, to: 600 })).toEqual({ low: 50700, high: 64500 });
    expect(visibleFitRange([], { from: 0, to: 10 })).toBeNull();
  });
});

describe("A-037 initial view span never degenerates", () => {
  it("uses the 240-bar TV default when the chart has no width yet", () => {
    expect(defaultInitialBarSpan(0)).toBe(240);
    expect(defaultInitialBarSpan(-10)).toBe(240);
    expect(defaultInitialBarSpan(2180)).toBeCloseTo(363.33, 2);
    expect(defaultInitialBarSpan(1440)).toBe(240);
  });
});

describe("A-037 refit when the layout settles to a new width", () => {
  const fitted = { min: 50700, max: 64500, width: 2500 };
  it("refits the default window after a material width change", () => {
    expect(shouldRefitOnWidthChange(fitted, { min: 50700, max: 64500 }, 2180)).toBe(true);
    expect(shouldRefitOnWidthChange(fitted, { min: 50700, max: 64500 }, 2300)).toBe(true);
  });
  it("does not refit layout noise, a manual zoom, or a missing fit", () => {
    expect(shouldRefitOnWidthChange(fitted, { min: 50700, max: 64500 }, 2490)).toBe(false);
    expect(shouldRefitOnWidthChange(fitted, { min: 50700, max: 64500 }, 2500)).toBe(false);
    expect(shouldRefitOnWidthChange(fitted, { min: 57000, max: 63500 }, 2180)).toBe(false);
    expect(shouldRefitOnWidthChange(null, { min: 50700, max: 64500 }, 2180)).toBe(false);
    expect(shouldRefitOnWidthChange(fitted, null, 2180)).toBe(false);
    expect(shouldRefitOnWidthChange(fitted, { min: 50700, max: 64500 }, 0)).toBe(false);
  });
});

describe("A-037 a shorter refetch must not shrink the served history", () => {
  const key = JSON.stringify(["BTCUSD", "1h"]);
  const payload = (candles: MarketDataCandle[]) => ({ candles, metadata: { historyProvider: "tvrelay" } }) as unknown as Parameters<typeof retainServedHistory>[2];

  it("keeps the bars a shorter refetch dropped (tab-return partial window)", () => {
    const deep = candleRange(1200, 0);
    const first = retainServedHistory(null, key, payload(deep));
    expect(first.payload?.candles.length).toBe(1200);
    // Tab hidden, 5-minute refetch fires on return with a shorter window.
    const shorter = candleRange(800, 400);
    const second = retainServedHistory(first.served, key, payload(shorter));
    expect(second.payload?.candles.length).toBe(1200);
    expect(second.payload?.candles[0]?.time).toBe(deep[0]?.time);
    expect(second.payload?.candles.at(-1)?.time).toBe(shorter.at(-1)?.time);
    // The new bars win on duplicate times.
    const updated = candleRange(800, 400).map((c) => (c.time === shorter[400]!.time ? { ...c, close: 99999 } : c));
    const third = retainServedHistory(second.served, key, payload(updated));
    expect(third.payload?.candles.find((c) => c.time === shorter[400]!.time)?.close).toBe(99999);
    expect(third.payload?.candles.length).toBe(1200);
  });

  it("a longer fetch replaces the served history, an empty one keeps it", () => {
    const served = retainServedHistory(null, key, payload(candleRange(400, 0)));
    const longer = retainServedHistory(served.served, key, payload(candleRange(1200, 0)));
    expect(longer.payload?.candles.length).toBe(1200);
    const empty = retainServedHistory(longer.served, key, payload([]));
    expect(empty.payload?.candles.length).toBe(1200);
    const otherKey = retainServedHistory(longer.served, JSON.stringify(["FX:GBPUSD", "1h"]), payload(candleRange(300, 0)));
    expect(otherKey.payload?.candles.length).toBe(300);
  });

  it("never retains bars across a history-provider change", () => {
    const deriv = { candles: candleRange(2, 0), metadata: { historyProvider: "deriv" } } as unknown as Parameters<typeof retainServedHistory>[2];
    const biquote = { candles: candleRange(1, 1), metadata: { historyProvider: "biquote" } } as unknown as Parameters<typeof retainServedHistory>[2];
    const served = retainServedHistory(null, key, deriv);
    expect(served.payload?.candles.length).toBe(2);
    // The new provider's shorter window is authoritative: the deriv bar
    // at time[0] must not be retained into the biquote window.
    const switched = retainServedHistory(served.served, key, biquote);
    expect(switched.payload?.candles).toEqual(biquote?.candles);
    expect(switched.payload?.candles.length).toBe(1);
  });

  it("tab-hide/tab-show: a position entry bar stays in the served data", () => {
    // The owner's GBPUSD Long entry sits at bar 100 of the deep history.
    const deep = candleRange(1200, 0);
    const entryTime = deep[100]!.time;
    const served = retainServedHistory(null, key, payload(deep)).served;
    const afterReturn = retainServedHistory(served, key, payload(candleRange(800, 400))).payload;
    expect(afterReturn?.candles.some((c) => c.time === entryTime)).toBe(true);
    // Without the retention the entry would predate the served data and
    // the position box would stretch from off-screen left to the right
    // edge — the full-width boxes in the owner's screenshot.
    expect(candleRange(800, 400).some((c) => c.time === entryTime)).toBe(false);
  });
});

describe("A-036 no loading page anywhere", () => {
  it("index.html carries no boot splash", () => {
    const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
    expect(html).not.toContain("axionex-boot");
    expect(html).not.toContain("nexus-startup");
    expect(html).not.toContain("Initializing workspace");
    expect(html).toContain('<div id="root"></div>');
  });
});
