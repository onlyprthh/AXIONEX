import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHART_PREFS, getChartPreferencesFromStorage, useChartPreferences } from "../hooks/useChartPreferences.ts";
import { IndicatorsDialog } from "../pages/chart/IndicatorsDialog.tsx";
import { baseHex, hexAlpha } from "../pages/chart/colors.ts";
import { ChartSettingsDialog } from "../pages/trading/ChartSettingsDialog.tsx";
import { CHART_COLORS, mergeChartColors } from "../pages/trading/constants.ts";

afterEach(() => {
  localStorage.removeItem("trader_prefs");
  localStorage.removeItem("opencharts_indicator_favorites");
  localStorage.removeItem("opencharts_recent_colors");
  localStorage.removeItem("opencharts_chart_templates");
  localStorage.removeItem("opencharts_chart_settings_preset");
});

describe("chart settings and indicator library", () => {
  it("uses the graphite dark palette and applies candle overrides by direction", () => {
    const colors = mergeChartColors(CHART_COLORS.dark, { ...DEFAULT_CHART_PREFS, candleUpColor: "#123456" });
    expect(colors.background).toBe("#101113");
    expect(colors.text).toBe("#d4d6da");
    expect(colors.candles).toEqual({
      upColor: "#123456",
      borderUpColor: "#57b7a5",
      wickUpColor: "#79c6b5",
      downColor: "#ce7a82",
      borderDownColor: "#ce7a82",
      wickDownColor: "#de9297",
    });
    expect(CHART_COLORS.light.candles.upColor).toBe("#3179f526");
    expect(mergeChartColors(CHART_COLORS.dark, { ...DEFAULT_CHART_PREFS, colorBackground: "#9d9fb6", colorScaleText: "#000000" }).background).toBe("#9d9fb6");
  });

  it("preserves the legacy grid setting and live-applies new controls", () => {
    localStorage.setItem("trader_prefs", JSON.stringify({ showGrid: "false", topMargin: "999" }));
    const noop = () => {};
    function Settings() {
      return <ChartSettingsDialog open prefs={useChartPreferences()} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />;
    }
    render(<Settings />);
    expect(screen.getByRole("button", { name: "Symbol" })).toHaveAttribute("aria-pressed", "true");
    // TradingView's Symbol tab: exact labels and screenshot defaults.
    expect(screen.getByRole("checkbox", { name: "Color bars based on previous close" })).not.toBeChecked();
    expect(screen.getByRole("combobox", { name: "Precision" })).toHaveTextContent("Default");
    expect(screen.getByRole("combobox", { name: "Timezone" })).toHaveTextContent("(UTC+5:30) Kolkata");
    // Live-apply: the change reaches storage at once, while the dialog is open.
    fireEvent.click(screen.getByRole("checkbox", { name: "Color bars based on previous close" }));
    expect(getChartPreferencesFromStorage().colorByPreviousClose).toBe(true);
    // Colour picker: open the Borders swatch, type a hex colour in the custom panel.
    fireEvent.click(screen.getByRole("button", { name: "Rising candle borders" }));
    fireEvent.click(screen.getByRole("button", { name: "Add custom color" }));
    fireEvent.change(screen.getByLabelText("Hex color"), { target: { value: "#234567" } });
    expect(getChartPreferencesFromStorage().candleBorderUpColor).toBe("#234567");
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    expect(screen.getByRole("checkbox", { name: "Vertical grid lines" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Horizontal grid lines" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Vertical grid lines" }));
    expect(getChartPreferencesFromStorage().showVerticalGrid).toBe(true);
    const margin = screen.getByRole("spinbutton", { name: "Top" });
    // TradingView's scale margins, measured live 26 Nov 2026: 7% top.
    expect(margin).toHaveValue(7);
    fireEvent.change(margin, { target: { value: "18" } });
    expect(getChartPreferencesFromStorage().topMargin).toBe("18");
    fireEvent.click(screen.getByRole("button", { name: "Status line" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Bar change values" }));
    expect(getChartPreferencesFromStorage().showBarChange).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Scale text size" }));
    fireEvent.click(screen.getByRole("option", { name: "16" }));
    expect(getChartPreferencesFromStorage().scaleFontSize).toBe("16");
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(getChartPreferencesFromStorage()).toMatchObject({
      showVerticalGrid: true,
      showHorizontalGrid: false,
      topMargin: "18",
      showBarChange: true,
      scaleFontSize: "16",
      colorByPreviousClose: true,
      candleBorderUpColor: "#234567",
      candleWickUpColor: "",
    });
  });

  it("matches TradingView's Scales and lines defaults", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Scales and lines" }));
    expect(screen.getByRole("combobox", { name: "Currency and Unit" })).toHaveTextContent("Always visible");
    expect(screen.getByRole("combobox", { name: "Scale modes (A and L)" })).toHaveTextContent("Visible on mouse over");
    expect(screen.getByRole("checkbox", { name: "Lock price to bar ratio" })).not.toBeChecked();
    expect(screen.getByLabelText("Price to bar ratio")).toHaveValue("0.000299");
    expect(screen.getByRole("combobox", { name: "Scales placement" })).toHaveTextContent("Auto");
    expect(screen.getByRole("checkbox", { name: "No overlapping labels" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Plus button" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Countdown to bar close" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Symbol" })).toHaveTextContent("Value, line");
    expect(screen.getByRole("combobox", { name: "Symbol price label scale" })).toHaveTextContent("Value according to scale");
    expect(screen.getByRole("combobox", { name: "Previous day close" })).toHaveTextContent("Hidden");
    expect(screen.getByRole("combobox", { name: "Indicators and financials" })).toHaveTextContent("Value");
    expect(screen.getByRole("combobox", { name: "High and low" })).toHaveTextContent("Hidden");
    expect(screen.getByRole("checkbox", { name: "Bid and ask" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Bid line color" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ask line color" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Day of week on labels" })).not.toBeChecked();
    expect(screen.getByRole("combobox", { name: "Date format" })).toHaveTextContent("29 Sep '97");
    expect(screen.getByRole("combobox", { name: "Time hours format" })).toHaveTextContent("12-hours");
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    expect(screen.getByRole("combobox", { name: "Background" })).toHaveTextContent("Solid");
    expect(screen.getByRole("checkbox", { name: "Vertical grid lines" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Horizontal grid lines" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Watermark" })).toHaveTextContent("Ticker, Interval");
    expect(screen.getByRole("combobox", { name: "Scale text size" })).toHaveTextContent("12");
    expect(screen.getByRole("combobox", { name: "Navigation" })).toHaveTextContent("Visible on mouse over");
    expect(screen.getByRole("combobox", { name: "Pane" })).toHaveTextContent("Visible on mouse over");
    // TradingView's scale margins, measured live 26 Nov 2026: 7% top,
    // 4% bottom (right margin stays 10%).
    expect(screen.getByRole("spinbutton", { name: "Top" })).toHaveValue(7);
    expect(screen.getByRole("spinbutton", { name: "Bottom" })).toHaveValue(4);
    expect(screen.getByRole("spinbutton", { name: "Right" })).toHaveValue(10);
    fireEvent.click(screen.getByRole("button", { name: "Status line" }));
    for (const label of ["Logo", "Open market status", "Chart values", "Bar change values", "Volume", "Last day change values", "Buy/sell buttons"]) {
      expect(screen.getByRole("checkbox", { name: label })).not.toBeChecked();
    }
    expect(screen.getByRole("checkbox", { name: "Titles" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Inputs" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Values" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Background" })).not.toBeChecked();
    expect(screen.getByLabelText("Background opacity")).toBeInTheDocument();
  });

  it("live-applies changes and reverts them on cancel", () => {
    const onClose = vi.fn();
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={onClose} onOpenNewsConfig={() => {}} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Wick" }));
    expect(screen.getByRole("checkbox", { name: "Wick" })).not.toBeChecked();
    // Live: the chart already sees the change while the dialog is open.
    expect(getChartPreferencesFromStorage().showWicks).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    // Cancel reverts everything back to the state at open.
    expect(getChartPreferencesFromStorage().showWicks).toBe(true);
  });

  it("Bid and ask checkbox turns the lines on, enables its colours, and Cancel reverts", () => {
    const onClose = vi.fn();
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={onClose} onOpenNewsConfig={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Scales and lines" }));
    const box = screen.getByRole("checkbox", { name: "Bid and ask" });
    expect(box).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Bid line color" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ask line color" })).toBeDisabled();
    fireEvent.click(box);
    expect(screen.getByRole("checkbox", { name: "Bid and ask" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Bid line color" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Ask line color" })).not.toBeDisabled();
    // Live: the chart already sees the change while the dialog is open.
    expect(getChartPreferencesFromStorage().showBidAsk).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    // Cancel reverts everything back to the state at open.
    expect(getChartPreferencesFromStorage().showBidAsk).toBe(false);
  });

  it("renders transparent single-colour glass like TradingView: no drag handle, no blue buttons", () => {
    const noop = () => {};
    const { container } = render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(dialog).toHaveClass("tv-settings-v4");
    expect(dialog).not.toHaveClass("tv-settings-plain");
    expect(dialog).not.toHaveClass("tv-glass-dialog");
    expect(container.querySelector(".tv-settings-plain")).toBeNull();
    // Plain title with no drag handle next to it.
    expect(dialog.querySelector("header")?.textContent).toBe("Settings");
    // White/black checkboxes, not the blue accent ones.
    for (const box of Array.from(container.querySelectorAll('input[type="checkbox"]'))) {
      expect(box).toHaveClass("tv-check");
    }
    // Ok is a white pill, Cancel a dark outlined pill — no primary-blue button.
    expect(screen.getByRole("button", { name: "Ok" }).className).toContain("bg-white");
    expect(screen.getByRole("button", { name: "Ok" }).className).not.toContain("bg-primary");
  });

  it("opens the colour picker with an 80-swatch grid, opacity and a custom panel", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Rising candle body" }));
    expect(screen.getAllByRole("button", { name: /Pick color #/ })).toHaveLength(80);
    expect(screen.getByLabelText("Opacity")).toBeInTheDocument();
    // The graphite palette uses opaque candles for visibility on the dark canvas.
    expect(screen.getByLabelText("Opacity percent")).toHaveValue("100%");
    fireEvent.click(screen.getByRole("button", { name: "Add custom color" }));
    expect(screen.getByLabelText("Hex color")).toBeInTheDocument();
    expect(screen.getByLabelText("Saturation and value")).toBeInTheDocument();
    expect(screen.getByLabelText("Hue")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
  });

  it("reads rgba theme fallbacks as hex + alpha (grid 20%, crosshair 51%)", () => {
    // The theme grid/crosshair fallbacks are rgba strings; the picker must
    // read their base colour and alpha instead of defaulting to 100%.
    expect(baseHex(CHART_COLORS.dark.grid)).toBe("#55585d");
    expect(hexAlpha(CHART_COLORS.dark.grid)).toBeCloseTo(0.2, 2);
    expect(baseHex(CHART_COLORS.light.grid)).toBe("#1a1a1a");
    expect(hexAlpha(CHART_COLORS.light.grid)).toBeCloseTo(0.2, 2);
    expect(baseHex(CHART_COLORS.dark.crosshair)).toBe("#9c9c9c");
    expect(hexAlpha(CHART_COLORS.dark.crosshair)).toBeCloseTo(0.51, 2);
    expect(baseHex("#ff000080")).toBe("#ff0000");
    expect(hexAlpha("#ff000080")).toBeCloseTo(0.5, 2);
  });

  it("opens the grid picker with 20% opacity and line style but no thickness, and applies picks live", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    fireEvent.click(screen.getByRole("button", { name: "Vertical grid lines color" }));
    expect(screen.getByLabelText("Opacity percent")).toHaveValue("20%");
    expect(screen.getByLabelText("Opacity")).toHaveValue("20");
    expect(screen.getByText("Line style")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Line style Solid" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Thickness")).toBeNull();
    // Picking a colour keeps the 20% opacity; moving the slider changes it.
    fireEvent.click(screen.getByRole("button", { name: "Pick color #ff0000" }));
    expect(getChartPreferencesFromStorage().colorGrid).toBe("#ff000033");
    fireEvent.change(screen.getByLabelText("Opacity"), { target: { value: "50" } });
    expect(screen.getByLabelText("Opacity percent")).toHaveValue("50%");
    expect(getChartPreferencesFromStorage().colorGrid).toBe("#ff000080");
    fireEvent.click(screen.getByRole("button", { name: "Line style Dashed" }));
    expect(getChartPreferencesFromStorage().gridLineStyle).toBe("dashed");
    // Unchecking a grid direction greys out that row's button.
    fireEvent.click(screen.getByRole("checkbox", { name: "Vertical grid lines" }));
    expect(screen.getByRole("button", { name: "Vertical grid lines color" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Horizontal grid lines color" })).not.toBeDisabled();
  });

  it("opens the crosshair picker at 51% with thickness, and the background picker with no opacity", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    fireEvent.click(screen.getByRole("button", { name: "Crosshair color" }));
    expect(screen.getByLabelText("Opacity percent")).toHaveValue("51%");
    expect(screen.getByText("Thickness")).toBeInTheDocument();
    expect(screen.getByText("Line style")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Crosshair color" }));
    fireEvent.click(screen.getByRole("button", { name: "Background color" }));
    expect(screen.queryByLabelText("Opacity")).toBeNull();
    expect(screen.queryByLabelText("Opacity percent")).toBeNull();
    expect(screen.getAllByRole("button", { name: /Pick color #/ })).toHaveLength(80);
  });

  it("shows the Events help as a '?' link, not a text link, with the verified rows", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Events" }));
    expect(screen.queryByText("Click here to learn more about events")).toBeNull();
    const help = screen.getByRole("link", { name: "Learn more about events" });
    expect(help).toHaveAttribute("href", "https://www.tradingview.com/support/solutions/43000694285/");
    expect(help).toHaveAttribute("title", "Click here to learn more");
    expect(screen.getByRole("checkbox", { name: "Ideas" })).not.toBeChecked();
    expect(screen.getByRole("combobox", { name: "Ideas" })).toHaveTextContent("All ideas");
    expect(screen.getByRole("combobox", { name: "Ideas" })).toBeDisabled();
    // The news/economic-events overlay is on by default (its own config
    // defaults to enabled), so the Events defaults are checked — the
    // Settings checkboxes mirror the overlay, they do not start it off.
    expect(screen.getByRole("checkbox", { name: "Session breaks" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Economic events" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Only future events" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Only future events" })).not.toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Events breaks" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Events breaks" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Events breaks color" })).not.toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Latest news" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "News notification" })).not.toBeChecked();
    // Disabling Economic events disables its sub-rows.
    fireEvent.click(screen.getByRole("checkbox", { name: "Economic events" }));
    expect(screen.getByRole("checkbox", { name: "Only future events" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Events breaks" })).toBeDisabled();
  });

  it("opens dropdown lists with the selected item as a white pill", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Precision" }));
    expect(screen.getByRole("option", { name: "Integer" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Default" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("option", { name: "Integer" }));
    expect(screen.getByRole("combobox", { name: "Precision" })).toHaveTextContent("Integer");
    expect(getChartPreferencesFromStorage().pricePrecision).toBe("integer");
  });

  it("opens the Template menu upward with Apply defaults and Save as", () => {    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Template" }));
    expect(screen.getByRole("button", { name: "Apply defaults" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save as…" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save as…" }));
    fireEvent.change(screen.getByLabelText("Template name"), { target: { value: "mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Template" }));
    expect(screen.getByRole("button", { name: "mine" })).toBeInTheDocument();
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
