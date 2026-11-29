import { afterEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { getTraderPrefsStorageKey, readTraderPrefs, useTraderPreferences, writeTraderPrefs } from "../hooks/useTraderPreferences.ts";
import { getStyleDefaults, getTemplates } from "../pages/trading/drawingStyles.ts";
import { validateStylePatch } from "../pages/trading/drawing-settings-schema.ts";

afterEach(() => localStorage.clear());

describe("drawing preference integrity", () => {
  it.each(["null", "[]", "true", "42", '"text"'])("does not crash on malformed stored defaults %s", raw => {
    writeTraderPrefs({drawingDefaults:raw});
    expect(getStyleDefaults()).toEqual({});
  });

  it("rejects malformed preference values without dropping valid settings", () => {
    localStorage.setItem(getTraderPrefsStorageKey(), '{"accentColor":"#ffffff","bad":null,"list":[],"__proto__":"bad"}');
    expect(readTraderPrefs()).toEqual({accentColor:"#ffffff"});
  });

  it("rejects inherited tool names and malformed template records", () => {
    writeTraderPrefs({drawingDefaults:'{"__proto__":{"color":"#ffffff"},"constructor":{"color":"#ffffff"},"trendline":{"width":0.5}}', drawingTemplates:JSON.stringify([
      {name:"bad",tool:"constructor",style:{color:"#ffffff"}},
      {name:"bad side",tool:"position",side:"invalid",style:{color:"#ffffff"}},
      {name:"valid",tool:"trendline",style:{width:0.5}},
    ])});
    expect(getStyleDefaults()).toEqual({trendline:{width:0.5}});
    expect(getTemplates().map(t=>t.name)).toEqual(["valid"]);
    expect(()=>validateStylePatch("constructor",{width:0.5})).not.toThrow();
  });

  it("preserves independent preference edits made by two mounted controls", async () => {
    const first=renderHook(()=>useTraderPreferences());
    const second=renderHook(()=>useTraderPreferences());
    await act(async()=>{ first.result.current.savePreference("one","1"); second.result.current.savePreference("two","2"); });
    expect(readTraderPrefs()).toMatchObject({one:"1",two:"2"});
    first.unmount(); second.unmount();
  });
});
