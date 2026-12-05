/**
 * theme-tokens.ts — runtime reader for the semantic tokens in
 * src/styles/tokens.css, for code that cannot use CSS directly (the
 * lightweight-charts canvas engine, SVG / canvas primitives, markers).
 *
 * Rules:
 * - The token file is the source of truth. This module only READS it via
 *   getComputedStyle(document.documentElement).
 * - Reads are cached; the cache is invalidated whenever the theme changes
 *   (MutationObserver on data-theme / class, plus the theme-change event
 *   dispatched by useTheme). A stale cache can never outlive a theme flip.
 * - Every read takes a fallback that equals the current live value, so
 *   tests, jsdom and no-CSS environments keep the exact same colours.
 * - No component may hardcode a colour literal "because the resolver is
 *   inconvenient": use getThemeToken() / resolveChartColors() / withAlpha().
 */
import type { ChartColors } from "../pages/trading/constants.ts";

/** Dispatched by useTheme on every theme change (and observed directly). */
export const THEME_CHANGE_EVENT = "axionex-theme-change";

/**
 * Fallback snapshot — MUST stay identical to CHART_COLORS in
 * src/pages/trading/constants.ts and to the token values in tokens.css.
 * It is only used when the CSS tokens are unavailable (tests, SSR).
 */
export const FALLBACK_CHART_COLORS: { dark: ChartColors; light: ChartColors } = {
  "dark": {
    "background": "#171717",
    "text": "#F5F5F5",
    "candles": {
      "upColor": "#86D09A",
      "downColor": "#F4A0A8",
      "borderUpColor": "#86D09A",
      "borderDownColor": "#F4A0A8",
      "wickUpColor": "#86D09A",
      "wickDownColor": "#F4A0A8"
    },
    "grid": "rgba(255, 255, 255, 0.09)",
    "crosshair": "#A3A3A3",
    "toolActive": "#2962ff",
    "up": "#86D09A",
    "down": "#F4A0A8",
    "volumeUp": "rgba(134, 208, 154, 0.55)",
    "volumeDown": "rgba(244, 160, 168, 0.55)",
    "bidLine": "#86D09A",
    "askLine": "#F4A0A8",
    "bidLabelBg": "#86D09A",
    "askLabelBg": "#F4A0A8",
    "watermark": "rgba(255, 255, 255, 0.04)",
    "lastPriceUp": "#86D09A",
    "lastPriceDown": "#F4A0A8",
    "orderLine": "#E5E5E5",
    "positionLong": "#86D09A",
    "positionShort": "#F4A0A8",
    "tpLine": "#86D09A",
    "slLine": "#F4A0A8"
  },
  "light": {
    "background": "#F5F5F5",
    "text": "#202020",
    "candles": {
      "upColor": "#24643A",
      "downColor": "#A52C3A",
      "borderUpColor": "#24643A",
      "borderDownColor": "#A52C3A",
      "wickUpColor": "#24643A",
      "wickDownColor": "#A52C3A"
    },
    "grid": "rgba(0, 0, 0, 0.10)",
    "crosshair": "#646464",
    "toolActive": "#2962ff",
    "up": "#24643A",
    "down": "#A52C3A",
    "volumeUp": "rgba(36, 100, 58, 0.50)",
    "volumeDown": "rgba(165, 44, 58, 0.50)",
    "bidLine": "#24643A",
    "askLine": "#A52C3A",
    "bidLabelBg": "#24643A",
    "askLabelBg": "#A52C3A",
    "watermark": "rgba(0, 0, 0, 0.04)",
    "lastPriceUp": "#24643A",
    "lastPriceDown": "#A52C3A",
    "orderLine": "#303030",
    "positionLong": "#24643A",
    "positionShort": "#A52C3A",
    "tpLine": "#24643A",
    "slLine": "#A52C3A"
  }
};

const cache = new Map<string, string>();
const listeners = new Set<() => void>();
let observerStarted = false;

/**
 * Theme-colour presets — Settings → Canvas → Theme color.
 *
 * A preset is a *layered* near-black scale, not one flat colour (one flat
 * #0F0F0F makes the workstation look flat). The shades are sampled from
 * openmarket.xyz's dark theme (6 Dec 2026): top bar #080808, chart /
 * toolbar / price scale #0F0F0F, search pill #171717, symbol chip and
 * flyout panels #181818, selected-tool square #232323, countdown pill
 * #272727 — elevation from the shade steps plus hairline dividers, not
 * borders. The selected-tool square shade is used as the *active surface*
 * step here, NOT as a tile behind the selected tool (the owner ordered
 * icon-only blue for the selected tool, 6 Dec 2026).
 *
 * One accent only: a preset never touches --tool-active (our blue) and
 * never changes the candle scheme (green/red) or the grid — those are
 * deliberately NOT copied from openmarket (pale-grey / terracotta candles
 * read slower, and their OHLC gain prints in the down colour).
 *
 * Every preset also pins the dark text / grid / crosshair tokens, so it
 * stays readable even if the light theme is active. The Tailwind tone
 * tokens (--tone-*) are overridden alongside the --surface-* tokens,
 * because the workstation uses both systems; without the tone overrides
 * the Tailwind panels would keep the theme's own surfaces.
 *
 * Hex lives ONLY here (the centralized token source) — no component may
 * hardcode a preset colour. The Default preset ("", theme default) is not
 * listed: it is the absence of an override.
 */
export interface ThemeColorPreset {
  id: string;
  label: string;
  /** The swatch colour shown in Settings (the preset's base shade). */
  base: string;
  /** CSS custom-property overrides applied to the workstation root. */
  vars: Record<string, string>;
}

/** Dark text / grid / crosshair tokens, shared by every preset. The
 * foreground aliases are pinned too: the Tailwind utilities read them
 * (--foreground, --card-foreground, …), and on the light theme they would
 * otherwise be dark text on a near-black preset. */
const THEME_PRESET_DARK_READABILITY: Record<string, string> = {
  "--text-primary": "#F5F5F5",
  "--text-secondary": "#D4D4D4",
  "--text-muted": "#B3B3B3",
  "--text-active": "#E5E5E5",
  "--text-strong": "#FFFFFF",
  "--chart-grid-line": "rgba(255, 255, 255, 0.09)",
  "--chart-crosshair": "#A3A3A3",
  "--chart-watermark": "rgba(255, 255, 255, 0.04)",
  "--accent-primary": "#E5E5E5",
  "--border-control": "#929292",
  "--foreground": "0 0% 96.08%",
  "--card-foreground": "0 0% 96.08%",
  "--popover-foreground": "0 0% 96.08%",
  "--secondary-foreground": "0 0% 96.08%",
  "--muted-foreground": "0 0% 70.20%",
  "--primary": "0 0% 89.80%",
  "--primary-foreground": "0 0% 9.02%",
  "--accent": "0 0% 89.80%",
  "--accent-foreground": "0 0% 9.02%",
  "--ring": "0 0% 89.80%",
  "--tv-active": "0 0% 89.80%",
  "--tv-active-foreground": "0 0% 9.02%",
};

function themePresetVars(
  surfaces: Record<string, string>,
  tones: Record<string, string>,
): Record<string, string> {
  // The Tailwind utilities read the alias tokens (--card, --background, …),
  // which the stylesheet defines as var(--tone-*) on the .opencharts root.
  // An alias resolves against that element's own --tone-* values, so a
  // --tone-* override on a descendant never reaches it — the preset must
  // set the aliases directly too, with the same values as their --tone-*
  // counterparts.
  const aliases: Record<string, string> = {
    "--background": tones["--tone-background"]!,
    "--card": tones["--tone-card"]!,
    "--popover": tones["--tone-popover"]!,
    "--secondary": tones["--tone-secondary"]!,
    "--muted": tones["--tone-muted"]!,
    "--input": tones["--tone-input"]!,
    "--border": tones["--tone-border"]!,
    "--panel-header": tones["--tone-panel-header"]!,
    "--pill": tones["--tone-pill"]!,
  };
  return { ...THEME_PRESET_DARK_READABILITY, ...surfaces, ...tones, ...aliases };
}

export const THEME_COLOR_PRESETS: ThemeColorPreset[] = [
  {
    id: "near-black",
    label: "Near black",
    base: "#0F0F0F",
    vars: themePresetVars(
      {
        "--surface-sunken": "#080808",
        "--surface-canvas": "#0F0F0F",
        "--surface-panel": "#181818",
        "--surface-dialog": "#1C1C1C",
        "--surface-elevated": "#272727",
        "--surface-hover": "#202020",
        "--surface-active": "#232323",
        "--surface-topbar": "#080808",
        "--border-hairline": "#2E2E2E",
      },
      {
        "--tone-background": "0 0% 3.14%",
        "--tone-card": "0 0% 9.41%",
        "--tone-popover": "0 0% 9.41%",
        "--tone-muted": "0 0% 15.29%",
        "--tone-secondary": "0 0% 12.55%",
        "--tone-input": "0 0% 9.41%",
        "--tone-border": "0 0% 18.04%",
        "--tone-panel-header": "0 0% 9.41%",
        "--tone-pill": "0 0% 15.29%",
      },
    ),
  },
  {
    id: "midnight",
    label: "Midnight",
    base: "#0B1220",
    vars: themePresetVars(
      {
        "--surface-sunken": "#070B14",
        "--surface-canvas": "#0B1220",
        "--surface-panel": "#111A2E",
        "--surface-dialog": "#152036",
        "--surface-elevated": "#1C2A45",
        "--surface-hover": "#182642",
        "--surface-active": "#1E2C48",
        "--surface-topbar": "#070B14",
        "--border-hairline": "#26344F",
      },
      {
        "--tone-background": "222 48% 5.29%",
        "--tone-card": "222 46% 12.35%",
        "--tone-popover": "222 46% 12.35%",
        "--tone-muted": "220 42% 19.02%",
        "--tone-secondary": "220 47% 17.65%",
        "--tone-input": "222 46% 12.35%",
        "--tone-border": "220 35% 22.94%",
        "--tone-panel-header": "222 46% 12.35%",
        "--tone-pill": "220 42% 19.02%",
      },
    ),
  },
  {
    id: "espresso",
    label: "Espresso",
    base: "#171310",
    vars: themePresetVars(
      {
        "--surface-sunken": "#0D0A08",
        "--surface-canvas": "#171310",
        "--surface-panel": "#1F1A16",
        "--surface-dialog": "#241E19",
        "--surface-elevated": "#2E2721",
        "--surface-hover": "#282219",
        "--surface-active": "#2B251E",
        "--surface-topbar": "#0D0A08",
        "--border-hairline": "#3A322A",
      },
      {
        "--tone-background": "24 24% 4.12%",
        "--tone-card": "27 17% 10.39%",
        "--tone-popover": "27 17% 10.39%",
        "--tone-muted": "28 16% 15.49%",
        "--tone-secondary": "36 23% 12.75%",
        "--tone-input": "27 17% 10.39%",
        "--tone-border": "30 16% 19.61%",
        "--tone-panel-header": "27 17% 10.39%",
        "--tone-pill": "28 16% 15.49%",
      },
    ),
  },
];

/** The preset for a stored themeColor value, or null for "" (theme default). */
export function resolveThemeColorPreset(id: string): ThemeColorPreset | null {
  if (!id) return null;
  return THEME_COLOR_PRESETS.find((p) => p.id === id) ?? null;
}

export function invalidateThemeTokenCache(): void {
  cache.clear();
  for (const l of listeners) l();
}

/** Subscribe to theme changes (cache invalidations). Returns unsubscribe. */
export function onThemeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function startObserver(): void {
  if (observerStarted || typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  observerStarted = true;
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === "attributes" && (m.attributeName === "data-theme" || m.attributeName === "class")) {
        invalidateThemeTokenCache();
        return;
      }
    }
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
  if (typeof window !== "undefined") {
    window.addEventListener(THEME_CHANGE_EVENT, invalidateThemeTokenCache);
  }
}

/**
 * The element the tokens are defined on. PostCSS scopes every stylesheet
 * under `.opencharts` (see postcss.config.js), so the token custom
 * properties live on the <OpenChartsProvider> root, NOT on
 * document.documentElement — reading them off <html> returns "". The
 * theme classes/data-theme still live on <html> (an ancestor), which is
 * what makes the scoped selectors match.
 */
function tokenRoot(): Element | null {
  if (typeof document === "undefined") return null;
  return document.querySelector(".opencharts") ?? document.documentElement;
}

/**
 * Read one semantic token (e.g. "--market-bull"). Returns the resolved CSS
 * value, or `fallback` when the token is not defined / there is no DOM.
 */
export function getThemeToken(name: string, fallback: string): string {
  startObserver();
  // Keyed by fallback too: the same token is read with a dark fallback
  // and a light fallback, and the two must never share a cached value
  // (a test caught resolveChartColors(false) returning the dark bg).
  const key = `${name}|${fallback}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const root = tokenRoot();
  let value = fallback;
  try {
    if (root) {
      const read = getComputedStyle(root).getPropertyValue(name).trim();
      if (read) value = read;
    }
  } catch {
    value = fallback;
  }
  // Don't cache a fallback read taken before <OpenChartsProvider> mounted:
  // the first paint uses the (identical) fallback values, and the next read
  // after mount must see the live tokens.
  const scoped = typeof document !== "undefined" && document.querySelector(".opencharts") !== null;
  if (scoped || root === null) cache.set(key, value);
  return value;
}

/** Parse #rrggbb / #rrggbbaa / rgb() / rgba() into [r, g, b, a]. */
function parseColor(color: string): [number, number, number, number] | null {
  const hex = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim());
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    const a = hex[2] ? parseInt(hex[2], 16) / 255 : 1;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([0-9]*\.?[0-9]+)\s*)?\)$/i.exec(color.trim());
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  return null;
}

/** The colour at an opacity — "rgba(r, g, b, a)". Falls back to the input. */
export function withAlpha(color: string, alpha: number): string {
  const parsed = parseColor(color);
  if (!parsed) return color;
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${parsed[0]}, ${parsed[1]}, ${parsed[2]}, ${a})`;
}

/**
 * A CHART_COLORS-shaped object sourced from the live tokens, with the
 * current literal values as fallbacks. User chartPrefs overrides are NOT
 * applied here — mergeChartColors in constants.ts still applies them on
 * top, so a saved preset always wins over the theme tokens.
 */
export function resolveChartColors(isDark: boolean): ChartColors {
  const fb = isDark ? FALLBACK_CHART_COLORS.dark : FALLBACK_CHART_COLORS.light;
  return {
    background: getThemeToken("--surface-canvas", fb.background),
    text: getThemeToken("--text-primary", fb.text),
    candles: {
      upColor: getThemeToken("--chart-candle-up", fb.candles.upColor),
      downColor: getThemeToken("--chart-candle-down", fb.candles.downColor),
      borderUpColor: getThemeToken("--chart-candle-up-border", fb.candles.borderUpColor),
      borderDownColor: getThemeToken("--chart-candle-down-border", fb.candles.borderDownColor),
      wickUpColor: getThemeToken("--chart-candle-up-wick", fb.candles.wickUpColor),
      wickDownColor: getThemeToken("--chart-candle-down-wick", fb.candles.wickDownColor),
    },
    grid: getThemeToken("--chart-grid-line", fb.grid),
    crosshair: getThemeToken("--chart-crosshair", fb.crosshair),
    toolActive: getThemeToken("--tool-active", fb.toolActive),
    up: getThemeToken("--market-bull", fb.up),
    down: getThemeToken("--market-bear", fb.down),
    volumeUp: getThemeToken("--market-volume-bull", fb.volumeUp),
    volumeDown: getThemeToken("--market-volume-bear", fb.volumeDown),
    bidLine: getThemeToken("--market-bull", fb.bidLine),
    askLine: getThemeToken("--market-bear", fb.askLine),
    bidLabelBg: getThemeToken("--market-bull", fb.bidLabelBg),
    askLabelBg: getThemeToken("--market-bear", fb.askLabelBg),
    watermark: getThemeToken("--chart-watermark", fb.watermark),
    lastPriceUp: getThemeToken("--market-bull", fb.lastPriceUp),
    lastPriceDown: getThemeToken("--market-bear", fb.lastPriceDown),
    orderLine: getThemeToken("--accent-primary", fb.orderLine),
    positionLong: getThemeToken("--market-bull", fb.positionLong),
    positionShort: getThemeToken("--market-bear", fb.positionShort),
    tpLine: getThemeToken("--market-bull", fb.tpLine),
    slLine: getThemeToken("--market-bear", fb.slLine),
  };
}
