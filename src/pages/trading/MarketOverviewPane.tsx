import { useEffect, useRef } from "react";
import { ColorType, createChart, type IChartApi, type ISeriesApi, type CandlestickData, type Time } from "lightweight-charts";
import { useCandles } from "../../services/queries.ts";
import { useTradingStore } from "../../services/store.tsx";
import { useActiveProvider, useMarketInterest } from "../../market/index.ts";
import { liveBucket, sessionOpenOffset, timeframeSeconds } from "../../market/timeframes.ts";
import { fromChartTime } from "../../lib/chart-time.ts";
import { syncSeries } from "../../lib/series-sync.ts";

/** Read-only companion chart; editing and orders remain on the primary pane.
 * Each pane has its own chart lifecycle, history request, and live subscription.
 */
export function MarketOverviewPane({ symbol, timeframe, dark, primary, onFocus }: {
  symbol: string; timeframe: string; dark: boolean; primary: IChartApi | null; onFocus: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const last = useRef<CandlestickData<Time> | null>(null);
  const offset = useRef(0);
  const { data, isError, isLoading } = useCandles(symbol, timeframe, 400);
  const provider = useActiveProvider(symbol);
  const tick = useTradingStore((s) => s.ticks[symbol]);
  useMarketInterest([symbol]);

  useEffect(() => {
    if (!container.current) return;
    const instance = createChart(container.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: dark ? "#131722" : "#ffffff" }, textColor: dark ? "#b2b5be" : "#333333" },
      grid: { vertLines: { color: dark ? "#20242d" : "#edf0f3" }, horzLines: { color: dark ? "#20242d" : "#edf0f3" } },
      timeScale: { timeVisible: true, secondsVisible: false },
      rightPriceScale: { borderVisible: true, borderColor: dark ? "#b2b5be" : "#333333" },
    });
    const candles = instance.addCandlestickSeries({ upColor: "#089981", downColor: "#f23645", borderVisible: false, wickUpColor: "#089981", wickDownColor: "#f23645", priceFormat: { type: "price", precision: symbol.endsWith("JPY") ? 3 : symbol.endsWith("XAUUSD") ? 2 : 5, minMove: symbol.endsWith("JPY") ? 0.001 : symbol.endsWith("XAUUSD") ? 0.01 : 0.00001 } });
    chart.current = instance;
    series.current = candles;
    last.current = null;
    return () => {
      series.current = null;
      chart.current = null;
      last.current = null;
      instance.remove();
    };
  }, [symbol, timeframe, dark]);

  useEffect(() => {
    if (!series.current || !data?.length) return;
    const bars = data.map((c) => ({ time: (c.time > 1e12 ? Math.floor(c.time / 1000) : c.time) as Time, open: c.open, high: c.high, low: c.low, close: c.close }));
    const first = last.current === null;
    syncSeries(series.current, bars);
    last.current = bars[bars.length - 1] ?? null;
    offset.current = sessionOpenOffset(bars.map((b) => ({ time: Number(b.time) })));
    if (first) chart.current?.timeScale().fitContent();
  }, [data, symbol, timeframe, dark]);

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
  }, [tick, provider, timeframe, data, dark]);

  // Follow the primary chart's visible time window in UTC. Independent
  // panning is allowed until the primary viewport changes again.
  useEffect(() => {
    if (!primary) return;
    const scale = primary.timeScale();
    const apply = () => {
      const range = scale.getVisibleRange();
      if (!range || typeof range.from !== "number" || typeof range.to !== "number" || !last.current) return;
      const from = fromChartTime(range.from);
      const to = fromChartTime(range.to);
      if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return;
      try { chart.current?.timeScale().setVisibleRange({ from: from as Time, to: to as Time }); } catch { /* no visible overlap yet */ }
    };
    apply();
    scale.subscribeVisibleTimeRangeChange(apply);
    return () => { try { scale.unsubscribeVisibleTimeRangeChange(apply); } catch { /* primary removed */ } };
  }, [primary, data, dark]);

  return (
    <section className="relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[4px] bg-card" aria-label={symbol + " overview"}>
      <div className="flex h-7 shrink-0 items-center justify-between gap-1 border-b border-border px-2 text-xs">
        <span className="truncate font-semibold">{symbol.replace("FX:", "")} · {timeframe} <span className="font-normal text-muted-foreground">{provider ?? "Awaiting feed"} · UTC</span></span>
        <button type="button" className="shrink-0 rounded px-2 py-1 hover:bg-secondary" onClick={onFocus}>Edit chart</button>
      </div>
      <div ref={container} className="min-h-0 flex-1" />
      {(isError || isLoading || !data?.length) && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">{isLoading ? "Loading history…" : isError ? "Feed unavailable" : "No history available"}</div>}
    </section>
  );
}
