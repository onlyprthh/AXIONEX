import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { DrawingToolbar } from "../pages/chart/DrawingToolbar.tsx";
import { MultiDrawingSettingsDialog } from "../pages/trading/DrawingToolsOverlay.tsx";
import { useChartDrawings } from "../hooks/useChartDrawings.ts";
import { displaceDrawing, parseDisplacementExpr } from "../pages/trading/bulk-style.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

afterEach(async () => {
  await new Promise((r) => setTimeout(r, 0));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllTimers();
});

const base = (id: string, overrides: Partial<DrawingLine> = {}): DrawingLine =>
  ({
    id,
    type: "trendline",
    price: 100,
    time: 60_000,
    price2: 101,
    time2: 120_000,
    color: "#2962ff",
    width: 0.75,
    ...overrides,
  }) as DrawingLine;

function mountDrawings(symbol = "FX:EURUSD") {
  return renderHook(({ s }: { s: string }) => useChartDrawings(s, "1h"), { initialProps: { s: symbol } });
}

async function teardown(hook: ReturnType<typeof mountDrawings>) {
  hook.unmount();
  await new Promise((r) => setTimeout(r, 0));
}

describe("bulk displacement (pure helpers)", () => {
  it("parses TradingView-style expressions", () => {
    expect(parseDisplacementExpr("/2", "price")).toEqual({ op: "/", value: 2 });
    expect(parseDisplacementExpr("+1", "bar")).toEqual({ op: "+", value: 1 });
    expect(parseDisplacementExpr("-0.5", "price")).toEqual({ op: "-", value: 0.5 });
    expect(parseDisplacementExpr("*3", "price")).toEqual({ op: "*", value: 3 });
    expect(parseDisplacementExpr("", "price")).toBeNull();
    expect(parseDisplacementExpr("2", "price")).toBeNull();
    expect(parseDisplacementExpr("abc", "price")).toBeNull();
    expect(parseDisplacementExpr("*2", "bar")).toBeNull();
    expect(parseDisplacementExpr("+1.5", "bar")).toBeNull();
  });

  it("shifts every price and bar anchor, including points and position levels", () => {
    const resolvers = { barIndexOf: (t: number) => t / 60_000, barTimeAt: (i: number) => i * 60_000, barMs: 60_000 };
    const d = base("d1", {
      price3: 102,
      time3: 180_000,
      points: [{ time: 60_000, price: 100 }],
      stopPrice: 99,
      targetPrice: 103,
    });
    const out = displaceDrawing(d, parseDisplacementExpr("/2", "price")!, parseDisplacementExpr("+1", "bar")!, resolvers);
    expect(out.price).toBe(50);
    expect(out.price2).toBe(50.5);
    expect(out.price3).toBe(51);
    expect(out.stopPrice).toBe(49.5);
    expect(out.targetPrice).toBe(51.5);
    expect(out.points).toEqual([{ time: 120_000, price: 50 }]);
    expect(out.time).toBe(120_000);
    expect(out.time2).toBe(180_000);
    expect(out.time3).toBe(240_000);
  });

  it("falls back to the timeframe length without bar resolvers, and never divides by zero", () => {
    const out = displaceDrawing(base("d1"), parseDisplacementExpr("/0", "price")!, parseDisplacementExpr("+2", "bar")!, { barMs: 60_000 });
    expect(out.price).toBe(100);
    expect(out.time).toBe(180_000);
    const untouched = base("d1");
    expect(displaceDrawing(untouched, null, null, { barMs: 60_000 })).toBe(untouched);
  });
});

describe("bulk styling through the drawing hook (existing save path)", () => {
  it("marquee-select 10 → black + 0.5 width updates all 10, others untouched, one undo restores all", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    const selected = Array.from({ length: 10 }, (_, i) => base(`s${i}`, { color: i % 2 ? "#f23645" : "#2962ff" }));
    const others = [base("o1", { color: "#089981" }), base("o2", { color: "#089981" })];
    act(() => {
      for (const d of [...selected, ...others]) hook.result.current.addDrawing(d);
    });
    expect(hook.result.current.drawings).toHaveLength(12);
    const position = { ...base("pos"), type: "position", side: "long", color: "#089981" } as DrawingLine;
    act(() => hook.result.current.addDrawing(position));
    // Bulk-apply black + 0.5 width to the 10 trendlines + the position.
    act(() => {
      hook.result.current.updateDrawings([
        ...selected.map((d) => ({ ...d, color: "#000000", width: 0.5 })),
        { ...position, color: "#000000", width: 0.5 },
      ]);
    });
    const after = hook.result.current.drawings;
    for (const d of selected) {
      const got = after.find((x) => x.id === d.id)!;
      expect(got.color).toBe("#000000");
      expect(got.width).toBe(0.5);
    }
    const gotPos = after.find((x) => x.id === "pos")!;
    expect(gotPos.color).toBe("#000000");
    expect(gotPos.width).toBe(0.5);
    for (const d of others) {
      expect(after.find((x) => x.id === d.id)).toEqual(d);
    }
    // One undo restores the whole batch (single updateMany step).
    act(() => hook.result.current.undo());
    const undone = hook.result.current.drawings;
    for (const d of selected) expect(undone.find((x) => x.id === d.id)).toEqual(d);
    expect(undone.find((x) => x.id === "pos"))!.toEqual(position);
    act(() => hook.result.current.redo());
    expect(hook.result.current.drawings.find((x) => x.id === "s0")!.color).toBe("#000000");
    await teardown(hook);
  });

  it("bulk-applied settings survive a store reload round-trip", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    const selected = Array.from({ length: 10 }, (_, i) => base(`s${i}`));
    act(() => {
      for (const d of selected) hook.result.current.addDrawing(d);
    });
    act(() => {
      hook.result.current.updateDrawings(selected.map((d) => ({ ...d, color: "#000000", width: 0.5 })));
    });
    await teardown(hook);
    const reopened = mountDrawings();
    await act(async () => {});
    const drawings = reopened.result.current.drawings;
    expect(drawings).toHaveLength(10);
    for (const d of drawings) {
      expect(d.color).toBe("#000000");
      expect(d.width).toBe(0.5);
    }
    await teardown(reopened);
  });

  it("removeDrawings deletes a batch in one undo step", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    const all = Array.from({ length: 10 }, (_, i) => base(`s${i}`));
    act(() => {
      for (const d of all) hook.result.current.addDrawing(d);
    });
    act(() => hook.result.current.removeDrawings(["s0", "s1", "s2", "s3", "s4"]));
    expect(hook.result.current.drawings.map((d) => d.id)).toEqual(["s5", "s6", "s7", "s8", "s9"]);
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toHaveLength(10);
    act(() => hook.result.current.redo());
    expect(hook.result.current.drawings).toHaveLength(5);
    await teardown(hook);
  });

  it("rapid bulk updates fold into one undo step", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    const selected = [base("s0"), base("s1")];
    act(() => {
      for (const d of selected) hook.result.current.addDrawing(d);
    });
    act(() => {
      hook.result.current.updateDrawings(selected.map((d) => ({ ...d, color: "#000000" })));
      hook.result.current.updateDrawings(selected.map((d) => ({ ...d, color: "#f23645" })));
    });
    expect(hook.result.current.drawings.every((d) => d.color === "#f23645")).toBe(true);
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings.every((d) => d.color === "#2962ff")).toBe(true);
    await teardown(hook);
  });
});

describe("floating toolbar in multi-select mode", () => {
  const noop = () => {};
  const ten = () =>
    Array.from({ length: 10 }, (_, i) =>
      base(`s${i}`, { color: i % 2 ? "#f23645" : "#2962ff", width: 0.75 }),
    );

  it("width + line colour fan out to all 10, and a volume profile is skipped", () => {
    const onUpdateMany = vi.fn();
    const drawings = [...ten(), { ...base("v1"), type: "frvp" } as DrawingLine];
    render(
      <DrawingToolbar
        drawing={drawings[0]!}
        drawings={drawings}
        onUpdate={vi.fn()}
        onUpdateMany={onUpdateMany}
        onClone={noop}
        onRemove={noop}
        onOpenSettings={noop}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Line tool width" }));
    fireEvent.click(screen.getByText("0.5px"));
    expect(onUpdateMany).toHaveBeenCalledTimes(1);
    const widths = onUpdateMany.mock.calls[0]![0] as DrawingLine[];
    expect(widths).toHaveLength(10);
    expect(widths.every((d) => d.width === 0.5)).toBe(true);
    expect(widths.some((d) => d.id === "v1")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Line tool colors" }));
    const swatch = document.querySelector('button[data-role="swatch"]') as HTMLButtonElement | null;
    expect(swatch).not.toBeNull();
    fireEvent.click(swatch!);
    const colours = onUpdateMany.mock.calls[1]![0] as DrawingLine[];
    expect(colours).toHaveLength(10);
    expect(colours.every((d) => d.color === swatch!.title)).toBe(true);
  });

  it("lock, remove and clone act on the whole selection; templates and alerts stay single-only", () => {
    const onUpdateMany = vi.fn();
    const onRemoveMany = vi.fn();
    const onCloneMany = vi.fn();
    render(
      <DrawingToolbar
        drawing={ten()[0]!}
        drawings={ten()}
        onUpdate={vi.fn()}
        onUpdateMany={onUpdateMany}
        onClone={noop}
        onCloneMany={onCloneMany}
        onRemove={noop}
        onRemoveMany={onRemoveMany}
        onOpenSettings={noop}
      />,
    );
    expect(screen.queryByRole("button", { name: "Templates" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add alert" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Lock all" }));
    const locked = onUpdateMany.mock.calls[0]![0] as DrawingLine[];
    expect(locked).toHaveLength(10);
    expect(locked.every((d) => d.locked === true)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove selected" }));
    expect(onRemoveMany).toHaveBeenCalledWith(Array.from({ length: 10 }, (_, i) => `s${i}`));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByText("Clone selected"));
    expect(onCloneMany).toHaveBeenCalledTimes(1);
  });

  it("single-selection behaviour is unchanged", () => {
    const onUpdate = vi.fn();
    render(
      <DrawingToolbar drawing={base("s0")} onUpdate={onUpdate} onClone={noop} onRemove={noop} onOpenSettings={noop} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Line tool width" }));
    fireEvent.click(screen.getByText("0.5px"));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ id: "s0", width: 0.5 }));
    expect(screen.getByRole("button", { name: "Templates" })).toBeInTheDocument();
  });
});

describe("Selected Drawings dialog (multi-select)", () => {
  const noop = () => {};
  const ten = () =>
    Array.from({ length: 10 }, (_, i) =>
      base(`s${i}`, { color: "#2962ff", width: 0.75, time: 60_000 * (i + 1), time2: 60_000 * (i + 2) }),
    );
  const resolvers = { barIndexOf: (t: number) => t / 60_000, barTimeAt: (i: number) => i * 60_000 };

  function renderDialog(drawings: DrawingLine[], onUpdateMany = vi.fn()) {
    const onPreview = vi.fn();
    render(
      <MultiDrawingSettingsDialog
        drawings={drawings}
        currentTf="1h"
        barIndexOf={resolvers.barIndexOf}
        barTimeAt={resolvers.barTimeAt}
        onUpdateMany={onUpdateMany}
        onClose={noop}
        onPreview={onPreview}
      />,
    );
    return { onUpdateMany, onPreview };
  }

  it("Style tab applies line colour + width to all selected on Ok", () => {
    const { onUpdateMany } = renderDialog(ten());
    fireEvent.change(screen.getByLabelText("Line color"), { target: { value: "#000000" } });
    fireEvent.click(screen.getByRole("button", { name: "0.5px" }));
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdateMany).toHaveBeenCalledTimes(1);
    const next = onUpdateMany.mock.calls[0]![0] as DrawingLine[];
    expect(next).toHaveLength(10);
    expect(next.every((d) => d.color === "#000000" && d.width === 0.5)).toBe(true);
  });

  it("Style tab includes a Long position in the bulk colour change", () => {
    const position = { ...base("pos"), type: "position", side: "long", color: "#089981" } as DrawingLine;
    const { onUpdateMany } = renderDialog([...ten().slice(0, 3), position]);
    fireEvent.change(screen.getByLabelText("Line color"), { target: { value: "#000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    const next = onUpdateMany.mock.calls[0]![0] as DrawingLine[];
    expect(next.find((d) => d.id === "pos")!.color).toBe("#000000");
  });

  it("Displacement applies price + bar math to all selected, previewed before Ok", () => {
    const { onUpdateMany, onPreview } = renderDialog(ten());
    fireEvent.click(screen.getByRole("tab", { name: "Displacement" }));
    fireEvent.change(screen.getByLabelText("Displacement price"), { target: { value: "/2" } });
    fireEvent.change(screen.getByLabelText("Displacement bar"), { target: { value: "+1" } });
    // Live preview shows the shift before Ok.
    const previewed = onPreview.mock.calls.at(-1)![0] as DrawingLine[];
    expect(previewed[0]!.price).toBe(50);
    expect(previewed[0]!.time).toBe(120_000);
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    const next = onUpdateMany.mock.calls[0]![0] as DrawingLine[];
    expect(next).toHaveLength(10);
    expect(next.every((d) => d.price === 50)).toBe(true);
    expect(next[0]!.time).toBe(120_000);
  });

  it("Visibility tab applies timeframe ranges to all selected", () => {
    const { onUpdateMany } = renderDialog(ten());
    fireEvent.click(screen.getByRole("tab", { name: "Visibility" }));
    fireEvent.change(screen.getByLabelText("Minutes from"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    const next = onUpdateMany.mock.calls[0]![0] as DrawingLine[];
    expect(next).toHaveLength(10);
    expect(next.every((d) => d.visibilityRanges?.minutes?.[0] === 5)).toBe(true);
  });

  it("Cancel commits nothing and reverts the preview", () => {
    const { onUpdateMany, onPreview } = renderDialog(ten());
    fireEvent.change(screen.getByLabelText("Line color"), { target: { value: "#000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onUpdateMany).not.toHaveBeenCalled();
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });
});
