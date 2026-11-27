import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DrawingSettingsDialog } from "../pages/trading/DrawingToolsOverlay.tsx";
import type { DrawingLine } from "../pages/trading/constants.ts";

const trendline: DrawingLine = {
  id: "t1",
  type: "trendline",
  time: 1000,
  price: 100,
  time2: 2000,
  price2: 101,
  color: "#2962ff",
};

function renderDialog(drawing: DrawingLine = trendline, onUpdate = vi.fn()) {
  const onRemove = vi.fn();
  const onClose = vi.fn();
  render(
    <DrawingSettingsDialog
      drawing={drawing}
      currentTf="15m"
      onUpdate={onUpdate}
      onRemove={onRemove}
      onClose={onClose}
    />,
  );
  return { onUpdate, onRemove, onClose };
}

describe("drawing settings dialog", () => {
  it("shows Style, Text, Coordinates and Visibility tabs for a trendline", () => {
    renderDialog();
    expect(screen.getByRole("tab", { name: "Style" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Text" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Coordinates" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Visibility" })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Trendline settings" })).toBeInTheDocument();
  });

  it("has no Text tab for tools without text support", () => {
    renderDialog({ ...trendline, type: "arrow" });
    expect(screen.queryByRole("tab", { name: "Text" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Style" })).toBeInTheDocument();
  });

  it("saves Text-tab edits only on Ok, and Cancel reverts", async () => {
    const user = userEvent.setup();
    const { onUpdate, onClose } = renderDialog();
    await user.click(screen.getByRole("tab", { name: "Text" }));
    const box = screen.getByPlaceholderText("Add text");
    await user.type(box, "QM");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ text: "QM" });
    expect(onClose).toHaveBeenCalled();
  });

  it("Cancel does not call onUpdate", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog();
    await user.click(screen.getByRole("tab", { name: "Text" }));
    await user.type(screen.getByPlaceholderText("Add text"), "QM");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("stores a narrowed Minutes range from the Visibility tab", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog();
    await user.click(screen.getByRole("tab", { name: "Visibility" }));
    // Max inputs showing 59, in tab order: Seconds, then Minutes.
    // (user.clear does not clear number inputs under jsdom, so set it directly.)
    const max = screen.getAllByDisplayValue("59")[1]!;
    fireEvent.change(max, { target: { value: "30" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({
      visibilityRanges: { minutes: [1, 30] },
    });
  });
});

describe("tool-specific drawing settings", () => {
  it("updates Fibonacci level visibility and connector independently", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({ ...trendline, type: "fibonacci" });
    await user.click(screen.getByRole("checkbox", { name: "Show level 0.236" }));
    await user.click(screen.getByRole("checkbox", { name: "Trend line" }));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    const saved = onUpdate.mock.calls[0]![0] as DrawingLine;
    expect(saved.fibLevels).not.toContain(0.236);
    expect(saved.fibShowConnector).toBe(false);
  });

  it("provides position-specific account and risk settings", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({ ...trendline, type: "position", side: "long", stopPrice: 99, targetPrice: 102 });
    expect(screen.getByRole("tab", { name: "Inputs" })).toHaveAttribute("aria-selected", "true");
    fireEvent.change(screen.getByRole("spinbutton", { name: "Account size" }), { target: { value: "5000" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Risk %" }), { target: { value: "1" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ accountSize: 5000, riskPct: 1 });
  });

  it("updates real range points and their mirrored coordinates", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({ ...trendline, type: "datepricerange", points: [{ time: 1000, price: 100 }, { time: 2000, price: 101 }] });
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Price 2" }), { target: { value: "105" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ price2: 105, points: [{ time: 1000, price: 100 }, { time: 2000, price: 105 }] });
  });
});
