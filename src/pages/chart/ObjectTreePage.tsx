import { ChartCandlestick, Eye, EyeOff, FolderPlus, ListChecks, Lock, LockOpen, Spline, Trash2, ArrowUpDown } from "lucide-react";
import { useState } from "react";
import { INDICATOR_REGISTRY, type IndicatorType } from "../../lib/indicators.ts";
import { cn } from "../../lib/utils.ts";
import { compactVolume } from "../../lib/volume-format.ts";
import type { DrawingLine } from "../trading/constants.ts";
import type { CrosshairBar } from "../trading/ChartPanel.tsx";
import { formatAxisTime } from "../../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import { toWallClockSec } from "../../lib/chart-time.ts";
import { isDrawingVisibleOn } from "../../lib/chart-plugins/drawing-tools/visibility.ts";
import { notAvailable } from "./notAvailable.ts";
import { MenuDivider, MenuItem, Popover } from "./ui.tsx";
import { priceDigitsFor } from "../../lib/price-digits.ts";

/** TradingView's names for drawings in the Object tree. */
const DRAWING_NAMES: Record<string, string> = {
  trendline: "Trend line",
  horizontal: "Horizontal line",
  vertical: "Vertical line",
  channel: "Parallel channel",
  fibonacci: "Fib retracement",
  fibextension: "Trend-based fib extension",
  rectangle: "Rectangle",
  ellipse: "Ellipse",
  triangle: "Triangle",
  arrow: "Arrow",
  text: "Text",
  position: "Position",
  brush: "Brush",
  textnote: "Note",
  pricenote: "Price note",
  pin: "Pin",
  table: "Table",
  callout: "Callout",
  comment: "Comment",
  pricelabel: "Price label",
  signpost: "Signpost",
  flagmark: "Flag mark",
  image: "Image",
  icon: "Icon",
  emoji: "Emoji",
  highlighter: "Highlighter",
  arrowmarker: "Arrow marker",
  arrowup: "Arrow mark up",
  arrowdown: "Arrow mark down",
  rotatedrect: "Rotated rectangle",
  path: "Path",
  circle: "Circle",
  polyline: "Polyline",
  arc: "Arc",
  curve: "Curve",
  doublecurve: "Double curve",
  forecast: "Position forecast",
  barspattern: "Bars pattern",
  ghostfeed: "Ghost feed",
  sector: "Sector",
  anchoredvwap: "Anchored VWAP",
  frvp: "Fixed range volume profile",
  avp: "Anchored volume profile",
  pricerange: "Price range",
  daterange: "Date range",
  datepricerange: "Date and price range",
  cycliclines: "Cyclic lines",
  timecycles: "Time cycles",
  sineline: "Sine line",
  fibextension3: "Trend-based fib extension",
  fibchannel: "Fib channel",
  fibtimezone: "Fib time zone",
  fibspeedfan: "Fib speed resistance fan",
  fibtime: "Trend-based fib time",
  fibcircles: "Fib circles",
  fibspiral: "Fib spiral",
  fibarcs: "Fib speed resistance arcs",
  fibwedge: "Fib wedge",
  pitchfan: "Pitchfan",
  gannbox: "Gann box",
  gannfixed: "Gann square fixed",
  gannsquare: "Gann square",
  gannfan: "Gann fan",
  horzray: "Horizontal ray",
  crossline: "Crossline",
  trendangle: "Trend angle",
  flatbottom: "Flat top/bottom",
  disjointchannel: "Disjoint channel",
  regression: "Regression trend",
  pitchfork: "Pitchfork",
  schiffpitchfork: "Schiff pitchfork",
  modschiffpitchfork: "Modified Schiff pitchfork",
  insidepitchfork: "Inside pitchfork",
  xabcd: "XABCD pattern",
  cypher: "Cypher pattern",
  abcd: "ABCD pattern",
  headshoulders: "Head and shoulders",
  trianglepattern: "Triangle pattern",
  threedrives: "Three drives pattern",
  elliottimpulse: "Elliott impulse wave (12345)",
  elliottcorrection: "Elliott correction wave (ABC)",
  elliotttriangle: "Elliott triangle wave (ABCDE)",
  elliottdouble: "Elliott double combo wave (WXY)",
  elliotttriple: "Elliott triple combo wave (WXYXZ)",
};

/**
 * TradingView's "Object tree and data window" panel: a segmented control
 * switching between the tree of everything on the chart and the values under
 * the crosshair.
 */
export function ObjectTreePage(props: {
  symbol: string;
  intervalLabel: string;
  showVolume: boolean;
  /** Volume is a listed indicator (A-031): shown as "Vol · Ticks" with remove. */
  onRemoveVolume?: () => void;
  indicators: IndicatorType[];
  onRemoveIndicator: (t: IndicatorType) => void;
  /** Session breaks is a listed indicator: shown when it is on the chart. */
  showSessionBreaks?: boolean;
  onRemoveSessionBreaks?: () => void;
  drawings: DrawingLine[];
  onUpdateDrawing: (d: DrawingLine) => void;
  onRemoveDrawing: (id: string) => void;
  onSelectDrawing: (id: string) => void;
  bar: CrosshairBar | null;
  intraday: boolean;
  /**
   * True when the pane's interval is sub-daily. This is NOT the same as
   * `intraday`: a 2D bar shows a Time line (`intraday` true) but its
   * `bar.time` is raw UTC — the pane clock shifts only sub-daily bars — so
   * the Data window shifts daily+ bars into the chart zone itself.
   */
  subDaily: boolean;
  dayChange?: { change: number; changePct: number } | null;
}) {
  const [tab, setTab] = useState<"tree" | "data">("tree");
  return (
    <div className="flex h-full flex-col">
      <div className="px-4 pt-[10px]">
        <div className="flex h-[34px] rounded-[8px] bg-pill p-[3px] text-[14px] font-medium">
          {(["tree", "data"] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t}
              onClick={() => setTab(t)}
              className={cn(
                "flex-1 rounded-[6px]",
                tab === t ? "bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.1)]" : "text-[#464646] dark:text-muted-foreground",
              )}
            >
              {t === "tree" ? "Object tree" : "Data window"}
            </button>
          ))}
        </div>
      </div>
      <div key={tab} className="axionex-panel-page min-h-0 flex flex-1 flex-col overflow-hidden">{tab === "tree" ? <Tree {...props} /> : <DataWindow {...props} />}</div>
    </div>
  );
}

function Tree({
  symbol,
  intervalLabel,
  showVolume,
  onRemoveVolume,
  indicators,
  onRemoveIndicator,
  showSessionBreaks,
  onRemoveSessionBreaks,
  drawings,
  onUpdateDrawing,
  onRemoveDrawing,
  onSelectDrawing,
}: Parameters<typeof ObjectTreePage>[0]) {
  const colon = symbol.indexOf(":");
  const title = colon > 0 ? `${symbol.slice(colon + 1)} · ${symbol.slice(0, colon)}, ${intervalLabel}` : `${symbol}, ${intervalLabel}`;
  const [manageOpen, setManageOpen] = useState(false);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const allHidden = drawings.length > 0 && drawings.every((d) => d.hidden);
  const allLocked = drawings.length > 0 && drawings.every((d) => d.locked);
  const closeManage = () => {
    setManageOpen(false);
    setConfirmDeleteAll(false);
  };
  // Bulk actions, built only from the existing props (one update/remove
  // call per drawing). TradingView's exact Manage menu contents are
  // unverified — check live TV before adding anything beyond these.
  const setAllHidden = (hidden: boolean) => {
    for (const d of drawings) if (d.hidden !== hidden) onUpdateDrawing({ ...d, hidden });
    closeManage();
  };
  const setAllLocked = (locked: boolean) => {
    for (const d of drawings) if (d.locked !== locked) onUpdateDrawing({ ...d, locked });
    closeManage();
  };
  // A-032: "Delete all" removes only unlocked drawings — locked ones
  // survive (the store guard in useChartDrawings is the backstop) and
  // the confirm counts only what will actually be deleted.
  const deletable = drawings.filter((d) => !d.locked);
  const deleteAll = () => {
    for (const d of deletable) onRemoveDrawing(d.id);
    closeManage();
  };
  return (
    <>
      <div className="flex h-[44px] items-center border-b border-border px-3">
        <ToolIcon title="Create a group of drawings" onClick={() => notAvailable("Drawing groups")}>
          <FolderPlus className="h-[18px] w-[18px]" strokeWidth={1.25} />
        </ToolIcon>
        {/* No Clone button: duplicating a drawing needs an add path, and
            the tree only receives update/remove — updateDrawing ignores
            an unknown id, so a Clone button wired to it would silently
            do nothing. Removed rather than left as an error stub; clone
            needs an onAddDrawing prop plumbed from the parent. */}
        <ToolIcon title="Move to" onClick={() => notAvailable("Moving between panes")}>
          <ArrowUpDown className="h-[18px] w-[18px]" strokeWidth={1.25} />
        </ToolIcon>
        <div className="flex-1" />
        <Popover
          open={manageOpen}
          onClose={closeManage}
          align="right"
          className="w-[220px]"
          trigger={
            <ToolIcon title="Manage" onClick={() => setManageOpen((v) => !v)}>
              <ListChecks className="h-[18px] w-[18px]" strokeWidth={1.25} />
            </ToolIcon>
          }
        >
          <div role="menu" aria-label="Manage object tree items" className="py-1">
            <MenuItem disabled={drawings.length === 0} onClick={() => setAllHidden(!allHidden)}>
              {allHidden ? "Show all" : "Hide all"}
            </MenuItem>
            <MenuItem disabled={drawings.length === 0} onClick={() => setAllLocked(!allLocked)}>
              {allLocked ? "Unlock all" : "Lock all"}
            </MenuItem>
            <MenuDivider />
            {confirmDeleteAll ? (
              <>
                <MenuItem onClick={deleteAll}>Delete {deletable.length} drawing{deletable.length === 1 ? "" : "s"}?</MenuItem>
                <MenuItem onClick={() => setConfirmDeleteAll(false)}>Cancel</MenuItem>
              </>
            ) : (
              <MenuItem disabled={deletable.length === 0} onClick={() => setConfirmDeleteAll(true)}>
                Delete all
              </MenuItem>
            )}
          </div>
        </Popover>
      </div>
      <div className="tv-scroll min-h-0 flex-1 py-2">
        <Row icon={<ChartCandlestick className="h-[18px] w-[18px]" strokeWidth={1.25} />} label={title} bold />
        {showVolume && <Row icon={<Spline className="h-[18px] w-[18px]" strokeWidth={1.25} />} label="Vol · Ticks" onRemove={onRemoveVolume} />}
        {showSessionBreaks && onRemoveSessionBreaks && (
          <Row icon={<Spline className="h-[18px] w-[18px]" strokeWidth={1.25} />} label="Session breaks" onRemove={onRemoveSessionBreaks} />
        )}
        {indicators.map((t) => (
          <Row
            key={t}
            icon={<Spline className="h-[18px] w-[18px]" strokeWidth={1.25} />}
            label={INDICATOR_REGISTRY.find((i) => i.type === t)?.label ?? t}
            onRemove={() => onRemoveIndicator(t)}
          />
        ))}
        {drawings.map((d) => (
          <Row
            key={d.id}
            icon={<span className="h-[10px] w-[10px] rounded-full" style={{ background: d.color }} />}
            label={DRAWING_NAMES[d.type] ?? d.type}
            dim={d.hidden}
            // A-034 (live TV capture): a drawing whose Visibility
            // excludes the current interval is hidden on the chart, and
            // TradingView's Object tree flags it as "hidden on current
            // interval" — here as a small marker on the row.
            hiddenOnInterval={!isDrawingVisibleOn(d, intervalLabel)}
            onClick={() => onSelectDrawing(d.id)}
            hidden={d.hidden}
            onToggleHidden={() => onUpdateDrawing({ ...d, hidden: !d.hidden })}
            locked={d.locked}
            onToggleLock={() => onUpdateDrawing({ ...d, locked: !d.locked })}
            onRemove={() => onRemoveDrawing(d.id)}
          />
        ))}
      </div>
    </>
  );
}

function ToolIcon({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" title={title} onClick={onClick} className="flex h-[30px] w-[30px] items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground">
      {children}
    </button>
  );
}

function Row({
  icon,
  label,
  bold,
  dim,
  hiddenOnInterval,
  onClick,
  hidden,
  onToggleHidden,
  locked,
  onToggleLock,
  onRemove,
}: {
  icon: React.ReactNode;
  label: string;
  bold?: boolean;
  dim?: boolean;
  hiddenOnInterval?: boolean;
  onClick?: () => void;
  hidden?: boolean;
  onToggleHidden?: () => void;
  locked?: boolean;
  onToggleLock?: () => void;
  onRemove?: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={-1}
      onClick={onClick}
      className={cn("group flex h-[38px] cursor-default items-center gap-3 px-6 text-[14px] hover:bg-secondary", dim && "opacity-50")}
    >
      <span className="flex w-[18px] shrink-0 justify-center">{icon}</span>
      <span className={cn("min-w-0 flex-1 truncate", bold && "font-semibold")}>{label}</span>
      {hiddenOnInterval && <span className="shrink-0 text-xs text-muted-foreground">hidden on current interval</span>}
      <span className="hidden items-center gap-1 group-hover:flex">
        {onToggleLock && (
          <button type="button" title={locked ? "Unlock" : "Lock"} onClick={(e) => { e.stopPropagation(); onToggleLock(); }} className="flex h-6 w-6 items-center justify-center rounded hover:bg-muted">
            {locked ? <Lock className="h-4 w-4" strokeWidth={1.25} /> : <LockOpen className="h-4 w-4" strokeWidth={1.25} />}
          </button>
        )}
        {onToggleHidden && (
          <button type="button" title={hidden ? "Show" : "Hide"} onClick={(e) => { e.stopPropagation(); onToggleHidden(); }} className="flex h-6 w-6 items-center justify-center rounded hover:bg-muted">
            {hidden ? <EyeOff className="h-4 w-4" strokeWidth={1.25} /> : <Eye className="h-4 w-4" strokeWidth={1.25} />}
          </button>
        )}
        {onRemove && (
          <button
            type="button"
            title={locked ? "Unlock the drawing to remove it" : "Remove"}
            disabled={locked}
            onClick={(e) => { e.stopPropagation(); onRemove(); }}
            className="flex h-6 w-6 items-center justify-center rounded hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <Trash2 className="h-4 w-4" strokeWidth={1.25} />
          </button>
        )}
      </span>
    </div>
  );
}

function DataWindow({ symbol, intervalLabel, bar, intraday, subDaily, dayChange }: Parameters<typeof ObjectTreePage>[0]) {
  const colon = symbol.indexOf(":");
  const title = colon > 0 ? `${symbol.slice(colon + 1)} · ${intervalLabel} · ${symbol.slice(0, colon)}` : `${symbol} · ${intervalLabel}`;
  if (!bar) return <div className="p-4 text-[14px] text-muted-foreground">No data</div>;
  // One shared digit rule (`priceDigitsFor`): the symbol name gives the
  // decimals, so EURUSD shows 5 like the chart instead of the magnitude
  // heuristic's 3.
  const d = priceDigitsFor(symbol, bar.close);
  const up = bar.close >= bar.open;
  const tone = up ? "text-[var(--market-bull)]" : "text-[var(--market-bear)]";
  const f = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const vol = compactVolume;
  const ch = bar.prevClose != null ? bar.close - bar.prevClose : bar.close - bar.open;
  const chPct = bar.prevClose ? (ch / bar.prevClose) * 100 : 0;
  const signed = (v: number, digits = d) => `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}`;
  // Daily+ bars carry raw UTC in `bar.time` (the pane clock shifts only
  // sub-daily bars); their Date/Time lines must read in the chart zone —
  // a 2D bar opening 22:00 UTC is 03:30 the next day in Asia/Calcutta.
  // Intraday bars arrive already shifted and pass through untouched.
  const displayTime = toWallClockSec(bar.time, subDaily);
  const dateText = formatAxisTime(displayTime, false);
  const timeText = intraday ? formatAxisTime(displayTime, true).slice(dateText.length + 1) : null;
  return (
    <div className="tv-scroll min-h-0 flex-1 px-4 py-3 text-[14px]">
      <Line label="Date" value={dateText} />
      {timeText && <Line label="Time" value={timeText} />}
      <div className="mt-4 mb-2 pl-9 font-semibold">{title}</div>
      <Line label="Open" value={f(bar.open)} tone={tone} />
      <Line label="High" value={f(bar.high)} tone={tone} />
      <Line label="Low" value={f(bar.low)} tone={tone} />
      <Line label="Close" value={f(bar.close)} tone={tone} />
      <Line label="Change" value={`${signed(ch)} (${signed(chPct, 2)}%)`} tone={ch >= 0 ? "text-[var(--market-bull)]" : "text-[var(--market-bear)]"} />
      <Line label="Vol" value={vol(bar.volume)} tone={tone} />
      {dayChange && (
        <Line
          label="Last day change"
          value={`${signed(dayChange.change)} (${signed(dayChange.changePct, 2)}%)`}
          tone={dayChange.change >= 0 ? "text-[var(--market-bull)]" : "text-[var(--market-bear)]"}
        />
      )}
      <div className="mt-4 mb-2 pl-9 font-semibold">Vol</div>
      <Line label="Volume" value={vol(bar.volume)} tone={up ? "text-[var(--market-bull)]" : "text-[var(--market-volume-falling)]"} />
    </div>
  );
}

function Line({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex h-[26px] items-center justify-between">
      <span>{label}</span>
      <span className={cn("tabular-nums", tone)}>{value}</span>
    </div>
  );
}
