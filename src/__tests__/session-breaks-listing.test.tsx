import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ObjectTreePage } from "../pages/chart/ObjectTreePage.tsx";
import { ChartIndicatorRow } from "../pages/trading/ChartIndicatorControls.tsx";

/**
 * Session breaks is a LISTED indicator, not a hidden wiring: it appears in
 * the chart legend (ChartIndicatorRow with eye / settings / remove, like
 * Vol and every other indicator) and in the Object Tree's indicator list,
 * and removing it turns the breaks off.
 */
describe("Session breaks as a listed indicator", () => {
  it("routes the legend row's Hide / Show / settings / Remove actions", () => {
    const actions = { onToggle: vi.fn(), onSettings: vi.fn(), onRemove: vi.fn() };
    const row = render(<ChartIndicatorRow label="Session breaks" {...actions} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide Session breaks" }));
    expect(actions.onToggle).toHaveBeenCalledTimes(1);
    row.rerender(<ChartIndicatorRow label="Session breaks" hidden {...actions} />);
    fireEvent.click(screen.getByRole("button", { name: "Show Session breaks" }));
    expect(actions.onToggle).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Session breaks settings" }));
    expect(actions.onSettings).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove Session breaks" }));
    expect(actions.onRemove).toHaveBeenCalledTimes(1);
    row.unmount();
  });

  it("appears in the Object Tree while it is on the chart, with a working Remove", () => {
    const onRemoveSessionBreaks = vi.fn();
    const view = render(
      <ObjectTreePage
        symbol="FX:GBPUSD"
        intervalLabel="1h"
        showVolume={false}
        indicators={[]}
        onRemoveIndicator={vi.fn()}
        showSessionBreaks
        onRemoveSessionBreaks={onRemoveSessionBreaks}
        drawings={[]}
        onUpdateDrawing={vi.fn()}
        onRemoveDrawing={vi.fn()}
        onSelectDrawing={vi.fn()}
        bar={null}
        intraday
        subDaily
      />,
    );
    expect(screen.getByText("Session breaks")).toBeTruthy();
    fireEvent.click(screen.getByTitle("Remove"));
    expect(onRemoveSessionBreaks).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("disappears from the Object Tree once it is off the chart", () => {
    const view = render(
      <ObjectTreePage
        symbol="FX:GBPUSD"
        intervalLabel="1h"
        showVolume={false}
        indicators={[]}
        onRemoveIndicator={vi.fn()}
        showSessionBreaks={false}
        onRemoveSessionBreaks={vi.fn()}
        drawings={[]}
        onUpdateDrawing={vi.fn()}
        onRemoveDrawing={vi.fn()}
        onSelectDrawing={vi.fn()}
        bar={null}
        intraday
        subDaily
      />,
    );
    expect(screen.queryByText("Session breaks")).toBeNull();
    view.unmount();
  });
});
