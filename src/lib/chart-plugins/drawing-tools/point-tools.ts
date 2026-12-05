import { MEASURE_TOOLS } from "./measuretools";
import { SHAPE_TOOLS } from "./shapetools";

/**
 * Drawings kept as a list of anchors and placed a click per anchor:
 * the measure and shape tools. Returns how many
 * anchors the tool takes (0: any number, finished by a double-click or
 * Esc) and its default colour, or null for other tools.
 */
export function pointToolSpec(type: string): { points: number; color: string } | null {
  const spec = (MEASURE_TOOLS as Record<string, { points: number; color: string }>)[type] ??
    (SHAPE_TOOLS as Record<string, { points: number; color: string }>)[type];
  return spec ? { points: spec.points, color: spec.color } : null;
}
