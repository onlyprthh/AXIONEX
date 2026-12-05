import { GripVertical, WandSparkles } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { lazy, Suspense, useCallback, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "../../lib/utils.ts";
import { safeStorage } from "../../lib/safe-storage.ts";
import { updateChartPreferences, useChartPreferences } from "../../hooks/useChartPreferences.ts";
import type { CursorMode, DrawingLine, DrawingTool, MagnetMode } from "../trading/constants.ts";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Converts a Windows-style shortcut ("Alt + Shift + R") to Mac glyphs ("⌥ ⇧ R"). */
function macShortcut(shortcut: string): string {
  return shortcut
    .replace(/Alt/g, "⌥")
    .replace(/Ctrl/g, "⌘")
    .replace(/Shift/g, "⇧")
    .replace(/\s*\+\s*/g, " ");
}

function shortcutFor(shortcut: string): string {
  return IS_MAC ? macShortcut(shortcut) : shortcut;
}
import {
  ArrowCursorIcon,
  ArrowIcon,
  BrushIcon,
  CrossIcon,
  CrosslineIcon,
  DemonstrationIcon,
  DotIcon,
  EllipseIcon,
  EraserIcon,
  EyeIcon,
  FibChannelIcon,
  FibCirclesIcon,
  FibArcsIcon,
  FibSpeedFanIcon,
  FibExtensionIcon,
  FibTimeIcon,
  FibIcon,
  FibSpiralIcon,
  FibTimeZoneIcon,
  FibWedgeIcon,
  GannBoxIcon,
  GannSquareFixedIcon,
  GannSquareIcon,
  GannFanIcon,
  HeadAndShouldersIcon,
  KeepDrawingIcon,
  LockIcon,
  LongPositionIcon,
  MagnetIcon,
  PatternIcon,
  PitchfanIcon,
  RectangleIcon,
  CypherPatternIcon,
  ABCDPatternIcon,
  TrianglePatternIcon,
  ThreeDrivesIcon,
  ElliottImpulseIcon,
  ElliottCorrectionIcon,
  ElliottTriangleIcon,
  ElliottDoubleComboIcon,
  ElliottTripleComboIcon,
  CyclicLinesIcon,
  TimeCyclesIcon,
  SineLineIcon,
  PositionForecastIcon,
  BarsPatternIcon,
  GhostFeedIcon,
  SectorIcon,
  AnchoredVWAPIcon,
  FixedRangeVolumeProfileIcon,
  AnchoredVolumeProfileIcon,
  PriceRangeIcon,
  DateRangeIcon,
  DateAndPriceRangeIcon,
  RulerIcon,
  ShortPositionIcon,
  SmileIcon,
  TextIcon,
  TrashIcon,
  TrendLineIcon,
  // Distinct glyphs for the trend-line menu tools that shared one generic
  // icon (Phase 4 issue 3).
  ParallelChannelIcon,
  RegressionTrendIcon,
  FlatTopBottomIcon,
  DisjointChannelIcon,
  PitchforkIcon,
  SchiffPitchforkIcon,
  ModifiedSchiffPitchforkIcon,
  InsidePitchforkIcon,
  InfoLineIcon,
  TrendAngleIcon,
  HorizontalRayIcon,
  HorizontalLineIcon,
  VerticalLineIcon,
  RayIcon,
  ExtendedLineIcon,
  TriangleIcon,
  ZoomInIcon,
  HighlighterIcon,
  ArrowMarkerIcon,
  ArrowMarkUpIcon,
  ArrowMarkDownIcon,
  RotatedRectangleIcon,
  PathIcon,
  CircleIcon,
  PolylineIcon,
  ArcIcon,
  CurveIcon,
  DoubleCurveIcon,
  NoteIcon,
  PriceNoteIcon,
  PinIcon,
  TableIcon,
  CalloutIcon,
  CommentIcon,
  PriceLabelIcon,
  SignpostIcon,
  FlagMarkIcon,
  ImageIcon,
} from "./icons.tsx";
import { FavoriteButton, MenuDivider, MenuItem, MenuTitle, Popover, Switch } from "./ui.tsx";
import { notAvailable } from "./notAvailable.ts";

const IconsPicker = lazy(() => import("./IconsPicker.tsx").then((m) => ({ default: m.IconsPicker })));

type Icon = ComponentType<{ className?: string; strokeWidth?: number }>;

interface ToolMeta {
  tool: DrawingTool;
  icon: Icon;
  label: string;
  /** The toolbar tooltip when it differs from the menu label (TradingView: "Trendline"). */
  tip?: string;
  shortcut?: string;
}

interface ToolGroup {
  id: string;
  /** TradingView's name for the group (its tooltip). */
  label: string;
  sections: { title: string; tools: ToolMeta[] }[];
}

/**
 * TradingView's drawing groups, limited to the tools this chart implements.
 * Section titles and shortcuts are TradingView's.
 */
const GROUPS: ToolGroup[] = [
  {
    id: "cursors",
    label: "Cursors",
    // Cursor tools are cursor modes, not drawing tools: see CURSOR_TOOLS.
    sections: [{ title: "", tools: [{ tool: "eraser", icon: EraserIcon, label: "Eraser" }] }],
  },
  {
    id: "trend",
    label: "Trend line tools",
    sections: [
      // TradingView's order, shortcuts included.
      {
        title: "Lines",
        tools: [
          { tool: "trendline", icon: TrendLineIcon, label: "Trendline", tip: "Trendline", shortcut: shortcutFor("Alt + T") },
          { tool: "ray", icon: RayIcon, label: "Ray" },
          { tool: "infoline", icon: InfoLineIcon, label: "Info line" },
          { tool: "extended", icon: ExtendedLineIcon, label: "Extended line" },
          { tool: "trendangle", icon: TrendAngleIcon, label: "Trend angle" },
          { tool: "horizontal", icon: HorizontalLineIcon, label: "Horizontal line", shortcut: shortcutFor("Alt + H") },
          { tool: "horzray", icon: HorizontalRayIcon, label: "Horizontal ray", shortcut: shortcutFor("Alt + J") },
          { tool: "vertical", icon: VerticalLineIcon, label: "Vertical line", shortcut: shortcutFor("Alt + V") },
          { tool: "crossline", icon: CrosslineIcon, label: "Crossline", shortcut: shortcutFor("Alt + C") },
        ],
      },
      {
        title: "Channels",
        tools: [
          { tool: "channel", icon: ParallelChannelIcon, label: "Parallel channel" },
          { tool: "regression", icon: RegressionTrendIcon, label: "Regression trend" },
          { tool: "flatbottom", icon: FlatTopBottomIcon, label: "Flat top/bottom" },
          { tool: "disjointchannel", icon: DisjointChannelIcon, label: "Disjoint channel" },
        ],
      },
      {
        title: "Pitchforks",
        tools: [
          { tool: "pitchfork", icon: PitchforkIcon, label: "Pitchfork" },
          { tool: "schiffpitchfork", icon: SchiffPitchforkIcon, label: "Schiff pitchfork" },
          { tool: "modschiffpitchfork", icon: ModifiedSchiffPitchforkIcon, label: "Modified Schiff pitchfork" },
          { tool: "insidepitchfork", icon: InsidePitchforkIcon, label: "Inside pitchfork" },
        ],
      },
    ],
  },
  {
    id: "fib",
    label: "Gann and Fibonacci tools",
    sections: [
      {
        title: "Fibonacci",
        tools: [
          { tool: "fibonacci", icon: FibIcon, label: "Fib retracement", shortcut: shortcutFor("Alt + F") },
          { tool: "fibextension3", icon: FibExtensionIcon, label: "Trend-based fib extension" },
          { tool: "fibchannel", icon: FibChannelIcon, label: "Fib channel" },
          { tool: "fibtimezone", icon: FibTimeZoneIcon, label: "Fib time zone" },
          { tool: "fibspeedfan", icon: FibSpeedFanIcon, label: "Fib speed resistance fan" },
          { tool: "fibtime", icon: FibTimeIcon, label: "Trend-based fib time" },
          { tool: "fibcircles", icon: FibCirclesIcon, label: "Fib circles" },
          { tool: "fibspiral", icon: FibSpiralIcon, label: "Fib spiral" },
          { tool: "fibarcs", icon: FibArcsIcon, label: "Fib speed resistance arcs" },
          { tool: "fibwedge", icon: FibWedgeIcon, label: "Fib wedge" },
          { tool: "pitchfan", icon: PitchfanIcon, label: "Pitchfan" },
        ],
      },
      {
        title: "Gann",
        tools: [
          { tool: "gannbox", icon: GannBoxIcon, label: "Gann box" },
          { tool: "gannfixed", icon: GannSquareFixedIcon, label: "Gann square fixed" },
          { tool: "gannsquare", icon: GannSquareIcon, label: "Gann square" },
          { tool: "gannfan", icon: GannFanIcon, label: "Gann fan" },
        ],
      },
    ],
  },
  {
    id: "patterns",
    label: "Patterns",
    // TradingView opens this group on its XABCD pattern.
    sections: [
      {
        title: "Chart patterns",
        tools: [
          { tool: "xabcd", icon: PatternIcon, label: "XABCD pattern" },
          { tool: "cypher", icon: CypherPatternIcon, label: "Cypher pattern" },
          { tool: "headshoulders", icon: HeadAndShouldersIcon, label: "Head and shoulders" },
          { tool: "abcd", icon: ABCDPatternIcon, label: "ABCD pattern" },
          { tool: "trianglepattern", icon: TrianglePatternIcon, label: "Triangle pattern" },
          { tool: "threedrives", icon: ThreeDrivesIcon, label: "Three drives pattern" },
        ],
      },
      {
        title: "Elliott waves",
        tools: [
          { tool: "elliottimpulse", icon: ElliottImpulseIcon, label: "Elliott impulse wave (1·2·3·4·5)" },
          { tool: "elliottcorrection", icon: ElliottCorrectionIcon, label: "Elliott correction wave (A·B·C)" },
          { tool: "elliotttriangle", icon: ElliottTriangleIcon, label: "Elliott triangle wave (A·B·C·D·E)" },
          { tool: "elliottdouble", icon: ElliottDoubleComboIcon, label: "Elliott double combo wave (W·X·Y)" },
          { tool: "elliotttriple", icon: ElliottTripleComboIcon, label: "Elliott triple combo wave (W·X·Y·X·Z)" },
        ],
      },
      {
        title: "Cycles",
        tools: [
          { tool: "cycliclines", icon: CyclicLinesIcon, label: "Cyclic lines" },
          { tool: "timecycles", icon: TimeCyclesIcon, label: "Time cycles" },
          { tool: "sineline", icon: SineLineIcon, label: "Sine line" },
        ],
      },
    ],
  },
  {
    id: "forecast",
    label: "Forecasting and measurement tools",
    sections: [
      {
        title: "Forecasting",
        tools: [
          { tool: "long-position", icon: LongPositionIcon, label: "Long position" },
          { tool: "short-position", icon: ShortPositionIcon, label: "Short position" },
          { tool: "forecast", icon: PositionForecastIcon, label: "Position forecast" },
          { tool: "barspattern", icon: BarsPatternIcon, label: "Bars pattern" },
          { tool: "ghostfeed", icon: GhostFeedIcon, label: "Ghost feed" },
          { tool: "sector", icon: SectorIcon, label: "Sector" },
        ],
      },
      {
        title: "Volume-based",
        tools: [
          { tool: "anchoredvwap", icon: AnchoredVWAPIcon, label: "Anchored VWAP" },
          { tool: "frvp", icon: FixedRangeVolumeProfileIcon, label: "Fixed range volume profile" },
          { tool: "avp", icon: AnchoredVolumeProfileIcon, label: "Anchored volume profile" },
        ],
      },
      {
        title: "Measurers",
        tools: [
          { tool: "pricerange", icon: PriceRangeIcon, label: "Price range" },
          { tool: "daterange", icon: DateRangeIcon, label: "Date range" },
          { tool: "datepricerange", icon: DateAndPriceRangeIcon, label: "Date and price range" },
        ],
      },
    ],
  },
  {
    id: "shapes",
    label: "Geometric shapes",
    sections: [
      // TradingView opens this group on its Brush.
      {
        title: "Brushes",
        tools: [
          { tool: "brush", icon: BrushIcon, label: "Brush" },
          { tool: "highlighter", icon: HighlighterIcon, label: "Highlighter" },
        ],
      },
      {
        title: "Arrows",
        tools: [
          { tool: "arrowmarker", icon: ArrowMarkerIcon, label: "Arrow marker" },
          { tool: "arrow", icon: ArrowIcon, label: "Arrow" },
          { tool: "arrowup", icon: ArrowMarkUpIcon, label: "Arrow mark up" },
          { tool: "arrowdown", icon: ArrowMarkDownIcon, label: "Arrow mark down" },
        ],
      },
      {
        title: "Shapes",
        tools: [
          { tool: "rectangle", icon: RectangleIcon, label: "Rectangle", shortcut: shortcutFor("Alt + Shift + R") },
          { tool: "rotatedrect", icon: RotatedRectangleIcon, label: "Rotated rectangle" },
          { tool: "path", icon: PathIcon, label: "Path" },
          { tool: "circle", icon: CircleIcon, label: "Circle" },
          { tool: "ellipse", icon: EllipseIcon, label: "Ellipse" },
          { tool: "polyline", icon: PolylineIcon, label: "Polyline" },
          { tool: "triangle", icon: TriangleIcon, label: "Triangle" },
          { tool: "arc", icon: ArcIcon, label: "Arc" },
          { tool: "curve", icon: CurveIcon, label: "Curve" },
          { tool: "doublecurve", icon: DoubleCurveIcon, label: "Double curve" },
        ],
      },
    ],
  },
  {
    id: "text",
    label: "Annotation tools",
    sections: [
      {
        title: "Text and notes",
        tools: [
          { tool: "text", icon: TextIcon, label: "Text" },
          { tool: "textnote", icon: NoteIcon, label: "Note" },
          { tool: "pricenote", icon: PriceNoteIcon, label: "Price note" },
          { tool: "pin", icon: PinIcon, label: "Pin" },
          { tool: "table", icon: TableIcon, label: "Table" },
          { tool: "callout", icon: CalloutIcon, label: "Callout" },
          { tool: "comment", icon: CommentIcon, label: "Comment" },
          { tool: "pricelabel", icon: PriceLabelIcon, label: "Price label" },
          { tool: "signpost", icon: SignpostIcon, label: "Signpost" },
          { tool: "flagmark", icon: FlagMarkIcon, label: "Flag mark" },
        ],
      },
      { title: "Content", tools: [{ tool: "image", icon: ImageIcon, label: "Image" }] },
    ],
  },
];

const allTools = (g: ToolGroup) => g.sections.flatMap((s) => s.tools);


const LockOpenIcon: Icon = (p) => <LockIcon open {...p} />;
const EyeOffIcon: Icon = (p) => <EyeIcon off {...p} />;

export interface LeftToolbarProps {
  drawingTool: DrawingTool;
  onDrawingTool: (t: DrawingTool) => void;
  cursorMode: CursorMode;
  onCursorMode: (mode: CursorMode) => void;
  favorites: string[];
  onToggleFavorite: (id: string) => void;
  magnetMode: MagnetMode;
  onMagnetMode: (m: MagnetMode) => void;
  stayInDrawingMode: boolean;
  onToggleStayInDrawingMode: () => void;
  drawings: DrawingLine[];
  onUpdateDrawing: (d: DrawingLine) => void;
  onClearDrawings: (includeLocked?: boolean) => void;
  indicatorCount: number;
  onClearIndicators: () => void;
  positionsShown: boolean;
  onTogglePositions: () => void;
  onZoomIn: () => void;
}

// TradingView's cursor group: Cross, Dot, Arrow, Demonstration, Magic, then Eraser.
const CURSOR_TOOLS: { mode: CursorMode; icon: ToolMeta["icon"]; label: string }[] = [
  { mode: "cross", icon: CrossIcon, label: "Cross" },
  { mode: "dot", icon: DotIcon, label: "Dot" },
  { mode: "arrow", icon: ArrowCursorIcon, label: "Arrow" },
  { mode: "demonstration", icon: DemonstrationIcon, label: "Demonstration" },
];

const PICKER_TOOLS: ToolMeta[] = [
  { tool: "emoji", label: "Emoji", icon: SmileIcon },
  // The "Icon" tool places the currently selected FontAwesome icon marker
  // on the chart (icontools.ts) — named for what it inserts, not the
  // vague "Icon".
  { tool: "icon", label: "Icon marker", icon: SmileIcon },
];
const MEASURE_TOOL: ToolMeta = { tool: "measure", label: "Measure", icon: RulerIcon };
const FAVORITE_TOOLS = new Map<string, ToolMeta & { mode?: CursorMode }>([
  ...GROUPS.flatMap(allTools).map((tool) => [tool.tool, tool] as const),
  ...CURSOR_TOOLS.map((cursor) => [`cursor:${cursor.mode}`, { ...cursor, tool: "none" as const }] as const),
  ...[...PICKER_TOOLS, MEASURE_TOOL].map((tool) => [tool.tool, tool] as const),
]);

function FavoriteToolRow({ id, label, icon: IconComponent, hint, selected, onPick, favorites, onToggleFavorite }: {
  id: string;
  label: string;
  icon: Icon;
  hint?: string;
  selected: boolean;
  onPick: () => void;
} & Pick<LeftToolbarProps, "favorites" | "onToggleFavorite">) {
  return (
    <div className="flex items-center pr-1">
      <div className="min-w-0 flex-1">
        <MenuItem icon={<IconComponent className="h-[26px] w-[26px]" />} hint={hint} selected={selected} onClick={onPick}>
          {label}
        </MenuItem>
      </div>
      <FavoriteButton label={label} favorite={favorites.includes(id)} onToggle={() => onToggleFavorite(id)} />
    </div>
  );
}

const FAVORITE_POSITION_KEY = "opencharts_starred_toolbar_offset";
const DOUBLE_PRESS_MS = 550;
const REORDER_DRAG_PX = 5;
type ToolbarOffset = { x: number; y: number };
type ToolbarGesture =
  | { kind: "move"; pointer: number; startX: number; startY: number; base: ToolbarOffset }
  | { kind: "reorder"; pointer: number; id: string; target: string; startX: number; slots: { id:string; center:number }[]; step:number; dragging:boolean };

export function FavoriteDrawingToolbar({ favorites, drawingTool, onDrawingTool, cursorMode, onCursorMode, onMoveFavorite }: Pick<
  LeftToolbarProps, "favorites" | "drawingTool" | "onDrawingTool" | "cursorMode" | "onCursorMode"
> & { onMoveFavorite: (item: string, target: string) => void }) {
  const toolbar = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState<ToolbarOffset>(() => {
    const saved = safeStorage.getJSON<ToolbarOffset>(FAVORITE_POSITION_KEY, { x: 0, y: 0 });
    return Number.isFinite(saved?.x) && Number.isFinite(saved?.y) ? saved : { x: 0, y: 0 };
  });
  const offsetRef = useRef(offset);
  const gesture = useRef<ToolbarGesture | null>(null);
  const lastPress = useRef<{ id: string; at: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const [moving, setMoving] = useState(false);
  const [reorder, setReorder] = useState<{ id: string; target: string; dx:number; step:number } | null>(null);
  const tools = favorites.flatMap((id) => {
    const tool = FAVORITE_TOOLS.get(id);
    return tool ? [{ ...tool, id }] : [];
  });

  const moveToolbar = useCallback((next: ToolbarOffset) => {
    const el = toolbar.current;
    const bounds = el?.parentElement?.parentElement;
    if (!el || !bounds) return;
    const rect = el.getBoundingClientRect(), area = bounds.getBoundingClientRect();
    // Read the transform actually painted by the browser: a pending React
    // render may not yet reflect offsetRef during a fast pointer move.
    const transform = getComputedStyle(el).transform;
    const matrix = transform !== "none" && typeof DOMMatrixReadOnly !== "undefined" ? new DOMMatrixReadOnly(transform) : null;
    const baseX = rect.left - (matrix?.m41 ?? offsetRef.current.x);
    const baseY = rect.top - (matrix?.m42 ?? offsetRef.current.y);
    const left = Math.max(0, area.left) + 4, top = Math.max(0, area.top) + 4;
    const right = Math.min(window.innerWidth, area.right) - 4, bottom = Math.min(window.innerHeight, area.bottom) - 4;
    const clamped = {
      x: Math.max(left - baseX, Math.min(Math.max(left - baseX, right - baseX - rect.width), next.x)),
      y: Math.max(top - baseY, Math.min(Math.max(top - baseY, bottom - baseY - rect.height), next.y)),
    };
    if (clamped.x === offsetRef.current.x && clamped.y === offsetRef.current.y) return;
    offsetRef.current = clamped;
    setOffset(clamped);
  }, []);
  useLayoutEffect(() => {
    const el = toolbar.current;
    if (!el) return;
    const keepInView = () => moveToolbar(offsetRef.current);
    keepInView();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(keepInView);
    observer?.observe(el);
    if (el.parentElement?.parentElement) observer?.observe(el.parentElement.parentElement);
    window.addEventListener("resize", keepInView);
    return () => { observer?.disconnect(); window.removeEventListener("resize", keepInView); };
  }, [moveToolbar, tools.length]);

  const start = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || gesture.current) return;
    suppressClick.current = false;
    const button = (e.target as Element).closest<HTMLElement>("[data-starred-tool]");
    const id = button?.dataset.starredTool;
    if (id && button) {
      const prev = lastPress.current, now = e.timeStamp;
      const doublePress = !!prev && prev.id === id && now - prev.at <= DOUBLE_PRESS_MS &&
        Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= 18;
      lastPress.current = doublePress ? null : { id, at: now, x: e.clientX, y: e.clientY };
      const slots = Array.from(toolbar.current!.querySelectorAll<HTMLElement>("[data-starred-tool]")).map(el=>{
        const rect=el.getBoundingClientRect();
        return {id:el.dataset.starredTool!,center:rect.left+rect.width/2};
      });
      const step=slots.length>1 ? slots[1]!.center-slots[0]!.center : button.getBoundingClientRect().width;
      gesture.current = {kind:"reorder",pointer:e.pointerId,id,target:id,startX:e.clientX,slots,step,dragging:doublePress};
      // Capture the actual button, not its parent: a normal click must
      // still reach its own handler and select the tool immediately.
      try { button.setPointerCapture(e.pointerId); } catch { /* pointer no longer active */ }
      if(doublePress){
        suppressClick.current=true;
        setReorder({id,target:id,dx:0,step});
        e.preventDefault();
      }
      e.stopPropagation();
      return;
    }
    lastPress.current = null;
    gesture.current = {kind:"move",pointer:e.pointerId,startX:e.clientX,startY:e.clientY,base:offsetRef.current};
    setMoving(true);
    suppressClick.current=true;
    e.preventDefault();e.stopPropagation();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointer no longer active */ }
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g=gesture.current;
    if(!g||g.pointer!==e.pointerId)return;
    if(g.kind==="move"){
      moveToolbar({x:g.base.x+e.clientX-g.startX,y:g.base.y+e.clientY-g.startY});
      return;
    }
    if(!g.dragging){
      if(Math.abs(e.clientX-g.startX)<REORDER_DRAG_PX)return;
      g.dragging=true;
      lastPress.current=null;
      suppressClick.current=true;
    }
    e.preventDefault();e.stopPropagation();
    const origin=g.slots.find(slot=>slot.id===g.id);
    if(!origin||!g.slots.length)return;
    const center=Math.max(g.slots[0]!.center,Math.min(g.slots[g.slots.length-1]!.center,origin.center+e.clientX-g.startX));
    const target=g.slots.reduce((best,slot)=>Math.abs(slot.center-center)<Math.abs(best.center-center)?slot:best);
    g.target=target.id;
    setReorder({id:g.id,target:g.target,dx:center-origin.center,step:g.step});
  };
  const finish = (e: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const g=gesture.current;
    if(!g||g.pointer!==e.pointerId)return;
    if(!cancelled)move(e);
    gesture.current=null;
    if(g.kind==="move"){
      if(cancelled)moveToolbar(g.base);
      safeStorage.setJSON(FAVORITE_POSITION_KEY,offsetRef.current);
      setMoving(false);
    }else{
      if(g.dragging||cancelled){
        suppressClick.current=true;
        lastPress.current=null;
        if(!cancelled&&g.id!==g.target)onMoveFavorite(g.id,g.target);
      }
      setReorder(null);
    }
    // Pointer capture automatically releases on pointerup/cancel.
    // Clearing our gesture first also makes lostpointercapture harmless.
  };

  if (!tools.length) return null;
  return (
    <div className="pointer-events-none absolute inset-x-3 top-24 z-20 flex justify-center">
      <div
        ref={toolbar}
        role="toolbar"
        aria-label="Starred drawing tools"
        style={{ transform: `translate(${offset.x}px,${offset.y}px)` }}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={e => finish(e)}
        onDragStart={e => e.preventDefault()}
        onPointerCancel={e => finish(e, true)}
        onLostPointerCapture={e => finish(e, true)}
        className={cn("nexus-starred-drawings pointer-events-auto flex max-w-full items-center gap-1 rounded-lg border p-1 text-foreground", moving && "nexus-starred-moving")}
      >
        <span title="Drag toolbar to move" className="nexus-starred-grip grid h-9 w-6 shrink-0 cursor-grab touch-none place-items-center rounded text-muted-foreground active:cursor-grabbing">
          <GripVertical aria-hidden="true" className="h-4 w-4" />
        </span>
        <div className="no-scrollbar flex min-w-0 items-center gap-0.5 overflow-x-auto">
          {tools.map(({ id, tool, mode, label, icon: ToolIcon }) => {
            const active = mode ? drawingTool === "none" && cursorMode === mode : drawingTool === tool;
            const pick = () => mode ? onCursorMode(mode) : onDrawingTool(tool === "measure" && active ? "none" : tool);
            const index=tools.findIndex(t=>t.id===id);
            const from=reorder?tools.findIndex(t=>t.id===reorder.id):-1;
            const to=reorder?tools.findIndex(t=>t.id===reorder.target):-1;
            const dx=!reorder?0:reorder.id===id?reorder.dx:
              from<to&&index>from&&index<=to?-reorder.step:
              from>to&&index>=to&&index<from?reorder.step:0;
            return (
              <button
                key={id}
                type="button"
                data-starred-tool={id}
                data-reordering={reorder?.id === id || undefined}
                data-reorder-target={reorder?.target === id && reorder.id !== id || undefined}
                style={reorder ? {transform:`translateX(${dx}px)`,transition:reorder.id===id?"none":"transform 120ms cubic-bezier(.2,.8,.2,1)",zIndex:reorder.id===id?2:undefined,position:"relative"} : undefined}
                aria-label={label}
                title={`${label} · Drag horizontally or double-press and hold to reorder`}
                aria-pressed={active}
                onKeyDown={e=>{if(e.key==="Enter"||e.key===" ")suppressClick.current=false;}}
                onClick={() => {
                  if (suppressClick.current) { suppressClick.current = false; return; }
                  suppressClick.current = false;
                  pick();
                }}
                className="nexus-starred-tool grid h-9 w-9 shrink-0 touch-none select-none place-items-center rounded-md"
              >
                <ToolIcon className="h-[28px] w-[28px]" />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** TradingView's left drawing toolbar: 52px wide, 52x38 cells, flyouts on the chevrons. */
export function LeftToolbar(p: LeftToolbarProps) {
  const [open, setOpen] = useState<string | null>(null);
  // The main button of a group re-arms the last tool used from it.
  const [lastUsed, setLastUsed] = useState<Record<string, DrawingTool>>({});
  const favoriteProps = { favorites: p.favorites, onToggleFavorite: p.onToggleFavorite };
  // Cursor menu's "Values tooltip on long press" toggle (Settings → Canvas stores it too).
  const chartPrefs = useChartPreferences();

  const pick = (group: string, tool: DrawingTool) => {
    setLastUsed((m) => ({ ...m, [group]: tool }));
    p.onDrawingTool(tool);
    setOpen(null);
  };

  const allLocked = p.drawings.length > 0 && p.drawings.every((d) => d.locked);
  const allHidden = p.drawings.length > 0 && p.drawings.every((d) => d.hidden);
  const setAll = (patch: Partial<DrawingLine>) => {
    for (const d of p.drawings) p.onUpdateDrawing({ ...d, ...patch });
  };
  const nDrawings = p.drawings.length;
  const [includeLocked, setIncludeLocked] = useState(false);
  const removableCount = includeLocked ? nDrawings : p.drawings.filter(d => !d.locked).length;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

  return (
    // The flyout menus are position:fixed (see Popover), so they escape
    // this container: vertical overflow may scroll without clipping them.
    <div role="toolbar" aria-label="Drawing tools" aria-orientation="vertical" className="flex h-full w-[52px] flex-col items-center overflow-y-auto no-scrollbar py-1.5">
      {GROUPS.flatMap((g) => {
        if (g.id === "cursors") {
          const cursor = CURSOR_TOOLS.find((c) => c.mode === p.cursorMode) ?? CURSOR_TOOLS[0]!;
          const erasing = p.drawingTool === "eraser";
          return [
            <ToolCell
              key={g.id}
              title={erasing ? "Eraser" : cursor.label}
              icon={erasing ? EraserIcon : cursor.icon}
              active={p.drawingTool === "none" || erasing}
              onClick={() => (erasing ? undefined : p.onCursorMode(cursor.mode))}
              onChevron={() => setOpen(open === g.id ? null : g.id)}
              chevronLabel={g.label}
              menuOpen={open === g.id}
            >
              {CURSOR_TOOLS.map((c) => (
                <FavoriteToolRow
                  key={c.mode}
                  id={`cursor:${c.mode}`}
                  label={c.label}
                  icon={c.icon}
                  selected={!erasing && p.cursorMode === c.mode}
                  onPick={() => {
                    p.onCursorMode(c.mode);
                    setOpen(null);
                  }}
                  {...favoriteProps}
                />
              ))}
              {/* Magic has no cursor mode in this app yet; it explains that rather than switching. */}
              <div className="flex items-center pr-1">
                <div className="min-w-0 flex-1">
                  <MenuItem icon={<WandSparkles className="h-[26px] w-[26px]" />} selected={false} onClick={() => notAvailable("Magic cursor")}>
                    Magic
                  </MenuItem>
                </div>
              </div>
              <MenuDivider />
              <FavoriteToolRow
                id="eraser"
                label="Eraser"
                icon={EraserIcon}
                selected={erasing}
                onPick={() => pick(g.id, "eraser")}
                {...favoriteProps}
              />
              <MenuDivider />
              <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-[13px]">
                <span>Values tooltip on long press</span>
                <Switch
                  checked={chartPrefs.showLongPressValuesTooltip}
                  onChange={(v) => updateChartPreferences({ showLongPressValuesTooltip: v })}
                />
              </div>
            </ToolCell>,
          ];
        }
        const tools = allTools(g);
        const activeHere = tools.find((t) => t.tool === p.drawingTool);
        const shown = activeHere ?? tools.find((t) => t.tool === lastUsed[g.id]) ?? tools[0]!;
        const isActive = Boolean(activeHere);
        const cell = (
          <ToolCell
            key={g.id}
            title={shown.tip ?? shown.label}
            icon={shown.icon}
            active={isActive}
            onClick={() => pick(g.id, shown.tool)}
            onChevron={() => setOpen(open === g.id ? null : g.id)}
            chevronLabel={g.label}
            menuOpen={open === g.id}
          >
            {g.sections.map((s, i) => (
              <div key={s.title || i}>
                {i > 0 && <MenuDivider />}
                {s.title && <MenuTitle>{s.title}</MenuTitle>}
                {s.tools.map((t) => (
                  <FavoriteToolRow
                    key={t.tool}
                    id={t.tool}
                    label={t.label}
                    icon={t.icon}
                    hint={t.shortcut}
                    selected={p.drawingTool === t.tool && t.tool !== "none"}
                    onPick={() => pick(g.id, t.tool)}
                    {...favoriteProps}
                  />
                ))}
              </div>
            ))}
          </ToolCell>
        );
        if (g.id !== "text") return [cell];
        // TradingView shows the Icons/Emoji group as the emoji icon button.
        const Shown: Icon = () => <SmileIcon className="h-[28px] w-[28px]" />;
        return [
          cell,
          <ToolCell
            key="icons"
            title="Icons"
            icon={Shown}
            active={open === "icons"}
            onClick={() => setOpen(open === "icons" ? null : "icons")}
            onChevron={() => setOpen(open === "icons" ? null : "icons")}
            chevronLabel="Icons"
            menuOpen={open === "icons"}
          >
            {PICKER_TOOLS.map((tool) => (
              <FavoriteToolRow
                key={tool.tool}
                id={tool.tool}
                label={tool.label}
                icon={tool.icon}
                selected={p.drawingTool === tool.tool}
                onPick={() => pick("icons", tool.tool)}
                {...favoriteProps}
              />
            ))}
            <MenuDivider />
            {open === "icons" && (
              <Suspense fallback={null}>
                <IconsPicker
                  onPick={(kind) => {
                    p.onDrawingTool(kind);
                    setOpen(null);
                  }}
                />
              </Suspense>
            )}
          </ToolCell>,
        ];
      })}

      <Divider />

      <ToolCell
        // TradingView's tooltip: "Measure" with the hotkey "⇧ + Click on the chart".
        title="Measure (⇧ + Click on the chart)"
        icon={RulerIcon}
        active={p.drawingTool === "measure"}
        onClick={() => p.onDrawingTool(p.drawingTool === "measure" ? "none" : "measure")}
        onChevron={() => setOpen(open === "measure" ? null : "measure")}
        chevronLabel="Measure options"
        menuOpen={open === "measure"}
      >
        <FavoriteToolRow
          id="measure"
          label="Measure"
          icon={RulerIcon}
          selected={p.drawingTool === "measure"}
          onPick={() => pick("measure", p.drawingTool === "measure" ? "none" : "measure")}
          {...favoriteProps}
        />
      </ToolCell>
      <ToolCell title="Zoom in" icon={ZoomInIcon} onClick={p.onZoomIn} />

      <Divider />

      <ToolCell
        title="Magnet mode snaps drawings placed near price bars to the closest OHLC value"
        icon={MagnetIcon}
        active={p.magnetMode !== "none"}
        onClick={() => p.onMagnetMode(p.magnetMode === "none" ? "weak" : "none")}
        onChevron={() => setOpen(open === "magnet" ? null : "magnet")}
        chevronLabel="Magnets"
        menuOpen={open === "magnet"}
      >
        <MenuItem selected={p.magnetMode === "weak"} onClick={() => { p.onMagnetMode("weak"); setOpen(null); }}>
          Weak magnet
        </MenuItem>
        <MenuItem selected={p.magnetMode === "strong"} onClick={() => { p.onMagnetMode("strong"); setOpen(null); }}>
          Strong magnet
        </MenuItem>
      </ToolCell>
      <ToolCell
        title="Keep drawing"
        icon={KeepDrawingIcon}
        active={p.stayInDrawingMode}
        onClick={p.onToggleStayInDrawingMode}
      />
      <ToolCell
        title={allLocked ? "Unlock drawings and indicators" : "Lock drawings and indicators"}
        icon={allLocked ? LockIcon : LockOpenIcon}
        active={allLocked}
        onClick={() => setAll({ locked: !allLocked })}
      />
      <ToolCell
        title={allHidden ? "Show all drawings" : "Hide all drawings"}
        icon={allHidden ? EyeOffIcon : EyeIcon}
        active={allHidden || !p.positionsShown}
        onClick={() => setAll({ hidden: !allHidden })}
        onChevron={() => setOpen(open === "hide" ? null : "hide")}
        chevronLabel="Hide options"
        menuOpen={open === "hide"}
      >
        <MenuItem disabled={nDrawings === 0} onClick={() => { setAll({ hidden: !allHidden }); setOpen(null); }}>
          {allHidden ? "Show drawings" : "Hide drawings"}
        </MenuItem>
        <MenuItem onClick={() => { p.onTogglePositions(); setOpen(null); }}>
          {p.positionsShown ? "Hide positions and orders" : "Show positions and orders"}
        </MenuItem>
      </ToolCell>

      <Divider />

      <ToolCell
        title="Remove objects"
        icon={TrashIcon}
        onClick={() => setOpen(open === "remove" ? null : "remove")}
        onChevron={() => setOpen(open === "remove" ? null : "remove")}
        chevronLabel="Remove options"
        menuOpen={open === "remove"}
      >
        <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs">
          <input type="checkbox" checked={includeLocked} onChange={e => setIncludeLocked(e.target.checked)} />
          Include locked drawings
        </label>
        <MenuItem disabled={removableCount === 0} onClick={() => { p.onClearDrawings(includeLocked); setIncludeLocked(false); setOpen(null); }}>
          Remove {plural(removableCount, "drawing")}
        </MenuItem>
        <MenuItem disabled={p.indicatorCount === 0} onClick={() => { p.onClearIndicators(); setOpen(null); }}>
          Remove {plural(p.indicatorCount, "indicator")}
        </MenuItem>
        <MenuItem
          disabled={removableCount === 0 && p.indicatorCount === 0}
          onClick={() => {
            p.onClearDrawings(includeLocked);
            setIncludeLocked(false);
            p.onClearIndicators();
            setOpen(null);
          }}
        >
          Remove {plural(removableCount, "drawing")} & {plural(p.indicatorCount, "indicator")}
        </MenuItem>
      </ToolCell>
    </div>
  );
}

function Divider() {
  return <span aria-hidden="true" className="my-1.5 h-px w-[34px] shrink-0 bg-border" />;
}

function ToolCell({
  title,
  icon: Icon,
  active,
  disabled,
  onClick,
  onChevron,
  chevronLabel,
  menuOpen,
  children,
}: {
  title: string;
  icon: Icon;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  onChevron?: () => void;
  chevronLabel?: string;
  menuOpen?: boolean;
  children?: ReactNode;
}) {
  const cell = (
    <div className="group relative flex h-[38px] w-[52px] shrink-0 items-center justify-center">
      <button
        type="button"
        title={title}
        aria-label={title}
        aria-pressed={active}
        disabled={disabled}
        onClick={onClick}
        // The whole 52 × 38 cell is the button on TradingView.
        className="group/tool flex h-[38px] w-[52px] items-center justify-center text-foreground disabled:opacity-40"
      >
        <span
          className={cn(
            "flex h-[34px] w-[34px] items-center justify-center rounded transition-colors",
            // The armed tint lives in src/styles/app.css
            // (.nexus-drawing-dock [aria-pressed="true"] > span), which
            // outranks this utility — do not re-add an active class here.
            active ? "" : "group-hover/tool:bg-secondary",
          )}
        >
          <Icon className="h-[28px] w-[28px]" />
        </span>
      </button>
      {onChevron && (
        <button
          type="button"
          title={chevronLabel}
          aria-label={chevronLabel}
          aria-expanded={menuOpen}
          onClick={onChevron}
          className={cn(
            // 20px hit target: the old 11px chevron was near-unclickable.
            // It overlays the cell's right edge, so the 52px tool button
            // itself does not move.
            "absolute right-0 top-[2px] z-10 flex h-[34px] w-5 items-center justify-center rounded-sm text-muted-foreground transition-opacity",
            menuOpen ? "bg-secondary opacity-100" : "opacity-0 hover:bg-secondary group-hover:opacity-100 group-focus-within:opacity-100",
          )}
        >
          <svg viewBox="0 0 4 8" className="h-2 w-1" fill="currentColor" aria-hidden="true">
            <path d="M0 0l4 4-4 4z" />
          </svg>
        </button>
      )}
    </div>
  );
  if (!onChevron || !children) return cell;
  return (
    // The flyout anchors immediately right of its toolbar cell (side="right"),
    // like TradingView — the chart stays visible and unobstructed. The shell
    // is the Settings plate.
    <Popover open={!!menuOpen} onClose={onChevron} side="right" trigger={cell} className="min-w-[248px] border border-border">
      {children}
    </Popover>
  );
}
