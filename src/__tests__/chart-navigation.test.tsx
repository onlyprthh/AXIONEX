import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChartControlsBar } from "../pages/chart/ChartControlsBar.tsx";
import { ChartWorkspaceBar } from "../pages/chart/ChartWorkspaceBar.tsx";
import { DATE_RANGES, usePinnedIntervals } from "../pages/chart/shared.ts";
import { TopToolbar } from "../pages/chart/TopToolbar.tsx";

vi.mock("../pages/trading/ChartTemplatesMenu.tsx", () => ({ ChartTemplatesMenu: () => null }));

describe("chart navigation", () => {
  it("offers all range shortcuts from the top toolbar", () => {
    const onRange = vi.fn();
    const onTogglePinnedInterval = vi.fn();
    const noop = () => {};
    render(
      <TopToolbar
        symbol="BTCUSD"
        timeframe="1d"
        onTimeframe={noop}
        pinnedIntervals={["5m"]}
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
    const rangeButton = screen.getByRole("button", { name: "Chart range" });
    for (const range of DATE_RANGES) {
      fireEvent.click(rangeButton);
      fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: range.title }));
      expect(onRange).toHaveBeenLastCalledWith(range);
      expect(screen.queryByRole("menu")).toBeNull();
    }
    fireEvent.click(screen.getByRole("button", { name: "1 day" }));
    fireEvent.click(screen.getByRole("button", { name: "Unpin 5 minutes" }));
    expect(onTogglePinnedInterval).toHaveBeenLastCalledWith("5m");
    fireEvent.click(screen.getByRole("button", { name: "Pin 30 minutes" }));
    expect(onTogglePinnedInterval).toHaveBeenLastCalledWith("30m");
  });

  it("remembers pinned intervals and wires the chart workspace controls", () => {
    const storageKey = "opencharts_pinned_intervals";
    try {
      const initial = renderHook(usePinnedIntervals);
      act(() => initial.result.current.toggle("30m"));
      initial.unmount();
      const restored = renderHook(usePinnedIntervals);
      const onTimeframe = vi.fn();
      const onNavigate = vi.fn();
      render(
        <ChartWorkspaceBar
          timeframe="5m"
          pinned={restored.result.current.intervals}
          canNavigate
          onTimeframe={onTimeframe}
          onNavigate={onNavigate}
        />,
      );
      expect(screen.getByRole("button", { name: "5 minutes" })).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(screen.getByRole("button", { name: "30 minutes" }));
      expect(onTimeframe).toHaveBeenCalledWith("30m");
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
    render(<ChartControlsBar onGoTo={onGoTo} />);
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
