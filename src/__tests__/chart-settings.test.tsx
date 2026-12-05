import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHART_PREFS_UPDATED_EVENT, DEFAULT_CHART_PREFS, getChartPreferencesFromStorage, updateChartPreferences, useChartPreferences } from "../hooks/useChartPreferences.ts";
import { setMemoryTraderPrefs } from "../hooks/useTraderPreferences.ts";
import { IndicatorsDialog } from "../pages/chart/IndicatorsDialog.tsx";
import { baseHex, hexAlpha } from "../pages/chart/colors.ts";
import { ChartSettingsDialog } from "../pages/trading/ChartSettingsDialog.tsx";
import { CHART_COLORS, mergeChartColors } from "../pages/trading/constants.ts";

// These tests render the full chart-settings dialog (80-swatch colour
// picker, template menus, indicator library) in jsdom, so the slowest
// ones sit close to Vitest's default 5s timeout and flake under full-suite
// worker contention on this VM. 15s is headroom for the render, not a
// slower test — nothing here waits on a real timer.
vi.setConfig({ testTimeout: 15000 });

afterEach(() => {
  localStorage.removeItem("trader_prefs");
  localStorage.removeItem("opencharts_indicator_favorites");
  localStorage.removeItem("opencharts_recent_colors");
  localStorage.removeItem("opencharts_chart_templates");
  localStorage.removeItem("opencharts_chart_settings_preset");
  // A-018 live-failures: the in-memory prefs copy (set when a write is
  // rejected by storage) is module state — clear it between tests or a
  // rejected write in one test leaks into the next test's fixtures.
  setMemoryTraderPrefs(null);
});

function PreviewProbe({ field }: { field: keyof typeof DEFAULT_CHART_PREFS }) {
  return <output aria-label={`Preview ${field}`}>{String(useChartPreferences()[field])}</output>;
}
const preview = (field: keyof typeof DEFAULT_CHART_PREFS) => screen.getByLabelText(`Preview ${field}`);

describe("chart settings and indicator library", () => {
  it("publishes a preferences update from memory when browser storage rejects it", () => {
    localStorage.setItem("trader_prefs", JSON.stringify({ showWicks: "true" }));
    const before = getChartPreferencesFromStorage();
    const updated = vi.fn();
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, updated);
    const fault = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    try {
      // A-018 live-failures (supersedes the old "no publish on storage
      // rejection" contract): the chart must still render the new prefs —
      // they are kept in memory and the update event fires even though the
      // blob could not be written, so a server preset reaches the chart.
      expect(updateChartPreferences({ showWicks: !before.showWicks }).showWicks).toBe(String(!before.showWicks));
      expect(getChartPreferencesFromStorage().showWicks).toBe(!before.showWicks);
      expect(updated).toHaveBeenCalled();
    } finally {
      fault.mockRestore();
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, updated);
      setMemoryTraderPrefs(null);
    }
  });

  it("uses the neutral dark palette and applies candle overrides by direction", () => {
    const colors = mergeChartColors(CHART_COLORS.dark, { ...DEFAULT_CHART_PREFS, candleUpColor: "#123456" });
    expect(colors.background).toBe("#171717");
    // Neutral token pass (4 Dec 2026 evening): near-white text on near-black.
    expect(colors.text).toBe("#F5F5F5");
    expect(colors.candles).toEqual({
      upColor: "#123456",
      borderUpColor: "#86D09A",
      wickUpColor: "#86D09A",
      downColor: "#F4A0A8",
      borderDownColor: "#F4A0A8",
      wickDownColor: "#F4A0A8",
    });
    expect(CHART_COLORS.light.candles.upColor).toBe("#24643A");
    expect(mergeChartColors(CHART_COLORS.dark, { ...DEFAULT_CHART_PREFS, colorBackground: "#9d9fb6", colorScaleText: "#000000" }).background).toBe("#9d9fb6");
  });

  // A-021: the stored preset must render exactly as stored — no
  // transform, no re-parse, no precision loss. The live check that
  // failed on colours was a clobbered server row (see the hydration
  // guard test), not a rendering transform; this pins the render side
  // so a future refactor cannot silently shift the values.
  it("renders the stored preset colours exactly as stored", () => {
    const colors = mergeChartColors(CHART_COLORS.dark, {
      ...DEFAULT_CHART_PREFS,
      colorBackground: "#9092aa",
      candleUpColor: "#90bff926",
      candleBorderUpColor: "#000000",
      candleWickUpColor: "#000000",
    });
    expect(colors.background).toBe("#9092aa");
    expect(colors.candles.upColor).toBe("#90bff926");
    expect(colors.candles.borderUpColor).toBe("#000000");
    expect(colors.candles.wickUpColor).toBe("#000000");
    // The bearish colour stays the theme default (owner order, 2 Dec
    // 2026: no need to recover it, do not invent a value). The default
    // is the neutral token pass value (4 Dec 2026 evening).
    expect(colors.candles.downColor).toBe("#F4A0A8");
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
    // Draft changes remain local until Apply.
    fireEvent.click(screen.getByRole("checkbox", { name: "Color bars based on previous close" }));
    expect(getChartPreferencesFromStorage().colorByPreviousClose).toBe(false);
    // Colour picker: open the Borders swatch, type a hex colour in the custom panel.
    fireEvent.click(screen.getByRole("button", { name: "Rising candle borders" }));
    fireEvent.click(screen.getByRole("button", { name: "Add custom color" }));
    fireEvent.change(screen.getByLabelText("Hex color"), { target: { value: "#234567" } });
    // A-043: the custom editor is staged (as on TradingView) — typing the
    // hex only stages it; "Add" applies it to the draft, and "Apply" below
    // commits the draft to storage.
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(getChartPreferencesFromStorage().candleBorderUpColor).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    expect(screen.getByRole("checkbox", { name: "Vertical grid lines" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Horizontal grid lines" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Vertical grid lines" }));
    expect(getChartPreferencesFromStorage().showVerticalGrid).toBe(false);
    const margin = screen.getByRole("spinbutton", { name: "Top" });
    // TradingView's scale margins, measured live 26 Nov 2026: 7% top.
    expect(margin).toHaveValue(7);
    fireEvent.change(margin, { target: { value: "18" } });
    expect(getChartPreferencesFromStorage().topMargin).toBe("7");
    fireEvent.click(screen.getByRole("button", { name: "Status line" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Bar change values" }));
    expect(getChartPreferencesFromStorage().showBarChange).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Scale text size" }));
    fireEvent.click(screen.getByRole("option", { name: "16" }));
    expect(getChartPreferencesFromStorage().scaleFontSize).toBe("12");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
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

  it("shows defaults for the supported Scales and lines controls", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Scales and lines" }));
    expect(screen.getByRole("combobox", { name: "Scales placement" })).toHaveTextContent("Auto");
    expect(screen.getByRole("checkbox", { name: "No overlapping labels" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Countdown to bar close" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Symbol" })).toHaveTextContent("Value, line");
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
    // Bottom bar removed (owner order, 5 Dec 2026): the Buttons group's
    // Navigation / Pane dropdowns are gone with it.
    expect(screen.queryByRole("combobox", { name: "Navigation" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Pane" })).toBeNull();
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
    render(<><PreviewProbe field="showWicks" /><ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={onClose} onOpenNewsConfig={() => {}} /></>);
    fireEvent.click(screen.getByRole("checkbox", { name: "Wick" }));
    expect(screen.getByRole("checkbox", { name: "Wick" })).not.toBeChecked();
    // Live: the chart already sees the change while the dialog is open.
    expect(preview("showWicks")).toHaveTextContent("false");
    expect(getChartPreferencesFromStorage().showWicks).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(preview("showWicks")).toHaveTextContent("true");
    expect(getChartPreferencesFromStorage().showWicks).toBe(true);
  });

  it("Bid and ask checkbox turns the lines on, enables its colours, and Cancel reverts", () => {
    const onClose = vi.fn();
    render(<><PreviewProbe field="showBidAsk" /><ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={onClose} onOpenNewsConfig={() => {}} /></>);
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
    expect(preview("showBidAsk")).toHaveTextContent("true");
    expect(getChartPreferencesFromStorage().showBidAsk).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(preview("showBidAsk")).toHaveTextContent("false");
    expect(getChartPreferencesFromStorage().showBidAsk).toBe(false);
  });

  it("uses a dialog with shared surface and keyboard-recognizable controls", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(dialog).toHaveAttribute("aria-modal", "false");
    expect(dialog).toHaveClass("nexus-chart-settings");
    expect(dialog.querySelector("header")).toHaveClass("nexus-dialog-grip");
    for (const box of within(dialog).getAllByRole("checkbox")) expect(box).toHaveClass("tv-check");
    expect(screen.getByRole("button", { name: "Apply" })).toHaveClass("nexus-settings-apply");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveClass("nexus-settings-cancel");
  });

  it("opens the colour picker with an 80-swatch grid, opacity and a custom panel", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Rising candle body" }));
    expect(screen.getAllByRole("button", { name: /Pick color #/ })).toHaveLength(80);
    expect(screen.getByLabelText("Opacity")).toBeInTheDocument();
    // The neutral palette uses opaque candles for visibility on the dark canvas.
    expect(screen.getByLabelText("Opacity percent")).toHaveValue("100%");
    fireEvent.click(screen.getByRole("button", { name: "Add custom color" }));
    expect(screen.getByLabelText("Hex color")).toBeInTheDocument();
    expect(screen.getByLabelText("Saturation and value")).toBeInTheDocument();
    expect(screen.getByLabelText("Hue")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
  });

  it("reads rgba theme fallbacks as hex + alpha (grid 9%, crosshair opaque)", () => {
    // The theme grid/crosshair fallbacks are rgba strings; the picker must
    // read their base colour and alpha instead of defaulting to 100%.
    // Values are the neutral token pass (4 Dec 2026 evening).
    expect(baseHex(CHART_COLORS.dark.grid)).toBe("#ffffff");
    expect(hexAlpha(CHART_COLORS.dark.grid)).toBeCloseTo(0.09, 2);
    expect(baseHex(CHART_COLORS.light.grid)).toBe("#000000");
    expect(hexAlpha(CHART_COLORS.light.grid)).toBeCloseTo(0.1, 2);
    expect(baseHex(CHART_COLORS.dark.crosshair)).toBe("#a3a3a3");
    expect(hexAlpha(CHART_COLORS.dark.crosshair)).toBeCloseTo(1, 2);
    expect(baseHex("#ff000080")).toBe("#ff0000");
    expect(hexAlpha("#ff000080")).toBeCloseTo(0.5, 2);
  });

  it("opens the grid picker with 9% opacity and line style but no thickness, and applies picks live", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    fireEvent.click(screen.getByRole("button", { name: "Vertical grid lines color" }));
    expect(screen.getByLabelText("Opacity percent")).toHaveValue("9%");
    expect(screen.getByLabelText("Opacity")).toHaveValue("9");
    expect(screen.getByText("Line style")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Line style Solid" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Thickness")).toBeNull();
    // Picking a colour keeps the 9% opacity; moving the slider changes it.
    fireEvent.click(screen.getByRole("button", { name: "Pick color #ff0000" }));
    expect(screen.getByRole("button", { name: "Vertical grid lines color" })).toBeInTheDocument();
    expect(getChartPreferencesFromStorage().colorGrid).toBe("");
    fireEvent.change(screen.getByLabelText("Opacity"), { target: { value: "50" } });
    expect(screen.getByLabelText("Opacity percent")).toHaveValue("50%");
    expect(getChartPreferencesFromStorage().colorGrid).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Line style Dashed" }));
    expect(screen.getByRole("button", { name: "Line style Dashed" })).toHaveAttribute("aria-pressed", "true");
    // Unchecking a grid direction greys out that row's button.
    fireEvent.click(screen.getByRole("checkbox", { name: "Vertical grid lines" }));
    expect(screen.getByRole("button", { name: "Vertical grid lines color" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Horizontal grid lines color" })).not.toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(getChartPreferencesFromStorage()).toMatchObject({ colorGrid: "#ff000080", gridLineStyle: "dashed" });
  });

  it("opens the crosshair picker at 100% with thickness, and the background picker with no opacity", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
    fireEvent.click(screen.getByRole("button", { name: "Crosshair color" }));
    expect(screen.getByLabelText("Opacity percent")).toHaveValue("100%");
    expect(screen.getByText("Thickness")).toBeInTheDocument();
    expect(screen.getByText("Line style")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Crosshair color" }));
    fireEvent.click(screen.getByRole("button", { name: "Background color" }));
    expect(screen.queryByLabelText("Opacity")).toBeNull();
    expect(screen.queryByLabelText("Opacity percent")).toBeNull();
    expect(screen.getAllByRole("button", { name: /Pick color #/ })).toHaveLength(80);
  });

  it("keeps settings templates scoped to visual preferences", () => {
    localStorage.setItem("trader_prefs", JSON.stringify({ showNewsNotification: "true" }));
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={getChartPreferencesFromStorage()} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Template" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply defaults" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(JSON.parse(localStorage.getItem("trader_prefs")!).showNewsNotification).toBe("true");
  });

  it("opens dropdown lists with the selected item as a white pill", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Precision" }));
    expect(screen.getByRole("option", { name: "Integer" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Default" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("option", { name: "Integer" }));
    expect(screen.getByRole("combobox", { name: "Precision" })).toHaveTextContent("Integer");
    expect(getChartPreferencesFromStorage().pricePrecision).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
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

  it("lists Volume and Session Breaks, drops the On chart tab, and selects a Volume Profile tool", () => {
    const onToggleSessionBreaks = vi.fn();
    const onToggleVolume = vi.fn();
    const onSelectProfile = vi.fn();
    const renderDialog = (sessionBreaksActive: boolean, volumeActive = false) =>
      render(<IndicatorsDialog open sessionBreaksActive={sessionBreaksActive} onToggleSessionBreaks={onToggleSessionBreaks} volumeActive={volumeActive} onToggleVolume={onToggleVolume} onSelectProfile={onSelectProfile} onClose={() => {}} />);
    const { unmount } = renderDialog(false);
    // The removed library indicators are gone from the Indicators tab, and
    // the On chart tab is gone entirely (A-015). Volume stays listed (A-031).
    for (const label of [
      "Simple Moving Average",
      "Exponential Moving Average",
      "Relative Strength Index",
      "MACD",
      "Bollinger Bands",
      "Average True Range",
      "Stochastic Oscillator",
      "Volume Weighted Avg Price",
    ]) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "On chart" })).toBeNull();
    expect(screen.getByRole("button", { name: "Volume Volume · Ticks" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Session Breaks" })).toHaveAttribute("aria-pressed", "false");
    // Favoriting does not add it; toggling does.
    fireEvent.click(screen.getByRole("button", { name: "Add Session Breaks to favorites" }));
    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));
    expect(screen.getByRole("button", { name: "Session Breaks" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Volume Volume · Ticks" })).toBeNull();
    expect(onToggleSessionBreaks).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Indicators" }));
    fireEvent.click(screen.getByRole("button", { name: "Session Breaks" }));
    expect(onToggleSessionBreaks).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Volume Volume · Ticks" }));
    expect(onToggleVolume).toHaveBeenCalledTimes(1);
    unmount();
    // The on state is visible, exactly like any other indicator row.
    renderDialog(true, true);
    expect(screen.getByRole("button", { name: "Session Breaks" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Volume Volume · Ticks" })).toHaveAttribute("aria-pressed", "true");
    // The Volume profiles tab is unchanged.
    fireEvent.click(screen.getByRole("button", { name: "Volume profiles" }));
    fireEvent.click(screen.getByRole("button", { name: /Anchored volume profile/ }));
    expect(onSelectProfile).toHaveBeenCalledWith("avp");
  });
});

describe("session breaks line style default", () => {
  it("a stored dashed style is preserved — only the fresh-profile default changes to solid", () => {
    // The default flip (dashed → solid, 2 Dec 2026) must never rewrite a
    // style the user already set: stored values win over DEFAULT_CHART_PREFS
    // in getChartPreferencesFromStorage (string prefs: stored ?? default).
    expect(getChartPreferencesFromStorage({ sessionBreaksLineStyle: "dashed" }).sessionBreaksLineStyle).toBe("dashed");
    expect(getChartPreferencesFromStorage({ sessionBreaksLineStyle: "dotted" }).sessionBreaksLineStyle).toBe("dotted");
    // No stored value → the new solid default.
    expect(getChartPreferencesFromStorage({}).sessionBreaksLineStyle).toBe("solid");
    // Weekly is untouched by the flip.
    expect(getChartPreferencesFromStorage({}).sessionBreaksWeeklyLineStyle).toBe("solid");
    expect(getChartPreferencesFromStorage({ sessionBreaksWeeklyLineStyle: "dashed" }).sessionBreaksWeeklyLineStyle).toBe("dashed");
  });
});

describe("settings sections: Trading, Alerts, Events (A-001)", () => {
  const noop = () => {};
  function renderDialog() {
    render(<ChartSettingsDialog open prefs={getChartPreferencesFromStorage()} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
  }

  it("lists all eight sections in the owner's order, Session breaks last", () => {
    renderDialog();
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    const labels = within(nav).getAllByRole("button").map((b) => b.textContent);
    expect(labels).toEqual(["Symbol", "Status line", "Scales and lines", "Canvas", "Trading", "Alerts", "Events", "Session breaks"]);
    expect(screen.getByRole("button", { name: "Symbol" })).toHaveAttribute("aria-pressed", "true");
  });

  it("Trading tab shows the wired controls with screenshot defaults, live-applies and persists on Apply", () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Trading" }));
    // Defaults match Prtha's TradingView screenshots: General unchecked,
    // Positions and orders on.
    expect(screen.getByRole("checkbox", { name: "Buy/sell buttons" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "One-click trading" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Positions and orders" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Buy/sell buttons" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "One-click trading" }));
    expect(getChartPreferencesFromStorage().tradingBuySellButtons).toBe(false);
    expect(getChartPreferencesFromStorage().terminalOneClick).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(getChartPreferencesFromStorage()).toMatchObject({
      tradingBuySellButtons: true,
      terminalOneClick: true,
      showPositionsAndOrders: true,
      overlayPositionsOnChart: true,
    });
  });

  it("Trading tab turns Positions and orders off as a pair and Cancel reverts it", () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Trading" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Positions and orders" }));
    expect(getChartPreferencesFromStorage().showPositionsAndOrders).toBe(true);
    expect(getChartPreferencesFromStorage().overlayPositionsOnChart).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(getChartPreferencesFromStorage().showPositionsAndOrders).toBe(true);
    expect(getChartPreferencesFromStorage().overlayPositionsOnChart).toBe(true);
  });

  it("Alerts tab shows the wired notification controls and persists them", () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Alerts" }));
    expect(screen.getByRole("checkbox", { name: "Show alert notifications" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Play alert sound" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Play alert sound" }));
    expect(getChartPreferencesFromStorage().playAlertSound).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(getChartPreferencesFromStorage().playAlertSound).toBe(false);
  });

  it("Events tab shows the wired event controls, disables Only-future with the master off, and persists", () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Events" }));
    expect(screen.getByRole("checkbox", { name: "Show economic events" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Only future events" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Show latest news" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Event separators" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Event separator color" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show economic events" }));
    expect(screen.getByRole("checkbox", { name: "Only future events" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show economic events" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Only future events" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(getChartPreferencesFromStorage()).toMatchObject({
      showEconomicEvents: true,
      onlyFutureEvents: true,
      showLatestNews: true,
      eventsBreaks: true,
    });
  });

  it("Events tab Configure button opens the news overlay config", () => {
    const onOpenNewsConfig = vi.fn();
    render(<ChartSettingsDialog open prefs={getChartPreferencesFromStorage()} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={onOpenNewsConfig} />);
    fireEvent.click(screen.getByRole("button", { name: "Events" }));
    fireEvent.click(screen.getByRole("button", { name: "Configure…" }));
    expect(onOpenNewsConfig).toHaveBeenCalledTimes(1);
  });

  it("templates now include the visible Trading/Alerts/Events prefs", () => {
    localStorage.setItem("trader_prefs", JSON.stringify({ tradingBuySellButtons: "true", playAlertSound: "false" }));
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Template" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply defaults" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    const stored = JSON.parse(localStorage.getItem("trader_prefs")!);
    expect(stored.tradingBuySellButtons).toBe("false");
    expect(stored.playAlertSound).toBe("true");
  });
});
