import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CustomIntervalDialog } from "../pages/chart/CustomIntervalDialog.tsx";
import type { Timeframe } from "../pages/trading/constants.ts";

function renderDialog(props: Partial<React.ComponentProps<typeof CustomIntervalDialog>> = {}) {
  const onAdd = vi.fn();
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(
    <CustomIntervalDialog
      open
      symbol="FX:EURUSD"
      onClose={onClose}
      onAdd={onAdd}
      {...props}
    />,
  );
  return { user, onAdd, onClose };
}

const input = () => screen.getByLabelText("Change interval", { selector: "input" });

describe("CustomIntervalDialog", () => {
  it("shows the resolved interval live as you type", async () => {
    const { user } = renderDialog();
    await user.type(input(), "45");
    expect(screen.getByText("45 minutes")).toBeInTheDocument();
    await user.clear(input());
    await user.type(input(), "60");
    expect(screen.getByText("1 hour")).toBeInTheDocument();
    await user.clear(input());
    await user.type(input(), "1m");
    expect(screen.getByText("1 month")).toBeInTheDocument();
  });

  it("switches the chart on Enter", async () => {
    const { user, onAdd } = renderDialog();
    await user.type(input(), "30");
    await user.keyboard("{Enter}");
    expect(onAdd).toHaveBeenCalledWith("30m");
  });

  it("closes on Escape", async () => {
    const { user, onClose } = renderDialog();
    await user.click(input());
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the honest message and refuses Enter when no provider can build the interval", async () => {
    const { user, onAdd } = renderDialog({ canServe: (_tf: Timeframe) => false });
    await user.type(input(), "45");
    expect(screen.getByText("45 minutes isn't available for FX:EURUSD")).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("switches when the provider can build it", async () => {
    const { user, onAdd } = renderDialog({ canServe: (_tf: Timeframe) => true });
    await user.type(input(), "67");
    expect(screen.getByText("67 minutes")).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(onAdd).toHaveBeenCalledWith("67m");
  });

  it("rejects input that is not an interval", async () => {
    const { user, onAdd } = renderDialog();
    await user.type(input(), "abc");
    expect(screen.getByText(/Not an interval/)).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(onAdd).not.toHaveBeenCalled();
  });
});
