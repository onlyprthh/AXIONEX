import type { HistoryShortfall, Quote } from "../adapter/types.ts";
import { createContext, useContext, type Dispatch, type SetStateAction } from "react";
import type { ActiveIndicator, IndicatorSettings, IndicatorType } from "../lib/indicators.ts";
import type { CreateJournalEntryInput, UpdateJournalEntryInput } from "../services/api.ts";
import type {
  useCandles,
  useJournalEntries,
} from "../services/queries.ts";
import type { Candle, Order, PlaceOrderInput, Position, Symbol } from "../services/schemas.ts";
import type { useTradingStore } from "../services/store.tsx";
import type { useChartPreferences } from "../hooks/useChartPreferences.ts";
import type { DrawingLine, DrawingTool, Timeframe } from "../pages/trading/constants.ts";
import type { HistoricalExtra, ReplayController } from "../replay/useReplay.ts";

/**
 * The value `<TerminalProvider>` publishes and every panel consumes.
 *
 * Kept apart from the provider so the provider file exports only a component,
 * which is what React Fast Refresh needs to hot-reload it.
 */

export interface ReplayTradeEvent {
  id: string;
  type: "entry" | "exit" | "violation";
  timestamp: string;
  symbolName: string | null;
  side: string | null;
  price: number | null;
  pnl: number | null;
  ruleCode?: string;
}

type ConfirmOrderState =
  | (PlaceOrderInput & { _submit: () => Promise<unknown>; stopPrice?: number })
  | null;

export interface TerminalContextValue {
  // Instrument
  selectedSymbol: string;
  setSelectedSymbol: (symbol: string) => void;
  activatePaneSymbol: (symbol:string,timeframe:Timeframe)=>void;
  prefetchSymbol: (symbol: string) => void;
  symbols: Symbol[];
  symbolInfo: Symbol | undefined;
  pipDigits: number;
  tick: Omit<Quote, "symbol"> | undefined;
  /** Every symbol's latest quote, for list views. */
  isDark: boolean;

  // Timeframe
  timeframe: Timeframe;
  setTimeframe: (timeframe: Timeframe) => void;

  // Chart data
  candles: ReturnType<typeof useCandles>["data"];
  liveCandle: ReturnType<typeof useTradingStore.getState>["liveCandleUpdates"][string] | undefined;
  /** Older bars the user scroll-loaded for this symbol/timeframe. */
  historicalExtra: HistoricalExtra;
  setHistoricalExtra: Dispatch<SetStateAction<HistoricalExtra>>;
  /** The bars a replay may start on: loaded candles plus scroll-loaded bars. */
  replaySourceCandles: Candle[] | null;
  /**
   * The loaded window came back shorter than asked for (a custom interval
   * built from finer bars hitting the provider's per-request cap), or null
   * when the window is complete. The chart shows this honestly.
   */
  historyShortfall: HistoryShortfall | null;
  historyLoading: boolean;
  /** The current history window's query error, or null while it loads / when it succeeds (bughunt #4). */
  historyError: Error | null;
  historyCooldownMs: number | null;
  /** Bars up to the replay cursor while a replay runs, else null. */
  replayCandles: Candle[] | null;
  /** Entry/exit markers for the replay's paper trades. */
  replayTradeEvents: ReplayTradeEvent[] | undefined;
  isReplaying: boolean;
  /** Bar replay: picking a start bar, playback, and its paper account. */
  replay: ReplayController;

  // Chart configuration
  chartPrefs: ReturnType<typeof useChartPreferences>;
  indicators: ActiveIndicator[];
  activeIndicators: IndicatorType[];
  updateIndicator: (type: IndicatorType, settings: IndicatorSettings) => void;
  removeIndicator: (type: IndicatorType) => void;
  toggleIndicator: (type: IndicatorType) => void;
  clearIndicators: () => void;
  activePlugins: string[];
  togglePlugin: (id: string) => void;
  setPlugins: (ids: string[]) => void;
  cycleMagnetMode: () => void;

  // Drawings
  drawingTool: DrawingTool;
  setDrawingTool: (tool: DrawingTool) => void;
  drawings: DrawingLine[];
  addDrawing: (drawing: DrawingLine) => void;
  updateDrawing: (drawing: DrawingLine, origin?: DrawingLine) => void;
  /** Bulk update (multi-select drag, bulk styling): one undo step. */
  updateDrawings: (drawings: DrawingLine[]) => void;
  removeDrawing: (id: string) => void;
  /** Delete several drawings at once — one undo step for the whole batch. */
  removeDrawings: (ids: readonly string[]) => void;
  clearDrawings: (includeLocked?: boolean) => void;
  undoDrawing: () => void;
  redoDrawing: () => void;
  /** Whether the drawing undo/redo stacks are non-empty (toolbar state). */
  canUndoDrawing: boolean;
  canRedoDrawing: boolean;
  /** Record one Settings change (one dialog Ok) as an undo step, so a
   * colour / prefs change can be undone and redone like a drawing edit. */
  recordPrefsChange: (before: Partial<ReturnType<typeof useChartPreferences>>, after: Partial<ReturnType<typeof useChartPreferences>>) => void;

  // Account and trading
  activeAccountId: string | null;
  account: ReturnType<typeof useTradingStore.getState>["accounts"][number] | undefined;
  positions: Position[];
  orders: Order[];
  positionPnl: number;
  chartPositions: Position[];
  chartOrders: Order[];
  isFeedConnected: boolean;

  // Order entry
  oneClick: boolean;
  toggleOneClick: () => void;
  soundMuted: boolean;
  toggleSoundMute: () => void;
  onOrderSuccess: () => void;
  requestOrderConfirmation: (order: NonNullable<ConfirmOrderState>) => void;
  submitOrderDirect: (input: PlaceOrderInput) => Promise<Order>;
  quickOrder: (side: "BUY" | "SELL", type: "LIMIT" | "STOP", price: number) => void;
  modifyPositionLevels: (
    positionId: string,
    mods: { takeProfit?: number | null; stopLoss?: number | null },
  ) => Promise<void>;
  editPosition: (position: Position | null) => void;
  editOrder: (order: Order | null) => void;
  closePosition: (positionId: string, quantity?: number) => void;
  closeAllPositions: () => void;
  cancelOrder: (orderId: string) => void;

  // Journal
  journalEntries: ReturnType<typeof useJournalEntries>["data"] extends infer T
    ? T extends { entries: infer E }
      ? E
      : never
    : never;
  journalLoading: boolean;
  createJournal: (data: CreateJournalEntryInput) => void;
  updateJournal: (id: string, data: UpdateJournalEntryInput) => void;
  deleteJournal: (id: string) => void;
}

export const TerminalContext = createContext<TerminalContextValue | null>(null);

export function useTerminal(): TerminalContextValue {
  const value = useContext(TerminalContext);
  if (!value) {
    throw new Error(
      "[opencharts] Terminal panels must be rendered inside <TerminalProvider>. " +
        "Use <Terminal /> for the standard layout, or wrap your own composition.",
    );
  }
  return value;
}
