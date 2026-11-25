/** Colour strings as the drawing toolbar stores them: "#rrggbb", or "#rrggbbaa" below full opacity. */

/** Parse "rgb(r, g, b)" / "rgba(r, g, b, a)" into [r, g, b, a] (a defaults to 1). */
function parseRgb(c: string): [number, number, number, number] | null {
  const m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([0-9]*\.?[0-9]+)\s*)?\)$/i.exec(c.trim());
  if (!m) return null;
  return [
    Math.max(0, Math.min(255, Number(m[1]))),
    Math.max(0, Math.min(255, Number(m[2]))),
    Math.max(0, Math.min(255, Number(m[3]))),
    m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4]))),
  ];
}

/** "#rrggbb" (any "#rrggbbaa" alpha dropped), lower case. Also understands "rgb()/rgba()" — the theme grid/crosshair fallbacks are rgba strings, so the colour picker must read their base colour instead of passing the rgba text through as a "hex". */
export function baseHex(c: string): string {
  const m = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(c.trim());
  if (m) return `#${m[1]!.toLowerCase()}`;
  const rgb = parseRgb(c);
  if (rgb) {
    const to = (x: number) => Math.round(x).toString(16).padStart(2, "0");
    return `#${to(rgb[0])}${to(rgb[1])}${to(rgb[2])}`;
  }
  return c;
}

/** The alpha of "#rrggbbaa" (1 for "#rrggbb"), or of "rgba(r, g, b, a)". */
export function hexAlpha(c: string): number {
  const m = /^#?[0-9a-f]{6}([0-9a-f]{2})$/i.exec(c.trim());
  if (m) return parseInt(m[1]!, 16) / 255;
  const rgb = parseRgb(c);
  return rgb ? rgb[3] : 1;
}

/** The colour at an opacity: "#rrggbb" when opaque, else "#rrggbbaa". */
export function withOpacity(c: string, opacity: number): string {
  const base = baseHex(c);
  if (opacity >= 1) return base;
  return base + Math.round(Math.max(0, opacity) * 255).toString(16).padStart(2, "0");
}
