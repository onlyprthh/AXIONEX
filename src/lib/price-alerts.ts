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
  if (prev.source !== next.source || next.timestamp < prev.timestamp) return false;
  // Order-style alerts are notifications only. Use the side of the quote an
  // order would encounter, and refuse single-price feeds for order triggers.
  const order = kind.includes("-");
  if (order && (prev.bid===prev.ask || next.bid===next.ask)) return false;
  const price=(q:AlertQuote)=>kind.startsWith("buy-")?q.ask:kind.startsWith("sell-")?q.bid:(q.bid+q.ask)/2;
  const a=price(prev), b=price(next);
  const up=a<level&&b>=level, down=a>level&&b<=level;
  if(kind==="cross")return up||down;
  return kind==="above"||kind==="buy-stop"||kind==="sell-limit"?up:down;
}
