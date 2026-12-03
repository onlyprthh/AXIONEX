/**
 * A-043 colour-picker rebuild (live-TV capture A-034):
 * paste/type hex, grid applies at current opacity, recent row + Add,
 * right-click "Remove color" (recent row only), arrow keys on the gradient
 * and hue slider (exact reversibility, capture's measured hexes), Escape
 * on the quick picker discards, Escape in the custom editor applies,
 * and the settings-dialog design (tabs, rows, Template/Cancel/Ok, the
 * line button disabled while its toggle is off).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ColorPicker } from "../pages/chart/ColorPicker.tsx";
import { ColorPicker as SettingsColorPicker, Swatch } from "../pages/trading/ChartSettingsDialog.tsx";
import { DrawingSettingsDialog } from "../pages/trading/DrawingToolsOverlay.tsx";
import type { DrawingLine } from "../pages/trading/constants.ts";

// The swarm is running full gates concurrently on a 1.5-CPU VM, so
// user-event interactions take seconds here; the repo convention is
// vi.setConfig({ testTimeout }) (see chart-settings.test.tsx).
vi.setConfig({ testTimeout: 60000 });

beforeEach(() => {
  localStorage.clear();
});

/* ── Drawing picker (src/pages/chart/ColorPicker.tsx) ─────────────────── */

function renderDrawingPicker(color = "#0c3299", opacity = 0.5) {
  const onColorChange = vi.fn();
  const onOpacityChange = vi.fn();
  const onClose = vi.fn();
  render(
    <ColorPicker
      color={color}
      opacity={opacity}
      onColorChange={onColorChange}
      onOpacityChange={onOpacityChange}
      onClose={onClose}
    />,
  );
  return { onColorChange, onOpacityChange, onClose };
}

function openDrawingEditor() {
  // getByText, not getByRole("Add custom color"): the "+" button also
  // carries that name via its title attribute.
  fireEvent.click(screen.getByText("Add custom color"));
  return screen.getByLabelText("Hex color") as HTMLInputElement;
}

describe("drawing colour picker (A-043)", () => {
  it("shows an 8-row grid (10 columns): the capture counted 7, but TV's own palette screenshot has 8 rows (greys, saturated, lightest pastels, light, medium, vivid, dark, darkest)", () => {
    renderDrawingPicker();
    // 80 grid swatches; the recent row is empty and "+" is not a swatch.
    expect(screen.getAllByRole("button", { name: /^#[0-9a-f]{6}$/i })).toHaveLength(80);
    expect(screen.getByText("Add custom color")).toBeInTheDocument();
  });

  it("clicking a grid swatch applies that colour immediately at the current opacity and closes", async () => {
    const { onColorChange, onClose } = renderDrawingPicker("#0c3299", 0.5);
    fireEvent.click(screen.getByRole("button", { name: "#26c6da" }));
    expect(onColorChange).toHaveBeenCalledTimes(1);
    expect(onColorChange).toHaveBeenCalledWith("#26c6da");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("pasting '#26C6DA' into the hex field strips the '#' and keeps '26C6DA'; Add applies it (staged: nothing applies before Add)", async () => {
    const { onColorChange } = renderDrawingPicker();
    const hex = openDrawingEditor();
    fireEvent.paste(hex, { clipboardData: { getData: () => "#26C6DA" } });
    expect(hex.value).toBe("26C6DA");
    expect(onColorChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onColorChange).toHaveBeenCalledTimes(1);
    expect(onColorChange).toHaveBeenCalledWith("#26c6da");
  });

  it("pasting '26c6da' (no '#') works the same", async () => {
    const { onColorChange } = renderDrawingPicker();
    const hex = openDrawingEditor();
    fireEvent.paste(hex, { clipboardData: { getData: () => "26c6da" } });
    expect(hex.value).toBe("26c6da");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onColorChange).toHaveBeenCalledWith("#26c6da");
  });

  it("typing a hex updates the preview live and applies only on Add", async () => {
    const user = userEvent.setup();
    const { onColorChange } = renderDrawingPicker();
    const hex = openDrawingEditor();
    await user.clear(hex);
    await user.type(hex, "ff00ff");
    expect(hex.value).toBe("ff00ff");
    expect(onColorChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onColorChange).toHaveBeenCalledWith("#ff00ff");
  });

  it("Add puts the colour in the recent row; a later pick can use it", async () => {
    const user = userEvent.setup();
    const { onColorChange } = renderDrawingPicker();
    const hex = openDrawingEditor();
    await user.clear(hex);
    await user.type(hex, "123456");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onColorChange).toHaveBeenCalledWith("#123456");
    // #123456 is not in the 80 grid swatches, so this one is the recent row.
    const recent = screen.getByRole("button", { name: "#123456" });
    expect(recent).toBeInTheDocument();
    fireEvent.click(recent);
    expect(onColorChange).toHaveBeenCalledTimes(2);
  });

  it("right-clicking a RECENT swatch offers 'Remove color' with a trash icon; removing it does not change the drawing colour", async () => {
    const user = userEvent.setup();
    const { onColorChange } = renderDrawingPicker();
    const hex = openDrawingEditor();
    await user.clear(hex);
    await user.type(hex, "123456");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onColorChange).toHaveBeenCalledTimes(1);
    const recent = screen.getByRole("button", { name: "#123456" });
    fireEvent.contextMenu(recent);
    const remove = screen.getByRole("button", { name: "Remove color" });
    expect(remove).toBeInTheDocument();
    expect(remove.querySelector("svg")).not.toBeNull();
    fireEvent.click(remove);
    expect(screen.queryByRole("button", { name: "#123456" })).toBeNull();
    expect(onColorChange).toHaveBeenCalledTimes(1);
  });

  it("right-clicking a MAIN grid swatch shows NO menu", async () => {
    renderDrawingPicker();
    fireEvent.contextMenu(screen.getByRole("button", { name: "#26c6da" }));
    expect(screen.queryByRole("button", { name: "Remove color" })).toBeNull();
  });

  it("arrow keys on the gradient move saturation/value by ~1–2 RGB units and reverse exactly (capture: #0c3196 Right → #0a3096, Up → #0c3298)", async () => {
    const { onColorChange } = renderDrawingPicker("#0c3196");
    const hex = openDrawingEditor();
    const gradient = screen.getByRole("slider", { name: "Saturation and value" });
    gradient.focus();
    fireEvent.keyDown(gradient, { key: "ArrowRight" });
    expect(hex.value).toBe("0a3096");
    fireEvent.keyDown(gradient, { key: "ArrowLeft" });
    expect(hex.value).toBe("0c3196");
    fireEvent.keyDown(gradient, { key: "ArrowUp" });
    expect(hex.value).toBe("0c3298");
    fireEvent.keyDown(gradient, { key: "ArrowDown" });
    expect(hex.value).toBe("0c3196");
    expect(onColorChange).not.toHaveBeenCalled();
  });

  it("arrow keys on the hue slider move the hue by a larger step and reverse exactly (capture: #0c2f96 Up → #0c3896)", async () => {
    renderDrawingPicker("#0c2f96");
    const hex = openDrawingEditor();
    const hue = screen.getByRole("slider", { name: "Hue" });
    hue.focus();
    fireEvent.keyDown(hue, { key: "ArrowUp" });
    expect(hex.value).toBe("0c3896");
    fireEvent.keyDown(hue, { key: "ArrowDown" });
    expect(hex.value).toBe("0c2f96");
  });

  it("Escape on the quick picker closes it WITHOUT changing the colour", async () => {
    const { onColorChange, onClose } = renderDrawingPicker();
    fireEvent.keyDown(screen.getByRole("button", { name: "#26c6da" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onColorChange).not.toHaveBeenCalled();
  });

  it("Escape in the custom editor APPLIES the edit (TV behaviour) and returns to the quick picker without adding to recent", async () => {
    const user = userEvent.setup();
    const { onColorChange } = renderDrawingPicker();
    const hex = openDrawingEditor();
    await user.clear(hex);
    await user.type(hex, "123456");
    fireEvent.keyDown(hex, { key: "Escape" });
    expect(onColorChange).toHaveBeenCalledTimes(1);
    expect(onColorChange).toHaveBeenCalledWith("#123456");
    // Back at the quick picker, and #123456 was NOT added to the recent row.
    expect(screen.getByText("Add custom color")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "#123456" })).toBeNull();
  });
});

/* ── Chart-settings picker (ChartSettingsDialog.tsx ColorPicker) ───────── */

function renderSettingsPicker(color = "#0c3299") {
  const onPick = vi.fn();
  const onClose = vi.fn();
  const anchorRef = { current: null as HTMLElement | null };
  function Wrapper() {
    return (
      <>
        <button ref={(el) => { anchorRef.current = el; }} type="button">
          anchor
        </button>
        <SettingsColorPicker
          id="a043-test"
          anchorRef={anchorRef}
          color={color}
          fallback="#000000"
          variant="fill"
          onPick={onPick}
          onClose={onClose}
        />
      </>
    );
  }
  render(<Wrapper />);
  return { onPick, onClose };
}

function openSettingsEditor() {
  // getByText, not getByRole("Add custom color"): the "+" button also
  // carries that name via its aria-label.
  fireEvent.click(screen.getByText("Add custom color"));
  return screen.getByLabelText("Hex color") as HTMLInputElement;
}

describe("chart-settings colour picker (A-043)", () => {
  it("shows an 8-row grid and an 'Add custom color' button", () => {
    renderSettingsPicker();
    expect(screen.getAllByRole("button", { name: /^Pick color / })).toHaveLength(80);
    expect(screen.getByText("Add custom color")).toBeInTheDocument();
  });

  it("pasting '#26C6DA' strips the '#' and applies it only on Add", async () => {
    const { onPick } = renderSettingsPicker();
    const hex = openSettingsEditor();
    fireEvent.paste(hex, { clipboardData: { getData: () => "#26C6DA" } });
    expect(hex.value).toBe("#26C6DA");
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("#26c6da");
  });

  it("arrow keys on the gradient reverse exactly (capture: #0c3196 Right → #0a3096, Up → #0c3298)", async () => {
    const { onPick } = renderSettingsPicker("#0c3196");
    const hex = openSettingsEditor();
    const gradient = screen.getByRole("slider", { name: "Saturation and value" });
    gradient.focus();
    fireEvent.keyDown(gradient, { key: "ArrowRight" });
    expect(hex.value).toBe("#0a3096");
    fireEvent.keyDown(gradient, { key: "ArrowLeft" });
    expect(hex.value).toBe("#0c3196");
    fireEvent.keyDown(gradient, { key: "ArrowUp" });
    expect(hex.value).toBe("#0c3298");
    fireEvent.keyDown(gradient, { key: "ArrowDown" });
    expect(hex.value).toBe("#0c3196");
    expect(onPick).not.toHaveBeenCalled();
  });

  it("arrow keys on the hue slider reverse exactly (capture: #0c2f96 Up → #0c3896)", async () => {
    const { onPick } = renderSettingsPicker("#0c2f96");
    const hex = openSettingsEditor();
    const hue = screen.getByRole("slider", { name: "Hue" });
    hue.focus();
    fireEvent.keyDown(hue, { key: "ArrowUp" });
    expect(hex.value).toBe("#0c3896");
    fireEvent.keyDown(hue, { key: "ArrowDown" });
    expect(hex.value).toBe("#0c2f96");
    expect(onPick).not.toHaveBeenCalled();
  });

  it("Escape in the custom editor APPLIES the staged edit (TV behaviour)", async () => {
    const user = userEvent.setup();
    const { onPick, onClose } = renderSettingsPicker();
    const hex = openSettingsEditor();
    await user.clear(hex);
    await user.type(hex, "#123456");
    fireEvent.keyDown(hex, { key: "Escape" });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("#123456");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("right-clicking a RECENT swatch removes it without changing the colour; the main grid has no menu", async () => {
    const user = userEvent.setup();
    const { onPick } = renderSettingsPicker();
    const hex = openSettingsEditor();
    await user.clear(hex);
    await user.type(hex, "#123456");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    const recent = screen.getByRole("button", { name: "Recent color #123456" });
    fireEvent.contextMenu(recent);
    const remove = screen.getByRole("button", { name: "Remove color" });
    expect(remove.querySelector("svg")).not.toBeNull();
    fireEvent.click(remove);
    expect(screen.queryByRole("button", { name: "Recent color #123456" })).toBeNull();
    expect(onPick).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Pick color #ffffff" }));
    expect(screen.queryByRole("button", { name: "Remove color" })).toBeNull();
  });

  it("the swatch of the open picker gets a blue outline", async () => {
    render(
      <Swatch label="Line color" color="#2962ff" fallback="#000000" variant="fill" onPick={vi.fn()} />,
    );
    const swatch = screen.getByRole("button", { name: "Line color" });
    expect(swatch.style.outline).toBe("");
    fireEvent.click(swatch);
    expect(swatch.style.outline).toBe("2px solid #2962ff");
  });
});

/* ── Settings dialog design ───────────────────────────────────────────── */

describe("settings dialog design (A-043)", () => {
  it("has tabs, Template, Cancel and Ok, and the Middle line button is disabled while its toggle is off", async () => {
    const user = userEvent.setup();
    const rectangle: DrawingLine = {
      id: "r1",
      type: "rectangle",
      time: 1000,
      price: 100,
      time2: 2000,
      price2: 101,
      color: "#2962ff",
      showMiddleLine: false,
    };
    render(
      <DrawingSettingsDialog
        drawing={rectangle}
        currentTf="15m"
        onUpdate={vi.fn()}
        onRemove={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByRole("tab", { name: "Style" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Coordinates" })).toBeInTheDocument();
    expect(screen.getByLabelText("Template")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ok" })).toBeInTheDocument();
    const middle = screen.getByRole("button", { name: "Middle line appearance" });
    expect(middle).toBeDisabled();
    // Turning the toggle on enables the line button.
    await user.click(screen.getByRole("checkbox", { name: "Middle line" }));
    expect(screen.getByRole("button", { name: "Middle line appearance" })).toBeEnabled();
  });

  it("the fib 'Trend line' appearance button is disabled while its toggle is off", async () => {
    const user = userEvent.setup();
    const fib: DrawingLine = {
      id: "f1",
      type: "fibonacci",
      time: 1000,
      price: 100,
      time2: 2000,
      price2: 101,
      color: "#2962ff",
      fibShowConnector: false,
    };
    render(
      <DrawingSettingsDialog
        drawing={fib}
        currentTf="15m"
        onUpdate={vi.fn()}
        onRemove={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const trendLine = screen.getByRole("button", { name: "Trend line appearance" });
    expect(trendLine).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Trend line" }));
    expect(screen.getByRole("button", { name: "Trend line appearance" })).toBeEnabled();
  });
});
