import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHART_PREFS, getChartPreferencesFromStorage, useChartPreferences } from "../hooks/useChartPreferences.ts";
import { setMemoryTraderPrefs } from "../hooks/useTraderPreferences.ts";
import { ChartSettingsDialog } from "../pages/trading/ChartSettingsDialog.tsx";
import { DrawingSettingsDialog, MultiDrawingSettingsDialog } from "../pages/trading/DrawingToolsOverlay.tsx";
import type { DrawingLine } from "../pages/trading/constants.ts";

// A-046: both settings windows are small, and clicking on the chart closes
// them (the same as Cancel). These tests render the full chart-settings
// dialog in jsdom; the first render also pays the cold module-import cost,
// which runs long under full-suite worker contention on this VM, so the
// timeout is headroom for the render, not a slower test — nothing here
// waits on a real timer.
vi.setConfig({ testTimeout: 60000 });

afterEach(() => {
  localStorage.removeItem("trader_prefs");
  localStorage.removeItem("opencharts_chart_templates");
  localStorage.removeItem("opencharts_chart_settings_preset");
  setMemoryTraderPrefs(null);
});

function PreviewProbe({ field }: { field: keyof typeof DEFAULT_CHART_PREFS }) {
  return <output aria-label={`Preview ${field}`}>{String(useChartPreferences()[field])}</output>;
}
const preview = (field: keyof typeof DEFAULT_CHART_PREFS) => screen.getByLabelText(`Preview ${field}`);

const trendline: DrawingLine = {
  id: "t1",
  type: "trendline",
  time: 1000,
  price: 100,
  time2: 2000,
  price2: 101,
  color: "#2962ff",
};

describe("A-046 chart settings window", () => {
  it("renders a small bounded window with no live-preview note and all 8 sections", () => {
    const noop = () => {};
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={noop} onOpenNewsConfig={noop} />);
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    // Small: capped at 760px wide / 840px tall and sized to its content
    // (no fixed 870x670 frame with a giant empty area below short sections).
    // The 840px cap is the F7 fix: the old 600px cap cut the Status line
    // and Canvas sections below the fold at 1080p.
    expect(dialog).toHaveClass("w-[min(760px,calc(100vw-32px))]");
    expect(dialog).toHaveClass("max-h-[min(840px,calc(100dvh-48px))]");
    expect(dialog.className).not.toContain("h-[min(670px");
    expect(screen.queryByText("Live preview · Apply to save")).toBeNull();
    for (const section of ["Symbol", "Status line", "Scales and lines", "Canvas", "Trading", "Alerts", "Events", "Session breaks"]) {
      expect(screen.getByRole("button", { name: section })).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "Template" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("clicking on the chart closes it and discards the draft, like Cancel", () => {
    const onClose = vi.fn();
    render(
      <>
        <div data-testid="chart">chart</div>
        <PreviewProbe field="showWicks" />
        <ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={onClose} onOpenNewsConfig={() => {}} />
      </>,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Wick" }));
    expect(preview("showWicks")).toHaveTextContent("false");
    fireEvent.pointerDown(screen.getByTestId("chart"));
    expect(onClose).toHaveBeenCalledTimes(1);
    // Cancel semantics: the live preview is reverted, nothing persisted.
    expect(preview("showWicks")).toHaveTextContent("true");
    expect(getChartPreferencesFromStorage().showWicks).toBe(true);
  });

  it("clicking inside the dialog does not close it", () => {
    const onClose = vi.fn();
    render(
      <>
        <div data-testid="chart">chart</div>
        <ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={onClose} onOpenNewsConfig={() => {}} />
      </>,
    );
    fireEvent.pointerDown(screen.getByRole("dialog", { name: "Settings" }));
    fireEvent.pointerDown(screen.getByRole("checkbox", { name: "Wick" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a click inside an open popup does not close it, but the next chart click does", () => {
    const onClose = vi.fn();
    render(
      <>
        <div data-testid="chart">chart</div>
        <ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={onClose} onOpenNewsConfig={() => {}} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Template" }));
    const popup = document.querySelector("[data-tv-popup]");
    expect(popup).not.toBeNull();
    fireEvent.pointerDown(popup!);
    expect(onClose).not.toHaveBeenCalled();
    // The click belongs to the popup first: the chart click only dismisses
    // the popup. Close it, then the chart click closes the dialog.
    fireEvent.click(screen.getByRole("button", { name: "Template" }));
    expect(document.querySelector("[data-tv-popup]")).toBeNull();
    fireEvent.pointerDown(screen.getByTestId("chart"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Apply still saves after the change", () => {
    const onClose = vi.fn();
    render(<ChartSettingsDialog open prefs={DEFAULT_CHART_PREFS} isDark activePlugins={[]} hasAccount={false} onClose={onClose} onOpenNewsConfig={() => {}} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Wick" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(getChartPreferencesFromStorage().showWicks).toBe(false);
  });
});

describe("A-046 drawing settings window", () => {
  function renderDialog(drawing: DrawingLine = trendline) {
    const onUpdate = vi.fn();
    const onRemove = vi.fn();
    const onClose = vi.fn();
    const onPreview = vi.fn();
    render(
      <>
        <div data-testid="chart">chart</div>
        <DrawingSettingsDialog
          drawing={drawing}
          currentTf="15m"
          onUpdate={onUpdate}
          onRemove={onRemove}
          onClose={onClose}
          onPreview={onPreview}
        />
      </>,
    );
    return { onUpdate, onRemove, onClose, onPreview };
  }

  it("renders a small bounded window", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog", { name: "Trendline settings" });
    expect(dialog).toHaveClass("w-[460px]");
    expect(dialog).toHaveClass("p-3");
    expect(screen.getByRole("tab", { name: "Style" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Text" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ok" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("clicking on the chart closes it and reverts the preview, like Cancel", () => {
    const { onClose, onPreview, onUpdate } = renderDialog();
    fireEvent.pointerDown(screen.getByTestId("chart"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPreview).toHaveBeenCalledWith(null);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("clicking inside the dialog does not close it", () => {
    const { onClose } = renderDialog();
    fireEvent.pointerDown(screen.getByRole("dialog", { name: "Trendline settings" }));
    fireEvent.pointerDown(screen.getByRole("tab", { name: "Text" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Ok still saves after the change", async () => {
    const { onUpdate, onClose } = renderDialog();
    fireEvent.click(screen.getByRole("tab", { name: "Text" }));
    fireEvent.change(screen.getByPlaceholderText("Add text"), { target: { value: "QM" } });
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ text: "QM" });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("A-046 multi-select settings window", () => {
  it("clicking on the chart closes it; clicking inside does not", () => {
    const onClose = vi.fn();
    const onPreview = vi.fn();
    const drawings: DrawingLine[] = [
      { ...trendline, id: "s0", time: 60_000, time2: 120_000 },
      { ...trendline, id: "s1", time: 120_000, time2: 180_000 },
    ];
    render(
      <>
        <div data-testid="chart">chart</div>
        <MultiDrawingSettingsDialog
          drawings={drawings}
          currentTf="1h"
          barIndexOf={(t: number) => t / 60_000}
          barTimeAt={(i: number) => i * 60_000}
          onUpdateMany={vi.fn()}
          onClose={onClose}
          onPreview={onPreview}
        />
      </>,
    );
    const dialog = screen.getByRole("dialog", { name: "Selected drawings settings" });
    expect(dialog).toHaveClass("w-[460px]");
    fireEvent.pointerDown(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByTestId("chart"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPreview).toHaveBeenCalledWith(null);
  });
});
