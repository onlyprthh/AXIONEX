import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DrawingSettingsDialog } from "../pages/trading/DrawingToolsOverlay.tsx";
import { getTemplatesFor, getStyleDefaults, rememberDrawingStyle, saveTemplate } from "../pages/trading/drawingStyles.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

beforeEach(() => { localStorage.clear(); });

const trendline: DrawingLine = {
  id: "t1",
  type: "trendline",
  time: 1000,
  price: 100,
  time2: 2000,
  price2: 101,
  color: "#2962ff",
};

function renderDialog(
  drawing: DrawingLine = trendline,
  onUpdate = vi.fn(),
  tickSize?: number,
  bars?: { barIndexOf: (time: number) => number | null; barTimeAt: (index: number) => number | null },
) {
  const onRemove = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <DrawingSettingsDialog
      drawing={drawing}
      currentTf="15m"
      tickSize={tickSize}
      barIndexOf={bars?.barIndexOf}
      barTimeAt={bars?.barTimeAt}
      onUpdate={onUpdate}
      onRemove={onRemove}
      onClose={onClose}
    />,
  );
  return { ...view, onUpdate, onRemove, onClose };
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
    // The arrow USED to be the example here — it has a Text tab on
    // TradingView (its own help page, read 28 Nov 2026), so the curve
    // is the no-text example now.
    renderDialog({ ...trendline, type: "curve" });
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
    const max = screen.getByLabelText("Minutes to");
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
    fireEvent.change(screen.getByRole("spinbutton", { name: "Risk" }), { target: { value: "1" } });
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

describe("trendline / rectangle / curve settings (drawings-recon 02)", () => {
  it("trendline Style tab has all seven Statistics rows, in TradingView order (T1)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog();
    await user.selectOptions(screen.getByLabelText("Stats"), "visible");
    for (const label of [
      "Price range",
      "Percent change",
      "Change in pips",
      "Bars range",
      "Date/time range",
      "Distance",
      "Angle",
    ]) {
      expect(screen.getByRole("checkbox", { name: label })).toBeInTheDocument();
    }
    expect(screen.getByLabelText("Stats position")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Auto" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ok" }));
    // statsPosition stays absent (= "end" default) until the user changes it.
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ showStats: true });
    expect(onUpdate.mock.calls[0]![0].statsPosition).toBeUndefined();
  });

  it("trendline Text tab has NO Background or Border rows — live TV has neither (T6)", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("tab", { name: "Text" }));
    expect(screen.queryByLabelText("Background")).toBeNull();
    expect(screen.queryByLabelText("Border")).toBeNull();
  });

  it("rectangle Text tab does not reintroduce removed Background and Border rows", async () => {
    const user = userEvent.setup();
    renderDialog({ ...trendline, type: "rectangle" });
    await user.click(screen.getByRole("tab", { name: "Text" }));
    expect(screen.queryByLabelText("Background")).toBeNull();
    expect(screen.queryByLabelText("Border")).toBeNull();
  });

  it("trendline Style tab has end markers, middle point, price labels and line opacity (T7)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog();
    expect(screen.getByLabelText("Left end")).toBeInTheDocument();
    expect(screen.getByLabelText("Right end")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Middle point" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Price labels" })).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Middle point" }));
    await user.click(screen.getByRole("checkbox", { name: "Price labels" }));
    await user.click(screen.getByRole("button", { name: "Line appearance" }));
    await user.click(screen.getByRole("button", {name:"0.5px"}));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({
      middlePoint: true,
      showPriceLabels: true,
      width: 0.5,
    });
  });

  it("trendline Visibility tab defaults Ticks and Seconds off, Seconds range disabled (T8)", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("tab", { name: "Visibility" }));
    expect(screen.getByRole("checkbox", { name: "Ticks" })).not.toBeChecked();
    const seconds = screen.getByRole("checkbox", { name: "Seconds" });
    expect(seconds).not.toBeChecked();
    // The Seconds range inputs are disabled until Seconds is enabled.
    const secondsRow = seconds.closest("div")!;
    expect(secondsRow.querySelectorAll("input[type='number']")[0]).toBeDisabled();
    // Minutes has no toggle on live TV — it is always on, [1, 59].
    expect(screen.getByLabelText("Minutes from")).not.toBeDisabled();
    expect(screen.getByLabelText("Minutes from")).toHaveValue(1);
    expect(screen.getByLabelText("Minutes to")).toHaveValue(59);
    await user.click(seconds);
    expect(secondsRow.querySelectorAll("input[type='number']")[0]).not.toBeDisabled();
  });

  it("Template menu offers Apply defaults, which resets the style without wiping text (T9)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({ ...trendline, text: "QM", width: 4, color: "#ff0000" });
    await user.selectOptions(screen.getByLabelText("Template"), "__defaults__");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({
      width: 2,
      color: "#2962ff",
      text: "QM",
    });
  });

  it("Coordinates tab shows editable Bar rows when resolvers are provided (T10)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(trendline, vi.fn(), undefined, {
      barIndexOf: (t) => (t === 1000 ? 76 : t === 2000 ? 161 : null),
      barTimeAt: (i) => (i === 76 ? 1000 : i === 161 ? 2000 : null),
    });
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("Bar 1")).toHaveValue(76);
    expect(screen.getByLabelText("Bar 2")).toHaveValue(161);
    await user.click(screen.getByLabelText("Bar 1"));
    fireEvent.change(screen.getByLabelText("Bar 1"), { target: { value: "161" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ time: 2000 });
  });

  it("rectangle Fill controls round-trip through Ok (R1)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({ ...trendline, type: "rectangle", fillColor: "#9c27b0", fillOpacity: 0.14 });
    await user.click(screen.getByRole("button",{name:"Fill color"}));
    const field = screen.getByDisplayValue("14");
    fireEvent.change(field, { target: { value: "50" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ fillOpacity: 0.5 });
  });

  it("rectangle Style tab has Extend, Middle line and Background in TV order (R2)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({ ...trendline, type: "rectangle" });
    // Extend: Left / Right checkboxes (TV "Don't extend" by default).
    expect(screen.getByLabelText("Extend")).toHaveValue("none");
    // Middle line: off, but its style can be configured independently.
    const middle = screen.getByRole("checkbox", { name: "Middle line" });
    expect(middle).not.toBeChecked();
    expect(screen.getByRole("button",{name:"Middle line appearance"})).toBeInTheDocument();
    // Background: on by default.
    expect(screen.getByRole("checkbox", { name: "Background" })).toBeChecked();
    await user.selectOptions(screen.getByLabelText("Extend"),"left");
    await user.click(middle);
    await user.click(screen.getByRole("checkbox", { name: "Background" }));
    await user.click(screen.getByRole("button",{name:"Middle line appearance"}));
    await user.click(screen.getByRole("button",{name:"0.5px"}));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({
      extendLeft: true,
      showMiddleLine: true,
      middleLineWidth: 0.5,
      showBackground: false,
    });
  });

  it("rectangle Text tab calls the middle vertical alignment Inside (R3)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({ ...trendline, type: "rectangle" });
    await user.click(screen.getByRole("tab", { name: "Text" }));
    expect(screen.getByRole("option", { name: "Inside" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Middle" })).toBeNull();
    await user.selectOptions(screen.getByTitle("Vertical alignment"), "middle");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ textAlignV: "middle" });
  });

  it("curve dialog has no Text tab, is titled Curve, and labels its control point Price 3 (C2/C4)", async () => {
    renderDialog({
      ...trendline,
      type: "curve",
      points: [
        { time: 1000, price: 100 },
        { time: 2000, price: 101 },
      ],
      controlPoints: [{ time: 1500, price: 102 }],
    });
    expect(screen.getByRole("dialog", { name: "Curve settings" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Text" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reset control point" })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("Price 1")).toBeInTheDocument();
    expect(screen.getByLabelText("Price 3")).toBeInTheDocument();
  });

  it("curve Style tab has TV's markers, Extend and Background rows; Fill unlocks with Background", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({
      ...trendline,
      type: "curve",
      points: [
        { time: 1000, price: 100 },
        { time: 2000, price: 101 },
      ],
      controlPoints: [{ time: 1500, price: 102 }],
    });
    // Style is the default tab: Normal ends, no Extend, Background off.
    expect(screen.getByLabelText("Extend")).toHaveValue("none");
    expect(screen.getByRole("checkbox", { name: "Background" })).not.toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Background" }));
    await user.click(screen.getByRole("button", {name:"Left end"}));
    await user.click(screen.getByRole("button", {name:/^Arrow$/}));
    await user.selectOptions(screen.getByLabelText("Extend"),"left");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ arrowStart: true, extendLeft: true, showBackground: true });
  });

  it("curve Coordinates has Bar rows for anchors and control points; editing a control Bar moves it", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(
      {
        ...trendline,
        type: "curve",
        points: [
          { time: 1000, price: 100 },
          { time: 2000, price: 101 },
        ],
        controlPoints: [{ time: 1500, price: 102 }],
      },
      vi.fn(),
      undefined,
      {
        barIndexOf: (t) => Math.floor((t - 1000) / 1000),
        barTimeAt: (i) => 1000 + i * 1000,
      },
    );
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("Bar 1")).toHaveValue(0);
    expect(screen.getByLabelText("Bar 2")).toHaveValue(1);
    // Control point at time 1500 is bar 0; moving it to bar 2 sets time 3000.
    expect(screen.getByLabelText("Bar 3")).toHaveValue(0);
    await user.click(screen.getByLabelText("Bar 3"));
    fireEvent.change(screen.getByLabelText("Bar 3"), { target: { value: "2" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ controlPoints: [{ time: 3000, price: 102 }] });
  });

  it("curve Reset control point clears the stored bend on Ok", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({
      ...trendline,
      type: "curve",
      points: [
        { time: 1000, price: 100 },
        { time: 2000, price: 101 },
      ],
      controlPoints: [{ time: 1500, price: 102 }],
    });
    await user.click(screen.getByRole("button", { name: "Reset control point" }));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0].controlPoints).toBeUndefined();
  });

  it("double-curve dialog is titled Double curve", () => {
    renderDialog({ ...trendline, type: "doublecurve" });
    expect(screen.getByRole("dialog", { name: "Double curve settings" })).toBeInTheDocument();
  });

  it("path dialog has no Text tab, is titled Path, and the right end is Arrow by default", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({
      ...trendline,
      type: "path",
      points: [
        { time: 1000, price: 100 },
        { time: 2000, price: 101 },
        { time: 3000, price: 102 },
      ],
    });
    expect(screen.getByRole("dialog", { name: "Path settings" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Text" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Style" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Coordinates" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Visibility" })).toBeInTheDocument();
    // TradingView's Path ends in an arrow by default; the start is Normal.
    expect(screen.getByLabelText("Left end")).toHaveValue("normal");
    expect(screen.getByLabelText("Right end")).toHaveValue("arrow");
    await user.selectOptions(screen.getByLabelText("Left end"), "arrow");
    await user.selectOptions(screen.getByLabelText("Right end"), "normal");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ arrowStart: true, arrowEnd: false });
  });

  it("path Coordinates lists every pivot point with Bar rows; editing a Bar moves it", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(
      {
        ...trendline,
        type: "path",
        points: [
          { time: 1000, price: 100 },
          { time: 2000, price: 101 },
          { time: 3000, price: 102 },
        ],
      },
      vi.fn(),
      undefined,
      {
        barIndexOf: (t) => Math.floor((t - 1000) / 1000),
        barTimeAt: (i) => 1000 + i * 1000,
      },
    );
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("Bar 1")).toHaveValue(0);
    expect(screen.getByLabelText("Bar 2")).toHaveValue(1);
    expect(screen.getByLabelText("Bar 3")).toHaveValue(2);
    expect(screen.getByLabelText("Price 3")).toHaveValue(102);
    fireEvent.change(screen.getByLabelText("Bar 3"), { target: { value: "3" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({
      points: [
        { time: 1000, price: 100 },
        { time: 2000, price: 101 },
        { time: 4000, price: 102 },
      ],
    });
  });

  it("live-previews the draft and reverts on Cancel (T10)", async () => {
    const user = userEvent.setup();
    const onPreview = vi.fn();
    const onUpdate = vi.fn();
    render(
      <DrawingSettingsDialog
        drawing={trendline}
        currentTf="15m"
        onUpdate={onUpdate}
        onRemove={vi.fn()}
        onClose={vi.fn()}
        onPreview={onPreview}
      />,
    );
    await user.click(screen.getByRole("tab", { name: "Text" }));
    await user.type(screen.getByPlaceholderText("Add text"), "QM");
    expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ text: "QM" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onPreview).toHaveBeenLastCalledWith(null);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("Coordinates shows a human date next to Unix seconds (T11)", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("Date 1")).toBeInTheDocument();
  });
});

describe("arrow dialog (drawings-recon 11)", () => {
  const arrow: DrawingLine = { ...trendline, type: "arrow" };

  it("has Style / Text / Coordinates / Visibility and is titled Arrow", () => {
    renderDialog(arrow);
    expect(screen.getByRole("dialog", { name: "Arrow settings" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Style" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Text" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Coordinates" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Visibility" })).toBeInTheDocument();
  });

  it("arrow Text tab has NO Background or Border rows — TV's Arrow Text tab has neither", async () => {
    const user = userEvent.setup();
    renderDialog(arrow);
    await user.click(screen.getByRole("tab", { name: "Text" }));
    expect(screen.queryByLabelText("Background")).toBeNull();
    expect(screen.queryByLabelText("Border")).toBeNull();
  });

  it("arrow Text tab defaults to Top + Center alignment (TV's Arrow Text screenshot)", async () => {
    const user = userEvent.setup();
    renderDialog(arrow);
    await user.click(screen.getByRole("tab", { name: "Text" }));
    expect(screen.getByTitle("Vertical alignment")).toHaveValue("top");
    expect(screen.getByTitle("Horizontal alignment")).toHaveValue("center");
  });

  it("arrow Style tab has end markers with the right end Arrow by default, middle point and price labels", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(arrow);
    // A legacy arrow without arrowEnd stored still shows Arrow on the
    // right end — that is what makes it an arrow, not a trendline.
    expect(screen.getByLabelText("Left end")).toHaveValue("normal");
    expect(screen.getByLabelText("Right end")).toHaveValue("arrow");
    expect(screen.getByRole("checkbox", { name: "Middle point" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Price labels" })).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Middle point" }));
    await user.click(screen.getByRole("checkbox", { name: "Price labels" }));
    await user.selectOptions(screen.getByLabelText("Right end"), "normal");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({
      middlePoint: true,
      showPriceLabels: true,
      arrowEnd: false,
    });
  });

  it("arrow Style tab has all seven Statistics rows, in TradingView order", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(arrow);
    await user.click(screen.getByRole("checkbox", { name: "Show statistics" }));
    for (const label of [
      "Price range",
      "Percent change",
      "Change in pips",
      "Bars range",
      "Date/time range",
      "Distance",
      "Angle",
    ]) {
      expect(screen.getByRole("checkbox", { name: label })).toBeInTheDocument();
    }
    expect(screen.getByLabelText("Stats position")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ showStats: true });
  });

  it("Template menu Apply defaults resets to TV's teal without wiping text", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({ ...arrow, text: "Hi", width: 4, color: "#ff0000" });
    await user.selectOptions(screen.getByLabelText("Template"), "__defaults__");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({
      width: 2,
      color: "#07BCD4",
      text: "Hi",
    });
  });

  it("Coordinates tab shows editable Bar rows (like the trendline)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(arrow, vi.fn(), undefined, {
      barIndexOf: (t) => (t === 1000 ? 76 : t === 2000 ? 161 : null),
      barTimeAt: (i) => (i === 76 ? 1000 : i === 161 ? 2000 : null),
    });
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("Bar 1")).toHaveValue(76);
    expect(screen.getByLabelText("Bar 2")).toHaveValue(161);
    fireEvent.change(screen.getByLabelText("Bar 1"), { target: { value: "161" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ time: 2000 });
  });
});

describe("fibonacci dialog (drawings-recon 03 F1/F2/F3)", () => {
  const fib: DrawingLine = {
    id: "f1",
    type: "fibonacci",
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 50,
    color: "#2962ff",
  };

  it("keeps edited ratios in their original slots and preserves the next input focus", async () => {
    const user = userEvent.setup();
    const {onUpdate} = renderDialog({...fib, fibLevelColors: {"0.618":"#123456"}, fibLevelTexts: {"0.618":"Pocket"}});
    const first = screen.getByLabelText("Ratio 0.618");
    const next = screen.getByLabelText("Ratio 0.786");
    const originalIndex = screen.getAllByRole("spinbutton").indexOf(first);
    await user.clear(first);
    await user.type(first,"0.91");
    await user.click(next);
    expect(screen.getByLabelText("Ratio 0.91")).toBe(first);
    expect(screen.getAllByRole("spinbutton")[originalIndex]).toBe(first);
    expect(first).toHaveValue(0.91);
    expect(next).toHaveFocus();
    expect(screen.queryByLabelText("Ratio 0.618")).not.toBeInTheDocument();
    await user.clear(next);
    await user.type(next,"0.82");
    await user.click(screen.getByRole("button",{name:"Ok"}));
    const saved = onUpdate.mock.calls[0]![0] as DrawingLine;
    expect(saved.fibLevelOrder?.[originalIndex]).toBe(0.91);
    expect(saved.fibLevels).toEqual(expect.arrayContaining([0.91,0.82]));
    expect(saved.fibLevels).not.toContain(0.618);
    expect(saved.fibLevelColors?.["0.91"]).toBe("#123456");
    expect(saved.fibLevelTexts?.["0.91"]).toBe("Pocket");
    expect(saved.fibLevelColors?.["0.618"]).toBeUndefined();
  });

  it("retains a renamed disabled slot and its position when reopened", async () => {
    const user = userEvent.setup();
    const dialog = renderDialog(fib);
    const input = screen.getByLabelText("Ratio 1.272");
    const index = screen.getAllByRole("spinbutton").indexOf(input);
    await user.clear(input);
    await user.type(input,"-0.255");
    await user.click(screen.getByRole("button",{name:"Ok"}));
    const saved = dialog.onUpdate.mock.calls[0]![0] as DrawingLine;
    expect(saved.fibLevelOrder?.[index]).toBe(-0.255);
    expect(saved.fibLevels).not.toContain(-0.255);
    dialog.unmount();
    renderDialog(saved);
    const restored = screen.getByLabelText("Ratio -0.255");
    expect(screen.getAllByRole("spinbutton")[index]).toBe(restored);
    expect(screen.getByLabelText("Show level -0.255")).not.toBeChecked();
    expect(screen.queryByLabelText("Ratio 1.272")).not.toBeInTheDocument();
  });

  it("shows the full tool name and per-level width/style controls", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(fib);
    expect(screen.getByRole("dialog", { name: "Fib retracement settings" })).toBeInTheDocument();
    // The 0.618 row carries its own width + line-style buttons.
    await user.click(screen.getByRole("button", { name: "Level 0.618 appearance" }));
    const row = screen.getByRole("menu");
    await user.click(row.querySelector('[title="0.5px"]') as HTMLElement);
    await user.click(row.querySelector('[title="dashed"]') as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ fibLevelStyles: { "0.618": { width: 0.5, lineStyle: "dashed" } } }),
    );
  });

  it("shows a custom-added hidden level in its SDK colour", async () => {
    const user = userEvent.setup();
    renderDialog({ ...fib, fibLevels: [0, 0.5, 1.272] });
    await user.click(screen.getByRole("button", { name: "Level 1.272 appearance" }));
    expect(screen.getByLabelText("Color level 1.272")).toHaveValue("#ff9800");
  });

  it("removes a custom level for good and toggles the background off", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({ ...fib, fibLevels: [0, 0.5, 0.75] });
    await user.click(screen.getByRole("button", { name: "Level 0.75 appearance" }));
    await user.click(screen.getByRole("button", { name: "Remove level 0.75" }));
    await user.click(screen.getByLabelText("Background"));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ fibLevels: [0, 0.5], fibShowBackground: false }),
    );
    expect(onUpdate.mock.calls[0]![0].fibLevels).not.toContain(0.75);
  });

  it("lists all 24 TV levels, hidden ones off by default (F7)", () => {
    renderDialog(fib);
    // Factory-visible levels are on …
    expect(screen.getByRole("checkbox", { name: "Show level 0.618" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Show level 4.236" })).toBeChecked();
    // … hidden ones (FIB_LEVELS_TV) are listed but off.
    expect(screen.getByRole("checkbox", { name: "Show level 1.272" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Show level 4.764" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Show level 2" })).not.toBeChecked();
  });

  it("sets a per-level opacity and custom text (F7)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(fib);
    await user.click(screen.getByRole("button", { name: "Level 0.618 appearance" }));
    const opacity = screen.getByLabelText("Opacity level 0.618");
    await user.clear(opacity);
    await user.type(opacity, "50");
    await user.tab();
    await user.type(screen.getByLabelText("Text level 0.618"), "Golden pocket");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        fibLevelOpacities: { "0.618": 0.5 },
        fibLevelTexts: { "0.618": "Golden pocket" },
      }),
    );
  });

  it("switches Levels to Percents and applies one color to all levels (F7)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(fib);
    await user.selectOptions(screen.getByLabelText("Levels display"), "percents");
    fireEvent.change(screen.getByLabelText("Use one color"), { target: { value: "#123456" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    const saved = onUpdate.mock.calls[0]![0] as DrawingLine;
    expect(saved.fibLevelsMode).toBe("percents");
    expect(saved.fibLevelColors?.["0"]).toBe("#123456");
    expect(saved.fibLevelColors?.["0.618"]).toBe("#123456");
    expect(saved.fibLevelColors?.["4.236"]).toBe("#123456");
  });

  it("wires alignment and timeframe toggles to the saved Fibonacci drawing", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(fib);
    await user.selectOptions(screen.getByLabelText("Label position"), "center");
    await user.selectOptions(screen.getByLabelText("Label vertical alignment"), "top");
    await user.selectOptions(screen.getByLabelText("Extend"), "both");
    await user.click(screen.getByRole("tab", { name: "Visibility" }));
    await user.click(screen.getByRole("checkbox", { name: "Hours" }));
    expect(screen.getByLabelText("Hours from")).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
      fibLabelSide: "center", fibLabelVertical: "top", extendLeft: true, extendRight: true,
      visibilityRanges: { hoursOn: false },
    }));
  });

  it("sets the shared Levels line width/style (F7)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(fib);
    await user.click(screen.getByRole("button", { name: "Levels line width" }));
    await user.click(screen.getByRole("menu").querySelector('[title="0.5px"]') as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Levels line style" }));
    await user.click(screen.getByRole("menu").querySelector('[title="dashed"]') as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ fibLevelsWidth: 0.5, fibLevelsLineStyle: "dashed" }),
    );
  });
});

describe("position dialog (drawings-recon 03 P4/P5/P1)", () => {
  const longPos: DrawingLine = {
    id: "p1",
    type: "position",
    side: "long",
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 90,
    stopPrice: 90,
    targetPrice: 110,
    color: "#089981",
  };

  it("shows an inline error and does not patch an invalid profit level", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(longPos);
    expect(screen.getByRole("dialog", { name: "Long position settings" })).toBeInTheDocument();
    const profit = screen.getByLabelText("Profit level price");
    await user.clear(profit);
    await user.type(profit, "90");
    await user.tab();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ targetPrice: 110 }));
  });

  it("snaps a typed price to whole ticks", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(longPos, vi.fn(), 0.01);
    const profit = screen.getByLabelText("Profit level price");
    await user.clear(profit);
    await user.type(profit, "110.005");
    await user.tab();
    await user.click(screen.getByRole("button", { name: "Ok" }));
    // 110.005 is not a whole 0.01 tick: it snaps to 110.01.
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ targetPrice: 110.01 }));
  });

  it("typing a new entry shifts stop and target by the delta", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(longPos);
    const entry = screen.getByLabelText("Entry price");
    await user.clear(entry);
    await user.type(entry, "105");
    await user.tab();
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ price: 105, stopPrice: 95, targetPrice: 115 }),
    );
  });
});

describe("position dialog tabs and Inputs (long position, drawings-recon 04)", () => {
  const longPos: DrawingLine = {
    id: "p1",
    type: "position",
    side: "long",
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 90,
    stopPrice: 90,
    targetPrice: 110,
    color: "#089981",
  };

  it("has only Inputs, Style and Visibility tabs — no Coordinates tab (TV has none for position)", () => {
    renderDialog(longPos);
    expect(screen.getByRole("tab", { name: "Inputs" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Style" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Visibility" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Coordinates" })).toBeNull();
  });

  it("enters risk as an absolute amount with the % / $ mode switch", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(longPos);
    fireEvent.change(screen.getByLabelText("Risk mode"), { target: { value: "amount" } });
    const risk = screen.getByLabelText("Risk");
    await user.clear(risk);
    await user.type(risk, "100");
    await user.tab();
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ riskMode: "amount", riskAmount: 100 }));
  });

  it("sets a level from its Ticks row (entry ± ticks × tick size)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(longPos, vi.fn(), 0.01);
    const ticks = screen.getByLabelText("Profit level ticks");
    await user.clear(ticks);
    await user.type(ticks, "1500");
    await user.tab();
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ targetPrice: 115 }));
  });

  it("shows the current tick distance on the Ticks rows", () => {
    renderDialog(longPos, vi.fn(), 0.01);
    expect(screen.getByLabelText("Profit level ticks")).toHaveValue(1000);
    expect(screen.getByLabelText("Stop level ticks")).toHaveValue(1000);
  });

  it("sets the QTY precision", () => {
    const { onUpdate } = renderDialog(longPos);
    fireEvent.change(screen.getByLabelText("QTY precision"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ qtyPrecision: 2 }));
  });

  it("offers the account currency dropdown with TV's list (A-029 part 6)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(longPos);
    const currency = screen.getByLabelText("Account currency");
    expect(currency).toHaveValue("Default");
    const options = within(currency as HTMLElement);
    expect(options.getByRole("option", { name: "USD" })).toBeInTheDocument();
    expect(options.getByRole("option", { name: "EUR" })).toBeInTheDocument();
    expect(options.getByRole("option", { name: "INR" })).toBeInTheDocument();
    expect(options.getByRole("option", { name: "USDT" })).toBeInTheDocument();
    await user.selectOptions(currency, "EUR");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ accountCurrency: "EUR" }));
  });

  it("shows USD (not $) as the absolute-risk mode (A-029 part 6)", () => {
    renderDialog(longPos);
    const riskMode = within(screen.getByLabelText("Risk mode") as HTMLElement);
    expect(riskMode.getByRole("option", { name: "USD" })).toBeInTheDocument();
    expect(riskMode.queryByRole("option", { name: "$" })).toBeNull();
  });

  it("has no Point value row — TV's Inputs has none (A-029 part 6)", () => {
    renderDialog(longPos);
    expect(screen.queryByLabelText("Point value")).toBeNull();
  });

  it("offers QTY precision as Default / Integer / 1–10 (A-029 part 6)", () => {
    renderDialog(longPos);
    const qty = within(screen.getByLabelText("QTY precision") as HTMLElement);
    expect(qty.getByRole("option", { name: "Default" })).toBeInTheDocument();
    expect(qty.getByRole("option", { name: "Integer" })).toBeInTheDocument();
    expect(qty.getByRole("option", { name: "10" })).toBeInTheDocument();
  });
});

describe("position dialog Style tab (long position, drawings-recon 04)", () => {
  const longPos: DrawingLine = {
    id: "p1",
    type: "position",
    side: "long",
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 90,
    stopPrice: 90,
    targetPrice: 110,
    color: "#089981",
  };

  it("shows Text, Price labels and the INFO Stats section — and no text-alignment controls", async () => {
    const user = userEvent.setup();
    renderDialog(longPos);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    expect(screen.getByLabelText("Text color")).toBeInTheDocument();
    expect(screen.getByLabelText("Text font size")).toBeInTheDocument();
    expect(screen.getByLabelText("Price labels")).toBeInTheDocument();
    expect(screen.getByLabelText("Stats")).toBeInTheDocument();
    expect(screen.getByLabelText("Compact stats mode")).toBeInTheDocument();
    expect(screen.getByLabelText("Always show stats")).toBeInTheDocument();
    // Position labels are fixed-placement performance tags on TV: there is
    // no alignment to choose, so none is offered (standing alignment rule).
    expect(screen.queryByLabelText("Vertical alignment")).toBeNull();
    expect(screen.queryByLabelText("Horizontal alignment")).toBeNull();
  });

  it("turns the price labels off", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(longPos);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    await user.click(screen.getByLabelText("Price labels"));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ showPriceLabels: false }));
  });

  it("unchecks one stat in the Stats dropdown", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(longPos);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    await user.click(screen.getByRole("button", { name: "Stats" }));
    await user.click(screen.getByLabelText("Qty"));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    const patch = onUpdate.mock.calls[0]![0] as { positionStats?: string[] };
    expect(patch.positionStats).toHaveLength(12);
    expect(patch.positionStats).not.toContain("qty");
    expect(patch.positionStats).toContain("rr");
  });

  it("enables compact stats mode", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(longPos);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    await user.click(screen.getByLabelText("Compact stats mode"));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ compactStats: true }));
  });
});

describe("volume profile dialog (drawings-recon 04 P2, frvp recon 09)", () => {
  const frvp: DrawingLine = {
    id: "v1",
    type: "frvp",
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 50,
    color: "#57b7a5",
  };

  it("uses the full tool name, has an Inputs tab in TV order, and edits rows", async () => {
    const { onUpdate } = renderDialog(frvp);
    expect(screen.getByRole("dialog", { name: "Fixed range volume profile settings" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Inputs" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Text" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Row size"), { target: { value: "48" } });
    fireEvent.change(screen.getByLabelText("Value area volume"), { target: { value: "80" } });
    fireEvent.change(screen.getByLabelText("Volume"), { target: { value: "delta" } });
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ profileRows: 48, profileValueArea: 80, profileVolumeMode: "delta" }),
    );
  });

  it("shows the effective value area (60), not 70, for a drawing with no stored value area", () => {
    // Premise correction (2 Dec 2026): the live drawings store NO
    // profileValueArea, and both computation paths fall back to the shared
    // 60% default — but the dialog used to display a stale literal 70
    // (`drawing.profileValueArea ?? 70`). It must display the effective
    // value, i.e. VOLUME_PROFILE_DEFAULTS.valueArea (60).
    renderDialog(frvp);
    expect((screen.getByLabelText("Value area volume") as HTMLInputElement).value).toBe("60");
  });

  it("shows Row size in ticks in ticks-per-row mode, converting through the tick size", async () => {
    const { onUpdate } = renderDialog(frvp, undefined, 0.01);
    fireEvent.change(screen.getByLabelText("Rows layout"), { target: { value: "ticksPerRow" } });
    expect(screen.getByLabelText("Row size (ticks)")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Row size (ticks)"), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ profileRowLayout: "ticksPerRow", profileRowSize: 0.25 }),
    );
  });

  it("keeps rows-layout values independent (profile-depth P7): switching to ticks-per-row defaults to 1 tick, never the row count", async () => {
    const { onUpdate } = renderDialog(frvp, undefined, 0.01);
    expect((screen.getByLabelText("Row size") as HTMLInputElement).value).toBe("100");
    fireEvent.change(screen.getByLabelText("Rows layout"), { target: { value: "ticksPerRow" } });
    // Fresh switch: no ticks-per-row value was ever set, so 1 tick — not
    // the 100 rows carried across (the old quirk made a much sparser profile).
    expect((screen.getByLabelText("Row size (ticks)") as HTMLInputElement).value).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ profileRowLayout: "ticksPerRow", profileRowSize: 0.01 }),
    );
  });

  it("remembers the last-used ticks-per-row value when switching back and forth", async () => {
    const { onUpdate } = renderDialog({ ...frvp, profileRowSize: 0.25 }, undefined, 0.01);
    fireEvent.change(screen.getByLabelText("Rows layout"), { target: { value: "ticksPerRow" } });
    expect((screen.getByLabelText("Row size (ticks)") as HTMLInputElement).value).toBe("25");
    fireEvent.change(screen.getByLabelText("Rows layout"), { target: { value: "rows" } });
    expect((screen.getByLabelText("Row size") as HTMLInputElement).value).toBe("100");
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ profileRowLayout: "rows", profileRowSize: 0.25 }),
    );
  });

  it("has the TV Style tab in order and no dead line controls", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(frvp);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    for (const label of ["Volume profile", "Values", "Width (% of the box)", "Placement", "Up volume", "Down volume", "Value area up", "Value area down", "VAH", "VAL", "POC"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    // A-044: no Histogram Box rows in the Style tab.
    expect(screen.queryByText("Histogram box")).toBeNull();
    expect(screen.queryByText("Line style")).toBeNull();
    expect(screen.queryByText("Background opacity")).toBeNull();
    fireEvent.change(screen.getByLabelText("Width (% of the box)"), { target: { value: "50" } });
    fireEvent.change(screen.getByLabelText("Placement"), { target: { value: "right" } });
    await user.click(screen.getByLabelText("VAH"));
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ profileWidth: 0.5, profilePlacement: "right", profileShowVah: false }),
    );
  });

  it("shows 'Labels on price scale' on the Inputs tab for AVP only, default on, and it patches the drawing", async () => {
    // A-029 live capture: TV shows the toggle (checked) in the AVP dialog
    // and no such row in the FRVP dialog. Live check 1 Dec 2026: the
    // toggle sat at the bottom of the long Style list and was never
    // found — the dialog opens on Inputs, so the toggle lives there now
    // (schema tab + ProfileInputs).
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({ ...frvp, type: "avp" });
    const toggle = screen.getByLabelText("Labels on price scale") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await user.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ profileShowPriceScaleLabels: false }),
    );
  });

  it("has no 'Labels on price scale' row for FRVP (A-029)", () => {
    renderDialog(frvp);
    expect(screen.queryByLabelText("Labels on price scale")).toBeNull();
  });

  it("does not duplicate 'Labels on price scale' on the Style tab", async () => {
    const user = userEvent.setup();
    renderDialog(frvp);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    expect(screen.queryByLabelText("Labels on price scale")).toBeNull();
  });

  it("names the anchored profile in full", () => {
    renderDialog({ ...frvp, type: "avp" });
    expect(screen.getByRole("dialog", { name: "Anchored volume profile settings" })).toBeInTheDocument();
  });
});

describe("range dialog (drawings-recon 03)", () => {
  it("round-trips Border and one checklist row", async () => {
    const user = userEvent.setup();
    const range: DrawingLine = {
      id: "r1",
      type: "datepricerange",
      time: 1000,
      price: 100,
      time2: 2000,
      price2: 90,
      color: "#2962ff",
    };
    const { onUpdate } = renderDialog(range);
    await user.click(screen.getByLabelText("Border"));
    await user.click(screen.getByRole("button", { name: "Stats" }));
    await user.click(screen.getByLabelText("Volume"));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ rangeShowBorder: true, statsFields: expect.objectContaining({ volume: false }) }),
    );
  });

  it("datepricerange has Style / Text / Coordinates / Visibility, titled Date and price range (D1)", () => {
    renderDialog({
      id: "r1",
      type: "datepricerange",
      time: 1000,
      price: 100,
      time2: 2000,
      price2: 90,
      color: "#2962ff",
    });
    expect(screen.getByRole("dialog", { name: "Date and price range settings" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Style" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Text" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Coordinates" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Visibility" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Inputs" })).toBeNull();
  });

  it("combined range exposes independent border width, background and stats controls", async () => {
    const user=userEvent.setup();
    const {onUpdate}=renderDialog({id:"r1",type:"datepricerange",time:1000,price:100,time2:2000,price2:90,color:"#2962ff",width:0.75});
    await user.click(screen.getByRole("checkbox",{name:"Border"}));
    await user.click(screen.getByRole("button",{name:"Border appearance"}));
    await user.click(screen.getByRole("button",{name:"0.5px"}));
    await user.click(screen.getByRole("checkbox",{name:"Background"}));
    await user.click(screen.getByRole("button",{name:"Stats"}));
    await user.click(screen.getByRole("checkbox",{name:"Volume"}));
    await user.click(screen.getByRole("button",{name:"Ok"}));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({width:0.75,rangeBorderWidth:0.5,rangeShowBorder:true,rangeShowBackground:false,statsFields:expect.objectContaining({volume:false})}));
    expect(getStyleDefaults().datepricerange).toMatchObject({rangeBorderWidth:0.5,rangeShowBackground:false});
  });

  it("pricerange Style tab has the checklist and Extend horizontally, not vertically (D3)", () => {
    renderDialog({
      id: "r1",
      type: "pricerange",
      time: 1000,
      price: 100,
      time2: 2000,
      price2: 90,
      color: "#2962ff",
    });
    expect(screen.getByLabelText("Volume")).toBeInTheDocument();
    expect(screen.getByLabelText("Border")).toBeInTheDocument();
    expect(screen.getByLabelText("Extend horizontally")).toBeInTheDocument();
    expect(screen.queryByLabelText("Extend vertically")).toBeNull();
  });

  it("Coordinates tab shows Bar rows for point-list ranges when resolvers are provided (D4)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(
      {
        id: "r1",
        type: "datepricerange",
        price: 100,
        price2: 101,
        color: "#2962ff",
        points: [
          { time: 1000, price: 100 },
          { time: 2000, price: 101 },
        ],
      },
      vi.fn(),
      undefined,
      {
        barIndexOf: (t) => (t === 1000 ? 76 : t === 2000 ? 161 : null),
        barTimeAt: (i) => (i === 76 ? 1000 : i === 161 ? 2000 : null),
      },
    );
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("Bar 1")).toHaveValue(76);
    expect(screen.getByLabelText("Bar 2")).toHaveValue(161);
    // Editing Bar 2 moves the second anchor (and its mirrored time2).
    await user.click(screen.getByLabelText("Bar 2"));
    fireEvent.change(screen.getByLabelText("Bar 2"), { target: { value: "76" } });
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({
      points: [
        { time: 1000, price: 100 },
        { time: 1000, price: 101 },
      ],
      time2: 1000,
    });
  });

  it("Label font size round-trips through Ok (D5)", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog({
      id: "r1",
      type: "datepricerange",
      time: 1000,
      price: 100,
      time2: 2000,
      price2: 90,
      color: "#2962ff",
    });
    await user.selectOptions(screen.getByLabelText("Label font size"), "24");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ rangeLabelFontSize: 24 });
  });
});

describe("position dialog (short position, drawings-recon 05)", () => {
  const shortPos: DrawingLine = {
    id: "p1",
    type: "position",
    side: "short",
    time: 1000,
    price: 100,
    time2: 2000,
    price2: 110,
    stopPrice: 110,
    targetPrice: 90,
    color: "#f23645",
  };

  it("titles the dialog 'Short position' with only Inputs, Style and Visibility tabs", () => {
    renderDialog(shortPos);
    expect(screen.getByRole("dialog", { name: "Short position settings" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Inputs" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Style" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Visibility" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Coordinates" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Text" })).toBeNull();
  });

  it("explains the mirrored level order in the Inputs hint", () => {
    renderDialog(shortPos);
    expect(screen.getByText("Short — stop must sit above the entry, target below it. Prices snap to whole ticks.")).toBeInTheDocument();
  });

  it("sets the target DOWN from the entry via its Ticks row", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(shortPos, vi.fn(), 0.01);
    const ticks = screen.getByLabelText("Profit level ticks");
    await user.clear(ticks);
    await user.type(ticks, "1500");
    await user.tab();
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ targetPrice: 85 }));
  });

  it("shows an inline error and does not patch a target above the entry", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderDialog(shortPos);
    expect(screen.getByRole("dialog", { name: "Short position settings" })).toBeInTheDocument();
    const profit = screen.getByLabelText("Profit level price");
    await user.clear(profit);
    await user.type(profit, "110");
    await user.tab();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ targetPrice: 90 }));
  });

  it("shows Text, Price labels and Stats on the Style tab — and no text-alignment controls", async () => {
    const user = userEvent.setup();
    renderDialog(shortPos);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    expect(screen.getByLabelText("Text color")).toBeInTheDocument();
    expect(screen.getByLabelText("Text font size")).toBeInTheDocument();
    expect(screen.getByLabelText("Price labels")).toBeInTheDocument();
    expect(screen.getByLabelText("Stats")).toBeInTheDocument();
    // Position labels are fixed-placement performance tags on TV: there is
    // no alignment to choose, so none is offered (standing alignment rule).
    expect(screen.queryByLabelText("Vertical alignment")).toBeNull();
    expect(screen.queryByLabelText("Horizontal alignment")).toBeNull();
  });
});

describe("dialog draft sync, staged templates, preview cleanup (H5/M5/M6)", () => {
  function renderFull(drawing: DrawingLine, onUpdate = vi.fn(), tickSize = 0.01) {
    return render(
      <DrawingSettingsDialog
        drawing={drawing}
        currentTf="15m"
        tickSize={tickSize}
        onUpdate={onUpdate}
        onRemove={vi.fn()}
        onClose={vi.fn()}
        onPreview={vi.fn()}
      />,
    );
  }

  it("H5: an external change syncs untouched fields but never overwrites a field the user touched", async () => {
    const user = userEvent.setup();
    const onUpdate = vi.fn();
    const base: DrawingLine = { ...trendline, color: "#2962ff", width: 2 };
    const { rerender } = renderFull(base, onUpdate);
    await user.click(screen.getByRole("tab", { name: "Text" }));
    await user.type(screen.getByPlaceholderText("Add text"), "QM");
    // The drawing changes underneath the open dialog (undo / remote merge).
    rerender(
      <DrawingSettingsDialog
        drawing={{ ...base, color: "#00ff00", width: 3 }}
        currentTf="15m"
        tickSize={0.01}
        onUpdate={onUpdate}
        onRemove={vi.fn()}
        onClose={vi.fn()}
        onPreview={vi.fn()}
      />,
    );
    // Touched text kept, untouched colour/width synced from the new drawing.
    expect(screen.getByPlaceholderText("Add text")).toHaveValue("QM");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0]?.[0]).toMatchObject({ text: "QM", color: "#00ff00", width: 2 });
  });

  it("H5: a touched field wins over an external change to the same field", async () => {
    const user = userEvent.setup();
    const onUpdate = vi.fn();
    const { rerender } = renderFull(trendline, onUpdate);
    await user.click(screen.getByRole("tab", { name: "Text" }));
    await user.type(screen.getByPlaceholderText("Add text"), "QM");
    rerender(
      <DrawingSettingsDialog
        drawing={{ ...trendline, text: "EXT" }}
        currentTf="15m"
        tickSize={0.01}
        onUpdate={onUpdate}
        onRemove={vi.fn()}
        onClose={vi.fn()}
        onPreview={vi.fn()}
      />,
    );
    expect(screen.getByPlaceholderText("Add text")).toHaveValue("QM");
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate.mock.calls[0]?.[0]).toMatchObject({ text: "QM" });
  });

  it("M5: deleting a template is staged — Cancel keeps it, Ok removes it", async () => {
    const user = userEvent.setup();
    localStorage.clear();
    const trend: DrawingLine = { id: "t1", type: "trendline", color: "#111111", price: 100 };
    saveTemplate("My trend", trend);
    expect(getTemplatesFor("trendline").map((t) => t.name)).toEqual(["My trend"]);
    const first = renderFull(trend);
    await user.selectOptions(screen.getByLabelText("Template") as HTMLSelectElement, "My trend");
    await user.click(screen.getByRole("button", { name: "Delete template" }));
    expect(getTemplatesFor("trendline").map((t) => t.name)).toEqual(["My trend"]);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(getTemplatesFor("trendline").map((t) => t.name)).toEqual(["My trend"]);
    first.unmount();
    renderFull(trend);
    await user.selectOptions(screen.getByLabelText("Template") as HTMLSelectElement, "My trend");
    await user.click(screen.getByRole("button", { name: "Delete template" }));
    await user.click(screen.getByRole("button", { name: "Ok" }));
    expect(getTemplatesFor("trendline")).toEqual([]);
  });

  it("M6: an abnormal unmount clears the live preview", () => {
    const onPreview = vi.fn();
    const { unmount } = render(
      <DrawingSettingsDialog
        drawing={trendline}
        currentTf="15m"
        tickSize={0.01}
        onUpdate={vi.fn()}
        onRemove={vi.fn()}
        onClose={vi.fn()}
        onPreview={onPreview}
      />,
    );
    expect(onPreview).toHaveBeenCalled();
    unmount();
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });
});

describe("stale row state (L1/L2)", () => {
  function renderFull(drawing: DrawingLine, onUpdate = vi.fn(), tickSize = 0.01) {
    return render(
      <DrawingSettingsDialog
        drawing={drawing}
        currentTf="15m"
        tickSize={tickSize}
        onUpdate={onUpdate}
        onRemove={vi.fn()}
        onClose={vi.fn()}
        onPreview={vi.fn()}
      />,
    );
  }

  it("L1: position tick inputs recompute when the entry price changes", () => {
    const position: DrawingLine = {
      id: "p1", type: "position", side: "long", price: 100,
      targetPrice: 101, stopPrice: 99, color: "#089981",
    } as DrawingLine;
    const { rerender } = renderFull(position);
    expect(screen.getByLabelText("Profit level ticks")).toHaveValue(100);
    expect(screen.getByLabelText("Stop level ticks")).toHaveValue(100);
    rerender(
      <DrawingSettingsDialog
        drawing={{ ...position, price: 100.5 }}
        currentTf="15m"
        tickSize={0.01}
        onUpdate={vi.fn()}
        onRemove={vi.fn()}
        onClose={vi.fn()}
        onPreview={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Profit level ticks")).toHaveValue(50);
    expect(screen.getByLabelText("Stop level ticks")).toHaveValue(150);
  });

  it("L2: adding a custom fib level shows it in the list", async () => {
    const user = userEvent.setup();
    const fib: DrawingLine = {
      id: "f1", type: "fibonacci", price: 100, time: 1000, price2: 90, time2: 2000, color: "#2962ff",
    };
    renderFull(fib);
    expect(screen.queryByLabelText("Show level 0.75")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Custom Fibonacci level"), "0.75");
    await user.click(screen.getByRole("button", { name: "Add level" }));
    expect(screen.getByLabelText("Show level 0.75")).toBeInTheDocument();
  });

  it("L2: removing a custom fib level externally drops it from the list", () => {
    const fib: DrawingLine = {
      id: "f1", type: "fibonacci", price: 100, time: 1000, price2: 90, time2: 2000, color: "#2962ff",
      fibLevels: [0, 0.236, 0.382, 0.5, 0.618, 0.75, 0.786, 1],
    };
    const { rerender } = renderFull(fib);
    expect(screen.getByLabelText("Show level 0.75")).toBeInTheDocument();
    rerender(
      <DrawingSettingsDialog
        drawing={{ ...fib, fibLevels: [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] }}
        currentTf="15m"
        tickSize={0.01}
        onUpdate={vi.fn()}
        onRemove={vi.fn()}
        onClose={vi.fn()}
        onPreview={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText("Show level 0.75")).not.toBeInTheDocument();
  });
});


it("restores a valid remembered tab and emits navigation without mutating drawing data", async () => {
  const user = userEvent.setup();
  const onUpdate = vi.fn();
  const onTabChange = vi.fn();
  render(<DrawingSettingsDialog drawing={{...trendline,type:"rectangle"}} currentTf="15m" initialTab="text" onTabChange={onTabChange} onUpdate={onUpdate} onRemove={vi.fn()} onClose={vi.fn()}/>);
  expect(screen.getByRole("tab",{name:"Text"})).toHaveAttribute("aria-selected","true");
  await user.click(screen.getByRole("tab",{name:"Coordinates"}));
  expect(onTabChange).toHaveBeenCalledWith("coordinates");
  expect(onUpdate).not.toHaveBeenCalled();
});


describe("durable last-used drawing defaults", () => {
  it("OK remembers a changed Fibonacci style without needing Set as default", async () => {
    const user=userEvent.setup();
    const fib:DrawingLine={...trendline,type:"fibonacci",fibLevels:[0,0.618,1]};
    const dialog=renderDialog(fib);
    const ratio=screen.getByLabelText("Ratio 0.618");
    await user.clear(ratio);
    await user.type(ratio,"0.91");
    await user.click(screen.getByRole("button",{name:"Ok"}));
    const saved=getStyleDefaults().fibonacci;
    expect(saved?.fibLevels).toEqual([0,0.91,1]);
    expect(saved?.fibLevelOrder).toContain(0.91);
    dialog.unmount();
    // There are no chart objects involved in reading the reusable default.
    renderDialog({...fib,id:"new",...getStyleDefaults().fibonacci});
    expect(screen.getByLabelText("Show level 0.91")).toBeChecked();
    expect(screen.queryByLabelText("Ratio 0.618")).not.toBeInTheDocument();
  });

  it("keeps existing defaults on Cancel, unchanged OK and geometry-only edits", async () => {
    const user=userEvent.setup();
    rememberDrawingStyle(trendline,{...trendline,color:"#ff0000"});
    const previous=getStyleDefaults().trendline;
    rememberDrawingStyle(trendline,{...trendline,price:123,time:3000});
    expect(getStyleDefaults().trendline).toEqual(previous);
    const dialog=renderDialog(trendline);
    await user.click(screen.getByRole("button",{name:"Ok"}));
    expect(getStyleDefaults().trendline).toEqual(previous);
    dialog.unmount();
    renderDialog(trendline);
    await user.click(screen.getByRole("button",{name:"Cancel"}));
    expect(getStyleDefaults().trendline).toEqual(previous);
  });
});

describe("Horizontal ray inspector", () => {
  const ray: DrawingLine = {...trendline,type:"horzray",points:[{price:100,time:1000}],time2:undefined,price2:undefined};
  it("persists the actual price-label checkbox and precision style",async()=>{
    const user=userEvent.setup();
    const {onUpdate}=renderDialog(ray);
    expect(screen.getByRole("dialog",{name:"Horizontal ray settings"})).toBeInTheDocument();
    const toggle=screen.getByRole("checkbox",{name:"Price label"});
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole("button",{name:"Line appearance"}));
    await user.click(screen.getByRole("button",{name:"0.5px"}));
    expect(screen.getByRole("button",{name:"0.5px"})).toHaveAttribute("aria-pressed","true");
    // Owner order (2 Dec 2026): the width range 0.75–2 covers 1 and 1.5,
    // so the 1.5px button exists — unpressed, since 0.5px was just picked.
    expect(screen.getByRole("button",{name:"1.5px"})).toHaveAttribute("aria-pressed","false");
    await user.click(screen.getByRole("button",{name:"Ok"}));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({showPriceLabels:false,width:0.5}));
    expect(getStyleDefaults().horzray).toMatchObject({showPriceLabels:false,width:0.5});
  });
  it("edits one anchor and updates the canonical point plus legacy mirrors",async()=>{
    const user=userEvent.setup();
    const {onUpdate}=renderDialog(ray,vi.fn(),undefined,{barIndexOf:t=>t===1000?10:20,barTimeAt:i=>i===20?2000:1000});
    await user.click(screen.getByRole("tab",{name:"Coordinates"}));
    expect(screen.queryByLabelText("Price 2")).toBeNull();
    fireEvent.change(screen.getByLabelText("Price 1"),{target:{value:"105"}});
    await user.click(screen.getByLabelText("Bar 1"));
    fireEvent.change(screen.getByLabelText("Bar 1"),{target:{value:"20"}});
    await user.click(screen.getByRole("button",{name:"Ok"}));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({price:105,time:2000,points:[{price:105,time:2000}]}));
  });
  it("wires text formatting and timeframe family visibility",async()=>{
    const user=userEvent.setup();
    const {onUpdate}=renderDialog(ray);
    await user.click(screen.getByRole("tab",{name:"Text"}));
    await user.type(screen.getByPlaceholderText("Add text"),"Entry");
    await user.selectOptions(screen.getByLabelText("Vertical alignment"),"top");
    await user.selectOptions(screen.getByLabelText("Horizontal alignment"),"right");
    await user.click(screen.getByTitle("Bold"));
    await user.click(screen.getByRole("tab",{name:"Visibility"}));
    await user.click(screen.getByRole("checkbox",{name:"Hours"}));
    expect(screen.getByLabelText("Hours from")).toBeDisabled();
    await user.click(screen.getByRole("button",{name:"Ok"}));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({text:"Entry",bold:true,textAlignV:"top",textAlignH:"right",visibilityRanges:{hoursOn:false}}));
  });
});

describe("separate long and short position defaults",()=>{
  it("preserves each side independently when a confirmed style changes",()=>{
    const long:DrawingLine={...trendline,type:"position",side:"long",accountSize:5000};
    const short:DrawingLine={...long,side:"short",accountSize:10000};
    rememberDrawingStyle(long,{...long,positionStopOpacity:0.2,accountSize:6000});
    rememberDrawingStyle(short,{...short,positionStopOpacity:0.19,accountSize:11000});
    expect(getStyleDefaults()["position:long"]).toMatchObject({accountSize:6000,positionStopOpacity:0.2});
    expect(getStyleDefaults()["position:short"]).toMatchObject({accountSize:11000,positionStopOpacity:0.19});
  });
  it("renders shared short-position visibility and applies the actual target tick direction",async()=>{
    const user=userEvent.setup();
    const short:DrawingLine={...trendline,type:"position",side:"short",price:100,targetPrice:90,stopPrice:110};
    const {onUpdate}=renderDialog(short,vi.fn(),0.01);
    const ticks=screen.getByLabelText("Profit level ticks");
    await user.clear(ticks);await user.type(ticks,"1500");await user.tab();
    await user.click(screen.getByRole("tab",{name:"Visibility"}));
    await user.click(screen.getByRole("checkbox",{name:"Hours"}));
    expect(screen.getByLabelText("Hours from")).toBeDisabled();
    await user.click(screen.getByRole("button",{name:"Ok"}));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({targetPrice:85,visibilityRanges:{hoursOn:false}}));
  });
});
