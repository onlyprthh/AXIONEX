import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChangeIntervalBox } from "../pages/chart/ChangeIntervalBox.tsx";
import { CHANGE_INTERVAL_EVENT, FOCUS_CHART_EVENT } from "../pages/trading/ChartPanel.tsx";
import type { Timeframe } from "../pages/trading/constants.ts";

function renderBox(onTimeframe = vi.fn()) {
  render(<ChangeIntervalBox symbol="FX:EURUSD" onTimeframe={onTimeframe} />);
  return { onTimeframe };
}

const input = () => screen.getByLabelText("Change interval", { selector: "input" });

describe("keyboard Change interval trigger", () => {
  it("opens the dialog prefilled with the typed digit when the event fires", async () => {
    renderBox();
    expect(screen.queryByRole("dialog", { name: "Change interval" })).toBeNull();
    act(() => {
      window.dispatchEvent(new CustomEvent(CHANGE_INTERVAL_EVENT, { detail: { initialValue: "4" } }));
    });
    expect(input()).toHaveValue("4");
    expect(screen.getByText("4 minutes")).toBeInTheDocument();
  });

  it("confirms the interval and hands focus back to the chart", async () => {
    const { onTimeframe } = renderBox();
    const user = userEvent.setup();
    const onFocusChart = vi.fn();
    window.addEventListener(FOCUS_CHART_EVENT, onFocusChart);
    try {
      act(() => {
        window.dispatchEvent(new CustomEvent(CHANGE_INTERVAL_EVENT, { detail: { initialValue: "67" } }));
      });
      expect(screen.getByText("67 minutes")).toBeInTheDocument();
      await user.keyboard("{Enter}");
      expect(onTimeframe).toHaveBeenCalledWith("67m" as Timeframe);
      expect(onFocusChart).toHaveBeenCalled();
    } finally {
      window.removeEventListener(FOCUS_CHART_EVENT, onFocusChart);
    }
  });

  it("Escape closes without changing the interval", async () => {
    const { onTimeframe } = renderBox();
    const user = userEvent.setup();
    act(() => {
      window.dispatchEvent(new CustomEvent(CHANGE_INTERVAL_EVENT, { detail: { initialValue: "9" } }));
    });
    expect(input()).toHaveValue("9");
    await user.keyboard("{Escape}");
    expect(onTimeframe).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Change interval" })).toBeNull();
  });
});
