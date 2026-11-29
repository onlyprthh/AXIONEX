import { minimumDrawingWidth, maximumDrawingWidth, normalizeDrawingStrokeWidths, sharpDrawingWidth, type DrawingLine } from "../../../pages/trading/constants.ts";

/**
 * Runtime validation + repair for stored drawings (drawings-recon 02,
 * Phase A). Invalid stored drawings are repaired (clamped / bad field
 * dropped) with a console warning — never crash the render pass.
 * All new fields are optional, so v1 drawings load unchanged.
 */

export function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const VISIBILITY_BOUNDS: Record<string, [number, number]> = {
  seconds: [1, 59],
  minutes: [1, 59],
  hours: [1, 24],
  days: [1, 366],
  weeks: [1, 52],
  months: [1, 12],
};

/**
 * Curve migration (C1): legacy curves stored control points appended to
 * `points` ([a, b, c] / [a, b, c1, c2]) with time2/price2 mirroring the
 * control point. Rewrite to points=[a, b] + controlPoints=[c…] with
 * time2/price2 mirroring anchor b. Idempotent; non-curves pass through.
 */
export function migrateCurveDrawing(d: DrawingLine): DrawingLine {
  if (d.type !== "curve" && d.type !== "doublecurve") return d;
  const points = d.points ?? [];
  if (d.controlPoints && d.controlPoints.length > 0) {
    if (points.length <= 2) return d;
    const anchors = points.slice(0, 2);
    return { ...d, points: anchors, time: anchors[0]!.time, price: anchors[0]!.price, time2: anchors[1]!.time, price2: anchors[1]!.price };
  }
  if (points.length <= 2) return d;
  const anchors = points.slice(0, 2);
  const controlPoints = points.slice(2).map((p) => ({ time: p.time, price: p.price }));
  return {
    ...d,
    points: anchors,
    controlPoints,
    time: anchors[0]!.time,
    price: anchors[0]!.price,
    time2: anchors[1]!.time,
    price2: anchors[1]!.price,
  };
}

/** Anchor points of a curve (first two points), excluding control points. */
export function curveAnchors(d: DrawingLine): { time: number; price: number }[] {
  if (d.type !== "curve" && d.type !== "doublecurve") return d.points ?? [];
  return (d.points ?? []).slice(0, 2);
}

/** Line-width ceiling per type: the brush family draws fat strokes
 * (the highlighter is 20px by default), everything else caps at 4px. */


/** Validate + repair one drawing; returns the repaired copy. */
export function validateDrawing(d: DrawingLine): DrawingLine {
  let out: DrawingLine = normalizeDrawingStrokeWidths(migrateCurveDrawing({ ...d }));
  // Missing optional width is not a stored edit. Renderers supply the visual default.
  if (d.width === undefined) delete out.width;
  const warn = (msg: string) => {
    if (typeof console !== "undefined") console.warn(`[drawings] repairing ${d.id}: ${msg}`);
  };
  const maxWidth = maximumDrawingWidth(out.type);
  const minWidth = minimumDrawingWidth(out.type);
  if (out.width != null && (out.width < minWidth || out.width > maxWidth || !Number.isFinite(out.width))) {
    warn(`width ${out.width} clamped to ${minWidth}–${maxWidth}`);
    out = { ...out, width: clampNum(out.width, minWidth, maxWidth, 0.75) };
  }
  if (out.lineStyle != null && !["solid", "dashed", "dotted"].includes(out.lineStyle)) {
    warn(`lineStyle ${out.lineStyle} dropped`);
    const { lineStyle: _lineStyle, ...rest } = out;
    out = rest as DrawingLine;
  }
  if (out.middleLineStyle != null && !["solid", "dashed", "dotted"].includes(out.middleLineStyle)) {
    warn(`middleLineStyle ${out.middleLineStyle} dropped`);
    const { middleLineStyle: _middleLineStyle, ...rest } = out;
    out = rest as DrawingLine;
  }
  if (out.fillOpacity != null && (out.fillOpacity < 0 || out.fillOpacity > 1 || !Number.isFinite(out.fillOpacity))) {
    warn(`fillOpacity ${out.fillOpacity} clamped to 0–1`);
    out = { ...out, fillOpacity: clampNum(out.fillOpacity, 0, 1, 0.14) };
  }
  if (out.fontSize != null && (out.fontSize < 8 || out.fontSize > 48 || !Number.isFinite(out.fontSize))) {
    warn(`fontSize ${out.fontSize} clamped to 8–48`);
    out = { ...out, fontSize: clampNum(out.fontSize, 8, 48, 12) };
  }
  if (out.fibLabelFontSize != null && (out.fibLabelFontSize < 8 || out.fibLabelFontSize > 48 || !Number.isFinite(out.fibLabelFontSize))) {
    warn(`fibLabelFontSize ${out.fibLabelFontSize} clamped to 8–48`);
    out = { ...out, fibLabelFontSize: clampNum(out.fibLabelFontSize, 8, 48, 12) };
  }
  if (out.rangeLabelFontSize != null && (out.rangeLabelFontSize < 8 || out.rangeLabelFontSize > 48 || !Number.isFinite(out.rangeLabelFontSize))) {
    warn(`rangeLabelFontSize ${out.rangeLabelFontSize} clamped to 8–48`);
    out = { ...out, rangeLabelFontSize: clampNum(out.rangeLabelFontSize, 8, 48, 12) };
  }
  if (out.pointValue != null && (!Number.isFinite(out.pointValue) || out.pointValue <= 0)) {
    warn(`pointValue ${out.pointValue} dropped (must be > 0)`);
    const { pointValue: _pointValue, ...rest } = out;
    out = rest as DrawingLine;
  }
  if (out.fibLevelOrder !== undefined) {
    const order = Array.isArray(out.fibLevelOrder) ? [...new Set(out.fibLevelOrder.filter(n => typeof n === "number" && Number.isFinite(n)))] : undefined;
    if (!order || order.length !== out.fibLevelOrder.length) out = { ...out, fibLevelOrder: order };
  }
  if (out.fibLevelStyles) {
    const cleaned: Record<string, { width?: number; lineStyle?: DrawingLine["lineStyle"] }> = {};
    let changed = false;
    for (const [level, style] of Object.entries(out.fibLevelStyles)) {
      if (!style || typeof style !== "object") { changed = true; continue; }
      const width = style.width == null ? undefined : sharpDrawingWidth(style.width);
      const lineStyle = style.lineStyle != null && ["solid", "dashed", "dotted"].includes(style.lineStyle) ? style.lineStyle : undefined;
      if (width !== style.width || lineStyle !== style.lineStyle) changed = true;
      cleaned[level] = { ...(width !== undefined ? { width } : {}), ...(lineStyle ? { lineStyle } : {}) };
    }
    if (changed) {
      warn("fibLevelStyles repaired");
      out = { ...out, fibLevelStyles: cleaned };
    }
  }
  if (out.profileRows != null && (!Number.isFinite(out.profileRows) || out.profileRows < 1 || out.profileRows > 500)) {
    warn(`profileRows ${out.profileRows} clamped to 1–500`);
    out = { ...out, profileRows: clampNum(out.profileRows, 1, 500, 24) };
  }
  if (out.profileValueArea != null && (!Number.isFinite(out.profileValueArea) || out.profileValueArea < 1 || out.profileValueArea > 100)) {
    warn(`profileValueArea ${out.profileValueArea} clamped to 1–100`);
    out = { ...out, profileValueArea: clampNum(out.profileValueArea, 1, 100, 70) };
  }
  if (out.profileVolumeMode != null && !["upDown", "total", "delta"].includes(out.profileVolumeMode)) {
    warn(`profileVolumeMode ${out.profileVolumeMode} dropped`);
    const { profileVolumeMode: _profileVolumeMode, ...rest } = out;
    out = rest as DrawingLine;
  }
  if (out.profileRowLayout != null && !["rows", "ticksPerRow"].includes(out.profileRowLayout)) {
    warn(`profileRowLayout ${out.profileRowLayout} dropped`);
    const { profileRowLayout: _profileRowLayout, ...rest } = out;
    out = rest as DrawingLine;
  }
  if (out.profileRowSize != null && (!Number.isFinite(out.profileRowSize) || out.profileRowSize <= 0)) {
    warn(`profileRowSize ${out.profileRowSize} dropped (must be > 0)`);
    const { profileRowSize: _profileRowSize, ...rest } = out;
    out = rest as DrawingLine;
  }
  if (out.profileWidth != null && (!Number.isFinite(out.profileWidth) || out.profileWidth <= 0 || out.profileWidth > 1)) {
    warn(`profileWidth ${out.profileWidth} clamped to 0.05–1`);
    out = { ...out, profileWidth: clampNum(out.profileWidth, 0.05, 1, 0.3) };
  }
  for (const key of ["price", "price2", "price3", "stopPrice", "targetPrice"] as const) {
    if (out[key] != null && !Number.isFinite(out[key]!)) {
      warn(`${key} is not finite — dropped`);
      const next = { ...out };
      delete next[key];
      out = next;
    }
  }
  for (const key of ["time", "time2", "time3"] as const) {
    if (out[key] != null && (!Number.isFinite(out[key]!) || out[key]! < 0)) {
      warn(`${key} is invalid — dropped`);
      const next = { ...out };
      delete next[key];
      out = next;
    }
  }
  if (out.statsPosition != null && !["end", "middle", "start", "auto"].includes(out.statsPosition)) {
    warn(`statsPosition ${out.statsPosition} dropped`);
    const { statsPosition: _statsPosition, ...rest } = out;
    out = rest as DrawingLine;
  }
  if (out.statsFields != null) {
    const known = ["price", "pct", "pips", "bars", "datetime", "distance", "angle"] as const;
    const kept: Record<string, boolean> = {};
    let changed = false;
    for (const [k, v] of Object.entries(out.statsFields)) {
      if ((known as readonly string[]).includes(k) && typeof v === "boolean") kept[k] = v;
      else changed = true;
    }
    if (changed) {
      warn("statsFields pruned to the seven TradingView rows");
      out = { ...out, statsFields: kept as DrawingLine["statsFields"] };
    }
  }
  if (out.visibilityRanges) {
    const ranges = { ...out.visibilityRanges };
    let changed = false;
    if (ranges.secondsOn != null && typeof ranges.secondsOn !== "boolean") {
      delete ranges.secondsOn;
      changed = true;
    }
    for (const [key, bounds] of Object.entries(VISIBILITY_BOUNDS)) {
      const range = ranges[key as keyof typeof ranges] as [number, number] | undefined;
      if (!range) continue;
      const [lo, hi] = bounds;
      const fixed: [number, number] = [clampNum(range[0], lo, hi, lo), clampNum(range[1], lo, hi, hi)];
      if (fixed[0] > fixed[1]) fixed[1] = fixed[0];
      if (fixed[0] !== range[0] || fixed[1] !== range[1]) {
        ranges[key as keyof typeof ranges] = fixed as never;
        changed = true;
      }
    }
    if (changed) {
      warn("visibilityRanges clamped to TV bounds");
      out = { ...out, visibilityRanges: ranges };
    }
  }
  if (out.points && out.points.some((p) => !Number.isFinite(p.time) || !Number.isFinite(p.price))) {
    warn("points contain non-finite values — dropping bad points");
    out = { ...out, points: out.points.filter((p) => Number.isFinite(p.time) && Number.isFinite(p.price)) };
  }
  if (out.controlPoints && out.controlPoints.some((p) => !Number.isFinite(p.time) || !Number.isFinite(p.price))) {
    warn("controlPoints contain non-finite values — dropping bad points");
    out = { ...out, controlPoints: out.controlPoints.filter((p) => Number.isFinite(p.time) && Number.isFinite(p.price)) };
  }
  return out;
}
