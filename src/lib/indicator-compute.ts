import { sma, ema, rsi, macd, bollingerBands, atr, stochastic, INDICATOR_REGISTRY, type ActiveIndicator, type CandleData, type IndicatorPoint } from "./indicators.ts";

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
        out.VWAP = dailyVwap(candles);
        break;
    }
  }
  return out;
}

export interface IndicatorJob { candles: CandleData[]; indicators: ActiveIndicator[] }

/** Daily VWAP in the chart's displayed time basis. This is not an exchange
 * calendar: session-specific anchoring requires venue-provided session data.
 * Days are keyed by UTC (Math.floor(time / 86400)) — NOT re-anchored to
 * the venue's session (e.g. a US equity session starting 13:30 UTC), so
 * a "day" here is a UTC calendar day; do not re-anchor without session
 * data from the venue. */
export function dailyVwap(candles: CandleData[]): IndicatorPoint[] {
  const points: IndicatorPoint[] = [];
  let day = -Infinity, sum = 0, volume = 0, incomplete = false;
  for (const c of candles) {
    const key = Math.floor(c.time / 86400);
    if (key !== day) { day = key; sum = 0; volume = 0; incomplete = false; }
    if (c.volume == null || !Number.isFinite(c.volume) || c.volume < 0) incomplete = true;
    if (incomplete) continue;
    const v = c.volume!;
    sum += (c.high + c.low + c.close) / 3 * v;
    volume += v;
    if (volume > 0) points.push({ time: c.time, value: sum / volume });
  }
  return points;
}
