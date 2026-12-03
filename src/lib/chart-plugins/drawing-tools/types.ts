import type { TimedVolumeBar, VolumeProfileResult } from "./volume-profile";
import type { DrawingLine, DrawingTool } from "../../../pages/trading/constants";

/** A point in chart data space (unix-seconds time + price). */
export interface DataPoint {
  time: number;
  price: number;
}

export type EntryState = "normal" | "hovered" | "selected" | "preview";

/** A fibonacci retracement level resolved to pixel space. */
export interface ResolvedFibLevel {
  level: number;
  price: number;
  y: number | null;
  color: string;
  label: string;
  /** Per-level opacity 0..1 (TV: color + opacity per level); absent = 1. */
  opacity?: number;
  /** Per-level custom text (TV: editable on the chart, per level). */
  text?: string;
  /** Per-level line width / style (drawing.fibLevelStyles), else the shared Levels line style. */
  width?: number;
  lineStyle?: import("../../../pages/trading/constants").DrawingLineStyle;
}

/** A drawing with its anchor points resolved to pane pixel coordinates. */
export interface ResolvedEntry {
  d: DrawingLine;
  /** An explicit anchor could not be projected; not renderable or draggable. */
  unresolved?: boolean;
  x1: number | null;
  y1: number | null;
  x2: number | null;
  y2: number | null;
  /**
   * The segment actually drawn/hit for trendlines — differs from the anchors
   * when extendLeft/extendRight stretch the line to the pane edges.
   */
  seg?: { x1: number; y1: number; x2: number; y2: number };
  /**
   * The segments actually drawn for extended line tools (M3) — the
   * pitchfork's median/level rays, the regression channel's three lines,
   * the cyclic lines' verticals, the time cycles' arcs, the sine line's
   * wave — resolved to pane pixels and clamped to the pane, like
   * trendlineSegment. The hit test consumes these, so a click on visible
   * geometry selects the drawing and a click off it does not.
   */
  extendedSegs?: Array<{ x1: number; y1: number; x2: number; y2: number }>;
  fibLevels?: ResolvedFibLevel[];
  /** Trendline Δprice/%/bars readout, present while selected or previewing. */
  stats?: string[];
  /** Position tool: stop / target price rows resolved to pixel y. */
  yStop?: number | null;
  yTarget?: number | null;
  /** Third anchor (parallel channel offset line). */
  x3?: number | null;
  y3?: number | null;
  /** Brush stroke in pixels. */
  pts?: { x: number; y: number }[];
  /** Curve / double curve control points in pixels (separate from `pts`). */
  controlPts?: { x: number; y: number }[];
  /**
   * Curve / double curve: the drawn path as sampled pixels, extended past
   * the anchors to the pane edges when Extend is on. The renderer strokes
   * this list and the hit test consumes it, so visible curve and hit
   * geometry are the same list. Absent when Extend is off (the renderer
   * traces the true Bézier instead).
   */
  extendedCurve?: { x: number; y: number }[];
  volumeProfile?: {
    left: number; right: number; top: number; bottom: number;
    label: { x: number; y: number };
    partialHistory: boolean;
    result: VolumeProfileResult;
    /** Row-bar rects, computed at resolve time (profileBarRows) — the hit test reads these, never the last paint. Absent on hand-built entries (see hit-test). */
    bars?: Array<{ x: number; y: number; w: number; h: number }>;
    /** Exact "Tick volume · N ticks" lines when the profile is tick-derived (issue #20). */
    tickLines?: string[];
    /** "Lower timeframe · 1h · 4,770 bars" lines when the profile is LTF-derived (profile-depth P2). */
    ltfLines?: string[];
  };
  state: EntryState;
}

/** Account context the position tool needs for $-risk / size readouts. */
export interface DrawCtxInfo {
  accountEquity: number;
  priceFormat: (price: number) => string;
  /** The series' minimum price move (one tick). */
  tickSize: number;
  paneWidth?: number;
  paneHeight?: number;
  /** The series' bars, oldest first (times in unix seconds). */
  bars: () => readonly TimedVolumeBar[];
  /** Pane x of a bar time (extrapolated past the data edges), or null. */
  timeToX: (time: number) => number | null;
  /** Pane y of a price, or null. */
  priceToY?: (price: number) => number | null;
  /** Price at a pane y, or null. */
  yToPrice?: (y: number) => number | null;
  /** The pane's background colour. */
  background?: string;
}

export type TimeKey = "time" | "time2" | "time3";
export type PriceKey = "price" | "price2" | "price3" | "stopPrice" | "targetPrice";

/**
 * Where a hit landed on a drawing: a draggable anchor point (which may move
 * only one axis, e.g. a horizontal line's price) or the drawing body.
 */
export type HitRegion =
  | { kind: "point"; timeKey: TimeKey | null; priceKey: PriceKey | null }
  | { kind: "body" }
  /** One anchor of a drawing kept as a point list (patterns, waves). */
  | { kind: "vertex"; index: number }
  /** A curve's control point (bends the curve; not an anchor). */
  | { kind: "controlPoint"; index: number }
  /** Icon / emoji: a corner resizes (index 0–3), just outside one rotates. */
  | { kind: "iconCorner"; index: number }
  | { kind: "iconRotate"; index: number }
  /** Image: a corner (0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right). */
  | { kind: "imageCorner"; index: number };

export interface Hit {
  id: string;
  region: HitRegion;
}

export interface DrawingCallbacks {
  onAdd: (d: DrawingLine) => void;
  onUpdate: (d: DrawingLine, origin?: DrawingLine) => void;
  /** A concurrent external edit invalidated the gesture's original snapshot. */
  onConcurrentEdit?: () => void;
  onRemove: (id: string) => void;
  /**
   * Delete several drawings at once (marquee selection + Delete) — one
   * undo step for the whole batch. Falls back to per-id `onRemove`
   * when a host does not provide it.
   */
  onRemoveMany?: (ids: string[]) => void;
  /** Fired when a tool finishes (drawing committed or cancelled via Escape). */
  onToolFinished: () => void;
  /** Selection changed (click select, multi-select, deselect, delete). */
  onSelectionChange?: (ids: string[]) => void;
  /**
   * Hover moved onto a drawing, or off all drawings (A-039): the host
   * shows the floating toolbar for the hovered drawing, like
   * TradingView. Hover never changes the selection.
   */
  onHover?: (id: string | null) => void;
  /** Double-click on a drawing — open its settings dialog. */
  onRequestSettings?: (id: string) => void;
  /** Open the in-place text editor on a text drawing (a table's cell row / column). */
  onEditText?: (id: string, cell?: [number, number]) => void;
  /** An Image drawing was placed: ask for the picture. */
  onPickImage?: (id: string) => void;
  /** Right-click on a drawing — open a context menu at the given client coords. */
  onContextMenu?: (id: string, clientX: number, clientY: number) => void;
  /** Alt+T/H/F/R shortcut pressed — arm the given tool. */
  onSelectTool?: (tool: DrawingTool) => void;
  onUndo?: () => void;
  onRedo?: () => void;
}
