import { useEffect, useMemo, useRef } from "react";
import { ColorType, LineStyle, CrosshairMode, createChart, type IChartApi, type ISeriesApi, type CandlestickData, type Time } from "lightweight-charts";
import { useCandles } from "../../services/queries.ts";
import { useTradingStore } from "../../services/store.tsx";
import { useActiveProvider, useMarketInterest } from "../../market/index.ts";
import { liveBucket, sessionOpenOffset, timeframeSeconds } from "../../market/timeframes.ts";
import { displayTicker } from "../../market/symbols.ts";
import { CHART_COLORS, mergeChartColors } from "./constants.ts";
import { getPipDigits } from "./utils.ts";
import type { ChartPreferences } from "../../hooks/useChartPreferences.ts";
import type { PaneRange } from "../../lib/chart-panes.ts";
import { syncSeries } from "../../lib/series-sync.ts";

/** Each slot has independent navigation; selection promotes it to the full
 * chart engine. No subscription to another pane's visible range. */
export function MarketOverviewPane({ symbol, timeframe, dark, prefs, paneNumber, getInitialRange, onRange, onFocus, onChangeSymbol }: {
  symbol:string; timeframe:string; dark:boolean; prefs:ChartPreferences; paneNumber:number;
  getInitialRange:()=>PaneRange|undefined; onRange:(range:PaneRange)=>void; onFocus:()=>void; onChangeSymbol:()=>void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const last = useRef<CandlestickData<Time> | null>(null);
  const offset = useRef(0);
  const pointer=useRef<{x:number;y:number}|null>(null);
  const callbacks=useRef({getInitialRange,onRange});
  useEffect(()=>{callbacks.current={getInitialRange,onRange};},[getInitialRange,onRange]);
  const colors=useMemo(()=>mergeChartColors(dark?CHART_COLORS.dark:CHART_COLORS.light,prefs),[dark,prefs]);
  const { data, isError, isLoading } = useCandles(symbol, timeframe, 400);
  const provider = useActiveProvider(symbol);
  const tick = useTradingStore((s) => s.ticks[symbol]);
  const interest=useMemo(()=>[symbol],[symbol]);
  useMarketInterest(interest,"chart");

  useEffect(() => {
    if (!container.current) return;
    const instance = createChart(container.current, {
      autoSize: true,
      layout: { attributionLogo:false,fontFamily:"-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",fontSize:12 },
      timeScale: { timeVisible:true,secondsVisible:false,rightBarStaysOnScroll:true,minBarSpacing:.5 },
      rightPriceScale: { autoScale:true,minimumWidth:62,ticksVisible:true },
      handleScroll:{mouseWheel:true,pressedMouseMove:true,horzTouchDrag:true,vertTouchDrag:true},
      handleScale:{mouseWheel:true,pinch:true,axisPressedMouseMove:{time:true,price:true},axisDoubleClickReset:{time:true,price:true}},
      crosshair:{mode:CrosshairMode.Normal},
    });
    const precision=getPipDigits(undefined,symbol);
    const candles=instance.addCandlestickSeries({priceFormat:{type:"price",precision,minMove:10**-precision}});
    chart.current = instance;
    series.current = candles;
    last.current = null;
    const save=()=>{
      if(!last.current)return;
      const range=instance.timeScale().getVisibleRange();
      if(range&&typeof range.from==="number"&&typeof range.to==="number"){
        const saved={from:range.from,to:range.to};
        if(container.current)container.current.dataset.visibleRange=JSON.stringify(saved);
        callbacks.current.onRange(saved);
      }
    };
    instance.timeScale().subscribeVisibleTimeRangeChange(save);
    return () => {
      instance.timeScale().unsubscribeVisibleTimeRangeChange(save);
      series.current = null;
      chart.current = null;
      last.current = null;
      instance.remove();
    };
  }, [symbol, timeframe]);

  useEffect(()=>{
    const instance=chart.current;
    if(!instance||!series.current)return;
    const lineStyle=(v:string)=>v==="dashed"?LineStyle.Dashed:v==="dotted"?LineStyle.Dotted:LineStyle.Solid;
    const shade=(c:string)=>/^#[0-9a-f]{6}$/i.test(c)?"#"+[1,3,5].map(i=>Math.round(parseInt(c.slice(i,i+2),16)*.82).toString(16).padStart(2,"0")).join(""):c;
    const left=prefs.scalesPlacement==="Left"||prefs.scalesPlacement==="Stack on the left";
    const top=Math.max(0,Math.min(.7,Number(prefs.topMargin)/100||0)),bottom=Math.max(0,Math.min(.7,Number(prefs.bottomMargin)/100||0));
    const axis={borderVisible:true,borderColor:prefs.colorScaleLines||colors.text,alignLabels:prefs.alignPriceLabels,scaleMargins:top+bottom<.9?{top,bottom}:{top:.07,bottom:.04}};
    const crosshair={color:colors.crosshair,style:lineStyle(prefs.crosshairLineStyle),labelBackgroundColor:dark?"#36514e":"#34485c"};
    const parts=new Set(prefs.watermarkMode.split(",").map(v=>v.trim().toLowerCase()));
    const watermark=[parts.has("ticker")?displayTicker(symbol):"",parts.has("interval")?timeframe:"",parts.has("description")&&!parts.has("ticker")?displayTicker(symbol):""].filter(Boolean).join(" · ");
    instance.applyOptions({
      layout:{background:prefs.backgroundStyle==="Gradient"?{type:ColorType.VerticalGradient,topColor:colors.background,bottomColor:shade(colors.background)}:{type:ColorType.Solid,color:colors.background},textColor:colors.text,fontSize:Number(prefs.scaleFontSize)||12},
      grid:{vertLines:{visible:prefs.showVerticalGrid,color:colors.grid,style:lineStyle(prefs.gridLineStyle)},horzLines:{visible:prefs.showHorizontalGrid,color:colors.grid,style:lineStyle(prefs.gridLineStyle)}},
      crosshair:{vertLine:crosshair,horzLine:crosshair},leftPriceScale:{...axis,visible:left},rightPriceScale:{...axis,visible:!left},
      timeScale:{borderVisible:prefs.showAxisBorders||!!prefs.colorScaleLines,borderColor:prefs.colorScaleLines||colors.text},
      watermark:{visible:prefs.showWatermark&&!!watermark,text:watermark,fontSize:Number(prefs.watermarkFontSize)||64,color:colors.watermark,horzAlign:"center",vertAlign:"center"},
    });
    series.current.applyOptions({...colors.candles,priceScaleId:left?"left":"right",borderVisible:prefs.showCandleBorders,wickVisible:prefs.showWicks});
  },[colors,prefs,symbol,timeframe,dark]);

  useEffect(() => {
    if (!series.current || !data?.length) return;
    const bars = data.map((c) => ({ time: (c.time > 1e12 ? Math.floor(c.time / 1000) : c.time) as Time, open: c.open, high: c.high, low: c.low, close: c.close }));
    const first = last.current === null;
    const saved=first?callbacks.current.getInitialRange():chart.current?.timeScale().getVisibleRange();
    const result=syncSeries(series.current, bars);
    last.current = bars[bars.length - 1] ?? null;
    offset.current = sessionOpenOffset(bars.map((b) => ({ time: Number(b.time) })));
    const scale=chart.current?.timeScale();
    if(!scale)return;
    if((first||result==="reset")&&saved&&typeof saved.from==="number"&&typeof saved.to==="number"&&saved.to>Number(bars[0]!.time)&&saved.from<Number(bars.at(-1)!.time)){
      try{scale.setVisibleRange({from:saved.from as Time,to:saved.to as Time});}catch{if(first)scale.fitContent();}
    }else if(first){
      const count=Math.min(bars.length,Math.max(20,Math.floor(scale.width()/6)));
      scale.setVisibleLogicalRange({from:bars.length-count,to:bars.length+4});
    }
  }, [data, symbol, timeframe]);

  useEffect(() => {
    const previous = last.current;
    if (!tick || !provider || !series.current || !previous || !Number.isFinite(tick.timestamp) || tick.timestamp <= 0 || tick.bid <= 0 || tick.ask < tick.bid) return;
    const stamp = tick.timestamp > 1e12 ? tick.timestamp / 1000 : tick.timestamp;
    const time = liveBucket(Math.floor(stamp), timeframe, offset.current);
    if (time < Number(previous.time) || time - Number(previous.time) > timeframeSeconds(timeframe) * 1.5) return;
    const mid = (tick.bid + tick.ask) / 2;
    if (!Number.isFinite(mid)) return;
    const bar = time === Number(previous.time)
      ? { ...previous, high: Math.max(previous.high, mid), low: Math.min(previous.low, mid), close: mid }
      : { time: time as Time, open: mid, high: mid, low: mid, close: mid };
    try { series.current.update(bar); last.current = bar; } catch { /* history refresh owns recovery */ }
  }, [tick, provider, timeframe, data]);

  return () => { try { scale.unsubscribeVisibleTimeRangeChange(apply); } catch { /* primary removed */ } };
  }, [primary, data, dark]);

  return (
    <section className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[4px] bg-card" aria-label={"Chart "+paneNumber+" · "+displayTicker(symbol)}>
      <div className="flex h-7 shrink-0 items-center justify-between gap-1 border-b border-border px-2 text-xs">
        <button type="button" aria-label={"Select chart "+paneNumber} className="min-w-0 truncate text-left font-semibold" onClick={onFocus}>Chart {paneNumber} · {displayTicker(symbol)} · {timeframe}</button>
        <button type="button" aria-label={"Change symbol in chart "+paneNumber} className="shrink-0 rounded px-2 py-1 hover:bg-secondary" onClick={onChangeSymbol}>Change symbol</button>
      </div>
      <div ref={container} className="min-h-0 flex-1" aria-label={"Chart "+paneNumber+" canvas"} onPointerDown={e=>{if(e.button===0)pointer.current={x:e.clientX,y:e.clientY};}} onPointerCancel={()=>{pointer.current=null;}} onClick={e=>{const p=pointer.current;pointer.current=null;if(p&&Math.hypot(e.clientX-p.x,e.clientY-p.y)<5)onFocus();}} />
      {(isError || isLoading || !data?.length) && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">{isLoading ? "Loading history…" : isError ? "Feed unavailable" : "No history available"}</div>}
    </section>
  );
}
