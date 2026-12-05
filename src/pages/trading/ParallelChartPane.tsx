import {useCallback,useMemo} from "react";
import type {IChartApi} from "lightweight-charts";
import {ChartPanel,type ChartPanelProps,type CrosshairBar} from "./ChartPanel.tsx";
import type {Timeframe} from "./constants.ts";
import {getPipDigits} from "./utils.ts";
import {useTerminal} from "../../terminal/use-terminal.ts";
import {useChartHistoryState} from "../../services/queries.ts";
import {useTradingStore} from "../../services/store.tsx";
import {useMarketInterest} from "../../market/index.ts";
import {usePassiveDrawingSnapshot} from "../../hooks/usePassiveDrawingSnapshot.ts";
import type {Candle} from "../../services/schemas.ts";
import type {LegendLine} from "../../lib/chart-snapshot.ts";

const EMPTY_CANDLES:Candle[]=[];
const noAction=()=>undefined;
const deepLimit=(tf:Timeframe)=>({"1m":3000,"5m":5000,"15m":12000,"30m":8000,"1h":8000,"4h":4000,"1d":2000,"1w":520} as Record<string,number>)[tf]??5000;
type Props={
 index:number;active:boolean;symbol:string;timeframe:Timeframe;dark:boolean;multi:boolean;
 terminal:ReturnType<typeof useTerminal>;registerApi:(index:number,api:IChartApi|null)=>void;
 settingsOpen:boolean; onSettingsOpenChange:(open:boolean)=>void; snapshotLegendRef:{current:(()=>LegendLine[])|null};
 onAddAlert:ChartPanelProps["onAddAlert"];onMarketOrder:ChartPanelProps["onMarketOrder"];
 draftExits:ChartPanelProps["draftExits"];onDraftExitDrag:ChartPanelProps["onDraftExitDrag"];
 replayPicking:boolean;onReplayPick:ChartPanelProps["onReplayPick"];
 onCrosshairBar?: (bar:CrosshairBar|null)=>void;tradingConnected:boolean;
};
/** The slot never changes component type or key when focus moves. Market
 * data and chart engines remain mounted; only command ownership changes. */
export function ParallelChartPane(p:Props){
 const {terminal:t,active,index,symbol,timeframe,multi,registerApi}=p;
 const interest=useMemo(()=>[symbol],[symbol]);
 useMarketInterest(interest,"chart");
 const firstLimit=typeof window!=="undefined"&&window.innerWidth<768?500:400;
 const {data:history}=useChartHistoryState(symbol,timeframe,firstLimit,deepLimit(timeframe),multi);
 const info=useTradingStore(s=>s.symbols.find(item=>item.name===symbol));
 const tick=useTradingStore(s=>s.ticks[symbol]);
 const live=useTradingStore(s=>s.liveCandleUpdates[`${symbol}:${timeframe}`]);
 const sameSymbol=symbol===t.selectedSymbol;
 const passive=usePassiveDrawingSnapshot(symbol,!sameSymbol);
 const drawings=sameSymbol?t.drawings:passive;
 const onChartApi=useCallback((api:IChartApi|null)=>registerApi(index,api),[index,registerApi]);
 const candles=multi?(history?.candles??EMPTY_CANDLES):(t.replayCandles??t.candles??EMPTY_CANDLES);
 return <ChartPanel
   paneActive={active} workspaceServices={false} showAttributionLogo={false}
   candles={candles} selectedSymbol={symbol} timeframe={timeframe} isDark={p.dark}
   indicators={t.indicators} onUpdateIndicator={active?t.updateIndicator:noAction} onRemoveIndicator={active?t.removeIndicator:noAction}
   drawingTool={active?t.drawingTool:"none"} cursorMode={t.chartPrefs.cursorMode}
   drawings={drawings} onAddDrawing={active&&sameSymbol?t.addDrawing:noAction}
   onUpdateDrawing={active&&sameSymbol?t.updateDrawing:undefined} onRemoveDrawing={active&&sameSymbol?t.removeDrawing:undefined} onUpdateDrawings={active&&sameSymbol?t.updateDrawings:undefined} onRemoveDrawings={active&&sameSymbol?t.removeDrawings:undefined}
   onDrawingComplete={active?()=>t.setDrawingTool("none"):undefined}
   onDrawingToolSelect={active?t.setDrawingTool:undefined} onUndoDrawing={active?t.undoDrawing:undefined} onRedoDrawing={active?t.redoDrawing:undefined}
   onRecordPrefsChange={active?t.recordPrefsChange:undefined}
   magnetMode={t.chartPrefs.magnetMode} stayInDrawingMode={t.chartPrefs.stayInDrawingMode}
   positions={t.chartPositions} orders={t.chartOrders} tick={t.isReplaying?undefined:tick} liveCandle={t.isReplaying?undefined:live}
   pipDigits={getPipDigits(info,symbol)} symbolInfo={info} onModifyPosition={active?t.modifyPositionLevels:undefined}
   draftExits={active?p.draftExits:undefined} onDraftExitDrag={active?p.onDraftExitDrag:undefined}
   replayTradeEvents={active?t.replayTradeEvents:undefined} isReplaying={t.isReplaying} replayMarkPrice={t.replay.snapshot?.price}
   historicalExtra={multi?undefined:t.historicalExtra} setHistoricalExtra={multi?undefined:t.setHistoricalExtra}
   activePlugins={t.activePlugins} onTogglePlugin={active?t.togglePlugin:undefined}
   accountEquity={t.replay.snapshot?.metrics.equity??t.account?.equity??t.account?.balance??0} accountId={t.activeAccountId}
   onQuickOrder={active?t.quickOrder:undefined} onAddAlert={active?p.onAddAlert:undefined}
   onClearDrawings={active?t.clearDrawings:undefined} onClearIndicators={active?t.clearIndicators:undefined}
   replayPicking={active&&p.replayPicking} onReplayPick={active?p.onReplayPick:undefined}
   onMarketOrder={active?p.onMarketOrder:undefined} onChartApi={onChartApi}
   snapshotLegendRef={active?p.snapshotLegendRef:undefined} settingsOpen={p.settingsOpen} onSettingsOpenChange={p.onSettingsOpenChange}
   onCrosshairBar={active?p.onCrosshairBar:undefined} tradingConnected={active&&p.tradingConnected}
 />;
}
