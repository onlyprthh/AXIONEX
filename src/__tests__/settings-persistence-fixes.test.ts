import { describe, expect, it } from "vitest";
import {
  CONTENT_FIELD_KEYS,
  NUMERIC_CLAMPS,
  numericClampFor,
  TOOL_SCHEMAS,
  getToolSchema,
  schemaDefaultsFor,
  styleFieldKeysFor,
  validateStylePatch,
} from "../pages/trading/drawing-settings-schema.ts";
import { pickStyle } from "../pages/trading/drawingStyles.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

describe("settings / persistence fixes: schemas, defaults, templates", () => {
  it("H2: pickStyle round-trips every schema default for every tool", () => {
    for (const [tool, schema] of Object.entries(TOOL_SCHEMAS)) {
      const defaults = schemaDefaultsFor(tool as DrawingLine["type"]);
      expect(Object.keys(defaults).length, `${tool}: schema has defaults`).toBeGreaterThan(0);
      const drawing = { id: "t", type: tool, price: 100, ...defaults } as DrawingLine;
      const picked = pickStyle(drawing) as Record<string, unknown>;
      for (const [key, value] of Object.entries(defaults)) {
        // Content keys are per-drawing content, not style (A-039): the
        // schema still declares them (the dialog's Text tab), but a saved
        // default never carries them into a new drawing.
        if (CONTENT_FIELD_KEYS.has(key)) {
          expect(picked, `${tool}.${key}`).not.toHaveProperty(key);
          continue;
        }
        expect(picked[key], `${tool}.${key}`).toEqual(value);
      }
      // And the picked keys are exactly the schema's keys (nothing extra).
      for (const key of Object.keys(picked)) {
        expect(schema.fields.map((f) => f.key), `${tool}.${key}`).toContain(key);
      }
    }
  });

  it("H2: pickStyle keeps the previously dropped position / fib / text fields", () => {
    const position = {
      id: "p", type: "position", side: "long", price: 100,
      accountSize: 5000, lotSize: 2, riskPct: 10, riskMode: "amount", riskAmount: 50,
      leverage: 500, pointValue: 10, qtyPrecision: 2, positionTextColor: "#123456",
      positionFontSize: 14, positionStats: ["a"], compactStats: true,
    } as unknown as DrawingLine;
    expect(pickStyle(position)).toMatchObject({
      accountSize: 5000, lotSize: 2, riskPct: 10, riskMode: "amount", riskAmount: 50,
      leverage: 500, qtyPrecision: 2, positionTextColor: "#123456",
      positionFontSize: 14, positionStats: ["a"], compactStats: true,
    });
    // Point value is not a schema field (TV's Inputs has no such row, A-029
    // part 6), so templates/defaults no longer carry it — a stored drawing
    // keeps its own value for the sizing math.
    expect(pickStyle(position)).not.toHaveProperty("pointValue");
    const fib = {
      id: "f", type: "fibonacci", price: 100, price2: 90,
      fibLevelsWidth: 3, fibLevelsLineStyle: "dashed", fibLevelOpacities: { "0.618": 0.5 },
      fibLevelTexts: { "0.618": "golden" }, fibLevelStyles: { "0.618": { width: 3 } },
      fibShowText: false, fibTextSide: "right", fibShowBackground: false, fibLabelFontSize: 16,
      extendLeft: true, extendRight: true,
    } as unknown as DrawingLine;
    expect(pickStyle(fib)).toMatchObject({
      fibLevelsWidth: 2, fibLevelsLineStyle: "dashed", fibLevelOpacities: { "0.618": 0.5 },
      fibLevelStyles: { "0.618": { width: 2 } },
      fibShowText: false, fibTextSide: "right", fibShowBackground: false, fibLabelFontSize: 16,
      extendLeft: true, extendRight: true,
    });
    // A-039: per-level label strings are content, not style — the level
    // styling rides the default, the custom texts do not.
    expect(pickStyle(fib)).not.toHaveProperty("fibLevelTexts");
    const rect = {
      id: "r", type: "rectangle", price: 100,
      textBg: true, textBgColor: "#112233", textBorder: true, textBorderColor: "#445566",
    } as unknown as DrawingLine;
    expect(pickStyle(rect)).toMatchObject({
      textBg: true, textBgColor: "#112233", textBorder: true, textBorderColor: "#445566",
    });
    const range = {
      id: "g", type: "daterange", price: 100, rangeLabelFontSize: 18,
    } as unknown as DrawingLine;
    expect(pickStyle(range)).toMatchObject({ rangeLabelFontSize: 18 });
  });

  it("H3: fibextension has a full schema mirroring fibonacci", () => {
    const ext = getToolSchema("fibextension");
    const fib = getToolSchema("fibonacci");
    expect(ext.title({} as DrawingLine)).toBe("Fib extension");
    expect(ext.tabs).toEqual(fib.tabs);
    expect(ext.fields.map((f) => f.key)).toEqual(fib.fields.map((f) => f.key));
    // Templates/defaults keep the level settings instead of dropping them.
    expect(validateStylePatch("fibextension", {
      fibLevelsWidth: 3, fibLevels: [0, 1, 1.618], fibLevelColors: { "1": "#ff0000" },
      fibShowText: false, color: "#2962ff", width: 1, lineStyle: "dashed",
    })).toMatchObject({
      fibLevelsWidth: 2, fibLevels: [0, 1, 1.618], fibLevelColors: { "1": "#ff0000" },
      fibShowText: false, color: "#2962ff", width: 1, lineStyle: "dashed",
    });
    expect(styleFieldKeysFor("fibextension")).toContain("fibLevels");
  });

  it("M10: text alignment defaults match the 28 Nov live records, and textColor has a per-tool default", () => {
    expect(schemaDefaultsFor("trendline")).toMatchObject({ textAlignH: "right", textAlignV: "middle", textColor: "#2962ff" });
    expect(schemaDefaultsFor("rectangle")).toMatchObject({ textAlignH: "center", textAlignV: "middle", textColor: "#9c27b0" });
    expect(schemaDefaultsFor("arrow")).toMatchObject({ textAlignH: "center", textAlignV: "top", textColor: "#07BCD4" });
    // Generic text tools get the shared text fields (not just the line) —
    // in the SCHEMA (the dialog's Text tab). The saved-default keys
    // exclude the label itself (A-039): content, not style.
    expect(styleFieldKeysFor("horizontal")).toEqual(
      expect.arrayContaining(["textColor", "textAlignH", "textAlignV", "fontSize", "bold", "italic", "textBg", "textBorder"]),
    );
    expect(styleFieldKeysFor("horizontal")).not.toContain("text");
    expect(getToolSchema("horizontal").fields.map((f) => f.key)).toContain("text");
  });

  it("M11: every schema clamp equals its effective tool-aware clamp; font sizes top at 40", () => {
    for (const schema of Object.values(TOOL_SCHEMAS)) {
      for (const field of schema.fields) {
        if (!field.clamp) continue;
        const numeric = numericClampFor(schema.tool, field.key);
        if (numeric) expect(field.clamp, `${schema.tool}.${field.key}`).toEqual(numeric);
      }
    }
    expect(getToolSchema("fibonacci").fields.find((f) => f.key === "fibLabelFontSize")?.clamp).toEqual([8, 40]);
    expect(getToolSchema("daterange").fields.find((f) => f.key === "rangeLabelFontSize")?.clamp).toEqual([8, 40]);
    expect(NUMERIC_CLAMPS.fibLabelFontSize).toEqual([8, 40]);
    expect(NUMERIC_CLAMPS.rangeLabelFontSize).toEqual([8, 40]);
  });

  it("L3: validateStylePatch drops wrongly shaped non-numeric values", () => {
    expect(validateStylePatch("trendline", {
      lineStyle: "wavy", textAlignH: "diagonal", textAlignV: "upside-down",
      showStats: "yes", alwaysShowStats: 1, bold: "true",
      statsFields: [1, 2], color: "#2962ff", width: 2,
    })).toEqual({ color: "#2962ff", width: 2 });
    expect(validateStylePatch("trendline", {
      lineStyle: "dashed", textAlignH: "left", textAlignV: "bottom",
      showStats: true, statsFields: { price: true },
    })).toEqual({
      lineStyle: "dashed", textAlignH: "left", textAlignV: "bottom",
      showStats: true, statsFields: { price: true },
    });
    expect(validateStylePatch("position", { riskMode: "all-in", qtyPrecision: 11 })).toEqual({});
    expect(validateStylePatch("position", { riskMode: "amount", qtyPrecision: 3 })).toEqual({ riskMode: "amount", qtyPrecision: 3 });
    expect(validateStylePatch("position", { riskMode: "amount", qtyPrecision: 10 })).toEqual({ riskMode: "amount", qtyPrecision: 10 });
    expect(validateStylePatch("fibonacci", { fibLevelsLineStyle: "dotted", middleLineStyle: "wavy" })).toEqual({ fibLevelsLineStyle: "dotted" });
  });

  it("L4: fib schemas carry the Extend toggles the dialog renders", () => {
    for (const tool of ["fibonacci", "fibextension"] as const) {
      const keys = getToolSchema(tool).fields.map((f) => f.key);
      expect(keys).toContain("extendLeft");
      expect(keys).toContain("extendRight");
    }
  });

  it("L5: statsFields is a checklist kind, not a toggle", () => {
    for (const tool of ["trendline", "arrow", "daterange", "pricerange", "datepricerange"] as const) {
      expect(getToolSchema(tool).fields.find((f) => f.key === "statsFields")?.kind).toBe("statsChecklist");
    }
  });
});
