import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChartControlsBar } from "../pages/chart/ChartControlsBar.tsx";
import { FavoriteDrawingToolbar, LeftToolbar } from "../pages/chart/LeftToolbar.tsx";
import { DATE_RANGES, useFavorites, usePinnedIntervals } from "../pages/chart/shared.ts";
import { TopToolbar } from "../pages/chart/TopToolbar.tsx";

vi.mock("../pages/trading/ChartTemplatesMenu.tsx", () => ({ ChartTemplatesMenu: () => null }));

describe("chart navigation", () => {
  it("shows starred intervals and range shortcuts in the top toolbar", () => {
    const onRange = vi.fn();
    const onTimeframe = vi.fn();
    const onTogglePinnedInterval = vi.fn();
    const noop = () => {};
    render(
      <TopToolbar
        symbol="BTCUSD"
        timeframe="15m"
        onTimeframe={onTimeframe}
        pinnedIntervals={["15m", "5m", "3m"]}
        onTogglePinnedInterval={onTogglePinnedInterval}
        onRange={onRange}
        onOpenSymbolSearch={noop}
        onOpenIndicators={noop}
        activeIndicators={[]}
        onSetIndicators={noop}
        activePlugins={[]}
        onTogglePlugin={noop}
        onSetPlugins={noop}
        onAddAlert={noop}
        replayOn={false}
        onToggleReplay={noop}
        onUndo={noop}
        onRedo={noop}
        onOpenSettings={noop}
        onFullscreen={noop}
        onSnapshot={noop}
        tradeOpen={false}
        onToggleTrade={noop}
      />,
    );
    const toolbar = within(screen.getByRole("toolbar", { name: "Chart toolbar" }));
    const pinned = within(toolbar.getByRole("group", { name: "Starred intervals" }));
    expect(pinned.getAllByRole("button").map((button) => button.textContent)).toEqual(["3m", "5m", "15m"]);
    expect(pinned.getByRole("button", { name: "15 minutes" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pinned.getByRole("button", { name: "3 minutes" }));
    expect(onTimeframe).toHaveBeenCalledWith("3m");
    const rangeButton = screen.getByRole("button", { name: "Chart range" });
    for (const range of DATE_RANGES) {
      fireEvent.click(rangeButton);
      fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: range.title }));
      expect(onRange).toHaveBeenLastCalledWith(range);
      expect(screen.queryByRole("menu")).toBeNull();
    }
    fireEvent.click(toolbar.getByRole("button", { name: "Chart interval" }));
    const intervals = within(screen.getByRole("menu"));
    for (const section of ["Minutes", "Hours", "Days"]) {
      expect(intervals.getByRole("button", { name: section })).toBeVisible();
    }
    for (const section of ["Ticks", "Seconds", "Ranges"]) {
      expect(intervals.queryByRole("button", { name: section })).toBeNull();
    }
    expect(intervals.getAllByRole("button").at(-1)).toHaveTextContent("Add custom interval");
    fireEvent.click(intervals.getByRole("button", { name: "Unstar 5 minutes" }));
    expect(onTogglePinnedInterval).toHaveBeenLastCalledWith("5m");
    fireEvent.click(intervals.getByRole("button", { name: "Star 30 minutes" }));
    expect(onTogglePinnedInterval).toHaveBeenLastCalledWith("30m");
    fireEvent.click(toolbar.getByRole("button", { name: "Chart style" }));
    const styles = within(screen.getByRole("menu"));
    fireEvent.click(styles.getByRole("button", { name: "Star Line" }));
    expect(within(toolbar.getByRole("group", { name: "Starred chart styles" })).getByRole("button", { name: "Line" }))
      .toBeVisible();
    fireEvent.click(styles.getByRole("button", { name: "Unstar Line" }));
    expect(toolbar.queryByRole("group", { name: "Starred chart styles" })).toBeNull();
  });

  it("shows only starred drawing tools on the chart and remembers them", () => {
    const storageKey = "opencharts_favorite_drawing_tools";
    const pick = vi.fn();
    const noop = () => {};
    function DrawingTools() {
      const { favorites, toggle } = useFavorites(storageKey);
      const sharedProps = {
        favorites,
        drawingTool: "none" as const,
        cursorMode: "cross" as const,
        onDrawingTool: pick,
        onCursorMode: noop,
      };
      return (
        <>
          <LeftToolbar
            {...sharedProps}
            onToggleFavorite={toggle}
            magnetMode="none"
            onMagnetMode={noop}
            stayInDrawingMode={false}
            onToggleStayInDrawingMode={noop}
            drawings={[]}
            onUpdateDrawing={noop}
            onClearDrawings={noop}
            indicatorCount={0}
            onClearIndicators={noop}
            positionsShown
            onTogglePositions={noop}
            onZoomIn={noop}
          />
          <FavoriteDrawingToolbar {...sharedProps} />
        </>
      );
    }

    try {
      const view = render(<DrawingTools />);
      expect(screen.queryByRole("toolbar", { name: "Starred drawing tools" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Trend line tools" }));
      fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: "Star Extended line" }));
      expect(pick).not.toHaveBeenCalled();
      const favorites = within(screen.getByRole("toolbar", { name: "Starred drawing tools" }));
      expect(favorites.queryByRole("button", { name: "Trend line" })).toBeNull();
      fireEvent.click(favorites.getByRole("button", { name: "Extended line" }));
      expect(pick).toHaveBeenCalledWith("extended");
      view.unmount();

      render(<DrawingTools />);
      expect(within(screen.getByRole("toolbar", { name: "Starred drawing tools" })).getByRole("button", { name: "Extended line" })).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Trend line tools" }));
      fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: "Unstar Extended line" }));
      expect(screen.queryByRole("toolbar", { name: "Starred drawing tools" })).toBeNull();
    } finally {
      localStorage.removeItem(storageKey);
    }
  });

  it("remembers pinned intervals and wires the chart footer controls", () => {
    const storageKey = "opencharts_pinned_intervals";
    try {
      const initial = renderHook(usePinnedIntervals);
      act(() => initial.result.current.toggle("30m"));
      initial.unmount();
      const restored = renderHook(usePinnedIntervals);
      expect(restored.result.current.intervals).toContain("30m");
      const onNavigate = vi.fn();
      render(<ChartControlsBar onGoTo={vi.fn()} canNavigate onNavigate={onNavigate} />);
      expect(screen.queryByRole("group", { name: "Starred intervals" })).toBeNull();
      for (const [label, action] of [
        ["Pan chart left", "panLeft"],
        ["Pan chart right", "panRight"],
        ["Zoom chart out", "zoomOut"],
        ["Zoom chart in", "zoomIn"],
        ["Reset chart view", "reset"],
      ]) {
        fireEvent.click(screen.getByRole("button", { name: label }));
        expect(onNavigate).toHaveBeenLastCalledWith(action);
      }
    } finally {
      localStorage.removeItem(storageKey);
    }
  });

  it("keeps Go to date in the footer", () => {
    const onGoTo = vi.fn();
    render(<ChartControlsBar onGoTo={onGoTo} canNavigate={false} onNavigate={vi.fn()} />);
    for (const range of DATE_RANGES) {
      expect(screen.queryByRole("button", { name: range.label })).toBeNull();
    }
    expect(screen.queryByRole("link", { name: /TradingView Lightweight Charts/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Go to date" }));
    const menu = within(screen.getByRole("menu"));
    fireEvent.change(menu.getByLabelText("Go to date"), { target: { value: "2026-10-22" } });
    fireEvent.click(menu.getByRole("button", { name: "Go to" }));
    expect(onGoTo).toHaveBeenCalledWith(new Date(2026, 9, 22).getTime() / 1000);
  });
});
