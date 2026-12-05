import { displayTicker } from "../../market/symbols.ts";
import {
  AlarmClockPlus,
  Activity,
  Ellipsis,
  ChartArea,
  ChartBarIncreasing,
  ChartLine,
  ChartNoAxesColumn,
  CalendarClock,
  Camera,
  Copy,
  Download,
  ExternalLink,
  Link2,
  ChartCandlestick,
  Plus,
  Puzzle,
  ChevronUp,
  ChartNoAxesCombined,
  CirclePlus,
  ChevronDown,
  Maximize,
  Redo2,
  Rewind,
  Search,
  Settings,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { SCROLL_FADE_MASK, useCanScrollRight } from "../../lib/use-scroll-fade.ts";
import { getAdapter, hasAdapter } from "../../adapter/registry.ts";
import { updateChartPreferences, useChartPreferences } from "../../hooks/useChartPreferences.ts";
import type { IndicatorType } from "../../lib/indicators.ts";
import { cn } from "../../lib/utils.ts";
import { TIMEFRAMES, type Timeframe, timeframeMs } from "../trading/constants.ts";
import { CustomIntervalDialog } from "./CustomIntervalDialog.tsx";
const SymbolComparison = lazy(() => import("./SymbolComparison.tsx").then((m) => ({ default: m.SymbolComparison })));
const ChartTemplatesMenu = lazy(() => import("../trading/ChartTemplatesMenu.tsx").then((m) => ({ default: m.ChartTemplatesMenu })));
import { FeedStatusStrip } from "../../components/FeedStatusStrip.tsx";
import { OwnerProfile } from "../../owner/OwnerProfile.tsx";
import { notAvailable } from "./notAvailable.ts";
import { intervalLong, intervalShort, useCustomIntervals, useFavorites } from "./shared.ts";
import { FavoriteButton, HeaderButton, MenuDivider, MenuItem, MenuTitle, Popover, ToolbarSeparator } from "./ui.tsx";

const INTERVAL_SECTIONS: { title: string; items: { label: string; tf?: Timeframe; unavailable?: string; custom?: boolean }[] }[] = [
  {
    // Ticks, seconds and ranges are listed (collapsed, as on TradingView) but
    // the engine only serves minute/hour/day/week/month bars, so picking one
    // explains that instead of switching to a broken interval.
    title: "Ticks",
    items: [
      { label: "1 tick", unavailable: "Tick charts" },
      { label: "10 ticks", unavailable: "Tick charts" },
      { label: "100 ticks", unavailable: "Tick charts" },
      { label: "1000 ticks", unavailable: "Tick charts" },
    ],
  },
  {
    title: "Seconds",
    items: [
      { label: "1 second", unavailable: "Second intervals" },
      { label: "5 seconds", unavailable: "Second intervals" },
      { label: "10 seconds", unavailable: "Second intervals" },
      { label: "15 seconds", unavailable: "Second intervals" },
      { label: "30 seconds", unavailable: "Second intervals" },
    ],
  },
  {
    title: "Minutes",
    items: [
      { label: "1 minute", tf: "1m" },
      { label: "2 minutes", tf: "2m" },
      { label: "3 minutes", tf: "3m" },
      { label: "5 minutes", tf: "5m" },
      { label: "10 minutes", tf: "10m" },
      { label: "15 minutes", tf: "15m" },
      { label: "30 minutes", tf: "30m" },
      { label: "45 minutes", tf: "45m" },
    ],
  },
  { title: "Hours", items: [{ label: "1 hour", tf: "1h" }, { label: "2 hours", tf: "2h" }, { label: "3 hours", tf: "3h" }, { label: "4 hours", tf: "4h" }] },
  {
    title: "Days",
    items: [
      { label: "1 day", tf: "1d" },
      { label: "1 week", tf: "1w" },
      { label: "1 month", tf: "1M" },
      { label: "3 months", tf: "3M" },
      { label: "6 months", tf: "6M" },
      { label: "12 months", tf: "12M" },
    ],
  },
  {
    title: "Ranges",
    items: [
      { label: "1 range", unavailable: "Range bars" },
      { label: "10 ranges", unavailable: "Range bars" },
      { label: "100 ranges", unavailable: "Range bars" },
    ],
  },
];

/** TradingView's chart-type menu, in its order and groups; only Candles is implemented. */
const CHART_TYPE_GROUPS: { label: string; Icon: typeof ChartCandlestick }[][] = [
  [
    { label: "Bars", Icon: ChartNoAxesColumn },
    { label: "Candles", Icon: ChartCandlestick },
    { label: "Hollow candles", Icon: ChartCandlestick },
    { label: "Volume candles", Icon: ChartCandlestick },
  ],
  [
    { label: "Line", Icon: ChartLine },
    { label: "Line with markers", Icon: ChartLine },
    { label: "Step line", Icon: ChartLine },
  ],
  [
    { label: "Area", Icon: ChartArea },
    { label: "HLC area", Icon: ChartArea },
    { label: "Baseline", Icon: Activity },
  ],
  [
    { label: "Columns", Icon: ChartNoAxesColumn },
    { label: "High-low", Icon: ChartNoAxesColumn },
  ],
  [
    { label: "Volume footprint", Icon: ChartBarIncreasing },
    { label: "Time price opportunity", Icon: ChartNoAxesColumn },
    { label: "Session volume profile", Icon: ChartBarIncreasing },
  ],
  [
    { label: "Heikin Ashi", Icon: ChartBarIncreasing },
    { label: "Renko", Icon: Square },
    { label: "Line break", Icon: ChartLine },
    { label: "Kagi", Icon: ChartLine },
    { label: "Point & figure", Icon: X },
    { label: "Range", Icon: ChartBarIncreasing },
  ],
];

const CHART_TYPES = CHART_TYPE_GROUPS.flat();

/** Chart types the clone renders natively (Step 1). Everything else in the
 * menu keeps the honest "not available" message — it is not faked. */
const IMPLEMENTED_CHART_TYPES = new Set([
  "Bars",
  "Candles",
  "Hollow candles",
  "Line",
  "Area",
  "Baseline",
  "Heikin Ashi",
]);

const PLUGIN_ITEMS: { id: string; label: string }[] = [
  { id: "crosshair", label: "Crosshair highlight" },
  { id: "session", label: "Session highlighting" },
  { id: "session-breaks", label: "Session breaks" },
  { id: "bands", label: "Bands" },
  { id: "tooltip", label: "OHLCV tooltip" },
  { id: "delta-tooltip", label: "Delta tooltip" },
];

import { PANE_LAYOUTS, type PaneLayoutId, type PaneSyncOptions } from "../../lib/chart-panes.ts";

/** Dispatched (e.g. from Super Search) to open the "Go to date" popover. */
export const GO_TO_DATE_EVENT = "tvclone:go-to-date";

export interface TopToolbarProps {
  hosted?: boolean;
  showProfile?: boolean;
  showFeedStatus?: boolean;
  symbol: string;
  timeframe: Timeframe;
  onTimeframe: (tf: Timeframe) => void;
  pinnedIntervals: Timeframe[];
  onTogglePinnedInterval: (tf: Timeframe) => void;
  /** Live last price for the header price block (the same value as the
      tab title, so the two can never disagree); absent while no quote
      is in, and then the block renders nothing. */
  lastPrice?: number;
  /** Day change in percent for the header price block. */
  changePct?: number;
  /** Price decimals for the header price block (pip digits). */
  digits?: number;
  onOpenSymbolSearch: () => void;
  onOpenIndicators: () => void;
  activeIndicators: IndicatorType[];
  onSetIndicators: (list: IndicatorType[]) => void;
  activePlugins: string[];
  onTogglePlugin: (id: string) => void;
  onSetPlugins: (ids: string[]) => void;
  onAddAlert: () => void;
  replayOn: boolean;
  onToggleReplay: () => void;
  onUndo: () => void;
  onRedo: () => void;
  /** Whether the drawing undo/redo stacks are non-empty — drives the
   * toolbar buttons' disabled state (dimmed, never hidden). */
  canUndo?: boolean;
  canRedo?: boolean;
  /** "Go to date": jump the chart to a date. Moved here from the removed
      bottom bar (owner order, 5 Dec 2026); absent when not provided. */
  onGoToDate?: (timeSec: number) => void;
  onOpenSettings: () => void;
  onFullscreen: () => void;
  overviewOn?: boolean;
  onToggleOverview?: () => void;
  paneLayout?: PaneLayoutId;
  onPaneLayout?: (layout:PaneLayoutId)=>void;
  paneSync?: PaneSyncOptions;
  onPaneSync?: (key:keyof PaneSyncOptions,value:boolean)=>void;
  /** Take a snapshot's menu: download or copy the chart image. */
  onSnapshot: (action: "download" | "copy") => void;
  /** Layout menu: download the charted bars as a CSV file. */
  onDownloadChartData: () => void;
  tradeOpen: boolean;
  onToggleTrade: () => void;
  /** Provider id serving the current symbol, for the feed-status lights. */
  feedCurrentSource?: string | null;
  /** Click a feed-status light → open Symbol Search filtered to it. */
  onFeedSourceClick?: (source: string) => void;
  /** Open Super Search (Ctrl+K) — the search pill in the middle zone (hosted). */
  onOpenSuperSearch?: () => void;
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
/** The snapshot shortcuts as TradingView labels them (Mod is ⌘ on a Mac). */
const SNAPSHOT_KEYS = IS_MAC
  ? { download: "⌘ + ⌥ + S", copy: "⌘ + ⇧ + S", link: "⌥ + S" }
  : { download: "Ctrl + Alt + S", copy: "Ctrl + Shift + S", link: "Alt + S" };

/**
 * Symbol and chart navigation sit before analysis, history and workspace actions.
 */
export function TopToolbar(p: TopToolbarProps) {
  const [menu, setMenu] = useState<"interval" | "type" | "layout" | "snapshot" | null>(null);
  const [goToOpen, setGoToOpen] = useState(false);
  const [goTo, setGoTo] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [customInitial, setCustomInitial] = useState("");
  const [customIntervals, setCustomIntervals] = useCustomIntervals();
  const chartStyles = useFavorites("opencharts_favorite_chart_styles");
  const chartType = useChartPreferences().chartType || "Candles";
  const close = () => setMenu(null);
  const overviewLabel = p.overviewOn ? "Single chart layout" : "Four chart FX overview";
  const toggleOverview = () => p.onToggleOverview ? p.onToggleOverview() : notAvailable("Multiple chart layouts");
  // Whether the data layer can build an interval for this symbol (natively,
  // or by merging finer bars); without the live composite, assume it can.
  const canServe = hasAdapter() ? getAdapter().marketData.canServeTimeframe : undefined;
  const canServeInterval = canServe ? (tf: Timeframe) => canServe(p.symbol, tf) : undefined;
  // TradingView lets you type while the interval menu is open: the first
  // character opens the Change interval box prefilled with it.
  useEffect(() => {
    if (menu !== "interval") return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (!/^[0-9a-zA-Z]$/.test(e.key)) return;
      setCustomInitial(e.key);
      setMenu(null);
      setCustomOpen(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menu]);
  const pickChartStyle = (style: string) => {
    close();
    // Implemented types switch the chart live (ChartPanel reads the pref);
    // the exotic types keep the honest "not available" message.
    if (IMPLEMENTED_CHART_TYPES.has(style)) updateChartPreferences({ chartType: style });
    else notAvailable(`${style} chart type`);
  };
  const ticker = displayTicker(p.symbol);

  // N2: on narrow screens the timeframe pills run off the right edge with
  // no scrollbar and no affordance — a trailing fade signals more content.
  // The mask only applies while there is actually more to scroll to, so
  // the desktop toolbar (which fits) is unchanged.
  const toolbarRef = useRef<HTMLDivElement>(null);
  const canScrollToolbarRight = useCanScrollRight(toolbarRef, p.symbol);
  // Super Search's "Go to date" command opens this popover from outside
  // the toolbar (same window-event pattern as the reset-view event).
  useEffect(() => {
    const open = () => setGoToOpen(true);
    window.addEventListener(GO_TO_DATE_EVENT, open);
    return () => window.removeEventListener(GO_TO_DATE_EVENT, open);
  }, []);

  return (
    <div role="toolbar" aria-label="Chart toolbar" ref={toolbarRef} style={canScrollToolbarRight ? SCROLL_FADE_MASK : undefined} className="flex h-[36px] min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden no-scrollbar">
      {/* Layout (redesign/layout-brain): three zones, in the order a
          trader thinks — Market (what, and at what price), Chart (what
          the chart shows), Session (layout, settings, capture). The
          feed strip between Chart and Session is the flexible filler
          that pins Session to the right end. */}
      <div role="group" aria-label="Market" className="flex shrink-0 items-center">
      {p.showProfile !== false && <OwnerProfile onSettings={p.onOpenSettings} />}
      <button
        id="header-toolbar-symbol-search"
        type="button"
        onClick={p.onOpenSymbolSearch}
        title="Symbol Search"
        className="ml-1 flex h-[28px] w-[128px] shrink-0 items-center rounded-[14px] bg-pill pl-3 pr-1 text-[14px] font-semibold text-foreground hover:bg-secondary"
      >
        <span className="min-w-0 flex-1 truncate text-left">{ticker}</span>
        <span className="flex h-[24px] w-[28px] shrink-0 items-center justify-center rounded-[12px] text-foreground/80">
          <ChartCandlestick className="h-[16px] w-[16px]" strokeWidth={1.25} />
        </span>
      </button>
      {/* The live price belongs in the header, next to the symbol: it is
          the first thing a trader looks at, and it is what makes the
          bar feel alive — it ticks. Same value as the tab title. */}
      {p.lastPrice != null && (
        <span className="ml-1 flex shrink-0 items-center gap-1.5 tabular-nums" aria-label="Last price">
          <span aria-hidden="true" className="ax-live-dot inline-block h-[7px] w-[7px] rounded-full bg-[var(--feed-online)]" />
          <span className="text-[14px] font-semibold leading-none text-foreground">
            {p.lastPrice.toLocaleString("en-US", { minimumFractionDigits: p.digits ?? 2, maximumFractionDigits: p.digits ?? 2 })}
          </span>
          {p.changePct != null && Number.isFinite(p.changePct) && (
            <span className={cn("text-[12px] font-medium leading-none", p.changePct >= 0 ? "text-[var(--market-bull)]" : "text-[var(--market-bear)]")}>
              {p.changePct >= 0 ? "+" : "−"}
              {Math.abs(p.changePct).toFixed(2)}%
            </span>
          )}
        </span>
      )}
      </div>

      <ToolbarSeparator />

      {/* Zone 2 — Chart: interval, style, indicators, actions on the chart. */}
      <div role="group" aria-label="Chart" className="flex shrink-0 items-center">
      {p.pinnedIntervals.length > 0 && (
        <div role="group" aria-label="Starred intervals" className="flex shrink-0 items-center gap-1">
          {[...p.pinnedIntervals].sort((a, b) => timeframeMs(a) - timeframeMs(b)).map((interval) => (
            <button
              key={interval}
              type="button"
              aria-label={intervalLong(interval)}
              aria-pressed={p.timeframe === interval}
              onClick={() => {
                p.onTimeframe(interval);
                close();
              }}
              className={cn(
                // Real TradingView (live check 25 Nov 2026): row 36px, active
                // pill 32px high, 5px padding each side, radius ~5px, 13–14px
                // between neighbouring interval texts.
                "h-[32px] shrink-0 rounded-[5px] px-[5px] text-[14px] font-normal leading-[18px] tabular-nums",
                // FreeChart: the active timeframe is a FILLED accent pill
                // with white text, not a grey pill — the accent is visible
                // at a glance instead of hiding in the grey.
                p.timeframe === interval ? "bg-[var(--accent-primary)] text-[var(--text-on-accent)]" : "text-[var(--text-secondary)] hover:bg-secondary hover:text-foreground",
              )}
            >
              {intervalShort(interval)}
            </button>
          ))}
        </div>
      )}
      <Popover
        open={menu === "interval"}
        onClose={close}
        trigger={
          <HeaderButton
            id="header-toolbar-intervals"
            title="Chart interval"
            active={menu === "interval"}
            // Narrower than the 38px icon cells: the chevron alone needs
            // only its 14px glyph + padding, so the W-to-chevron gap lands
            // at real TradingView's 14px (live check 25 Nov 2026). The
            // inner pill's 32px floor must shrink too, or the button stays
            // 38px wide on its content.
            className="min-w-[26px]"
            innerClassName="min-w-0"
            onClick={() => setMenu(menu === "interval" ? null : "interval")}
          >
            {(p.hosted || !p.pinnedIntervals.includes(p.timeframe)) && (
              <span className={cn("min-w-[22px] text-center", p.pinnedIntervals.includes(p.timeframe) && "axionex-pinned-current hidden")}>
                {intervalShort(p.timeframe)}
              </span>
            )}
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
          </HeaderButton>
        }
      >
        <IntervalMenu
          current={p.timeframe}
          custom={customIntervals}
          pinned={p.pinnedIntervals}
          onTogglePinned={p.onTogglePinnedInterval}
          onRemoveCustom={(tf) => {
            setCustomIntervals(customIntervals.filter((c) => c !== tf));
            if (p.pinnedIntervals.includes(tf)) p.onTogglePinnedInterval(tf);
          }}
          onPick={(tf) => {
            p.onTimeframe(tf);
            close();
          }}
          onAddCustom={() => {
            close();
            setCustomOpen(true);
          }}
        />
      </Popover>
      <CustomIntervalDialog
        open={customOpen}
        initialValue={customInitial}
        symbol={p.symbol}
        canServe={canServeInterval}
        onClose={() => {
          setCustomOpen(false);
          setCustomInitial("");
        }}
        onAdd={(tf) => {
          setCustomOpen(false);
          setCustomInitial("");
          if (!TIMEFRAMES.includes(tf as (typeof TIMEFRAMES)[number]) && !customIntervals.includes(tf)) {
            setCustomIntervals([...customIntervals, tf]);
          }
          p.onTimeframe(tf);
        }}
      />

      <ToolbarSeparator />

      <HeaderButton className="ml-1" title="Compare symbols" onClick={() => setCompareOpen(true)}>
        <CirclePlus className="h-[22px] w-[22px]" strokeWidth={1.25} />
      </HeaderButton>
      {compareOpen && <Suspense fallback={null}><SymbolComparison symbol={p.symbol} timeframe={p.timeframe} onClose={() => setCompareOpen(false)} /></Suspense>}
      {chartStyles.favorites.length > 0 && (
        <div role="group" aria-label="Starred chart styles" className="flex shrink-0 items-center">
          {CHART_TYPES.filter(({ label }) => chartStyles.favorites.includes(label)).map(({ label, Icon }) => (
            <HeaderButton key={label} title={label} active={label === chartType} onClick={() => pickChartStyle(label)}>
              <Icon aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.5} />
            </HeaderButton>
          ))}
        </div>
      )}
      <Popover
        open={menu === "type"}
        onClose={close}
        trigger={
          <HeaderButton title="Chart style" active={menu === "type"} onClick={() => setMenu(menu === "type" ? null : "type")}>
            {!chartStyles.favorites.includes(chartType) &&
              (() => {
                const ActiveIcon = CHART_TYPES.find((t) => t.label === chartType)?.Icon ?? ChartCandlestick;
                return <ActiveIcon aria-hidden="true" className="h-[20px] w-[20px]" strokeWidth={1.25} />;
              })()}
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
          </HeaderButton>
        }
      >
        {CHART_TYPE_GROUPS.map((group, groupIndex) => (
          <div key={groupIndex}>
            {groupIndex > 0 && <MenuDivider />}
            {group.map(({ label, Icon }) => (
              <div key={label} className="flex min-w-[190px] items-center pr-1">
                <div className="min-w-0 flex-1">
                  <MenuItem icon={<Icon aria-hidden="true" className="h-4 w-4" />} selected={label === chartType} onClick={() => pickChartStyle(label)}>
                    {label}
                  </MenuItem>
                </div>
                <FavoriteButton label={label} favorite={chartStyles.favorites.includes(label)} onToggle={() => chartStyles.toggle(label)} />
              </div>
            ))}
          </div>
        ))}
      </Popover>

      <ToolbarSeparator />

      <HeaderButton id="header-toolbar-indicators" className="axionex-toolbar-label lg:w-[108px]" title="Indicators, metrics, and strategies" onClick={p.onOpenIndicators}>
        <ChartNoAxesCombined className="h-[22px] w-[22px]" strokeWidth={1.25} />
        <span className="axionex-action-text hidden lg:inline">Indicators</span>
        {p.activeIndicators.length > 0 && (
          <span className="rounded-full bg-primary px-1.5 text-[11px] leading-[16px] text-primary-foreground">
            {p.activeIndicators.length}
          </span>
        )}
      </HeaderButton>

      <Popover
        open={menu === "layout"}
        onClose={close}
        trigger={
          // A puzzle-piece icon beside the chevron, so the trigger reads as
          // "plugins" before it is clicked — the bare 24px chevron said
          // nothing about what it opens.
          <HeaderButton
            title="Chart plugins"
            active={menu === "layout"}
            onClick={() => setMenu(menu === "layout" ? null : "layout")}
          >
            <Puzzle className="h-[20px] w-[20px]" strokeWidth={1.25} />
            <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
          </HeaderButton>
        }
      >
        <MenuTitle>Chart plugins</MenuTitle>
        {PLUGIN_ITEMS.map((it) => (
          <MenuItem
            key={it.id}
            onClick={() => p.onTogglePlugin(it.id)}
            hint={p.activePlugins.includes(it.id) ? "On" : undefined}
          >
            {it.label}
          </MenuItem>
        ))}
      </Popover>

      <ToolbarSeparator />

      <HeaderButton className="axionex-toolbar-label lg:w-[76px]" title="Create alert at the last price" onClick={p.onAddAlert}>
        <AlarmClockPlus className="h-[22px] w-[22px]" strokeWidth={1.25} />
        <span className="axionex-action-text hidden lg:inline">Alert</span>
      </HeaderButton>

      <HeaderButton id="header-toolbar-replay" className="axionex-toolbar-label lg:w-[90px]" title="Bar replay" pressed={p.replayOn} onClick={p.onToggleReplay}>
        <Rewind className="h-[22px] w-[22px]" strokeWidth={1.25} />
        <span className="axionex-action-text hidden lg:inline">Replay</span>
      </HeaderButton>

      <ToolbarSeparator />

      {/* Undo/redo sit in the top row next to Alert/Replay in every mode,
          as on TradingView — including hosted, where they used to hide
          inside the "..." menu. Disabled (dimmed) when the stack is
          empty, never hidden. */}
      <HeaderButton title="Undo (Ctrl + Z)" onClick={p.onUndo} disabled={p.canUndo === false}>
        <Undo2 className="h-[22px] w-[22px]" strokeWidth={1.25} />
      </HeaderButton>
      <HeaderButton title="Redo (Ctrl + Shift + Z / Ctrl + Y)" onClick={p.onRedo} disabled={p.canRedo === false}>
        <Redo2 className="h-[22px] w-[22px]" strokeWidth={1.25} />
      </HeaderButton>
      {/* "Go to date" moved here from the removed bottom bar (owner order,
          5 Dec 2026): chart navigation sits with Undo/Redo in the top row.
          The popover opens below the toolbar (Popover's default side). */}
      {p.onGoToDate && (
        <Popover
          open={goToOpen}
          onClose={() => setGoToOpen(false)}
          trigger={
            <HeaderButton title="Go to date" active={goToOpen} onClick={() => setGoToOpen((v) => !v)} className="axionex-toolbar-label">
              <CalendarClock className="h-[22px] w-[22px]" strokeWidth={1.25} />
              <span className="axionex-action-text hidden lg:inline">Go to date</span>
            </HeaderButton>
          }
        >
          <form
            className="flex items-end gap-2 px-3 py-2"
            onSubmit={(e) => {
              e.preventDefault();
              const ms = Date.parse(`${goTo}T00:00:00`);
              if (Number.isFinite(ms)) p.onGoToDate!(ms / 1000);
              setGoToOpen(false);
            }}
          >
            <label className="flex flex-col gap-1 text-[13px] text-muted-foreground">
              Go to date
              <input type="date" value={goTo} onChange={(e) => setGoTo(e.target.value)} className="h-8 text-[14px]" autoFocus />
            </label>
            <button type="submit" className="h-8 rounded bg-tv-active px-3 text-tv-active-foreground">
              Go to
            </button>
          </form>
        </Popover>
      )}
      </div>

      {p.showFeedStatus !== false ? (
        <div className="flex min-w-0 flex-1 items-center overflow-hidden">
          <FeedStatusStrip currentSource={p.feedCurrentSource} onSourceClick={p.onFeedSourceClick} />
        </div>
      ) : (
        // Hosted: the middle zone is otherwise empty — the Super Search
        // pill lives here, like openmarket's "Search or ask anything".
        <div className="flex min-w-0 flex-1 items-center justify-center overflow-hidden px-2">
          <button
            type="button"
            onClick={p.onOpenSuperSearch}
            title="Search or ask anything (Ctrl+K)"
            aria-label="Open super search"
            className="flex h-[30px] w-full max-w-[340px] items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-sunken)] px-3 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <Search size={14} aria-hidden />
            <span className="min-w-0 flex-1 truncate text-left">Search or ask anything</span>
            <kbd className="shrink-0 rounded border border-[var(--border-hairline)] px-1.5 py-0.5 text-[10px]">Ctrl K</kbd>
          </button>
        </div>
      )}

      {/* Zone 3 — Session: layout, templates, settings, capture. */}
      <div role="group" aria-label="Session" className="flex shrink-0 items-center">

      {/* The pane-arrangement picker used to live here as its own "Chart
          layouts" button; the "…" menu's View section lists the exact same
          six arrangements, so the button was redundant. The Sync in layout
          toggles moved there with the list. Dev keeps its overview button
          when no pane-layout handler is wired. */}
      {!p.hosted && !p.onPaneLayout && <HeaderButton title={overviewLabel} active={p.overviewOn} onClick={toggleOverview}>
        <Square className="h-[22px] w-[22px]" strokeWidth={1.25} />
      </HeaderButton>}

      <Suspense fallback={null}><ChartTemplatesMenu
        compact={p.hosted}
        activeIndicators={p.activeIndicators}
        onSetIndicators={p.onSetIndicators}
        activePlugins={p.activePlugins}
        onSetPlugins={p.onSetPlugins}
        symbol={p.symbol}
        timeframe={p.timeframe}
        onDownloadChartData={p.onDownloadChartData}
      /></Suspense>

      <ToolbarSeparator />

      <HeaderButton title="Settings" onClick={p.onOpenSettings}>
        <Settings className="h-[22px] w-[22px]" strokeWidth={1.25} />
      </HeaderButton>
      {!p.hosted && <HeaderButton title="Fullscreen mode" onClick={p.onFullscreen}>
        <Maximize className="h-[22px] w-[22px]" strokeWidth={1.25} />
      </HeaderButton>}
      <Popover
        open={menu === "snapshot"}
        onClose={() => setMenu(null)}
        align="right"
        trigger={
          <HeaderButton
            title={p.hosted ? "Chart actions" : "Take a snapshot"}
            active={menu === "snapshot"}
            onClick={() => setMenu(menu === "snapshot" ? null : "snapshot")}
          >
            {p.hosted ? <Ellipsis size={20} /> : <Camera className="h-[22px] w-[22px]" strokeWidth={1.25} />}
          </HeaderButton>
        }
      >
        {/* TradingView's snapshot menu. Link / new tab / post need its image
            hosting, which this app does not offer. The View section is NOT
            hosted-only: TradingPage always wires onPaneLayout, so dev has no
            other pane-layout switcher since the "Chart layouts" button was
            removed — the View (and Sync) rows render wherever a layout
            handler exists. Drawings/Fullscreen stay hosted-only because dev
            already has those as top-bar buttons. */}
        {p.hosted && <>
          <MenuTitle>Drawings</MenuTitle>
          <MenuItem icon={<Undo2 size={16} />} disabled={p.canUndo === false} onClick={() => { close(); p.onUndo(); }}>Undo</MenuItem>
          <MenuItem icon={<Redo2 size={16} />} disabled={p.canRedo === false} onClick={() => { close(); p.onRedo(); }}>Redo</MenuItem>
          <MenuDivider />
        </>}
        {(p.hosted || p.onPaneLayout) && <>
          <MenuTitle>View</MenuTitle>
          {p.onPaneLayout ? PANE_LAYOUTS.map(layout=><MenuItem key={layout.id} icon={<Square size={16}/>} hint={p.paneLayout===layout.id?"Selected":undefined} onClick={()=>{close();p.onPaneLayout?.(layout.id);}}>{layout.label}</MenuItem>) : <MenuItem icon={<Square size={16} />} onClick={() => { close(); toggleOverview(); }}>{overviewLabel}</MenuItem>}
          {p.paneSync && p.onPaneSync && <>
            <MenuDivider />
            <MenuTitle>Sync in layout</MenuTitle>
            {(["symbol","interval"] as const).map(key=><label key={key} className="flex cursor-pointer items-center justify-between px-3 py-2 text-xs">
              <span>{key==="symbol"?"Symbol":"Interval"}</span><input type="checkbox" aria-label={key==="symbol"?"Sync symbol":"Sync interval"} checked={p.paneSync![key]} onChange={e=>p.onPaneSync?.(key,e.target.checked)} />
            </label>)}
            <div className="px-3 pb-2 text-[11px] text-muted-foreground">Drawings sync automatically on identical symbols. Scrolling and zoom remain independent.</div>
          </>}
        </>}
        {p.hosted && <>
          <MenuItem icon={<Maximize size={16} />} onClick={() => { close(); p.onFullscreen(); }}>Fullscreen mode</MenuItem>
          <MenuDivider />
        </>}
        <MenuTitle>Chart snapshot</MenuTitle>
        <MenuItem icon={<Download className="h-[18px] w-[18px]" strokeWidth={1.25} />} hint={SNAPSHOT_KEYS.download} onClick={() => { setMenu(null); p.onSnapshot("download"); }}>
          Download image
        </MenuItem>
        <MenuItem icon={<Copy className="h-[18px] w-[18px]" strokeWidth={1.25} />} hint={SNAPSHOT_KEYS.copy} onClick={() => { setMenu(null); p.onSnapshot("copy"); }}>
          Copy image
        </MenuItem>
        <MenuItem icon={<Link2 className="h-[18px] w-[18px]" strokeWidth={1.25} />} hint={SNAPSHOT_KEYS.link} onClick={() => { setMenu(null); notAvailable("Copy link"); }}>
          Copy link
        </MenuItem>
        <MenuItem icon={<ExternalLink className="h-[18px] w-[18px]" strokeWidth={1.25} />} onClick={() => { setMenu(null); notAvailable("Open in new tab"); }}>
          Open in new tab
        </MenuItem>
        <MenuItem icon={<span className="text-[16px] leading-none">𝕏</span>} onClick={() => { setMenu(null); notAvailable("Post image"); }}>
          Post image
        </MenuItem>
      </Popover>
      </div>

    </div>
  );
}


/** Custom intervals join their section in time order: minutes, hours, then days and up. */
function withCustom(custom: Timeframe[]): typeof INTERVAL_SECTIONS {
  const sectionOf = (tf: Timeframe) => (tf.endsWith("m") ? "Minutes" : tf.endsWith("h") ? "Hours" : "Days");
  return INTERVAL_SECTIONS.map((sec) => {
    const extra = custom.filter((tf) => sectionOf(tf) === sec.title).map((tf) => ({ label: intervalLong(tf), tf, custom: true }));
    if (extra.length === 0) return sec;
    const items = [...sec.items, ...extra].sort((a, b) => (a.tf && b.tf ? timeframeMs(a.tf) - timeframeMs(b.tf) : 0));
    return { ...sec, items };
  });
}

function IntervalMenu({
  current,
  custom,
  pinned,
  onTogglePinned,
  onRemoveCustom,
  onPick,
  onAddCustom,
}: {
  current: Timeframe;
  custom: Timeframe[];
  pinned: Timeframe[];
  onTogglePinned: (tf: Timeframe) => void;
  onRemoveCustom: (tf: Timeframe) => void;
  onPick: (tf: Timeframe) => void;
  onAddCustom: () => void;
}) {
  // TradingView's interval menu opens with Ticks, Seconds and Ranges
  // collapsed; Minutes, Hours and Days open.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ Ticks: true, Seconds: true, Ranges: true });
  return (
    <div className="max-h-[calc(100vh-60px)] w-[260px] overflow-y-auto">
      <MenuItem icon={<Plus className="h-[18px] w-[18px]" strokeWidth={1.25} />} onClick={onAddCustom}>
        Change interval…
      </MenuItem>
      {withCustom(custom).map((sec) => (
        <div key={sec.title}>
          <MenuDivider />
          <button
            type="button"
            onClick={() => setCollapsed((c) => ({ ...c, [sec.title]: !c[sec.title] }))}
            className="flex h-[28px] w-full items-center justify-between rounded px-2 text-[11px] uppercase tracking-[0.4px] text-muted-foreground hover:bg-secondary"
          >
            {sec.title}
            <ChevronUp className={cn("h-4 w-4 transition-transform", collapsed[sec.title] && "rotate-180")} strokeWidth={1.5} />
          </button>
          {!collapsed[sec.title] &&
            sec.items.map(({ tf, label, custom: isCustom, unavailable }) => {
              return (
                <div key={label} className="flex items-center">
                  <div className="min-w-0 flex-1">
                    <MenuItem selected={tf === current} onClick={() => (unavailable ? notAvailable(unavailable) : tf && onPick(tf))}>
                      {label}
                    </MenuItem>
                  </div>
                  {tf && <FavoriteButton label={label} favorite={pinned.includes(tf)} onToggle={() => onTogglePinned(tf)} />}
                  {isCustom && (
                    <button
                      type="button"
                      title={`Remove ${label}`}
                      aria-label={`Remove ${label}`}
                      onClick={() => tf && onRemoveCustom(tf)}
                      className="grid h-8 w-7 shrink-0 place-items-center rounded text-muted-foreground hover:bg-secondary"
                    >
                      <X aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
        </div>
      ))}
    </div>
  );
}
