import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CandlestickData, IChartApi, ISeriesApi, Time } from "lightweight-charts";
import { describe, expect, it, vi } from "vitest";
import { INDICATOR_REGISTRY } from "../lib/indicators.ts";
import { MEASURE_TOOLS } from "../lib/chart-plugins/drawing-tools/measuretools.ts";
import { ChartIndicatorRow, ChartIndicatorSettings } from "../pages/trading/ChartIndicatorControls.tsx";
import { ChartLegendHeader } from "../pages/trading/ChartPanel.tsx";
import { DEFAULT_CHART_PREFS } from "../hooks/useChartPreferences.ts";
import { useIndicators } from "../pages/trading/useIndicators.ts";

describe("chart indicator controls", () => {
  it("hides the chevron for an empty legend and keeps it for collapsed indicator rows", () => {
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    const legend = (withIndicator: boolean) => (
      <QueryClientProvider client={client}>
        <ChartLegendHeader
          selectedSymbol="BTCUSD"
          timeframe="5m"
          legend={null}
          pipDigits={2}
          prefs={DEFAULT_CHART_PREFS}
          isReplaying={false}
          availableWidth={680}
          hasLegendRows={withIndicator}
          hasIndicatorRows={withIndicator}
        >
          {withIndicator && <span>Simple Moving Average</span>}
        </ChartLegendHeader>
      </QueryClientProvider>
    );
    const view = render(legend(false));
    expect(screen.queryByRole("button", { name: /legend/ })).toBeNull();
    view.rerender(legend(true));
    fireEvent.click(screen.getByRole("button", { name: "Hide legend" }));
    expect(screen.queryByText("Simple Moving Average")).toBeNull();
    expect(screen.getByRole("button", { name: "Show legend" })).toBeVisible();
    view.rerender(legend(false));
    expect(screen.queryByRole("button", { name: /legend/ })).toBeNull();
  });

  it.each([
    ...INDICATOR_REGISTRY.map(({ label, defaultParams }) => ({ label, defaults: defaultParams })),
    { label: "Vol", defaults: { height: 25 } },
    { label: MEASURE_TOOLS.frvp.name, defaults: { rows: 24, valueArea: 70 } },
    { label: MEASURE_TOOLS.avp.name, defaults: { rows: 24, valueArea: 70 } },
  ])("routes all three actions for $label", ({ label, defaults }) => {
    const actions = { onToggle: vi.fn(), onSettings: vi.fn(), onRemove: vi.fn() };
    const row = render(<ChartIndicatorRow label={label} {...actions} />);
    fireEvent.click(screen.getByRole("button", { name: `Hide ${label}` }));
    expect(actions.onToggle).toHaveBeenCalledTimes(1);
    row.rerender(<ChartIndicatorRow label={label} hidden {...actions} />);
    fireEvent.click(screen.getByRole("button", { name: `Show ${label}` }));
    expect(actions.onToggle).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: `${label} settings` }));
    expect(actions.onSettings).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: `Remove ${label}` }));
    expect(actions.onRemove).toHaveBeenCalledTimes(1);
    row.unmount();

    const onSave = vi.fn();
    const onClose = vi.fn();
    render(<ChartIndicatorSettings label={label} values={defaults} onSave={onSave} onClose={onClose} />);
    expect(screen.getByRole("dialog", { name: `${label} settings` })).toBeVisible();
    const firstInput = screen.getAllByRole("spinbutton")[0]!;
    const nextValue = label === "Vol" ? 35 : 3;
    fireEvent.change(firstInput, { target: { value: String(nextValue) } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onSave).toHaveBeenCalledWith({ ...defaults, [firstInput.getAttribute("name")!]: nextValue });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each(INDICATOR_REGISTRY)("updates, hides, restores, and removes the $type series", (indicator) => {
    const addSeries = vi.fn((_options: unknown) => ({ setData: vi.fn(), applyOptions: vi.fn() }));
    const removeSeries = vi.fn();
    const chartRef = {
      current: { addLineSeries: addSeries, addHistogramSeries: addSeries, removeSeries } as unknown as IChartApi,
    };
    const candleRef = { current: {} as ISeriesApi<"Candlestick"> };
    const data: CandlestickData<Time>[] = Array.from({ length: 80 }, (_, index) => {
      const close = 100 + Math.sin(index) * 10 + index;
      return { time: (index + 1) as Time, open: close - 1, high: close + 2, low: close - 2, close };
    });
    const firstParam = Object.keys(indicator.defaultParams)[0]!;
    const initial = [{ type: indicator.type, settings: {} }];
    const hook = renderHook(({ items }) => useIndicators(chartRef, candleRef, data, items, false, 1), {
      initialProps: { items: initial },
    });
    const handles = addSeries.mock.results.map(({ value }) => value);
    const original = handles.map((value) => [...value.setData.mock.calls]);
    expect(original.length).toBeGreaterThan(0);
    addSeries.mockClear();
    const edited = { params: { [firstParam]: 3 } };
    hook.rerender({ items: [{ type: indicator.type, settings: edited }] });
    if (indicator.type === "VWAP") {
      expect(handles[0]!.applyOptions).toHaveBeenCalledWith(expect.objectContaining({ lineWidth: 3 }));
    } else {
      expect(handles.map((value) => value.setData.mock.calls)).not.toEqual(original);
    }
    expect(addSeries).not.toHaveBeenCalled();
    expect(removeSeries).not.toHaveBeenCalled();
    addSeries.mockClear();
    removeSeries.mockClear();
    hook.rerender({ items: [{ type: indicator.type, settings: { ...edited, hidden: true } }] });
    expect(removeSeries).toHaveBeenCalledTimes(original.length);
    expect(addSeries).not.toHaveBeenCalled();
    hook.rerender({ items: [{ type: indicator.type, settings: edited }] });
    expect(addSeries).toHaveBeenCalledTimes(original.length);
    removeSeries.mockClear();
    hook.rerender({ items: [] });
    expect(removeSeries).toHaveBeenCalledTimes(original.length);
  });
});
