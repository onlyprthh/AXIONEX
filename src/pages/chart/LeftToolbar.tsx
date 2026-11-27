import { GripVertical, WandSparkles } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { lazy, Suspense, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { useDragOffset } from "../../hooks/useDragOffset.ts";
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
  onClearDrawings: () => void;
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
  { tool: "icon", label: "Icon", icon: SmileIcon },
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

// Compact toolbar-specific glyphs: independently drawn from the supplied
// reference at a 28px grid. Flyout icons remain unchanged.
function StarredToolGlyph({ tool, fallback: Fallback }: { tool: DrawingTool; fallback: Icon }) {
  const dot = (x: number, y: number) => <circle cx={x} cy={y} r="2" fill="var(--nexus-surface, #191b1e)" />;
  let glyph: ReactNode;
  switch (tool) {
    case "trendline":
      glyph = <><path d="M4 24 24 4"/>{dot(4,24)}{dot(24,4)}</>; break;
    case "horizontal":
      glyph = <><path d="M3 14H25"/>{dot(14,14)}</>; break;
    case "horzray":
      glyph = <><path d="M4 14H25"/>{dot(4,14)}</>; break;
    case "fibonacci":
      glyph = <><path d="M3 3H25M3 10H25M3 18H25M3 25H25"/>{dot(25,10)}{dot(3,25)}</>; break;
    case "long-position":
    case "short-position":
      glyph = <><path d="M3 5H25M3 14H25M3 23H25"/>{dot(3,5)}{dot(3,23)}<text x="14" y={tool === "long-position" ? "12" : "21"} textAnchor="middle" fill="currentColor" stroke="none" fontSize="9" fontFamily="Arial,sans-serif">{tool === "long-position" ? "L" : "S"}</text></>; break;
    case "datepricerange":
      glyph = <><path d="M3 3H25V25H3ZM14 22V6m-3 3 3-3 3 3M6 14h16m-3-3 3 3-3 3"/>{dot(3,25)}{dot(25,3)}</>; break;
    case "daterange":
      glyph = <><path d="M3 4V24M25 4V24M3 14H25m-18-3-3 3 3 3m14-6 3 3-3 3"/>{dot(3,24)}{dot(25,4)}</>; break;
    case "pricerange":
      glyph = <><path d="M4 3H24M4 25H24M14 3V25m-3-18 3-3 3 3m-6 14 3 3 3-3"/>{dot(4,25)}{dot(24,3)}</>; break;
    case "frvp":
      glyph = <><path d="M3 2V25M25 3V25M3 6h8v3H3m0 2h13v3H3m0 2h8v3H3m0 2h5v2H3"/>{dot(25,4)}{dot(3,25)}</>; break;
    case "avp":
      glyph = <><path d="M25 2V26M25 6H14v3h11m0 2H8v3h17m0 2H13v3h12m0 2H18v3h7M3 14H8"/>{dot(3,14)}</>; break;
    case "rectangle":
      glyph = <><path d="M4 4H24V24H4Z"/>{dot(4,4)}{dot(24,4)}{dot(4,24)}{dot(24,24)}</>; break;
    case "polyline":
    case "path":
      glyph = <><path d="M4 24 10 10 24 4"/>{dot(4,24)}{dot(10,10)}{dot(24,4)}</>; break;
    default: return <Fallback className="h-7 w-7" />;
  }
  return <svg aria-hidden="true" viewBox="0 0 28 28" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">{glyph}</svg>;
}

export function FavoriteDrawingToolbar({ favorites, drawingTool, onDrawingTool, cursorMode, onCursorMode }: Pick<
  LeftToolbarProps, "favorites" | "drawingTool" | "onDrawingTool" | "cursorMode" | "onCursorMode"
>) {
  const drag = useDragOffset();
  const tools = favorites.flatMap((id) => {
    const tool = FAVORITE_TOOLS.get(id);
    return tool ? [{ ...tool, id }] : [];
  });
  if (!tools.length) return null;

  return (
    <div className="pointer-events-none absolute inset-x-3 top-24 z-20 flex justify-center">
      <div
        role="toolbar"
        aria-label="Starred drawing tools"
        style={drag.style}
        className="nexus-starred-drawings pointer-events-auto flex max-w-full items-center gap-1 rounded-lg border p-1.5 text-foreground"
      >
        <span title="Drag starred drawing tools" onPointerDown={drag.onPointerDown} className="grid h-9 w-6 shrink-0 cursor-grab touch-none place-items-center rounded text-muted-foreground active:cursor-grabbing">
          <GripVertical aria-hidden="true" className="h-4 w-4" />
        </span>
        <div className="no-scrollbar flex min-w-0 items-center gap-0.5 overflow-x-auto">
          {tools.map(({ id, tool, mode, label, icon: ToolIcon }) => {
            const active = mode ? drawingTool === "none" && cursorMode === mode : drawingTool === tool;
            return (
              <button
                key={id}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={active}
                onClick={() => mode ? onCursorMode(mode) : onDrawingTool(tool === "measure" && active ? "none" : tool)}
                className={cn("grid h-9 w-10 shrink-0 place-items-center rounded-md", active ? "bg-tv-active text-tv-active-foreground" : "hover:bg-secondary")}
              >
                <StarredToolGlyph tool={tool} fallback={ToolIcon} />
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
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

  return (
    <div className="flex h-full w-[52px] flex-col items-center overflow-visible py-1.5">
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
            title="Icon"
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
              <Suspense fallback={<div role="status" className="px-3 py-2 text-xs">Loading icons…</div>}>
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
        <MenuItem disabled={nDrawings === 0} onClick={() => { p.onClearDrawings(); setOpen(null); }}>
          Remove {plural(nDrawings, "drawing")}
        </MenuItem>
        <MenuItem disabled={p.indicatorCount === 0} onClick={() => { p.onClearIndicators(); setOpen(null); }}>
          Remove {plural(p.indicatorCount, "indicator")}
        </MenuItem>
        <MenuItem
          disabled={nDrawings === 0 && p.indicatorCount === 0}
          onClick={() => {
            p.onClearDrawings();
            p.onClearIndicators();
            setOpen(null);
          }}
        >
          Remove {plural(nDrawings, "drawing")} & {plural(p.indicatorCount, "indicator")}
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
        aria-pressed={active || undefined}
        disabled={disabled}
        onClick={onClick}
        // The whole 52 × 38 cell is the button on TradingView.
        className="group/tool flex h-[38px] w-[52px] items-center justify-center text-foreground disabled:opacity-40"
      >
        <span
          className={cn(
            "flex h-[34px] w-[34px] items-center justify-center rounded transition-colors",
            active ? "bg-secondary" : "group-hover/tool:bg-secondary",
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
            "absolute right-0 top-[2px] z-10 flex h-[34px] w-[11px] items-center justify-center rounded-sm text-muted-foreground transition-opacity",
            menuOpen ? "bg-secondary opacity-100" : "opacity-0 hover:bg-secondary group-hover:opacity-100",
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
