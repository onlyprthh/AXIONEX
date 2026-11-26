import { describe, expect, it } from "vitest";
import {
  alignLabels,
  COUNTDOWN_TEXT_COLOR,
  countdownText,
  LAST_PRICE_PILL_HEIGHT,
  LAST_PRICE_PILL_WIDTH,
  PILL_TOP_OFFSET,
  pillBox,
} from "../lib/chart-plugins/countdown-label.ts";
import { priceTicks } from "../lib/chart-plugins/bold-price-ticks.ts";
import { carriedVisibleRange, defaultPriceRange, formatTimeAxisTick, visibleBarsRange } from "../pages/trading/utils.ts";

describe("price-axis label alignment (TradingView's _fixLabelOverlap)", () => {
  it("leaves labels that do not touch alone", () => {
    const boxes = [{ top: 100, height: 18 }, { top: 300, height: 18 }];
    alignLabels(boxes, 800);
    expect(boxes.map((b) => b.top)).toEqual([100, 300]);
  });

  it("pushes the label further from the centre outwards", () => {
    // Above the centre: the lower one (nearer the centre) stays put.
    const up = [{ top: 200, height: 32 }, { top: 190, height: 18 }];
    alignLabels(up, 800);
    expect(up.map((b) => b.top)).toEqual([200, 182]);
    // Below the centre: the upper one stays, the other moves down.
    const down = [{ top: 600, height: 32 }, { top: 610, height: 18 }];
    alignLabels(down, 800);
    expect(down.map((b) => b.top)).toEqual([600, 632]);
  });

  it("pulls a label hugging an edge inside the scale", () => {
    const boxes = [{ top: -5, height: 18 }];
    alignLabels(boxes, 800);
    expect(boxes[0]!.top).toBe(0);
  });
});

describe("default price range (TradingView's 21-label zoom)", () => {
  it("spans 21 steps of 20x minMove for 5-digit forex", () => {
    const r = defaultPriceRange(1.09491, 0.00001, { top: 0.1, bottom: 0.1 });
    // The data range; lightweight-charts adds the 10%/10% margins back.
    expect(r.max - r.min).toBeCloseTo(0.00336, 10);
    expect((r.max + r.min) / 2).toBeCloseTo(1.09491, 10);
    // The visible span: 21 labels x 0.00020.
    expect((r.max - r.min) / (1 - 0.1 - 0.1)).toBeCloseTo(0.0042, 10);
  });

  it("scales with minMove (3-digit JPY: 0.02 steps, 0.42 visible)", () => {
    const r = defaultPriceRange(154.123, 0.001, { top: 0.1, bottom: 0.1 });
    expect((r.max - r.min) / 0.8).toBeCloseTo(0.42, 10);
    expect((r.max + r.min) / 2).toBeCloseTo(154.123, 10);
  });

  it("uses the full span when there are no margins", () => {
    const r = defaultPriceRange(100, 0.01, { top: 0, bottom: 0 });
    expect(r.max - r.min).toBeCloseTo(4.2, 10);
  });

  it("widens the step to fit a volatile symbol's visible range (BTCUSD)", () => {
    // BTCUSD 5m: the visible bars' high−low is ~$421, far wider than 21 steps of
    // 20x minMove ($4.20). The step widens so the live price and the
    // previous-day close stay in view on fresh load.
    const r = defaultPriceRange(63730, 0.01, { top: 0.1, bottom: 0.1 }, 421);
    // step = max(0.20, 421 / (21 x 0.8)) ≈ 25.06; the *data* range (the
    // middle of the pane, after the 10%/10% margins) equals the visible
    // bars' range, 421; the full-pane visible span is 21 steps ≈ 526.
    expect(r.max - r.min).toBeCloseTo(421, 0);
    expect((r.max - r.min) / 0.8).toBeCloseTo(526, 0);
    expect((r.max + r.min) / 2).toBeCloseTo(63730, 10);
    // The window now contains the previous-day close ($63,580) and the
    // live price (~$63,738) instead of a $4.20 sliver.
    expect(r.min).toBeLessThan(63580);
    expect(r.max).toBeGreaterThan(63738);
  });

  it("keeps the forex step when the visible range fits in 21 steps", () => {
    // EURUSD 5m visible range ~0.0015 < 21 steps of 0.00020 (0.0042): the
    // axis stays exactly as before.
    const r = defaultPriceRange(1.09491, 0.00001, { top: 0.1, bottom: 0.1 }, 0.0015);
    expect((r.max - r.min) / 0.8).toBeCloseTo(0.0042, 10);
    expect((r.max + r.min) / 2).toBeCloseTo(1.09491, 10);
  });

  it("without a height the window is exactly the 21-step window", () => {
    // Calm EURJPY 1h: the visible bars span 1.223, so the 21-step window's
    // data range is 1.223 — the base the height path widens from.
    const r = defaultPriceRange(174.049, 0.001, { top: 0.07, bottom: 0.04 }, 1.223);
    expect(r.max - r.min).toBeCloseTo(1.223, 10);
    expect((r.max + r.min) / 2).toBeCloseTo(174.049, 10);
  });

  it("widens the window on a short pane until the axis draws 16+ labels", () => {
    // The same calm EURJPY 1h window on a 535px pane lands on 0.100 steps:
    // 14 labels at ~54px — the far-apart ladder in the user's screenshot,
    // while TradingView's EURJPY 1h is dense (25 labels, 32.5px).
    // The tick count is measured over the pane's full price range (the
    // override maps the data range to the middle 89% of the pane, so the
    // full range is the data range / 0.89) — that is what the library draws.
    const margins = { top: 0.07, bottom: 0.04 };
    const visibleOf = (r: { min: number; max: number }) =>
      (r.max - r.min) / (1 - margins.top - margins.bottom);
    const countOf = (r: { min: number; max: number }) => {
      const visible = visibleOf(r);
      return priceTicks(174.049 + visible / 2, 174.049 - visible / 2, 535, 1000).length;
    };
    const base = defaultPriceRange(174.049, 0.001, margins, 1.223);
    expect(countOf(base)).toBeLessThan(16);
    const wide = defaultPriceRange(174.049, 0.001, margins, 1.223, 535);
    // Widened, never narrowed, at most doubled, still centred.
    expect(wide.max - wide.min).toBeGreaterThan(base.max - base.min);
    expect(wide.max - wide.min).toBeLessThanOrEqual(2 * (base.max - base.min) + 1e-9);
    expect((wide.max + wide.min) / 2).toBeCloseTo(174.049, 10);
    const n = countOf(wide);
    expect(n).toBeGreaterThanOrEqual(16);
    expect(n).toBeLessThanOrEqual(25);
  });

  it("does not widen when the tall pane already draws 16+ labels", () => {
    const base = defaultPriceRange(174.049, 0.001, { top: 0.07, bottom: 0.04 }, 1.223);
    const tall = defaultPriceRange(174.049, 0.001, { top: 0.07, bottom: 0.04 }, 1.223, 973);
    expect(tall.min).toBeCloseTo(base.min, 10);
    expect(tall.max).toBeCloseTo(base.max, 10);
  });

  it("never narrows a window that already draws more than 25 labels", () => {
    // BTCUSD: the visible range forces a wide window whose tick grid is
    // already dense; the height path leaves it alone.
    const base = defaultPriceRange(63730, 0.01, { top: 0.1, bottom: 0.1 }, 421);
    const withHeight = defaultPriceRange(63730, 0.01, { top: 0.1, bottom: 0.1 }, 421, 973);
    expect(withHeight.min).toBeCloseTo(base.min, 10);
    expect(withHeight.max).toBeCloseTo(base.max, 10);
  });
});

describe("visibleBarsRange (fit the bars in view, not all loaded bars)", () => {
  const bar = (time: number, low: number, high: number) =>
    ({ time, open: low, high, low, close: (low + high) / 2 }) as never;

  it("reads only the bars inside the visible window", () => {
    // First 10 bars span 100–110 (old history), last 10 span 50–60.
    const bars = [
      ...Array.from({ length: 10 }, (_, i) => bar(i, 100, 110)),
      ...Array.from({ length: 10 }, (_, i) => bar(10 + i, 50, 60)),
    ];
    expect(visibleBarsRange(bars, 10, 19)).toEqual({ low: 50, high: 60 });
    expect(visibleBarsRange(bars, 0, 19)).toEqual({ low: 50, high: 110 });
  });

  it("clamps fractional and out-of-range window edges", () => {
    const bars = [bar(0, 10, 20), bar(1, 30, 40), bar(2, 50, 60)];
    expect(visibleBarsRange(bars, 0.4, 1.6)).toEqual({ low: 30, high: 40 });
    expect(visibleBarsRange(bars, -5, 99)).toEqual({ low: 10, high: 60 });
  });

  it("returns null when the window has no bars with a high/low", () => {
    const bars = [bar(0, 10, 20)];
    expect(visibleBarsRange(bars, 5, 9)).toBeNull();
    expect(visibleBarsRange(bars, 0, 0)).toEqual({ low: 10, high: 20 });
  });

  it("regression: the 1h window fits the visible bars, not 17 days of history", () => {
    // 400 loaded 1h bars: the first 162 span $16,000, the visible 238
    // span $8,300. Fitting the visible bars gives a window the candles
    // fill (~80% of the pane with the 10%/10% margins) instead of the
    // middle third with wide empty bands above and below.
    const bars = [
      ...Array.from({ length: 162 }, (_, i) => bar(i, 55000 + i, 71000 - i)),
      ...Array.from({ length: 238 }, (_, i) => bar(162 + i, 60000, 68300)),
    ];
    const win = visibleBarsRange(bars, 162, 399)!;
    expect(win).toEqual({ low: 60000, high: 68300 });
    const r = defaultPriceRange((win.low + win.high) / 2, 0.01, { top: 0.1, bottom: 0.1 }, win.high - win.low);
    // The *data* range equals the visible bars' range exactly, so the
    // candles fill the middle of the pane with the 10%/10% margins empty
    // above and below — the full-pane visible span is 8300 / 0.8.
    expect(r.min).toBeCloseTo(60000, 0);
    expect(r.max).toBeCloseTo(68300, 0);
    expect(r.max - r.min).toBeCloseTo(8300, 0);
    expect((r.max - r.min) / 0.8).toBeCloseTo(10375, 0);
    // And it is far narrower than the all-400-bars window ($16,000).
    expect(r.max - r.min).toBeLessThan(16000);
  });
});

describe("last-price pill geometry", () => {
  it("is 58x31 px, as on real TradingView", () => {
    expect(LAST_PRICE_PILL_WIDTH).toBe(58);
    expect(LAST_PRICE_PILL_HEIGHT).toBe(31);
  });

  it("paints the countdown grey, not white", () => {
    expect(COUNTDOWN_TEXT_COLOR).toBe("#A6A6A6");
  });

  it("places the price line 7px below the pill top (TradingView's top third)", () => {
    // Measured on live TradingView 26 Nov 2026: the price line sits 7px
    // below the pill top and 23px above its bottom — not at the centre.
    expect(PILL_TOP_OFFSET).toBe(7);
    const box = pillBox(500, true);
    expect(box.top).toBe(493);
    expect(box.height).toBe(31);
    expect(box.anchor).toBe(500);
    // Price text centred 9px below the top (5px padding + half the 8px
    // line); countdown 23px below the top (6px gap after the price line).
    expect(box.priceTextY).toBe(502);
    expect(box.countdownTextY).toBe(516);
  });

  it("centres a single-line label on the price", () => {
    const box = pillBox(500, false);
    expect(box.top).toBe(491);
    expect(box.height).toBe(18);
    expect(box.anchor).toBe(500);
    expect(box.priceTextY).toBe(500);
  });
});

describe("formatTimeAxisTick (TradingView's time-axis labels)", () => {
  // TimeScaleTickMarkType: 0 Year, 1 Month, 2 DayOfMonth, 3 Time, 4 TimeWithSeconds.
  const sec = (y: number, m: number, d: number, h = 0, min = 0, s = 0) =>
    Date.UTC(y, m - 1, d, h, min, s) / 1000;

  it("shows day-of-month numbers only on intraday charts", () => {
    expect(formatTimeAxisTick(sec(2026, 11, 21), 2, true, true)).toBe("21");
    expect(formatTimeAxisTick(sec(2026, 11, 6), 2, true, true)).toBe("6");
  });

  it("shows '21 Oct' at day boundaries on daily and longer charts", () => {
    expect(formatTimeAxisTick(sec(2026, 10, 21), 2, false, true)).toBe("21 Oct");
  });

  it("shows zero-padded 12-hour times on intraday charts", () => {
    expect(formatTimeAxisTick(sec(2026, 11, 21, 18), 3, true, true)).toBe("06:00 PM");
    expect(formatTimeAxisTick(sec(2026, 11, 23, 7), 3, true, true)).toBe("07:00 AM");
    expect(formatTimeAxisTick(sec(2026, 11, 21, 12), 3, true, true)).toBe("12:00 PM");
    expect(formatTimeAxisTick(sec(2026, 11, 21, 0), 3, true, true)).toBe("12:00 AM");
  });

  it("shows 24-hour times when the 12-hour preference is off", () => {
    expect(formatTimeAxisTick(sec(2026, 11, 21, 18), 3, true, false)).toBe("18:00");
    expect(formatTimeAxisTick(sec(2026, 11, 21, 7, 5), 3, true, false)).toBe("07:05");
  });

  it("shows the month and year at their boundaries", () => {
    expect(formatTimeAxisTick(sec(2026, 11, 1), 1, false, true)).toBe("Nov '26");
    expect(formatTimeAxisTick(sec(2026, 1, 1), 0, false, true)).toBe("2026");
  });

  it("puts seconds before the AM/PM marker", () => {
    expect(formatTimeAxisTick(sec(2026, 11, 21, 18, 0, 30), 4, true, true)).toBe("06:00:30 PM");
    expect(formatTimeAxisTick(sec(2026, 11, 21, 18, 0, 30), 4, true, false)).toBe("18:00:30");
  });
});

describe("countdownText", () => {
  it("reads mm:ss inside a 5-minute bar", () => {
    expect(countdownText(299)).toBe("04:59");
    expect(countdownText(61)).toBe("01:01");
    expect(countdownText(0)).toBe("00:00");
  });
});

describe("carriedVisibleRange (TradingView carries the scale across timeframe changes)", () => {
  it("leaves the range untouched when the new history covers the old view", () => {
    // 1h view showing bars 160–399 of 400 with a 10-bar right margin.
    expect(carriedVisibleRange({ from: 160, to: 409 }, 400, 10)).toBeNull();
    // Fewer bars in view than loaded is fine too — the view still fits.
    expect(carriedVisibleRange({ from: 100, to: 209 }, 400, 10)).toBeNull();
  });

  it("returns null with no current range or no bars", () => {
    expect(carriedVisibleRange(null, 400, 10)).toBeNull();
    expect(carriedVisibleRange({ from: 160, to: 409 }, 0, 10)).toBeNull();
  });

  it("lands on the latest bars keeping the same span when the new history is shorter", () => {
    // Switching to a timeframe with only 250 bars while the old view ran
    // to 409: same 249-bar span, now ending at the latest bar + margin.
    expect(carriedVisibleRange({ from: 160, to: 409 }, 250, 10)).toEqual({ from: 10, to: 259 });
  });

  it("tolerates a one-bar rounding overshoot at the boundary", () => {
    expect(carriedVisibleRange({ from: 160, to: 410 }, 400, 10)).toBeNull();
  });
});
