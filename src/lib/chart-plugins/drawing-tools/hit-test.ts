import { dist, distToSegment, type Pt, pointInBox } from "./geometry";
import { imageCorners, textBoxes } from "./annotationtools";
import { hitFibArcs, hitFibCircles, hitRayFan, hitSpeedFan, hitSpiral, pitchfanTargets } from "./fibtools";
import { gannBox, hitGannSquare } from "./gann";
import { hitIconTool } from "./icontools";
import { curvePath, sampleCurve } from "./shapetools";
import { hitSector, rangeLabelBoxes } from "./measuretools";
import { hitForecast } from "./forecast";
import { RECT_HANDLE_MIN_EDGE } from "./renderers";
import type { Hit, HitRegion, PriceKey, ResolvedEntry, TimeKey } from "./types";

// TradingView's interaction tolerances (mouse / touch): an anchor is hit
// within its radius (6 / 13) plus 2 / 13; a line or curve within 3 / 13 plus
// half its width.
const MOUSE = { anchorRadius: 6, anchor: 2, line: 3, curve: 3 };
const TOUCH = { anchorRadius: 13, anchor: 13, line: 13, curve: 13 };
// Hover affordance (A-039): the pointer highlights a drawing from a little
// farther away than a click grabs it — a 1px line is almost impossible to
// hover exactly, and TradingView shows its floating toolbar on a
// near-hover. Click / drag / double-click keep the tight MOUSE tolerances;
// only the hover path uses these.
const HOVER = { anchorRadius: 6, anchor: 2, line: 8, curve: 8 };

/** Pixel tolerances for one drawing. */
interface Tol {
  handle: number;
  line: number;
  curve: number;
}

/** Nearest candidate within tolerance wins (M5): overlapping handles
 * used to resolve by check order, so the wrong handle could grab. Ties
 * keep the first-listed candidate (the old precedence). */
function nearest<T>(cands: { dist: number; value: T }[], tol: number): T | null {
  let best: T | null = null;
  let bestDist = Infinity;
  for (const c of cands) {
    if (c.dist <= tol && c.dist < bestDist) {
      bestDist = c.dist;
      best = c.value;
    }
  }
  return best;
}

/** A click on a resolved drawn segment (M3): the trend angle's derived
 * segment, or an extended line tool's resolved geometry. */
function hitSegs(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.seg && distToSegment(p, { x: e.seg.x1, y: e.seg.y1 }, { x: e.seg.x2, y: e.seg.y2 }) <= tol.line) {
    return bodyHit(e);
  }
  if (e.extendedSegs?.some((s) => distToSegment(p, { x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }) <= tol.line)) {
    return bodyHit(e);
  }
  return null;
}

/**
 * Topmost (last-drawn) drawing wins, matching visual stacking order.
 * `scale` > 1 means touch input.
 *
 * Handles beat bodies ACROSS drawings (A-029): when two boxes overlap,
 * the outer box's body used to swallow the inner box's corner, so the
 * inner box could never be grabbed. Now pass 1 collects a handle hit
 * (corner / vertex / anchor / edge midpoint) from ANY drawing first,
 * and only when no drawing has a handle under the cursor does pass 2
 * fall through to bodies, topmost-first as before. TradingView behaves
 * the same way: the drawing whose corner or handle you are touching is
 * the one you get. Within one drawing handles already win over its own
 * body (each hitEntry checks handles first), so pass 1 only changes
 * the cross-drawing order. A horizontal/vertical line or a text tool
 * returns a "point" hit for its body grab, not a handle, so those are
 * excluded from pass 1 and compete as bodies in pass 2.
 */
export function hitTest(entries: ResolvedEntry[], p: Pt, scale = 1, hover = false): Hit | null {
  const t = hover ? HOVER : scale > 1 ? TOUCH : MOUSE;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.unresolved) continue;
    const half = (e.d.width ?? 2) / 2;
    const hit = hitEntry(e, p, { handle: t.anchorRadius + t.anchor, line: t.line + half, curve: t.curve });
    if (hit && hit.region.kind !== "body" && !isBodyPoint(e, hit)) return hit;
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.unresolved) continue;
    const half = (e.d.width ?? 2) / 2;
    const hit = hitEntry(e, p, { handle: t.anchorRadius + t.anchor, line: t.line + half, curve: t.curve });
    if (hit) return hit;
  }
  return null;
}

/** A "point" hit that is the drawing's body grab, not a handle: a
 * horizontal or vertical line is grabbed anywhere along it, and a text
 * tool anywhere in its text area. Every other type's "point" hit sits
 * on an anchor and is a handle. */
function isBodyPoint(e: ResolvedEntry, hit: Hit): boolean {
  return hit.region.kind === "point" && (e.d.type === "horizontal" || e.d.type === "vertical" || e.d.type === "text");
}

function hitEntry(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  switch (e.d.type) {
    case "trendline":
      return hitTrendline(e, p, tol);
    case "horizontal":
      return hitHorizontal(e, p, tol);
    case "rectangle":
      return hitRectangle(e, p, tol);
    case "fibonacci":
      return hitFibonacci(e, p, tol);
    case "position":
      return hitPosition(e, p, tol);
    case "arrow":
      return hitTrendline(e, p, tol);
    case "fibextension":
      return hitFibonacci(e, p, tol);
    case "vertical":
      return hitVertical(e, p, tol);
    case "channel":
      return hitChannel(e, p, tol);
    case "ellipse":
    case "triangle":
      return hitBoxShape(e, p, tol);
    case "text":
      return hitText(e, p, tol);
    case "brush":
    case "highlighter":
      return hitBrush(e, p, tol);
    case "arrowmarker":
    case "arrowup":
    case "arrowdown":
    case "rotatedrect":
    case "path":
    case "circle":
    case "polyline":
    case "arc":
      return hitVertices(e, p, tol) ?? hitBrush(e, p, tol) ?? hitHull(e, p);
    case "curve":
    case "doublecurve": {
      // Control points and vertices compete by distance (M5): the
      // nearest handle within tolerance wins, ties going to the control
      // point (the old precedence) — dragging one bends the curve, not
      // an anchor.
      const ctrl = e.controlPts ?? [];
      const handle = nearest<Hit>(
        [
          ...ctrl.map((c, i) => ({
            dist: dist(p, c),
            value: { id: e.d.id, region: { kind: "controlPoint", index: i } } as Hit,
          })),
          ...(e.pts ?? []).map((pt, i) => ({
            dist: dist(p, pt),
            value: { id: e.d.id, region: { kind: "vertex", index: i } } as Hit,
          })),
        ],
        tol.handle,
      );
      if (handle) return handle;
      const [a, b] = e.pts ?? [];
      if (!a || !b) return null;
      const c = ctrl[0];
      const d = ctrl[1];
      // The body is the same sampled list the renderer strokes — the
      // extended samples when Extend is on — so a click on the visible
      // curve (including its extension) selects it and a click off it
      // does not.
      const line = e.extendedCurve ?? (c ? sampleCurve(curvePath(e.d.type, a, b, c, d)) : [a, b]);
      for (let i = 1; i < line.length; i++) {
        if (distToSegment(p, line[i - 1]!, line[i]!) <= tol.line) return { id: e.d.id, region: { kind: "body" } };
      }
      return null;
    }
    case "xabcd":
    case "cypher":
    case "abcd":
    case "headshoulders":
    case "trianglepattern":
    case "threedrives":
    case "elliottimpulse":
    case "elliottcorrection":
    case "elliotttriangle":
    case "elliottdouble":
    case "elliotttriple":
      return hitVertices(e, p, tol) ?? hitBrush(e, p, tol);
    case "horzray": {
      const a = e.pts?.[0];
      if (!a) return null;
      if (dist(p, a) <= tol.handle) return { id: e.d.id, region: { kind: "vertex", index: 0 } };
      return hitTextBox(e, p) ?? (Math.abs(p.y - a.y) <= tol.line && p.x >= a.x - tol.line ? bodyHit(e) : null);
    }
    case "crossline": {
      const a = e.pts?.[0];
      if (!a) return null;
      if (dist(p, a) <= tol.handle) return { id: e.d.id, region: { kind: "vertex", index: 0 } };
      return Math.abs(p.y - a.y) <= tol.line || Math.abs(p.x - a.x) <= tol.line ? bodyHit(e) : null;
    }
    case "trendangle":
    case "flatbottom":
    case "disjointchannel":
    case "regression":
    case "pitchfork":
    case "schiffpitchfork":
    case "modschiffpitchfork":
    case "insidepitchfork":
    case "cycliclines":
    case "timecycles":
    case "sineline":
    case "barspattern":
    case "ghostfeed":
    case "anchoredvwap":
    case "pricerange":
    case "daterange":
    case "datepricerange": {
      // D8: the stats label is part of the drawing — clicking it selects it.
      if ((rangeLabelBoxes.get(e.d.id) ?? []).some((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h))
        return bodyHit(e);
      return hitVertices(e, p, tol) ?? hitTextBox(e, p) ?? hitSegs(e, p, tol) ?? hitBrush(e, p, tol) ?? hitHull(e, p);
    }
    case "textnote":
    case "pricenote":
    case "pin":
    case "callout":
    case "comment":
    case "pricelabel":
    case "signpost":
    case "flagmark":
      return hitVertices(e, p, tol) ?? hitTextBox(e, p) ?? hitBrush(e, p, tol) ?? hitHull(e, p);
    case "image": {
      const c = e.pts?.[0];
      const { cssWidth: w, cssHeight: h } = e.d;
      if (!c || !w || !h) return null;
      if (e.state === "selected") {
        const corners = imageCorners(c, w, h);
        const corner = nearest<Hit>(
          corners.map((corner, i) => ({ dist: dist(p, corner), value: { id: e.d.id, region: { kind: "imageCorner", index: i } } as Hit })),
          tol.handle,
        );
        if (corner) return corner;
      }
      const inside = p.x >= c.x - w / 2 && p.x <= c.x + w / 2 && p.y >= c.y - h / 2 && p.y <= c.y + h / 2;
      return inside ? { id: e.d.id, region: { kind: "body" } } : null;
    }
    case "table":
      return hitTextBox(e, p) ?? hitVertices(e, p, tol);
    case "gannbox": {
      // Its two points plus the other two corners; inside the box (filled) is the body.
      const [a, b] = e.pts ?? [];
      if (!a || !b) return hitVertices(e, p, tol);
      const corners = [a, b, { x: a.x, y: b.y }, { x: b.x, y: a.y }];
      const corner = nearest<Hit>(
        corners.map((c, i) => ({ dist: dist(p, c), value: { id: e.d.id, region: { kind: "vertex", index: i } } as Hit })),
        tol.handle,
      );
      if (corner) return corner;
      const l = Math.min(a.x, b.x) - tol.line;
      const r = Math.max(a.x, b.x) + tol.line;
      const t = Math.min(a.y, b.y) - tol.line;
      const btm = Math.max(a.y, b.y) + tol.line;
      return p.x >= l && p.x <= r && p.y >= t && p.y <= btm ? { id: e.d.id, region: { kind: "body" } } : null;
    }
    case "gannfixed":
    case "gannsquare": {
      const [a, b] = e.pts ?? [];
      const v = hitVertices(e, p, tol);
      if (v || !a || !b) return v;
      const box = gannBox(e.d.type, a, b, e.d.reverse === true);
      return box && hitGannSquare(p, box.start, box.end, box.start, tol.line, tol.curve) ? { id: e.d.id, region: { kind: "body" } } : null;
    }
    case "pitchfan": {
      const [a, b, c] = e.pts ?? [];
      const v = hitVertices(e, p, tol);
      if (v || !a || !b) return v;
      if (!c) return hitRayFan(a, [b], p, tol.line, false) ? { id: e.d.id, region: { kind: "body" } } : null;
      const on = distToSegment(p, b, c) <= tol.line || hitRayFan(a, pitchfanTargets(b, c), p, tol.line, true);
      return on ? { id: e.d.id, region: { kind: "body" } } : null;
    }
    case "fibspeedfan": {
      const [a, b] = e.pts ?? [];
      const v = hitVertices(e, p, tol);
      if (v || !a || !b) return v;
      return hitSpeedFan(a, b, p, tol.line) ? { id: e.d.id, region: { kind: "body" } } : null;
    }
    case "fibcircles":
    case "fibarcs": {
      const [a, b] = e.pts ?? [];
      const v = hitVertices(e, p, tol);
      if (v || !a || !b) return v;
      if (distToSegment(p, a, b) <= tol.line) return { id: e.d.id, region: { kind: "body" } };
      const on = e.d.type === "fibarcs" ? hitFibArcs(a, b, p, tol.curve) !== null : hitFibCircles(a, b, p, tol.curve);
      return on ? { id: e.d.id, region: { kind: "body" } } : null;
    }
    case "forecast": {
      const v = hitVertices(e, p, tol);
      const [a, b] = e.pts ?? [];
      if (v || !a || !b) return v;
      return hitForecast(e.d.id, { source: a, target: b }, p) ? { id: e.d.id, region: { kind: "body" } } : null;
    }
    case "frvp":
    case "avp": {
      const profile = e.volumeProfile;
      // All four box corners are handles (A-029): the resolved anchors
      // (e.pts) are only two opposite corners — the derived hi/lo
      // corners for FRVP, the anchor at POC height for AVP — so the
      // other two corners were body-only and an overlapping outer box
      // swallowed them. Each corner maps to the anchor sharing its time
      // (the box's left edge belongs to the first anchor, the right edge
      // to the second), so dragging a corner resizes the range from that
      // side exactly like dragging the anchor itself; the price is
      // re-derived from the profile on every resolve, as for the
      // existing vertex handles. An AVP's right edge is the latest bar,
      // not a stored anchor, so its right corners have no anchor to map
      // to and stay body-only. The anchor itself (AVP: POC height) is
      // still a handle via hitVertices below; nearest wins across both.
      if (profile) {
        const { left, right, top, bottom } = profile;
        const pts = e.pts ?? [];
        const corner = nearest<Hit>(
          [
            { x: left, y: top }, { x: right, y: top },
            { x: left, y: bottom }, { x: right, y: bottom },
          ].flatMap((c) => {
            const idx = pts.findIndex((pt) => Math.abs(pt.x - c.x) < 0.5);
            return idx < 0
              ? []
              : [{ dist: dist(p, c), value: { id: e.d.id, region: { kind: "vertex", index: idx } } as Hit }];
          }),
          tol.handle,
        );
        if (corner) return corner;
      }
      const vertex = hitVertices(e, p, tol);
      if (vertex || !profile) return vertex;
      const { label, result, bars } = profile;
      // A-034/A-044: the histogram box is REMOVED — there is no box hit
      // area. The body is the row bars only: a click on a bar selects
      // the profile, a click in the empty space between bars (or where
      // the box used to be) does not. The bars are read off the resolved
      // entry (profile.bars, computed at resolve time by profileBarRows),
      // so hit-testing works between a data change and the next repaint
      // and can never disagree with the picture. When the profile has
      // no data the old label-box fallback still applies. A hand-built
      // entry with no bars (no resolved row data — the overlap tests)
      // falls back to the box, so handle-vs-body precedence still
      // resolves; production entries always carry bars.
      const inside = result.kind === "profile"
        ? bars !== undefined
          ? bars.some(
              (b) => p.x >= b.x - tol.line && p.x <= b.x + b.w + tol.line && p.y >= b.y - tol.line && p.y <= b.y + b.h + tol.line,
            )
          : p.x >= profile.left - tol.line && p.x <= profile.right + tol.line && p.y >= profile.top - tol.line && p.y <= profile.bottom + tol.line
        : Math.abs(p.x - label.x) <= 90 && Math.abs(p.y - label.y) <= 16;
      return inside ? { id: e.d.id, region: { kind: "body" } } : null;
    }
    case "sector": {
      const [a, b, c] = e.pts ?? [];
      const v = hitVertices(e, p, tol);
      if (v || !a || !b) return v;
      const on = distToSegment(p, a, b) <= tol.line || (c !== undefined && (distToSegment(p, a, c) <= tol.line || hitSector(a, b, c, p)));
      return on ? { id: e.d.id, region: { kind: "body" } } : null;
    }
    case "fibspiral": {
      const [a, b] = e.pts ?? [];
      const v = hitVertices(e, p, tol);
      if (v || !a || !b) return v;
      const far = { x: b.x + (b.x - a.x) * 1e4, y: b.y + (b.y - a.y) * 1e4 };
      if (distToSegment(p, a, far) <= tol.line || hitSpiral(a, b, e.d.counterclockwise === true, p, tol.curve)) {
        return { id: e.d.id, region: { kind: "body" } };
      }
      return null;
    }
    case "icon":
    case "emoji":
      return hitIconTool(e, p, tol.handle);
    case "fibextension3":
    case "fibchannel":
    case "fibtimezone":
    case "fibtime":
    case "fibwedge":
    case "gannfan":
      return hitVertices(e, p, tol) ?? hitBrush(e, p, tol) ?? hitHull(e, p);
    default:
      return null;
  }
}

// Text tools are also grabbed by their text box.
function hitTextBox(e: ResolvedEntry, p: Pt): Hit | null {
  const r = textBoxes.get(e.d.id);
  if (!r) return null;
  const pad = e.d.type === "table" ? 9 : 8;
  return p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad ? bodyHit(e) : null;
}

// Area tools (fans, circles, channels) are also grabbed inside their anchors' box.
function hitHull(e: ResolvedEntry, p: Pt): Hit | null {
  const pts = e.pts ?? [];
  if (pts.length < 2) return null;
  const xs = pts.map((q) => q.x);
  const ys = pts.map((q) => q.y);
  return pointInBox(p, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), 0) ? bodyHit(e) : null;
}

// Any anchor of a point-list drawing drags on its own; the nearest
// within tolerance wins (M5), not the last in the list.
function hitVertices(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  const pts = e.pts ?? [];
  return nearest<Hit>(
    pts.map((pt, i) => ({ dist: dist(p, pt), value: { id: e.d.id, region: { kind: "vertex", index: i } } as Hit })),
    tol.handle,
  );
}

// A brush stroke is grabbed anywhere along it and moves as a whole.
function hitBrush(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  const pts = e.pts ?? [];
  for (let i = 1; i < pts.length; i++) {
    if (distToSegment(p, pts[i - 1]!, pts[i]!) <= tol.line) return bodyHit(e);
  }
  return null;
}

function hitVertical(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.x1 === null || Math.abs(p.x - e.x1) > tol.line) return null;
  return { id: e.d.id, region: { kind: "point", timeKey: "time", priceKey: null } };
}

function hitChannel(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  // The offset handle sits on the offset line's own anchor (x3, y3) — the
  // renderer draws it there (M4) — and competes with the main anchors by
  // distance (M5), not by check order. A legacy channel without time3
  // falls back to the main line's x, as the renderer does.
  const x3 = e.x3 ?? e.x1;
  const handle = nearest<Hit>(
    [
      ...(e.x1 !== null && e.y1 !== null
        ? [{ dist: dist(p, { x: e.x1, y: e.y1 }), value: pointHit(e, "time", "price") }]
        : []),
      ...(e.x2 !== null && e.y2 !== null
        ? [{ dist: dist(p, { x: e.x2, y: e.y2 }), value: pointHit(e, "time2", "price2") }]
        : []),
      ...(x3 !== null && e.y3 != null
        ? [{ dist: dist(p, { x: x3, y: e.y3 }), value: pointHit(e, "time3", "price3") }]
        : []),
    ],
    tol.handle,
  );
  if (handle) return handle;
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null || e.y3 == null || x3 === null) return null;
  const dx = e.x2 - e.x1;
  const dy = e.y2 - e.y1;
  const onMain = distToSegment(p, { x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }) <= tol.line;
  const onOff = distToSegment(p, { x: x3, y: e.y3 }, { x: x3 + dx, y: e.y3 + dy }) <= tol.line;
  return onMain || onOff ? bodyHit(e) : null;
}

// Ellipse / triangle: corner anchors resize, body = inside the bounding box.
function hitBoxShape(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return null;
  const corner = rectCornerHit(e, p, tol);
  if (corner) return corner;
  return pointInBox(p, e.x1, e.y1, e.x2, e.y2, tol.line) ? bodyHit(e) : null;
}

function hitText(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.x1 === null || e.y1 === null) return null;
  const size = e.d.fontSize ?? 14;
  const lines = (e.d.text ?? "Text").split("\n");
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 4);
  const w = longest * size * 0.6;
  const h = lines.length * size * 1.3;
  const inside =
    p.x >= e.x1 - tol.line &&
    p.x <= e.x1 + w + tol.line &&
    p.y >= e.y1 - tol.line &&
    p.y <= e.y1 + h + tol.line;
  return inside
    ? { id: e.d.id, region: { kind: "point", timeKey: "time", priceKey: "price" } }
    : null;
}

function pointHit(e: ResolvedEntry, timeKey: TimeKey | null, priceKey: PriceKey | null): Hit {
  return { id: e.d.id, region: { kind: "point", timeKey, priceKey } };
}

// Position handles (A-033, measured from the owner's real-TradingView video,
// 3 Dec 2026 — the de650fe mapping was WRONG for positions and is reverted
// here): TradingView draws exactly FOUR handles, and each moves ONE thing.
// The left edge is the fixed start time, so its three handles are LEVEL-ONLY
// (null time key): top-left sets the target, mid-left (circle) sets the entry,
// bottom-left sets the stop — dragging the top-left across the video's three
// drags moved the target 1.248→1.072→0.961→1.435 while the left edge stayed
// exactly x=112. The mid-right square (right edge, entry level) is TIME-ONLY
// (time2, null level): dragging it 424→639→408 moved only the right edge,
// the levels and labels never budged. There are NO handles at the right
// corners on TradingView — a grab there is a body drag (moves the whole
// position), so the (xb, yTarget) / (xb, yStop) candidates are gone. The
// overlap fix from A-029 is KEPT: the two-pass hitTest prefers any handle
// over every body, and when two positions' handles coincide the topmost
// (last-drawn) one wins — a level-only handle still beats the underlying body.
// Body = anywhere inside the entry↔stop↔target span.
// Overlapping handles resolve to the NEAREST (M5), not first-match.
function hitPosition(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  const { x1, x2, y1, yStop, yTarget } = e;
  if (x1 === null || x2 === null || y1 === null) return null;
  const xa = Math.min(x1, x2);
  const xb = Math.max(x1, x2);
  // Four handles, each moving exactly one thing (see above): the three left
  // handles are level-only, the mid-right handle is time-only, and the right
  // corners are body-only — there is no handle there on TradingView.
  const handle = nearest<Hit>(
    [
      ...(yTarget != null
        ? [{ dist: dist(p, { x: xa, y: yTarget }), value: pointHit(e, null, "targetPrice") }]
        : []),
      ...(yStop != null
        ? [{ dist: dist(p, { x: xa, y: yStop }), value: pointHit(e, null, "stopPrice") }]
        : []),
      { dist: dist(p, { x: xa, y: y1 }), value: pointHit(e, null, "price") },
      { dist: dist(p, { x: xb, y: y1 }), value: pointHit(e, "time2", null) },
    ],
    tol.handle,
  );
  if (handle) return handle;
  const ys = [y1, yStop ?? y1, yTarget ?? y1];
  const top = Math.min(...ys);
  const bot = Math.max(...ys);
  const inside =
    p.x >= xa - tol.line && p.x <= xb + tol.line && p.y >= top - tol.line && p.y <= bot + tol.line;
  return inside ? bodyHit(e) : null;
}

function bodyHit(e: ResolvedEntry): Hit {
  return { id: e.d.id, region: { kind: "body" } };
}

/** Anchor-handle check shared by all two-point drawings: the nearest
 * anchor within tolerance wins (M5). */
function anchorHit(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  return nearest<Hit>(
    [
      ...(e.x1 !== null && e.y1 !== null
        ? [{ dist: dist(p, { x: e.x1, y: e.y1 }), value: pointHit(e, "time", "price") }]
        : []),
      ...(e.x2 !== null && e.y2 !== null
        ? [{ dist: dist(p, { x: e.x2, y: e.y2 }), value: pointHit(e, "time2", "price2") }]
        : []),
    ],
    tol.handle,
  );
}

function hitTrendline(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  const anchor = anchorHit(e, p, tol);
  if (anchor) return anchor;
  // The label's text box is clickable (inline editing) — it sits off the
  // line, so without this the manager's inTextBox route could never fire.
  const boxHit = hitTextBox(e, p);
  if (boxHit) return boxHit;
  const seg =
    e.seg ??
    (e.x1 !== null && e.y1 !== null && e.x2 !== null && e.y2 !== null
      ? { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 }
      : null);
  if (!seg) return null;
  const near = distToSegment(p, { x: seg.x1, y: seg.y1 }, { x: seg.x2, y: seg.y2 }) <= tol.line;
  return near ? bodyHit(e) : null;
}

// A horizontal line only has a price — dragging it anywhere moves the price.
function hitHorizontal(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.y1 === null || (Math.abs(p.y - e.y1) > tol.line && !hitTextBox(e, p))) return null;
  return { id: e.d.id, region: { kind: "point", timeKey: null, priceKey: "price" } };
}

function hitRectangle(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) return null;
  // Corners and edge midpoints compete by distance (M5): the nearest
  // handle within tolerance wins, ties going to the corner (the old
  // corner-first precedence).
  const handle = nearest<Hit>([...rectCornerCands(e, p), ...rectEdgeCands(e, p)], tol.handle);
  if (handle) return handle;
  return pointInBox(p, e.x1, e.y1, e.x2, e.y2, tol.line) ? bodyHit(e) : null;
}

// Edge-midpoint handles: each moves ONE side only, so the hit region carries
// a single key (the other stays null). Which stored key an edge is resolved
// at hit time, so dragging past the opposite edge inverts the rectangle
// naturally — the dragged key stays the dragged edge. A midpoint handle
// that the renderer hides (edge shorter than RECT_HANDLE_MIN_EDGE — the
// narrow-rectangle six-handle case on live TV) is not hit-testable either:
// the point falls through to the body hit below.
function rectEdgeCands(e: ResolvedEntry, p: Pt): { dist: number; value: Hit }[] {
  const left = Math.min(e.x1!, e.x2!);
  const right = Math.max(e.x1!, e.x2!);
  const top = Math.min(e.y1!, e.y2!);
  const bottom = Math.max(e.y1!, e.y2!);
  const midX = (left + right) / 2;
  const midY = (top + bottom) / 2;
  const topKey: PriceKey = e.y1! <= e.y2! ? "price" : "price2";
  const bottomKey: PriceKey = e.y1! <= e.y2! ? "price2" : "price";
  const leftKey: TimeKey = e.x1! <= e.x2! ? "time" : "time2";
  const rightKey: TimeKey = e.x1! <= e.x2! ? "time2" : "time";
  const wide = right - left >= RECT_HANDLE_MIN_EDGE;
  const tall = bottom - top >= RECT_HANDLE_MIN_EDGE;
  const edges: { x: number; y: number; region: HitRegion }[] = [
    ...(wide
      ? [
          { x: midX, y: top, region: { kind: "point" as const, timeKey: null, priceKey: topKey } },
          { x: midX, y: bottom, region: { kind: "point" as const, timeKey: null, priceKey: bottomKey } },
        ]
      : []),
    ...(tall
      ? [
          { x: left, y: midY, region: { kind: "point" as const, timeKey: leftKey, priceKey: null } },
          { x: right, y: midY, region: { kind: "point" as const, timeKey: rightKey, priceKey: null } },
        ]
      : []),
  ];
  return edges.map((edge) => ({ dist: dist(p, edge), value: { id: e.d.id, region: edge.region } }));
}

// Each corner maps to the time/price keys it controls, so dragging a derived
// corner (e.g. x1,y2) resizes via time + price2 like TradingView.
function rectCornerHit(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  return nearest<Hit>(rectCornerCands(e, p), tol.handle);
}

function rectCornerCands(e: ResolvedEntry, p: Pt): { dist: number; value: Hit }[] {
  const corners = [
    { x: e.x1!, y: e.y1!, timeKey: "time", priceKey: "price" },
    { x: e.x2!, y: e.y2!, timeKey: "time2", priceKey: "price2" },
    { x: e.x1!, y: e.y2!, timeKey: "time", priceKey: "price2" },
    { x: e.x2!, y: e.y1!, timeKey: "time2", priceKey: "price" },
  ] as const;
  return corners.map((c) => ({
    dist: dist(p, c),
    value: { id: e.d.id, region: { kind: "point", timeKey: c.timeKey, priceKey: c.priceKey } },
  }));
}

function hitFibonacci(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  const anchor = anchorHit(e, p, tol);
  if (anchor) return anchor;
  if (e.x1 === null || e.x2 === null || !e.fibLevels) return null;
  if (e.d.fibShowConnector !== false && e.y1 !== null && e.y2 !== null && distToSegment(p, { x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }) <= tol.line) return bodyHit(e);
  if (!e.d.extendLeft && p.x < Math.min(e.x1, e.x2) - tol.line) return null;
  if (!e.d.extendRight && p.x > Math.max(e.x1, e.x2) + tol.line) return null;
  const onLevel = e.fibLevels.some((lvl) => lvl.y !== null && Math.abs(p.y - lvl.y) <= tol.line);
  return onLevel ? bodyHit(e) : null;
}


/** Directional cursors follow the actual on-screen rectangle geometry, not
 * the original order of anchors (which can invert when resized). */
export type DrawingInteractionCursor = "pointer" | "grabbing" | "ew-resize" | "ns-resize" | "nwse-resize" | "nesw-resize";

export function drawingInteractionCursor(hit: Hit, entry?: ResolvedEntry, dragging = false): DrawingInteractionCursor {
  if (!entry || entry.d.locked) return "pointer";
  const region = hit.region;
  const normal = dragging ? "grabbing" : "pointer";
  if (entry.d.type !== "rectangle" || region.kind !== "point") return normal;
  if (region.timeKey && !region.priceKey) return "ew-resize";
  if (region.priceKey && !region.timeKey) return "ns-resize";
  if (!region.timeKey || !region.priceKey || entry.x1 === null || entry.x2 === null || entry.y1 === null || entry.y2 === null) return normal;
  const x = region.timeKey === "time" ? entry.x1 : entry.x2;
  const y = region.priceKey === "price" ? entry.y1 : entry.y2;
  const left = x <= (entry.x1 + entry.x2) / 2;
  const top = y <= (entry.y1 + entry.y2) / 2;
  return left === top ? "nwse-resize" : "nesw-resize";
}
