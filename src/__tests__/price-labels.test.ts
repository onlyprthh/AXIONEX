import { describe, expect, it } from "vitest";
import {
  alignLabels,
  COUNTDOWN_TEXT_COLOR,
  countdownText,
  LAST_PRICE_PILL_HEIGHT,
  LAST_PRICE_PILL_WIDTH,
} from "../lib/chart-plugins/countdown-label.ts";
import { defaultPriceRange } from "../pages/trading/utils.ts";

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

  it("widens the step to fit a volatile symbol's loaded range (BTCUSD)", () => {
    // BTCUSD 5m: a day's high−low is ~$421, far wider than 21 steps of
    // 20x minMove ($4.20). The step widens so the live price and the
    // previous-day close stay in view on fresh load.
    const r = defaultPriceRange(63730, 0.01, { top: 0.1, bottom: 0.1 }, 421);
    // step = max(0.20, 421/21) ≈ 20.05; visible span 21 steps ≈ 421.
    expect((r.max - r.min) / 0.8).toBeCloseTo(421, 0);
    expect((r.max + r.min) / 2).toBeCloseTo(63730, 10);
    // The window now contains the previous-day close ($63,580) and the
    // live price (~$63,738) instead of a $4.20 sliver.
    expect(r.min).toBeLessThan(63580);
    expect(r.max).toBeGreaterThan(63738);
  });

  it("keeps the forex step when the loaded range fits in 21 steps", () => {
    // EURUSD 5m day range ~0.0015 < 21 steps of 0.00020 (0.0042): the
    // axis stays exactly as before.
    const r = defaultPriceRange(1.09491, 0.00001, { top: 0.1, bottom: 0.1 }, 0.0015);
    expect((r.max - r.min) / 0.8).toBeCloseTo(0.0042, 10);
    expect((r.max + r.min) / 2).toBeCloseTo(1.09491, 10);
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
});

describe("countdownText", () => {
  it("reads mm:ss inside a 5-minute bar", () => {
    expect(countdownText(299)).toBe("04:59");
    expect(countdownText(61)).toBe("01:01");
    expect(countdownText(0)).toBe("00:00");
  });
});
