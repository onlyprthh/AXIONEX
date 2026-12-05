import { FIB_TOOLS } from "./fibtools";
import { LINE_TOOLS } from "./linetools";
import { MEASURE_TOOLS } from "./measuretools";
import { SHAPE_TOOLS } from "./shapetools";

/**
 * Drawings kept as a list of anchors and placed a click per anchor:
 * the line, fib and measure tools. Returns how many
 * anchors the tool takes (0: any number, finished by a double-click or
 * Esc) and its default colour, or null for other tools.
 */
export function pointToolSpec(type: string): { points: number; color: string } | null {
  const spec = (LINE_TOOLS as Record<string, { points: number; color: string }>)[type] ??
    (FIB_TOOLS as Record<string, { points: number; color: string }>)[type] ??
    (MEASURE_TOOLS as Record<string, { points: number; color: string }>)[type] ??
    (SHAPE_TOOLS as Record<string, { points: number; color: string }>)[type];
  return spec ? { points: spec.points, color: spec.color } : null;
}
