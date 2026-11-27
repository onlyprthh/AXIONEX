import { useEffect, useState } from "react";
import { getAdapter } from "../adapter/registry.ts";
import { useMarketInterest } from "../market/index.ts";
import { alertsCollection, ownerId, SYNC_REMOTE_EVENT, type AlertRow } from "../services/persistence.ts";
import { useTradingStore } from "../services/store.tsx";
import { toast } from "../services/toast.ts";
import { crossesPrice, belongsToAlertOwner, isPriceAlert, quoteIsFresh, PRICE_ALERT_NAMES, type PriceAlertType, type AlertQuote } from "../lib/price-alerts.ts";
import { raisePriceAlarm, stopAllPriceAlarms } from "../lib/alert-sound.ts";
import { displayTicker } from "../market/symbols.ts";

export const ALERTS_CHANGED = "nexus-price-alerts-changed";

export function readPriceAlerts() {
  const owner = ownerId();
  return alertsCollection.getAll().filter(row => isPriceAlert(row) && belongsToAlertOwner(row, owner));
}

export function usePriceAlerts() {
  const [rows, setRows] = useState(readPriceAlerts);
  useMarketInterest(rows.filter(row => row.enabled).map(row => row.symbol));
  useEffect(() => {
    let cancelled = false;
    const refresh = () => { if (!cancelled) setRows(readPriceAlerts()); };
    void alertsCollection.load().then(refresh).catch(() => undefined);
    window.addEventListener(ALERTS_CHANGED, refresh);
    window.addEventListener(SYNC_REMOTE_EVENT, refresh);
    return () => {
      cancelled = true;
      window.removeEventListener(ALERTS_CHANGED, refresh);
      window.removeEventListener(SYNC_REMOTE_EVENT, refresh);
      stopAllPriceAlarms();
    };
  }, []);
  useEffect(() => {
    const bySymbol = new Map<string, AlertRow[]>();
    for (const row of rows) {
      if (!row.enabled) continue;
      const group = bySymbol.get(row.symbol) ?? [];
      group.push(row);
      bySymbol.set(row.symbol, group);
    }
    if (!bySymbol.size) return;

    const previous = new Map<string, AlertQuote & { source?: string }>();
    const firing = new Set<string>();
    for (const symbol of bySymbol.keys()) {
      const quote = useTradingStore.getState().ticks[symbol];
      if (quote && quoteIsFresh(quote)) previous.set(symbol, quote);
    }
    // The UI coalesces store updates to animation frames. An alert must see
    // each accepted market tick to catch a crossing followed by a reversal.
    return getAdapter().marketData.subscribe(event => {
      if (event.type !== "tick" || event.timestamp == null) return;
      const watches = bySymbol.get(event.symbol);
      if (!watches) return;
      const quote = { ...event, timestamp: event.timestamp };
      if (!quoteIsFresh(quote)) return;
      const last = previous.get(event.symbol);
      if (last && last.source === quote.source && last.timestamp > quote.timestamp) return;
      previous.set(event.symbol, quote);
      if (!last || last.source !== quote.source || !quoteIsFresh(last)) return;

      for (const row of watches) {
        if (firing.has(row.id)) continue;
        const kind = row.condition.kind as PriceAlertType;
        const price = Number(row.condition.price);
        if (!crossesPrice(kind, price, last, quote)) continue;
        // Re-read before firing: a deleted or paused alert may still be in the subscription.
        const current = alertsCollection.get(row.id);
        if (!current?.enabled || current.revision !== row.revision || !belongsToAlertOwner(current, ownerId())) continue;
        firing.add(row.id);
        const symbol = displayTicker(row.symbol);
        const detail = `${PRICE_ALERT_NAMES[kind]} ${price}`;
        const played = raisePriceAlarm({ id: row.id, symbol, detail });
        const basis = quote.priceBasis === "bid-ask" ? "" : " · Indicative/last quote";
        toast.warning(`${symbol} · Price alert`, `${detail}${basis}${played ? "" : " · Sound not enabled"}`);
        const saved = alertsCollection.save({ ...current, enabled: false, trigger_count: current.trigger_count + 1, last_triggered_at: new Date().toISOString() });
        window.dispatchEvent(new Event(ALERTS_CHANGED));
        void saved.catch(() => undefined);
      }
    });
  }, [rows]);
}
