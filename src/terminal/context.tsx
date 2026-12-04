import { useQueryClient } from "@tanstack/react-query";
import { warmPanels } from "../lib/warm-panels.ts";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useIsFeedConnected } from "../components/ConnectionIndicator.tsx";
import { TerminalContext, type TerminalContextValue } from "./use-terminal.ts";
import { useChartDrawings } from "../hooks/useChartDrawings.ts";
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
  useChartPreferences,
} from "../hooks/useChartPreferences.ts";
import { useTradeSound } from "../hooks/useTradeSound.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import type { ActiveIndicator, IndicatorSettings, IndicatorType } from "../lib/indicators.ts";
import type { CreateJournalEntryInput, UpdateJournalEntryInput } from "../services/api.ts";
import { api } from "../services/api.ts";
import { loadIndicatorSettings, saveIndicatorSettings, SYNC_REMOTE_EVENT } from "../services/persistence.ts";
import { prefsScope, recordWritten } from "../services/revisions.ts";
import { canSyncToSupabase, supabasePrefs } from "../services/supabase.ts";
import { workspaceKey, workspaceScope } from "../services/workspace-scope.ts";
import {
  useCancelOrder,
  useChartHistoryState,
  queryKeys,
  useCloseAllPositions,
  useClosePosition,
  useCreateJournalEntry,
  useDeleteJournalEntry,
  useJournalEntries,
  useOrders,
  usePositions,
  useSymbols,
  useUpdateJournalEntry,
} from "../services/queries.ts";
import type { Order, PlaceOrderInput, Position, Symbol } from "../services/schemas.ts";
import { useTradingStore } from "../services/store.tsx";
import { toast } from "../services/toast.ts";
import {
  type DrawingTool,
  type MagnetMode,
  isTimeframe,
  type Timeframe,
} from "../pages/trading/constants.ts";
import { getPipDigits } from "../pages/trading/utils.ts";
import { getAdapter } from "../adapter/registry.ts";
import type { LiveMarketData } from "../market/composite.ts";
import type { ClosedTrade } from "../replay/paper.ts";
import { mergeReplayCandles, useReplay, type HistoricalExtra } from "../replay/useReplay.ts";
import { readChartUrl, writeLastSymbol } from "../routing.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPref,
  writeSyncedPref,
} from "../lib/syncedPrefs.ts";
import type { ReplayTradeEvent } from "./use-terminal.ts";

const OrderConfirmDialog = lazy(() => import("../components/trading-dialogs/OrderConfirmDialog.tsx").then((m) => ({ default: m.OrderConfirmDialog })));
const OrderModifyDialog = lazy(() => import("../components/trading-dialogs/OrderModifyDialog.tsx").then((m) => ({ default: m.OrderModifyDialog })));
const PositionModifyDialog = lazy(() => import("../components/trading-dialogs/PositionModifyDialog.tsx").then((m) => ({ default: m.PositionModifyDialog })));

/**
 * Shared terminal state.
 *
 * Everything the panels need — the charted symbol and timeframe, candles,
 * drawings, indicators, positions, orders and the actions that change them —
 * lives here rather than in one page component. That is what makes the panels
 * mountable on their own: an application can render just `<Chart />`, or a
 * chart beside its own order form, instead of taking the whole terminal.
 *
 * Layout belongs to whoever composes the panels, so no panel sizes, tab
 * selections or visibility flags are kept here.
 */

type ConfirmOrderState =
  | (PlaceOrderInput & { _submit: () => Promise<unknown>; stopPrice?: number })
  | null;

/** Chart position ids for the replay's paper positions: `replay:<ticket>`. */
const REPLAY_POSITION_PREFIX = "replay:";

const CLOSE_LABEL: Record<string, string> = { sl: "Stop loss", tp: "Take profit" };

function notifyReplayCloses(trades: ClosedTrade[]): void {
  for (const t of trades) {
    const pnl = `${t.pnl >= 0 ? "+" : "−"}${Math.abs(t.pnl).toFixed(2)}`;
    const title = `${CLOSE_LABEL[t.reason] ?? "Closed"} hit`;
    const detail = `${t.side === "BUY" ? "Long" : "Short"} ${t.volume} closed at ${t.exitPrice} (${pnl})`;
    if (t.pnl >= 0) toast.success(title, detail);
    else toast.warning(title, detail);
  }
}

/** Entry and exit markers for the replay's trades that lie inside the bars shown. */
function replayMarkers(snap: NonNullable<ReturnType<typeof useReplay>["snapshot"]>): ReplayTradeEvent[] {
  const { firstTime, cursorTime, symbol } = snap.state;
  const iso = (sec: number) => new Date(sec * 1000).toISOString();
  const out: ReplayTradeEvent[] = [];
  for (const t of snap.trades) {
    if (t.symbol !== symbol || t.exitTime < firstTime || t.entryTime > cursorTime) continue;
    out.push(
      { id: `e${t.ticket}`, type: "entry", timestamp: iso(t.entryTime), symbolName: t.symbol, side: t.side, price: t.entryPrice, pnl: null },
      { id: `x${t.ticket}`, type: "exit", timestamp: iso(t.exitTime), symbolName: t.symbol, side: t.side, price: t.exitPrice, pnl: t.pnl },
    );
  }
  for (const p of snap.positions) {
    out.push({ id: `e${p.ticket}`, type: "entry", timestamp: iso(p.time), symbolName: p.symbol, side: p.side, price: p.priceOpen, pnl: null });
  }
  return out;
}

/** Stored timeframe for a symbol, or the 15m default. */
function readStoredTimeframe(symbol: string): Timeframe {
  const saved = safeStorage.getItem(workspaceKey(`tf_${symbol}`));
  return isTimeframe(saved) ? saved : "15m";
}

function getErrorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message?: string }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return "Request failed";
}

/** How many bars to request once the first paint has landed. */
function deepLimitFor(timeframe: Timeframe): number {
  switch (timeframe) {
    case "1m":
      return 3_000;
    case "5m":
      return 5_000;
    case "15m":
      return 12_000;
    case "30m":
      return 8_000;
    case "1h":
      return 8_000;
    case "4h":
      return 4_000;
    case "1d":
      return 2_000;
    case "1w":
      return 520;
    default:
      return 5_000;
  }
}

export function TerminalProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  // Field by field: subscribing to the whole store re-rendered the terminal
  // (and everything under it) on every tick of every symbol.
  const selectedSymbol = useTradingStore((s) => s.selectedSymbol);
  const selectStoreSymbol = useTradingStore((s) => s.setSelectedSymbol);
  const [paneInterval,setPaneInterval]=useState<{symbol:string;timeframe:Timeframe}|null>(null);
  const setSelectedSymbol=useCallback((symbol:string)=>{setPaneInterval(null);selectStoreSymbol(symbol);},[selectStoreSymbol]);
  const activatePaneSymbol=useCallback((symbol:string,tf:Timeframe)=>{setPaneInterval({symbol,timeframe:tf});selectStoreSymbol(symbol);},[selectStoreSymbol]);
  const updateTick = useTradingStore((s) => s.updateTick);
  const activeAccountId = useTradingStore((s) => s.activeAccountId);

  // ── Timeframe, held per symbol so switching reads the stored one in render
  // The URL's ?interval= applies to the symbol the page opened on.
  const [timeframeBySymbol, setTimeframeBySymbol] = useState<Partial<Record<string, Timeframe>>>(
    () => {
      const url = readChartUrl();
      return url.timeframe ? { [selectedSymbol]: url.timeframe } : {};
    },
  );
  const timeframe: Timeframe =
    (paneInterval?.symbol===selectedSymbol?paneInterval.timeframe:undefined) ?? timeframeBySymbol[selectedSymbol] ?? readStoredTimeframe(selectedSymbol);
  // Per-symbol timeframe stays in the workspace's offline cache and
  // follows the owner across devices through its chart_preferences row.
  const symbolTimeframeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!canSyncToSupabase()) return;
    const scope = workspaceScope();
    const key = workspaceKey(`tf_${selectedSymbol}`, scope);
    const before = safeStorage.getItem(key);
    let cancelled = false;
    void supabasePrefs.lookup(selectedSymbol).then((row) => {
      if (cancelled || workspaceScope() !== scope || safeStorage.getItem(key) !== before || !row) return;
      recordWritten(prefsScope(selectedSymbol), row.revision, row.prefs);
      if (row.deleted_at) return;
      const tf = typeof row.prefs?.timeframe === "string" ? row.prefs.timeframe : null;
      if (!tf || !isTimeframe(tf)) return;
      const local = readStoredTimeframe(selectedSymbol);
      if (tf === local) return;
      setTimeframeBySymbol((prev) => ({ ...prev, [selectedSymbol]: tf }));
      safeStorage.setItem(key, tf);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedSymbol]);
  const setTimeframe = useCallback(
    (tf: Timeframe) => {
      if(paneInterval?.symbol===selectedSymbol)setPaneInterval({symbol:selectedSymbol,timeframe:tf});
      setTimeframeBySymbol((prev) => ({ ...prev, [selectedSymbol]: tf }));
      const scope = workspaceScope();
      safeStorage.setItem(workspaceKey(`tf_${selectedSymbol}`, scope), tf);
      if (canSyncToSupabase()) {
        if (symbolTimeframeTimerRef.current) clearTimeout(symbolTimeframeTimerRef.current);
        const symbol = selectedSymbol;
        symbolTimeframeTimerRef.current = setTimeout(() => {
          if (workspaceScope() === scope) {
            void supabasePrefs.save(symbol, { timeframe: tf });
          }
        }, 800);
      }
    },
    [selectedSymbol,paneInterval],
  );

  // A bare /chart/ reopens the last symbol, as TradingView does. The
  // first run is skipped: it would echo the startup symbol (possibly the
  // default) into the prefs blob and look like a local edit to the cloud
  // merge. Later symbol changes are real user choices and sync.
  const lastSymbolWrittenRef = useRef(false);
  useEffect(() => {
    if (!lastSymbolWrittenRef.current) {
      lastSymbolWrittenRef.current = true;
      return;
    }
    writeLastSymbol(selectedSymbol);
  }, [selectedSymbol]);

  // ── Chart configuration
  const chartPrefs = useChartPreferences();
  const [indicators, setIndicators] = useState<ActiveIndicator[]>([]);
  const activeIndicators = useMemo(() => indicators.map(({ type }) => type), [indicators]);

  // Indicator settings persist through the central persistence layer
  // (Supabase `indicator_settings` when signed in, local cache otherwise),
  // keyed per symbol. The initial list is restored once on mount; later
  // changes are debounce-saved under the symbol being viewed. The loaded
  // guard stops the empty initial list from overwriting saved settings
  // before the load completes.
  const indicatorsLoadedRef = useRef(false);
  const selectedSymbolRef = useRef(selectedSymbol);
  useEffect(() => {
    selectedSymbolRef.current = selectedSymbol;
  });
  const applySavedIndicators = useCallback(
    (saved: { type: string; settings: Record<string, unknown>; hidden?: boolean }[]) => {
      if (!saved.length) return;
      setIndicators(
        saved.map((s) => {
          const params: Record<string, number> = {};
          for (const [k, v] of Object.entries(s.settings)) {
            if (typeof v === "number") params[k] = v;
          }
          return {
            type: s.type as IndicatorType,
            settings: { params, hidden: s.hidden } satisfies IndicatorSettings,
          };
        }),
      );
    },
    [],
  );
  useEffect(() => {
    let cancelled = false;
    void loadIndicatorSettings(selectedSymbol).then((saved) => {
      if (cancelled) return;
      applySavedIndicators(saved);
      indicatorsLoadedRef.current = true;
    });
    return () => {
      cancelled = true;
    };
    // Mount only: the list is per-symbol in storage, but the session keeps
    // one list across symbol switches (like TradingView).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A mount-only load goes stale when another tab (or device, via sync)
  // changes the indicator settings: re-read them on remote-change events
  // instead of keeping the first load forever.
  useEffect(() => {
    const onRemote = (ev: Event) => {
      const detail = (ev as CustomEvent<{ table?: string | null; poll?: boolean }>).detail;
      if (detail?.table !== "indicator_settings" && !detail?.poll) return;
      if (!indicatorsLoadedRef.current) return;
      void loadIndicatorSettings(selectedSymbolRef.current).then((saved) => {
        applySavedIndicators(saved);
      });
    };
    window.addEventListener(SYNC_REMOTE_EVENT, onRemote);
    return () => window.removeEventListener(SYNC_REMOTE_EVENT, onRemote);
  }, [applySavedIndicators]);
  useEffect(() => {
    if (!indicatorsLoadedRef.current) return;
    const symbol = selectedSymbolRef.current;
    const timer = setTimeout(() => {
      void saveIndicatorSettings(
        symbol,
        indicators.map((ind) => ({
          type: ind.type,
          settings: { ...(ind.settings.params ?? {}), hidden: ind.settings.hidden },
          hidden: ind.settings.hidden,
        })),
      );
    }, 800);
    return () => clearTimeout(timer);
  }, [indicators]);
  const toggleIndicator = useCallback((type: IndicatorType) => {
    setIndicators((prev) =>
      prev.some((indicator) => indicator.type === type)
        ? prev.filter((indicator) => indicator.type !== type)
        : [...prev, { type, settings: {} }],
    );
  }, []);
  const updateIndicator = useCallback((type: IndicatorType, settings: IndicatorSettings) => {
    setIndicators((prev) => prev.map((indicator) =>
      indicator.type === type ? { type, settings: { ...indicator.settings, ...settings } } : indicator,
    ));
  }, []);
  const removeIndicator = useCallback((type: IndicatorType) => {
    setIndicators((prev) => prev.filter((indicator) => indicator.type !== type));
  }, []);
  const clearIndicators = useCallback(() => setIndicators([]), []);

  // Active plugins are read through the live chart preferences, not a
  // mount-once snapshot: another tab (or a template apply) that changes
  // them must show up here instead of reverting on the next render.
  // "session-breaks" is no longer an activePlugins entry — it is driven by
  // the sessionBreaks chart pref (Settings → Session breaks). The toggle
  // flips the pref; the list exposed below is synthesised from it.
  const activePlugins = chartPrefs.activePlugins;
  const togglePlugin = useCallback((id: string) => {
    if (id === "session-breaks") {
      updateChartPreferences({ sessionBreaks: !chartPrefs.sessionBreaks });
      return;
    }
    const latest = getChartPreferencesFromStorage().activePlugins;
    const next = latest.includes(id) ? latest.filter((p) => p !== id) : [...latest, id];
    updateChartPreferences({ activePlugins: next });
  }, [chartPrefs.sessionBreaks]);
  const setPlugins = useCallback((ids: string[]) => {
    updateChartPreferences({ activePlugins: ids });
  }, []);
  // The list consumers see: session-breaks reflects the sessionBreaks pref,
  // not the stored list (a stale stored entry is filtered out).
  const activePluginsExposed = useMemo(
    () => [
      ...activePlugins.filter((id) => id !== "session-breaks"),
      ...(chartPrefs.sessionBreaks ? ["session-breaks"] : []),
    ],
    [activePlugins, chartPrefs.sessionBreaks],
  );
  const cycleMagnetMode = useCallback(() => {
    const order: MagnetMode[] = ["none", "weak", "strong"];
    const next = order[(order.indexOf(chartPrefs.magnetMode) + 1) % order.length] ?? "none";
    updateChartPreferences({ magnetMode: next });
  }, [chartPrefs.magnetMode]);

  // ── Drawings
  const [drawingTool, setDrawingTool] = useState<DrawingTool>("none");
  const {
    drawings,
    addDrawing,
    updateDrawing,
    updateDrawings,
    removeDrawing,
    removeDrawings,
    clearDrawings,
    undo: undoDrawing,
    redo: redoDrawing,
    canUndo: canUndoDrawing,
    canRedo: canRedoDrawing,
  } = useChartDrawings(selectedSymbol, timeframe);

  // ── Trading preferences
  // The owner gate remounts this terminal when the account changes. A
  // device-wide opt-in must never enable immediate execution for that owner.
  const [oneClickKey] = useState(() => {
    const scope = workspaceScope();
    if (!scope && import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1") return null;
    return workspaceKey("oneClickTrading", scope);
  });
  const [oneClick, setOneClick] = useState(() => {
    // The cloud row wins; the owner-scoped per-device key is the fallback
    // (and the one-time legacy source adopted on sign-in).
    const synced = readSyncedPref("terminalOneClick");
    if (synced === "true") return true;
    if (synced === "false") return false;
    return !!oneClickKey && safeStorage.getItem(oneClickKey) === "true";
  });
  const toggleOneClick = useCallback(() => {
    const next = !oneClick;
    if (!oneClickKey || !safeStorage.setItem(oneClickKey, String(next))) {
      // Turning it off in this session is safe even when storage is down.
      if (!next) setOneClick(false);
      toast.error("One-click preference could not be saved", "Browser storage is unavailable.");
      return;
    }
    writeSyncedPref("terminalOneClick", String(next));
    setOneClick(next);
  }, [oneClick, oneClickKey]);
  // A cloud restore on a fresh browser lands after this provider first
  // read the toggle — pick it up when the prefs blob changes.
  useEffect(() => {
    const refresh = () => {
      const synced = readSyncedPref("terminalOneClick");
      if (synced !== "true" && synced !== "false") return;
      setOneClick((prev) => (prev === (synced === "true") ? prev : synced === "true"));
    };
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  const { muted: soundMuted, toggleMute: toggleSoundMute, playTradeSound } = useTradeSound();

  // No analytics: a library must not ship telemetry into the host's bundle.
  // Hosts that want to track fills can listen for "order.filled" on their own
  // adapter's trading.subscribe().
  const onOrderSuccess = useCallback(() => {
    playTradeSound();
  }, [playTradeSound]);

  // ── Dialogs, owned here so any composition of panels gets them
  const [modifyingPosition, setModifyingPosition] = useState<Position | null>(null);
  const [modifyingOrder, setModifyingOrder] = useState<Order | null>(null);
  const [confirmOrder, setConfirmOrder] = useState<ConfirmOrderState>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);

  const { data: symbols = [] } = useSymbols();
  const isFeedConnected = useIsFeedConnected(selectedSymbol);
  const symbolInfo = symbols.find((s) => s.name === selectedSymbol) as Symbol | undefined;

  // Prime the active symbol with a fresh snapshot on switch so bid/ask appears
  // without waiting for the next tick.
  useEffect(() => {
    let cancelled = false;
    void api
      .getTick(selectedSymbol)
      .then((snapshot) => {
        if (cancelled || !snapshot) return;
        updateTick(
          selectedSymbol,
          Number(snapshot.bid),
          Number(snapshot.ask),
          typeof snapshot.timestamp === "number" ? snapshot.timestamp : Date.now(),
          snapshot.priceBasis,
          snapshot.source,
        );
      })
      .catch(() => {
        // Ignore snapshot misses; the stream remains authoritative.
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSymbol, updateTick]);

  const invalidateTrading = useCallback(() => {
    if (!activeAccountId) return;
    queryClient.invalidateQueries({ queryKey: ["orders", activeAccountId] });
    queryClient.invalidateQueries({ queryKey: ["positions", activeAccountId] });
  }, [activeAccountId, queryClient]);

  // Single submit path for the flows that bypass the usePlaceOrder mutation.
  // Toasts the reason and rethrows so callers can skip their success effects.
  const submitOrderDirect = useCallback(
    async (input: PlaceOrderInput) => {
      try {
        const order = await api.placeOrder(input);
        invalidateTrading();
        return order;
      } catch (err) {
        toast.error("Order Failed", getErrorMessage(err));
        throw err;
      }
    },
    [invalidateTrading],
  );

  const modifyLivePositionLevels = useCallback(
    async (positionId: string, mods: { takeProfit?: number | null; stopLoss?: number | null }) => {
      if (!isFeedConnected) {
        toast.warning(
          "No Data Feed",
          "Cannot modify positions while disconnected from the data feed",
        );
        invalidateTrading();
        return;
      }
      try {
        await api.modifyPosition(positionId, mods);
        const field = mods.takeProfit !== undefined ? "TP" : "SL";
        const price = mods.takeProfit !== undefined ? mods.takeProfit : mods.stopLoss;
        toast.success(`${field} Updated`, `${field} set to ${price}`);
        invalidateTrading();
      } catch (err) {
        toast.error("Modify Failed", getErrorMessage(err));
        invalidateTrading();
      }
    },
    [invalidateTrading, isFeedConnected],
  );

  // Chart context-menu orders always route through the confirm dialog, so a
  // stray right-click can never place one directly.
  const quickOrder = useCallback(
    (side: "BUY" | "SELL", type: "LIMIT" | "STOP", price: number) => {
      if (!activeAccountId) {
        toast.warning("No Account", "Select an account before placing orders");
        return;
      }
      const input: PlaceOrderInput = {
        accountId: activeAccountId,
        symbol: selectedSymbol,
        side,
        type,
        quantity: 1,
        ...(type === "LIMIT" ? { price } : { stopPrice: price }),
      };
      setConfirmOrder({ ...input, _submit: () => submitOrderDirect(input) });
    },
    [activeAccountId, selectedSymbol, submitOrderDirect],
  );

  // ── Candles: small first paint, deeper history a beat later
  const chartKey = `${selectedSymbol}:${timeframe}`;
  const firstPaintCandleLimit = useMemo(
    () => (typeof window !== "undefined" && window.innerWidth < 768 ? 500 : 400),
    [],
  );
  const { data: history, loading: historyLoading } = useChartHistoryState(selectedSymbol, timeframe, firstPaintCandleLimit, deepLimitFor(timeframe));
  useEffect(() => {
    const md = getAdapter().marketData as Partial<LiveMarketData>;
    md.setPrimaryHistoryView?.(selectedSymbol, timeframe);
  }, [selectedSymbol, timeframe]);
  const candles = useMemo(() => history?.candles ?? [], [history?.candles]);
  const confirmedCandles = candles.length === 0 ? null : candles;
  const historyShortfall = history?.metadata.historyShortfall ?? null;
  const historyCooldownMs = history?.metadata.historyCooldownMs ?? null;

  // ── Bar replay (browser-only, CheapTrader-style paper account)
  // Scroll-loaded history lives here, not in the chart panel, so the replay
  // can start on it too: the panel owns the loading, the context owns the
  // bars, and the merge below is the replay's series.
  const [historicalExtra, setHistoricalExtra] = useState<HistoricalExtra>({
    view: chartKey,
    bars: [],
  });
  // Scroll-loaded bars belong to exactly one symbol/timeframe view. The
  // render-time view filter hides a previous view's bars, but switching back
  // (15m → 1h → 15m) used to resurrect the stale 15m bars on top of the
  // fresh 15m deep load, re-processing an overlapping range (issue #18).
  // Clear them when the view changes; the current view's scroll-back
  // re-accumulates from its own loader.
  useEffect(() => {
    // Async so the mutation happens after commit rather than in the body.
    const id = setTimeout(() => setHistoricalExtra({ view: chartKey, bars: [] }), 0);
    return () => clearTimeout(id);
  }, [chartKey]);
  // The bars a replay may start on: the loaded candles plus any older bars
  // the user scroll-loaded for this view. Without the extra bars, picking
  // one of them would start the replay at the oldest loaded bar instead —
  // the wrong (much later) bar, with no warning. A running replay rebases
  // onto the extended series the same way (see useReplay).
  const replaySourceCandles = useMemo(
    () => mergeReplayCandles(historicalExtra, chartKey, confirmedCandles),
    [historicalExtra, chartKey, confirmedCandles],
  );
  const replay = useReplay({
    symbol: selectedSymbol,
    timeframe,
    candles: replaySourceCandles,
    contractSize: symbolInfo?.contractSize || 1,
    onClosed: notifyReplayCloses,
  });
  const isReplaying = replay.mode === "running";
  const prefetchSymbol = useCallback((symbol: string) => {
    if (isReplaying || symbol === selectedSymbol || document.hidden || navigator.onLine === false) return;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (connection?.saveData || connection?.effectiveType?.endsWith("2g")) return;
    const md = getAdapter().marketData as Partial<LiveMarketData>;
    const tf = timeframeBySymbol[symbol] ?? readStoredTimeframe(symbol);
    const cached = queryClient.getQueryState([...queryKeys.market.candles(symbol, tf), firstPaintCandleLimit]);
    if (cached?.status === "success" && Date.now() - cached.dataUpdatedAt < 30_000) return;
    return md.prefetchChartHistory?.({ symbol, timeframe: tf, limit: firstPaintCandleLimit });
  }, [isReplaying, selectedSymbol, timeframeBySymbol, firstPaintCandleLimit, queryClient]);
  const chartHasHistory = candles.length > 0;
  useEffect(() => {
    if (!chartHasHistory || isReplaying || import.meta.env.VITE_NEXUS_OWNER_ACCESS !== "1") return;
    // Warm the four main FX views only after the current chart has painted.
    // Idle scheduling and the composite's per-key limits protect foreground work.
    return warmPanels(["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX_IDC:XAUUSD"]
      .filter(symbol => symbol !== selectedSymbol)
      .map(symbol => () => Promise.resolve(prefetchSymbol(symbol))));
  }, [chartHasHistory, isReplaying, selectedSymbol, prefetchSymbol]);
  const replayCandles = replay.snapshot?.candles ?? null;
  const replayTradeEvents = useMemo(
    () => (replay.snapshot ? replayMarkers(replay.snapshot) : undefined),
    [replay.snapshot],
  );
  const replayPositions = useMemo<Position[]>(
    () =>
      (replay.snapshot?.positions ?? []).map((p) => ({
        id: `${REPLAY_POSITION_PREFIX}${p.ticket}`,
        accountId: "replay",
        symbolName: p.symbol,
        side: p.side === "BUY" ? "LONG" : "SHORT",
        quantity: p.volume,
        entryPrice: p.priceOpen,
        currentPrice: replay.snapshot?.price,
        unrealizedPnl: p.pnl,
        margin: 0,
        contractSize: p.contractSize,
        openedAt: new Date(p.time * 1000).toISOString(),
        takeProfit: p.tp || null,
        stopLoss: p.sl || null,
      })),
    [replay.snapshot],
  );

  // SL/TP drags on the chart reach the paper account while replaying.
  const replayModify = replay.modifyPosition;
  const modifyPositionLevels = useCallback(
    async (positionId: string, mods: { takeProfit?: number | null; stopLoss?: number | null }) => {
      if (!positionId.startsWith(REPLAY_POSITION_PREFIX)) {
        await modifyLivePositionLevels(positionId, mods);
        return;
      }
      const ticket = Number(positionId.slice(REPLAY_POSITION_PREFIX.length));
      const r = replayModify(ticket, mods.stopLoss, mods.takeProfit);
      if (!r.ok) toast.error("Modify Failed", r.error);
    },
    [modifyLivePositionLevels, replayModify],
  );

  const { data: positions = [] } = usePositions(activeAccountId);
  const { data: orders = [] } = useOrders(activeAccountId);
  const positionPnl = useMemo(
    () => positions.reduce((sum, position) => sum + (position.unrealizedPnl || 0), 0),
    [positions],
  );
  // In replay the chart shows the paper account's positions, not the live ones.
  const chartPositions = !chartPrefs.overlayPositionsOnChart
    ? []
    : isReplaying
      ? replayPositions
      : positions;
  const chartOrders = chartPrefs.overlayPositionsOnChart && !isReplaying ? orders : [];

  const { data: journalData, isLoading: journalLoading } = useJournalEntries(activeAccountId);
  const createJournalMutation = useCreateJournalEntry();
  const updateJournalMutation = useUpdateJournalEntry();
  const deleteJournalMutation = useDeleteJournalEntry();

  const createJournal = useCallback(
    (data: CreateJournalEntryInput) =>
      createJournalMutation.mutate(data, {
        onSuccess: () => toast.success("Journal", "Entry saved"),
        onError: (err: unknown) => toast.error("Journal", getErrorMessage(err)),
      }),
    [createJournalMutation],
  );
  const updateJournal = useCallback(
    (id: string, data: UpdateJournalEntryInput) =>
      updateJournalMutation.mutate(
        { id, accountId: activeAccountId ?? "", ...data },
        {
          onSuccess: () => toast.success("Journal", "Entry updated"),
          onError: (err: unknown) => toast.error("Journal", getErrorMessage(err)),
        },
      ),
    [activeAccountId, updateJournalMutation],
  );
  const deleteJournal = useCallback(
    (id: string) =>
      deleteJournalMutation.mutate(
        { id, accountId: activeAccountId ?? "" },
        {
          onSuccess: () => toast.success("Journal", "Entry deleted"),
          onError: (err: unknown) => toast.error("Journal", getErrorMessage(err)),
        },
      ),
    [activeAccountId, deleteJournalMutation],
  );

  // ── Position and order actions, so a standalone table can act on its own
  const closePositionMutation = useClosePosition();
  const closeAllMutation = useCloseAllPositions();
  const cancelOrderMutation = useCancelOrder();

  const requireTradingReady = useCallback((): string | null => {
    if (!activeAccountId) {
      toast.warning("No Account", "Select an account first");
      return null;
    }
    if (!isFeedConnected) {
      toast.warning("No Data Feed", "Cannot trade while disconnected from the data feed");
      return null;
    }
    return activeAccountId;
  }, [activeAccountId, isFeedConnected]);

  const closePosition = useCallback(
    (positionId: string, quantity?: number) => {
      const accountId = requireTradingReady();
      if (!accountId || closePositionMutation.isPending) return;
      closePositionMutation.mutate(
        { positionId, accountId, ...(quantity != null ? { quantity } : {}) },
        {
          onSuccess: () =>
            toast.success(
              quantity != null ? "Partial Close" : "Position Closed",
              quantity != null ? `Closed ${quantity} lot(s)` : "Position has been closed",
            ),
          onError: (err: unknown) => toast.error("Close Failed", getErrorMessage(err)),
        },
      );
    },
    [closePositionMutation, requireTradingReady],
  );

  const closeAllPositions = useCallback(() => {
    const accountId = requireTradingReady();
    if (!accountId || closeAllMutation.isPending) return;
    closeAllMutation.mutate(accountId, {
      onSuccess: () => toast.success("Positions Closed", "All positions have been closed"),
      onError: (err: unknown) => toast.error("Close All Failed", getErrorMessage(err)),
    });
  }, [closeAllMutation, requireTradingReady]);

  const cancelOrder = useCallback(
    (orderId: string) => {
      const accountId = requireTradingReady();
      if (!accountId || cancelOrderMutation.isPending) return;
      cancelOrderMutation.mutate(
        { orderId, accountId },
        {
          onSuccess: () => toast.info("Order Cancelled", "Pending order has been cancelled"),
          onError: (err: unknown) => toast.error("Cancel Failed", getErrorMessage(err)),
        },
      );
    },
    [cancelOrderMutation, requireTradingReady],
  );

  const account = useTradingStore((s) => s.accounts.find((a) => a.id === activeAccountId));
  const liveCandleUpdates = useTradingStore((s) => s.liveCandleUpdates);
  const liveCandle = liveCandleUpdates[chartKey];
  const tick = useTradingStore((s) => s.ticks[selectedSymbol]);
  const pipDigits = useMemo(
    () => getPipDigits(symbolInfo, selectedSymbol),
    [symbolInfo, selectedSymbol],
  );
  const isDark =
    typeof document === "undefined"
      ? true
      : !document.documentElement.classList.contains("light");

  const value: TerminalContextValue = {
    selectedSymbol,
    setSelectedSymbol,
    activatePaneSymbol,
    prefetchSymbol,
    symbols,
    symbolInfo,
    pipDigits,
    tick,
    isDark,

    timeframe,
    setTimeframe,

    candles,
    liveCandle,
    historicalExtra,
    setHistoricalExtra,
    replaySourceCandles,
    historyShortfall,
    historyLoading,
    historyCooldownMs,
    replayCandles,
    replayTradeEvents,
    isReplaying,
    replay,

    chartPrefs,
    indicators,
    activeIndicators,
    toggleIndicator,
    updateIndicator,
    removeIndicator,
    clearIndicators,
    activePlugins: activePluginsExposed,
    togglePlugin,
    setPlugins,
    cycleMagnetMode,

    drawingTool,
    setDrawingTool,
    drawings,
    addDrawing,
    updateDrawing,
    updateDrawings,
    removeDrawing,
    removeDrawings,
    clearDrawings,
    undoDrawing,
    redoDrawing,
    canUndoDrawing,
    canRedoDrawing,

    activeAccountId,
    account,
    positions,
    orders,
    positionPnl,
    chartPositions,
    chartOrders,
    isFeedConnected,

    oneClick,
    toggleOneClick,
    soundMuted,
    toggleSoundMute,
    onOrderSuccess,
    requestOrderConfirmation: setConfirmOrder,
    submitOrderDirect,
    quickOrder,
    modifyPositionLevels,
    editPosition: setModifyingPosition,
    editOrder: setModifyingOrder,
    closePosition,
    closeAllPositions,
    cancelOrder,

    journalEntries: (journalData?.entries ?? []) as TerminalContextValue["journalEntries"],
    journalLoading,
    createJournal,
    updateJournal,
    deleteJournal,
  };

  return (
    <TerminalContext.Provider value={value}>
      {children}

      {/* Dialogs live with the state so any composition of panels gets them. */}
      <Suspense fallback={null}>
        {modifyingPosition && (
          <PositionModifyDialog
            key={modifyingPosition.id}
            position={modifyingPosition}
            onClose={() => setModifyingPosition(null)}
            onSaved={() => setModifyingPosition(null)}
            tick={tick}
            isFeedConnected={isFeedConnected}
          />
        )}
        {modifyingOrder && (
          <OrderModifyDialog
            key={modifyingOrder.id}
            order={modifyingOrder}
            onClose={() => setModifyingOrder(null)}
            onSaved={() => setModifyingOrder(null)}
            tick={tick}
          />
        )}
        {confirmOrder && (
          <OrderConfirmDialog
            isOpen
            order={confirmOrder}
            onConfirm={() => {
              if (!confirmOrder._submit) return;
              setConfirmLoading(true);
              confirmOrder
                ._submit()
                .then(() => onOrderSuccess())
                .catch(() => {
                  // Submit paths toast their own reason; swallow so the rejection
                  // never escapes as an unhandled promise.
                })
                .finally(() => {
                  setConfirmLoading(false);
                  setConfirmOrder(null);
                });
            }}
            onCancel={() => setConfirmOrder(null)}
            loading={confirmLoading}
            tick={tick}
            symbolInfo={symbolInfo}
          />
        )}
      </Suspense>
    </TerminalContext.Provider>
  );
}
