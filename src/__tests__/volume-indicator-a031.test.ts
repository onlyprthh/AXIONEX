/**
 * A-031: Volume indicator settings — the pure helpers. Every default here is
 * a fresh TradingView default from the live capture
 * (~/workspace/axionex-issues/A-031-tv-capture-volume.md): Growing #26a69a
 * 50%, Falling #ef5350 50%, MA #2962FF off, pane height 16%.
 */
import { describe, expect, it } from "vitest";
import { compactVolume } from "../lib/volume-format.ts";
import {
  VOLUME_TV_DEFAULTS,
  isVolumeBarGrowing,
  isVolumeVisibleOn,
  maPlotStyleSeries,
  parseVolumeVisibility,
  plotStyleSeries,
  priceScaleMarginsForVolume,
  volumeBarColor,
  volumeHistogramColors,
  volumeLinePoints,
  volumeMaPoints,
  volumeScaleMargins,
  volumeSettingsFromPrefs,
  volumeSettingsToPrefsPatch,
} from "../pages/trading/volume-settings.ts";

describe("Volume TV defaults (A-031 capture)", () => {
  it("matches live TradingView's fresh Volume defaults", () => {
    expect(VOLUME_TV_DEFAULTS.maLength).toBe(20);
    expect(VOLUME_TV_DEFAULTS.colorPrevClose).toBe(false);
    expect(VOLUME_TV_DEFAULTS.growingColor).toBe("#26a69a");
    expect(VOLUME_TV_DEFAULTS.growingOpacity).toBe(50);
    expect(VOLUME_TV_DEFAULTS.growingWidth).toBe(1);
    expect(VOLUME_TV_DEFAULTS.growingStyle).toBe("solid");
    expect(VOLUME_TV_DEFAULTS.plotStyle).toBe("Columns");
    expect(VOLUME_TV_DEFAULTS.fallingColor).toBe("#ef5350");
    expect(VOLUME_TV_DEFAULTS.fallingOpacity).toBe(50);
    expect(VOLUME_TV_DEFAULTS.fallingWidth).toBe(1);
    expect(VOLUME_TV_DEFAULTS.fallingStyle).toBe("solid");
    expect(VOLUME_TV_DEFAULTS.maEnabled).toBe(false);
    expect(VOLUME_TV_DEFAULTS.maColor).toBe("#2962FF");
    expect(VOLUME_TV_DEFAULTS.maOpacity).toBe(100);
    expect(VOLUME_TV_DEFAULTS.maWidth).toBe(1);
    expect(VOLUME_TV_DEFAULTS.maStyle).toBe("Line");
    expect(VOLUME_TV_DEFAULTS.precision).toBe("Default");
    expect(VOLUME_TV_DEFAULTS.labelsOnPriceScale).toBe(true);
    expect(VOLUME_TV_DEFAULTS.valuesInStatusLine).toBe(true);
    expect(VOLUME_TV_DEFAULTS.inputsInStatusLine).toBe(true);
    expect(VOLUME_TV_DEFAULTS.height).toBe(16);
  });

  it("defaults the visibility tab to all-checked with TV's ranges", () => {
    const v = VOLUME_TV_DEFAULTS.visibility;
    expect(v.ticks).toBe(true);
    expect(v.seconds).toEqual([1, 59]);
    expect(v.minutes).toEqual([1, 59]);
    expect(v.hours).toEqual([1, 24]);
    expect(v.days).toEqual([1, 366]);
    expect(v.weeks).toEqual([1, 52]);
    expect(v.months).toEqual([1, 12]);
    expect(v.ranges).toBe(true);
  });
});

describe("volumeSettingsFromPrefs", () => {
  it("falls back to the TV defaults when nothing is saved", () => {
    expect(volumeSettingsFromPrefs({})).toEqual(VOLUME_TV_DEFAULTS);
  });

  it("keeps the owner's saved values and never rewrites them", () => {
    const s = volumeSettingsFromPrefs({
      volumeGrowingColor: "#ff0000",
      volumeGrowingOpacity: "80",
      volumeMaLength: "50",
      volumeMaEnabled: true,
      volumeHeight: "25",
      showLegendVolume: false,
    });
    expect(s.growingColor).toBe("#ff0000");
    expect(s.growingOpacity).toBe(80);
    expect(s.maLength).toBe(50);
    expect(s.maEnabled).toBe(true);
    expect(s.height).toBe(25);
    // His saved showLegendVolume (false) wins over TV's on.
    expect(s.valuesInStatusLine).toBe(false);
  });

  it("clamps invalid values back to the TV defaults", () => {
    const s = volumeSettingsFromPrefs({
      volumeGrowingColor: "red",
      volumeMaLength: "0",
      volumeHeight: "100",
      volumePlotStyle: "Nope",
      volumePrecision: "9",
      volumeGrowingStyle: "wavy",
    });
    expect(s.growingColor).toBe("#26a69a");
    expect(s.maLength).toBe(1);
    expect(s.height).toBe(75);
    expect(s.plotStyle).toBe("Columns");
    expect(s.precision).toBe("Default");
    expect(s.growingStyle).toBe("solid");
  });

  it("round-trips through the prefs patch", () => {
    const patch = volumeSettingsToPrefsPatch(
      { ...VOLUME_TV_DEFAULTS, maLength: 30, maEnabled: true, height: 20 },
      true,
    );
    expect(patch.volumeMaLength).toBe("30");
    expect(patch.volumeMaEnabled).toBe(true);
    expect(patch.volumeHeight).toBe("20");
    expect(patch.showVolume).toBe(true);
    expect(volumeSettingsFromPrefs(patch).maLength).toBe(30);
    expect(volumeSettingsFromPrefs(patch).maEnabled).toBe(true);
    expect(volumeSettingsFromPrefs(patch).height).toBe(20);
  });
});

describe("volume bar colours", () => {
  it("renders TV's growing/falling colours at 50% opacity", () => {
    const colors = volumeHistogramColors(VOLUME_TV_DEFAULTS);
    expect(colors.up).toBe("#26a69a80");
    expect(colors.down).toBe("#ef535080");
  });

  it("colours by the bar's own close vs open while prev-close is off", () => {
    const s = VOLUME_TV_DEFAULTS;
    expect(volumeBarColor(105, 100, 110, s)).toBe("#26a69a80");
    expect(volumeBarColor(99, 100, 90, s)).toBe("#ef535080");
    expect(isVolumeBarGrowing(105, 100, 110, false)).toBe(true);
  });

  it("colours by the previous close when prev-close is on", () => {
    const s = { ...VOLUME_TV_DEFAULTS, colorPrevClose: true };
    // Close above its own open but below the previous close: falling on TV.
    expect(volumeBarColor(105, 100, 110, s)).toBe("#ef535080");
    expect(volumeBarColor(105, 100, 104, s)).toBe("#26a69a80");
    expect(isVolumeBarGrowing(105, 100, 110, true)).toBe(false);
  });
});

describe("volume MA", () => {
  const bars = [
    { time: 1 as never, volume: 10 },
    { time: 2 as never, volume: 20 },
    { time: 3 as never, volume: 30 },
    { time: 4 as never, volume: 40 },
  ];

  it("emits an SMA point only when its window is full, then every bar", () => {
    expect(volumeMaPoints(bars, 2)).toEqual([
      { time: 2, value: 15 },
      { time: 3, value: 25 },
      { time: 4, value: 35 },
    ]);
    expect(volumeMaPoints(bars, 1)).toEqual([
      { time: 1, value: 10 },
      { time: 2, value: 20 },
      { time: 3, value: 30 },
      { time: 4, value: 40 },
    ]);
  });

  it("breaks the line on a missing-volume bar", () => {
    const gapped = [
      { time: 1 as never, volume: 10 },
      { time: 2 as never, volume: null },
      { time: 3 as never, volume: 30 },
      { time: 4 as never, volume: 40 },
    ];
    expect(volumeMaPoints(gapped, 2)).toEqual([{ time: 4, value: 35 }]);
  });

  it("leaves a whitespace point where a bar has no volume", () => {
    expect(volumeLinePoints(bars)).toEqual([
      { time: 1, value: 10 },
      { time: 2, value: 20 },
      { time: 3, value: 30 },
      { time: 4, value: 40 },
    ]);
    expect(volumeLinePoints([{ time: 1 as never, volume: null }])).toEqual([{ time: 1 }]);
  });
});

describe("plot styles", () => {
  it("maps TV's 11 plot styles onto histogram / line / area series", () => {
    expect(plotStyleSeries("Columns")).toBe("histogram");
    expect(plotStyleSeries("Histogram")).toBe("histogram");
    expect(plotStyleSeries("Line")).toBe("line");
    expect(plotStyleSeries("Line with breaks")).toBe("line");
    expect(plotStyleSeries("Step line")).toBe("line");
    expect(plotStyleSeries("Cross")).toBe("line");
    expect(plotStyleSeries("Circles")).toBe("line");
    expect(plotStyleSeries("Area")).toBe("area");
    expect(plotStyleSeries("Area with breaks")).toBe("area");
    expect(maPlotStyleSeries("Line")).toBe("line");
    expect(maPlotStyleSeries("Area")).toBe("area");
  });
});

describe("volume visibility", () => {
  it("gates Minutes / Hours / Days / Weeks / Months by their rows", () => {
    const v = VOLUME_TV_DEFAULTS.visibility;
    expect(isVolumeVisibleOn("15m", v)).toBe(true);
    expect(isVolumeVisibleOn("1h", v)).toBe(true);
    expect(isVolumeVisibleOn("1d", v)).toBe(true);
    expect(isVolumeVisibleOn("1w", v)).toBe(true);
    expect(isVolumeVisibleOn("1M", v)).toBe(true);
    expect(isVolumeVisibleOn("1h", { ...v, hoursOn: false })).toBe(false);
    expect(isVolumeVisibleOn("30m", { ...v, minutes: [1, 20] })).toBe(false);
    expect(isVolumeVisibleOn("30m", { ...v, minutes: [1, 59] })).toBe(true);
    expect(isVolumeVisibleOn("2d", { ...v, days: [1, 1] })).toBe(false);
  });

  it("falls back to the all-checked defaults for invalid stored JSON", () => {
    expect(parseVolumeVisibility("not json")).toEqual(VOLUME_TV_DEFAULTS.visibility);
    expect(parseVolumeVisibility("")).toEqual(VOLUME_TV_DEFAULTS.visibility);
    expect(parseVolumeVisibility({ secondsOn: false })).toEqual({
      ...VOLUME_TV_DEFAULTS.visibility,
      secondsOn: false,
    });
  });
});

describe("volume pane margins", () => {
  it("reserves the pane below the candles while Volume is shown", () => {
    expect(priceScaleMarginsForVolume(10, 10, 16, true)).toEqual({ top: 0.1, bottom: 0.26 });
    expect(priceScaleMarginsForVolume(10, 10, 16, false)).toEqual({ top: 0.1, bottom: 0.1 });
    expect(volumeScaleMargins(16)).toEqual({ top: 0.84, bottom: 0 });
  });
});

describe("volume precision", () => {
  it("keeps the 2-decimal compact format by default and honours the setting", () => {
    expect(compactVolume(3790)).toBe("3.79 K");
    expect(compactVolume(3790, "Default")).toBe("3.79 K");
    expect(compactVolume(3790, "0")).toBe("4 K");
    expect(compactVolume(3790, "1")).toBe("3.8 K");
    expect(compactVolume(5, "2")).toBe("5.00");
    expect(compactVolume(null)).toBe("N/A");
  });
});
