import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DrawingToolbar } from "../pages/chart/DrawingToolbar.tsx";
import type { DrawingLine } from "../pages/trading/constants.ts";

const frvp: DrawingLine = {
  id: "v1",
  type: "frvp",
  time: 1000,
  price: 100,
  time2: 2000,
  price2: 50,
  color: "#2962ff",
};

const noop = () => {};

describe("floating toolbar for volume profiles (frvp recon 09)", () => {
  it("hides the dead line colour/width/style buttons and keeps the background button", () => {
    render(
      <DrawingToolbar drawing={frvp} onUpdate={vi.fn()} onClone={noop} onRemove={noop} onOpenSettings={noop} />,
    );
    // The profile renderer never reads color/width/lineStyle — those
    // buttons would patch dead fields (dialog D4). No text colour either:
    // profiles have no Text tab on TradingView.
    expect(screen.queryByRole("button", { name: "Line tool colors" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Line tool width" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Style" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Text color" })).toBeNull();
    expect(screen.getByRole("button", { name: "Line tool background color" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Templates" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Settings" })).toBeInTheDocument();
  });

  it("patches the histogram-box colour from the background button, not fillColor", () => {
    const onUpdate = vi.fn();
    render(
      <DrawingToolbar drawing={frvp} onUpdate={onUpdate} onClone={noop} onRemove={noop} onOpenSettings={noop} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Line tool background color" }));
    const swatch = document.querySelector('button[data-role="swatch"]') as HTMLButtonElement | null;
    expect(swatch).not.toBeNull();
    const color = swatch!.title;
    fireEvent.click(swatch!);
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ profileBoxColor: color }));
    expect(onUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ fillColor: color }));
  });

  it("keeps the line buttons for a trendline", () => {
    render(
      <DrawingToolbar
        drawing={{ ...frvp, type: "trendline", color: "#2962ff" }}
        onUpdate={vi.fn()}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    expect(screen.getByRole("button", { name: "Line tool colors" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Line tool width" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Style" })).toBeInTheDocument();
  });
});
