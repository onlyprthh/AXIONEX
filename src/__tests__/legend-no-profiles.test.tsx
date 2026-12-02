import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChartLegendRows } from "../pages/trading/ChartPanel.tsx";
import { DEFAULT_CHART_PREFS } from "../hooks/useChartPreferences.ts";
import { ObjectTreePage } from "../pages/chart/ObjectTreePage.tsx";
import type { DrawingLine } from "../pages/trading/constants.ts";
import type { ActiveIndicator } from "../lib/indicators.ts";

/**
 * A-020 (corrected): the volume profiles are DRAWINGS, not indicators, so
 * the chart legend must not list them. The first attempt removed them from
 * the Object Tree — the wrong panel: the owner's screenshot rows carry a
 * gear, and only the legend's ChartIndicatorRow has one. The Object Tree's
 * Row renders Lock + Eye + Trash with no gear, and it MUST keep listing the
 * profiles, because it is the drawing panel.
 */

function profileDrawing(overrides: Partial<DrawingLine> = {}): DrawingLine {
  return {
    id: "p1",
    type: "frvp",
    price: 1.09,
    time: 1700000000,
    price2: 1.1,
    time2: 1700086400,
    color: "#2962ff",
    ...overrides,
  };
}

function renderLegend() {
  const indicators: ActiveIndicator[] = [
    { type: "SMA", settings: { hidden: false, params: { period: 20 } } },
  ];
  return render(
    <ChartLegendRows
      chartPrefs={{
        ...DEFAULT_CHART_PREFS,
        showVolume: true,
        sessionBreaks: true,
        showIndicatorTitles: true,
        showLegendVolume: true,
        indicatorBackgroundOpacity: "0",
      }}
      legend={{ o: 1.3, h: 1.31, l: 1.29, c: 1.305, v: 1234, change: 0.4 }}
      volumeHidden={false}
      sessionBreaksHidden={false}
      indicators={indicators}
      onUpdateIndicator={vi.fn()}
      onRemoveIndicator={vi.fn()}
      setVolumeHidden={vi.fn()}
      setSessionBreaksHidden={vi.fn()}
      setVolumeHeight={vi.fn()}
      setIndicatorEditor={vi.fn()}
      setSettingsInitialSection={vi.fn()}
      setShowChartSettings={vi.fn()}
    />,
  );
}

function renderTree(drawings: DrawingLine[]) {
  return render(
    <ObjectTreePage
      symbol="FX:EURUSD"
      intervalLabel="1h"
      showVolume={false}
      indicators={[]}
      onRemoveIndicator={vi.fn()}
      drawings={drawings}
      onUpdateDrawing={vi.fn()}
      onRemoveDrawing={vi.fn()}
      onSelectDrawing={vi.fn()}
      bar={null}
      intraday={false}
      subDaily={false}
    />,
  );
}

describe("A-020 legend: no volume-profile rows", () => {
  it("renders no profile rows while Vol, Session breaks and library indicators still render", () => {
    const { unmount } = renderLegend();
    expect(screen.queryByText("Fixed range volume profile")).toBeNull();
    expect(screen.queryByText("Anchored volume profile")).toBeNull();
    expect(screen.getByText("Vol")).toBeTruthy();
    expect(screen.getByText("Session breaks")).toBeTruthy();
    expect(screen.getByText("Simple Moving Average")).toBeTruthy();
    unmount();
  });

  it("renders no profile rows even when the profiles are hidden", () => {
    const { unmount } = render(
      <ChartLegendRows
        chartPrefs={{
          ...DEFAULT_CHART_PREFS,
          showVolume: true,
          sessionBreaks: true,
          showIndicatorTitles: true,
          showLegendVolume: true,
          indicatorBackgroundOpacity: "0",
        }}
        legend={{ o: 1.3, h: 1.31, l: 1.29, c: 1.305, v: 1234, change: 0.4 }}
        volumeHidden
        sessionBreaksHidden
        indicators={[]}
        onUpdateIndicator={vi.fn()}
        onRemoveIndicator={vi.fn()}
        setVolumeHidden={vi.fn()}
        setSessionBreaksHidden={vi.fn()}
        setVolumeHeight={vi.fn()}
        setIndicatorEditor={vi.fn()}
        setSettingsInitialSection={vi.fn()}
        setShowChartSettings={vi.fn()}
      />,
    );
    expect(screen.queryByText("Fixed range volume profile")).toBeNull();
    expect(screen.queryByText("Anchored volume profile")).toBeNull();
    expect(screen.getByText("Vol")).toBeTruthy();
    expect(screen.getByText("Session breaks")).toBeTruthy();
    unmount();
  });
});

describe("A-020 Object Tree: profiles still listed", () => {
  it("lists the volume profiles alongside other drawings", () => {
    const { unmount } = renderTree([
      profileDrawing({ id: "p1", type: "frvp" }),
      profileDrawing({ id: "p2", type: "avp" }),
      profileDrawing({ id: "t1", type: "trendline" }),
    ]);
    expect(screen.getByText("Fixed range volume profile")).toBeTruthy();
    expect(screen.getByText("Anchored volume profile")).toBeTruthy();
    expect(screen.getByText("Trend line")).toBeTruthy();
    unmount();
  });
});
