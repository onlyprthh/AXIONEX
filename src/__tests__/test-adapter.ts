import { createPaperTrading } from "../adapter/paper.ts";
import type { MarketDataSource, OpenChartsAdapter } from "../adapter/types.ts";
import { baseTimeframe } from "../market/timeframes.ts";
import * as engine from "../services/paper/engine.ts";
import { PAPER_SYMBOLS } from "../services/paper/instruments.ts";
import type { Candle, Symbol } from "../services/schemas.ts";

/**
 * Test adapter: live paper trading + storage from the real paper backend,
 * market data from a small deterministic in-memory stub.
 *
 * This replaces the old demo adapter as the test fixture. The demo backend
 * (bundled candles + replayed tick feed) is gone; tests that need market
 * data get fixed symbols and generated bars here instead, and tests that
 * need trading use the same paper engine production uses.
 *
 * The stub serves two symbols with deterministic bars (oldest first,
 * second-precision timestamps) and emits one tick per subscription, which
 * the paper engine is marked with — mirroring how the live adapter
 * forwards relay ticks into the engine.
 */

const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"] as const;

const TEST_SYMBOLS: Symbol[] = PAPER_SYMBOLS;

function tfMinutes(tf: string): number | null {
  const m = /^(\d+)(m|h|d|w)$/.exec(tf);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = { m: 1, h: 60, d: 1440, w: 10080 }[m[2] as "m" | "h" | "d" | "w"];
  return n * unit;
}

function basePrice(symbol: string): number {
  if (symbol === "BTCUSD") return 60000;
  if (symbol === "ETHUSD") return 3000;
  let hash = 0;
  for (const ch of symbol) hash = (hash * 31 + ch.charCodeAt(0)) % 997;
  return 100 + hash;
}

function barsFor(
  symbol: string,
  timeframe: string,
  limit?: number,
  fromMs?: number,
  toMs?: number,
): Candle[] {
  const minutes = tfMinutes(timeframe);
  if (minutes == null) return [];
  const stepSec = minutes * 60;
  const count = 300;
  const nowSec = Math.floor(Date.now() / 1000 / stepSec) * stepSec;
  const base = basePrice(symbol);
  const bars: Candle[] = [];
  let close = base;
  for (let i = count - 1; i >= 0; i--) {
    const time = nowSec - i * stepSec;
    const drift = Math.sin(i * 1.7 + base) * 0.0004;
    const open = close;
    close = open * (1 + drift);
    bars.push({
      time,
      open,
      high: Math.max(open, close) * 1.0005,
      low: Math.min(open, close) * 0.9995,
      close,
      volume: 1000 + i,
    });
  }
  let out = bars;
  if (fromMs != null) out = out.filter((b) => b.time * 1000 >= fromMs);
  if (toMs != null) out = out.filter((b) => b.time * 1000 < toMs);
  if (limit != null) out = out.slice(-limit);
  return out;
}

export function createTestAdapter(): OpenChartsAdapter {
  const paper = createPaperTrading();

  const marketData: MarketDataSource = {
    getSymbols: () => Promise.resolve(TEST_SYMBOLS),

    getCandles: ({ symbol, timeframe, limit, fromMs, toMs }) =>
      Promise.resolve(barsFor(symbol, timeframe, limit, fromMs, toMs)),

    canServeTimeframe: (_symbol: string, tf: string) => baseTimeframe(tf, TIMEFRAMES) !== null,

    getQuote: (symbol: string) => {
      const bars = barsFor(symbol, "1m", 1);
      const last = bars[0]?.close;
      if (last == null) return Promise.resolve(null);
      return Promise.resolve({ symbol, bid: last * 0.9999, ask: last * 1.0001, timestamp: Date.now() });
    },

    getFeedMode: () => "relay" as const,

    connect: () => {},

    subscribe: (handler) => {
      const wrapped = handler as (event: { type: "tick"; symbol: string; bid: number; ask: number; timestamp: number }) => void;
      let live = true;
      // One tick, delivered asynchronously so an immediate unsubscribe
      // sees nothing — the same shape the conformance suite expects.
      const timer = setTimeout(() => {
        if (!live) return;
        const symbol = "BTCUSD";
        const price = basePrice(symbol);
        const tick = { type: "tick" as const, symbol, bid: price * 0.9999, ask: price * 1.0001, timestamp: Date.now() };
        engine.markBidAsk(symbol, tick.bid, tick.ask, tick.timestamp);
        wrapped(tick);
      }, 0);
      return () => {
        live = false;
        clearTimeout(timer);
      };
    },
  };

  return {
    name: "test",
    marketData,
    trading: paper.trading,
    storage: paper.storage,
  };
}
