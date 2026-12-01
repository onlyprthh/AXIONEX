/**
 * Marquee (swarm) selection: which drawings does a drag rectangle cover?
 *
 * The user holds Ctrl and drags the blue rectangle over drawings (a
 * Ctrl+double-click followed by a move works too, for touchpads), and
 * every drawing it touches joins the selection (releasing Ctrl hides
 * the rectangle but keeps the selection; Delete removes the selected
 * set). This module answers the geometry question — does a drawing's
 * RENDERED shape intersect the marquee rectangle — reusing the same
 * resolved pixel geometry the renderer strokes and the point hit test
 * consumes (`ResolvedEntry`), so what the marquee selects is what the
 * user sees on the chart.
 *
 * Rules, in order:
 * 1. Segments — the drawn line(s): `seg` (trendline / arrow, including
 *    extensions to the pane edges), `extendedSegs` (pitchfork rays,
 *    regression lines, …), consecutive `pts` pairs for polyline tools
 *    (brush, path, patterns), the sampled Bézier for curves, the
 *    channel's offset line, and the fib connector + level lines. A
 *    segment that crosses the rectangle (or has an endpoint inside it)
 *    selects the drawing.
 * 2. Boxes — area tools: rectangle / ellipse / triangle / gann box,
 *    position (entry↔stop↔target span), volume profile, image, icon /
 *    emoji frame, text label (estimated box, same formula as the point
 *    hit test), plus the registered `textBoxes` / `rangeLabelBoxes`.
 *    A box overlapping the rectangle selects the drawing.
 * 3. Infinite lines — horizontal (any y in the rectangle's y-range),
 *    vertical (any x in its x-range), crossline (either), horzray
 *    (y in range and the rectangle reaches the ray's start).
 * 4. Hull — the anchors' bounding box, for area / curve tools whose
 *    rendered shape is an area or a curve that segments cannot cover
 *    exactly (fans, arcs, circles, gann, spiral, sector, forecast, and
 *    the tools the point hit test already grabs by their hull). This is
 *    the same approximation the click hit test uses for those tools.
 *    It deliberately does NOT apply to line tools: a diagonal
 *    trendline's bounding box is mostly empty space, and a marquee in
 *    its empty corner must not select it.
 *
 * Types with no precise geometry at all fall back to their anchor
 * points' bounding box (rule 4 covers them when they are in
 * HULL_TYPES; a drawing with no resolved geometry is never selected).
 */
import { textBoxes } from "./annotationtools";
import type { Pt } from "./geometry";
import { DEFAULT_ICON_SIZE, iconCorners } from "./icontools";
import { rangeLabelBoxes } from "./measuretools";
import { curvePath, sampleCurve } from "./shapetools";
import type { ResolvedEntry } from "./types";

export interface MarqueeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Normalise two opposite corners into a rectangle (either drag direction). */
export function normalizeMarqueeRect(a: Pt, b: Pt): MarqueeRect {
  return {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    right: Math.max(a.x, b.x),
    bottom: Math.max(a.y, b.y),
  };
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function pointInRect(p: Pt, r: MarqueeRect): boolean {
  return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
}

function boxIntersectsRect(b: Box, r: MarqueeRect): boolean {
  return b.left <= r.right && b.right >= r.left && b.top <= r.bottom && b.bottom >= r.top;
}

function orient(a: Pt, b: Pt, c: Pt): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(a: Pt, b: Pt, c: Pt): boolean {
  return (
    b.x >= Math.min(a.x, c.x) &&
    b.x <= Math.max(a.x, c.x) &&
    b.y >= Math.min(a.y, c.y) &&
    b.y <= Math.max(a.y, c.y)
  );
}

/** Inclusive segment–segment intersection (touching counts). */
function segmentsIntersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): boolean {
  const d1 = orient(p3, p4, p1);
  const d2 = orient(p3, p4, p2);
  const d3 = orient(p1, p2, p3);
  const d4 = orient(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  if (d1 === 0 && onSegment(p3, p1, p4)) return true;
  if (d2 === 0 && onSegment(p3, p2, p4)) return true;
  if (d3 === 0 && onSegment(p1, p3, p2)) return true;
  if (d4 === 0 && onSegment(p1, p4, p2)) return true;
  return false;
}

/** True when the segment touches the rectangle (endpoint inside or crossing an edge). */
function segmentIntersectsRect(a: Pt, b: Pt, r: MarqueeRect): boolean {
  if (pointInRect(a, r) || pointInRect(b, r)) return true;
  const corners: Pt[] = [
    { x: r.left, y: r.top },
    { x: r.right, y: r.top },
    { x: r.right, y: r.bottom },
    { x: r.left, y: r.bottom },
  ];
  for (let i = 0; i < 4; i++) {
    if (segmentsIntersect(a, b, corners[i]!, corners[(i + 1) % 4]!)) return true;
  }
  return false;
}

function bboxOf(points: Pt[]): Box | null {
  if (!points.length) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const p of points) {
    if (p.x < left) left = p.x;
    if (p.x > right) right = p.x;
    if (p.y < top) top = p.y;
    if (p.y > bottom) bottom = p.y;
  }
  return { left, top, right, bottom };
}

/**
 * Tools whose `pts` form the drawn polyline (the point hit test walks
 * them with the same consecutive-pair test). Two-anchor tools are not
 * here: their drawn line is `seg` / `extendedSegs`, not the anchor list.
 */
const POLYLINE_TYPES = new Set([
  "brush",
  "highlighter",
  "path",
  "polyline",
  "arc",
  "arrowmarker",
  "arrowup",
  "arrowdown",
  "rotatedrect",
  "xabcd",
  "cypher",
  "abcd",
  "headshoulders",
  "trianglepattern",
  "threedrives",
  "elliottimpulse",
  "elliottcorrection",
  "elliotttriangle",
  "elliottdouble",
  "elliotttriple",
]);

/**
 * Tools the point hit test already grabs by their anchors' bounding box
 * (hitHull) or whose rendered shape is an area / curve that segment
 * tests cannot cover exactly: fans, arcs, circles, gann, spiral,
 * sector, forecast, and the annotation / pattern tools' area fallback.
 * Line tools are deliberately absent — their bounding box is mostly
 * empty space.
 */
const HULL_TYPES = new Set([
  ...POLYLINE_TYPES,
  "trendangle",
  "flatbottom",
  "disjointchannel",
  "regression",
  "pitchfork",
  "schiffpitchfork",
  "modschiffpitchfork",
  "insidepitchfork",
  "cycliclines",
  "timecycles",
  "sineline",
  "barspattern",
  "ghostfeed",
  "anchoredvwap",
  "pricerange",
  "daterange",
  "datepricerange",
  "textnote",
  "pricenote",
  "pin",
  "callout",
  "comment",
  "pricelabel",
  "signpost",
  "flagmark",
  "fibextension3",
  "fibchannel",
  "fibtimezone",
  "fibtime",
  "fibwedge",
  "gannfan",
  "fibarcs",
  "fibcircles",
  "pitchfan",
  "fibspeedfan",
  "fibspiral",
  "sector",
  "forecast",
  "gannfixed",
  "gannsquare",
  "circle",
]);

/** All resolved anchor / vertex points of an entry (for the hull test). */
function entryPoints(e: ResolvedEntry): Pt[] {
  const out: Pt[] = [];
  if (e.x1 !== null && e.y1 !== null) out.push({ x: e.x1, y: e.y1 });
  if (e.x2 !== null && e.y2 !== null) out.push({ x: e.x2, y: e.y2 });
  if (e.x3 != null && e.y3 != null) out.push({ x: e.x3, y: e.y3 });
  for (const p of e.pts ?? []) out.push(p);
  return out;
}

/**
 * Does this drawing's rendered shape intersect the marquee rectangle?
 * `paneWidth` is the chart pane width in pixels (for fib levels and
 * rays extended to the pane edges).
 */
export function drawingIntersectsMarquee(
  e: ResolvedEntry,
  rect: MarqueeRect,
  paneWidth: number,
): boolean {
  if (e.unresolved) return false;
  const t = e.d.type;
  const pts = e.pts ?? [];

  // ── 1. Segments ──────────────────────────────────────────────────
  const segs: Array<[Pt, Pt]> = [];
  if (e.seg) segs.push([{ x: e.seg.x1, y: e.seg.y1 }, { x: e.seg.x2, y: e.seg.y2 }]);
  for (const s of e.extendedSegs ?? []) {
    segs.push([{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }]);
  }
  if (POLYLINE_TYPES.has(t)) {
    for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1]!, pts[i]!]);
  }
  if (t === "curve" || t === "doublecurve") {
    // The body is the same sampled list the renderer strokes (see
    // hit-test): the extended samples when Extend is on, else the true
    // Bézier through the anchors and control points.
    const [a, b] = pts;
    const ctrl = e.controlPts ?? [];
    const c = ctrl[0];
    const d = ctrl[1];
    const line =
      e.extendedCurve ?? (a && b && c ? sampleCurve(curvePath(t, a, b, c, d)) : a && b ? [a, b] : []);
    for (let i = 1; i < line.length; i++) segs.push([line[i - 1]!, line[i]!]);
  }
  if (
    t === "channel" &&
    e.x1 !== null && e.y1 !== null && e.x2 !== null && e.y2 !== null && e.x3 != null && e.y3 != null
  ) {
    // The offset line runs parallel to the main line from the third anchor.
    segs.push([
      { x: e.x3, y: e.y3 },
      { x: e.x3 + (e.x2 - e.x1), y: e.y3 + (e.y2 - e.y1) },
    ]);
  }
  if ((t === "fibonacci" || t === "fibextension") && e.fibLevels) {
    const xL = e.d.extendLeft ? 0 : Math.min(e.x1 ?? 0, e.x2 ?? 0);
    const xR = e.d.extendRight ? paneWidth : Math.max(e.x1 ?? 0, e.x2 ?? 0);
    if (e.x1 !== null && e.x2 !== null) {
      if (e.d.fibShowConnector !== false && e.y1 !== null && e.y2 !== null) {
        segs.push([{ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }]);
      }
      for (const lvl of e.fibLevels) {
        if (lvl.y === null) continue;
        segs.push([{ x: xL, y: lvl.y }, { x: xR, y: lvl.y }]);
      }
    }
  }
  for (const [a, b] of segs) {
    if (segmentIntersectsRect(a, b, rect)) return true;
  }

  // ── 2. Boxes ─────────────────────────────────────────────────────
  const boxes: Box[] = [];
  if (e.volumeProfile) {
    const vp = e.volumeProfile;
    boxes.push({ left: vp.left, right: vp.right, top: vp.top, bottom: vp.bottom });
    if (vp.result.kind !== "profile") {
      // No profile drawn: the label is the drawing (see hit-test).
      boxes.push({
        left: vp.label.x - 90,
        right: vp.label.x + 90,
        top: vp.label.y - 16,
        bottom: vp.label.y + 16,
      });
    }
  }
  if (t === "position" && e.x1 !== null && e.x2 !== null && e.y1 !== null) {
    const ys = [e.y1, e.yStop ?? e.y1, e.yTarget ?? e.y1];
    boxes.push({
      left: Math.min(e.x1, e.x2),
      right: Math.max(e.x1, e.x2),
      top: Math.min(...ys),
      bottom: Math.max(...ys),
    });
  }
  if (
    (t === "rectangle" || t === "ellipse" || t === "triangle" || t === "gannbox") &&
    e.x1 !== null && e.y1 !== null && e.x2 !== null && e.y2 !== null
  ) {
    // Ellipse / triangle use their bounding box — an over-approximation
    // at the corners, matching the point hit test (hitBoxShape).
    boxes.push({
      left: Math.min(e.x1, e.x2),
      right: Math.max(e.x1, e.x2),
      top: Math.min(e.y1, e.y2),
      bottom: Math.max(e.y1, e.y2),
    });
  }
  if (t === "image") {
    const c = pts[0];
    const { cssWidth: w, cssHeight: h } = e.d;
    if (c && w && h) {
      boxes.push({ left: c.x - w / 2, right: c.x + w / 2, top: c.y - h / 2, bottom: c.y + h / 2 });
    }
  }
  if ((t === "icon" || t === "emoji") && pts[0]) {
    const size = e.d.iconSize ?? DEFAULT_ICON_SIZE;
    const corners = iconCorners(pts[0], size, e.d.angle ?? Math.PI / 2);
    const box = bboxOf(corners);
    if (box) boxes.push(box);
  }
  if (t === "text" && e.x1 !== null && e.y1 !== null) {
    // Same estimate as the point hit test (hitText).
    const size = e.d.fontSize ?? 14;
    const lines = (e.d.text ?? "Text").split("\n");
    const longest = lines.reduce((m, l) => Math.max(m, l.length), 4);
    boxes.push({
      left: e.x1,
      right: e.x1 + longest * size * 0.6,
      top: e.y1,
      bottom: e.y1 + lines.length * size * 1.3,
    });
  }
  const tb = textBoxes.get(e.d.id);
  if (tb) boxes.push({ left: tb.x, right: tb.x + tb.w, top: tb.y, bottom: tb.y + tb.h });
  for (const b of rangeLabelBoxes.get(e.d.id) ?? []) {
    boxes.push({ left: b.x, right: b.x + b.w, top: b.y, bottom: b.y + b.h });
  }
  for (const b of boxes) {
    if (boxIntersectsRect(b, rect)) return true;
  }

  // ── 3. Infinite lines ────────────────────────────────────────────
  if (t === "horizontal" && e.y1 !== null) {
    if (e.y1 >= rect.top && e.y1 <= rect.bottom) return true;
  }
  if (t === "vertical" && e.x1 !== null) {
    if (e.x1 >= rect.left && e.x1 <= rect.right) return true;
  }
  if (t === "crossline" && pts[0]) {
    if (
      (pts[0].y >= rect.top && pts[0].y <= rect.bottom) ||
      (pts[0].x >= rect.left && pts[0].x <= rect.right)
    ) {
      return true;
    }
  }
  if (t === "horzray" && pts[0]) {
    if (pts[0].y >= rect.top && pts[0].y <= rect.bottom && rect.right >= pts[0].x) return true;
  }

  // ── 4. Hull (anchor bounding box) for area / curve tools ────────
  if (HULL_TYPES.has(t)) {
    const box = bboxOf(entryPoints(e));
    if (box && boxIntersectsRect(box, rect)) return true;
  }

  return false;
}

/** Ids of the entries whose rendered shape intersects the marquee rectangle. */
export function marqueeSelect(
  entries: ResolvedEntry[],
  rect: MarqueeRect,
  paneWidth: number,
): string[] {
  const out: string[] = [];
  for (const e of entries) {
    if (drawingIntersectsMarquee(e, rect, paneWidth)) out.push(e.d.id);
  }
  return out;
}
