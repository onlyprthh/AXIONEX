/**
 * theme-tokens.test.ts — Feel Pass token resolver.
 *
 * Covers: fallback values when no CSS tokens are present (jsdom), cache
 * invalidation on theme change, and that tokens.css defines every token
 * the resolver and the brief require.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FALLBACK_CHART_COLORS,
  getThemeToken,
  invalidateThemeTokenCache,
  onThemeChange,
  resolveChartColors,
  withAlpha,
} from "../lib/theme-tokens.ts";
import { CHART_COLORS } from "../pages/trading/constants.ts";

const REQUIRED_TOKENS = [
  "--surface-canvas",
  "--surface-panel",
  "--surface-elevated",
  "--surface-hover",
  "--border-hairline",
  "--chart-grid-line",
  "--chart-crosshair",
  "--text-primary",
  "--text-secondary",
  "--text-muted",
  "--accent-primary",
  "--market-bull",
  "--market-bear",
  "--market-volume-bull",
  "--market-volume-bear",
  "--indicator-ma-fast",
  "--indicator-ma-slow",
  "--indicator-bb-band",
  "--indicator-bb-fill",
  "--indicator-rsi",
  "--indicator-macd-line",
  "--indicator-macd-signal",
  "--surface-dialog",
  "--border-dialog",
  "--ease-cream",
];

describe("theme tokens", () => {
  it("tokens.css defines every required semantic token", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf8");
    for (const token of REQUIRED_TOKENS) {
      expect(css, `missing token ${token}`).toContain(token);
    }
    // One permanent theme: the dark defaults carry the live values.
    expect(css).toContain("--market-bull: #86D09A");
    expect(css).toContain("--market-bear: #F4A0A8");
    expect(css).toContain("--accent-primary: #E5E5E5");
  });

  it("Settings colour controls are 22px pastel chips, never large squares", () => {
    // Pastel redesign (4 Dec 2026): every colour control in the Settings
    // dialog is one .ax-chip circle — the big square swatches are gone.
    const dialog = readFileSync(resolve(process.cwd(), "src/pages/trading/ChartSettingsDialog.tsx"), "utf8");
    expect(dialog).toContain("ax-chip");
    expect(dialog).not.toContain("h-9 w-9");
    expect(dialog).not.toContain("rounded-[4px]");
    // The plain colour control IS the chip: a 22px circle button.
    expect(dialog).toContain('className="ax-chip shrink-0 cursor-pointer disabled:opacity-50"');
    const appCss = readFileSync(resolve(process.cwd(), "src/styles/app.css"), "utf8");
    // Settings-hardcoded-colours pass (4 Dec 2026): app.css no longer
    // hardcodes the Apply colour — it maps onto the accent token, whose
    // live value stays #E5E5E5 in tokens.css.
    expect(appCss).toContain("--settings-action:var(--accent-primary)");
    const tokensCss = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf8");
    expect(tokensCss).toContain("--accent-primary: #E5E5E5");
    expect(appCss).not.toContain("#1c8465");
    expect(appCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(appCss).not.toMatch(/(?:rgba?|hsla?)\((?!var\(--)[^)]+\)/);
  });

  it("font stacks are Inter-first with no Trebuchet in the stack", () => {
    // The old stack landed on Trebuchet MS on Windows — the dry look.
    const globalCss = readFileSync(resolve(process.cwd(), "src/styles/global.css"), "utf8");
    const panel = readFileSync(resolve(process.cwd(), "src/pages/trading/ChartPanel.tsx"), "utf8");
    const chartFont = /const CHART_FONT = "([^"]+)"/.exec(panel)?.[1] ?? "";
    expect(globalCss).toContain("Inter");
    expect(globalCss).not.toContain("Trebuchet");
    expect(chartFont.startsWith("Inter")).toBe(true);
    expect(chartFont).not.toContain("Trebuchet");
  });

  it("resolver falls back to the current live values with no CSS present", () => {
    invalidateThemeTokenCache();
    expect(getThemeToken("--market-bull", "#089981")).toBe("#089981");
    expect(getThemeToken("--accent-primary", "#2962ff")).toBe("#2962ff");
    const dark = resolveChartColors(true);
    expect(dark.background).toBe("#171717");
    expect(dark.up).toBe("#86D09A");
    expect(dark.down).toBe("#F4A0A8");
    expect(dark.orderLine).toBe("#E5E5E5");
    const light = resolveChartColors(false);
    expect(light.background).toBe("#F5F5F5");
  });

  it("fallback snapshot stays identical to CHART_COLORS", () => {
    expect(FALLBACK_CHART_COLORS.dark).toEqual(CHART_COLORS.dark);
    expect(FALLBACK_CHART_COLORS.light).toEqual(CHART_COLORS.light);
  });

  it("reads live tokens off the .opencharts root, not <html>", () => {
    // PostCSS scopes tokens.css under .opencharts; <html> carries none.
    const root = document.createElement("div");
    root.className = "opencharts";
    root.style.setProperty("--market-bull", "#123456");
    document.body.appendChild(root);
    try {
      invalidateThemeTokenCache();
      expect(getThemeToken("--market-bull", "#089981")).toBe("#123456");
    } finally {
      root.remove();
      invalidateThemeTokenCache();
    }
  });

  it("cache invalidates on theme change and notifies listeners", () => {
    invalidateThemeTokenCache();
    let notified = 0;
    const off = onThemeChange(() => {
      notified += 1;
    });
    // Prime the cache, then invalidate: the next read re-reads the DOM.
    expect(getThemeToken("--market-bull", "#089981")).toBe("#089981");
    invalidateThemeTokenCache();
    expect(notified).toBe(1);
    expect(getThemeToken("--market-bull", "#089981")).toBe("#089981");
    off();
    invalidateThemeTokenCache();
    expect(notified).toBe(1);
  });

  it("withAlpha renders hex and rgba inputs at the requested opacity", () => {
    expect(withAlpha("#089981", 0.25)).toBe("rgba(8, 153, 129, 0.25)");
    expect(withAlpha("rgba(8, 153, 129, 0.9)", 0)).toBe("rgba(8, 153, 129, 0)");
    expect(withAlpha("#3179f526", 1)).toBe("rgba(49, 121, 245, 1)");
    expect(withAlpha("not-a-colour", 0.5)).toBe("not-a-colour");
  });
});
