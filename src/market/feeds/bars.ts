/**
 * Bar helpers ported from TradeX `hub/feeds/base.py` (AGPL-3.0-only; see
 * `src/market/feeds/NOTICE.md`). The resample is used for exchanges that do
 * not serve every timeframe natively (Coinbase has no 30m / 4h candles).
 */
import type { Candle } from "../../services/schemas.ts";
import { timeframeSeconds } from "../symbols.ts";

/** TradeX timeframe codes → seconds. */
export const TF_SEC: Record<string, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14400,
  D1: 86400,
};

/** App timeframe spelling (`1m`, `1h`) → TradeX code (`M1`, `H1`). */
export const APP_TF_TO_TRADEX: Record<string, string> = {
  "1m": "M1",
  "3m": "M3",
  "5m": "M5",
  "15m": "M15",
  "30m": "M30",
  "1h": "H1",
  "2h": "H2",
  "4h": "H4",
  "6h": "H6",
  "8h": "H8",
  "12h": "H12",
  "1d": "D1",
  "3d": "D3",
  "1w": "W1",
  "1M": "MO1",
};

/** TradeX code → app timeframe spelling, for the codes we serve. */
export const TRADEX_TO_APP_TF: Record<string, string> = {
  M1: "1m",
  M5: "5m",
  M15: "15m",
  M30: "30m",
  H1: "1h",
  H4: "4h",
  D1: "1d",
};

/**
 * Join bars into `dstTf` buckets (for exchanges without 30m or 4h candles).
 * Bars must be oldest first. Buckets align to the epoch, which matches how
 * the chart buckets live ticks. A bucket has volume only when all
 * observed constituents report it.
 */
export function resampleBars(bars: Candle[], dstTf: string): Candle[] {
  const span = timeframeSeconds(dstTf);
  if (!span) return bars;
  const out: Candle[] = [];
  for (const b of bars) {
    const start = b.time - (b.time % span);
    const last = out[out.length - 1];
    if (last && last.time === start) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      // A subtotal cannot be presented as the whole candle’s volume.
      last.volume = last.volume == null || b.volume == null ? undefined : last.volume + b.volume;
    } else {
      out.push({ ...b, time: start });
    }
  }
  return out;
}
