import { useEffect, useRef } from "react";
import type { IChartApi, ISeriesApi, CandlestickData, Time } from "lightweight-charts";
import { LineStyle } from "lightweight-charts";
import {
  sma,
  ema,
  rsi,
  macd,
  bollingerBands,
  atr,
  stochastic,
  vwap,
  INDICATOR_REGISTRY,
  type ActiveIndicator,
} from "../../lib/indicators.ts";
import { toIndicatorCandles } from "./utils.ts";
import { CHART_COLORS } from "./constants.ts";

export function useIndicators(
  chartRef: React.RefObject<IChartApi | null>,
  candleSeriesRef: React.RefObject<ISeriesApi<"Candlestick"> | null>,
  chartData: CandlestickData<Time>[],
  indicators: ActiveIndicator[],
  isDark: boolean,
  chartEpoch: number,
  /** Status-line setting: "Hidden" | "Value" | "Value, line". */
  priceLabelMode: string = "Value",
): void {
  const indicatorSeriesRef = useRef<Map<string, ISeriesApi<"Line"> | ISeriesApi<"Histogram">>>(
    new Map(),
  );
  const chartIdentityRef = useRef<IChartApi | null>(null);
  const colors = isDark ? CHART_COLORS.dark : CHART_COLORS.light;

  useEffect(() => {
    if (!chartRef.current || !candleSeriesRef.current) return;

    const chart = chartRef.current;
    const indCandles = toIndicatorCandles(chartData);

    // Reuse existing handles on refresh; new charts own new series.
    const seriesMap = indicatorSeriesRef.current;
    if (chartIdentityRef.current !== chart) {
      seriesMap.clear();
      chartIdentityRef.current = chart;
    }
    const seen = new Set<string>();
    const line = (key: string, options: Parameters<IChartApi["addLineSeries"]>[0]) => {
      seen.add(key);
      const existing = seriesMap.get(key) as ISeriesApi<"Line"> | undefined;
      if (existing) {
        if (options) existing.applyOptions(options);
        return existing;
      }
      const series = chart.addLineSeries(options);
      seriesMap.set(key, series);
      return series;
    };
    const histogram = (key: string, options: Parameters<IChartApi["addHistogramSeries"]>[0]) => {
      seen.add(key);
      const existing = seriesMap.get(key) as ISeriesApi<"Histogram"> | undefined;
      if (existing) {
        if (options) existing.applyOptions(options);
        return existing;
      }
      const series = chart.addHistogramSeries(options);
      seriesMap.set(key, series);
      return series;
    };

    // Status-line setting: which indicator price labels to show.
    const labelOptions = {
      lastValueVisible: priceLabelMode !== "Hidden",
      priceLineVisible: priceLabelMode === "Value, line",
    };

    for (const { type, settings } of chartData.length ? indicators : []) {
      if (settings.hidden) continue;
      const config = INDICATOR_REGISTRY.find((r) => r.type === type);
      if (!config) continue;
      const params = { ...config.defaultParams, ...settings.params };

      switch (type) {
        case "SMA": {
          const data = sma(indCandles, params.period!);
          const s = line("SMA", {
            ...labelOptions,
            color: config.color,
            lineWidth: 1,
            priceScaleId: "right",
          });
          s.setData(data.map((p) => ({ time: p.time as Time, value: p.value })));
          break;
        }
        case "EMA": {
          const data = ema(indCandles, params.period!);
          const s = line("EMA", {
            ...labelOptions,
            color: config.color,
            lineWidth: 1,
            priceScaleId: "right",
          });
          s.setData(data.map((p) => ({ time: p.time as Time, value: p.value })));
          break;
        }
        case "RSI": {
          const data = rsi(indCandles, params.period);
          const s = line("RSI", {
            ...labelOptions, color: config.color, lineWidth: 1, priceScaleId: "rsi" });
          s.setData(data.map((p) => ({ time: p.time as Time, value: p.value })));
          const refHigh = line("RSI-70", {
            ...labelOptions,
            color: "#555",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            priceScaleId: "rsi",
          });
          refHigh.setData(data.map((p) => ({ time: p.time as Time, value: 70 })));
          const refLow = line("RSI-30", {
            ...labelOptions,
            color: "#555",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            priceScaleId: "rsi",
          });
          refLow.setData(data.map((p) => ({ time: p.time as Time, value: 30 })));
          break;
        }
        case "MACD": {
          const data = macd(
            indCandles,
            params.fast,
            params.slow,
            params.signal,
          );
          const mLine = line("MACD-line", {
            ...labelOptions,
            color: "#2196f3",
            lineWidth: 1,
            priceScaleId: "macd",
          });
          mLine.setData(data.macd.map((p) => ({ time: p.time as Time, value: p.value })));
          const sLine = line("MACD-signal", {
            ...labelOptions,
            color: "#ff9800",
            lineWidth: 1,
            priceScaleId: "macd",
          });
          sLine.setData(data.signal.map((p) => ({ time: p.time as Time, value: p.value })));
          const histo = histogram("MACD-hist", { priceScaleId: "macd", ...labelOptions });
          histo.setData(
            data.histogram.map((p) => ({
              time: p.time as Time,
              value: p.value,
              color: p.value >= 0 ? colors.up + "99" : colors.down + "99",
            })),
          );
          break;
        }
        case "BOLL": {
          const data = bollingerBands(
            indCandles,
            params.period,
            params.stdDev,
          );
          const upper = line("BOLL-upper", {
            ...labelOptions,
            color: config.color + "80",
            lineWidth: 1,
            priceScaleId: "right",
          });
          upper.setData(data.upper.map((p) => ({ time: p.time as Time, value: p.value })));
          const mid = line("BOLL-mid", {
            ...labelOptions,
            color: config.color,
            lineWidth: 1,
            priceScaleId: "right",
          });
          mid.setData(data.middle.map((p) => ({ time: p.time as Time, value: p.value })));
          const lower = line("BOLL-lower", {
            ...labelOptions,
            color: config.color + "80",
            lineWidth: 1,
            priceScaleId: "right",
          });
          lower.setData(data.lower.map((p) => ({ time: p.time as Time, value: p.value })));
          break;
        }
        case "ATR": {
          const data = atr(indCandles, params.period);
          const s = line("ATR", {
            ...labelOptions, color: config.color, lineWidth: 1, priceScaleId: "atr" });
          s.setData(data.map((p) => ({ time: p.time as Time, value: p.value })));
          break;
        }
        case "STOCH": {
          const data = stochastic(
            indCandles,
            params.kPeriod,
            params.dPeriod,
          );
          const kLine = line("STOCH-K", {
            ...labelOptions,
            color: "#ab47bc",
            lineWidth: 1,
            priceScaleId: "stoch",
          });
          kLine.setData(data.k.map((p) => ({ time: p.time as Time, value: p.value })));
          const dLine = line("STOCH-D", {
            ...labelOptions,
            color: "#ff7043",
            lineWidth: 1,
            priceScaleId: "stoch",
          });
          dLine.setData(data.d.map((p) => ({ time: p.time as Time, value: p.value })));
          break;
        }
        case "VWAP": {
          const data = vwap(indCandles);
          const s = line("VWAP", {
            ...labelOptions,
            color: config.color,
            lineWidth: ([1, 2, 3, 4] as const).find((width) => width === params.lineWidth) ?? 2,
            lineStyle: LineStyle.Dashed,
            priceScaleId: "right",
          });
          s.setData(data.map((p) => ({ time: p.time as Time, value: p.value })));
          break;
        }
      }
    }
    for (const [key, series] of seriesMap) {
      if (seen.has(key)) continue;
      chart.removeSeries(series);
      seriesMap.delete(key);
    }
    // chartRef/candleSeriesRef are stable refs; colors derived from isDark dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indicators, chartData, isDark, chartEpoch, priceLabelMode]);
}
