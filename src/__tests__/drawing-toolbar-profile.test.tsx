import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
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

describe("floating toolbar for volume profiles (frvp recon 09, rebuilt A-034)", () => {
  it("hides the dead line colour/width/style buttons AND the background button (A-044: no box, no fill)", () => {
    render(
      <DrawingToolbar drawing={frvp} onUpdate={vi.fn()} onClone={noop} onRemove={noop} onOpenSettings={noop} />,
    );
    // The profile renderer never reads color/width/lineStyle — those
    // buttons would patch dead fields (dialog D4). No text colour either:
    // profiles have no Text tab on TradingView. And the background
    // button is gone too: it patched the histogram box, which was
    // removed by owner order (A-044) — profiles have no fill at all.
    expect(screen.queryByRole("button", { name: "Line tool colors" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Line tool width" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Style" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Text color" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Line tool background color" })).toBeNull();
    expect(screen.getByRole("button", { name: "Templates" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Settings" })).toBeInTheDocument();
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
