import { sma, ema, rsi, macd, bollingerBands, atr, stochastic, vwap, INDICATOR_REGISTRY, type ActiveIndicator, type CandleData, type IndicatorPoint } from "./indicators.ts";

export type IndicatorResults = Record<string, IndicatorPoint[]>;

/** Pure computation shared by the worker and synchronous fallback. */
export function computeIndicators(candles: CandleData[], indicators: ActiveIndicator[]): IndicatorResults {
  const out: IndicatorResults = {};
  for (const { type, settings } of indicators) {
    if (settings.hidden) continue;
    const config = INDICATOR_REGISTRY.find((entry) => entry.type === type);
    if (!config) continue;
    const p = { ...config.defaultParams, ...settings.params };
    switch (type) {
      case "SMA": out.SMA = sma(candles, p.period!); break;
      case "EMA": out.EMA = ema(candles, p.period!); break;
      case "RSI": out.RSI = rsi(candles, p.period); break;
      case "MACD": {
        const data = macd(candles, p.fast, p.slow, p.signal);
        out["MACD-line"] = data.macd;
        out["MACD-signal"] = data.signal;
        out["MACD-hist"] = data.histogram;
        break;
      }
      case "BOLL": {
        const data = bollingerBands(candles, p.period, p.stdDev);
        out["BOLL-upper"] = data.upper;
        out["BOLL-mid"] = data.middle;
        out["BOLL-lower"] = data.lower;
        break;
      }
      case "ATR": out.ATR = atr(candles, p.period); break;
      case "STOCH": {
        const data = stochastic(candles, p.kPeriod, p.dPeriod);
        out["STOCH-K"] = data.k;
        out["STOCH-D"] = data.d;
        break;
      }
      case "VWAP":
        // No invented volume. Incomplete volume coverage cannot produce a
        // meaningful cumulative VWAP for the requested history.
        out.VWAP = candles.every((c) => c.volume != null && Number.isFinite(c.volume) && c.volume >= 0)
          && candles.some((c) => (c.volume ?? 0) > 0) ? vwap(candles) : [];
        break;
    }
  }
  return out;
}

export interface IndicatorJob { candles: CandleData[]; indicators: ActiveIndicator[] }
