/**
 * A-031: Volume is a listed indicator (Indicators section, legend row,
 * Object Tree) with a real 3-tab settings panel built from the live-TV
 * capture (~/workspace/axionex-issues/A-031-tv-capture-volume.md).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getChartPreferencesFromStorage } from "../hooks/useChartPreferences.ts";
import { setMemoryTraderPrefs } from "../hooks/useTraderPreferences.ts";
import { IndicatorsDialog } from "../pages/chart/IndicatorsDialog.tsx";
import { ObjectTreePage } from "../pages/chart/ObjectTreePage.tsx";
import { ChartIndicatorRow } from "../pages/trading/ChartIndicatorControls.tsx";
import { VolumeIndicatorSettings } from "../pages/trading/VolumeIndicatorSettings.tsx";

afterEach(() => {
  localStorage.removeItem("trader_prefs");
  localStorage.removeItem("opencharts_indicator_favorites");
  setMemoryTraderPrefs(null);
});

function renderDialog(props?: { volumeActive?: boolean; sessionBreaksActive?: boolean }) {
  const onToggleVolume = vi.fn();
  const onToggleSessionBreaks = vi.fn();
  const onSelectProfile = vi.fn();
  const view = render(
    <IndicatorsDialog
      open
      volumeActive={props?.volumeActive ?? false}
      onToggleVolume={onToggleVolume}
      sessionBreaksActive={props?.sessionBreaksActive ?? false}
      onToggleSessionBreaks={onToggleSessionBreaks}
      onSelectProfile={onSelectProfile}
      onClose={() => {}}
    />,
  );
  return { ...view, onToggleVolume, onToggleSessionBreaks, onSelectProfile };
}

describe("Volume in the Indicators section (A-031)", () => {
  it("lists Volume and Session Breaks with eye/gear/trash semantics, and nothing else", () => {
    const { onToggleVolume, onToggleSessionBreaks } = renderDialog({ volumeActive: true });
    // The row button's accessible name is "Volume" + its TV subtitle.
    expect(screen.getByRole("button", { name: "Volume Volume · Ticks" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Session Breaks" })).toHaveAttribute("aria-pressed", "false");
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
    fireEvent.click(screen.getByRole("button", { name: "Volume Volume · Ticks" }));
    expect(onToggleVolume).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Session Breaks" }));
    expect(onToggleSessionBreaks).toHaveBeenCalledTimes(1);
  });

  it("favorites Volume like any other indicator, and search finds it", () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Add Volume to favorites" }));
    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));
    expect(screen.getByRole("button", { name: "Volume Volume · Ticks" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Session Breaks" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Indicators" }));
    fireEvent.change(screen.getByLabelText("Search indicators"), { target: { value: "vol" } });
    expect(screen.getByRole("button", { name: "Volume Volume · Ticks" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Session Breaks" })).toBeNull();
  });
});

describe("Volume legend row More options (A-031)", () => {
  it("shows the … menu and routes Hide / Settings… / Remove", () => {
    const actions = { onToggle: vi.fn(), onSettings: vi.fn(), onRemove: vi.fn() };
    render(<ChartIndicatorRow label="Vol" showMore {...actions} />);
    fireEvent.click(screen.getByRole("button", { name: "More options for Vol" }));
    fireEvent.click(screen.getByRole("button", { name: "Settings…" }));
    expect(actions.onSettings).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "More options for Vol" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(actions.onRemove).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "More options for Vol" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(actions.onToggle).toHaveBeenCalledTimes(1);
  });

  it("has no … button without showMore", () => {
    render(<ChartIndicatorRow label="Session breaks" onToggle={vi.fn()} onSettings={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /More options/ })).toBeNull();
  });
});

describe("Volume settings dialog (A-031)", () => {
  function renderVolumeDialog() {
    const onClose = vi.fn();
    // The dialog only opens while Volume is on, so the prefs match that.
    localStorage.setItem("trader_prefs", JSON.stringify({ showVolume: "true" }));
    const view = render(<VolumeIndicatorSettings open onClose={onClose} />);
    return { ...view, onClose };
  }

  it("has exactly the 3 TV tabs and opens on Style", () => {
    renderVolumeDialog();
    expect(screen.getByRole("tab", { name: "Inputs" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tab", { name: "Style" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Visibility" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByText("Vol · Ticks")).toBeInTheDocument();
  });

  it("shows TV's defaults on the Style tab", () => {
    renderVolumeDialog();
    const colors = screen.getAllByLabelText("Color");
    expect(colors).toHaveLength(3);
    expect((colors[0] as HTMLInputElement).value).toBe("#6fc7b4");
    expect((colors[1] as HTMLInputElement).value).toBe("#f2a3ae");
    expect((colors[2] as HTMLInputElement).value).toBe("#6a93f0");
    const opacities = screen.getAllByLabelText("Opacity");
    expect(opacities).toHaveLength(3);
    expect((opacities[0] as HTMLInputElement).value).toBe("0.5");
    expect((opacities[1] as HTMLInputElement).value).toBe("0.5");
    expect((opacities[2] as HTMLInputElement).value).toBe("1");
    const plotStyles = screen.getAllByLabelText("Plot style");
    expect(plotStyles).toHaveLength(2);
    expect((plotStyles[0] as HTMLSelectElement).value).toBe("Columns");
    expect((plotStyles[1] as HTMLSelectElement).value).toBe("Line");
    expect((screen.getByLabelText("Precision") as HTMLSelectElement).value).toBe("Default");
    expect((screen.getByLabelText("Pane height (%)") as HTMLInputElement).value).toBe("16");
    expect(screen.getByLabelText("Labels on price scale")).toBeChecked();
    // "Values in status line" mirrors the existing showLegendVolume pref,
    // whose codebase default is off (and the owner's saved preset is off
    // too) — deliberately not TV's on-default, so the saved value wins.
    expect(screen.getByLabelText("Values in status line")).not.toBeChecked();
    expect(screen.getByLabelText("Inputs in status line")).toBeChecked();
  });

  it("shows TV's defaults on the Inputs tab, MA off", () => {
    renderVolumeDialog();
    fireEvent.click(screen.getByRole("tab", { name: "Inputs" }));
    expect((screen.getByLabelText("MA Length") as HTMLInputElement).value).toBe("20");
    expect(screen.getByLabelText("Color based on previous close")).not.toBeChecked();
  });

  it("keeps the MA controls greyed out until the MA is turned on", () => {
    renderVolumeDialog();
    const maColor = () => screen.getAllByLabelText("Color")[2]!;
    expect(maColor().closest("div.pointer-events-none")).not.toBeNull();
    fireEvent.click(screen.getByLabelText("Volume MA"));
    // Re-query after the toggle: the re-render replaces the DOM nodes.
    expect(maColor().closest("div.pointer-events-none")).toBeNull();
  });

  it("shows every Visibility row checked by default", () => {
    renderVolumeDialog();
    fireEvent.click(screen.getByRole("tab", { name: "Visibility" }));
    expect(screen.getByLabelText("Ticks")).toBeChecked();
    expect(screen.getByLabelText("Seconds")).toBeChecked();
    expect(screen.getByLabelText("Minutes")).toBeChecked();
    expect(screen.getByLabelText("Hours")).toBeChecked();
    expect(screen.getByLabelText("Days")).toBeChecked();
    expect(screen.getByLabelText("Weeks")).toBeChecked();
    expect(screen.getByLabelText("Months")).toBeChecked();
    expect(screen.getByLabelText("Ranges")).toBeChecked();
    expect((screen.getByLabelText("Minutes from") as HTMLInputElement).value).toBe("1");
    expect((screen.getByLabelText("Hours to") as HTMLInputElement).value).toBe("24");
  });

  it("saves the edited values to the server-synced prefs on Ok", () => {
    const { onClose } = renderVolumeDialog();
    fireEvent.click(screen.getByRole("tab", { name: "Inputs" }));
    fireEvent.change(screen.getByLabelText("MA Length"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(getChartPreferencesFromStorage().volumeMaLength).toBe("30");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves the saved prefs alone on Cancel", () => {
    renderVolumeDialog();
    fireEvent.click(screen.getByRole("tab", { name: "Inputs" }));
    fireEvent.change(screen.getByLabelText("MA Length"), { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(getChartPreferencesFromStorage().volumeMaLength).toBe("20");
  });
});

describe("Volume in the Object Tree (A-031)", () => {
  it("lists it as 'Vol · Ticks' with a working Remove", () => {
    const onRemoveVolume = vi.fn();
    render(
      <ObjectTreePage
        symbol="FX:EURUSD"
        intervalLabel="1h"
        showVolume
        onRemoveVolume={onRemoveVolume}
        indicators={[]}
        onRemoveIndicator={vi.fn()}
        drawings={[]}
        onUpdateDrawing={vi.fn()}
        onRemoveDrawing={vi.fn()}
        onSelectDrawing={vi.fn()}
        bar={null}
        intraday
        subDaily
      />,
    );
    expect(screen.getByText("Vol · Ticks")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Remove"));
    expect(onRemoveVolume).toHaveBeenCalledTimes(1);
  });

  it("hides the row when Volume is off", () => {
    render(
      <ObjectTreePage
        symbol="FX:EURUSD"
        intervalLabel="1h"
        showVolume={false}
        indicators={[]}
        onRemoveIndicator={vi.fn()}
        drawings={[]}
        onUpdateDrawing={vi.fn()}
        onRemoveDrawing={vi.fn()}
        onSelectDrawing={vi.fn()}
        bar={null}
        intraday
        subDaily
      />,
    );
    expect(screen.queryByText("Vol · Ticks")).toBeNull();
  });
});
