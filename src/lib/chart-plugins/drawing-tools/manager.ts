import type {
  HandleScaleOptions,
  HandleScrollOptions,
  IChartApi,
  ISeriesApi,
  Logical,
  SeriesType,
} from "lightweight-charts";
import {
  DEFAULT_FILL_OPACITY,
  DEFAULT_DRAWING_COLOR,
  DEFAULT_DRAWING_STROKE,
  normalizeDrawingStrokeWidths,
  type CursorMode,
  type DrawingLine,
  type DrawingTool,
  type DrawingType,
  type MagnetMode,
} from "../../../pages/trading/constants";
import { stripContentFields } from "./content-fields";
import { DrawingsPrimitive } from "./drawings-primitive";
import { clampPositionLevel } from "./position-math";
import { dist, type Pt, snapAngle } from "./geometry";
import { hitTest, drawingInteractionCursor, type DrawingInteractionCursor } from "./hit-test";
import { marqueeSelect, normalizeMarqueeRect } from "./marquee";
import { type ResolveCtx, timeToX, xToTime } from "./resolve";
import type { DataPoint, DrawingCallbacks, Hit, ResolvedEntry } from "./types";
import { uid } from "../../uid.ts";
import { ANNOTATION_TOOLS, textBoxes, type AnnotationToolType } from "./annotationtools";
import { rememberTrendlineTextClick, trendlineTextClicks, rememberRectangleTextClick, rectangleTextClicks } from "./drawingtext";
import { pointToolSpec } from "./point-tools";
import { DemonstrationPrimitive } from "./demonstration";
import { MeasurePrimitive, type MeasurePoint } from "./measure";
import { regressionFit } from "./linetools";
import { isVolumeProfile, profilePoints } from "./volume-profile";
import type { TickProfileSnapshot } from "../../../market/tickVolume.ts";
import type { LtfProfileSnapshot } from "../../../market/ltfProfile.ts";
import { firstPatternPrice, lastPatternPrice } from "./barspattern";
import { generateGhostBars, ghostSegmentSizes } from "./ghostfeed";
import { alignGannIndex, alignGannPrice } from "./gann";
import { DEFAULT_ICON_SIZE, iconSelection, onIconAssetLoaded } from "./icontools";

// The pane cursor for each cursor tool (TradingView's pane--cursor-* classes:
// dot and eraser are .cur images, demonstration and arrow the default arrow).
const svgCursor = (svg: string, x: number, y: number) =>
  `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${x} ${y}, default`;
const DOT_CURSOR = svgCursor(
  '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><circle cx="4.5" cy="4.5" r="3" fill="#000" stroke="#fff"/></svg>',
  4,
  4,
);
const ERASER_CURSOR = svgCursor(
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><path d="M2.5 13.5l8-8 6 6-6 6h-3z" fill="#fff" stroke="#000"/><path d="M6.5 9.5l6 6" stroke="#000"/></svg>',
  4,
  16,
);
const CURSOR_FOR_MODE: Record<CursorMode, string> = {
  cross: "crosshair",
  dot: DOT_CURSOR,
  arrow: "default",
  demonstration: "default",
};
import { controlPoints } from "./shapetools";
import { migrateCurveDrawing, validateDrawing } from "./validate.ts";
import { drawingsEqual } from "../../drawing-equals.ts";
import { chartClockFor } from "../../chart-time.ts";
import { defaultLevelOffset, defaultWidthBars, POSITION_DEFAULTS, POSITION_STATS_TV_DEFAULT } from "./position-math";

// Releasing the pointer farther than this from the first anchor commits the
// drawing in one press-drag-release gesture (otherwise we wait for a second
// click), mirroring TradingView's dual placement modes.
const DRAG_COMMIT_THRESHOLD_PX = 10;

// A double-click this soon after a commit is the placement's own second
// click, not a settings gesture: the browser fires dblclick right after
// the committing mousedown (H1). 350ms is the usual double-click window.
const DBLCLICK_AFTER_COMMIT_MS = 350;

/** Minimum drag distance before a Ctrl+drag shows the marquee
 * (TradingView: a plain Ctrl+click selects nothing). */
const MARQUEE_DRAG_THRESHOLD_PX = 4;

/** 2-point point-tools that also commit on a real drag, as on TradingView:
 * FRVP and the three range tools — a drag is their primary gesture. A
 * press-release without movement still waits for the second click, and
 * click-click still commits via placementStart. */
const DRAG_COMMIT_TOOLS = new Set(["frvp", "daterange", "pricerange", "datepricerange", "curve", "doublecurve"]);

// Magnet mode: snap an anchor's price to the nearest O/H/L/C of the bar under
// the cursor when within this many pixels (TradingView's "weak magnet").
const MAGNET_THRESHOLD_PX = 14;

// Object snapping: snap a placed/dragged anchor onto another drawing's anchor
// when the cursor is within this many pixels of it.
const SNAP_ANCHOR_PX = 8;

// Touch input gets fat-finger-friendly hit tolerances and a long-press menu.
const TOUCH_HIT_SCALE = 2;
const LONG_PRESS_MS = 500;
const LONG_PRESS_CANCEL_PX = 10;

// TradingView keyboard shortcuts, matched on physical key code: Alt+T/H/V/F,
// and Alt+Shift+R for the rectangle (plain Alt+R resets the chart there).
const TOOL_SHORTCUTS: Record<string, DrawingTool> = {
  KeyT: "trendline",
  KeyH: "horizontal",
  KeyV: "vertical",
  KeyF: "fibonacci",
  KeyJ: "horzray",
  KeyC: "crossline",
};
const SHIFT_TOOL_SHORTCUTS: Record<string, DrawingTool> = {
  KeyR: "rectangle",
};

interface OhlcBar {
  open: number;
  high: number;
  low: number;
  close: number;
}

function asOhlc(bar: object): OhlcBar | null {
  const b = bar as Partial<OhlcBar>;
  const valid =
    typeof b.open === "number" &&
    typeof b.high === "number" &&
    typeof b.low === "number" &&
    typeof b.close === "number";
  return valid ? (b as OhlcBar) : null;
}

/** Minimal cross-input event surface shared by mouse and touch paths. */
interface TakeoverEvt {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function evtFromTouch(e: TouchEvent): TakeoverEvt {
  return {
    shiftKey: false,
    // Touch has no Ctrl/Cmd: the Ctrl+click toggle-add and the drag
    // marquee are mouse gestures only.
    ctrlKey: false,
    metaKey: false,
    preventDefault: () => e.preventDefault(),
    stopPropagation: () => e.stopPropagation(),
  };
}

/** Drop undefined-valued keys so a style default never overwrites with undefined. */
function definedOnly<T extends object>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(obj) as Array<keyof T>) {
    if (obj[key] !== undefined) out[key] = obj[key];
  }
  return out;
}

/**
 * Tools whose text is edited in place on the chart (TradingView): the Text
 * tool itself, rectangles ("+ Add text"), arrows and horizontal rays, and
 * the text-editing annotations (note / pin / table / callout / comment /
 * signpost). Every other tool's text lives in the settings Text tab
 * only — the standing rule (owner decision 28 Nov 2026): NO inline text
 * editing for trendlines (nor horizontal / vertical lines, shapes,
 * channels, …). Their edit path is hover → floating toolbar → settings
 * (A-039), like TradingView. This mirrors the schema's `inlineText`
 * capability plus the Text tool, whose schema leaves it false even
 * though the tool is itself an inline text box.
 */
const INLINE_TEXT_EDIT_TYPES: ReadonlySet<string> = new Set([
  "text", "rectangle", "arrow", "horzray",
  "textnote", "pin", "table", "callout", "comment", "signpost",
]);

/**
 * A-032: screen bbox of one resolved drawing in pane pixels, intersected
 * with the pane — the floating toolbar anchors to the drawing's visible
 * part. Every geometry field the resolver can fill is consumed: anchors,
 * drawn/hit segments, extended segments, brush/curve points, the profile
 * box, fib level lines (which span the anchor x-range) and position
 * stop/target rows (same x-range). Null when the entry has no geometry
 * or lies entirely off-pane.
 */
export function resolvedEntryBounds(
  entry: ResolvedEntry,
  paneWidth: number,
  paneHeight: number,
): { left: number; top: number; right: number; bottom: number } | null {
  const xs: number[] = [];
  const ys: number[] = [];
  const push = (x: number | null | undefined, y: number | null | undefined) => {
    if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) return;
    xs.push(x);
    ys.push(y);
  };
  push(entry.x1, entry.y1);
  push(entry.x2, entry.y2);
  push(entry.x3, entry.y3);
  if (entry.seg) {
    push(entry.seg.x1, entry.seg.y1);
    push(entry.seg.x2, entry.seg.y2);
  }
  for (const s of entry.extendedSegs ?? []) {
    push(s.x1, s.y1);
    push(s.x2, s.y2);
  }
  for (const p of entry.pts ?? []) push(p.x, p.y);
  for (const p of entry.controlPts ?? []) push(p.x, p.y);
  for (const p of entry.extendedCurve ?? []) push(p.x, p.y);
  // Fib levels and position rows span the anchor x-range at their y.
  if (entry.x1 != null && entry.x2 != null) {
    const xLo = Math.min(entry.x1, entry.x2);
    const xHi = Math.max(entry.x1, entry.x2);
    for (const lv of entry.fibLevels ?? []) {
      push(xLo, lv.y);
      push(xHi, lv.y);
    }
    push(xLo, entry.yStop);
    push(xHi, entry.yStop);
    push(xLo, entry.yTarget);
    push(xHi, entry.yTarget);
  }
  if (entry.volumeProfile) {
    push(entry.volumeProfile.left, entry.volumeProfile.top);
    push(entry.volumeProfile.right, entry.volumeProfile.bottom);
  }
  if (!xs.length) return null;
  const left = Math.max(0, Math.min(...xs));
  const top = Math.max(0, Math.min(...ys));
  const right = Math.min(paneWidth, Math.max(...xs));
  const bottom = Math.min(paneHeight, Math.max(...ys));
  if (left > right || top > bottom) return null;
  return { left, top, right, bottom };
}

function isTextInputTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
}

interface GroupMember {
  origin: DrawingLine;
  entry: ResolvedEntry;
}

interface DragState {
  hit: Hit;
  startX: number;
  startY: number;
  origin: DrawingLine;
  originEntry: ResolvedEntry;
  /** Other selected drawings that move together on body drags. */
  group: GroupMember[];
  moved: boolean;
  isTouch: boolean;
}

interface PlacingState {
  p1: DataPoint;
  startX: number;
  startY: number;
}

export interface DrawingToolsManagerOptions {
  chart: IChartApi;
  series: ISeriesApi<SeriesType>;
  container: HTMLElement;
  /** Chart timeframe interval in seconds — used for whitespace extrapolation. */
  intervalSec: number;
  /** Current timeframe label, stamped on new drawings as createdTf. */
  timeframe: string;
  /** Account equity — drives the position tool's $-risk / size readout. */
  accountEquity?: number;
  callbacks: DrawingCallbacks;
}

/**
 * TradingView-style interaction layer for chart drawings.
 *
 * Placement: arm a tool, then click-move-click or press-drag-release with a
 * live preview. Editing: hover highlights, drag anchors or bodies (Shift =
 * 45° snap, magnet = OHLC snap), shift-click multi-selects and body drags
 * move the whole group, Delete removes the selection, Escape cancels. Touch
 * gets scaled hit targets, drag support, and long-press for settings.
 * Pointer-down events that land on a drawing are stopped in the capture
 * phase so the chart never pans underneath a drag.
 */
export class DrawingToolsManager {
  private static focused: DrawingToolsManager | null = null;
  private hoverRaf = 0;
  private hoverPosition: Pt | null = null;
  private readonly chart: IChartApi;
  private readonly series: ISeriesApi<SeriesType>;
  private readonly container: HTMLElement;
  private readonly cb: DrawingCallbacks;
  private readonly primitive: DrawingsPrimitive;
  // Mutable: the chart instance persists across timeframe changes (TradingView
  // behavior), so these are updated in place via updateTimeframe rather than
  // recreating the manager.
  private intervalSec: number;
  private timeframe: string;

  private tool: DrawingTool = "none";
  private cursorMode: CursorMode = "cross";
  private readonly demo = new DemonstrationPrimitive();
  private offIconAsset: () => void = () => undefined;
  private drawings: DrawingLine[] = [];
  private placing: PlacingState | null = null;
  /** Brush stroke in progress: its points and the last pixel sampled. */
  private brush: { kind: "brush" | "highlighter"; pts: DataPoint[]; last: Pt } | null = null;
  /** Pattern / wave being placed click by click: the points fixed so far. */
  private multi: { tool: DrawingType; pts: DataPoint[] } | null = null;
  private drag: DragState | null = null;
  /** Pointer-move work is coalesced to one rAF per frame (Phase 7): a fast
   * drag can fire several mousemoves per frame, and each one used to run a
   * full setDrawings + repaint. The latest position is kept and applied once
   * per frame; the drag state itself stays in refs, never React state,
   * until pointer-up commits it (endDrag). */
  private moveRaf = 0;
  private pendingMove: { pos: Pt; shiftKey: boolean } | null = null;
  /** Object-snapping anchors resolved once per gesture (see snapToNearbyAnchor):
   * the other drawings never move mid-gesture, so re-resolving all of them
   * on every move frame was pure waste — a 120-move placement stroke
   * resolved every drawing ~4,300 times. Rebuilt when the selection
   * changes (the anchor list skips selected drawings). */
  private snapAnchors: Array<{ x: number; y: number; time: number; price: number }> | null = null;
  private snapAnchorsSelected = "";
  /** Pane rect measured once per gesture: getBoundingClientRect() on every
   * move can force a synchronous layout while the page is ticking. */
  private gestureRect: DOMRect | null = null;
  private selectedIds: string[] = [];
  /**
   * Ctrl/Cmd+double-click marquee (swarm select): the anchor where the
   * double-click landed, the live corner following the pointer, and the
   * blue overlay div (position:fixed, pointer-events:none — it must never
   * swallow clicks). Null when idle. While active, every drawing the
   * rectangle touches joins the selection (union, never removed);
   * releasing Ctrl hides the rectangle but the selection stays.
   */
  private marquee: { anchor: Pt; current: Pt; el: HTMLDivElement } | null = null;

  /**
   * Ctrl+drag marquee, armed on Ctrl/Cmd+mousedown on empty space:
   * TradingView's primary multi-select (hold Ctrl and drag — the
   * double-click path is only a touchpad fallback). The rectangle only
   * appears once the pointer moves past the drag threshold with the
   * button held; mouseup finalises it (rectangle hides, selection
   * stays). A plain Ctrl+click arms and disarms it without selecting
   * anything. Null when idle.
   */
  private marqueeDrag: { anchor: Pt } | null = null;

  /**
   * Ctrl/Cmd pan lock: while Ctrl/Cmd is held the chart must not move.
   * lightweight-charts pans on drag and zooms on the wheel, and it reads
   * handleScroll / handleScale fresh on every mouse event, so flipping
   * those options locks the view for exactly the duration of the key
   * hold. The stashed values are the chart's own current options, so
   * release restores them exactly (nothing hardcoded). Null when the
   * chart is free to pan. The lock is tied to the key, not the marquee:
   * releasing Ctrl ends the lock, but ending the marquee (click, Escape)
   * while Ctrl is still held does not — TradingView's Ctrl+drag never
   * pans, marquee or not.
   */
  private ctrlPanLock: { handleScroll: HandleScrollOptions; handleScale: HandleScaleOptions } | null = null;

  /**
   * Inline-text editor open deferred past the double-click window (see
   * handleMouseDown): opening the editor on mousedown mounts a textarea
   * over the label, and the second click of a double-click would land on
   * it instead of the chart — the dblclick would then never reach the
   * container and settings would not open. 300ms is the usual
   * double-click interval; a double-click, a second mousedown, a tool
   * change, a selection change or destroy all cancel the timer.
   */
  private pendingTextEdit: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;

  private cancelPendingTextEdit(): void {
    if (this.pendingTextEdit) {
      clearTimeout(this.pendingTextEdit.timer);
      this.pendingTextEdit = null;
    }
  }
  private hoveredId: string | null = null;
  private magnetMode: MagnetMode = "none";
  private stayInMode = false;
  private longPress: { timer: number; id: string; startPos: Pt } | null = null;
  /** When the last drawing was committed (Date.now) — a double-click
   * inside the window after it is the placement's own second click (H1). */
  private lastCommitAt = 0;
  /** A setDrawings dropped mid-drag (M6): re-applied in endDrag when the
   * drag never moved, so an external update is not silently lost. */
  private pendingSetDrawings: DrawingLine[] | null = null;
  // Measure is the crosshair's, not a drawing: never committed, never in the object tree.
  private readonly measure = new MeasurePrimitive();
  private resetMeasureLater = false;
  /** The crosshair's own label colours while they are swapped for the measure's blue. */
  private crossLabelColors: { horz: string; vert: string } | null = null;
  // Copy/paste clipboard (deep copies of the drawings copied with Ctrl/Cmd+C).
  private clipboard: DrawingLine[] = [];
  // Per-type style defaults new drawings inherit (set via the settings dialog).
  private styleDefaults: Record<string, Partial<DrawingLine>> = {};

  constructor(opts: DrawingToolsManagerOptions) {
    DrawingToolsManager.focused ??= this;
    this.chart = opts.chart;
    this.series = opts.series;
    this.container = opts.container;
    this.cb = opts.callbacks;
    this.intervalSec = opts.intervalSec;
    this.timeframe = opts.timeframe;
    this.primitive = new DrawingsPrimitive();
    this.primitive.setTimeframe(opts.timeframe, opts.intervalSec);
    this.primitive.setAccountEquity(opts.accountEquity ?? 0);
    this.series.attachPrimitive(this.primitive);
    this.series.attachPrimitive(this.demo);
    this.series.attachPrimitive(this.measure);
    this.offIconAsset = onIconAssetLoaded(() => this.primitive.setDrawings(this.drawings));
    this.container.addEventListener("mouseleave", this.handleMouseLeave);
    this.container.addEventListener("mousedown", this.handleMouseDown, true);
    this.container.addEventListener("dblclick", this.handleDblClick);
    this.container.addEventListener("contextmenu", this.handleContextMenu);
    this.container.addEventListener("touchstart", this.handleTouchStart, {
      capture: true,
      passive: false,
    });
    window.addEventListener("mousemove", this.handleMouseMove);
    window.addEventListener("mouseup", this.handleMouseUp);
    window.addEventListener("touchmove", this.handleTouchMove, { passive: false });
    window.addEventListener("touchend", this.handleTouchEnd);
    window.addEventListener("touchcancel", this.handleTouchEnd);
    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("keyup", this.handleKeyUp);
    window.addEventListener("blur", this.handleWindowBlur);
    // TradingView's chart takes the touch over completely: without
    // touch-action: none the browser's own gesture pipeline (scroll / pinch)
    // competes with a fast finger stroke and delays touchmove delivery.
    // Neither the app nor lightweight-charts sets it, so the manager does.
    this.container.style.touchAction = "none";
  }

  destroy(): void {
    if (DrawingToolsManager.focused === this) DrawingToolsManager.focused = null;
    this.cancelPendingTextEdit();
    if (this.hoverRaf) cancelAnimationFrame(this.hoverRaf);
    this.hoverRaf = 0;
    this.hoverPosition = null;
    this.clearLongPress();
    if (this.moveRaf) {
      cancelAnimationFrame(this.moveRaf);
      this.moveRaf = 0;
      this.pendingMove = null;
    }
    this.container.removeEventListener("mousedown", this.handleMouseDown, true);
    this.container.removeEventListener("dblclick", this.handleDblClick);
    this.container.removeEventListener("contextmenu", this.handleContextMenu);
    this.container.removeEventListener("touchstart", this.handleTouchStart, true);
    this.container.style.touchAction = "";
    this.endGestureCaches();
    window.removeEventListener("mousemove", this.handleMouseMove);
    window.removeEventListener("mouseup", this.handleMouseUp);
    window.removeEventListener("touchmove", this.handleTouchMove);
    window.removeEventListener("touchend", this.handleTouchEnd);
    window.removeEventListener("touchcancel", this.handleTouchEnd);
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("keyup", this.handleKeyUp);
    window.removeEventListener("blur", this.handleWindowBlur);
    this.marqueeDrag = null;
    this.endMarquee();
    this.releaseCtrlPanLock();
    this.container.removeEventListener("mouseleave", this.handleMouseLeave);
    this.offIconAsset();
    try {
      this.series.detachPrimitive(this.demo);
      this.series.detachPrimitive(this.measure);
      this.series.detachPrimitive(this.primitive);
    } catch {
      /* chart already removed */
    }
    this.container.style.cursor = "";
  }

  setTool(tool: DrawingTool): void {
    if (this.tool === tool) return;
    this.tool = tool;
    this.marqueeDrag = null;
    this.endMarquee();
    this.cancelPendingTextEdit();
    this.cancelPlacement();
    this.applyCursor(null);
  }

  /** The cursor tool the chart returns to between drawings. */
  setCursorMode(mode: CursorMode): void {
    this.cursorMode = mode;
    this.demo.setEnabled(mode === "demonstration");
    this.applyCursor(null);
  }

  setMagnetMode(mode: MagnetMode): void {
    this.magnetMode = mode;
  }

  /** The volume series, for the volume-based tools. */
  setVolumeSeries(series: ISeriesApi<SeriesType> | null): void {
    this.measure.setVolumeSeries(series);
    this.primitive.setVolumeSeries(series);
  }

  /** A profile drawing's tick-volume snapshot (issue #20), or null to clear it. */
  setTickProfile(id: string, snapshot: TickProfileSnapshot | null): void {
    this.primitive.setTickProfile(id, snapshot);
  }

  /** Drop every tick-volume snapshot (provider / instrument switch). */
  clearTickProfiles(): void {
    this.primitive.clearTickProfiles();
  }

  /** A profile drawing's lower-timeframe snapshot (profile-depth P2), or null to clear it. */
  setLtfProfile(id: string, snapshot: LtfProfileSnapshot | null): void {
    this.primitive.setLtfProfile(id, snapshot);
  }

  /** Drop every lower-timeframe snapshot (provider / instrument switch). */
  clearLtfProfiles(): void {
    this.primitive.clearLtfProfiles();
  }

  setStyleDefaults(defaults: Record<string, Partial<DrawingLine>>): void {
    // Content is not style (A-039): a saved default that still carries a
    // label — "MS" from before the fix, re-asserted from another
    // browser's localStorage — must never leak into a new drawing via
    // the makeNew merge. Style keys still inherit; only the literal
    // label strings are dropped, here at the merge boundary, so the
    // guarantee holds no matter which caller hands the defaults over.
    const clean: Record<string, Partial<DrawingLine>> = {};
    for (const [key, patch] of Object.entries(defaults)) {
      clean[key] = stripContentFields(patch as Record<string, unknown>) as Partial<DrawingLine>;
    }
    this.styleDefaults = clean;
  }

  setStayInDrawingMode(enabled: boolean): void {
    this.stayInMode = enabled;
  }

  setAccountEquity(equity: number): void {
    this.primitive.setAccountEquity(equity);
  }

  /**
   * Re-point the manager at a new timeframe without recreating it. The chart
   * and drawing primitive stay alive (so drawings never blink out on a TF
   * switch); only the interval used for whitespace extrapolation and the
   * createdTf stamped on new drawings change.
   */
  updateTimeframe(timeframe: string, intervalSec: number): void {
    this.timeframe = timeframe;
    this.intervalSec = intervalSec;
    this.primitive.setTimeframe(timeframe, intervalSec);
  }

  /** External selection (e.g. object tree row click). Unknown ids are dropped. */
  focusForCommands():void { DrawingToolsManager.focused=this; }

  setSelection(ids: string[]): void {
    this.select(ids.filter((id) => this.drawings.some((d) => d.id === id)));
  }

  setDrawings(drawings: DrawingLine[]): void {
    // Defer external changes only while a gesture is active. At commit
    // compare the actual drag origins; a stale gesture must not replace
    // a remote edit or tombstone, and unrelated changes must survive.
    if (this.drag) {
      this.pendingSetDrawings = drawings;
      return;
    }
    // Validate + migrate on load (legacy curves split into anchors +
    // controlPoints; bad numbers repaired) — stored data is untouched.
    this.drawings = drawings.map((d) => validateDrawing({ ...d }));
    const pruned = this.selectedIds.filter((id) => this.drawings.some((d) => d.id === id));
    if (pruned.length !== this.selectedIds.length) this.select(pruned);
    this.primitive.setDrawings(this.drawings);
  }

  // ── Coordinate helpers ─────────────────────────────────────────────

  private ctx(): ResolveCtx {
    return this.primitive.resolveContext();
  }

  /** Pointer position relative to the chart pane, or null when outside it.
   * During a gesture the rect is the one measured at gesture start (see
   * placementStart / selectionStart): re-reading it on every move can force
   * a synchronous layout while the page is ticking. Outside a gesture the
   * rect is read fresh, since layout may have changed between gestures. */
  private posFromClient(clientX: number, clientY: number): Pt | null {
    const rect = this.gestureRect ?? this.container.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const timeScale = this.chart.timeScale();
    const paneWidth = timeScale.width();
    const paneHeight = rect.height - timeScale.height();
    if (paneWidth <= 0 || x < 0 || y < 0 || x > paneWidth || y > paneHeight) return null;
    return { x, y };
  }

  private eventPos(e: MouseEvent): Pt | null {
    return this.posFromClient(e.clientX, e.clientY);
  }

  /** Pointer position relative to the chart pane, clamped to its bounds
   * (null only while the pane has no size): the drag marquee must keep
   * following the pointer even when it leaves the pane. */
  private clampedPanePos(clientX: number, clientY: number): Pt | null {
    const rect = this.container.getBoundingClientRect();
    const timeScale = this.chart.timeScale();
    const paneWidth = timeScale.width();
    const paneHeight = rect.height - timeScale.height();
    if (paneWidth <= 0 || paneHeight <= 0) return null;
    return {
      x: Math.min(Math.max(clientX - rect.left, 0), paneWidth),
      y: Math.min(Math.max(clientY - rect.top, 0), paneHeight),
    };
  }

  private toPoint(p: Pt): DataPoint | null {
    const time = xToTime(this.ctx(), p.x);
    const price = this.series.coordinateToPrice(p.y);
    if (time === null || price === null) return null;
    return { time, price };
  }

  private resolveAll(): ResolvedEntry[] {
    if (!this.drawings.length) return [];
    const ctx = this.ctx();
    // Hit tests see the selection state: some anchors exist only while selected.
    const selected = new Set(this.selectedIds);
    return this.drawings.map((d) =>
      this.primitive.resolveDrawing(d, ctx, selected.has(d.id) ? "selected" : d.id === this.hoveredId ? "hovered" : "normal"),
    );
  }

  /**
   * A-032: screen bbox of the given drawings in pane pixels, for the
   * floating toolbar anchor. Each drawing is resolved in "selected"
   * state — its visible geometry (segments, extended segments, profile
   * box, fib levels, position rows) — and the boxes are unioned. A
   * drawing with no visible geometry (scrolled entirely off-pane)
   * contributes nothing; null when none of the ids is on screen.
   */
  public drawingScreenBounds(ids: readonly string[]): { left: number; top: number; right: number; bottom: number } | null {
    if (!ids.length) return null;
    const ctx = this.ctx();
    const paneWidth = ctx.chart.timeScale().width();
    const paneHeight = this.container.clientHeight - ctx.chart.timeScale().height();
    if (paneWidth <= 0 || paneHeight <= 0) return null;
    const wanted = new Set(ids);
    let out: { left: number; top: number; right: number; bottom: number } | null = null;
    for (const d of this.drawings) {
      if (!wanted.has(d.id)) continue;
      const b = resolvedEntryBounds(this.primitive.resolveDrawing(d, ctx, "selected"), paneWidth, paneHeight);
      if (!b) continue;
      out = out
        ? { left: Math.min(out.left, b.left), top: Math.min(out.top, b.top), right: Math.max(out.right, b.right), bottom: Math.max(out.bottom, b.bottom) }
        : b;
    }
    return out;
  }

  // Build a drawing, then merge the user's saved style default for its type.
  private makeNew(tool: DrawingTool, p1: DataPoint, p2: DataPoint): DrawingLine {
    const d = this.buildNew(tool, p1, p2);
    const def = d.type === "position" ? {...this.styleDefaults.position,...this.styleDefaults[`position:${d.side === "short" ? "short" : "long"}`]} : this.styleDefaults[d.type];
    return normalizeDrawingStrokeWidths(def ? { ...d, ...definedOnly(def) } : d);
  }

  private buildNew(tool: DrawingTool, p1: DataPoint, p2: DataPoint): DrawingLine {
    // Eraser and Measure are gestures, not drawings: no drawing of their
    // type may ever be constructed (H2 — touch used to persist phantom
    // "eraser" / "measure" drawings through this default branch).
    if (tool === "eraser" || tool === "measure" || tool === "none") {
      throw new Error(`[drawings] ${tool} is not a drawable tool`);
    }
    if (tool === "long-position" || tool === "short-position") {
      return this.makePosition(tool === "long-position" ? "long" : "short", p1);
    }
    const base = {
      id: uid(),
      // A-022: the owner's drawings are black — a new line tool starts
      // in DEFAULT_DRAWING_COLOR, not TradingView's blue. A saved
      // per-type style default still wins (see makeNew). Arrow, shapes,
      // position and brush keep their own deliberate colours below.
      color: DEFAULT_DRAWING_COLOR,
      width: DEFAULT_DRAWING_STROKE,
      createdTf: this.timeframe,
    };
    if (tool === "horizontal") return { ...base, type: "horizontal", price: p1.price };
    if (tool === "vertical") return { ...base, type: "vertical", price: p1.price, time: p1.time };
    const two = { ...base, price: p1.price, time: p1.time, price2: p2.price, time2: p2.time };
    if (tool === "ray") return { ...two, type: "trendline", extendRight: true };
    // Fib retracement / extension: the Trend line (connector) is a thin
    // dashed diagonal on TradingView (help-page screenshot) — dashed at
    // the global default width, matching the fib schema defaults; the
    // levels have their own style.
    if (tool === "fibonacci" || tool === "fibextension") {
      return { ...two, type: tool as DrawingType, width: DEFAULT_DRAWING_STROKE, lineStyle: "dashed" };
    }
    // TradingView's Info line: a trend line whose stats are always on.
    if (tool === "infoline") return { ...two, type: "trendline", showStats: true, alwaysShowStats: true };
    if (tool === "extended")
      return { ...two, type: "trendline", extendLeft: true, extendRight: true };
    if (tool === "channel") {
      // Offset line defaults parallel and mirrored below so it's visible/draggable.
      return { ...two, type: "channel", time3: p1.time, price3: 2 * p1.price - p2.price };
    }
    if (tool === "text") return { ...two, type: "text", text: "Text" };
    // TradingView's Arrow starts in its teal (#07BCD4, sampled from TV's
    // own Arrow help screenshot, 28 Nov 2026) with the head on its right
    // end — that is what makes it an arrow, not a trendline.
    if (tool === "arrow") return { ...two, type: "arrow", color: "#07BCD4", arrowEnd: true };
    // Shapes start in TradingView's colours, filled at the single default
    // opacity (DEFAULT_FILL_OPACITY — creation, dialog and renderer agree).
    const shapeColor: Partial<Record<DrawingTool, string>> = { rectangle: "#9c27b0", ellipse: "#f23645", triangle: "#089981" };
    const sc = shapeColor[tool];
    if (sc) return { ...two, type: tool as DrawingType, color: sc, fillOpacity: DEFAULT_FILL_OPACITY };
    return { ...two, type: tool as DrawingType };
  }

  private makePoints(type: DrawingType, points: DataPoint[]): DrawingLine {
    const first = points[0]!;
    const last = points[points.length - 1]!;
    let d: DrawingLine = {
      id: "preview",
      type,
      width: DEFAULT_DRAWING_STROKE,
      color: pointToolSpec(type)!.color,
      createdTf: this.timeframe,
      time: first.time,
      price: first.price,
      time2: last.time,
      price2: last.price,
      points: points.map((p) => ({ time: p.time, price: p.price })),
    };
    // C1: curves store control points separately — points holds only the
    // two anchors, so time2/price2 mirror anchor b, not a control point.
    if ((type === "curve" || type === "doublecurve") && points.length > 2) {
      const anchors = points.slice(0, 2);
      d = {
        ...d,
        points: anchors.map((p) => ({ time: p.time, price: p.price })),
        controlPoints: points.slice(2).map((p) => ({ time: p.time, price: p.price })),
        time: anchors[0]!.time,
        price: anchors[0]!.price,
        time2: anchors[1]!.time,
        price2: anchors[1]!.price,
      };
    }
    const def = this.styleDefaults[type];
    // TradingView's Path ends in an arrow by default (TV blog, 2020); the
    // stored per-type default still wins via the spread below, and the
    // renderer treats a missing field as on for legacy drawings.
    if (type === "path" && d.arrowEnd === undefined) d = { ...d, arrowEnd: true };
    return normalizeDrawingStrokeWidths({ ...(def ? { ...d, ...definedOnly(def) } : d), id: uid() });
  }

  // TradingView's defaults: the brush in colorSkyBlue500 at 2px, the
  // highlighter in colorRipeRed500Alpha20 at 20px.
  private makeBrush(points: DataPoint[], kind: "brush" | "highlighter"): DrawingLine {
    const first = points[0]!;
    const last = points[points.length - 1]!;
    const d: DrawingLine = {
      id: uid(),
      type: kind,
      color: kind === "highlighter" ? "rgba(242, 54, 69, 0.2)" : "#00bcd4",
      width: kind === "highlighter" ? 20 : DEFAULT_DRAWING_STROKE,
      createdTf: this.timeframe,
      time: first.time,
      price: first.price,
      time2: last.time,
      price2: last.price,
      points: points.map((p) => ({ time: p.time, price: p.price })),
    };
    const def = this.styleDefaults[kind];
    return normalizeDrawingStrokeWidths(def ? { ...d, ...definedOnly(def) } : d);
  }

  // Position tool, placed with one click like TradingView's: the entry is the
  // clicked price; stop and target sit 20 % of the visible bars' price range
  // away (whole ticks, so the ratio starts at 1) and the box spans
  // max(3, 15 % of the visible bars). See position-math.ts.
  private makePosition(side: "long" | "short", p1: DataPoint): DrawingLine {
    const tick = this.tickSize();
    const entry = Math.round(p1.price / tick) * tick;
    const { range, visibleBars } = this.visiblePriceRange(entry);
    const off = defaultLevelOffset(range, tick);
    const long = side === "long";
    return {
      id: uid(),
      type: "position",
      side,
      // TV's Lines row is #808080 solid 1px (live-TV capture, 3 Dec 2026):
      // the entry line and both level edges are grey, not the side colour
      // — the zones carry the green/red. A position's saved default can
      // still override this via styleDefaults.
      color: "#808080",
      width: 1,
      lineStyle: "solid",
      // TV's Stats default: every stat on except TP PL and SL PL.
      positionStats: [...POSITION_STATS_TV_DEFAULT],
      createdTf: this.timeframe,
      price: entry,
      time: p1.time,
      time2: p1.time + defaultWidthBars(visibleBars) * this.intervalSec,
      targetPrice: long ? entry + off : entry - off,
      stopPrice: long ? entry - off : entry + off,
      accountSize: POSITION_DEFAULTS.accountSize,
      lotSize: POSITION_DEFAULTS.lotSize,
      riskPct: POSITION_DEFAULTS.riskPct,
      leverage: POSITION_DEFAULTS.leverage,
    };
  }

  private tickSize(): number {
    const format = this.series.options().priceFormat;
    return "minMove" in format && format.minMove ? format.minMove : 0.01;
  }

  /** High − low of the bars on screen, and how many bars fit the pane. */
  private visiblePriceRange(fallbackPrice: number): { range: number; visibleBars: number } {
    const ts = this.chart.timeScale();
    const logical = ts.getVisibleLogicalRange();
    const data = this.series.data();
    let lo = Infinity;
    let hi = -Infinity;
    if (logical) {
      const from = Math.max(0, Math.ceil(logical.from));
      const to = Math.min(data.length - 1, Math.floor(logical.to));
      for (let i = from; i <= to; i++) {
        const bar = asOhlc(data[i]!);
        if (!bar) continue;
        lo = Math.min(lo, bar.low);
        hi = Math.max(hi, bar.high);
      }
    }
    const range = hi > lo ? hi - lo : Math.abs(fallbackPrice) * 0.02;
    const visibleBars = logical ? logical.to - logical.from : 100;
    return { range, visibleBars };
  }

  // ── Mouse handlers ─────────────────────────────────────────────────

  private handleMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    // Ctrl/Cmd held on mousedown: lock the chart before any drag can
    // start (covers a keydown the window never saw, e.g. Ctrl pressed
    // before this pane took focus). Engaged before the pane check so a
    // Ctrl+mousedown on the axes locks the chart too.
    if (e.ctrlKey || e.metaKey) this.engageCtrlPanLock();
    const pos = this.eventPos(e);
    if (!pos) return;
    // A click while the marquee is open ends it (the selection stays) and
    // the click then proceeds as a normal click.
    if (this.marquee) this.endMarquee();
    DrawingToolsManager.focused = this;
    // Capture-phase drawing selection prevents the browser's default focus
    // and the React bubble handler. Focus explicitly before taking over.
    this.container.focus({ preventScroll: true });
    // Any new mousedown supersedes a deferred inline-editor open (a click
    // elsewhere, or the second click of a double-click — handleDblClick
    // cancels it again below).
    this.cancelPendingTextEdit();
    // TradingView's pane mouse-down: a finished measure is cleared; Shift with
    // the cursor arms Measure; then start a measure, or finish the open one.
    if (this.measure.startPoint() && this.measure.endPoint()) this.clearMeasure();
    if (e.shiftKey && this.tool === "none") {
      const hit = hitTest(this.resolveAll(), pos);
      if (!hit || this.selectedIds.length === 0) {
        this.tool = "measure";
        this.applyCursor(null);
        this.cb.onSelectTool?.("measure");
        if (this.selectedIds.length) this.select([]);
      }
    }
    if (this.tool === "measure" && !this.measure.startPoint()) {
      const p = this.measurePointAt(pos);
      if (p) this.measure.startMeasuring(p);
      return; // the chart still scrolls on a drag
    }
    if (this.measure.startPoint() && !this.measure.endPoint()) {
      const p = this.measurePointAt(pos);
      if (p) this.measure.finishMeasure(p);
      this.resetMeasureLater = true;
      return;
    }
    // Demonstration: Alt + drag leaves a fading trail instead of panning.
    if (this.tool === "none" && this.cursorMode === "demonstration" && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      this.demo.start(pos);
      return;
    }
    // Eraser: a click on a drawing removes it; anywhere else the chart pans.
    if (this.tool === "eraser") {
      const hit = hitTest(this.resolveAll(), pos);
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      this.hoverHit(null);
      this.select(this.selectedIds.filter((id) => id !== hit.id));
      if (!this.drawings.find(d => d.id === hit.id)?.locked) this.cb.onRemove(hit.id);
      return;
    }
    if (this.tool !== "none") {
      this.placementStart(pos, e);
      return;
    }
    // A selected rectangle's text area edits inline (TradingView's
    // "+ Add text" for rectangles): the first click selects, a click on
    // the text opens the editor instead of starting a move. Dragging
    // still works from anywhere else. Double-click still opens settings.
    // Text boxes (including selected trendlines) use delayed single-click editing.
    // The editor opens on a 300ms timer, not on the mousedown: opening
    // it immediately mounts a textarea over the label, and the second
    // click of a double-click would land on it instead of the chart —
    // the dblclick would never reach the container and settings would
    // not open (a real race: which path ran depended on whether React
    // had flushed the editor mount before the second mousedown).
    if (this.tool === "none") {
      const hit = hitTest(this.resolveAll(), pos);
      // A Ctrl+click is a selection gesture, not an edit gesture: the
      // editor must not arm under it. And inline text editing is only
      // for the tools in INLINE_TEXT_EDIT_TYPES — a trendline's text is
      // edited in the settings Text tab only (standing rule, 28 Nov
      // 2026), never in place on the chart.
      const hitDrawing = hit ? this.drawings.find((d) => d.id === hit.id) : undefined;
      if (!e.ctrlKey && !e.metaKey && hit && hitDrawing && INLINE_TEXT_EDIT_TYPES.has(hitDrawing.type) && this.selectedIds.includes(hit.id) && this.inTextBox(hit.id, pos)) {
        this.cancelPendingTextEdit();
        const id = hit.id;
        this.pendingTextEdit = {
          id,
          timer: setTimeout(() => {
            this.pendingTextEdit = null;
            this.cb.onEditText?.(id);
          }, 300),
        };
        return;
      }
    }
    // Ctrl/Cmd+mousedown on EMPTY space arms the drag marquee
    // (TradingView: hold Ctrl and drag to select an area). The
    // rectangle only appears once the pointer moves (see
    // handleMouseMove); a plain Ctrl+click arms and disarms it without
    // selecting anything. On a drawing, the click stays the drawing's
    // own behaviour (Ctrl+click adds it to the selection). Taking the
    // event over here also keeps both pan paths off the gesture: the
    // chart's own drag never starts, and ChartPanel's free-pan
    // mousedown (bubble phase, same element) never arms.
    if ((e.ctrlKey || e.metaKey) && this.tool === "none") {
      const hit = hitTest(this.resolveAll(), pos);
      if (!hit) {
        e.preventDefault();
        e.stopPropagation();
        this.marqueeDrag = { anchor: pos };
        return;
      }
    }
    this.selectionStart(pos, e, false);
  };

  /** Whether a pane point falls inside a drawing's registered text box. */
  private inTextBox(id: string, pos: Pt): boolean {
    const b = textBoxes.get(id);
    return !!b && pos.x >= b.x && pos.x <= b.x + b.w && pos.y >= b.y && pos.y <= b.y + b.h;
  }

  private handleMouseLeave = (): void => {
    this.hoverPosition = null;
    this.hoverHit(null);
    this.demo.setOrigin(null);
  };

  private handleMouseMove = (e: MouseEvent): void => {
    const pos = this.eventPos(e);
    this.resetMeasureIfRequired();
    if (pos && this.measure.startPoint() && !this.measure.endPoint()) this.measure.setCurrent(this.measurePointAt(pos));
    this.syncCrosshairLabels(pos);
    this.demo.setOrigin(pos);
    if (this.demo.isDrawing()) return;
    if (this.drag) {
      this.hoverPosition = pos;
      if (pos) this.scheduleMove(pos, e.shiftKey);
      return;
    }
    // Ctrl+drag marquee (armed on mousedown): the rectangle follows the
    // pointer while the button is held, clamped to the pane even when
    // the pointer leaves it; it only appears past the drag threshold.
    if (this.marqueeDrag) {
      // Button released without a mouseup reaching us (released outside
      // the window): finalise — rectangle hides, selection stays.
      if ((e.buttons & 1) === 0) {
        this.finishMarqueeDrag();
        return;
      }
      const p = pos ?? this.clampedPanePos(e.clientX, e.clientY);
      if (p) {
        if (!this.marquee && dist(p, this.marqueeDrag.anchor) >= MARQUEE_DRAG_THRESHOLD_PX) {
          this.startMarquee(this.marqueeDrag.anchor);
        }
        if (this.marquee) this.updateMarquee(p);
      }
      return;
    }
    if (!pos) {
      this.hoverPosition = null;
      this.hoverHit(null);
      return;
    }
    if (this.marquee) {
      // No button held: the rectangle follows the pointer while Ctrl is
      // held, sweeping drawings into the selection.
      this.updateMarquee(pos);
      return;
    }
    if (this.placing) {
      this.scheduleMove(pos, e.shiftKey);
      return;
    }
    if (this.tool === "none" || this.tool === "eraser") {
      this.hoverPosition = pos;
      if (!this.hoverRaf) this.hoverRaf = requestAnimationFrame(() => {
        this.hoverRaf = 0;
        const point = this.hoverPosition;
        if (point && !this.drag && !this.placing && (this.tool === "none" || this.tool === "eraser")) {
          const entries = this.resolveAll();
          // Hover uses the wider tolerance (A-039): near the line is
          // enough to show the toolbar — a click still needs the tight hit.
          const hit = hitTest(entries, point, 1, true);
          this.hoverHit(hit, entries.find(entry => entry.d.id === hit?.id));
        }
      });
    }
  };

  /**
   * Coalesce pointer-move work to one rAF per frame: keep the latest
   * position, and apply it once on the next frame. Only one of drag /
   * placing is active at a time, so one pending slot covers both.
   */
  private scheduleMove(pos: Pt, shiftKey: boolean): void {
    this.pendingMove = { pos, shiftKey };
    if (this.moveRaf) return;
    this.moveRaf = requestAnimationFrame(() => {
      this.moveRaf = 0;
      const pending = this.pendingMove;
      this.pendingMove = null;
      if (!pending) return;
      if (this.drag) this.dragMove(pending.pos, pending.shiftKey);
      else if (this.placing) this.placingMove(pending.pos, pending.shiftKey);
    });
  }

  /** Apply any pending coalesced move synchronously (pointer-up commit). */
  private flushPendingMove(): void {
    if (this.moveRaf) {
      cancelAnimationFrame(this.moveRaf);
      this.moveRaf = 0;
    }
    const pending = this.pendingMove;
    this.pendingMove = null;
    if (!pending) return;
    if (this.drag) this.dragMove(pending.pos, pending.shiftKey);
    else if (this.placing) this.placingMove(pending.pos, pending.shiftKey);
  }

  /**
   * Drop a pending coalesced move without applying it. Placement ends
   * (commit or cancel) already use the pointer-up position directly, so a
   * move coalesced during placement must not survive it: in jsdom (and in
   * a real browser, if the next mousedown lands within the same frame)
   * the stale move would otherwise be applied to the NEXT drag —
   * endDrag's flushPendingMove reads it as a drag move. Found by the
   * rectangle-text-timer tests: a click on a freshly drawn rectangle
   * moved it by the placement drag's last mousemove (+90,+40px).
   */
  private clearPendingMove(): void {
    if (this.moveRaf) {
      cancelAnimationFrame(this.moveRaf);
      this.moveRaf = 0;
    }
    this.pendingMove = null;
  }

  private handleMouseUp = (e: MouseEvent): void => {
    this.resetMeasureIfRequired();
    if (this.demo.isDrawing()) {
      this.demo.finish();
      return;
    }
    if (this.drag) {
      this.endDrag();
      return;
    }
    if (this.placing) this.maybeCommitPlacement(this.eventPos(e), e.shiftKey);
    // A Ctrl+drag marquee ends on release: the rectangle hides, the
    // selection stays (same as releasing Ctrl on the double-click path).
    if (this.marqueeDrag) this.finishMarqueeDrag();
  };

  /** Secondary-click cancellation is separate from primary placement and
   * double-click editing. Never delete a committed drawing on cancellation. */
  cancelContextGesture(): boolean {
    const armed = this.tool !== "none" || !!this.placing || !!this.multi || !!this.brush || !!this.measure.startPoint();
    if (!armed && !this.selectedIds.length && !this.marquee && !this.marqueeDrag) return false;
    this.tool = "none";
    this.marqueeDrag = null;
    this.endMarquee();
    this.cancelPendingTextEdit();
    this.cancelPlacement();
    this.clearMeasure();
    this.resetMeasureLater = false;
    this.select([]);
    this.hoverHit(null);
    this.applyCursor(null);
    if (armed) this.cb.onToolFinished();
    return true;
  }

  private handleDblClick = (e: MouseEvent): void => {
    // A double-click cancels any deferred inline-editor open from its
    // first click — the editor must not mount over the settings gesture.
    this.cancelPendingTextEdit();
    // A double-click ends an open-ended tool (path, polyline, ghost feed);
    // its second click added a duplicate point, dropped here. Fixed-count
    // tools finish by their own click count (H1): a double-click
    // mid-placement must not truncate a 3-point tool to two points.
    if (this.multi) {
      if (pointToolSpec(this.multi.tool)?.points === 0) {
        e.preventDefault();
        e.stopPropagation();
        this.finishOpenEnded();
      }
      return;
    }
    if (this.tool !== "none") return;
    // A double-click straight after a placement is the placement's own
    // second click, not a settings gesture (H1): after a 2-point tool
    // commits on its 2nd mousedown, the browser's dblclick fires and the
    // hit test finds the just-placed drawing. Ignore it inside the
    // double-click window after a commit.
    if (Date.now() - this.lastCommitAt < DBLCLICK_AFTER_COMMIT_MS) return;
    const pos = this.eventPos(e);
    if (!pos) return;
    // Ctrl/Cmd+double-click opens the swarm-select marquee instead of
    // settings: the blue rectangle follows the pointer while Ctrl is held
    // and every drawing it covers joins the selection. Stop the event
    // here so the chart-settings double-click never fires either.
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      this.engageCtrlPanLock();
      this.startMarquee(pos);
      return;
    }
    const hit = hitTest(this.resolveAll(), pos);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    this.select([hit.id]);
    const target = this.drawings.find((x) => x.id === hit.id);
    if (target && ANNOTATION_TOOLS[target.type as AnnotationToolType]?.editsText) {
      this.cb.onEditText?.(hit.id, target.type === "table" ? this.tableCellAt(target, pos) : undefined);
      return;
    }
    // Double-clicking a drawing opens its settings (TradingView) — even on
    // a rectangle's text area. Inline text editing is the single-click
    // interaction on that area; a double-click is a settings gesture.
    this.cb.onRequestSettings?.(hit.id);
  };

  private handleContextMenu = (e: MouseEvent): void => {
    const pos = this.eventPos(e);
    if (!pos) return;
    // Cancel selection before hit testing, even when the pointer is
    // directly on a selected drawing, anchor, or another drawing.
    // A touchpad secondary tap is the same contextmenu event as right-click.
    // An armed tool / in-progress placement / marquee is a cancel gesture:
    // swallow the click (TradingView: right-click disarms the tool).
    // Clearing a mere selection is not one — fall through so the menu
    // still opens on this click instead of eating it (a selected
    // drawing used to need two right-clicks: the first only deselected).
    const armed = this.tool !== "none" || !!this.placing || !!this.multi || !!this.brush || !!this.measure.startPoint() || !!this.marquee || !!this.marqueeDrag;
    if (this.cancelContextGesture()) {
      if (armed) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    const hit = hitTest(this.resolveAll(), pos);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    if (!this.selectedIds.includes(hit.id)) this.select([hit.id]);
    this.cb.onContextMenu?.(hit.id, e.clientX, e.clientY);
  };

  // ── Touch handlers ─────────────────────────────────────────────────

  private handleTouchStart = (e: TouchEvent): void => {
    if (e.touches.length !== 1) return; // pinch / two-finger → chart
    const t = e.touches[0]!;
    const pos = this.posFromClient(t.clientX, t.clientY);
    if (!pos) return;
    DrawingToolsManager.focused = this;
    // A finished measure is cleared by the next touch, as on the mouse path.
    if (this.measure.startPoint() && this.measure.endPoint()) this.clearMeasure();
    // Measure (H2): the same transient gesture as the mouse path — start
    // it, or finish the open one. It never becomes a drawing.
    if (this.tool === "measure" && !this.measure.startPoint()) {
      const p = this.measurePointAt(pos);
      if (p) this.measure.startMeasuring(p);
      return;
    }
    if (this.measure.startPoint() && !this.measure.endPoint()) {
      const p = this.measurePointAt(pos);
      if (p) this.measure.finishMeasure(p);
      this.resetMeasureLater = true;
      return;
    }
    // Eraser (H2): a tap on a drawing removes it; anywhere else the chart pans.
    if (this.tool === "eraser") {
      const hit = hitTest(this.resolveAll(), pos, TOUCH_HIT_SCALE);
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      this.hoverHit(null);
      this.select(this.selectedIds.filter((id) => id !== hit.id));
      if (!this.drawings.find(d => d.id === hit.id)?.locked) this.cb.onRemove(hit.id);
      return;
    }
    if (this.tool !== "none") {
      this.placementStart(pos, evtFromTouch(e));
      return;
    }
    const hit = this.selectionStart(pos, evtFromTouch(e), true);
    if (hit) this.startLongPress(hit.id, pos);
  };

  private handleTouchMove = (e: TouchEvent): void => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0]!;
    const pos = this.posFromClient(t.clientX, t.clientY);
    this.cancelLongPressIfMoved(pos);
    if (this.drag) {
      e.preventDefault(); // keep the page/chart from scrolling mid-drag
      if (pos) this.scheduleMove(pos, false);
      return;
    }
    if (this.placing && pos) {
      e.preventDefault(); // keep the page/chart from scrolling mid-placement
      this.scheduleMove(pos, false);
    }
  };

  private handleTouchEnd = (e: TouchEvent): void => {
    this.clearLongPress();
    if (this.drag) {
      this.endDrag();
      return;
    }
    if (!this.placing) return;
    const t = e.changedTouches[0];
    this.maybeCommitPlacement(t ? this.posFromClient(t.clientX, t.clientY) : null, false);
  };

  private startLongPress(id: string, pos: Pt): void {
    this.clearLongPress();
    const timer = window.setTimeout(() => {
      this.longPress = null;
      this.drag = null; // long-press opens settings instead of dragging
      this.applyCursor(null);
      this.cb.onRequestSettings?.(id);
    }, LONG_PRESS_MS);
    this.longPress = { timer, id, startPos: pos };
  }

  private cancelLongPressIfMoved(pos: Pt | null): void {
    if (!this.longPress) return;
    if (!pos || dist(pos, this.longPress.startPos) > LONG_PRESS_CANCEL_PX) this.clearLongPress();
  }

  private clearLongPress(): void {
    if (!this.longPress) return;
    window.clearTimeout(this.longPress.timer);
    this.longPress = null;
  }

  // ── Keyboard ───────────────────────────────────────────────────────

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || DrawingToolsManager.focused !== this || isTextInputTarget(e.target)) return;
    // Holding Ctrl/Cmd locks the chart: no pan or zoom while it is held,
    // whether or not a marquee is open (TradingView: Ctrl+drag never pans).
    if (e.key === "Control" || e.key === "Meta" || e.ctrlKey || e.metaKey) this.engageCtrlPanLock();
    if (this.handleHistoryShortcut(e) || this.handleToolShortcut(e)) return;
    if (this.handleClipboardShortcut(e) || this.handleArrowNudge(e)) return;
    if (e.key === "Escape") {
      this.handleEscape();
      return;
    }
    if (
      (e.key === "Delete" || e.key === "Backspace") &&
      this.selectedIds.length > 0 &&
      !this.drag
    ) {
      e.preventDefault();
      this.removeSelected();
    }
  };

  /** Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y redo. */
  private handleHistoryShortcut(e: KeyboardEvent): boolean {
    if ((!e.ctrlKey && !e.metaKey) || e.altKey || document.querySelector('[role="dialog"], [role="menu"]')) return false;
    if (e.code === "KeyZ" || e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) this.cb.onRedo?.();
      else this.cb.onUndo?.();
      return true;
    }
    if (e.code === "KeyY" || e.key.toLowerCase() === "y") {
      e.preventDefault();
      this.cb.onRedo?.();
      return true;
    }
    return false;
  }

  /** Alt+T/H/V/F and Alt+Shift+R arm the matching drawing tool. */
  private handleToolShortcut(e: KeyboardEvent): boolean {
    if (!e.altKey || e.ctrlKey || e.metaKey) return false;
    const tool = (e.shiftKey ? SHIFT_TOOL_SHORTCUTS : TOOL_SHORTCUTS)[e.code];
    if (!tool) return false;
    e.preventDefault();
    this.cb.onSelectTool?.(tool);
    return true;
  }

  /** Ctrl/Cmd+C copy, +V paste, +D duplicate the current selection. */
  private handleClipboardShortcut(e: KeyboardEvent): boolean {
    if (!e.ctrlKey && !e.metaKey) return false;
    // A-043: never swallow a paste (or copy/duplicate) while a dialog or
    // menu is open — the colour picker's hex field lives in a menu, and a
    // Ctrl+V there used to paste a drawing instead of the hex. Text inputs
    // already bail out in handleKeyDown; this covers the focused button /
    // swatch case. Same guard as handleHistoryShortcut / handleArrowNudge.
    if (document.querySelector('[role="dialog"], [role="menu"]')) return false;
    if (e.code === "KeyC") {
      this.copySelected();
      return true;
    }
    if (e.code === "KeyV") {
      e.preventDefault();
      this.pasteClipboard();
      return true;
    }
    if (e.code === "KeyD") {
      e.preventDefault();
      this.copySelected();
      this.pasteClipboard();
      return true;
    }
    return false;
  }

  /** Horizontal nudges use candle spacing; vertical nudges use screen pixels. */
  private handleArrowNudge(e: KeyboardEvent): boolean {
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const d = deltas[e.key];
    if (!d || this.selectedIds.length === 0 || this.drag || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (document.querySelector('[role="dialog"], [role="menu"]')) return false;
    e.preventDefault();
    this.cancelPendingTextEdit();
    const step = e.shiftKey ? 10 : 1;
    // xToTime snaps to candle indices: a 1px move at normal zoom maps
    // straight back to the original candle forever. Move a whole bar.
    const dx = d[0] === 0 ? 0 : d[0] * step * this.chart.timeScale().options().barSpacing;
    if (!Number.isFinite(dx) || (d[0] !== 0 && dx === 0)) return true;
    this.nudgeSelected(dx, d[1] * step);
    return true;
  }

  /** Paste the drawing clipboard (Ctrl+V fills this). The chart
      context menu disables Paste when this is false. */
  hasClipboard(): boolean {
    return this.clipboard.length > 0;
  }

  /** Paste the clipboard now — the same action as the Ctrl+V shortcut. */
  paste(): void {
    this.pasteClipboard();
  }

  private copySelected(): void {
    this.clipboard = this.drawings
      .filter((d) => this.selectedIds.includes(d.id))
      .map((d) => ({ ...d }));
  }

  private pasteClipboard(): void {
    if (this.clipboard.length === 0) return;
    const dt = this.intervalSec * 3; // paste a few bars to the right
    const created = this.clipboard.map((d) => this.offsetCopy(d, dt));
    this.drawings = [...this.drawings, ...created];
    this.primitive.setDrawings(this.drawings);
    for (const d of created) this.cb.onAdd({ ...d });
    this.select(created.map((c) => c.id));
  }

  private offsetCopy(d: DrawingLine, dt: number): DrawingLine {
    return {
      ...d,
      id: uid(),
      time: d.time != null ? d.time + dt : undefined,
      time2: d.time2 != null ? d.time2 + dt : undefined,
      time3: d.time3 != null ? d.time3 + dt : undefined,
      points: d.points?.map((p) => ({ ...p, time: p.time + dt })),
    };
  }

  private nudgeSelected(dx: number, dy: number): void {
    const entries = this.resolveAll();
    const updates: DrawingLine[] = [];
    const origins = new Map<string, DrawingLine>();
    for (const id of this.selectedIds) {
      const origin = this.drawings.find((d) => d.id === id);
      const entry = entries.find((en) => en.d.id === id);
      if (!origin || !entry || origin.locked) continue;
      const u = this.shiftDrawing(origin, entry, dx, dy);
      if (u && !drawingsEqual(origin, u)) { updates.push(u); origins.set(id, origin); }
    }
    if (updates.length === 0) return;
    const byId = new Map(updates.map((u) => [u.id, u]));
    this.drawings = this.drawings.map((d) => byId.get(d.id) ?? d);
    this.primitive.setDrawings(this.drawings);
    for (const u of updates) this.cb.onUpdate({ ...u }, origins.get(u.id));
  }

  private handleEscape(): void {
    this.clearMeasure();
    // Escape with the marquee open ends it and clears the selection
    // (same as clicking empty canvas). An armed drag marquee that has
    // not shown its rectangle yet counts the same way.
    if (this.marquee || this.marqueeDrag) {
      this.marqueeDrag = null;
      this.endMarquee();
      this.select([]);
      return;
    }
    // Escape mid-drag cancels the drag (M2): the drawing goes back to its
    // pre-drag anchors, no update is emitted, and the selection is kept.
    // (Esc used to fall through to select([]) and leave the drag live.)
    if (this.drag) {
      const drag = this.drag;
      this.drag = null;
      this.clearPendingMove();
      const byId = new Map<string, DrawingLine>([
        [drag.origin.id, drag.origin],
        ...drag.group.map((g) => [g.origin.id, g.origin] as [string, DrawingLine]),
      ]);
      this.drawings = this.drawings.map((d) => byId.get(d.id) ?? d);
      this.primitive.setDrawings(this.drawings);
      this.applyCursor(null);
      // A setDrawings dropped during the drag never took effect — the
      // cancelled drag committed nothing, so the external state wins.
      const pending = this.pendingSetDrawings;
      this.pendingSetDrawings = null;
      if (pending) this.setDrawings(pending);
      this.endGestureCaches();
      return;
    }
    if (this.multi && pointToolSpec(this.multi.tool)?.points === 0 && this.multi.pts.length >= 2) {
      this.finishOpenEnded();
      return;
    }
    if (this.tool !== "none") {
      this.tool = "none";
      this.cancelPlacement();
      this.applyCursor(null);
      this.cb.onToolFinished();
      return;
    }
    this.select([]);
  }

  // ── Placement ──────────────────────────────────────────────────────

  private placementStart(pos: Pt, e: TakeoverEvt): void {
    // Eraser and Measure are gestures, not drawings — the mouse/touch
    // handlers branch them away first, and this refuses them too, so no
    // unknown `type` can ever be constructed or committed (H2).
    if (this.tool === "eraser" || this.tool === "measure" || this.tool === "none") return;
    // Measure the pane rect once for the gesture (see posFromClient).
    this.gestureRect = this.container.getBoundingClientRect();
    const pt = this.pointFor(pos, e.shiftKey, this.placementAnchorPx());
    if (!pt) { this.gestureRect = null; return; }
    // Take the event over so the chart doesn't pan while drawing.
    e.preventDefault();
    e.stopPropagation();
    // Brush: press, drag the stroke, release (TradingView's freehand tool).
    if (this.tool === "brush" || this.tool === "highlighter") {
      const raw = this.toPoint(pos);
      if (!raw) { this.gestureRect = null; return; }
      this.brush = { kind: this.tool, pts: [raw], last: pos };
      this.placing = { p1: raw, startX: pos.x, startY: pos.y };
      return;
    }
    // Patterns and waves: a click per point, the next one following the
    // cursor, done on the last (TradingView's pointsCount()).
    if (pointToolSpec(this.tool)) {
      if (!this.multi) {
        this.multi = { tool: this.tool as DrawingType, pts: [pt] };
        this.placing = { p1: pt, startX: pos.x, startY: pos.y };
      } else {
        this.multi.pts.push(this.shiftAligned(this.multi.tool, pt, this.multi.pts[0]!, e.shiftKey));
      }
      const { tool, pts } = this.multi;
      const need = pointToolSpec(tool)!.points;
      if (need > 0 && pts.length >= need) {
        this.multi = null;
        this.commitDrawing(this.makePoints(tool, [...pts, ...this.curveControls(tool, pts)]));
        return;
      }
      this.primitive.setPreview(this.makePoints(tool, [...pts, pt]));
      return;
    }
    // One-click tools: lines through a point, text, and TradingView's position tools.
    if (
      this.tool === "horizontal" ||
      this.tool === "vertical" ||
      this.tool === "text" ||
      this.tool === "long-position" ||
      this.tool === "short-position"
    ) {
      this.commitDrawing(this.makeNew(this.tool, pt, pt));
      return;
    }
    if (this.placing) {
      this.commitPlacement(this.placing.p1, pt);
      return;
    }
    this.placing = { p1: pt, startX: pos.x, startY: pos.y };
    this.primitive.setPreview(this.makeNew(this.tool, pt, pt));
  }

  // Branches the measure tool (a throwaway readout) away from the persist path.
  private commitPlacement(p1: DataPoint, p2: DataPoint): void {
    this.commitDrawing(this.makeNew(this.tool, p1, p2));
  }

  private clearMeasure(): void {
    this.measure.clearMeasure();
    this.syncCrosshairLabels(null);
  }

  /** The crosshair's point for measuring: its bar index, its price (magnet-aligned). */
  private measurePointAt(pos: Pt): MeasurePoint | null {
    const logical = this.chart.timeScale().coordinateToLogical(pos.x);
    const price = this.series.coordinateToPrice(pos.y);
    if (logical === null || price === null) return null;
    const index = Math.round(logical);
    if (this.magnetMode === "none") return { index, price };
    const time = this.measure.timeAt(index);
    const snapped = time === null ? null : this.magnetSnap({ time, price }, pos.y);
    return { index, price: snapped?.price ?? price };
  }

  /**
   * The measure's end labels are drawn over the crosshair's: while the
   * crosshair sits on the end (always, until it is fixed) its axis labels
   * show in the measure's blue.
   */
  private syncCrosshairLabels(pos: Pt | null): void {
    const end = this.measure.endPoint();
    const start = this.measure.startPoint();
    let onEnd = false;
    if (start && pos) {
      if (!end) onEnd = true;
      else {
        const y = this.series.priceToCoordinate(end.price);
        const x = this.chart.timeScale().logicalToCoordinate(end.index as Logical);
        const here = this.measurePointAt(pos);
        onEnd = y !== null && x !== null && here !== null && here.index === end.index && Math.abs(pos.y - y) < 1;
      }
    }
    if (onEnd === (this.crossLabelColors !== null)) return;
    const cross = this.chart.options().crosshair;
    if (onEnd) {
      this.crossLabelColors = { horz: cross.horzLine.labelBackgroundColor, vert: cross.vertLine.labelBackgroundColor };
      this.chart.applyOptions({ crosshair: { horzLine: { labelBackgroundColor: "#2962ff" }, vertLine: { labelBackgroundColor: "#2962ff" } } });
    } else if (this.crossLabelColors) {
      const { horz, vert } = this.crossLabelColors;
      this.crossLabelColors = null;
      this.chart.applyOptions({ crosshair: { horzLine: { labelBackgroundColor: horz }, vertLine: { labelBackgroundColor: vert } } });
    }
  }

  /** After a measure is finished the tool goes back to the cursor on the next move or click. */
  private resetMeasureIfRequired(): void {
    if (!this.resetMeasureLater) return;
    this.resetMeasureLater = false;
    if (this.tool === "measure") {
      this.tool = "none";
      this.applyCursor(null);
      this.cb.onToolFinished();
    }
  }

  private placingMove(pos: Pt, shiftKey: boolean): void {
    if (this.multi) {
      const raw = this.pointFor(pos, shiftKey, null);
      const pt = raw && this.shiftAligned(this.multi.tool, raw, this.multi.pts[0]!, shiftKey);
      if (pt) {
        // Curves preview with their middle point(s) already placed (setLastPoint).
        const placed = [...this.multi.pts, pt];
        this.primitive.setPreview(this.makePoints(this.multi.tool, [...placed, ...this.curveControls(this.multi.tool, placed)]));
      }
      return;
    }
    if (this.brush) {
      // Sample every 2px of travel.
      if (dist(pos, this.brush.last) < 2) return;
      const raw = this.toPoint(pos);
      if (!raw) return;
      this.brush.pts.push(raw);
      this.brush.last = pos;
      this.primitive.setPreview(this.makeBrush(this.brush.pts, this.brush.kind));
      return;
    }
    const pt = this.pointFor(pos, shiftKey, this.placementAnchorPx());
    if (!pt || !this.placing) return;
    this.primitive.setPreview(this.makeNew(this.tool, this.placing.p1, pt));
  }

  /** Pointer-up ends the placement gesture: commit/cancel, then drop the
   * per-gesture caches (snap anchors + pane rect). */
  private maybeCommitPlacement(pos: Pt | null, shiftKey: boolean): void {
    this.maybeCommitPlacementInner(pos, shiftKey);
    this.endGestureCaches();
  }

  private maybeCommitPlacementInner(pos: Pt | null, shiftKey: boolean): void {
    if (this.multi) {
      // A 2-point point-tool drag only previews — the drawing never commits
      // on mouse-up, and the next unrelated click commits it with a wrong
      // end point. Commit on a real drag (beyond the threshold) with the
      // drag end as point 2; a press-release without movement still waits
      // for the second click, and click-click still commits via
      // placementStart. Gated to DRAG_COMMIT_TOOLS: other 2-point tools
      // keep their click-click behaviour.
      if (this.multi.tool && DRAG_COMMIT_TOOLS.has(this.multi.tool) && this.placing && pos &&
          dist(pos, { x: this.placing.startX, y: this.placing.startY }) >= DRAG_COMMIT_THRESHOLD_PX) {
        const pt = this.pointFor(pos, shiftKey, this.placementAnchorPx());
        if (pt) {
          const pts = [...this.multi.pts, pt];
          const tool = this.multi.tool;
          this.multi = null;
          // Curves store their control points with the drawing (the
          // click-click path does the same via curveControls) — a
          // drag-committed curve without them would only re-derive the
          // defaults at resolve time and the Coordinates tab would show
          // no control point rows.
          const all = (tool === "curve" || tool === "doublecurve") ? [...pts, ...this.curveControls(tool, pts)] : pts;
          this.commitDrawing(this.makePoints(tool, all));
        }
      }
      return; // placed by clicks, not drags
    }
    if (this.brush) {
      const { pts, kind } = this.brush;
      this.brush = null;
      if (pts.length >= 2) this.commitDrawing(this.makeBrush(pts, kind));
      else this.cancelPlacement();
      return;
    }
    const placing = this.placing!;
    if (!pos || dist(pos, { x: placing.startX, y: placing.startY }) < DRAG_COMMIT_THRESHOLD_PX) {
      return;
    }
    const pt = this.pointFor(pos, shiftKey, this.placementAnchorPx());
    if (pt) this.commitPlacement(placing.p1, pt);
  }

  private commitDrawing(raw: DrawingLine): void {
    let d = raw.type === "signpost" ? this.withSignpostPosition(raw) : raw;
    if (d.type === "trendangle") d = this.withScreenAngle(d);
    if (d.type === "regression") d = this.withRegressionAnchors(d);
    if (d.type === "anchoredvwap") d = this.withVwapAnchor(d);
    if (d.type === "barspattern" && !d.pattern) d = this.withBarsPattern(d);
    if (d.type === "ghostfeed" && !d.ghostBars) d = this.withGhostBars(d);
    if (d.type === "gannsquare" && d.scaleRatio === undefined) d = { ...d, scaleRatio: this.chartScaleRatio() ?? undefined };
    if (d.type === "icon" && d.icon === undefined) d = { ...d, icon: iconSelection.icon, iconSize: DEFAULT_ICON_SIZE, angle: Math.PI / 2 };
    if (d.type === "emoji" && d.emoji === undefined) d = { ...d, emoji: iconSelection.emoji, iconSize: DEFAULT_ICON_SIZE, angle: Math.PI / 2 };
    this.lastCommitAt = Date.now();
    this.placing = null;
    this.primitive.setPreview(null);
    this.clearPendingMove();
    this.drawings = [...this.drawings, d];
    this.primitive.setDrawings(this.drawings);
    this.cb.onAdd({ ...d });
    if (d.type === "image" && !d.imageUrl) this.cb.onPickImage?.(d.id);
    // TradingView opens its text editor as soon as a text tool lands.
    if (ANNOTATION_TOOLS[d.type as AnnotationToolType]?.editsText) {
      this.select([d.id]);
      this.cb.onEditText?.(d.id, d.type === "table" ? [0, 0] : undefined);
    }
    // The new drawing is selected even when the tool stays armed (M7) —
    // stay-in-mode used to return before selecting it.
    this.select([d.id]);
    if (this.stayInMode && this.tool !== "none") { this.endGestureCaches(); return; } // keep tool armed
    this.tool = "none";
    this.applyCursor(null);
    this.cb.onToolFinished();
    this.endGestureCaches();
  }

  /** Ghost feed: generate its bars, the average high−low being the chart's mean bar range (in ticks). */
  private withGhostBars(d: DrawingLine): DrawingLine {
    const idx = (d.points ?? []).map((p) => this.barIndex(p.time));
    if (idx.some((i) => i === null)) return d;
    const tick = this.tickSize();
    const ranges = this.series
      .data()
      .map((b) => asOhlc(b))
      .filter((b): b is OhlcBar => b !== null)
      .map((b) => b.high - b.low);
    const mean = ranges.length ? ranges.reduce((s, r) => s + r, 0) / ranges.length : tick;
    const averageHL = d.averageHL ?? Math.round(mean / tick);
    const variance = d.variance ?? 50;
    return { ...d, averageHL, variance, ghostBars: generateGhostBars(ghostSegmentSizes(idx as number[]), averageHL * tick, variance) };
  }

  /**
   * Bars pattern (addPoint / _preparePoint): copy the bars between the points,
   * put the first point on the first bar's high (close outside Bars mode)
   * raised 5% of the pane, and the second where the copy ends at 1:1.
   */
  private withBarsPattern(d: DrawingLine): DrawingLine {
    const [p, q] = d.points ?? [];
    if (!p || !q) return d;
    const from = chartClockFor(this.chart).to(Math.min(p.time, q.time));
    const to = chartClockFor(this.chart).to(Math.max(p.time, q.time));
    const bars = this.series
      .data()
      .filter((b) => (b.time as number) >= from && (b.time as number) <= to)
      .map((b) => ({ time: chartClockFor(this.chart).from(b.time as number), bar: asOhlc(b) }))
      .filter((x): x is { time: number; bar: OhlcBar } => x.bar !== null);
    if (bars.length === 0) return d;
    const pattern = bars.map(({ bar }) => [bar.open, bar.high, bar.low, bar.close] as [number, number, number, number]);
    const mode = d.barsMode ?? "bars";
    const anchor = mode === "bars" ? bars[0]!.bar.high : bars[0]!.bar.close;
    const ya = this.series.priceToCoordinate(anchor);
    const lifted = ya === null ? null : this.series.coordinateToPrice(ya - 0.05 * this.chart.paneSize().height);
    const p0 = { time: bars[0]!.time, price: lifted ?? anchor };
    const diff = lastPatternPrice(pattern, mode, false) - firstPatternPrice(pattern, mode, false);
    const p1 = { time: bars[bars.length - 1]!.time, price: p0.price + diff };
    return { ...d, pattern, points: [p0, p1], time: p0.time, price: p0.price, time2: p1.time, price2: p1.price };
  }

  /** Anchored VWAP: the anchor sits on the VWAP's first value (the anchor bar's hlc3). */
  private withVwapAnchor(d: DrawingLine): DrawingLine {
    const p = d.points?.[0];
    if (!p) return d;
    const time = chartClockFor(this.chart).to(p.time);
    const bar = this.series.data().find((b) => (b.time as number) >= time);
    const ohlc = bar ? asOhlc(bar) : null;
    if (!ohlc) return d;
    const price = (ohlc.high + ohlc.low + ohlc.close) / 3;
    return { ...d, points: [{ time: chartClockFor(this.chart).from(bar!.time as number), price }], time: chartClockFor(this.chart).from(bar!.time as number), price };
  }

  /** Regression trend (_updateAnchorsPrice): its anchors sit on the base line's ends. */
  private withRegressionAnchors(d: DrawingLine): DrawingLine {
    const [p, q] = d.points ?? [];
    if (!p || !q) return d;
    const bars = this.series.data().map((b) => ({ time: chartClockFor(this.chart).from(b.time as number), close: asOhlc(b)?.close ?? NaN })).filter((b) => !Number.isNaN(b.close));
    const fit = regressionFit(bars, p.time, q.time);
    if (!fit) return d;
    const first = p.time <= q.time;
    const pts = [
      { time: p.time, price: first ? fit.start : fit.end },
      { time: q.time, price: first ? fit.end : fit.start },
    ];
    return { ...d, points: pts, price: pts[0]!.price, price2: pts[1]!.price };
  }

  /** Trend angle (_calculateAngle): the angle and length between its points on screen. */
  private withScreenAngle(d: DrawingLine): DrawingLine {
    const [p, q] = d.points ?? [];
    if (!p || !q) return d;
    const ctx = this.ctx();
    const x0 = timeToX(ctx, p.time);
    const y0 = this.series.priceToCoordinate(p.price);
    const x1 = timeToX(ctx, q.time);
    const y1 = this.series.priceToCoordinate(q.price);
    if (x0 === null || y0 === null || x1 === null || y1 === null) return d;
    const distance = Math.hypot(x1 - x0, y1 - y0);
    if (distance <= 0) return { ...d, angle: 0, distance: 0 };
    let angle = Math.acos((x1 - x0) / distance);
    if (y1 - y0 > 0) angle = -angle;
    return { ...d, angle, distance };
  }

  /** A time's bar index (logical, rounded). */
  private barIndex(time: number): number | null {
    const x = timeToX(this.ctx(), time);
    const l = x === null ? null : this.chart.timeScale().coordinateToLogical(x);
    return l === null ? null : Math.round(l);
  }

  /** Price per bar that keeps a box square on screen (TradingView's scaleRatio). */
  private chartScaleRatio(): number | null {
    const a = this.series.coordinateToPrice(0);
    const b = this.series.coordinateToPrice(100);
    if (a === null || b === null || a === b) return null;
    return this.chart.timeScale().options().barSpacing * (Math.abs(a - b) / 100);
  }

  /**
   * Gann square (_correctPoint): the moved point's price follows the box's
   * price-per-bar ratio from the other point, on the side the pointer is.
   */
  private gannRatioPoint(pt: DataPoint, other: DataPoint, ratio: number, moving: 0 | 1): DataPoint {
    const i = this.barIndex(pt.time);
    const j = this.barIndex(other.time);
    if (i === null || j === null) return pt;
    const di = moving === 1 ? i - j : j - i;
    const up = pt.price - other.price > 0;
    const right = i - j > 0;
    let sign = (up && !right) || (!up && right) ? -1 : 1;
    if (moving === 0) sign = -sign;
    return { time: pt.time, price: other.price + sign * di * ratio };
  }

  /** Shift on a Gann box snaps to Gann increments from the other point. */
  private shiftAligned(tool: DrawingType, pt: DataPoint, other: DataPoint, shiftKey: boolean): DataPoint {
    if (tool === "gannsquare") {
      // Placing a Gann square: the second point keeps the chart's current ratio.
      const ratio = this.chartScaleRatio();
      return ratio === null ? pt : this.gannRatioPoint(pt, other, ratio, 1);
    }
    if (!shiftKey || tool !== "gannbox") return pt;
    const ts = this.chart.timeScale();
    const ctx = this.ctx();
    const xa = timeToX(ctx, pt.time);
    const xb = timeToX(ctx, other.time);
    const la = xa === null ? null : ts.coordinateToLogical(xa);
    const lb = xb === null ? null : ts.coordinateToLogical(xb);
    let time = pt.time;
    if (la !== null && lb !== null) {
      const x = ts.logicalToCoordinate(alignGannIndex(Math.round(la), Math.round(lb)) as Logical);
      const t = x === null ? null : xToTime(ctx, x);
      if (t !== null) time = t;
    }
    return { time, price: alignGannPrice(pt.price, other.price) };
  }

  /** The table cell under a pane point (120px columns, rows of 14 × 1.3 + 16). */
  private tableCellAt(d: DrawingLine, pos: Pt): [number, number] {
    const p = d.points?.[0];
    const x0 = p ? timeToX(this.ctx(), p.time) : null;
    const y0 = p ? this.series.priceToCoordinate(p.price) : null;
    if (x0 === null || y0 === null) return [0, 0];
    const rowH = Math.ceil((d.fontSize ?? 14) * 1.3) + 16;
    const cells = d.cells ?? [["", "", ""], ["", "", ""], ["", "", ""]];
    const r = Math.min(cells.length - 1, Math.max(0, Math.floor((pos.y - y0) / rowH)));
    const c = Math.min((cells[0]?.length ?? 3) - 1, Math.max(0, Math.floor((pos.x - x0) / 120)));
    return [r, c];
  }

  /** A signpost keeps where it was clicked as a percentage between its bar and the pane edge. */
  private withSignpostPosition(d: DrawingLine): DrawingLine {
    const p = d.points?.[0];
    if (!p) return d;
    const bar = this.candleAt(p.time);
    const y = this.series.priceToCoordinate(p.price);
    if (!bar || y === null) return { ...d, signpostPos: 50 };
    const yHigh = this.series.priceToCoordinate(bar.high);
    const yLow = this.series.priceToCoordinate(bar.low);
    const H = this.chart.paneSize().height;
    if (yHigh !== null && y <= yHigh) return { ...d, signpostPos: yHigh > 0 ? ((yHigh - y) / yHigh) * 100 : 0 };
    if (yLow !== null && y >= yLow) return { ...d, signpostPos: H > yLow ? -((y - yLow) / (H - yLow)) * 100 : 0 };
    return { ...d, signpostPos: 0 };
  }

  /** Curves get their control points as real anchors once both ends are placed. */
  private curveControls(tool: string, pts: DataPoint[]): DataPoint[] {
    if (pts.length < 2) return [];
    const ctx = this.ctx();
    const px = (p: DataPoint) => {
      const x = timeToX(ctx, p.time);
      const y = this.series.priceToCoordinate(p.price);
      return x === null || y === null ? null : { x, y };
    };
    const a = px(pts[0]!);
    const b = px(pts[1]!);
    if (!a || !b) return [];
    return controlPoints(tool, a, b)
      .map((c) => this.toPoint(c))
      .filter((c): c is DataPoint => c !== null);
  }

  private finishOpenEnded(): void {
    const multi = this.multi!;
    const pts = multi.pts.filter((p, i) => i === 0 || p.time !== multi.pts[i - 1]!.time || p.price !== multi.pts[i - 1]!.price);
    this.multi = null;
    if (pts.length >= 2) this.commitDrawing(this.makePoints(multi.tool, pts));
    else this.cancelPlacement();
  }

  private cancelPlacement(): void {
    this.placing = null;
    this.brush = null;
    this.multi = null;
    this.clearPendingMove();
    this.primitive.setPreview(null);
    this.endGestureCaches();
  }

  // ── Selection & dragging ───────────────────────────────────────────

  private selectionStart(pos: Pt, e: TakeoverEvt, isTouch: boolean): Hit | null {
    // Measure the pane rect once for the gesture (see posFromClient).
    this.gestureRect = this.container.getBoundingClientRect();
    const entries = this.resolveAll();
    const hit = hitTest(entries, pos, isTouch ? TOUCH_HIT_SCALE : 1);
    if (!hit) {
      if (!e.shiftKey) this.select([]);
      this.gestureRect = null;
      return null;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.shiftKey) {
      this.toggleSelection(hit.id);
      this.gestureRect = null;
      return hit;
    }
    if (e.ctrlKey || e.metaKey) {
      // TradingView: Ctrl+click adds a drawing to the selection one at
      // a time (clicking an already-selected one removes it). The drag
      // that may follow still moves the drawing (cloning is out of scope).
      this.toggleSelection(hit.id);
    } else if (!this.selectedIds.includes(hit.id)) {
      this.select([hit.id]);
    }
    const selectedEntry = entries.find(entry => entry.d.id === hit.id);
    if (selectedEntry?.d.type === "rectangle" && !selectedEntry.d.text && hit.region.kind === "body") {
      rememberRectangleTextClick(selectedEntry, pos);
      this.primitive.setSelected(this.selectedIds);
    } else if (selectedEntry && !selectedEntry.d.text && (selectedEntry.d.type === "horizontal" || ((selectedEntry.d.type === "trendline" || selectedEntry.d.type === "horzray") && hit.region.kind === "body"))) {
      rememberTrendlineTextClick(selectedEntry, pos, this.container.clientWidth);
      this.primitive.setSelected(this.selectedIds);
    }
    this.beginDrag(hit, pos, entries, isTouch);
    // A locked drawing never starts a drag: the rect must not survive for
    // the hover path (a panel resize in between would make it stale).
    if (!this.drag) this.gestureRect = null;
    return hit;
  }

  private toggleSelection(id: string): void {
    const next = this.selectedIds.includes(id)
      ? this.selectedIds.filter((x) => x !== id)
      : [...this.selectedIds, id];
    this.select(next);
  }

  private beginDrag(hit: Hit, pos: Pt, entries: ResolvedEntry[], isTouch: boolean): void {
    const origin = this.drawings.find((d) => d.id === hit.id);
    const originEntry = entries.find((en) => en.d.id === hit.id);
    // Locked drawings are selectable (so they can be unlocked) but never drag.
    if (!origin || !originEntry || origin.locked) return;
    const group = hit.region.kind === "body" ? this.groupFor(hit.id, entries) : [];
    this.drag = {
      hit,
      startX: pos.x,
      startY: pos.y,
      origin: { ...origin },
      originEntry,
      group,
      moved: false,
      isTouch,
    };
    this.applyCursor(drawingInteractionCursor(hit, originEntry, true));
  }

  /** Other selected, unlocked drawings that ride along on a body drag. */
  private groupFor(primaryId: string, entries: ResolvedEntry[]): GroupMember[] {
    if (this.selectedIds.length < 2 || !this.selectedIds.includes(primaryId)) return [];
    const out: GroupMember[] = [];
    for (const id of this.selectedIds) {
      if (id === primaryId) continue;
      const origin = this.drawings.find((d) => d.id === id);
      const entry = entries.find((en) => en.d.id === id);
      if (origin && entry && !origin.locked) out.push({ origin: { ...origin }, entry });
    }
    return out;
  }

  private dragMove(pos: Pt, shiftKey: boolean): void {
    const drag = this.drag!;
    const updates = this.computeDragUpdates(drag, pos, shiftKey);
    if (updates.length === 0) return;
    drag.moved = true;
    // A drag that has moved is not a long-press (M1): cancel the timer,
    // or it fires mid-drag, opens settings and drops the drag.
    this.clearLongPress();
    const byId = new Map(updates.map((u) => [u.id, u]));
    this.drawings = this.drawings.map((d) => byId.get(d.id) ?? d);
    this.primitive.setDrawings(this.drawings);
  }

  private computeDragUpdates(drag: DragState, pos: Pt, shiftKey: boolean): DrawingLine[] {
    if (drag.hit.region.kind !== "body") {
      const u = this.dragPoint(drag, pos, shiftKey);
      return u ? [u] : [];
    }
    const dx = pos.x - drag.startX;
    const dy = pos.y - drag.startY;
    const updates: DrawingLine[] = [];
    const primary = this.shiftDrawing(drag.origin, drag.originEntry, dx, dy);
    if (!primary) return [];
    updates.push(primary);
    for (const g of drag.group) {
      const u = this.shiftDrawing(g.origin, g.entry, dx, dy);
      if (u) updates.push(u);
    }
    return updates;
  }

  private dragPoint(drag: DragState, pos: Pt, shiftKey: boolean): DrawingLine | null {
    const region = drag.hit.region;
    if (region.kind === "imageCorner") {
      // LineToolImage.setPoint: the opposite corner stays; the size follows the
      // pointer, keeping the picture's natural aspect.
      const o = drag.origin;
      const c = drag.originEntry.pts?.[0];
      if (!c || !o.cssWidth || !o.cssHeight) return null;
      const nw = o.naturalWidth ?? o.cssWidth;
      const nh = o.naturalHeight ?? o.cssHeight;
      const sx = region.index % 2 === 0 ? -1 : 1;
      const sy = region.index < 2 ? -1 : 1;
      const fixed = { x: c.x - (sx * o.cssWidth) / 2, y: c.y - (sy * o.cssHeight) / 2 };
      const k = Math.max(Math.abs(fixed.x - pos.x) / nw, Math.abs(fixed.y - pos.y) / nh);
      const cssWidth = Math.round(nw * k);
      const cssHeight = Math.round(nh * k);
      if (cssWidth < 1 || cssHeight < 1) return null;
      const centre = this.toPoint({ x: fixed.x + (sx * cssWidth) / 2, y: fixed.y + (sy * cssHeight) / 2 });
      if (!centre) return null;
      return { ...o, cssWidth, cssHeight, points: [centre], time: centre.time, price: centre.price };
    }
    if (region.kind === "iconCorner" || region.kind === "iconRotate") {
      // TradingView's LineToolSvgIconBase.setPoint, in pane pixels.
      const c = drag.originEntry.pts?.[0];
      if (!c) return null;
      const start = { x: drag.startX, y: drag.startY };
      const angle0 = drag.origin.angle ?? Math.PI / 2;
      if (region.kind === "iconRotate") {
        const turn = Math.atan2(pos.y - c.y, pos.x - c.x) - Math.atan2(start.y - c.y, start.x - c.x);
        return { ...drag.origin, angle: angle0 + turn };
      }
      const len0 = Math.hypot(start.x - c.x, start.y - c.y) || 1;
      const size0 = drag.origin.iconSize ?? DEFAULT_ICON_SIZE;
      const iconSize = Math.max(20, (size0 * Math.hypot(pos.x - c.x, pos.y - c.y)) / len0);
      // Dragged through the centre: the glyph turns over.
      const flipped = start.y >= c.y !== pos.y >= c.y || start.x <= c.x !== pos.x <= c.x;
      return { ...drag.origin, iconSize, angle: flipped ? angle0 + Math.PI : angle0 };
    }
    if (drag.hit.region.kind === "controlPoint") {
      // C2: dragging a curve's control point bends the curve; the anchors
      // and the other control point stay put.
      const raw = this.pointFor(pos, shiftKey, null);
      if (!raw) return null;
      const origin = migrateCurveDrawing(drag.origin);
      const controls = [...(origin.controlPoints ?? [])];
      controls[drag.hit.region.index] = { time: raw.time, price: raw.price };
      return { ...origin, controlPoints: controls };
    }
    if (drag.hit.region.kind === "vertex") {
      const raw = this.pointFor(pos, shiftKey, null);
      const pts = isVolumeProfile(drag.origin) ? [...profilePoints(drag.origin)] : drag.origin.points?.slice();
      if (!raw || !pts) return null;
      const index = drag.hit.region.index;
      // L1: a stale or foreign vertex index must not write past the end
      // of the point list (the same length guard shiftBrush applies).
      if (index < 0 || index >= pts.length) return null;
      if (drag.origin.type === "gannbox" && pts.length === 2) {
        // Corners 2 and 3 are (first time, second price) and (second time, first price).
        const pt = this.shiftAligned("gannbox", raw, index % 2 === 0 ? pts[1]! : pts[0]!, shiftKey);
        const [a, b] = pts as [DataPoint, DataPoint];
        const next: [DataPoint, DataPoint] =
          index === 0 ? [pt, b] : index === 1 ? [a, pt] : index === 2 ? [{ time: pt.time, price: a.price }, { time: b.time, price: pt.price }] : [{ time: a.time, price: pt.price }, { time: pt.time, price: b.price }];
        return { ...drag.origin, points: next, time: next[0].time, price: next[0].price, time2: next[1].time, price2: next[1].price };
      }
      if (drag.origin.type === "gannsquare" && pts.length === 2 && index < 2) {
        const other = pts[index === 0 ? 1 : 0]!;
        const ratio = drag.origin.scaleRatio;
        if (shiftKey && ratio) {
          pts[index] = this.gannRatioPoint(raw, other, ratio, index as 0 | 1);
          return { ...drag.origin, points: pts, time: pts[0]!.time, price: pts[0]!.price, time2: pts[1]!.time, price2: pts[1]!.price };
        }
        pts[index] = raw;
        const i0 = this.barIndex(pts[0]!.time);
        const i1 = this.barIndex(pts[1]!.time);
        const scaleRatio = i0 !== null && i1 !== null && i0 !== i1 ? Math.abs((pts[1]!.price - pts[0]!.price) / (i1 - i0)) : drag.origin.scaleRatio;
        return { ...drag.origin, scaleRatio, points: pts, time: pts[0]!.time, price: pts[0]!.price, time2: pts[1]!.time, price2: pts[1]!.price };
      }
      if (drag.origin.type === "barspattern" && pts.length === 2) {
        // The second point stays right of the first (and vice versa) by a bar at least.
        const other = pts[index === 0 ? 1 : 0]!;
        const bar = this.intervalSec;
        const time = index === 1 ? Math.max(raw.time, other.time + bar) : Math.min(raw.time, other.time - bar);
        pts[index] = { time, price: raw.price };
        return { ...drag.origin, points: pts, time: pts[0]!.time, price: pts[0]!.price, time2: pts[1]!.time, price2: pts[1]!.price };
      }
      if (drag.origin.type === "anchoredvwap") {
        return this.withVwapAnchor({ ...drag.origin, points: [raw] });
      }
      if (drag.origin.type === "frvp" || drag.origin.type === "avp") {
        pts[index] = raw;
        return { ...drag.origin, points: pts, time: pts[0]!.time, price: pts[0]!.price, time2: pts[1]?.time, price2: pts[1]?.price };
      }
      if (drag.origin.type === "regression") {
        pts[index] = raw;
        return this.withRegressionAnchors({ ...drag.origin, points: pts, time: pts[0]!.time, time2: pts[1]!.time });
      }
      if (drag.origin.type === "trendangle" && index === 1) {
        pts[1] = raw;
        return this.withScreenAngle({ ...drag.origin, points: pts, time2: raw.time, price2: raw.price });
      }
      const pt = raw;
      pts[drag.hit.region.index] = { time: pt.time, price: pt.price };
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      return { ...drag.origin, points: pts, time: first.time, price: first.price, time2: last.time, price2: last.price };
    }
    if (drag.hit.region.kind !== "point") return null;
    const pt = this.pointFor(pos, shiftKey, this.dragAnchorPx(drag));
    if (!pt) return null;
    const updated: DrawingLine = { ...drag.origin };
    const { timeKey, priceKey } = drag.hit.region;
    if (timeKey) updated[timeKey] = pt.time;
    if (priceKey) updated[priceKey] = pt.price;
    if (updated.type === "position" && priceKey && drag.origin.stopPrice != null && drag.origin.targetPrice != null) {
      // P3: dragging a level must never invert the trade. Clamp the moved
      // level to the nearest valid price (≥ 1 tick from the entry) instead
      // of letting the sizing labels silently zero out.
      const tick = this.tickSize();
      const side = drag.origin.side === "short" ? ("short" as const) : ("long" as const);
      const base = { side, entry: drag.origin.price, stop: drag.origin.stopPrice, target: drag.origin.targetPrice };
      if (priceKey === "stopPrice" || priceKey === "targetPrice") {
        updated[priceKey] = clampPositionLevel(base, priceKey, pt.price, tick);
      } else if (priceKey === "price") {
        // Entry drag: keep the entry strictly between stop and target.
        const lo = side === "long" ? base.stop + tick : base.target + tick;
        const hi = side === "long" ? base.target - tick : base.stop - tick;
        updated.price = hi > lo ? Math.min(hi, Math.max(lo, pt.price)) : drag.origin.price;
      }
    }
    return updated;
  }

  /**
   * Pixel position of a STORED anchor. Body-drag math must derive from
   * stored anchors (H4), never from the resolved entry: resolveEntry
   * rewrites entry coordinates for extended drawings (an extended
   * rectangle's x1/x2 become the pane edges, an extended range tool's
   * pts become the pane edges), so re-deriving from the entry corrupted
   * the stored anchors on every drag and nudge. shiftProfile already
   * worked this way; the shifters below now do too.
   */
  private storedPx(time: number | undefined, price: number | undefined): Pt | null {
    if (time == null || price == null) return null;
    const x = timeToX(this.ctx(), time);
    const y = this.series.priceToCoordinate(price);
    return x === null || y === null ? null : { x, y };
  }

  /** Shift a STORED anchor by a pixel delta. */
  private shiftStored(time: number | undefined, price: number | undefined, dx: number, dy: number): DataPoint | null {
    if (time == null || price == null) return null;
    const px = this.storedPx(time, price);
    if (!px) return null;
    // Preserve the untouched axis exactly, including off-grid time anchors.
    const nextTime = dx === 0 ? time : xToTime(this.ctx(), px.x + dx);
    const nextPrice = dy === 0 ? price : this.series.coordinateToPrice(px.y + dy);
    return nextTime === null || nextPrice === null ? null : { time: nextTime, price: nextPrice };
  }

  /** Move a whole drawing by a pixel delta (body / group drag). */
  private shiftDrawing(
    origin: DrawingLine,
    entry: ResolvedEntry,
    dx: number,
    dy: number,
  ): DrawingLine | null {
    if (origin.type === "horizontal") {
      if (dy === 0) return null; // Infinite line has no time anchor.
      const y = this.series.priceToCoordinate(origin.price);
      if (y === null) return null;
      const price = this.series.coordinateToPrice(y + dy);
      return price === null ? null : { ...origin, price };
    }
    if (origin.type === "vertical") {
      const p = this.shiftStored(origin.time, origin.price, dx, 0);
      return p ? { ...origin, time: p.time } : null;
    }
    if (origin.type === "position") return this.shiftPosition(origin, dx, dy);
    if (isVolumeProfile(origin)) return this.shiftProfile(origin, dx);
    if (origin.points) return this.shiftBrush(origin, entry, dx, dy);
    if (origin.type === "channel") return this.shiftChannel(origin, dx, dy);
    const p1 = this.shiftStored(origin.time, origin.price, dx, dy);
    const p2 = this.shiftStored(origin.time2, origin.price2, dx, dy);
    if (!p1 || !p2) return null;
    return { ...origin, time: p1.time, price: p1.price, time2: p2.time, price2: p2.price };
  }

  // Body-drag a brush stroke: every point moves by the same pixels.
  // The pixel positions come from the STORED points (H4), not entry.pts:
  // entry.pts are the resolved (possibly extended / derived) positions.
  private shiftBrush(origin: DrawingLine, entry: ResolvedEntry, dx: number, dy: number): DrawingLine | null {
    const pts = entry.pts;
    if (!pts || !origin.points || pts.length !== origin.points.length) return null;
    const moved: DataPoint[] = [];
    for (const p of origin.points) {
      const m = this.shiftStored(p.time, p.price, dx, dy);
      if (!m) return null;
      moved.push(m);
    }
    const first = moved[0]!;
    const last = moved[moved.length - 1]!;
    // Curves ride their control points along on a body drag.
    let controlPoints: DataPoint[] | undefined;
    if (origin.controlPoints && entry.controlPts) {
      controlPoints = [];
      for (const p of origin.controlPoints) {
        const m = this.shiftStored(p.time, p.price, dx, dy);
        if (!m) return null;
        controlPoints.push(m);
      }
    }
    return {
      ...origin,
      points: moved.map((p) => ({ time: p.time, price: p.price })),
      ...(controlPoints ? { controlPoints } : {}),
      time: first.time,
      price: first.price,
      time2: last.time,
      price2: last.price,
    };
  }

  /**
   * Body-drag a volume profile: slide the time range sideways. Only the
   * time anchors are authoritative (drawings-primitive derives the price
   * extent from the bars in range), so the stored price anchors ride along
   * unchanged — a horizontal drag must never rewrite them.
   *
   * The generic shiftBrush is wrong here: it re-derives the points from
   * the resolved entry, whose corners are the computed hi/lo, so any body
   * drag silently replaced the stored prices with hi/lo (frvp recon 09).
   * The pixel positions come from the STORED anchors, not the entry.
   */
  private shiftProfile(origin: DrawingLine, dx: number): DrawingLine | null {
    const ctx = this.ctx();
    const pts = profilePoints(origin);
    const moved: DataPoint[] = [];
    for (const p of pts) {
      const x = timeToX(ctx, p.time);
      // Profile geometry is time-only. Avoid the lossy price round trip,
      // which can fail for an off-scale anchor or alter a saved price.
      const time = x === null ? null : xToTime(ctx, x + dx);
      if (time === null) return null;
      moved.push({ time, price: p.price });
    }
    if (moved.length === 0) return null;
    const first = moved[0]!;
    const last = moved[moved.length - 1]!;
    // An anchored profile has a single anchor: never invent a second one.
    if (moved.length === 1) {
      return { ...origin, points: moved, time: first.time, price: first.price };
    }
    return {
      ...origin,
      points: moved,
      time: first.time,
      price: first.price,
      time2: last.time,
      price2: last.price,
    };
  }

  // Body-drag a parallel channel: move all three anchors together.
  // The offset anchor comes from the STORED time3/price3 (H4 + M4):
  // the old code read entry.x1 for it, so a horizontal body drag never
  // moved the offset line's stored x at all. A legacy channel without
  // time3 falls back to the main line's time, as the renderer does.
  private shiftChannel(
    origin: DrawingLine,
    dx: number,
    dy: number,
  ): DrawingLine | null {
    const p1 = this.shiftStored(origin.time, origin.price, dx, dy);
    const p2 = this.shiftStored(origin.time2, origin.price2, dx, dy);
    const p3 = this.shiftStored(origin.time3 ?? origin.time, origin.price3, dx, dy);
    if (!p1 || !p2 || !p3) return null;
    return {
      ...origin,
      time: p1.time,
      price: p1.price,
      time2: p2.time,
      price2: p2.price,
      time3: p3.time,
      price3: p3.price,
    };
  }

  // Body-drag a position: shift the box in time and every price row together.
  private shiftPosition(
    origin: DrawingLine,
    dx: number,
    dy: number,
  ): DrawingLine | null {
    const p = this.shiftStored(origin.time, origin.price, dx, dy);
    if (!p) return null;
    const dPrice = p.price - origin.price;
    // Each edge moves by the same number of *bars*, through its own pixel
    // position. Shifting the right edge by seconds instead lands it inside a
    // session gap on stock charts, where it sticks while the left side moves.
    const right = this.shiftStored(origin.time2, origin.price, dx, dy);
    return {
      ...origin,
      time: p.time,
      time2: right ? right.time : origin.time2,
      price: p.price,
      stopPrice: origin.stopPrice != null ? origin.stopPrice + dPrice : undefined,
      targetPrice: origin.targetPrice != null ? origin.targetPrice + dPrice : undefined,
    };
  }

  private endDrag(): void {
    const drag = this.drag!;
    // Apply the latest coalesced position before committing, so the
    // pointer-up state matches where the pointer actually stopped.
    // (Flush first: flushPendingMove reads this.drag.)
    this.flushPendingMove();
    this.drag = null;
    this.endGestureCaches();
    if (!drag.isTouch && this.hoverPosition) {
      const entries = this.resolveAll();
      const hit = hitTest(entries, this.hoverPosition, 1, true);
      this.hoverHit(hit, entries.find(entry => entry.d.id === hit?.id));
    } else this.applyCursor(null);
    if (!drag.moved) {
      // The drag committed nothing: a setDrawings dropped mid-drag (M6)
      // is re-applied now instead of being silently lost.
      const pending = this.pendingSetDrawings;
      this.pendingSetDrawings = null;
      if (pending) this.setDrawings(pending);
      return;
    }
    const pending = this.pendingSetDrawings;
    this.pendingSetDrawings = null;
    const origins = [drag.origin, ...drag.group.map(g => g.origin)];
    const updates = origins.flatMap(origin => {
      const drawing = this.drawings.find(d => d.id === origin.id);
      return drawing ? [{drawing:{...drawing},origin}] : [];
    });
    if (pending) {
      const normalized = pending.map(d => validateDrawing({...d}));
      const latest = new Map(normalized.map(d => [d.id,d]));
      if (origins.some(origin => {
        const current = latest.get(origin.id);
        return !current || !drawingsEqual(current, origin);
      })) {
        this.setDrawings(pending);
        this.cb.onConcurrentEdit?.();
        return;
      }
      const edited = new Map(updates.map(u => [u.drawing.id,u.drawing]));
      this.setDrawings(normalized.map(d => edited.get(d.id) ?? d));
    }
    for (const {drawing,origin} of updates) this.cb.onUpdate(drawing, origin);
  }

  // ── Snapping (Shift = 45° angle, magnet = OHLC price) ──────────────

  /**
   * Resolve a cursor position to a data point, applying Shift angle-snap
   * (trendlines, when an opposite anchor exists) or magnet OHLC snapping.
   */
  private pointFor(pos: Pt, shiftKey: boolean, angleAnchor: Pt | null): DataPoint | null {
    const snapped = this.snapToNearbyAnchor(pos);
    if (snapped) return snapped;
    if (shiftKey && angleAnchor) return this.toPoint(snapAngle(angleAnchor, pos));
    const pt = this.toPoint(pos);
    if (!pt || this.magnetMode === "none") return pt;
    return this.magnetSnap(pt, pos.y);
  }

  /** Drop the per-gesture caches when the gesture ends. */
  private endGestureCaches(): void {
    this.snapAnchors = null;
    this.snapAnchorsSelected = "";
    this.gestureRect = null;
  }

  // Snap an anchor to a nearby *other* drawing's anchor (object snapping). The
  // currently-selected drawings are skipped so dragging never snaps to itself.
  // The anchor list is resolved ONCE per gesture and cached: the other
  // drawings never move mid-gesture, and re-resolving all of them on every
  // move frame was the stroke's biggest cost (a 120-move placement resolved
  // every drawing ~4,300 times). External setDrawings mid-gesture are
  // deferred to endDrag, so the cache cannot go stale during the gesture.
  private snapToNearbyAnchor(pos: Pt): DataPoint | null {
    const selectedKey = this.selectedIds.join(",");
    if (!this.snapAnchors || this.snapAnchorsSelected !== selectedKey) {
      const anchors: Array<{ x: number; y: number; time: number; price: number }> = [];
      for (const e of this.resolveAll()) {
        if (this.selectedIds.includes(e.d.id)) continue;
        for (const c of this.anchorPoints(e)) anchors.push({ x: c.x, y: c.y, time: c.time, price: c.price });
      }
      this.snapAnchors = anchors;
      this.snapAnchorsSelected = selectedKey;
    }
    for (const c of this.snapAnchors) {
      if (dist(pos, { x: c.x, y: c.y }) <= SNAP_ANCHOR_PX)
        return { time: c.time, price: c.price };
    }
    return null;
  }

  private anchorPoints(e: ResolvedEntry): Array<{ x: number; y: number } & DataPoint> {
    const d = e.d;
    const out: Array<{ x: number; y: number } & DataPoint> = [];
    // Point-list tools: snap from the RESOLVED points (L3), so derived
    // anchors snap to where they are actually drawn — the trend angle's
    // second point (re-derived from its stored angle/distance) and the
    // sector's projected third point — not to the stale stored raw anchor.
    // The pixel is converted back to data space, so no index mapping
    // between resolved and stored points is needed.
    if (e.pts && e.pts.length > 0) {
      for (const p of e.pts) {
        const data = this.toPoint(p);
        if (data) out.push({ x: p.x, y: p.y, time: data.time, price: data.price });
      }
      return out;
    }
    if (e.x1 != null && e.y1 != null && d.time != null) {
      out.push({ x: e.x1, y: e.y1, time: d.time, price: d.price });
    }
    if (e.x2 != null && e.y2 != null && d.time2 != null && d.price2 != null) {
      out.push({ x: e.x2, y: e.y2, time: d.time2, price: d.price2 });
    }
    if (e.x3 != null && e.y3 != null && d.time3 != null && d.price3 != null) {
      out.push({ x: e.x3, y: e.y3, time: d.time3, price: d.price3 });
    }
    return out;
  }

  /** Pixel position of the first anchor while placing a line. Gated on
   * the DRAWN type (L2), not the tool name: ray / extended / info line
   * all store as a trendline, and the arrow is its sibling — Shift must
   * 45°-snap while placing any of them. */
  private placementAnchorPx(): Pt | null {
    if (!this.placing) return null;
    if (!["trendline", "ray", "extended", "infoline", "arrow"].includes(this.tool)) return null;
    const x = timeToX(this.ctx(), this.placing.p1.time);
    const y = this.series.priceToCoordinate(this.placing.p1.price);
    return x !== null && y !== null ? { x, y } : null;
  }

  /** Pixel position of the anchor opposite the one being dragged. */
  private dragAnchorPx(drag: DragState): Pt | null {
    // The arrow is the trendline's sibling: its anchor drags snap too (L2).
    if ((drag.origin.type !== "trendline" && drag.origin.type !== "arrow") || drag.hit.region.kind !== "point") return null;
    const en = drag.originEntry;
    const movingP1 = drag.hit.region.timeKey === "time";
    const x = movingP1 ? en.x2 : en.x1;
    const y = movingP1 ? en.y2 : en.y1;
    return x !== null && y !== null ? { x, y } : null;
  }

  private magnetSnap(pt: DataPoint, cursorY: number): DataPoint {
    const candle = this.candleAt(pt.time);
    if (!candle) return pt;
    let bestPrice = pt.price;
    // Strong magnet always snaps to the nearest OHLC; weak only when close.
    let bestDist = this.magnetMode === "strong" ? Number.POSITIVE_INFINITY : MAGNET_THRESHOLD_PX;
    for (const price of [candle.open, candle.high, candle.low, candle.close]) {
      const y = this.series.priceToCoordinate(price);
      if (y === null) continue;
      const d = Math.abs(y - cursorY);
      if (d < bestDist) {
        bestDist = d;
        bestPrice = price;
      }
    }
    return { time: pt.time, price: bestPrice };
  }

  /** Binary search the series data for the bar at the given unix time. */
  private candleAt(utcTime: number): OhlcBar | null {
    const time = chartClockFor(this.chart).to(utcTime);
    const data = this.series.data();
    let lo = 0;
    let hi = data.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = data[mid]!.time as number;
      if (t === time) return asOhlc(data[mid]!);
      if (t < time) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }

  // ── State helpers ──────────────────────────────────────────────────

  // ── Marquee (swarm select) ─────────────────────────────────────────
  //
  // Ctrl/Cmd+double-click opens a blue selection rectangle; while Ctrl is
  // held the rectangle follows the pointer (no button needed) and every
  // drawing it covers joins the selection. Releasing Ctrl hides the
  // rectangle but the selection stays; Delete removes the selected set
  // through the existing removeSelected() path. Escape or a click ends
  // the rectangle and clears the selection.

  /** Lock the chart against pan/zoom while Ctrl/Cmd is held. Idempotent;
   * a chart stand-in without applyOptions (tests) is left alone. */
  private engageCtrlPanLock(): void {
    if (this.ctrlPanLock) return;
    if (typeof this.chart.applyOptions !== "function") return;
    const opts = this.chart.options();
    // ChartOptions allows the boolean disable form (handleScroll: false,
    // axisPressedMouseMove: false); normalise every such value to the
    // equivalent object so the stash and the restore are always full
    // option objects. A partial stand-in without these options (tests)
    // falls back to the library defaults.
    const axis = (
      v: { time: boolean; price: boolean } | boolean | undefined,
      fallback: boolean,
    ): { time: boolean; price: boolean } =>
      v && typeof v === "object"
        ? { time: v.time, price: v.price }
        : { time: typeof v === "boolean" ? v : fallback, price: typeof v === "boolean" ? v : fallback };
    const rawScroll = opts.handleScroll as HandleScrollOptions | boolean | undefined;
    const handleScroll: HandleScrollOptions =
      rawScroll && typeof rawScroll === "object"
        ? {
            mouseWheel: rawScroll.mouseWheel,
            pressedMouseMove: rawScroll.pressedMouseMove,
            horzTouchDrag: rawScroll.horzTouchDrag,
            vertTouchDrag: rawScroll.vertTouchDrag,
          }
        : rawScroll === false
          ? { mouseWheel: false, pressedMouseMove: false, horzTouchDrag: false, vertTouchDrag: false }
          : { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true };
    const rawScale = opts.handleScale as HandleScaleOptions | boolean | undefined;
    const handleScale: HandleScaleOptions =
      rawScale && typeof rawScale === "object"
        ? {
            mouseWheel: rawScale.mouseWheel,
            pinch: rawScale.pinch,
            axisPressedMouseMove: axis(rawScale.axisPressedMouseMove, true),
            axisDoubleClickReset: axis(rawScale.axisDoubleClickReset, true),
          }
        : rawScale === false
          ? {
              mouseWheel: false,
              pinch: false,
              axisPressedMouseMove: { time: false, price: false },
              axisDoubleClickReset: { time: false, price: false },
            }
          : {
              mouseWheel: true,
              pinch: true,
              axisPressedMouseMove: { time: true, price: true },
              axisDoubleClickReset: { time: true, price: true },
            };
    this.ctrlPanLock = {
      handleScroll: { ...handleScroll },
      handleScale: {
        mouseWheel: handleScale.mouseWheel,
        pinch: handleScale.pinch,
        axisPressedMouseMove: axis(handleScale.axisPressedMouseMove, true),
        axisDoubleClickReset: axis(handleScale.axisDoubleClickReset, true),
      },
    };
    // Full objects, not just the flipped keys: applyOptions merges, but
    // the lock must survive either merge behaviour.
    this.chart.applyOptions({
      handleScroll: { ...handleScroll, mouseWheel: false, pressedMouseMove: false },
      handleScale: {
        ...handleScale,
        mouseWheel: false,
        axisPressedMouseMove: { time: false, price: false },
      },
    });
  }

  /** Restore the chart's own pan/zoom options once Ctrl/Cmd is released. */
  private releaseCtrlPanLock(): void {
    const lock = this.ctrlPanLock;
    if (!lock) return;
    this.ctrlPanLock = null;
    if (typeof this.chart.applyOptions !== "function") return;
    this.chart.applyOptions({ handleScroll: lock.handleScroll, handleScale: lock.handleScale });
  }

  private startMarquee(anchor: Pt): void {
    this.endMarquee(); // defensive: never two overlays
    const el = document.createElement("div");
    el.setAttribute("data-marquee", "true");
    el.style.cssText =
      "position:fixed;pointer-events:none;z-index:60;display:none;" +
      "background:rgba(41,98,255,0.12);border:1px solid rgba(41,98,255,0.9);";
    document.body.appendChild(el);
    this.marquee = { anchor, current: anchor, el };
    this.renderMarquee();
  }

  private renderMarquee(): void {
    const m = this.marquee;
    if (!m) return;
    const rect = normalizeMarqueeRect(m.anchor, m.current);
    const host = this.container.getBoundingClientRect();
    m.el.style.display = "block";
    m.el.style.left = `${host.left + rect.left}px`;
    m.el.style.top = `${host.top + rect.top}px`;
    m.el.style.width = `${Math.max(0, rect.right - rect.left)}px`;
    m.el.style.height = `${Math.max(0, rect.bottom - rect.top)}px`;
  }

  /** Move the marquee's live corner (clamped to the pane) and sweep-select. */
  private updateMarquee(pos: Pt): void {
    const m = this.marquee;
    if (!m) return;
    const paneWidth = this.chart.timeScale().width();
    const paneHeight = Math.max(
      0,
      this.container.getBoundingClientRect().height - this.chart.timeScale().height(),
    );
    m.current = {
      x: Math.min(Math.max(pos.x, 0), paneWidth),
      y: Math.min(Math.max(pos.y, 0), paneHeight),
    };
    this.renderMarquee();
    const rect = normalizeMarqueeRect(m.anchor, m.current);
    if (rect.right === rect.left && rect.bottom === rect.top) return;
    const hits = marqueeSelect(this.resolveAll(), rect, paneWidth);
    if (!hits.length) return;
    // Union only: a drawing the rectangle swept over stays selected even
    // when the rectangle moves away again.
    const next = [...this.selectedIds];
    for (const id of hits) if (!next.includes(id)) next.push(id);
    this.select(next);
  }

  /** Hide the rectangle. The selection is untouched — releasing Ctrl must
   * not deselect (the user then presses Delete on the selection). */
  private endMarquee(): void {
    const m = this.marquee;
    if (!m) return;
    this.marquee = null;
    m.el.remove();
  }

  /** End an armed Ctrl+drag marquee (mouseup, or the button released
   * outside the window): hide the rectangle, keep the selection. */
  private finishMarqueeDrag(): void {
    this.marqueeDrag = null;
    this.endMarquee();
  }

  private handleKeyUp = (e: KeyboardEvent): void => {
    // Releasing Ctrl/Cmd unlocks the chart — unless the other modifier
    // is still held. Ending the marquee does not unlock it: a click or
    // Escape can end the rectangle while Ctrl is still held, and the
    // chart must stay locked until the key itself is released.
    if ((e.key === "Control" && !e.metaKey) || (e.key === "Meta" && !e.ctrlKey)) {
      this.releaseCtrlPanLock();
    }
    // Releasing Ctrl/Cmd also drops an armed drag marquee: further moves
    // with the button still held must not re-select (the marquee is a
    // Ctrl-held gesture; the selection made so far stays).
    if (e.key === "Control" || e.key === "Meta") this.marqueeDrag = null;
    if (!this.marquee) return;
    // Releasing Ctrl/Cmd hides the rectangle; the selection stays.
    if (e.key === "Control" || e.key === "Meta") this.endMarquee();
  };

  private handleWindowBlur = (): void => {
    // A missed keyup (Ctrl released outside the window, focus lost)
    // must not leave the chart frozen: unlock with the marquee.
    this.releaseCtrlPanLock();
    // Ctrl released outside the window (or focus lost): the rectangle
    // must not stick around.
    this.marqueeDrag = null;
    if (this.marquee) this.endMarquee();
  };

  private removeSelected(): void {
    const ids = this.selectedIds.filter(id => !this.drawings.find(d => d.id === id)?.locked);
    if (!ids.length) return;
    this.select([]);
    this.drawings = this.drawings.filter((d) => !ids.includes(d.id));
    this.primitive.setDrawings(this.drawings);
    // One undo step for the whole batch: deleting 5 selected drawings
    // must come back on a single Ctrl+Z, not five.
    if (this.cb.onRemoveMany) this.cb.onRemoveMany(ids);
    else for (const id of ids) this.cb.onRemove(id);
  }

  private select(ids: string[]): void {
    const same =
      ids.length === this.selectedIds.length && ids.every((id, i) => id === this.selectedIds[i]);
    if (same) return;
    this.cancelPendingTextEdit();
    for (const id of this.selectedIds) if (!ids.includes(id)) {
      trendlineTextClicks.delete(id);
      rectangleTextClicks.delete(id);
    }
    this.selectedIds = ids;
    this.primitive.setSelected(ids);
    this.cb.onSelectionChange?.([...ids]);
  }

  private hoverHit(hit: Hit | null, entry?: ResolvedEntry): void {
    const id = hit?.id ?? null;
    if (id !== this.hoveredId) {
      this.hoveredId = id;
      this.primitive.setHovered(id);
      // TradingView shows the floating toolbar for the drawing under the
      // cursor (A-039): the host learns about hover through this
      // callback. Hover never changes the selection.
      this.cb.onHover?.(id);
    }
    this.applyCursor(hit && this.tool !== "eraser" ? drawingInteractionCursor(hit, entry) : null);
  }

  private applyCursor(interactionCursor: DrawingInteractionCursor | null): void {
    if (interactionCursor) {
      this.container.style.cursor = interactionCursor;
      return;
    }
    if (this.tool === "eraser") this.container.style.cursor = ERASER_CURSOR;
    else if (this.tool !== "none") this.container.style.cursor = "crosshair";
    else this.container.style.cursor = CURSOR_FOR_MODE[this.cursorMode];
  }
}
