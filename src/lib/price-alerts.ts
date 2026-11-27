import type { AlertRow } from "../services/persistence.ts";

export const PRICE_ALERT_TYPES = ["cross", "above", "below", "buy-limit", "sell-limit", "buy-stop", "sell-stop"] as const;
export type PriceAlertType = typeof PRICE_ALERT_TYPES[number];
export const PRICE_ALERT_NAMES: Record<PriceAlertType,string> = {
  cross:"Crosses price", above:"Crosses above", below:"Crosses below",
  "buy-limit":"Buy limit level", "sell-limit":"Sell limit level", "buy-stop":"Buy stop level", "sell-stop":"Sell stop level",
};
export interface AlertQuote { bid:number; ask:number; timestamp:number; source?:string; priceBasis?:string }
export function isPriceAlert(row: AlertRow): boolean {
  return !row.drawing_id && PRICE_ALERT_TYPES.includes(row.condition.kind as PriceAlertType) && typeof row.condition.price === "number" && Number.isFinite(row.condition.price) && row.condition.price > 0;
}
export function quoteIsFresh(q: AlertQuote, now = Date.now()): boolean {
  const ms = q.timestamp < 1e12 ? q.timestamp*1000 : q.timestamp;
  return [q.bid,q.ask,ms].every(Number.isFinite) && q.bid>0 && q.ask>=q.bid && ms>0 && now-ms<=60000 && ms-now<=10000;
}
export function crossesPrice(kind: PriceAlertType, level:number, prev:AlertQuote, next:AlertQuote): boolean {
  if (prev.source !== next.source || prev.priceBasis !== next.priceBasis || next.timestamp < prev.timestamp) return false;
  // This is a price notification, not execution. Only a genuine bid/ask
  // quote can supply an executable side; indicative/last prices are chart levels.
  const price=(q:AlertQuote)=>q.priceBasis==="bid-ask"&&kind.startsWith("buy-")?q.ask:q.priceBasis==="bid-ask"&&kind.startsWith("sell-")?q.bid:(q.bid+q.ask)/2;
  const a=price(prev), b=price(next);
  const up=a<level&&b>=level, down=a>level&&b<=level;
  if(kind==="cross")return up||down;
  return kind==="above"||kind==="buy-stop"||kind==="sell-limit"?up:down;
}

/**
 * The quote for one alert, on the alert's own terms (bid for sell-side,
 * ask for buy-side, mid for indicative/last). Shared by crossesPrice and
 * alreadyPastLevel so the two can never disagree about "the price".
 */
export function alertPrice(kind: PriceAlertType, q: AlertQuote): number {
  return q.priceBasis==="bid-ask"&&kind.startsWith("buy-")?q.ask:q.priceBasis==="bid-ask"&&kind.startsWith("sell-")?q.bid:(q.bid+q.ask)/2;
}

/**
 * True when the live price is ALREADY past the alert's level, so the alert
 * can never fire until the price comes back and crosses again (G6).
 * Directional alerts only: a "cross" alert fires on any crossing, so
 * being on one side of the level is its normal armed state, not a trap.
 */
export function alreadyPastLevel(kind: PriceAlertType, level:number, q:AlertQuote): boolean {
  if (kind==="cross") return false;
  const p=alertPrice(kind,q);
  return kind==="above"||kind==="buy-stop"||kind==="sell-limit"?p>=level:p<=level;
}

/**
 * True when two consecutive quotes are NOT one comparable series: the
 * feed/source changed, the quote basis changed, or the timestamp went
 * backwards (G7). crossesPrice deliberately returns false for these —
 * comparing prices across feeds as if they were one series can
 * false-fire — so the caller must re-arm instead of silently dropping
 * the crossing: keep the old baseline for one more evaluation (a flap
 * back to the old feed can still be judged), otherwise re-seed on the
 * new feed. The crossing across the change itself is never fired.
 */
export function quoteSeriesChanged(prev:AlertQuote, next:AlertQuote): boolean {
  return prev.source !== next.source || prev.priceBasis !== next.priceBasis || next.timestamp < prev.timestamp;
}

/** An enabled alert with the same symbol, kind and level already exists (G8). */
export function findDuplicateAlert(rows: readonly AlertRow[], symbol:string, kind:PriceAlertType, price:number): AlertRow | null {
  return rows.find((r)=>r.enabled&&r.symbol===symbol&&r.condition.kind===kind&&typeof r.condition.price==="number"&&r.condition.price===price) ?? null;
}

/** Keep account-specific alerts out of unrelated browser sessions. */
export function belongsToAlertOwner(row:AlertRow,owner:string|null):boolean{return owner?row.user_id===owner:!row.user_id;}
