import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ChartLegendHeader, ChartLegendRows } from "../pages/trading/ChartPanel.tsx";
import { DEFAULT_CHART_PREFS } from "../hooks/useChartPreferences.ts";
import type { ActiveIndicator } from "../lib/indicators.ts";

/**
 * A-040: the legend "^" toggle must be invisible when the legend has no
 * indicator rows. Root cause: ChartLegendHeader counted its children with
 * Children.toArray(children).length — but production always passes a single
 * <ChartLegendRows> element as children, so the count was always 1 and the
 * toggle always rendered, even with zero rows (the lone "^" in the owner's
 * screenshot, and the A-025 empty-legend state). The header now takes the
 * real row counts as hasLegendRows / hasIndicatorRows props from ChartPanel,
 * and the toggle shows only when there is at least one indicator row.
 *
 * 4 Dec 2026 correction (owner report): Session breaks is a legend ROW,
 * not an indicator — a Session-breaks-only legend has rows but no toggle.
 * The A-040 test that asserted a toggle for Session breaks alone was
 * reversed for exactly that case; Vol and library indicators still show it.
 */

const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });

const LEGEND = { o: 1.3, h: 1.31, l: 1.29, c: 1.305, v: 1234, change: 0.4 };

function renderLegend(opts: {
  showVolume: boolean;
  sessionBreaks: boolean;
  indicators?: ActiveIndicator[];
  legend?: typeof LEGEND | null;
  prefs?: typeof DEFAULT_CHART_PREFS;
}) {
  const indicators = opts.indicators ?? [];
  const prefs = opts.prefs ?? DEFAULT_CHART_PREFS;
  // Mirror the production wiring in ChartPanel (legendRowVisibility):
  // Session breaks is a row but not an indicator for the toggle.
  const hasLegendRows =
    opts.showVolume ||
    opts.sessionBreaks ||
    indicators.length > 0;
  const hasIndicatorRows = opts.showVolume || indicators.length > 0;
  return render(
    <QueryClientProvider client={client}>
      <ChartLegendHeader
        selectedSymbol="FX:EURUSD"
        timeframe="1h"
        legend={opts.legend === undefined ? LEGEND : opts.legend}
        pipDigits={5}
        prefs={prefs}
        isReplaying={false}
        availableWidth={680}
        hasLegendRows={hasLegendRows}
        hasIndicatorRows={hasIndicatorRows}
      >
        <ChartLegendRows
          chartPrefs={{
            ...DEFAULT_CHART_PREFS,
            showVolume: opts.showVolume,
            sessionBreaks: opts.sessionBreaks,
            showIndicatorTitles: true,
            showLegendVolume: true,
            indicatorBackgroundOpacity: "0",
          }}
          legend={LEGEND}
          volumeHidden={false}
          sessionBreaksHidden={false}
          indicators={indicators}
          onUpdateIndicator={vi.fn()}
          onRemoveIndicator={vi.fn()}
          setVolumeHidden={vi.fn()}
          setSessionBreaksHidden={vi.fn()}
          setIndicatorEditor={vi.fn()}
          setSettingsInitialSection={vi.fn()}
          setShowChartSettings={vi.fn()}
        />
      </ChartLegendHeader>
    </QueryClientProvider>,
  );
}

describe("A-040 legend toggle: hidden with no indicator rows", () => {
  it("renders no toggle when the legend has zero indicator rows, even with candles loaded", () => {
    const { unmount } = renderLegend({ showVolume: false, sessionBreaks: false });
    expect(screen.queryByText("Vol")).toBeNull();
    expect(screen.queryByText("Session breaks")).toBeNull();
    expect(screen.queryByRole("button", { name: /legend/ })).toBeNull();
    unmount();
  });

  it("renders no toggle with zero rows and no series yet — the lone '^' from the A-025 state", () => {
    const { unmount } = renderLegend({ showVolume: false, sessionBreaks: false, legend: null });
    expect(screen.queryByRole("button", { name: /legend/ })).toBeNull();
    unmount();
  });

  it("renders no toggle with zero rows even when the OHLC values are showing", () => {
    const { unmount } = renderLegend({
      showVolume: false,
      sessionBreaks: false,
      prefs: { ...DEFAULT_CHART_PREFS, showOhlcLegend: true, showSymbolTitle: true },
    });
    // The values are visible — the toggle still must not be.
    expect(screen.getByText("C")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /legend/ })).toBeNull();
    unmount();
  });

  it("renders the toggle with one row and it still collapses/expands the legend", () => {
    const { unmount } = renderLegend({ showVolume: true, sessionBreaks: false });
    expect(screen.getByText("Vol")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide legend" }));
    expect(screen.queryByText("Vol")).toBeNull();
    expect(screen.getByRole("button", { name: "Show legend" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show legend" }));
    expect(screen.getByText("Vol")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide legend" })).toBeVisible();
    unmount();
  });

  it("renders the Session breaks row with NO toggle for a Session Breaks-only legend", () => {
    // 4 Dec 2026 (owner report): Session breaks is a session overlay, not
    // an indicator — the lone "^" under a Session-breaks-only legend is
    // the bug. The row itself still renders; only the toggle is gone.
    const { unmount } = renderLegend({ showVolume: false, sessionBreaks: true });
    expect(screen.getByText("Session breaks")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /legend/ })).toBeNull();
    unmount();
  });

  it("un-collapses when the last indicator is removed, so Session breaks cannot get stuck hidden", () => {
    const { unmount, rerender } = renderLegend({ showVolume: true, sessionBreaks: true });
    fireEvent.click(screen.getByRole("button", { name: "Hide legend" }));
    expect(screen.queryByText("Session breaks")).toBeNull();
    // Removing Vol leaves Session breaks alone: no toggle, and the row
    // must come back instead of staying collapsed with no way to expand.
    rerender(
      <QueryClientProvider client={client}>
        <ChartLegendHeader
          selectedSymbol="FX:EURUSD"
          timeframe="1h"
          legend={LEGEND}
          pipDigits={5}
          prefs={DEFAULT_CHART_PREFS}
          isReplaying={false}
          availableWidth={680}
          hasLegendRows
          hasIndicatorRows={false}
        >
          <ChartLegendRows
            chartPrefs={{
              ...DEFAULT_CHART_PREFS,
              showVolume: false,
              sessionBreaks: true,
              showIndicatorTitles: true,
              showLegendVolume: true,
              indicatorBackgroundOpacity: "0",
            }}
            legend={LEGEND}
            volumeHidden={false}
            sessionBreaksHidden={false}
            indicators={[]}
            onUpdateIndicator={vi.fn()}
            onRemoveIndicator={vi.fn()}
            setVolumeHidden={vi.fn()}
            setSessionBreaksHidden={vi.fn()}
            setIndicatorEditor={vi.fn()}
            setSettingsInitialSection={vi.fn()}
            setShowChartSettings={vi.fn()}
          />
        </ChartLegendHeader>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("button", { name: /legend/ })).toBeNull();
    expect(screen.getByText("Session breaks")).toBeTruthy();
    unmount();
  });

  it("renders the toggle for a library-indicator-only legend (SMA)", () => {
    const { unmount } = renderLegend({
      showVolume: false,
      sessionBreaks: false,
      indicators: [{ type: "SMA", settings: {} }],
    });
    expect(screen.getByText("Simple Moving Average")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide legend" })).toBeVisible();
    unmount();
  });
});
