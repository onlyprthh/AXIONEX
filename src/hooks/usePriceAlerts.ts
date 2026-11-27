import { useEffect, useState } from "react";
import { useMarketInterest } from "../market/index.ts";
import { alertsCollection, ownerId, SYNC_REMOTE_EVENT, type AlertRow } from "../services/persistence.ts";
import { useTradingStore } from "../services/store.tsx";
import { toast } from "../services/toast.ts";
import { crossesPrice, belongsToAlertOwner, isPriceAlert, quoteIsFresh, PRICE_ALERT_NAMES, type PriceAlertType, type AlertQuote } from "../lib/price-alerts.ts";
import { raisePriceAlarm, stopAllPriceAlarms } from "../lib/alert-sound.ts";
import { displayTicker } from "../market/symbols.ts";

export const ALERTS_CHANGED = "nexus-price-alerts-changed";
export function readPriceAlerts(){const owner=ownerId();return alertsCollection.getAll().filter(row=>isPriceAlert(row)&&belongsToAlertOwner(row,owner));}

export function usePriceAlerts() {
  const [rows,setRows]=useState<AlertRow[]>(()=>readPriceAlerts());
  useMarketInterest(rows.filter(r=>r.enabled).map(r=>r.symbol));
  useEffect(()=>{
    let cancelled=false;
    const refresh=()=>{if(!cancelled)setRows(readPriceAlerts());};
    void alertsCollection.load().then(refresh).catch(()=>undefined);
    window.addEventListener(ALERTS_CHANGED,refresh);
    window.addEventListener(SYNC_REMOTE_EVENT,refresh);
    return()=>{cancelled=true;window.removeEventListener(ALERTS_CHANGED,refresh);window.removeEventListener(SYNC_REMOTE_EVENT,refresh);stopAllPriceAlarms();};
  },[]);
  useEffect(()=>{
    const prev=new Map<string,AlertQuote>();
    const firing=new Set<string>();
    for(const row of rows){const q=useTradingStore.getState().ticks[row.symbol];if(q&&quoteIsFresh(q))prev.set(row.id,q); }
    return useTradingStore.subscribe((state,old)=>{
      if(state.ticks===old.ticks)return;
      for(const row of rows){
        if(!row.enabled||firing.has(row.id))continue;
        const q=state.ticks[row.symbol];
        if(!q||!quoteIsFresh(q)){prev.delete(row.id);continue;}
        const last=prev.get(row.id);
        if(last===q)continue;
        prev.set(row.id,q);
        if(!last||!quoteIsFresh(last)||!crossesPrice(row.condition.kind as PriceAlertType,Number(row.condition.price),last,q))continue;
        // Re-read immediately before firing: a deleted or paused alert must
        // not fire from an older in-memory definition.
        const current=alertsCollection.get(row.id);
        if(!current?.enabled||current.revision!==row.revision||!belongsToAlertOwner(current,ownerId()))continue;
        firing.add(row.id);
        const played=raisePriceAlarm({id:row.id,symbol:displayTicker(row.symbol),detail:`${PRICE_ALERT_NAMES[row.condition.kind as PriceAlertType]} ${row.condition.price}`});
        toast.warning(displayTicker(row.symbol)+" · Price alert",`${PRICE_ALERT_NAMES[row.condition.kind as PriceAlertType]} ${row.condition.price}${q.priceBasis==="bid-ask"?"":" · Indicative/last quote"}${played?"":" · Sound not enabled"}`);
        const saved=alertsCollection.save({...current,enabled:false,trigger_count:current.trigger_count+1,last_triggered_at:new Date().toISOString()});
        window.dispatchEvent(new Event(ALERTS_CHANGED));
        void saved.catch(()=>undefined);
      }
    });
  },[rows]);
}
