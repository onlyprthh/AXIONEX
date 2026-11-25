import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHART_PREFS, getChartPreferencesFromStorage, useChartPreferences } from "../hooks/useChartPreferences.ts";
import { IndicatorsDialog } from "../pages/chart/IndicatorsDialog.tsx";
import { ChartSettingsDialog } from "../pages/trading/ChartSettingsDialog.tsx";
import { CHART_COLORS, mergeChartColors } from "../pages/trading/constants.ts";

afterEach(() => {
  localStorage.removeItem("trader_prefs");
  localStorage.removeItem("opencharts_indicator_favorites");
});

describe("chart settings and indicator library", () => {
  it("uses the reference palette and applies candle overrides by direction", () => {
    const colors = mergeChartColors(CHART_COLORS.dark, { ...DEFAULT_CHART_PREFS, candleUpColor: "#123456" });
    expect(colors.background).toBe("#9d9fb6");
    expect(colors.candles).toEqual({
      upColor: "#123456",
      borderUpColor: "#000000",
      wickUpColor: "#000000",
      downColor: "#0f0f0fa9",
      borderDownColor: "#000000",
      wickDownColor: "#000000",
    });
    expect(CHART_COLORS.light.candles.upColor).toBe("#3179f526");
  });

  it("preserves the legacy grid setting and saves the new controls independently", () => {
    localStorage.setItem("trader_prefs", JSON.stringify({ showGrid: "false", topMargin: "999" }));
    const noop = () => {};
    function Settings() {
      return <ChartSettingsDialog open prefs={useChartPreferences()} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />;
    }
    render(<Settings />);
    expect(screen.getByRole("button", { name: "Symbol" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("checkbox", { name: "Color bars by previous close" }));
    fireEvent.change(screen.getByLabelText("Rising candle borders"), { target: { value: "#234567" } });
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    expect(screen.getByRole("checkbox", { name: "Vertical grid lines" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Horizontal grid lines" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Vertical grid lines" }));
    const margin = screen.getByRole("spinbutton", { name: "Top margin" });
    expect(margin).toHaveValue(10);
    fireEvent.change(margin, { target: { value: "18" } });
    fireEvent.blur(margin);
    fireEvent.click(screen.getByRole("button", { name: "Status line" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Bar change" }));
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    const size = screen.getByRole("spinbutton", { name: "Axis text size" });
    fireEvent.change(size, { target: { value: "16" } });
    expect(getChartPreferencesFromStorage().topMargin).toBe("10");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(getChartPreferencesFromStorage()).toMatchObject({
      showVerticalGrid: true,
      showHorizontalGrid: false,
      topMargin: "18",
      showBarChange: false,
      scaleFontSize: "16",
      colorByPreviousClose: true,
      candleBorderUpColor: "#234567",
      candleWickUpColor: "",
    });
  });

  it("discards draft settings on cancel", () => {
    const onClose = vi.fn();
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={onClose} onOpenNewsConfig={() => {}} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Wicks" }));
    expect(screen.getByRole("checkbox", { name: "Wicks" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(getChartPreferencesFromStorage().showWicks).toBe(true);
  });

  it("favorites an indicator without adding it and selects a Volume Profile tool", () => {
    const onToggle = vi.fn();
    const onSelectProfile = vi.fn();
    render(<IndicatorsDialog open active={["MACD"]} onToggle={onToggle} onSelectProfile={onSelectProfile} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Add Simple Moving Average to favorites" }));
    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));
    expect(screen.queryByRole("button", { name: "MACD" })).toBeNull();
    expect(onToggle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Simple Moving Average" }));
    expect(onToggle).toHaveBeenCalledWith("SMA");
    fireEvent.click(screen.getByRole("button", { name: "On chart" }));
    expect(screen.getByRole("button", { name: "MACD" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Volume profiles" }));
    fireEvent.click(screen.getByRole("button", { name: /Anchored volume profile/ }));
    expect(onSelectProfile).toHaveBeenCalledWith("avp");
  });
});
