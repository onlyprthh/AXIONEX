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
