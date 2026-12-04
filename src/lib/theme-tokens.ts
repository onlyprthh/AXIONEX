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
  dark: {
    background: "#161d2b",
    text: "#e9edf6",
    candles: {
      upColor: "#6fc7b4",
      downColor: "#f2a3ae",
      borderUpColor: "#6fc7b4",
      borderDownColor: "#f2a3ae",
      wickUpColor: "#a8dccf",
      wickDownColor: "#f6c3cb",
    },
    grid: "rgba(148, 168, 214, 0.16)",
    crosshair: "rgba(176, 196, 240, 0.55)",
    up: "#6fc7b4",
    down: "#f2a3ae",
    volumeUp: "rgba(111, 199, 180, 0.55)",
    volumeDown: "rgba(242, 163, 174, 0.55)",
    bidLine: "#6fc7b4",
    askLine: "#f2a3ae",
    bidLabelBg: "#6fc7b4",
    askLabelBg: "#f2a3ae",
    watermark: "rgba(190, 205, 240, 0.04)",
    lastPriceUp: "#6fc7b4",
    lastPriceDown: "#f2a3ae",
    orderLine: "#6a93f0",
    positionLong: "#6fc7b4",
    positionShort: "#f2a3ae",
    tpLine: "#6fc7b4",
    slLine: "#f2a3ae",
  },
  light: {
    background: "#dfe4f0",
    text: "#1c2333",
    candles: {
      upColor: "#6fc7b4",
      downColor: "#e89aa6",
      borderUpColor: "#2e3a52",
      borderDownColor: "#2e3a52",
      wickUpColor: "#2e3a52",
      wickDownColor: "#2e3a52",
    },
    grid: "rgba(70, 90, 140, 0.18)",
    crosshair: "rgba(90, 110, 160, 0.55)",
    up: "#3d9a89",
    down: "#dd7d8c",
    volumeUp: "rgba(61, 154, 137, 0.5)",
    volumeDown: "rgba(221, 125, 140, 0.5)",
    bidLine: "#3d9a89",
    askLine: "#dd7d8c",
    bidLabelBg: "#3d9a89",
    askLabelBg: "#dd7d8c",
    watermark: "rgba(40, 55, 90, 0.04)",
    lastPriceUp: "#3d9a89",
    lastPriceDown: "#dd7d8c",
    orderLine: "#5a86e8",
    positionLong: "#3d9a89",
    positionShort: "#dd7d8c",
    tpLine: "#3d9a89",
    slLine: "#dd7d8c",
  },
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
