// Volume N/A: when a feed carries no volume, nothing in the app may invent
// a 0 for it — the chart shows N/A instead. These tests pin the data-layer
// half of that rule: missing volume stays missing through cleaning and
// aggregation, and the drawing tools omit (or refuse) volume output when
// there is none. The chart-layer half (axis label, legend, data window) is
// covered headlessly by scripts/verify-volume-v13.mjs.
import { describe, expect, it } from "vitest";
import { measureText } from "../lib/chart-plugins/drawing-tools/measure.ts";
import { calculateVolumeProfile } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { axisVolume, compactVolume } from "../lib/volume-format.ts";
import { aggregateCandles, cleanCandles } from "../market/symbols.ts";
import { aggregateTimeframe } from "../market/timeframes.ts";
import type { Candle } from "../services/schemas.ts";

describe("volume N/A — formatting", () => {
  it("compactVolume shows N/A for a missing volume, never 0", () => {
    expect(compactVolume(null)).toBe("N/A");
    expect(compactVolume(undefined as unknown as null)).toBe("N/A");
  });

  it("compactVolume still shows a real volume — including a real zero", () => {
    expect(compactVolume(0)).toBe("0.00");
    expect(compactVolume(250)).toBe("250");
    expect(compactVolume(1234)).toBe("1.23 K");
    expect(compactVolume(2_500_000)).toBe("2.50 M");
  });

  it("axisVolume formats real values — and never rounds a small one to 0", () => {
    expect(axisVolume(0)).toBe("0");
    expect(axisVolume(0.31)).toBe("0.31");
    expect(axisVolume(9.99)).toBe("9.99");
    expect(axisVolume(250)).toBe("250");
    expect(axisVolume(253860)).toBe("253.86K");
  });
});

const bar = (time: number, close: number, volume?: number): Candle => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume,
});

describe("volume N/A — cleaning and aggregation", () => {
  it("cleanCandles keeps a missing volume missing instead of 0", () => {
    const out = cleanCandles([bar(1, 10), bar(2, 11, 5)]);
    expect(out[0]!.volume).toBeUndefined();
    expect(out[1]!.volume).toBe(5);
  });

  it("cleanCandles keeps a non-finite volume missing instead of 0", () => {
    const out = cleanCandles([{ ...bar(1, 10), volume: Number.NaN }]);
    expect(out[0]!.volume).toBeUndefined();
  });

  it("aggregateCandles keeps a bucket missing when no bar in it has volume", () => {
    const h = 3600;
    const out = aggregateCandles([bar(0, 10), bar(h, 11), bar(2 * h, 12)], 4 * h);
    expect(out).toHaveLength(1);
    expect(out[0]!.volume).toBeUndefined();
  });

  it("aggregateCandles leaves incomplete bucket volume unavailable", () => {
    const h = 3600;
    const out = aggregateCandles([bar(0, 10, 3), bar(h, 11), bar(2 * h, 12, 4)], 4 * h);
    expect(out).toHaveLength(1);
    expect(out[0]!.volume).toBeUndefined();
    expect(aggregateCandles([bar(0, 10, 3), bar(h, 11, 4)], 4 * h)[0]!.volume).toBe(7);
  });

  it("aggregateTimeframe keeps a bucket missing when no bar in it has volume", () => {
    const out = aggregateTimeframe([bar(0, 10), bar(60, 11), bar(120, 12)], "5m");
    expect(out).toHaveLength(1);
    expect(out[0]!.volume).toBeUndefined();
  });

  it("aggregateTimeframe leaves incomplete bucket volume unavailable", () => {
    const out = aggregateTimeframe([bar(0, 10, 2), bar(60, 11), bar(120, 12, 3)], "5m");
    expect(out).toHaveLength(1);
    expect(out[0]!.volume).toBeUndefined();
    expect(aggregateTimeframe([bar(0, 10, 2), bar(60, 11, 3)], "5m")[0]!.volume).toBe(5);
  });
});

describe("volume N/A — drawing tools", () => {
  it("measureText omits the Vol line when the range has no volume", () => {
    const lines = measureText({
      from: { index: 0, price: 100 },
      to: { index: 5, price: 110 },
      seconds: 300,
      volume: Number.NaN,
      formatPrice: (p) => String(p),
      minMove: 0.01,
    });
    expect(lines.some((l) => l.startsWith("Vol"))).toBe(false);
  });

  it("measureText still shows the Vol line for a real volume", () => {
    const lines = measureText({
      from: { index: 0, price: 100 },
      to: { index: 5, price: 110 },
      seconds: 300,
      volume: 1234,
      formatPrice: (p) => String(p),
      minMove: 0.01,
    });
    expect(lines.some((l) => l.startsWith("Vol"))).toBe(true);
  });

  it("profile distinguishes a recorded zero from missing volume", () => {
    const bars = [
      { high: 12, low: 10, open: 11, close: 11 },
      { high: 13, low: 11, open: 12, close: 12, volume: 0 },
    ];
    expect(calculateVolumeProfile(bars)).toEqual({ kind: "zero" });
  });

  it("volumeProfile still builds a profile when volume exists", () => {
    const bars = [
      { high: 12, low: 10, open: 11, close: 11, volume: 100 },
      { high: 13, low: 11, open: 12, close: 12, volume: 50 },
    ];
    const result = calculateVolumeProfile(bars);
    expect(result.kind === "profile" && result.profile.poc).toBeGreaterThanOrEqual(0);
  });
});
