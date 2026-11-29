import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { inlineTextDrafts, textBoxes } from "../lib/chart-plugins/drawing-tools/annotationtools.ts";
import { InlineTextEditor } from "../pages/trading/InlineTextEditor.tsx";
import type { DrawingLine } from "../pages/trading/constants.ts";

// Rectangle recon: double-clicking a drawing's text area must open its
// settings (TradingView), not just the inline editor. The editor's
// textarea sits over the label and steals the second click, so the
// manager's container never sees that dblclick — the editor forwards it.
const drawing: DrawingLine = {
  id: "r1",
  type: "rectangle",
  color: "#9c27b0",
  price: 100,
  text: "R1",
} as DrawingLine;

describe("inline text editor double-click", () => {
  it("forwards a double-click to settings instead of swallowing it", () => {
    textBoxes.set("r1", { x: 500, y: 350, w: 80, h: 20, fontSize: 12 });
    const onDoubleClick = vi.fn();
    render(
      <InlineTextEditor
        drawing={drawing}
        onChange={() => undefined}
        onClose={() => undefined}
        onRepaint={() => undefined}
        onDoubleClick={onDoubleClick}
      />,
    );
    fireEvent.doubleClick(screen.getByDisplayValue("R1"));
    expect(onDoubleClick).toHaveBeenCalledTimes(1);
  });

  it("renders the drawing's text over its registered box", () => {
    textBoxes.set("r1", { x: 500, y: 350, w: 80, h: 20, fontSize: 12 });
    render(
      <InlineTextEditor
        drawing={drawing}
        onChange={() => undefined}
        onClose={() => undefined}
        onRepaint={() => undefined}
      />,
    );
    expect(screen.getByDisplayValue("R1")).toBeInTheDocument();
  });
});

describe("inline text editor commit boundary (H1)", () => {
  // The editor ignores a blur within 400 ms of opening (the placing
  // click's mouseup) — pin performance.now so the close paths run.
  function pinTime() {
    let now = 1000;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => now);
    return { advance: (ms: number) => { now += ms; }, restore: () => spy.mockRestore() };
  }

  function renderEditor(onChange = vi.fn(), onClose = vi.fn()) {
    textBoxes.set("r1", { x: 500, y: 350, w: 80, h: 20, fontSize: 12 });
    render(
      <InlineTextEditor
        drawing={drawing}
        onChange={onChange}
        onClose={onClose}
        onRepaint={() => undefined}
      />,
    );
    return { onChange, onClose, area: screen.getByDisplayValue("R1") };
  }

  it("typing fires no onChange; blur commits exactly once with the final text", () => {
    const clock = pinTime();
    const { onChange, onClose, area } = renderEditor();
    fireEvent.change(area, { target: { value: "H" } });
    fireEvent.change(area, { target: { value: "He" } });
    fireEvent.change(area, { target: { value: "Hel" } });
    fireEvent.change(area, { target: { value: "Hell" } });
    fireEvent.change(area, { target: { value: "Hello" } });
    expect(onChange).not.toHaveBeenCalled();
    clock.advance(500);
    fireEvent.blur(area);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ text: "Hello" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ text: "Hello" }));
    clock.restore();
  });

  it("Escape commits exactly once", () => {
    const clock = pinTime();
    const { onChange, onClose, area } = renderEditor();
    fireEvent.change(area, { target: { value: "Bye" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(area, { key: "Escape" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ text: "Bye" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    clock.restore();
  });

  it("closing unchanged fires no onChange", () => {
    const clock = pinTime();
    const { onChange, onClose, area } = renderEditor();
    clock.advance(500);
    fireEvent.blur(area);
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ text: "R1" }));
    clock.restore();
  });
});


it("uses the renderer's rotated local box and keeps edits local until close", () => {
  const onChange = vi.fn(), onClose = vi.fn(), onRepaint = vi.fn();
  const line = { ...drawing, id: "t1", type: "trendline" as const };
  textBoxes.set("t1", { x: 90, y: 80, w: 110, h: 50, fontSize: 12, editor: {x:100,y:120,w:80,h:16,angle:-0.35} });
  const { unmount } = render(<InlineTextEditor drawing={line} onChange={onChange} onClose={onClose} onRepaint={onRepaint}/>);
  const area = screen.getByDisplayValue("R1");
  expect(area).toHaveStyle({left:"100px",top:"120px",transform:"rotate(-0.35rad)",transformOrigin:"0 0"});
  expect(area).toHaveAttribute("wrap","off");
  fireEvent.change(area,{target:{value:"Longer draft"}});
  expect(inlineTextDrafts.get("t1")).toBe("Longer draft");
  expect(onChange).not.toHaveBeenCalled();
  expect(onRepaint).toHaveBeenCalled();
  fireEvent.keyDown(area,{key:"Escape"});
  expect(onChange).toHaveBeenCalledTimes(1);
  unmount();
  expect(inlineTextDrafts.has("t1")).toBe(false);
});
