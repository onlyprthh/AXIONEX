import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { ChartControlsBar } from "../pages/chart/ChartControlsBar.tsx";
import { FavoriteDrawingToolbar, LeftToolbar } from "../pages/chart/LeftToolbar.tsx";
import { dismissNotAvailable } from "../pages/chart/notAvailable.ts";
import { DATE_RANGES, useFavorites, usePinnedIntervals, useCustomIntervals } from "../pages/chart/shared.ts";
import { getChartPreferencesFromStorage, updateChartPreferences } from "../hooks/useChartPreferences.ts";
import { TopToolbar } from "../pages/chart/TopToolbar.tsx";

vi.mock("../pages/trading/ChartTemplatesMenu.tsx", () => ({ ChartTemplatesMenu: () => null }));

// These tests render the full top toolbar in jsdom: the slowest one takes
// ~4.4s even standalone on this VM, so Vitest's default 5s timeout leaves
// no headroom and the test flakes under full-suite worker contention
// (failed 2 → 1 → 0 across three identical runs). 15s is headroom for the
// render, not a slower test — nothing here waits on a real timer.
vi.setConfig({ testTimeout: 15000 });

describe("chart navigation", () => {
  it("shows starred intervals in the top toolbar (no Range button, as on TradingView)", async () => {
    const onTimeframe = vi.fn();
    const onTogglePinnedInterval = vi.fn();
    const noop = () => {};
    await act(async () => {
      render(
        <TopToolbar
          symbol="BTCUSD"
          timeframe="15m"
          onTimeframe={onTimeframe}
          pinnedIntervals={["15m", "5m", "3m"]}
          onTogglePinnedInterval={onTogglePinnedInterval}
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
          onDownloadChartData={noop}
          tradeOpen={false}
          onToggleTrade={noop}
        />,
      );
    });
    const toolbar = within(screen.getByRole("toolbar", { name: "Chart toolbar" }));
    const pinned = within(toolbar.getByRole("group", { name: "Starred intervals" }));
    expect(pinned.getAllByRole("button").map((button) => button.textContent)).toEqual(["3m", "5m", "15m"]);
    expect(pinned.getByRole("button", { name: "15 minutes" })).toHaveAttribute("aria-pressed", "true");
    // Real TradingView intervals are 14px; the active pill is the accent
    // token (not a white pill). Pastel redesign (4 Dec 2026) moved the
    // active pill from hardcoded #303030/#B8B8B8 to the token colours.
    const active = pinned.getByRole("button", { name: "15 minutes" });
    expect(active.className).toContain("text-[14px]");
    expect(active.className).toContain("bg-[var(--accent-primary)]");
    expect(active.className).toContain("text-[var(--text-on-accent)]");
    fireEvent.click(pinned.getByRole("button", { name: "3 minutes" }));
    expect(onTimeframe).toHaveBeenCalledWith("3m");
    // Real TradingView has no Range button in the top toolbar.
    expect(toolbar.queryByRole("button", { name: "Chart range" })).toBeNull();
    fireEvent.click(toolbar.getByRole("button", { name: "Chart interval" }));
    const intervals = within(screen.getByRole("menu"));
    for (const section of ["Ticks", "Seconds", "Minutes", "Hours", "Days", "Ranges"]) {
      expect(intervals.getByRole("button", { name: section })).toBeVisible();
    }
    // "Change interval…" sits at the top of the menu, as on TradingView.
    expect(intervals.getAllByRole("button").at(0)).toHaveTextContent("Change interval");
    // Ticks, Seconds and Ranges are listed but collapsed; their rows explain
    // the engine does not serve them instead of switching to a broken interval.
    fireEvent.click(intervals.getByRole("button", { name: "Ticks" }));
    fireEvent.click(intervals.getByRole("button", { name: "1 tick" }));
    dismissNotAvailable();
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

  it("shows undo/redo in the top row in hosted mode, disabled when the stacks are empty", async () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const noop = () => {};
    const props: ComponentProps<typeof TopToolbar> = {
      symbol: "FX:EURUSD",
      timeframe: "15m",
      onTimeframe: noop,
      pinnedIntervals: ["15m"],
      onTogglePinnedInterval: noop,
      onOpenSymbolSearch: noop,
      onOpenIndicators: noop,
      activeIndicators: [],
      onSetIndicators: noop,
      activePlugins: [],
      onTogglePlugin: noop,
      onSetPlugins: noop,
      onAddAlert: noop,
      replayOn: false,
      onToggleReplay: noop,
      onUndo,
      onRedo,
      onOpenSettings: noop,
      onFullscreen: noop,
      onSnapshot: noop,
      onDownloadChartData: noop,
      tradeOpen: false,
      onToggleTrade: noop,
    };
    let rendered: ReturnType<typeof render>;
    await act(async () => {
      rendered = render(<TopToolbar hosted canUndo={false} canRedo={false} {...props} />);
    });
    const toolbar = within(screen.getByRole("toolbar", { name: "Chart toolbar" }));
    // In the row itself — not hidden in the "..." menu — next to Alert/Replay.
    const undoBtn = toolbar.getByRole("button", { name: "Undo (Ctrl + Z)" });
    const redoBtn = toolbar.getByRole("button", { name: "Redo (Ctrl + Shift + Z / Ctrl + Y)" });
    expect(undoBtn).toBeDisabled();
    expect(redoBtn).toBeDisabled();
    // The "..." menu keeps its items too, in sync (same disabled state).
    fireEvent.click(toolbar.getByRole("button", { name: "Chart actions" }));
    const menu = within(screen.getByRole("menu"));
    expect(menu.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(menu.getByRole("button", { name: "Redo" })).toBeDisabled();
    fireEvent.click(undoBtn);
    expect(onUndo).not.toHaveBeenCalled();
    await act(async () => {
      rendered.rerender(<TopToolbar hosted canUndo canRedo {...props} />);
    });
    expect(toolbar.getByRole("button", { name: "Undo (Ctrl + Z)" })).toBeEnabled();
    expect(toolbar.getByRole("button", { name: "Redo (Ctrl + Shift + Z / Ctrl + Y)" })).toBeEnabled();
    fireEvent.click(toolbar.getByRole("button", { name: "Undo (Ctrl + Z)" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    fireEvent.click(toolbar.getByRole("button", { name: "Redo (Ctrl + Shift + Z / Ctrl + Y)" }));
    expect(onRedo).toHaveBeenCalledTimes(1);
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
          <FavoriteDrawingToolbar {...sharedProps} onMoveFavorite={noop} />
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
      render(<ChartControlsBar onGoTo={vi.fn()} canNavigate onNavigate={onNavigate} navigationButtons="Always visible" paneButtons="Always visible" />);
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

  it("shows date ranges in the footer and wires them (layout-brain)", () => {
    // Reversal (4 Dec 2026, layout-brain): the old test asserted the
    // ranges were ABSENT from the footer — but the range machinery
    // (DATE_RANGES + onRange) was already built and plumbed and shown
    // nowhere. TradingView puts the ranges in the chart footer next to
    // "Go to date", so that is where they surface now.
    const onRange = vi.fn();
    const onGoTo = vi.fn();
    const rendered = render(
      <ChartControlsBar
        onGoTo={onGoTo}
        canNavigate={false}
        onNavigate={vi.fn()}
        navigationButtons="Always visible"
        paneButtons="Always visible"
        onRange={onRange}
        timeframe="15m"
      />,
    );
    for (const range of DATE_RANGES) {
      expect(screen.getByRole("button", { name: range.label })).toBeVisible();
    }
    expect(screen.queryByRole("link", { name: /TradingView Lightweight Charts/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "5D" }));
    expect(onRange).toHaveBeenCalledWith(DATE_RANGES[1]);
    // The range stays pressed once the interval it switched to lands…
    rendered.rerender(
      <ChartControlsBar
        onGoTo={onGoTo}
        canNavigate={false}
        onNavigate={vi.fn()}
        navigationButtons="Always visible"
        paneButtons="Always visible"
        onRange={onRange}
        timeframe="5m"
      />,
    );
    expect(screen.getByRole("button", { name: "5D" })).toHaveAttribute("aria-pressed", "true");
    // …and clears when an interval pill elsewhere takes over.
    rendered.rerender(
      <ChartControlsBar
        onGoTo={onGoTo}
        canNavigate={false}
        onNavigate={vi.fn()}
        navigationButtons="Always visible"
        paneButtons="Always visible"
        onRange={onRange}
        timeframe="15m"
      />,
    );
    expect(screen.getByRole("button", { name: "5D" })).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByRole("button", { name: "Go to date" }));
    const menu = within(screen.getByRole("menu"));
    fireEvent.change(menu.getByLabelText("Go to date"), { target: { value: "2026-10-22" } });
    fireEvent.click(menu.getByRole("button", { name: "Go to" }));
    expect(onGoTo).toHaveBeenCalledWith(new Date(2026, 9, 22).getTime() / 1000);
  });

  it("shows the live price in the header next to the symbol (layout-brain)", async () => {
    const noop = () => {};
    await act(async () => {
      render(
        <TopToolbar
          symbol="FX:EURUSD"
          timeframe="15m"
          onTimeframe={noop}
          pinnedIntervals={["15m"]}
          onTogglePinnedInterval={noop}
          lastPrice={1.08085}
          changePct={-0.08}
          digits={5}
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
          onDownloadChartData={noop}
          tradeOpen={false}
          onToggleTrade={noop}
        />,
      );
    });
    const toolbar = within(screen.getByRole("toolbar", { name: "Chart toolbar" }));
    const price = toolbar.getByLabelText("Last price");
    expect(price).toHaveTextContent("1.08085");
    expect(price).toHaveTextContent("−0.08%");
  });

  it("shows no price block while there is no quote (layout-brain)", async () => {
    const noop = () => {};
    await act(async () => {
      render(
        <TopToolbar
          symbol="FX:EURUSD"
          timeframe="15m"
          onTimeframe={noop}
          pinnedIntervals={["15m"]}
          onTogglePinnedInterval={noop}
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
          onDownloadChartData={noop}
          tradeOpen={false}
          onToggleTrade={noop}
        />,
      );
    });
    expect(screen.queryByLabelText("Last price")).toBeNull();
  });
});


describe("synchronized interval controls", () => {
  it("hydrates both mounted controls on preference updates and preserves an explicit empty pin list", () => {
    const original = getChartPreferencesFromStorage();
    const pinned = renderHook(usePinnedIntervals);
    const custom = renderHook(useCustomIntervals);
    try {
      act(() => updateChartPreferences({ pinnedIntervals: [], customIntervals: ["30m"] }));
      expect(pinned.result.current.intervals).toEqual([]);
      expect(custom.result.current[0]).toEqual(["30m"]);
      act(() => pinned.result.current.toggle("1h"));
      expect(getChartPreferencesFromStorage().pinnedIntervals).toEqual(["1h"]);
      act(() => custom.result.current[1]([]));
      expect(getChartPreferencesFromStorage().customIntervals).toEqual([]);
    } finally {
      act(() => updateChartPreferences({ pinnedIntervals: original.pinnedIntervals, customIntervals: original.customIntervals }));
      pinned.unmount(); custom.unmount();
    }
  });
});
