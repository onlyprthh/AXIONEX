import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DrawingSettingsDialog } from "../pages/trading/DrawingToolsOverlay.tsx";
import { getToolSchema, schemaDefaultsFor, validateStylePatch } from "../pages/trading/drawing-settings-schema.ts";
import { calculateVolumeProfile, profileValueAreaFor } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

/**
 * A-029 dialog rebuild (live TradingView capture, 3 Dec 2026, EURUSD 1h):
 * FRVP and AVP share the dialog shape — 4 tabs, same controls in the
 * same order — but the DEFAULTS are per-tool and differ in almost every
 * row. Row Size stays 24 rows (our 24 rows match TV's visible rows
 * exactly; TV's "100" carries no unit and is NOT a row count).
 *
 * INFERRED defaults (capture marks them unreadable — pinned here only so
 * a later change is deliberate, not as verified TV values): FRVP Values
 * colour #000000; FRVP Developing VA #26c6da 1px Solid; AVP Developing
 * POC #000000 2px Solid; AVP Developing VA #26c6da 2px Solid; all line
 * widths (1st of 4 ≈ 1px, 2nd of 4 ≈ 2px — the TV pickers carry no
 * numeric labels).
 */

beforeEach(() => { localStorage.clear(); });

const frvp: DrawingLine = {
  id: "v1",
  type: "frvp",
  time: 1000,
  price: 100,
  time2: 2000,
  price2: 50,
  color: "#57b7a5",
};

const avp: DrawingLine = {
  id: "v2",
  type: "avp",
  time: 1000,
  price: 100,
  color: "#57b7a5",
};

function renderDialog(
  drawing: DrawingLine,
  onUpdate = vi.fn(),
  bars?: { barIndexOf: (time: number) => number | null; barTimeAt: (index: number) => number | null },
) {
  const view = render(
    <DrawingSettingsDialog
      drawing={drawing}
      currentTf="15m"
      barIndexOf={bars?.barIndexOf}
      barTimeAt={bars?.barTimeAt}
      onUpdate={onUpdate}
      onRemove={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  return { ...view, onUpdate };
}

/** Colour inputs normalise hex to lowercase; compare case-insensitively. */
function colour(label: string): string {
  return (screen.getByLabelText(label) as HTMLInputElement).value.toLowerCase();
}

function num(label: string): string {
  return (screen.getByLabelText(label) as HTMLInputElement).value;
}

function checked(label: string): boolean {
  return (screen.getByLabelText(label) as HTMLInputElement).checked;
}

describe("A-029 schema defaults are per-tool (FRVP vs AVP)", () => {
  it("both tools have Inputs / Style / Coordinates / Visibility and no Text tab", () => {
    for (const type of ["frvp", "avp"] as const) {
      expect(getToolSchema(type).tabs).toEqual(["inputs", "style", "coordinates", "visibility"]);
    }
  });

  it("FRVP factory defaults match the requested 70% VA and 30% width", () => {
    expect(schemaDefaultsFor("frvp")).toMatchObject({
      profileRowLayout: "rows",
      profileRows: 24,
      profileVolumeMode: "upDown",
      profileValueArea: 70,
      profileShowHistogram: true,
      profileShowValues: false,
      profileValuesColor: "#787b86",
      profileWidth: 0.3,
      profilePlacement: "left",
      profileUpColor: "#2962ff80",
      profileDownColor: "#ff980080",
      profileVaUpColor: "#2962ffd9",
      profileVaDownColor: "#ff9800d9",
      profileShowVah: true,
      profileVahColor: "#2962ff",
      profileVahWidth: 1,
      profileVahLineStyle: "solid",
      profileShowVal: true,
      profileValColor: "#2962ff",
      profileValWidth: 1,
      profileValLineStyle: "solid",
      profileShowPoc: true,
      profilePocColor: "#f23645",
      profilePocWidth: 2,
      profilePocLineStyle: "solid",
      profileExtendPocRight: false,
      profileShowDevelopingPoc: false,
      profileDevelopingPocColor: "#f23645",
      profileDevelopingPocWidth: 1,
      profileDevelopingPocLineStyle: "solid",
      profileShowDevelopingVa: false,
      profileDevelopingVaColor: "#2962ff",
      profileDevelopingVaWidth: 1,
      profileDevelopingVaLineStyle: "solid",
      profileShowBox: true,
      profileBoxColor: "#2962ff",
      profileBoxOpacity: 0.08,
      profileExtendRight: false,
    });
    expect(schemaDefaultsFor("frvp")).not.toHaveProperty("profileShowPriceScaleLabels");
  });

  it("AVP factory defaults match the requested 70% VA and 30% width", () => {
    expect(schemaDefaultsFor("avp")).toMatchObject({
      profileRowLayout: "rows",
      profileRows: 24,
      profileVolumeMode: "upDown",
      profileValueArea: 70,
      profileShowHistogram: true,
      profileShowValues: false,
      profileValuesColor: "#787b86",
      profileWidth: 0.3,
      profilePlacement: "left",
      profileUpColor: "#2962ff80",
      profileDownColor: "#ff980080",
      profileVaUpColor: "#2962ffd9",
      profileVaDownColor: "#ff9800d9",
      profileShowVah: true,
      profileVahColor: "#2962ff",
      profileVahWidth: 1,
      profileVahLineStyle: "solid",
      profileShowVal: true,
      profileValColor: "#2962ff",
      profileValWidth: 1,
      profileValLineStyle: "solid",
      profileShowPoc: true,
      profilePocColor: "#f23645",
      profilePocWidth: 2,
      profilePocLineStyle: "solid",
      profileExtendPocRight: false,
      profileShowDevelopingPoc: false,
      profileDevelopingPocColor: "#f23645",
      profileDevelopingPocWidth: 1,
      profileDevelopingPocLineStyle: "solid",
      profileShowDevelopingVa: false,
      profileDevelopingVaColor: "#2962ff",
      profileDevelopingVaWidth: 1,
      profileDevelopingVaLineStyle: "solid",
      profileShowBox: true,
      profileBoxColor: "#2962ff",
      profileBoxOpacity: 0.08,
      profileShowPriceScaleLabels: true,
    });
    expect(schemaDefaultsFor("avp")).not.toHaveProperty("profileExtendRight");
  });

  it("validation drops the per-tool-only keys on the wrong tool", () => {
    expect(validateStylePatch("frvp", { profileShowPriceScaleLabels: true })).toEqual({});
    expect(validateStylePatch("avp", { profileExtendRight: true })).toEqual({});
    expect(validateStylePatch("avp", { profileShowPriceScaleLabels: false })).toEqual({ profileShowPriceScaleLabels: false });
    expect(validateStylePatch("frvp", { profileExtendRight: true })).toEqual({ profileExtendRight: true });
  });
});

describe("A-029 computation fallback: an AVP with no stored VA computes at 62, FRVP at 60", () => {
  it("profileValueAreaFor resolves per tool and stored values win", () => {
    expect(profileValueAreaFor(avp)).toBe(62);
    expect(profileValueAreaFor(frvp)).toBe(60);
    expect(profileValueAreaFor({ ...avp, profileValueArea: 70 })).toBe(70);
    expect(profileValueAreaFor({ ...frvp, profileValueArea: 55 })).toBe(55);
  });

  it("an unstated AVP computes the same value area as a stored-62 AVP, and a different one from 60", () => {
    // Ten bars, one per price row, equal volume: 60% of the volume is 6
    // rows, 62% is 7 — so the two defaults must give different VA bounds.
    const bars = Array.from({ length: 10 }, (_, i) => ({
      time: 1000 + i * 60,
      open: 100 + i + 0.2, high: 101 + i, low: 100 + i, close: 100 + i + 0.8,
      volume: 100,
    }));
    const at = (va: number) => calculateVolumeProfile(bars, 10, va, 0.01);
    const unstatedAvp = at(profileValueAreaFor(avp));
    const stored62 = at(62);
    const stored60 = at(60);
    expect(unstatedAvp).toEqual(stored62);
    expect(unstatedAvp.kind).toBe("profile");
    expect(stored60.kind).toBe("profile");
    if (unstatedAvp.kind === "profile" && stored60.kind === "profile") {
      expect([unstatedAvp.profile.vaHighPrice, unstatedAvp.profile.vaLowPrice]).not.toEqual(
        [stored60.profile.vaHighPrice, stored60.profile.vaLowPrice],
      );
    }
  });
});

describe("A-029 dialog shows the per-tool defaults for a new drawing", () => {
  it("FRVP Inputs: VA 60, Row size 24, Extend Right present unchecked, no Labels row", () => {
    renderDialog(frvp);
    expect(num("Value area volume")).toBe("60");
    expect(num("Row size")).toBe("24");
    expect(checked("Extend right")).toBe(false);
    expect(screen.queryByLabelText("Labels on price scale")).toBeNull();
  });

  it("AVP Inputs: VA 62, Row size 24, no Extend Right, Labels present checked", () => {
    renderDialog(avp);
    expect(num("Value area volume")).toBe("62");
    expect(num("Row size")).toBe("24");
    expect(screen.queryByLabelText("Extend right")).toBeNull();
    expect(checked("Labels on price scale")).toBe(true);
  });

  it("FRVP Style: width 70, Left, Values off, Up black / Down blue, VA rows darker, VAH/VAL 1px, POC 2px, box 5%", async () => {
    const user = userEvent.setup();
    renderDialog(frvp);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    expect(num("Width (% of the box)")).toBe("70");
    expect((screen.getByLabelText("Placement") as HTMLSelectElement).value).toBe("left");
    expect(checked("Values")).toBe(false);
    expect(colour("Values color")).toBe("#000000");
    expect(colour("Up volume")).toBe("#000000");
    expect(num("Up volume opacity")).toBe("0.5");
    expect(colour("Down volume")).toBe("#0c3299");
    expect(num("Down volume opacity")).toBe("0.5");
    expect(colour("Value area up")).toBe("#222222");
    expect(num("Value area up opacity")).toBe("0.75");
    expect(colour("Value area down")).toBe("#0c3299");
    expect(num("Value area down opacity")).toBe("0.75");
    expect(colour("VAH color")).toBe("#0f0f0f");
    expect(num("VAH width")).toBe("1");
    expect(colour("VAL color")).toBe("#0f0f0f");
    expect(num("VAL width")).toBe("1");
    expect(colour("POC color")).toBe("#801922");
    expect(num("POC width")).toBe("2");
    expect(checked("Developing POC")).toBe(true);
    expect(colour("Developing POC color")).toBe("#0f0f0f");
    expect(num("Developing POC width")).toBe("1");
    expect(checked("Developing VA")).toBe(false);
    expect(colour("Developing VA color")).toBe("#26c6da");
    expect(num("Developing VA width")).toBe("1");
    expect(colour("Histogram box")).toBe("#26c6da");
    expect(num("Histogram box opacity")).toBe("0.05");
  });

  it("AVP Style: width 30, Right, Values on, Up blue / Down black (swapped), VAH/VAL/POC 2px, Dev POC off", async () => {
    const user = userEvent.setup();
    renderDialog(avp);
    await user.click(screen.getByRole("tab", { name: "Style" }));
    expect(num("Width (% of the box)")).toBe("30");
    expect((screen.getByLabelText("Placement") as HTMLSelectElement).value).toBe("right");
    expect(checked("Values")).toBe(true);
    expect(colour("Values color")).toBe("#000000");
    expect(colour("Up volume")).toBe("#0c3299");
    expect(num("Up volume opacity")).toBe("0.5");
    expect(colour("Down volume")).toBe("#000000");
    expect(num("Down volume opacity")).toBe("0.5");
    expect(colour("Value area up")).toBe("#0c3299");
    expect(num("Value area up opacity")).toBe("0.75");
    expect(colour("Value area down")).toBe("#222222");
    expect(num("Value area down opacity")).toBe("0.75");
    expect(colour("VAH color")).toBe("#000000");
    expect(num("VAH width")).toBe("2");
    expect(colour("VAL color")).toBe("#000000");
    expect(num("VAL width")).toBe("2");
    expect(colour("POC color")).toBe("#801922");
    expect(num("POC width")).toBe("2");
    expect(checked("Developing POC")).toBe(false);
    expect(colour("Developing POC color")).toBe("#000000");
    expect(num("Developing POC width")).toBe("2");
    expect(checked("Developing VA")).toBe(false);
    expect(colour("Developing VA color")).toBe("#26c6da");
    expect(num("Developing VA width")).toBe("2");
    expect(colour("Histogram box")).toBe("#26c6da");
    expect(num("Histogram box opacity")).toBe("0.05");
  });

  it("Coordinates: FRVP shows #1 and #2 (bar); AVP shows only #1 (bar)", async () => {
    const user = userEvent.setup();
    const bars = { barIndexOf: (time: number) => time, barTimeAt: (index: number) => index };
    renderDialog(frvp, undefined, bars);
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("#1 (bar)")).toBeInTheDocument();
    expect(screen.getByLabelText("#2 (bar)")).toBeInTheDocument();
  });

  it("Coordinates: AVP shows only #1 (bar)", async () => {
    const user = userEvent.setup();
    const bars = { barIndexOf: (time: number) => time, barTimeAt: (index: number) => index };
    renderDialog(avp, undefined, bars);
    await user.click(screen.getByRole("tab", { name: "Coordinates" }));
    expect(screen.getByLabelText("#1 (bar)")).toBeInTheDocument();
    expect(screen.queryByLabelText("#2 (bar)")).toBeNull();
  });

  it("does NOT rewrite a stored drawing's own settings: old values display as stored", async () => {
    const user = userEvent.setup();
    const stored: DrawingLine = {
      ...frvp,
      profileValueArea: 70,
      profileWidth: 0.5,
      profileUpColor: "#57b7a5",
      profileShowValues: true,
      profileBoxOpacity: 0.06,
    };
    renderDialog(stored);
    expect(num("Value area volume")).toBe("70");
    await user.click(screen.getByRole("tab", { name: "Style" }));
    expect(num("Width (% of the box)")).toBe("50");
    expect(colour("Up volume")).toBe("#57b7a5");
    expect(checked("Values")).toBe(true);
    expect(num("Histogram box opacity")).toBe("0.06");
  });

  it("Apply defaults writes the new factory defaults into the draft", async () => {
    const { onUpdate } = renderDialog({ ...frvp, profileValueArea: 70 });
    fireEvent.change(screen.getByLabelText("Template"), { target: { value: "__defaults__" } });
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        profileValueArea: 70, profileWidth: 0.3, profilePlacement: "left",
        profileShowValues: false, profileUpColor: "#2962ff80", profileDownColor: "#ff980080",
        profilePocColor: "#f23645", profilePocWidth: 2, profileShowDevelopingPoc: false,
        profileBoxColor: "#2962ff", profileBoxOpacity: 0.08,
      }),
    );
  });
});
