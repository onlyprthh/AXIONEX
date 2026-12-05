import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useChartDrawings } from "../hooks/useChartDrawings.ts";
import { getChartPreferencesFromStorage, updateChartPreferences } from "../hooks/useChartPreferences.ts";
import { resolveThemeColorPreset, THEME_COLOR_PRESETS } from "../lib/theme-tokens.ts";
import { installLocksMock } from "./locks-mock.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

afterEach(async () => {
  await new Promise((r) => setTimeout(r, 0));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllTimers();
});

const d1: DrawingLine = { id: "d1", type: "trendline", price: 100, time: 1000, price2: 101, time2: 2000, color: "#2962ff" } as DrawingLine;

function mountDrawings(symbol = "FX:EURUSD") {
  return renderHook(({ s }: { s: string }) => useChartDrawings(s, "1h"), { initialProps: { s: symbol } });
}

async function teardown(hook: ReturnType<typeof mountDrawings>) {
  hook.unmount();
  await new Promise((r) => setTimeout(r, 0));
}

describe("chart prefs undo (one Settings Ok = one undo step)", () => {
  it("undo restores the previous colour, redo re-applies it", async () => {
    installLocksMock();
    const hook = mountDrawings();
    await act(async () => {});
    act(() => { updateChartPreferences({ colorCrosshair: "#111111" }); });
    expect(getChartPreferencesFromStorage().colorCrosshair).toBe("#111111");
    act(() => { hook.result.current.recordPrefsChange({ colorCrosshair: "#111111" }, { colorCrosshair: "#222222" }); });
    act(() => { updateChartPreferences({ colorCrosshair: "#222222" }); });
    expect(hook.result.current.canUndo).toBe(true);
    act(() => { hook.result.current.undo(); });
    expect(getChartPreferencesFromStorage().colorCrosshair).toBe("#111111");
    expect(hook.result.current.canRedo).toBe(true);
    act(() => { hook.result.current.redo(); });
    expect(getChartPreferencesFromStorage().colorCrosshair).toBe("#222222");
    await teardown(hook);
  });

  it("undoing a colour change back to the theme default ('') works", async () => {
    installLocksMock();
    const hook = mountDrawings();
    await act(async () => {});
    act(() => { updateChartPreferences({ colorCrosshair: "" }); });
    expect(getChartPreferencesFromStorage().colorCrosshair).toBe("");
    act(() => { hook.result.current.recordPrefsChange({ colorCrosshair: "" }, { colorCrosshair: "#222222" }); });
    act(() => { updateChartPreferences({ colorCrosshair: "#222222" }); });
    act(() => { hook.result.current.undo(); });
    expect(getChartPreferencesFromStorage().colorCrosshair).toBe("");
    await teardown(hook);
  });

  it("a no-op prefs change records nothing", async () => {
    installLocksMock();
    const hook = mountDrawings();
    await act(async () => {});
    act(() => { hook.result.current.recordPrefsChange({ colorCrosshair: "#111111" }, { colorCrosshair: "#111111" }); });
    expect(hook.result.current.canUndo).toBe(false);
    await teardown(hook);
  });

  it("a prefs op interleaves chronologically with drawing ops", async () => {
    installLocksMock();
    const hook = mountDrawings();
    await act(async () => {});
    act(() => { hook.result.current.addDrawing(d1); });
    expect(hook.result.current.drawings).toEqual([d1]);
    act(() => { updateChartPreferences({ colorCrosshair: "#111111" }); });
    act(() => { hook.result.current.recordPrefsChange({ colorCrosshair: "#111111" }, { colorCrosshair: "#222222" }); });
    act(() => { updateChartPreferences({ colorCrosshair: "#222222" }); });
    // Undo reverts the prefs change first (most recent), then the drawing.
    act(() => { hook.result.current.undo(); });
    expect(getChartPreferencesFromStorage().colorCrosshair).toBe("#111111");
    expect(hook.result.current.drawings).toEqual([d1]);
    act(() => { hook.result.current.undo(); });
    expect(hook.result.current.drawings).toEqual([]);
    // Redo restores the drawing, then the colour.
    act(() => { hook.result.current.redo(); });
    expect(hook.result.current.drawings).toEqual([d1]);
    act(() => { hook.result.current.redo(); });
    expect(getChartPreferencesFromStorage().colorCrosshair).toBe("#222222");
    await teardown(hook);
  });

  it("a theme-colour change is undoable too", async () => {
    installLocksMock();
    const hook = mountDrawings();
    await act(async () => {});
    act(() => { updateChartPreferences({ themeColor: "" }); });
    act(() => { hook.result.current.recordPrefsChange({ themeColor: "" }, { themeColor: "near-black" }); });
    act(() => { updateChartPreferences({ themeColor: "near-black" }); });
    expect(getChartPreferencesFromStorage().themeColor).toBe("near-black");
    act(() => { hook.result.current.undo(); });
    expect(getChartPreferencesFromStorage().themeColor).toBe("");
    act(() => { hook.result.current.redo(); });
    expect(getChartPreferencesFromStorage().themeColor).toBe("near-black");
    await teardown(hook);
  });
});

describe("theme-colour presets", () => {
  it("resolves the near-black preset as layered near-blacks", () => {
    const preset = resolveThemeColorPreset("near-black");
    expect(preset).not.toBeNull();
    expect(preset!.label).toBe("Near black");
    expect(preset!.base).toBe("#0F0F0F");
    expect(preset!.vars["--surface-canvas"]).toBe("#0F0F0F");
    expect(preset!.vars["--surface-topbar"]).toBe("#080808");
    expect(preset!.vars["--surface-panel"]).toBe("#181818");
    expect(preset!.vars["--surface-elevated"]).toBe("#272727");
    expect(preset!.vars["--surface-active"]).toBe("#232323");
    // The selected-tool accent is untouched — the preset never recolors it.
    expect(preset!.vars["--tool-active"]).toBeUndefined();
    // Candles are untouched too (green/red, not the reference's grey/terracotta).
    expect(preset!.vars["--chart-candle-up"]).toBeUndefined();
  });

  it("returns null for the theme default and for unknown ids", () => {
    expect(resolveThemeColorPreset("")).toBeNull();
    expect(resolveThemeColorPreset("nope")).toBeNull();
  });

  it("lists the pre-made presets including #0F0F0F", () => {
    const ids = THEME_COLOR_PRESETS.map((p) => p.id);
    expect(ids).toContain("near-black");
    expect(THEME_COLOR_PRESETS.find((p) => p.id === "near-black")!.base).toBe("#0F0F0F");
    expect(THEME_COLOR_PRESETS.length).toBeGreaterThanOrEqual(3);
  });
});
