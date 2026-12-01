import type { Position } from "../services/schemas";

export interface LiveTick {
  bid: number;
  ask: number;
  timestamp: number;
}

/** USD-base FX quote profit is converted back at the valuation or exit price. */
export function isUsdBaseFxSymbol(symbol: string, knownForex = false): boolean {
  const ticker = symbol.split(":").at(-1)?.replace(/^frx/i, "").replace(/[-/]/g, "").toUpperCase() ?? "";
  const quoteCurrency = ticker.slice(3);
  return /^USD[A-Z]{3}$/.test(ticker) && quoteCurrency !== "USD" &&
    (knownForex || /^(CAD|CHF|CNH|CNY|CZK|DKK|HKD|HUF|ILS|INR|JPY|KRW|MXN|NOK|PLN|RON|SAR|SEK|SGD|THB|TRY|TWD|ZAR)$/.test(quoteCurrency));
}

// Linear scaling: server snapshot (currentPrice, unrealizedPnl) tells us
// PnL-per-price-unit including contract size, side and FX conversion.
// We multiply by the live price delta to get instantaneous PnL between
// REST polls without re-deriving contract math on the client.
export function computeLivePnl(p: Position, tick?: LiveTick): number {
  if (!tick) return p.unrealizedPnl;
  const livePrice = p.side === "LONG" ? tick.bid : tick.ask;
  const snapPrice = p.currentPrice ?? p.entryPrice;
  const snapDelta = snapPrice - p.entryPrice;

  // A position that has not moved since its snapshot (a fresh fill, or a
  // flat tick) carries no scale factor to derive — dividing by ~0 would blow
  // up, and returning the snapshot froze P&L at 0 until the next REST poll.
  // Fall back to the position's own contract maths, which is exact whenever
  // the account and the instrument share a currency.
  if (Math.abs(snapDelta) < 1e-12) {
    const contractSize = p.contractSize ?? 1;
    const direction = p.side === "LONG" ? 1 : -1;
    const raw = (livePrice - p.entryPrice) * p.quantity * contractSize * direction;
    // Same conversion as the engine's pnlOf: the paper account is
    // USD-denominated, so a USD-base FX quote (USDJPY, USDCHF, …) is
    // priced in the quote currency and the P&L converts back at the
    // valuation price. Without the division a USDJPY move read ~150×
    // too large (a 1-yen move on 1 lot read as $1 instead of ~$0.0066).
    return isUsdBaseFxSymbol(p.symbolName, true) ? raw / livePrice : raw;
  }

  const perPriceUnit = p.unrealizedPnl / snapDelta;
  return perPriceUnit * (livePrice - p.entryPrice);
}

export function computeLivePrice(p: Position, tick?: LiveTick): number {
  if (!tick) return p.currentPrice ?? p.entryPrice;
  return p.side === "LONG" ? tick.bid : tick.ask;
}
