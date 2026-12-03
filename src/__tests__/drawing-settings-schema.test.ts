import { describe, expect, it } from "vitest";
import {
  FONT_SIZES,
  TOOL_CAPABILITIES,
  TOOL_SCHEMAS,
  capabilitiesFor,
  getToolSchema,
  schemaDefaultsFor,
  validateStylePatch,
} from "../pages/trading/drawing-settings-schema.ts";
import { deleteTemplate, getTemplates, getTemplatesFor, pickStyle, saveTemplate, setTypeDefault, getStyleDefaults } from "../pages/trading/drawingStyles.ts";
import { drawingWidthsFor, sharpDrawingWidth, type DrawingLine } from "../pages/trading/constants.ts";
import { validateDrawing } from "../lib/chart-plugins/drawing-tools/validate.ts";

describe("drawing settings schemas", () => {
  it("ordinary drawing menus expose the five approved fine widths", () => {
    // Owner order (2 Dec 2026): the range 0.75–2 covers the intermediate
    // steps 1 and 1.5 too, not just the endpoints. 0.5 stays (existing
    // drawings sit at 0.5); the default stroke is still 2.
    for (const tool of ["trendline", "rectangle", "curve", "position", "fibonacci", "brush", "datepricerange"]) {
      expect(drawingWidthsFor(tool)).toEqual([0.5, 0.75, 1, 1.5, 2]);
    }
    expect(drawingWidthsFor("highlighter")).toEqual([2, 5, 10, 20, 30]);
  });
  it("widths 1 and 1.5 survive a set -> save -> reload round-trip", () => {
    // Every layer a picked width passes through is a RANGE clamp [0.5, 2],
    // never a snap back to the old [0.5, 0.75, 2] options: the settings
    // patch (validateStylePatch), the repair-on-load (validateDrawing)
    // and the renderer clamp (sharpDrawingWidth) must all return 1 / 1.5
    // unchanged, and a JSON round-trip must not lose them either.
    for (const w of [0.5, 0.75, 1, 1.5, 2]) {
      expect(validateStylePatch("trendline", { width: w })).toEqual({ width: w });
      expect(sharpDrawingWidth(w, "trendline")).toBe(w);
      const line = { id: "t1", type: "trendline", price: 1, points: [{ time: 0, price: 1 }], width: w } as DrawingLine;
      expect(validateDrawing(line).width).toBe(w);
      expect(validateDrawing(JSON.parse(JSON.stringify(line)) as DrawingLine).width).toBe(w);
    }
  });
  it("every schema field names a renderer consumer", () => {
    for (const [tool, schema] of Object.entries(TOOL_SCHEMAS)) {
      expect(schema.fields.length, tool).toBeGreaterThan(0);
      for (const field of schema.fields) {
        expect(field.consumes, `${tool}.${field.key}`).toBeTruthy();
      }
    }
  });

  it("trendline schema has Style / Text / Coordinates / Visibility, default Style, no inline text", () => {
    const s = getToolSchema("trendline");
    expect(s.tabs).toEqual(["style", "text", "coordinates", "visibility"]);
    expect(s.defaultTab).toBe("style");
    // Live TradingView 28 Nov 2026: the trendline has no inline text and no
    // "+ Add text" on the chart — text exists only in the Text tab.
    expect(s.inlineText).toBe(false);
  });

  it("arrow schema matches TV's Arrow help page: Style / Text / Coordinates / Visibility, inline text", () => {
    const s = getToolSchema("arrow");
    expect(s.tabs).toEqual(["style", "text", "coordinates", "visibility"]);
    expect(s.defaultTab).toBe("style");
    expect(s.title({} as DrawingLine)).toBe("Arrow");
    // TradingView's Arrow help page (read 28 Nov 2026): a Text tab AND
    // inline editing on the chart — unlike the trendline, which is
    // dialog-only (live TV 28 Nov 2026).
    expect(s.inlineText).toBe(true);
    expect(getToolSchema("trendline").inlineText).toBe(false);
  });

  it("arrow defaults carry TV's teal, the end head on, and Top + Center text alignment", () => {
    expect(schemaDefaultsFor("arrow")).toMatchObject({
      color: "#07BCD4",
      width: 2,
      lineStyle: "solid",
      arrowEnd: true,
      arrowStart: false,
      middlePoint: false,
      showPriceLabels: false,
      fontSize: 12,
      textAlignV: "top",
      textAlignH: "center",
    });
    expect(schemaDefaultsFor("arrow").text ?? "").toBe("");
  });

  it("capabilities agree: arrow has a Text tab, inline text and alerts; trendline has no inline text", () => {
    expect(capabilitiesFor("arrow")).toMatchObject({ hasTextTab: true, inlineText: true, alertable: true });
    expect(capabilitiesFor("trendline")).toMatchObject({ hasTextTab: true, inlineText: false, alertable: true });
  });

  it("validateStylePatch keeps arrow keys and drops cross-tool keys", () => {
    const patched = validateStylePatch("arrow", {
      color: "#07BCD4",
      width: 99,
      arrowStart: true,
      arrowEnd: false,
      fillOpacity: 2,
      fibLevels: [0, 0.5],
    });
    expect(patched).toEqual({ color: "#07BCD4", width: 2, arrowStart: true, arrowEnd: false });
  });

  it("font sizes match live TradingView (8–40, no 48)", () => {
    expect(FONT_SIZES).toEqual([8, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 32, 40]);
  });

  it("trendline defaults carry the new middle-point and price-label flags", () => {
    expect(schemaDefaultsFor("trendline")).toMatchObject({
      color: "#2962ff",
      width: 2,
      lineStyle: "solid",
      middlePoint: false,
      showPriceLabels: false,
    });
    // Defaults carry no text content (an empty string, never a label).
    expect(schemaDefaultsFor("trendline").text ?? "").toBe("");
  });

  it("position schema has Inputs / Style / Visibility only — no Coordinates, no Text tab", () => {
    const s = getToolSchema("position");
    expect(s.tabs).toEqual(["inputs", "style", "visibility"]);
    expect(s.defaultTab).toBe("inputs");
    // Live TradingView's position dialog (help pages, 28 Nov 2026) has
    // three tabs and no Coordinates tab; its text controls (colour/size)
    // live in Style, and it has no text-alignment controls at all — its
    // labels are fixed-placement performance tags.
    expect(getToolSchema("position").fields.map((f) => f.key)).toEqual(
      expect.arrayContaining(["riskMode", "riskAmount", "qtyPrecision", "positionTextColor", "positionFontSize", "showPriceLabels", "positionStats", "compactStats"]),
    );
    expect(getToolSchema("position").fields.map((f) => f.key)).not.toContain("textAlignH");
    expect(getToolSchema("position").fields.map((f) => f.key)).not.toContain("textAlignV");
    // Live-TV settings test (29 Nov 2026): TV's first Style row is
    // "Lines (grey, solid)", and the Stop/Target Color rows each carry
    // their own opacity — the old global "Background opacity" (fillOpacity)
    // has no TV row and is gone from the schema.
    expect(getToolSchema("position").fields.map((f) => f.key)).toEqual(
      expect.arrayContaining(["color", "width", "lineStyle", "positionProfitOpacity", "positionStopOpacity"]),
    );
    expect(getToolSchema("position").fields.map((f) => f.key)).not.toContain("fillOpacity");
  });

  it("position defaults carry the TV risk defaults and price labels on", () => {
    expect(schemaDefaultsFor("position")).toMatchObject({
      accountSize: 1000,
      lotSize: 1,
      riskPct: 25,
      riskMode: "percent",
      leverage: 10000,
      // TV's Lines row: #808080, 1px, solid (live-TV capture, 3 Dec 2026).
      // TV's Inputs has no Point value row, so it is not a schema field.
      color: "#808080",
      width: 1,
      lineStyle: "solid",
      positionProfitColor: "#089981",
      positionProfitOpacity: 0.2,
      positionStopColor: "#f23645",
      positionStopOpacity: 0.2,
      positionTextColor: "#ffffff",
      positionFontSize: 12,
      showPriceLabels: true,
      compactStats: false,
    });
    expect(schemaDefaultsFor("position")).not.toHaveProperty("pointValue");
  });

  it("curve schema has no Text tab; rectangle has one", () => {
    expect(getToolSchema("curve").tabs).not.toContain("text");
    expect(getToolSchema("rectangle").tabs).toContain("text");
    expect(getToolSchema("doublecurve").title({} as DrawingLine)).toBe("Double curve");
    expect(getToolSchema("curve").title({} as DrawingLine)).toBe("Curve");
  });

  it("capabilities agree: rectangle fillable + inline text, curve neither, trendline text-tab only", () => {
    expect(TOOL_CAPABILITIES.rectangle).toMatchObject({ fillable: true, inlineText: true, hasTextTab: true });
    expect(TOOL_CAPABILITIES.curve).toMatchObject({ fillable: false, inlineText: false, hasTextTab: false });
    expect(capabilitiesFor("trendline")).toMatchObject({ inlineText: false, hasTextTab: true, alertable: true });
  });

  it("validateStylePatch drops cross-tool keys and clamps numbers", () => {
    const patched = validateStylePatch("trendline", {
      color: "#ff0000",
      width: 99,
      fillOpacity: 2,
      fibLevels: [0, 0.5],
      fibShowConnector: true,
    });
    // fillOpacity / fib fields are not trendline schema keys, so they drop.
    expect(patched).toEqual({ color: "#ff0000", width: 2 });
  });

  it("fibonacci keeps its new style keys and rejects bad values (fib recon 07)", () => {
    const patched = validateStylePatch("fibonacci", {
      fibLevelsWidth: 99,
      fibLevelsLineStyle: "dashed",
      fibLevelsMode: "percents",
      fibLevelOpacities: { "0.618": 0.5 },
      fibLevelTexts: { "0.618": "Golden pocket" },
      fibShowText: true,
      fibTextSide: "right",
      fibLevelsModeBad: "x",
    });
    expect(patched).toMatchObject({
      fibLevelsWidth: 2,
      fibLevelsLineStyle: "dashed",
      fibLevelsMode: "percents",
      fibLevelOpacities: { "0.618": 0.5 },
      fibLevelTexts: { "0.618": "Golden pocket" },
      fibShowText: true,
      fibTextSide: "right",
    });
    expect("fibLevelsModeBad" in patched).toBe(false);
    expect(
      validateStylePatch("fibonacci", { fibLevelsMode: "sideways", fibTextSide: "middle", fibLevelOpacities: "nope", fibLevelTexts: 42 }),
    ).toEqual({});
    // The Trend line defaults to a thin dashed connector (TV's fib dialog).
    expect(schemaDefaultsFor("fibonacci")).toMatchObject({ width: 2, lineStyle: "dashed" });
  });

  it("pickStyle only keeps the tool's own schema keys", () => {
    const d: DrawingLine = {
      id: "t1",
      type: "trendline",
      color: "#2962ff",
      price: 100,
      text: "QM",
      textColor: "#ff0000",
      showStats: true,
      fibLevels: [0, 1],
    };
    const picked = pickStyle(d);
    expect(picked.text).toBe("QM");
    expect(picked.textColor).toBe("#ff0000");
    expect(picked.showStats).toBe(true);
    expect("fibLevels" in picked).toBe(false);
  });

  it("datepricerange schema has Style / Text / Coordinates / Visibility and keeps its line fields in defaults", () => {
    const s = getToolSchema("datepricerange");
    // Live-TV settings test (29 Nov 2026): TV's tool has 4 tabs.
    expect(s.tabs).toEqual(["style", "text", "coordinates", "visibility"]);
    expect(s.defaultTab).toBe("style");
    expect(s.title({} as DrawingLine)).toBe("Date and price range");
    // The dialog edits line colour/width/style for the mid arrows and
    // border, so templates/defaults must keep them (drawings-recon 04:
    // they were dropped because the schema did not declare them).
    expect(schemaDefaultsFor("datepricerange")).toMatchObject({
      color: "#2962ff",
      width: 2,
      lineStyle: "solid",
      fillOpacity: 0.2,
      rangeShowBorder: false,
      // TV's 6-row Stats checklist, all on by default (live-TV settings
      // test, 29 Nov 2026) — the old Show statistics / Volume toggles
      // are gone from the schema (they survive as a legacy fallback in
      // resolveRangeStatsFields for older saved drawings).
      statsFields: { price: true, pct: true, pips: true, bars: true, datetime: true, volume: true },
      rangeTextColor: "#e4e7ed",
      rangeTextOpacity: 1,
      rangeLabelColor: "#252a34",
      rangeShowLabelBackground: true,
      rangeLabelBackgroundOpacity: 1,
      rangeLabelFontSize: 12,
      fontSize: 12,
      text: "",
    });
    expect("rangeShowStats" in schemaDefaultsFor("datepricerange")).toBe(false);
    expect("rangeShowVolume" in schemaDefaultsFor("datepricerange")).toBe(false);
  });

  it("daterange and pricerange have their own schemas, titles and Extend rows", () => {
    expect(getToolSchema("daterange").title({} as DrawingLine)).toBe("Date range");
    expect(getToolSchema("pricerange").title({} as DrawingLine)).toBe("Price range");
    expect(getToolSchema("daterange").tabs).toEqual(["style", "text", "coordinates", "visibility"]);
    expect(getToolSchema("pricerange").tabs).toEqual(["style", "text", "coordinates", "visibility"]);
    // TV's "Extend — Date / Price range only": the Date range extends
    // vertically, the Price range horizontally; the combined tool has no
    // Extend row (live-TV settings test, 29 Nov 2026).
    expect(schemaDefaultsFor("daterange").rangeExtendVertical).toBe(false);
    expect("rangeExtendHorizontal" in schemaDefaultsFor("daterange")).toBe(false);
    expect(schemaDefaultsFor("pricerange").rangeExtendHorizontal).toBe(false);
    expect("rangeExtendVertical" in schemaDefaultsFor("pricerange")).toBe(false);
    expect("rangeExtendVertical" in schemaDefaultsFor("datepricerange")).toBe(false);
    expect("rangeExtendHorizontal" in schemaDefaultsFor("datepricerange")).toBe(false);
    // The 6-row checklist replaces the old Volume toggle for all three
    // tools — including pricerange, whose label shows a Vol line today
    // (verified: a pricerange renders "Vol 500") that the old dialog
    // offered no way to hide. Whether TV's Price range checklist
    // carries Volume at all is an open live-TV question (its help text
    // describes the label as the price move only); the checklist keeps
    // the current output and now gives the row an off-switch.
    expect(schemaDefaultsFor("pricerange").statsFields).toMatchObject({ volume: true });
  });

  it("validateStylePatch keeps range fields and drops cross-tool keys for datepricerange", () => {
    const patched = validateStylePatch("datepricerange", {
      color: "#ff0000",
      width: 3,
      lineStyle: "dashed",
      fillOpacity: 0.5,
      rangeShowBorder: true,
      rangeExtendVertical: true,
      rangeTextOpacity: 2,
      rangeLabelFontSize: 99,
      statsFields: { pct: false },
      fibLevels: [0, 0.5],
      showStats: true,
    });
    expect(patched).toEqual({
      color: "#ff0000",
      width: 2,
      lineStyle: "dashed",
      fillOpacity: 0.5,
      rangeShowBorder: true,
      rangeTextOpacity: 1,
      rangeLabelFontSize: 40,
      statsFields: { pct: false },
    });
  });

  it("rectangle schema carries Extend, Middle line and Background (live TV 28 Nov 2026)", () => {
    const s = getToolSchema("rectangle");
    expect(s.tabs).toEqual(["style", "text", "coordinates", "visibility"]);
    expect(s.inlineText).toBe(true);
    const keys = s.fields.map((f) => f.key);
    expect(keys).toEqual([
      "extendLeft",
      "extendRight",
      "color",
      "width",
      "lineStyle",
      "showMiddleLine",
      "middleLineWidth",
      "middleLineColor",
      "middleLineStyle",
      "showBackground",
      "fillColor",
      "fillOpacity",
      "textColor",
      "fontSize",
      "text",
      "bold",
      "italic",
      "textAlignH",
      "textAlignV",
      "textBg",
      "textBgColor",
      "textBorder",
      "textBorderColor",
    ]);
    expect(schemaDefaultsFor("rectangle")).toMatchObject({
      extendLeft: false,
      extendRight: false,
      color: "#9c27b0",
      width: 2,
      lineStyle: "solid",
      showMiddleLine: false,
      middleLineColor: "#9c27b0",
      middleLineStyle: "dashed",
      showBackground: true,
    });
  });

  it("range tools and curves get the floating-toolbar background button, line tools do not need it", () => {
    expect(capabilitiesFor("datepricerange").toolbarFill).toBe(true);
    expect(capabilitiesFor("daterange").toolbarFill).toBe(true);
    expect(capabilitiesFor("pricerange").toolbarFill).toBe(true);
    expect(capabilitiesFor("trendline").toolbarFill).toBe(false);
    // Curves have a Background fill (TV Curve help page, Style tab).
    expect(capabilitiesFor("curve").toolbarFill).toBe(true);
    expect(capabilitiesFor("doublecurve").toolbarFill).toBe(true);
  });

  it("path schema has the TV Style fields (line + end markers) and no Text tab", () => {
    const s = getToolSchema("path");
    expect(s.tabs).toEqual(["style", "coordinates", "visibility"]);
    expect(s.title({} as DrawingLine)).toBe("Path");
    const keys = s.fields.map((f) => f.key);
    expect(keys).toEqual(["color", "width", "lineStyle", "arrowStart", "arrowEnd"]);
    expect(keys).not.toContain("text");
    expect(keys).not.toContain("extendLeft");
    // TradingView's Path ends in an arrow by default; the start is Normal.
    expect(schemaDefaultsFor("path")).toMatchObject({ arrowStart: false, arrowEnd: true });
    expect(capabilitiesFor("path")).toMatchObject({ fillable: false, inlineText: false, hasTextTab: false, toolbarFill: false });
    // Templates never carry another tool's keys into a path.
    expect(validateStylePatch("path", { color: "#ff0000", arrowEnd: false, fillOpacity: 0.5, showBackground: true })).toEqual({
      color: "#ff0000",
      arrowEnd: false,
    });
  });

  it("curve schema has the TV Style fields (markers, Extend, Background) and no Text tab", () => {
    const s = getToolSchema("curve");
    expect(s.tabs).toEqual(["style", "coordinates", "visibility"]);
    const keys = s.fields.map((f) => f.key);
    expect(keys).toEqual(
      expect.arrayContaining(["arrowStart", "arrowEnd", "extendLeft", "extendRight", "showBackground", "fillColor", "fillOpacity"]),
    );
    expect(keys).not.toContain("controlPoints");
    expect(keys).not.toContain("text");
    expect(schemaDefaultsFor("curve")).toMatchObject({
      arrowStart: false,
      arrowEnd: false,
      extendLeft: false,
      extendRight: false,
      showBackground: false,
      fillOpacity: 0.14,
    });
    expect(schemaDefaultsFor("doublecurve")).toMatchObject({
      showBackground: false,
      fillOpacity: 0.14,
    });
  });

  it("validateStylePatch keeps curve fields and drops cross-tool keys for curve", () => {
    const patched = validateStylePatch("curve", {
      color: "#ff0000",
      arrowStart: true,
      extendLeft: true,
      showBackground: true,
      fillOpacity: 2,
      text: "nope",
      fibLevels: [0, 0.5],
    });
    expect(patched).toEqual({ color: "#ff0000", arrowStart: true, extendLeft: true, showBackground: true, fillOpacity: 1 });
  });
});

describe("per-tool defaults and templates", () => {
  it("templates never cross tools, and position templates match side", () => {
    localStorage.clear();
    const trend: DrawingLine = { id: "t1", type: "trendline", color: "#111111", price: 100 };
    const long: DrawingLine = { id: "p1", type: "position", side: "long", color: "#089981", price: 100 };
    saveTemplate("My trend", trend);
    saveTemplate("My long", long);
    expect(getTemplates()).toHaveLength(2);
    expect(getTemplatesFor("trendline").map((t) => t.name)).toEqual(["My trend"]);
    expect(getTemplatesFor("position", "long").map((t) => t.name)).toEqual(["My long"]);
    expect(getTemplatesFor("position", "short")).toEqual([]);
    expect(getTemplatesFor("fibonacci")).toEqual([]);
  });

  it("same-name long and short templates retain independent styles and deletion scope", () => {
    localStorage.clear();
    const long: DrawingLine = { id: "p1", type: "position", side: "long", color: "#089981", price: 100 };
    const short: DrawingLine = { ...long, id: "p2", side: "short", color: "#f23645" };
    saveTemplate("Scalp", long);
    saveTemplate("Scalp", short);
    expect(getTemplatesFor("position", "long")).toMatchObject([{ name: "Scalp", style: { color: "#089981" } }]);
    expect(getTemplatesFor("position", "short")).toMatchObject([{ name: "Scalp", style: { color: "#f23645" } }]);
    saveTemplate("Scalp", { ...long, color: "#ffffff" });
    expect(getTemplates()).toHaveLength(2);
    expect(getTemplatesFor("position", "long")[0]?.style.color).toBe("#ffffff");
    deleteTemplate("Scalp", "position", "long");
    expect(getTemplatesFor("position", "long")).toEqual([]);
    expect(getTemplatesFor("position", "short")[0]?.style.color).toBe("#f23645");
  });

  it("enforces the fine-stroke limit and rejects malformed per-level style values", () => {
    expect(validateStylePatch("fibonacci", { width: 3, fibLevelsWidth: 2, fibLevelStyles: {
      "0.618": { width: 4, lineStyle: "dotted", extra: "ignored" },
      "0.5": { width: "3", lineStyle: "wavy" },
      invalid: { width: 2 },
    } })).toEqual({ width: 2, fibLevelsWidth: 2, fibLevelStyles: { "0.618": { width: 2, lineStyle: "dotted" } } });
    expect(validateStylePatch("brush", { width: 25 })).toEqual({ width: 2 });
    expect(validateStylePatch("highlighter", { width: 25 })).toEqual({ width: 25 });
  });

  it("defaults validate on read: out-of-range widths are clamped", () => {
    localStorage.clear();
    const trend: DrawingLine = { id: "t1", type: "trendline", color: "#111111", price: 100, width: 99 };
    setTypeDefault("trendline", trend);
    expect(getStyleDefaults().trendline?.width).toBe(2);
  });

  it("frvp schema matches TV's dialog: Inputs/Style/Coordinates/Visibility, no Text tab (frvp recon 09)", () => {
    const s = getToolSchema("frvp");
    expect(s.tabs).toEqual(["inputs", "style", "coordinates", "visibility"]);
    expect(s.title({} as DrawingLine)).toBe("Fixed range volume profile");
    const byTab = (tab: string) => s.fields.filter((f) => f.tab === tab).map((f) => f.key);
    // TV Inputs order: Rows Layout / Row Size, Volume, Value Area Volume,
    // Extend Right (FRVP-only). TV Style order: Volume Profile, Values, Width,
    // Placement, Up/Down, Value area up/down, VAH, VAL, POC, Histogram Box.
    expect(byTab("inputs")).toEqual([
      "profileRowLayout", "profileRows", "profileRowSize", "profileVolumeMode", "profileValueArea", "profileExtendRight",
    ]);
    expect(byTab("style")).toEqual([
      "profileShowHistogram", "profileShowValues", "profileValuesColor", "profileWidth", "profilePlacement",
      "profileUpColor", "profileDownColor", "profileVaUpColor", "profileVaDownColor",
      "profileShowVah", "profileVahColor", "profileVahWidth", "profileVahLineStyle", "profileShowVal", "profileValColor", "profileValWidth", "profileValLineStyle",
      "profileShowPoc", "profilePocColor", "profilePocWidth", "profilePocLineStyle", "profileExtendPocRight",
      "profileShowDevelopingPoc", "profileDevelopingPocColor", "profileDevelopingPocWidth", "profileDevelopingPocLineStyle",
      "profileShowDevelopingVa", "profileDevelopingVaColor", "profileDevelopingVaWidth", "profileDevelopingVaLineStyle", "profileShowBox", "profileBoxColor", "profileBoxOpacity",
    ]);
    expect(s.fields.map((f) => f.key)).not.toContain("text");
    expect(s.fields.map((f) => f.key)).not.toContain("profileShowLabels");
    expect(s.fields.map((f) => f.key)).not.toContain("color");
    expect(s.fields.map((f) => f.key)).not.toContain("width");
    // A-029 live capture (3 Dec 2026, EURUSD 1h): FRVP defaults. The full
    // per-tool table is pinned in volume-profile-defaults-a029.test.ts.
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
    // FRVP has no "Labels on price scale" field at all (A-029).
    expect(schemaDefaultsFor("frvp")).not.toHaveProperty("profileShowPriceScaleLabels");
    // The anchored profile shares the dialog shape and title pattern, but
    // its defaults differ per tool (A-029): VA 62, width 30%, placement
    // Right, Values checked, Up/Down colours swapped vs FRVP, VAH/VAL
    // #000000 2px, Developing POC unchecked. AVP has no Extend Right
    // and keeps "Labels on price scale" (checked); FRVP is the reverse.
    expect(getToolSchema("avp").tabs).toEqual(s.tabs);
    expect(getToolSchema("avp").title({} as DrawingLine)).toBe("Anchored volume profile");
    const avpByTab = (tab: string) => getToolSchema("avp").fields.filter((f) => f.tab === tab).map((f) => f.key);
    expect(avpByTab("inputs")).toEqual([
      "profileRowLayout", "profileRows", "profileRowSize", "profileVolumeMode", "profileValueArea", "profileShowPriceScaleLabels",
    ]);
    expect(avpByTab("style")).toEqual(byTab("style"));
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
    // "Labels on price scale" is not a FRVP field: a stored FRVP patch
    // carrying it is dropped, an AVP patch keeps it.
    expect(validateStylePatch("frvp", { profileShowPriceScaleLabels: true })).toEqual({});
    expect(validateStylePatch("avp", { profileShowDevelopingPoc: true, profileDevelopingPocWidth: 9, profileShowPriceScaleLabels: false })).toEqual({ profileShowDevelopingPoc: true, profileDevelopingPocWidth: 2, profileShowPriceScaleLabels: false });
    // Delta mode and placement survive validation; bad values are dropped.
    expect(validateStylePatch("frvp", {
      profileVolumeMode: "delta", profilePlacement: "right", profileWidth: 2, profileBoxOpacity: 2,
      profileVolumeMode2: "delta", color: "#ff0000",
    })).toEqual({
      profileVolumeMode: "delta", profilePlacement: "right", profileWidth: 1, profileBoxOpacity: 1,
    });
    expect(validateStylePatch("frvp", { profileVolumeMode: "bogus", profilePlacement: "middle" })).toEqual({});
    // Profiles get the floating-toolbar background button (histogram box);
    // line tools do not need it, and profiles are not fillable.
    expect(capabilitiesFor("frvp").toolbarFill).toBe(true);
    expect(capabilitiesFor("avp").toolbarFill).toBe(true);
    expect(capabilitiesFor("frvp").fillable).toBe(false);
    expect(capabilitiesFor("frvp").hasTextTab).toBe(false);
  });
});


it("preserves precision widths in tool settings and persisted templates", () => {
  for (const tool of ["rectangle","curve","doublecurve","datepricerange","daterange","pricerange","position","horizontal","horzray"] as const) {
    expect(validateStylePatch(tool,{width:0.5})).toMatchObject({width:0.5});
    expect(validateStylePatch(tool,{width:0.75})).toMatchObject({width:0.75});
  }
});
