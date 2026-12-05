import { PanelBoundary } from "../components/PanelBoundary.tsx";
import { warmPanels } from "../lib/warm-panels.ts";
import { ActivePriceAlarm } from "../components/ActivePriceAlarm.tsx";
import { EMPTY_DRAFT_EXITS, type DraftExits } from "./trading/draft-exits.ts";
import type { IChartApi, Time } from "lightweight-charts";
import { CHART_PANE_KEY, paneLayout, normalizePaneSymbols, replacePaneSymbol, paneSpan, normalizePaneSync, effectivePaneValues, type PaneLayoutId, type PaneSyncOptions } from "../lib/chart-panes.ts";
import { AlarmClock, ArrowLeftRight, Bookmark, ChevronDown, ChevronUp, Command, Focus, Layers, Maximize2, Menu, Moon, Rewind, Settings, Sun, Wallet, Wrench, X } from "lucide-react";
import { lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { getChartPreferencesFromStorage, updateChartPreferences } from "../hooks/useChartPreferences.ts";
import { CHART_PREFS_UPDATED_EVENT } from "../lib/syncedPrefs.ts";
import { setTheme, toggleTheme, useTheme } from "../hooks/useTheme.ts";
import type { IndicatorType } from "../lib/indicators.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import { clampBottomHeight, clampSideWidth, nextSideWidthOnResize, normalizeWorkspaceLayout, WORKSPACE_LAYOUT_KEY, type WorkspaceMode } from "../lib/workspace-layout.ts";
import { WorkspaceHealth } from "../components/WorkspaceHealth.tsx";
import { createWorkspaceFile } from "../lib/workspace-transfer.ts";
import type { WorkspaceCommand } from "./chart/WorkspaceCommands.tsx";
import { useMarketInterest, useQuoteStats, useActiveProvider, useBackupFailoverSync } from "../market/index.ts";
import { isIntraday } from "../market/timeframes.ts";
import { chartTitle } from "../routing.ts";
import type { PlaceOrderInput } from "../services/schemas.ts";
import { toast } from "../services/toast.ts";
import { notAvailable } from "./chart/notAvailable.ts";
import { useTerminal } from "../terminal/use-terminal.ts";
import { ChartControlsBar, ReplayToolbarRow, useLocalClock, type ChartNavigationAction } from "./chart/ChartControlsBar.tsx";
import { FavoriteDrawingToolbar, LeftToolbar } from "./chart/LeftToolbar.tsx";
import { NotAvailableDialog } from "./chart/NotAvailableDialog.tsx";
import { type SidePage, WatchlistPage } from "./chart/RightSidebar.tsx";
import { chartClockFor, utcOffsetLabel } from "../lib/chart-time.ts";
import type { LegendLine } from "../lib/chart-snapshot.ts";
import { type DateRange, intervalShort, useFavorites, usePinnedIntervals, useWatchlist } from "./chart/shared.ts";
import { ChangeIntervalBox } from "./chart/ChangeIntervalBox.tsx";
import { TopToolbar } from "./chart/TopToolbar.tsx";
import { OwnerProfile } from "../owner/OwnerProfile.tsx";
import { useSyncStatus } from "../hooks/useSyncStatus.ts";
import { usePriceAlerts } from "../hooks/usePriceAlerts.ts";
import { FeedStatusStrip } from "../components/FeedStatusStrip.tsx";
import { MenuDivider, MenuItem, Modal, Popover, Switch } from "./chart/ui.tsx";
import { CHANGE_INTERVAL_EVENT, type CrosshairBar, RESET_VIEW_EVENT, SELECT_DRAWING_EVENT } from "./trading/ChartPanel.tsx";
import { ParallelChartPane } from "./trading/ParallelChartPane.tsx";
import { useSupabasePrefsSync } from "../hooks/useSupabasePrefsSync.ts";
import { HistoryShortfallBanner } from "./trading/HistoryShortfallBanner.tsx";
import { isTimeframe, type Timeframe, type CursorMode } from "./trading/constants.ts";

// Heavy dialogs and trading panels load only when explicitly opened.
const WorkspaceCommands = lazy(() => import("./chart/WorkspaceCommands.tsx").then(m => ({ default: m.WorkspaceCommands })));
const WorkspaceImportDialog = lazy(() => import("./chart/WorkspaceImportDialog.tsx").then(m => ({ default: m.WorkspaceImportDialog })));
const loadObjectTree = () => import("./chart/ObjectTreePage.tsx");
const ObjectTreePage = lazy(() => loadObjectTree().then((m) => ({ default: m.ObjectTreePage })));

const IndicatorsDialog = lazy(() => import("./chart/IndicatorsDialog.tsx").then((m) => ({ default: m.IndicatorsDialog })));
const SymbolSearchDialog = lazy(() => import("./chart/SymbolSearchDialog.tsx").then((m) => ({ default: m.SymbolSearchDialog })));
const CreateAlertPanel = lazy(() => import("./chart/CreateAlertPanel.tsx").then((m) => ({ default: m.CreateAlertPanel })));
const loadPaperTrading = () => import("./chart/PaperTradingPanel.tsx");
const PaperTradingPanel = lazy(() => loadPaperTrading().then((m) => ({ default: m.PaperTradingPanel })));
const ReplayTradingPanel = lazy(() => import("./chart/ReplayTradingPanel.tsx").then((m) => ({ default: m.ReplayTradingPanel })));
const loadOrderTicket = () => import("./chart/OrderTicketPanel.tsx");
const OrderTicketPanel = lazy(() => loadOrderTicket().then((m) => ({ default: m.OrderTicketPanel })));

/**
 * The chart page, laid out like tradingview.com/chart: a 38px header row,
 * then — separated by 4px gutters — the 52px drawing toolbar, the chart with
 * its date-range bar, and the right widget page plus its 45px icon rail. The
 * trading panel opens under the chart ("Trade", or automatically for replay).
 *
 * Shared state comes from <TerminalProvider>; this component owns only the
 * layout and the page-level wiring (dialogs, shortcuts, range buttons).
 */

/** A panel occupies real layout space only while open. Never retain an old
 * surface over the chart after its slot has disappeared. Opacity-only entry
 * motion leaves fixed menus, hit testing and native canvas dimensions alone. */
function PanelMotion({ open, axis, size, hosted, children, className = "" }: {
  open: boolean; axis: "x" | "y"; size: number; hosted: boolean; children: ReactNode; className?: string;
}) {
  if (!open) return null;
  if (!hosted) return <>{children}</>;
  return <div className={`axionex-panel-motion axionex-panel-${axis} ${className}`} data-open="true" style={{ "--panel-size": `${size}px` } as CSSProperties}>
    <div className="axionex-panel-inner">{children}</div>
  </div>;
}
// A-036: a lazy panel renders nothing while its chunk loads — no
// "Opening panel…" chip and no loading page on a panel/route change.
function PanelLoading() {
  return null;
}

const BOTTOM_H_KEY = "bottomPanelHeight";
const SIDE_PAGE_KEY = "tv_side_page";
const SIDE_W_KEY = "tv_side_width";

function readSidePage(): SidePage | null {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  const v = getChartPreferencesFromStorage().sidePage;
  if (v === "none") return null;
  return v === "objtree" || v === "watchlist" ? v : "watchlist";
}


type InitialPanes = {layout?:PaneLayoutId;symbols?:string[];intervals?:string[];active?:number;sync?:PaneSyncOptions};

/** Parse a chart-panes blob; a corrupt blob reads as "no saved panes". */
function parsePanesBlob(raw: string): InitialPanes {
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    return (parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}) as InitialPanes;
  } catch {
    return {};
  }
}

function readInitialPanes(): InitialPanes {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  return parsePanesBlob(getChartPreferencesFromStorage().chartPanes);
}

/** Typing outside inputs, like TradingView: letters open symbol search. */
function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

export function TradingPage({ hosted = false }: { hosted?: boolean } = {}) {
  const t = useTerminal();
  const { replay } = t;
  usePriceAlerts();
  useSupabasePrefsSync();
  const cloudSync = useSyncStatus();
  const theme = useTheme();

  const [paneApis,setPaneApis]=useState<Record<number,IChartApi|null>>({});
  const registerPaneApi=useCallback((index:number,api:IChartApi|null)=>setPaneApis(prev=>prev[index]===api?prev:{...prev,[index]:api}),[]);
  const [initialLayout] = useState(() => {
    // The cloud row wins; the per-device keys are the signed-out fallback
    // (and the one-time legacy source adopted on sign-in).
    const prefs = getChartPreferencesFromStorage();
    return normalizeWorkspaceLayout({
      mode: prefs.workspaceMode,
      sideWidth: Number(prefs.sideWidth) || 300,
      bottomHeight: Number(prefs.bottomHeight) || 260,
    }, window.innerWidth, window.innerHeight);
  });
  // Last layout this tab wrote to the cloud row, for the restore
  // listener below. Written only inside effects (never from the plain
  // mode/page functions): a stale prefs snapshot arriving mid-resize
  // matches the last write and is skipped instead of clobbering the drag.
  const lastWrittenLayoutRef = useRef(JSON.stringify({ mode: initialLayout.mode, sideWidth: initialLayout.sideWidth, bottomHeight: initialLayout.bottomHeight }));
  const [focusMode, setFocusMode] = useState(initialLayout.mode === "focus");
  const [overview, setOverview] = useState(initialLayout.mode === "overview");
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [workspaceImportOpen, setWorkspaceImportOpen] = useState(false);
  const workspaceMode: WorkspaceMode = focusMode ? "focus" : overview ? "overview" : "analysis";
  const changeWorkspaceMode = (mode: WorkspaceMode) => {
    setFocusMode(mode === "focus");
    setOverview(mode === "overview");
    safeStorage.setItem("nexus_fx_overview", mode === "overview" ? "1" : "0");
    updateChartPreferences({ workspaceMode: mode });
  };
  const [search, setSearch] = useState<{ open: boolean; query: string; mode: "change" | "add"; source?: string }>({
    open: false,
    query: "",
    mode: "change",
  });
  // The source serving the current symbol, highlighted in the status strip.
  const activeProvider = useActiveProvider(t.selectedSymbol);
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  const [alertPanelOpen, setAlertPanelOpen] = useState(false);
  const [alertDraft, setAlertDraft] = useState<{price?:number; symbol?:string; request:number}>({request:0});
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // Chart settings is a real open state, not a counter: the gear toggles
  // it (a second click while open closes instead of re-opening on the
  // Symbol tab), and every close path — X, Cancel, Apply, Esc, outside
  // click — clears it, so the next gear click always opens fresh.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const toggleSettings = () => setSettingsOpen((v) => !v);
  const openSettings = () => setSettingsOpen(true);
  const [sidePage, setSidePageState] = useState<SidePage | null>(readSidePage);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  // Layout v2: the drawing tools live in a floating card over the chart
  // (not a fixed dock column), collapsible to a single button.
  const [toolsOpen, setToolsOpen] = useState(true);
  const setSidePage = (p: SidePage | null) => {
    // The mobile bottom sheet opens on narrow screens in dev and hosted
    // alike — the inspector is otherwise unreachable below md.
    setMobileInspectorOpen(p !== null && window.matchMedia("(max-width: 767px)").matches);
    if (p === null) setMobileSheetHeight(null);
    setSidePageState(p);
    safeStorage.setItem(SIDE_PAGE_KEY, p ?? "none");
    updateChartPreferences({ sidePage: p ?? "none" });
  };
  // Mobile bottom-sheet height (px) while it is open; null = the CSS
  // default (min(68dvh, 540px)). Dragging the sheet's top handle resizes
  // it, like TradingView's mobile sheet.
  const [mobileSheetHeight, setMobileSheetHeight] = useState<number | null>(null);
  const beginMobileSheetResize = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const pointerId = e.pointerId;
    // Delta-based, like the desktop divider: the sheet moves with the
    // pointer from where it was grabbed, never jumps on press (an
    // absolute set here would shift the handle out from under the
    // pointer whenever the grab point is a few px from the sheet edge).
    const startY = e.clientY;
    const startHeight = mobileSheetHeight ?? Math.min(window.innerHeight * 0.68, 540);
    const clampHeight = (clientY: number) =>
      Math.min(window.innerHeight * 0.92, Math.max(140, startHeight + (startY - clientY)));
    const move = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) setMobileSheetHeight(clampHeight(ev.clientY));
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  // Paper trading (bottom panel) and the order ticket (right drawer) used
  // to share one `tradeOpen` flag, so one click opened both panels and lit
  // both rail icons. They are independent now: the Wallet button owns the
  // bottom panel, the ArrowLeftRight button owns the drawer.
  const [paperOpen, setPaperOpen] = useState(false);
  const [orderOpen, setOrderOpen] = useState(false);
  const [draft, setDraft] = useState<{symbol:string;exits:DraftExits} | null>(null);
  const draftExits = draft?.symbol === t.selectedSymbol ? draft.exits : EMPTY_DRAFT_EXITS;
  const changeDraft = (exits:DraftExits) => setDraft({symbol:t.selectedSymbol,exits});
  const [bottomHeight, setBottomHeight] = useState(initialLayout.bottomHeight);
  const watchlist = useWatchlist();
  const pinnedIntervals = usePinnedIntervals();
  const drawingFavorites = useFavorites("opencharts_favorite_drawing_tools");
  const selectCursor = (mode: CursorMode) => {
    updateChartPreferences({ cursorMode: mode });
    t.setDrawingTool("none");
  };
  const [crosshairBar, setCrosshairBar] = useState<CrosshairBar | null>(null);

  // The bottom panel shows Replay Trading while a replay is on.
  const replayOn = replay.mode !== "off";
  const overviewOn = overview && !replayOn;
  const [initialPanes]=useState(readInitialPanes);
  const [multiLayout,setMultiLayout]=useState<PaneLayoutId>(()=>{const saved=paneLayout(initialPanes.layout);return saved.id==="single"?"four-grid":saved.id;});
  const [activePane,setActivePane]=useState(()=>Number.isInteger(initialPanes.active)&&initialPanes.active!>=0&&initialPanes.active!<paneLayout(multiLayout).count?initialPanes.active!:0);
  const [paneSymbols,setPaneSymbols]=useState(()=>replacePaneSymbol(normalizePaneSymbols(initialPanes.symbols,t.selectedSymbol),activePane,t.selectedSymbol));
  const [paneIntervals,setPaneIntervals]=useState<Timeframe[]>(()=>Array.from({length:4},(_,i)=>{const value=initialPanes.intervals?.[i];return isTimeframe(value)?value:t.timeframe;}));
  const [paneSync,setPaneSync]=useState(()=>normalizePaneSync(initialPanes.sync));
  const activeLayout=paneLayout(overviewOn?multiLayout:"single");
  const chartApi=paneApis[activePane]??null;
  // Watchlist and symbol search change only the active slot. Duplicate
  // instruments are intentionally allowed in other slots.
  const visibleSymbols=useMemo(()=>effectivePaneValues(paneSymbols,activePane,t.selectedSymbol,overviewOn&&paneSync.symbol,activeLayout.count),[paneSymbols,activePane,t.selectedSymbol,overviewOn,paneSync.symbol,activeLayout.count]);
  const visibleIntervals=useMemo(()=>effectivePaneValues(paneIntervals,activePane,t.timeframe,overviewOn&&paneSync.interval,activeLayout.count),[paneIntervals,activePane,t.timeframe,overviewOn,paneSync.interval,activeLayout.count]);
  useEffect(()=>{
    const next={layout:multiLayout,symbols:visibleSymbols,intervals:visibleIntervals,active:activePane,sync:paneSync};
    safeStorage.setJSON(CHART_PANE_KEY,next);
    // Mirror to the cloud row, but never echo the just-read values back:
    // the mount run (and any cloud-applied run) writes exactly what the
    // blob already holds, and that must not look like a local edit.
    const raw=JSON.stringify(next);
    if (getChartPreferencesFromStorage().chartPanes !== raw) updateChartPreferences({ chartPanes: raw });
  },[multiLayout,visibleSymbols,visibleIntervals,activePane,paneSync]);
  const togglePaneSync=(key:keyof PaneSyncOptions,value:boolean)=>{setPaneSymbols(visibleSymbols);setPaneIntervals(visibleIntervals);setPaneSync(prev=>({...prev,[key]:value}));};
  const activatePane=(index:number)=>{
    if(index===activePane)return;
    const symbol=visibleSymbols[index]!;
    const tf=visibleIntervals[index]!;
    setPaneSymbols(visibleSymbols);
    setPaneIntervals(visibleIntervals);
    setActivePane(index);
    t.setDrawingTool("none");
    t.activatePaneSymbol(symbol,tf);
  };
  const choosePaneLayout=(id:PaneLayoutId)=>{
    if(replayOn)return;
    if(id==="single"){changeWorkspaceMode("analysis");return;}
    if(activePane>=paneLayout(id).count)activatePane(0);
    setMultiLayout(id);
    changeWorkspaceMode("overview");
  };
  const {activatePaneSymbol, setSelectedSymbol, timeframe:currentInterval}=t;
  const assignSymbol=useCallback((symbol:string)=>{if(overviewOn)activatePaneSymbol(symbol,currentInterval);else setSelectedSymbol(symbol);},[overviewOn,activatePaneSymbol,currentInterval,setSelectedSymbol]);
  const displayedSlots=overviewOn?Array.from({length:activeLayout.count},(_,index)=>index):[activePane];
  // TradingView shows "Replay Trading" as a collapsed bar under the chart;
  // it opens to full height from that bar.
  const [replayPanelOpen, setReplayPanelOpen] = useState(false);
  const [paperCollapsed, setPaperCollapsed] = useState(false);
  const bottomOpen = (paperOpen && !replayOn && !paperCollapsed) || (replayOn && replayPanelOpen);
  const showBottom = bottomOpen && (!hosted || !focusMode);
  const showPaper = paperOpen && !replayOn && (!hosted || !focusMode);
  const showOrder = orderOpen && !replayOn && (!hosted || !focusMode);
  const collapsedBar = (!hosted || !focusMode) && ((replayOn && !replayPanelOpen) || (!replayOn && paperOpen && paperCollapsed));
  const warmTradePanels = () => { void Promise.all([loadPaperTrading(), loadOrderTicket()]).catch(() => undefined); };
  useEffect(() => {
    if (!hosted || !chartApi) return;
    return warmPanels([loadObjectTree,loadPaperTrading,loadOrderTicket,()=>import("./chart/SymbolSearchDialog.tsx"),()=>import("./chart/IndicatorsDialog.tsx"),()=>import("./chart/CreateAlertPanel.tsx"),()=>import("./chart/ReplayTradingPanel.tsx"),()=>import("./chart/WorkspaceCommands.tsx"),()=>import("./chart/WorkspaceImportDialog.tsx")]);
  }, [hosted, chartApi]);
  const togglePaper = () => { if (replayOn) return; warmTradePanels(); setFocusMode(false); setPaperCollapsed(false); setPaperOpen(v => focusMode || (v && paperCollapsed) || !v); };
  const toggleOrder = () => { if (replayOn) return; warmTradePanels(); setFocusMode(false); setOrderOpen(v => focusMode || !v); };

  // ── Live prices for the charted symbol; TradingView-style tab title
  // A relay↔backup flip reloads the chart's candles from the feed that
  // is serving now (see useBackupFailoverSync).
  useBackupFailoverSync();
  useMarketInterest([t.selectedSymbol]);
  const { stats: statsBySymbol, lastKnown: statsLastKnown } = useQuoteStats([t.selectedSymbol]);
  const stats = statsBySymbol[t.selectedSymbol];
  const quote = t.tick?.source === (activeProvider ?? undefined) || (!hosted && !t.tick?.source) ? t.tick : undefined;
  const currentStats = !activeProvider || stats?.provider === activeProvider ? stats : undefined;
  // A stats price without a timestamp, or older than 60 s, is not a live
  // price: the header/tab show the live tick only, and the health chip
  // (WorkspaceHealth, same 60 s line) says why. Never fall back to an
  // un-aged Friday close as if it were now.
  // eslint-disable-next-line react-hooks/purity -- freshness is render-time data: the stats price's age is evaluated when the title is read.
  const statsFresh = currentStats?.asOfMs != null && Date.now() - currentStats.asOfMs <= 60_000;
  const titlePrice = (statsFresh ? currentStats?.last : undefined) ?? (quote ? (quote.bid + quote.ask) / 2 : undefined);
  useEffect(() => {
    document.title = chartTitle(t.selectedSymbol, titlePrice, currentStats?.changePct, t.pipDigits);
  }, [t.selectedSymbol, titlePrice, currentStats?.changePct, t.pipDigits]);

  // ── Date ranges: switch interval, then show the span once its bars load
  const pendingRange = useRef<DateRange | null>(null);
  const onRange = (r: DateRange) => {
    pendingRange.current = r;
    if (r.timeframe !== t.timeframe) t.setTimeframe(r.timeframe);
    else applyRange();
  };
  const applyRange = useCallback(() => {
    const r = pendingRange.current;
    const candles = t.replayCandles ?? t.candles ?? [];
    if (!r || !chartApi || r.timeframe !== t.timeframe || candles.length === 0) return;
    pendingRange.current = null;
    const toSec = (c: { time: number }) => (c.time > 1e12 ? Math.floor(c.time / 1000) : c.time);
    const last = toSec(candles[candles.length - 1]!);
    const first = toSec(candles[0]!);
    const ts = chartApi.timeScale();
    if (r.seconds === "all") {
      // Every real bar; fitContent would also fit the future time scale.
      ts.setVisibleLogicalRange({ from: 0, to: candles.length - 1 + 6 });
      return;
    }
    const from =
      r.seconds === "ytd" ? Date.UTC(new Date(last * 1000).getUTCFullYear(), 0, 1) / 1000 : last - r.seconds;
    // The visible range is chart time: convert with this (active) pane's
    // own clock, not the last-active pane's global shift.
    ts.setVisibleRange({ from: chartClockFor(chartApi).to(Math.max(from, first)) as Time, to: chartClockFor(chartApi).to(last) as Time });
  }, [chartApi, t.candles, t.replayCandles, t.timeframe]);
  useEffect(() => {
    // Runs again whenever new bars land, until the requested span is shown.
    if (!pendingRange.current) return;
    const id = window.requestAnimationFrame(applyRange);
    return () => window.cancelAnimationFrame(id);
  }, [applyRange]);

  const goTo = (timeSec: number) => {
    if (!chartApi) return;
    const ts = chartApi.timeScale();
    const vis = ts.getVisibleRange();
    const half = vis ? ((vis.to as number) - (vis.from as number)) / 2 : 86_400 * 30;
    const at = chartClockFor(chartApi).to(timeSec);
    ts.setVisibleRange({ from: (at - half) as Time, to: (at + half) as Time });
  };

  // ── Header actions
  const navigateChart = (action: ChartNavigationAction) => {
    if (action === "reset") {
      window.dispatchEvent(new Event(RESET_VIEW_EVENT));
      return;
    }
    const ts = chartApi?.timeScale();
    const r = ts?.getVisibleLogicalRange();
    if (!ts || !r) return;
    const span = r.to - r.from;
    const pan = { panLeft: -0.2, panRight: 0.2, zoomIn: 0, zoomOut: 0 }[action];
    const zoom = { panLeft: 1, panRight: 1, zoomIn: 0.7, zoomOut: 1 / 0.7 }[action];
    const mid = (r.from + r.to) / 2 + span * pan;
    const half = (span / 2) * zoom;
    ts.setVisibleLogicalRange({ from: mid - half, to: mid + half });
  };

  // ── Chart snapshot (TradingView's client snapshot: download / copy the image)
  const snapshotLegendRef = useRef<(() => LegendLine[]) | null>(null);
  const snapshotCanvas = (composeSnapshot: typeof import("../lib/chart-snapshot.ts").composeSnapshot): HTMLCanvasElement | null => {
    if (!chartApi) return null;
    const bg = chartApi.options().layout.background;
    const background = (bg.type === "solid" ? bg.color : bg.topColor) ?? "#ffffff";
    const dark = isDarkColor(background);
    // "Created with TradingView-Clone, Oct 27, 2026 09:13 UTC+8": the time in the chart's zone.
    const now = new Date();
    const date = `${now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")} ${utcOffsetLabel()}`;
    return composeSnapshot(chartApi, {
      header: [`Created with ${hosted ? "Axionex" : "OpenCharts"}, ${date}`],
      legend: snapshotLegendRef.current?.() ?? [],
      colors: dark
        ? { background, border: "#2b2b2b", text: "#dbdbdb" }
        : { background, border: "#ebebeb", text: "#000000" },
      brand: hosted ? "Axionex" : "OpenCharts",
    });
  };
  const snapshot = (action: "download" | "copy") => {
    void import("../lib/chart-snapshot.ts").then(({ composeSnapshot, downloadSnapshot, snapshotFileName, copySnapshotImage }) => {
      const canvas = snapshotCanvas(composeSnapshot);
      if (!canvas) return;
      if (action === "download") downloadSnapshot(canvas, snapshotFileName(t.selectedSymbol));
      else void copySnapshotImage(canvas).then((ok) => ok && toast.info("Chart image copied to clipboard 👍", ""));
    }).catch(() => toast.info("Chart snapshot unavailable", ""));
  };
  // Layout menu: the charted bars as CSV (time, open, high, low, close, volume).
  const downloadChartData = () => {
    const rows = t.replayCandles ?? t.candles ?? [];
    if (rows.length === 0) {
      toast.info("No chart data to download yet", "");
      return;
    }
    const toSec = (c: { time: number }) => (c.time > 1e12 ? Math.floor(c.time / 1000) : c.time);
    const lines = rows.map((c) =>
      [new Date(toSec(c) * 1000).toISOString(), c.open, c.high, c.low, c.close, c.volume ?? ""].join(","),
    );
    const blob = new Blob([["time,open,high,low,close,volume", ...lines].join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${t.selectedSymbol.replace(":", "_")}_${t.timeframe}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Chart data downloaded", `${rows.length} bars`);
  };
  const snapshotRef = useRef(snapshot);
  useEffect(() => {
    snapshotRef.current = snapshot;
  });
  // TradingView's hotkeys: Mod + Alt + S downloads, Mod + Shift + S copies,
  // Alt + S copies a link (which needs image hosting: Oops here).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyS" || isTextInput(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.altKey && !e.shiftKey) snapshotRef.current("download");
      else if (mod && e.shiftKey && !e.altKey) snapshotRef.current("copy");
      else if (e.altKey && !mod && !e.shiftKey) notAvailable("Copy link");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.();
  };

  // Price-alert manager: persisted definitions and real in-session quote triggers.
  const addAlert = useCallback((price?:number) => {
    setAlertDraft(d=>({price:typeof price==="number"&&Number.isFinite(price)&&price>0?price:undefined,symbol:t.selectedSymbol,request:d.request+1}));
    setAlertPanelOpen(true);
  }, [t.selectedSymbol]);

  const setIndicators = useCallback(
    (next: IndicatorType[]) => {
      for (const type of next) if (!t.activeIndicators.includes(type)) t.toggleIndicator(type);
      for (const type of t.activeIndicators) if (!next.includes(type)) t.toggleIndicator(type);
    },
    [t],
  );

  // ── Replay
  const toggleReplay = () => {
    if (replayOn) {
      replay.exit();
      return;
    }
    if (!replay.canStart) {
      toast.warning("Bar replay", "The chart has no bars to replay yet.");
      return;
    }
    t.setDrawingTool("none");
    replay.open();
  };
  // A start can fail (no bars loaded yet — e.g. an instrument the feed has
  // no history for): say so instead of silently leaving the picker open.
  const startReplayAt = (s: number) => {
    if (!replay.profilesReady) {
      replay.refreshProfiles();
      toast.warning("Bar replay", "Connect to load your paper profiles, then try again.");
      return;
    }
    void replay.startAt(s).then((result) => {
      if (result === "started") window.dispatchEvent(new Event(RESET_VIEW_EVENT));
      else if (result === "locked") toast.warning("Bar replay", "Finish the replay in the other tab first.");
      else toast.warning("Bar replay", "Could not start at that bar — its candles are not loaded yet.");
    }).catch(() => toast.warning("Bar replay", "Could not initialize the replay account."));
  };
  const candleSec = (i: number) => {
    // First / random start from the replay's own series, so they can land on
    // a scroll-loaded bar too — not just the deep-load window.
    const rows = t.replaySourceCandles ?? t.candles;
    const c = rows?.[i];
    return c ? (c.time > 1e12 ? Math.floor(c.time / 1000) : c.time) : null;
  };
  const replayFirst = () => {
    const s = candleSec(0);
    if (s != null) {
      startReplayAt(s);
    }
  };
  const replayRandom = () => {
    const n = (t.replaySourceCandles ?? t.candles)?.length ?? 0;
    if (n < 2) return;
    // Anywhere but the very start and the last stretch: context before, bars after.
    const s = candleSec(Math.floor(n * (0.05 + Math.random() * 0.85)));
    if (s != null) {
      startReplayAt(s);
    }
  };

  // ── Market orders from the legend's SELL / BUY boxes
  const marketOrder = (side: "BUY" | "SELL") => {
    if (replay.mode === "running") {
      const r = replay.order(side, 1);
      if (r.ok) toast.success(`${side === "BUY" ? "Bought" : "Sold"} 1`, `Filled at ${r.price.toFixed(t.pipDigits)}`);
      else toast.error("Order rejected", r.error);
      return;
    }
    if (!t.activeAccountId) {
      toast.warning("No account", "The paper account is still loading.");
      return;
    }
    const input: PlaceOrderInput = {
      accountId: t.activeAccountId,
      symbol: t.selectedSymbol,
      side,
      type: "MARKET",
      quantity: 1,
    };
    if (t.oneClick) {
      void t.submitOrderDirect(input).then(()=>{t.onOrderSuccess();changeDraft(EMPTY_DRAFT_EXITS);}).catch(() => undefined);
    } else {
      t.requestOrderConfirmation({ ...input, _submit: () => t.submitOrderDirect(input) });
    }
  };

  // ── Keyboard: TradingView's page-level shortcuts
  const keyStateRef = useRef({ replay, t, search, indicatorsOpen, alertPanelOpen, shortcutsOpen, paperOpen, orderOpen, replayPanelOpen });
  const chartApiRef = useRef<IChartApi | null>(null);
  useEffect(() => {
    keyStateRef.current = { replay, t, search, indicatorsOpen, alertPanelOpen, shortcutsOpen, paperOpen, orderOpen, replayPanelOpen };
    chartApiRef.current = chartApi;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingTarget(e.target) || keyStateRef.current.search.open || document.querySelector(".nexus-command-palette")) return;
      const r = keyStateRef.current.replay;
      const historyKey = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (historyKey === "z" || historyKey === "y")) {
        if (document.querySelector('[role="dialog"], [role="menu"]')) return;
        e.preventDefault();
        if (historyKey === "y" || e.shiftKey) keyStateRef.current.t.redoDrawing();
        else keyStateRef.current.t.undoDrawing();
        return;
      }
      if (hosted && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        if (document.querySelector('[role="dialog"], [role="menu"]')) return;
        e.preventDefault();
        setCommandsOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && r.mode === "running") {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          r.toggle();
          return;
        }
        if (e.key === "ArrowRight") {
          e.preventDefault();
          r.step(1);
          return;
        }
      }
      if (e.key === "Escape" && r.mode === "picking") {
        r.exit();
        return;
      }
      if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "KeyA") {
        e.preventDefault(); addAlert(); return;
      }
      if (e.altKey && !e.shiftKey && e.code === "KeyR") {
        // Alt+R: reset the chart view (time scale, and price scale back to auto).
        e.preventDefault();
        window.dispatchEvent(new Event(RESET_VIEW_EVENT));
        return;
      }
      // Typing a digit opens the Change interval box, prefilled with that
      // digit (TradingView) — never while typing in a field, while search
      // is open, or while another dialog or menu is open.
      if (!e.ctrlKey && !e.metaKey && !e.altKey && /^[0-9]$/.test(e.key)) {
        const s = keyStateRef.current;
        if (s.search.open || s.indicatorsOpen || s.alertPanelOpen || s.shortcutsOpen || s.paperOpen || s.orderOpen || s.replayPanelOpen) return;
        if (document.querySelector('[role="dialog"], [role="menu"]')) return;
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(CHANGE_INTERVAL_EVENT, { detail: { initialValue: e.key } }));
        return;
      }
      // Start typing a ticker anywhere on the page to search for it — but
      // never while another dialog or menu is open: a letter typed in the
      // gap before the Change interval box focuses its input (e.g. the "M"
      // of a fast "3M") must not pop Symbol Search on top of it.
      if (!e.ctrlKey && !e.metaKey && !e.altKey && /^[a-z]$/i.test(e.key)) {
        if (document.querySelector('[role="dialog"], [role="menu"]')) return;
        e.preventDefault();
        setSearch({ open: true, query: e.key.toUpperCase(), mode: "change" });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [hosted, addAlert]);

  // Resizable panels use one cancellable pointer session. Keep the old keys
  // for compatibility with existing saved workspaces and embedded consumers.
  const [sideWidth, setSideWidth] = useState(initialLayout.sideWidth);
  // Restore-aware resize (fix 2): the last user-chosen side width, so a
  // viewport widen restores the width a narrow viewport squeezed out
  // instead of keeping (and persisting) the clamped narrow value.
  const lastWideSideWidthRef = useRef(initialLayout.sideWidth);
  const sideWidthRef = useRef(sideWidth);
  useEffect(() => {
    sideWidthRef.current = sideWidth;
  }, [sideWidth]);
  const resizeCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => resizeCleanup.current?.(), []);
  useEffect(() => {
    let prevViewportWidth = window.innerWidth;
    const clamp = () => {
      const viewportWidth = window.innerWidth;
      const next = nextSideWidthOnResize(sideWidthRef.current, lastWideSideWidthRef.current, prevViewportWidth, viewportWidth);
      prevViewportWidth = viewportWidth;
      lastWideSideWidthRef.current = next.lastWide;
      setSideWidth(next.width);
      setBottomHeight(h => clampBottomHeight(h, window.innerHeight));
    };
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, []);
  useEffect(() => {
    const save = () => {
      safeStorage.setJSON(WORKSPACE_LAYOUT_KEY, { mode: workspaceMode, sideWidth, bottomHeight });
      safeStorage.setItem(SIDE_W_KEY, String(sideWidth));
      safeStorage.setItem(BOTTOM_H_KEY, String(bottomHeight));
      // Mirror to the cloud row, but never echo the just-read values
      // back: the mount run writes exactly what the blob already holds.
      const prefs = getChartPreferencesFromStorage();
      if (prefs.workspaceMode !== workspaceMode || prefs.sideWidth !== String(sideWidth) || prefs.bottomHeight !== String(bottomHeight)) {
        updateChartPreferences({ workspaceMode, sideWidth: String(sideWidth), bottomHeight: String(bottomHeight) });
      }
      lastWrittenLayoutRef.current = JSON.stringify({ mode: workspaceMode, sideWidth, bottomHeight });
    };
    const timer = window.setTimeout(save, 160);
    window.addEventListener("pagehide", save);
    return () => { window.clearTimeout(timer); window.removeEventListener("pagehide", save); };
  }, [workspaceMode, sideWidth, bottomHeight]);

  // Apply layout / panes / side-page values that arrive from the cloud
  // (a fresh browser's restore, or another tab) — only when they differ
  // from both the live state and the last value this tab wrote, so our
  // own echo and stale snapshots never clobber a live resize.
  useEffect(() => {
    const refresh = () => {
      const prefs = getChartPreferencesFromStorage();
      const incomingLayout = JSON.stringify({ mode: prefs.workspaceMode, sideWidth: Number(prefs.sideWidth) || 300, bottomHeight: Number(prefs.bottomHeight) || 260 });
      const liveLayout = JSON.stringify({ mode: workspaceMode, sideWidth, bottomHeight });
      if (incomingLayout !== liveLayout && incomingLayout !== lastWrittenLayoutRef.current) {
        const layout = normalizeWorkspaceLayout({ mode: prefs.workspaceMode, sideWidth: Number(prefs.sideWidth) || 300, bottomHeight: Number(prefs.bottomHeight) || 260 }, window.innerWidth, window.innerHeight);
        lastWrittenLayoutRef.current = incomingLayout;
        setFocusMode(layout.mode === "focus");
        setOverview(layout.mode === "overview");
        setSideWidth(layout.sideWidth);
        setBottomHeight(layout.bottomHeight);
      }
      const incomingPage = prefs.sidePage;
      const livePage = sidePage ?? "none";
      if (incomingPage !== livePage) {
        setSidePageState(incomingPage === "none" ? null : incomingPage as SidePage);
      }
      const incomingPanes = parsePanesBlob(prefs.chartPanes);
      {
        // Normalize the incoming panes into the same shape as the live
        // state before comparing (the "single" layout id normalizes to
        // "four-grid", like the initializer does).
        const nextLayoutId = (() => {
          const id = paneLayout(incomingPanes.layout ?? multiLayout).id;
          return id === "single" ? "four-grid" : id;
        })();
        const nextSymbols = Array.isArray(incomingPanes.symbols)
          ? replacePaneSymbol(normalizePaneSymbols(incomingPanes.symbols, t.selectedSymbol), activePane, t.selectedSymbol)
          : visibleSymbols;
        const nextIntervals = Array.isArray(incomingPanes.intervals)
          ? Array.from({ length: 4 }, (_, i) => { const value = incomingPanes.intervals?.[i]; return isTimeframe(value) ? value : t.timeframe; })
          : visibleIntervals;
        const nextActive = Number.isInteger(incomingPanes.active) ? incomingPanes.active! : activePane;
        const nextSync = incomingPanes.sync ? normalizePaneSync(incomingPanes.sync) : paneSync;
        const incomingRaw = JSON.stringify({ layout: nextLayoutId, symbols: nextSymbols, intervals: nextIntervals, active: nextActive, sync: nextSync });
        const livePanes = JSON.stringify({ layout: multiLayout, symbols: visibleSymbols, intervals: visibleIntervals, active: activePane, sync: paneSync });
        if (incomingRaw !== livePanes) {
          if (nextLayoutId !== multiLayout) setMultiLayout(nextLayoutId);
          setPaneSymbols(nextSymbols);
          setPaneIntervals(nextIntervals);
          setActivePane(nextActive);
          setPaneSync(nextSync);
        }
      }
    };
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [workspaceMode, sideWidth, bottomHeight, sidePage, multiLayout, visibleSymbols, visibleIntervals, activePane, paneSync, t.selectedSymbol, t.timeframe]);
  const beginResize = (e: React.PointerEvent, axis: "x" | "y") => {
    if (e.button !== 0) return;
    e.preventDefault();
    resizeCleanup.current?.();
    const handle = e.currentTarget;
    const shell = handle.closest(".nexus-shell");
    shell?.setAttribute("data-panel-resizing", "true");
    const pointer = e.pointerId;
    const initial = axis === "x" ? e.clientX : e.clientY;
    const size = axis === "x" ? sideWidth : bottomHeight;
    const applySize = (next: number) => {
      if (axis === "x") setSideWidth(clampSideWidth(next, window.innerWidth));
      else setBottomHeight(clampBottomHeight(next, window.innerHeight));
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId === pointer) applySize(size + initial - (axis === "x" ? event.clientX : event.clientY));
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancelPointer);
      window.removeEventListener("blur", cancel);
      handle.removeEventListener("lostpointercapture", cancelPointer);
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      shell?.removeAttribute("data-panel-resizing");
      resizeCleanup.current = null;
    };
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      move(event);
      cleanup();
    };
    const cancel = () => { cleanup(); applySize(size); };
    const cancelPointer = (event: Event) => { if ((event as PointerEvent).pointerId === pointer) cancel(); };
    resizeCleanup.current = cleanup;
    handle.setPointerCapture(pointer);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancelPointer);
    window.addEventListener("blur", cancel);
    handle.addEventListener("lostpointercapture", cancelPointer);
  };
  // A finished side drag is the user's chosen width: it becomes the width
  // a later viewport widen restores, replacing any width stashed when the
  // viewport narrowed (beginResize itself is untouched).
  const startSideResize = (e: React.PointerEvent) => {
    const recordDraggedWidth = () => {
      // The final setSideWidth flushes on the pointerup task; read the
      // mirrored width on the next tick, once the effect has run.
      window.setTimeout(() => {
        lastWideSideWidthRef.current = sideWidthRef.current;
      }, 0);
    };
    window.addEventListener("pointerup", recordDraggedWidth, { once: true });
    window.addEventListener("pointercancel", recordDraggedWidth, { once: true });
    beginResize(e, "x");
  };
  const startResize = (e: React.PointerEvent) => beginResize(e, "y");

  const positionsShown = t.chartPrefs.overlayPositionsOnChart;
  const replayPicking = replay.mode === "picking";

  const visibleSidePage = sidePage;
  const sidePageBody = useMemo(() => {
    switch (visibleSidePage) {
      case "watchlist":
        return (
          <WatchlistPage
            selected={t.selectedSymbol}
            symbolInfo={t.symbolInfo}
            onSelect={assignSymbol}
            onPrefetch={t.prefetchSymbol}
            onAdd={() => setSearch({ open: true, query: "", mode: "add" })}
            watchlist={watchlist}
          />
        );
      case "objtree":
        return (
          <PanelBoundary fallback={<PanelLoading />}><ObjectTreePage
            symbol={t.selectedSymbol}
            intervalLabel={intervalShort(t.timeframe).replace(/m$/, "")}
            indicators={t.activeIndicators}
            showVolume={t.chartPrefs.showVolume}
            onRemoveVolume={() => updateChartPreferences({ showVolume: false })}
            onRemoveIndicator={t.removeIndicator}
            showSessionBreaks={t.chartPrefs.sessionBreaks}
            onRemoveSessionBreaks={() => updateChartPreferences({ sessionBreaks: false })}
            drawings={t.drawings}
            onUpdateDrawing={t.updateDrawing}
            onRemoveDrawing={t.removeDrawing}
            onSelectDrawing={(id) => window.dispatchEvent(new CustomEvent(SELECT_DRAWING_EVENT, { detail: id }))}
            bar={crosshairBar}
            intraday={!["1d", "1w"].includes(t.timeframe)}
            subDaily={isIntraday(t.timeframe)}
            // A missing change is unknown, not zero: pass no dayChange so
            // the data window omits the row instead of rendering NaN.
            dayChange={stats && !statsLastKnown && stats.change != null && stats.changePct != null ? { change: stats.change, changePct: stats.changePct } : null}
          /></PanelBoundary>
        );
      default:
        return null;
    }
  }, [assignSymbol, visibleSidePage, t, watchlist, crosshairBar, stats, statsLastKnown]);

  const exportWorkspace = () => {
    const file = createWorkspaceFile({ mode: workspaceMode, sideWidth, bottomHeight }, theme, getChartPreferencesFromStorage());
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "nexus-workspace.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const workspaceCommands: WorkspaceCommand[] = [
    { id: "analysis", title: "Analysis workspace", group: "Layout", keywords: "single chart markets normal", run: () => { changeWorkspaceMode("analysis"); setSidePage("watchlist"); } },
    { id: "focus", title: "Chart focus", group: "Layout", keywords: "fullscreen clean", run: () => changeWorkspaceMode("focus") },
    { id: "overview", title: "Four-market overview", group: "Layout", keywords: "forex EURUSD GBPUSD USDJPY XAUUSD", disabled: replayOn, run: () => changeWorkspaceMode("overview") },
    { id: "symbol", title: "Change instrument", group: "Market", run: () => setSearch({ open: true, query: "", mode: "change" }) },
    { id: "watchlist", title: "Open watchlist", group: "Market", run: () => { setFocusMode(false); setSidePage("watchlist"); } },
    { id: "add", title: "Add watchlist symbols", group: "Market", run: () => setSearch({ open: true, query: "", mode: "add" }) },
    { id: "objects", title: "Object inspector", group: "Analysis", run: () => { setFocusMode(false); setSidePage("objtree"); } },
    { id: "indicators", title: "Indicators", group: "Analysis", run: () => setIndicatorsOpen(true) },
    { id: "settings", title: "Chart settings", group: "Configuration", run: openSettings },
    { id: "reset", title: "Reset chart view", group: "Analysis", hint: "Alt R", run: () => navigateChart("reset") },
    { id: "undo", title: "Undo drawing", group: "Analysis", hint: "Ctrl Z", run: t.undoDrawing },
    { id: "redo", title: "Redo drawing", group: "Analysis", hint: "Ctrl Shift Z", run: t.redoDrawing },
    { id: "alert", title: "Create price alert", group: "Market", run: ()=>addAlert() },
    { id: "replay", title: replayOn ? "Exit replay" : "Start replay", group: "Analysis", run: toggleReplay },
    { id: "paper", title: "Open paper trading", group: "Simulation", disabled: replayOn, run: () => { setFocusMode(false); setPaperOpen(true); setPaperCollapsed(false); } },
    { id: "sync", title: "Cloud synchronization status", group: "Infrastructure", run: () => window.dispatchEvent(new Event("nexus-open-sync")) },
    { id: "theme", title: "Switch appearance", group: "Configuration", run: toggleTheme },
    { id: "keys", title: "Keyboard shortcuts", group: "Configuration", hint: "Ctrl /", run: () => setShortcutsOpen(true) },
    { id: "export-workspace", title: "Export workspace", group: "Layout", keywords: "download appearance layout", run: exportWorkspace },
    { id: "import-workspace", title: "Import workspace", group: "Layout", keywords: "restore appearance layout", run: () => setWorkspaceImportOpen(true) },
    { id: "layout-reset", title: "Reset panel dimensions", group: "Layout", run: () => { const next = clampSideWidth(300, window.innerWidth); lastWideSideWidthRef.current = next; setSideWidth(next); setBottomHeight(clampBottomHeight(260, window.innerHeight)); } },
  ];

  return (
    <div data-focus={hosted && focusMode} className={`flex h-full overflow-hidden bg-background text-foreground${hosted ? " nexus-shell" : ""}`}>
      <ActivePriceAlarm />
      {/* Layout v2 — the app rail (far left, full height): the menu, panel
          switches, trading actions and session live here. The top bar is
          just the market bar, and the chart owns the viewport. The rail
          keeps the hosted nav's class + aria-label so its locators survive. */}
      <nav className="nexus-utility-rail nexus-workspace-rail ax-app-rail" data-ax-rail="app" aria-label="Workspace panels">
        <div role="group" aria-label="Menu" className="axionex-rail-group">
          <MainMenu compact hosted={hosted} dark={theme === "dark"} onToggleTheme={toggleTheme} onShortcuts={() => setShortcutsOpen(true)} onSettings={openSettings} />
        </div>
        <div role="group" aria-label="Inspectors" className="axionex-rail-group">
          <button type="button" title="Markets / Watchlist" aria-label="Markets" aria-pressed={!focusMode && sidePage === "watchlist"} onClick={() => { setFocusMode(false); setSidePage(!focusMode && sidePage === "watchlist" ? null : "watchlist"); }}><Bookmark size={22} strokeWidth={1.4}/></button>
          <button type="button" title="Objects / Data window" aria-label="Objects" aria-pressed={!focusMode && sidePage === "objtree"} onPointerEnter={() => { void loadObjectTree().catch(() => undefined); }} onFocus={() => { void loadObjectTree().catch(() => undefined); }} onClick={() => { setFocusMode(false); setSidePage(!focusMode && sidePage === "objtree" ? null : "objtree"); }}><Layers size={22} strokeWidth={1.4}/></button>
        </div>
        <div role="group" aria-label="Trading actions" className="axionex-rail-group">
          <button type="button" title="Alerts" aria-label="Alerts" data-alert-toggle="" aria-pressed={alertPanelOpen} onClick={() => alertPanelOpen ? setAlertPanelOpen(false) : addAlert()}><AlarmClock size={22} strokeWidth={1.4}/></button>
          <button type="button" title="Paper trading" aria-label="Paper trading" disabled={replayOn} aria-pressed={showPaper} onPointerEnter={warmTradePanels} onFocus={warmTradePanels} onClick={togglePaper}><Wallet size={21} strokeWidth={1.4}/></button>
          <button type="button" title="Order ticket" aria-label="Order ticket" disabled={replayOn} aria-pressed={showOrder} onPointerEnter={warmTradePanels} onFocus={warmTradePanels} onClick={toggleOrder}><ArrowLeftRight size={21} strokeWidth={1.4}/></button>
        </div>
        <div role="group" aria-label="Workspace tools" className="axionex-rail-group">
          <button type="button" title={focusMode ? "Exit focus" : "Chart focus"} aria-label={focusMode ? "Exit focus" : "Focus"} aria-pressed={focusMode} onClick={() => changeWorkspaceMode(focusMode ? "analysis" : "focus")}><Focus size={22} strokeWidth={1.4}/></button>
          <button type="button" title="Workspace commands (Ctrl + K)" aria-label="Open workspace commands" aria-pressed={commandsOpen} onClick={() => setCommandsOpen((v) => !v)}><Command size={21} strokeWidth={1.4}/></button>
        </div>
        <div role="group" aria-label="Session" className="axionex-rail-group">
          <button type="button" title="Chart settings" aria-label="Chart settings" onClick={toggleSettings}><Settings size={21} strokeWidth={1.4}/></button>
          {hosted && <OwnerProfile compact onSettings={openSettings} />}
        </div>
      </nav>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <div className={`ax-topbar flex h-10 shrink-0 items-center bg-card${hosted ? " nexus-chart-toolbar nexus-unified-toolbar" : ""}`}>
        {/* The mobile commands button is the mobile route to the
            watchlist/inspector (command palette → "Open watchlist"); it
            renders in dev too, not only hosted. */}
        <button type="button" className="nexus-mobile-commands" title="Workspace commands (Ctrl + K)" aria-label="Open workspace commands" aria-pressed={commandsOpen} onClick={() => setCommandsOpen((v) => !v)}><Command size={18}/></button>
        <TopToolbar
          hosted={hosted}
          showProfile={!hosted}
          showFeedStatus={!hosted}
          symbol={t.selectedSymbol}
          timeframe={t.timeframe}
          onTimeframe={t.setTimeframe}
          pinnedIntervals={pinnedIntervals.intervals}
          onTogglePinnedInterval={pinnedIntervals.toggle}
          lastPrice={titlePrice}
          changePct={currentStats?.changePct}
          digits={t.pipDigits}
          onOpenSymbolSearch={() => setSearch({ open: true, query: "", mode: "change" })}
          onOpenIndicators={() => setIndicatorsOpen(true)}
          activeIndicators={t.activeIndicators}
          onSetIndicators={setIndicators}
          activePlugins={t.activePlugins}
          onTogglePlugin={t.togglePlugin}
          onSetPlugins={t.setPlugins}
          onAddAlert={()=>addAlert()}
          replayOn={replayOn}
          onToggleReplay={toggleReplay}
          onUndo={t.undoDrawing}
          onRedo={t.redoDrawing}
          canUndo={t.canUndoDrawing}
          canRedo={t.canRedoDrawing}
          onOpenSettings={toggleSettings}
          onFullscreen={fullscreen}
          overviewOn={overviewOn}
          paneLayout={activeLayout.id}
          onPaneLayout={choosePaneLayout}
          paneSync={paneSync}
          onPaneSync={togglePaneSync}
          onToggleOverview={() => {
            if (replayOn) return;
            choosePaneLayout(overview ? "single" : multiLayout);
          }}
          onSnapshot={snapshot}
          onDownloadChartData={downloadChartData}
          tradeOpen={showOrder}
          onToggleTrade={togglePaper}
          feedCurrentSource={activeProvider}
          onFeedSourceClick={(source) => setSearch({ open: true, query: "", mode: "change", source })}
        />
        {/* Layout v2: the market bar keeps only the quote health (the menu
            lives in the app rail, the feed lights + sync chip in the
            status bar, the profile at the rail's foot). */}
        <WorkspaceHealth symbol={t.selectedSymbol} provider={activeProvider} category={t.symbolInfo?.category} timestamp={quote?.timestamp} delayed={currentStats?.delayed} replay={replayOn} />
        <ChangeIntervalBox symbol={t.selectedSymbol} onTimeframe={t.setTimeframe} />
      </div>

      {/* The feed-status lights live in the status bar now (layout v2) —
          no separate strip row. */}
      <HistoryShortfallBanner shortfall={t.historyShortfall} engineState={{ inFlight: t.historyLoading, cooldownMs: t.historyCooldownMs }} />

      {/* ── Body: full-bleed chart with floating tools + overlay drawers ── */}
      <div className={`relative flex min-h-0 flex-1${hosted ? " nexus-workspace-body" : ""}`}>
        <div className="nexus-chart-stack flex min-w-0 flex-1 flex-col">
          <div className="nexus-chart-surface ax-chart-surface relative flex min-h-[200px] flex-1 flex-col overflow-hidden bg-card">
            {/* Layout v2 — the drawing tools float over the chart in a
                collapsible card instead of a fixed dock column, so the
                chart spans the full body width. */}
            <div className={`ax-floating-tools absolute left-2 top-[88px] z-20 hidden md:block${toolsOpen ? " bottom-2 pointer-events-none" : ""}`}>
              {toolsOpen ? (
                <div className="flex h-full max-h-[600px] w-[52px] pointer-events-auto flex-col overflow-hidden rounded-[var(--settings-radius)] border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[var(--shadow-popover)]">
                  <button type="button" title="Collapse drawing tools" aria-label="Collapse drawing tools" onClick={() => setToolsOpen(false)} className="flex h-7 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"><ChevronUp className="h-4 w-4" strokeWidth={1.5} /></button>
                  <div className="min-h-0 flex-1">
                    <LeftToolbar
                      drawingTool={t.drawingTool}
                      onDrawingTool={t.setDrawingTool}
                      favorites={drawingFavorites.favorites}
                      onToggleFavorite={drawingFavorites.toggle}
                      cursorMode={t.chartPrefs.cursorMode}
                      onCursorMode={selectCursor}
                      magnetMode={t.chartPrefs.magnetMode}
                      onMagnetMode={(m) => updateChartPreferences({ magnetMode: m })}
                      stayInDrawingMode={t.chartPrefs.stayInDrawingMode}
                      onToggleStayInDrawingMode={() => updateChartPreferences({ stayInDrawingMode: !t.chartPrefs.stayInDrawingMode })}
                      drawings={t.drawings}
                      onUpdateDrawing={t.updateDrawing}
                      onClearDrawings={t.clearDrawings}
                      indicatorCount={t.activeIndicators.length}
                      onClearIndicators={t.clearIndicators}
                      positionsShown={positionsShown}
                      onTogglePositions={() => updateChartPreferences({ overlayPositionsOnChart: !positionsShown })}
                      onZoomIn={() => navigateChart("zoomIn")}
                    />
                  </div>
                </div>
              ) : (
                <button type="button" title="Drawing tools" aria-label="Open drawing tools" onClick={() => setToolsOpen(true)} className="flex h-10 w-10 items-center justify-center rounded-[var(--settings-radius)] border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--text-secondary)] shadow-[var(--shadow-popover)] hover:text-[var(--text-primary)]"><Wrench className="h-[18px] w-[18px]" strokeWidth={1.5} /></button>
              )}
            </div>
            <div className={overviewOn ? `grid min-h-0 flex-1 ${activeLayout.grid} gap-[4px] overflow-hidden bg-background` : "flex min-h-0 flex-1 flex-col"}>
            {displayedSlots.map(index=>{
              const active=index===activePane;
              const symbol=visibleSymbols[index]!;
              const tf=visibleIntervals[index]!;
              return <div key={index} data-pane-index={index} data-pane-active={active?"true":"false"} data-pane-symbol={symbol} data-pane-timeframe={tf} className={`relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-card ${overviewOn?paneSpan(activeLayout.id,index):"flex-1"} ${replayPicking?"cursor-crosshair":""}`} onPointerDownCapture={()=>{if(!active)activatePane(index);}}>
                {overviewOn&&<div className="flex h-6 shrink-0 items-center justify-between gap-1 border-b border-border bg-card px-2 text-[11px]">
                  <button type="button" aria-label={"Select chart "+(index+1)} onClick={()=>activatePane(index)} className="min-w-0 truncate font-medium">Chart {index+1} · {symbol.replace(/^.*:/,"")} · {tf}</button>
                  <button type="button" aria-label={"Change symbol in chart "+(index+1)} onClick={()=>{activatePane(index);setSearch({open:true,query:"",mode:"change"});}} className="shrink-0 px-1 text-muted-foreground hover:text-foreground">Change symbol</button>
                </div>}
                <div className="relative min-h-0 flex-1 overflow-hidden">
                  <PanelBoundary fallback={<div className="bg-card flex-1" />}><ParallelChartPane
                    index={index} active={active} symbol={symbol} timeframe={tf} dark={theme==="dark"} multi={overviewOn}
                    terminal={t} registerApi={registerPaneApi} settingsOpen={settingsOpen} onSettingsOpenChange={setSettingsOpen}
                    snapshotLegendRef={snapshotLegendRef}
                    onAddAlert={addAlert}
                    onMarketOrder={marketOrder}
                    draftExits={orderOpen && !replayOn && !focusMode ? draftExits : undefined}
                    onDraftExitDrag={(field,value)=>changeDraft({...draftExits,[field]:String(value)})}
                    replayPicking={replayPicking} onReplayPick={startReplayAt}
                    onCrosshairBar={sidePage==="objtree"?setCrosshairBar:undefined}
                    tradingConnected={paperOpen||orderOpen||replay.mode==="running"}
                  /></PanelBoundary>
                  {active&&<FavoriteDrawingToolbar
                    favorites={drawingFavorites.favorites}
                    onMoveFavorite={drawingFavorites.move}
                    drawingTool={t.drawingTool}
                    onDrawingTool={t.setDrawingTool}
                    cursorMode={t.chartPrefs.cursorMode}
                    onCursorMode={selectCursor}
                  />}
                </div>
                {overviewOn&&active&&<div className="pointer-events-none absolute inset-0 z-20 ring-1 ring-inset ring-[var(--accent-primary)]" />}
              </div>;
            })}
            </div>
            {replayOn && (
              <ReplayToolbarRow
                replay={replay}
                timeframe={t.timeframe}
                onTimeframe={t.setTimeframe}
                onFirst={replayFirst}
                onRandom={replayRandom}
                onDate={(s) => {
                  startReplayAt(s);
                }}
              />
            )}
            <ChartControlsBar onGoTo={goTo} canNavigate={chartApi !== null} onNavigate={navigateChart} navigationButtons={t.chartPrefs.navigationButtons} paneButtons={t.chartPrefs.paneButtons} onRange={onRange} timeframe={t.timeframe} />
          </div>

          <PanelMotion hosted={hosted} open={showBottom || collapsedBar} axis="y" size={showBottom ? bottomHeight : 40} className="axionex-bottom-motion">
            <div className="nexus-bottom-panel relative flex shrink-0 flex-col bg-card" style={{ height: collapsedBar ? 40 : bottomHeight }}>
              {collapsedBar ? (replayOn ? <ReplayTradingBar onOpen={() => setReplayPanelOpen(true)} /> : <PaperTradingBar onOpen={() => setPaperCollapsed(false)} />) : <>
              <div
                onPointerDown={startResize}
                // TradingView's bottom-widgetbar handle: the 4px gutter, ns-resize.
                className="nexus-resize-y absolute top-0 left-0 right-0 z-10 h-[4px] cursor-ns-resize"
                role="separator" aria-orientation="horizontal" aria-label="Resize bottom panel" aria-valuenow={bottomHeight} tabIndex={0}
                onDoubleClick={() => setBottomHeight(clampBottomHeight(260, window.innerHeight))}
                onKeyDown={e => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); setBottomHeight(h => clampBottomHeight(h + (e.key === "ArrowUp" ? 16 : -16), window.innerHeight)); } }}
              />
              <PanelBoundary fallback={<PanelLoading />}>{replayOn ? (
                <ReplayTradingPanel replay={replay} digits={t.pipDigits} onCollapse={() => setReplayPanelOpen(false)} />
              ) : (
                <PaperTradingPanel
                  account={t.account}
                  positions={t.positions}
                  orders={t.orders}
                  accountId={t.activeAccountId}
                  onClosePosition={(id) => t.closePosition(id)}
                  onEditPosition={(p) => t.editPosition(p)}
                  onCancelOrder={(id) => t.cancelOrder(id)}
                  onEditOrder={(o) => t.editOrder(o)}
                  onBuy={() => marketOrder("BUY")}
                  onSell={() => marketOrder("SELL")}
                  onMinimize={() => setPaperCollapsed(true)}
                  onMaximize={() => setBottomHeight(Math.round(window.innerHeight * 0.6))}
                />
              )}</PanelBoundary>
              </>}
            </div>
          </PanelMotion>
        </div>

        {/* Layout v2 — the order ticket overlays the chart's right edge
            (a drawer), so the chart keeps its full width when it opens. */}
        <div className="ax-drawer ax-drawer-order absolute inset-y-0 right-0 z-40 hidden md:block">
        <PanelMotion hosted={hosted} open={showOrder} axis="x" size={318} className="axionex-order-motion">
          <div className="nexus-order-surface h-full hidden shrink-0 overflow-hidden md:block">
            <PanelBoundary fallback={<PanelLoading />}><OrderTicketPanel
              key={t.selectedSymbol}
              draftExits={draftExits}
              onDraftExits={changeDraft}
              symbol={t.selectedSymbol}
              tick={t.tick}
              tickSize={t.symbolInfo?.tickSize || 0.01}
              accountId={t.activeAccountId}
              onPlace={(input) => {
                void t.submitOrderDirect(input).then(t.onOrderSuccess).catch(() => undefined);
              }}
              onClose={() => setOrderOpen(false)}
            /></PanelBoundary>
          </div>
        </PanelMotion>
        </div>

        {/* Layout v2 — the inspector is a drawer overlaying the chart's
            right edge (it slides over the chart instead of reserving a
            column); when the order drawer is open it shifts left by the
            order drawer's width. The mobile bottom-sheet behaviour is
            unchanged. */}
        <div
          className={`nexus-inspector ax-drawer ax-drawer-inspector absolute inset-y-0 right-0 z-30 hidden md:block${showOrder ? " ax-drawer-offset" : ""}`}
          data-mobile-open={mobileInspectorOpen && !!sidePage && !focusMode}
          data-empty={!sidePage || (hosted && focusMode)}
          style={
            mobileInspectorOpen && !!sidePage && !focusMode && mobileSheetHeight != null
              ? { height: mobileSheetHeight }
              : undefined
          }
        >
          <PanelMotion hosted={hosted} open={!!sidePage && (!hosted || !focusMode)} axis="x" size={sideWidth} className="axionex-inspector-motion">
            <>
              {/* TradingView's widgetbar handle: a 5px ew-resize strip over the gutter. */}
              <div
                onPointerDown={startSideResize}
                className="nexus-resize-x absolute left-0 top-0 z-10 h-full w-[5px] cursor-ew-resize"
                role="separator" aria-orientation="vertical" aria-label="Resize watchlist panel" aria-valuenow={sideWidth} tabIndex={0}
                onDoubleClick={() => { const next = clampSideWidth(300, window.innerWidth); lastWideSideWidthRef.current = next; setSideWidth(next); }}
                onKeyDown={e => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); const next = clampSideWidth(sideWidthRef.current + (e.key === "ArrowLeft" ? 16 : -16), window.innerWidth); lastWideSideWidthRef.current = next; setSideWidth(next); } }}
              />
              <div className="nexus-inspector-panel flex flex-col overflow-hidden bg-card" style={{ width: sideWidth }}>
                {mobileInspectorOpen && (
                  <>
                    {/* Mobile sheet drag handle: drag the top edge to resize
                        the sheet, like TradingView's mobile panel. */}
                    <div
                      role="separator"
                      aria-orientation="horizontal"
                      aria-label="Resize inspector sheet"
                      title="Drag to resize"
                      onPointerDown={beginMobileSheetResize}
                      className="flex h-[12px] shrink-0 cursor-ns-resize touch-none items-center justify-center"
                    >
                      <span className="h-[4px] w-[40px] rounded-full bg-border" />
                    </div>
                    <div className="axionex-inspector-bar">
                      <span>{visibleSidePage === "watchlist" ? "Markets" : "Objects"}</span>
                      <button type="button" aria-label="Close inspector" onClick={() => setMobileInspectorOpen(false)}><X size={17} /></button>
                    </div>
                  </>
                )}
                {/* Layout (redesign/layout-brain): the dock gets an identity.
                    Until now the only sign of which page was open was the
                    far-right rail's active state; the panel now names itself
                    (Markets / Objects) and can be closed from here. Hidden
                    on mobile, where the sheet bar already does this job. */}
                {visibleSidePage && (
                  <div className="ax-inspector-header hidden h-9 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3 md:flex">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                      {visibleSidePage === "watchlist" ? "Markets" : "Objects"}
                    </span>
                    <button type="button" aria-label="Close panel" title="Close panel" onClick={() => setSidePage(null)} className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]">
                      <X size={15} />
                    </button>
                  </div>
                )}
                <div className="axionex-panel-page min-h-0 flex-1 overflow-hidden" key={visibleSidePage}>{sidePageBody}</div>
              </div>
            </>
          </PanelMotion>
        </div>
      </div>

      <ShellStatusBar
        provider={activeProvider}
        quoteTimestamp={quote?.timestamp}
        syncLabel={cloudSync.state === "supabase" ? "Cloud acked" : cloudSync.state === "saving" ? "Saving…" : cloudSync.state === "local" ? "Local" : cloudSync.state === "offline" ? "Local / retry" : cloudSync.state === "retrying" ? "Retrying…" : cloudSync.state === "attention" ? "Needs attention" : "Sync issue"}
        theme={theme}
        onToggleTheme={toggleTheme}
        statusCluster={hosted ? (<>
          <div className="nexus-command-feeds"><FeedStatusStrip compact currentSource={activeProvider} onSourceClick={(source) => setSearch({ open: true, query: "", mode: "change", source })} /></div>
          <button type="button" className="nexus-sync-chip" title={cloudSync.detail} onClick={() => window.dispatchEvent(new Event("nexus-open-sync"))}><i data-state={cloudSync.state} />{cloudSync.state === "supabase" ? "Cloud acked" : cloudSync.state === "saving" ? "Saving…" : cloudSync.state === "local" ? "Local" : cloudSync.state === "offline" ? "Local / retry" : cloudSync.state === "retrying" ? "Retrying…" : cloudSync.state === "attention" ? "Needs attention" : "Sync issue"}</button>
        </>) : undefined}
      />
      </div>
      <PanelBoundary fallback={null}>
      {alertPanelOpen && <CreateAlertPanel key={`${t.selectedSymbol}:${alertDraft.request}`} open={alertPanelOpen} onClose={() => setAlertPanelOpen(false)} symbol={t.selectedSymbol} price={(alertDraft.symbol===t.selectedSymbol?alertDraft.price:undefined) ?? titlePrice} digits={t.pipDigits} />}
      {search.open && <SymbolSearchDialog
        key={search.mode}
        open={search.open}
        initialQuery={search.query}
        initialSource={search.source}
        currentSource={activeProvider}
        title={search.mode === "add" ? "Add symbols" : "Symbol Search"}
        multiAdd={search.mode === "add"}
        addedSymbols={watchlist.symbols}
        onClose={() => setSearch((s) => ({ ...s, open: false }))}
        onPick={(s) => { if (search.mode === "add") { watchlist.add(s); } else { assignSymbol(s); setSearch(prev => ({ ...prev, open: false })); } }}
      />}
      {indicatorsOpen && <IndicatorsDialog
        open={indicatorsOpen}
        sessionBreaksActive={t.chartPrefs.sessionBreaks}
        onToggleSessionBreaks={() => updateChartPreferences({ sessionBreaks: !t.chartPrefs.sessionBreaks })}
        volumeActive={t.chartPrefs.showVolume}
        onToggleVolume={() => updateChartPreferences({ showVolume: !t.chartPrefs.showVolume })}
        onSelectProfile={(type) => {
          t.setDrawingTool(type);
          setIndicatorsOpen(false);
        }}
        onClose={() => setIndicatorsOpen(false)}
      />}
      </PanelBoundary>
      {commandsOpen && <PanelBoundary fallback={null}><WorkspaceCommands open={commandsOpen} onClose={() => setCommandsOpen(false)} commands={workspaceCommands} /></PanelBoundary>}
      {workspaceImportOpen && <PanelBoundary fallback={null}><WorkspaceImportDialog onClose={() => setWorkspaceImportOpen(false)} onApply={file => {
        const layout = normalizeWorkspaceLayout(file.layout, window.innerWidth, window.innerHeight);
        updateChartPreferences(file.appearance);
        setTheme(file.theme);
        changeWorkspaceMode(layout.mode);
        setSideWidth(layout.sideWidth);
        setBottomHeight(layout.bottomHeight);
        setWorkspaceImportOpen(false);
      }} /></PanelBoundary>}
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <NotAvailableDialog />
    </div>
  );
}

/** The collapsed "Replay Trading" bar TradingView shows under the chart during replay. */
function ReplayTradingBar({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="flex h-[40px] shrink-0 items-center rounded-t-[4px] bg-card pl-3 pr-2 text-[14px]">
      <button type="button" onClick={onOpen} className="flex h-[32px] items-center gap-2 rounded px-2 hover:bg-secondary">
        <Rewind className="h-[18px] w-[18px]" strokeWidth={1.25} />
        Replay Trading
        <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
      </button>
      <div className="flex-1" />
      <button type="button" title="Open panel" onClick={onOpen} className="flex h-[32px] w-[32px] items-center justify-center rounded hover:bg-secondary">
        <ChevronUp className="h-5 w-5" strokeWidth={1.25} />
      </button>
      <button type="button" title="Maximize panel" onClick={onOpen} className="flex h-[32px] w-[32px] items-center justify-center rounded hover:bg-secondary">
        <Maximize2 className="h-[18px] w-[18px]" strokeWidth={1.25} />
      </button>
    </div>
  );
}

/** The minimized Paper Trading panel: its tab bar alone. */
function PaperTradingBar({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="flex h-[40px] shrink-0 items-center rounded-t-[4px] bg-card pl-3 pr-2 text-[14px]">
      <button type="button" onClick={onOpen} className="flex h-[32px] items-center gap-2 rounded px-2 hover:bg-secondary">
        Paper Trading
        <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
      </button>
      <div className="flex-1" />
      <button type="button" title="Open panel" onClick={onOpen} className="flex h-[32px] w-[32px] items-center justify-center rounded hover:bg-secondary">
        <ChevronUp className="h-5 w-5" strokeWidth={1.25} />
      </button>
    </div>
  );
}

/** The terminal menu holds appearance, shortcuts, settings, and credits. */
function MainMenu({
  hosted,
  dark,
  onToggleTheme,
  onShortcuts,
  onSettings,
  compact,
}: {
  hosted: boolean;
  dark: boolean;
  onToggleTheme: () => void;
  onShortcuts: () => void;
  onSettings: () => void;
  // Compact (layout v2): the menu trigger lives in the 43px app rail, so
  // the trigger shrinks to rail width and drops the chevron.
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={compact ? "flex w-[36px] shrink-0 justify-center" : hosted ? "axionex-menu" : "flex w-[52px] shrink-0 justify-center"}>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        className="min-w-[260px]"
        trigger={
          <button
            type="button"
            title="Open menu"
            aria-label="Open menu"
            onClick={() => setOpen((v) => !v)}
            className={`group flex h-[38px] items-center justify-center${compact ? " w-[36px]" : " w-[52px]"}`}
          >
            {hosted ? (
              compact ? (
                <img src="/axionex-mark.svg" width="28" height="28" alt="Axionex" />
              ) : (
                <><img src="/axionex-mark.svg" width="28" height="28" alt="Axionex" /><ChevronDown size={11} /></>
              )
            ) : (
              <span className="flex h-[34px] w-[34px] items-center justify-center rounded group-hover:bg-secondary">
                <Menu className="h-[22px] w-[22px]" strokeWidth={1.4} />
              </span>
            )}
          </button>
        }
      >
        {/* Same row geometry as the menu items (32px tall, text at 12px,
            10px at the right): the old 36px / 16px row sat proud of the
            plate's other rows. */}
        <div className="flex h-8 items-center justify-between pl-3 pr-[10px] text-[14px]">
          Dark theme
          <Switch checked={dark} onChange={onToggleTheme} />
        </div>
        <MenuDivider />
        <MenuItem onClick={() => { onSettings(); setOpen(false); }}>Chart settings</MenuItem>
        <MenuItem hint="Ctrl + /" onClick={() => { onShortcuts(); setOpen(false); }}>
          Keyboard shortcuts
        </MenuItem>
        <MenuDivider />
        <a
          href="https://www.tradingview.com/"
          target="_blank"
          rel="noopener noreferrer"
          className="block px-3 py-2 text-xs text-muted-foreground underline underline-offset-2 hover:bg-secondary hover:text-foreground"
        >
          TradingView Lightweight Charts™ © 2025 TradingView, Inc.
        </a>
      </Popover>
    </div>
  );
}

const SHORTCUTS: [string, string][] = [
  ["Symbol search", "Type a letter"],
  ["Change interval", "Type a number"],
  ["Workspace commands", "Ctrl + K"],
  ["Keyboard shortcuts", "Ctrl + /"],
  ["Reset chart view", "Alt + R"],
  ["Trend line", "Alt + T"],
  ["Horizontal line", "Alt + H"],
  ["Vertical line", "Alt + V"],
  ["Fib retracement", "Alt + F"],
  ["Rectangle", "Alt + Shift + R"],
  ["Undo / redo", "Ctrl + Z / Ctrl + Shift + Z (or Ctrl + Y)"],
  ["Copy / paste / duplicate drawing", "Ctrl + C / V / D"],
  ["Bar replay: play / pause", "Shift + ↓"],
  ["Bar replay: forward", "Shift + →"],
  ["Bar replay: cancel select bar", "Esc"],
];

function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} title="Keyboard shortcuts" onClose={onClose} width={520}>
      <div className="overflow-y-auto border-t border-border px-5 py-3">
        {SHORTCUTS.map(([what, keys]) => (
          <div key={what} className="flex h-9 items-center justify-between text-[14px]">
            <span>{what}</span>
            <kbd className="rounded bg-pill px-2 py-0.5 text-[13px]">{keys}</kbd>
          </div>
        ))}
      </div>
    </Modal>
  );
}

/** True for a dark colour (#rgb / #rrggbb / rgb(a)). */
function isDarkColor(color: string): boolean {
  let r = 255;
  let g = 255;
  let b = 255;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (hex) {
    const h = hex[1]!.length === 3 ? hex[1]!.replace(/./g, (c) => c + c) : hex[1]!;
    [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  } else {
    const m = /rgba?\(([^)]+)\)/i.exec(color);
    if (m) [r, g, b] = m[1]!.split(",").map((v) => parseFloat(v)) as [number, number, number];
  }
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

/** Typing in a field keeps its own keys. */
function isTextInput(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

/** Shell status bar (new layout): the live clock moves out of the chart
 * footer to the bottom of the shell, with the feed source and sync state
 * beside it — one 28px hairline-divided strip on the sunken surface, same
 * pastel tokens and tabular numerals as the rest of the shell. */
function ShellStatusBar({ provider, quoteTimestamp, syncLabel, theme, onToggleTheme, statusCluster }: {
  provider: string | null;
  quoteTimestamp?: number;
  syncLabel: string;
  theme: string;
  onToggleTheme: () => void;
  // Layout v2: the feed lights + sync chip move out of the top bar into
  // the status bar's right end. When present, the chip carries the sync
  // state, so the plain sync label is omitted.
  statusCluster?: ReactNode;
}) {
  const clock = useLocalClock();
  return (
    <div className="ax-statusbar flex h-[28px] shrink-0 items-center gap-4 border-t border-[var(--border-hairline)] bg-[var(--surface-sunken)] px-3 text-[12px] tabular-nums text-[var(--text-muted)]">
      <span className="text-[var(--text-secondary)]">{clock}</span>
      <span className="hidden items-center gap-1.5 sm:flex">
        <span className="ax-live-dot inline-block h-[7px] w-[7px] rounded-full bg-[var(--feed-online)]" />
        {provider} · {quoteTimestamp ? "Live" : "Awaiting quote"}
      </span>
      {statusCluster ? (
        <span className="ml-auto flex items-center gap-2">{statusCluster}</span>
      ) : (
        <span className="ml-auto text-[var(--text-secondary)]">{syncLabel}</span>
      )}
      <button type="button" onClick={onToggleTheme} title="Switch appearance" className="flex items-center gap-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
        {theme === "dark" ? <Moon size={13} aria-hidden /> : <Sun size={13} aria-hidden />}
        {theme === "dark" ? "Dark" : "Light"}
      </button>
    </div>
  );
}
