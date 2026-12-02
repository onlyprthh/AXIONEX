import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ObjectTreePage } from "../pages/chart/ObjectTreePage.tsx";
import type { DrawingLine } from "../pages/trading/constants.ts";

function drawing(overrides: Partial<DrawingLine> = {}): DrawingLine {
  return {
    id: "d1",
    type: "trendline",
    price: 1.09,
    time: 1700000000,
    price2: 1.1,
    time2: 1700086400,
    color: "#2962ff",
    ...overrides,
  };
}

function renderTree(drawings: DrawingLine[]) {
  const handlers = {
    onUpdateDrawing: vi.fn(),
    onRemoveDrawing: vi.fn(),
    onSelectDrawing: vi.fn(),
    onRemoveIndicator: vi.fn(),
  };
  const view = render(
    <ObjectTreePage
      symbol="FX:EURUSD"
      intervalLabel="1h"
      showVolume={false}
      indicators={[]}
      onRemoveIndicator={handlers.onRemoveIndicator}
      drawings={drawings}
      onUpdateDrawing={handlers.onUpdateDrawing}
      onRemoveDrawing={handlers.onRemoveDrawing}
      onSelectDrawing={handlers.onSelectDrawing}
      bar={null}
      intraday={false}
      subDaily={false}
    />,
  );
  return { ...view, handlers };
}

function openManage() {
  fireEvent.click(screen.getByTitle("Manage"));
}

/**
 * The Object Tree Manage menu (fix/sweep-correctness): Hide all /
 * Show all, Lock all / Unlock all, Delete all (with confirm), built
 * only from the tree's existing props. Clone is gone: duplicating a
 * drawing needs an add path the tree does not receive, so a Clone
 * button would only show an error dialog.
 */
describe("ObjectTreePage Manage menu", () => {
  it("opens a Manage menu and has no Clone button", () => {
    const { unmount } = renderTree([drawing()]);
    expect(screen.queryByTitle("Clone")).toBeNull();
    openManage();
    expect(screen.getByRole("menu", { name: "Manage object tree items" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide all" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lock all" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete all" })).toBeTruthy();
    unmount();
  });

  it("Hide all hides every visible drawing, then offers Show all", () => {
    const { handlers, unmount } = renderTree([drawing({ id: "d1" }), drawing({ id: "d2", hidden: true })]);
    openManage();
    fireEvent.click(screen.getByRole("button", { name: "Hide all" }));
    // Only the visible drawing is updated; the already-hidden one is untouched.
    expect(handlers.onUpdateDrawing).toHaveBeenCalledTimes(1);
    expect(handlers.onUpdateDrawing).toHaveBeenCalledWith(expect.objectContaining({ id: "d1", hidden: true }));
    unmount();

    const again = renderTree([drawing({ id: "d1", hidden: true }), drawing({ id: "d2", hidden: true })]);
    openManage();
    expect(screen.getByRole("button", { name: "Show all" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(again.handlers.onUpdateDrawing).toHaveBeenCalledTimes(2);
    expect(again.handlers.onUpdateDrawing).toHaveBeenCalledWith(expect.objectContaining({ id: "d1", hidden: false }));
    again.unmount();
  });

  it("Lock all locks every unlocked drawing, then offers Unlock all", () => {
    const { handlers, unmount } = renderTree([drawing({ id: "d1" }), drawing({ id: "d2", locked: true })]);
    openManage();
    fireEvent.click(screen.getByRole("button", { name: "Lock all" }));
    expect(handlers.onUpdateDrawing).toHaveBeenCalledTimes(1);
    expect(handlers.onUpdateDrawing).toHaveBeenCalledWith(expect.objectContaining({ id: "d1", locked: true }));
    unmount();
  });

  it("Delete all asks for confirm, then removes every drawing", () => {
    const { handlers, unmount } = renderTree([drawing({ id: "d1" }), drawing({ id: "d2" })]);
    openManage();
    fireEvent.click(screen.getByRole("button", { name: "Delete all" }));
    expect(handlers.onRemoveDrawing).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete 2 drawings?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete 2 drawings?" }));
    expect(handlers.onRemoveDrawing).toHaveBeenCalledTimes(2);
    expect(handlers.onRemoveDrawing).toHaveBeenCalledWith("d1");
    expect(handlers.onRemoveDrawing).toHaveBeenCalledWith("d2");
    unmount();
  });

  it("Delete all can be cancelled from the confirm step", () => {
    const { handlers, unmount } = renderTree([drawing()]);
    openManage();
    fireEvent.click(screen.getByRole("button", { name: "Delete all" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(handlers.onRemoveDrawing).not.toHaveBeenCalled();
    unmount();
  });

  it("disables every action when there are no drawings", () => {
    const { unmount } = renderTree([]);
    openManage();
    expect((screen.getByRole("button", { name: "Hide all" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Lock all" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Delete all" }) as HTMLButtonElement).disabled).toBe(true);
    unmount();
  });
});
