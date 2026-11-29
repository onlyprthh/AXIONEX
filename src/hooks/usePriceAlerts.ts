import { useEffect, useState } from "react";
import { getAdapter } from "../adapter/registry.ts";
import { useMarketInterest } from "../market/index.ts";
import { alertsCollection, ownerId, SYNC_REMOTE_EVENT, type AlertRow } from "../services/persistence.ts";
import { useTradingStore } from "../services/store.tsx";
import { toast } from "../services/toast.ts";
import { alreadyPastLevel, crossesPrice, belongsToAlertOwner, isPriceAlert, quoteIsFresh, quoteSeriesChanged, PRICE_ALERT_NAMES, type PriceAlertType, type AlertQuote } from "../lib/price-alerts.ts";
import { raisePriceAlarm, readPersistedAlarms, stopLocalAlarms } from "../lib/alert-sound.ts";
import { broadcastAlertFired, newTabId, subscribeAlertFired, withAlertFiring } from "../lib/alert-firing.ts";
import { displayTicker } from "../market/symbols.ts";

export const ALERTS_CHANGED = "nexus-price-alerts-changed";

/** One tab's id for the cross-tab firing claim (G2). */
const tabId = newTabId();

export function readPriceAlerts() {
  const owner = ownerId();
  return alertsCollection.getAll().filter(row => isPriceAlert(row) && belongsToAlertOwner(row, owner));
}

/** True when an armed alert's price is already past its level (G6): it waits for a round trip. */
export function isAlertAlreadyPast(row: AlertRow): boolean {
  if (!row.enabled) return false;
  const q = useTradingStore.getState().ticks[row.symbol];
  if (!q || !quoteIsFresh(q)) return false;
  return alreadyPastLevel(row.condition.kind as PriceAlertType, Number(row.condition.price), q);
}

export function usePriceAlerts() {
  const [rows, setRows] = useState(readPriceAlerts);
  useMarketInterest(rows.filter(row => row.enabled).map(row => row.symbol), "alerts");
  useEffect(() => {
    let cancelled = false;
    const refresh = () => { if (!cancelled) setRows(readPriceAlerts()); };
    void alertsCollection.load().then(refresh).catch(() => undefined);
    window.addEventListener(ALERTS_CHANGED, refresh);
    window.addEventListener(SYNC_REMOTE_EVENT, refresh);
    // G5: an alarm the user has not stopped survives reload/logout — resume it on mount.
    for (const alarm of readPersistedAlarms()) raisePriceAlarm(alarm);
    return () => {
      cancelled = true;
      window.removeEventListener(ALERTS_CHANGED, refresh);
      window.removeEventListener(SYNC_REMOTE_EVENT, refresh);
      stopLocalAlarms();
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
    const effectOwner = ownerId();
    let active = true;
    // G7: baseline kept across a feed/basis change so a flap back to the
    // old feed can still be judged; otherwise the alert re-arms on the new feed.
    const pendingRearm = new Map<string, { baseline: AlertQuote; candidate: AlertQuote }>();
    for (const symbol of bySymbol.keys()) {
      const quote = useTradingStore.getState().ticks[symbol];
      if (quote && quoteIsFresh(quote)) previous.set(symbol, quote);
    }

    // G2: a firing in another tab must not fire here too — record it and refresh from the shared row.
    const unsubscribeFired = subscribeAlertFired((message) => {
      firing.add(message.alertId);
      window.dispatchEvent(new Event(ALERTS_CHANGED));
    });

    async function fireAlert(row: AlertRow, q: AlertQuote): Promise<void> {
      // G2 (corrected): hold the per-alert Web Lock for the whole
      // fire-and-save section. A competing tab waits, then re-reads
      // and finds the alert disabled — it never sounds.
      if (!active || ownerId() !== effectOwner) return;
      firing.add(row.id);
      const fired = await withAlertFiring(row.id, tabId, async () => {
        if (!active || ownerId() !== effectOwner) return;
        // Re-read immediately before firing: a deleted or paused alert must
        // not fire from an older in-memory definition.
        const current = alertsCollection.get(row.id);
        if (!current?.enabled || current.revision !== row.revision || !belongsToAlertOwner(current, ownerId())) return;
        const kind = row.condition.kind as PriceAlertType;
        const price = Number(row.condition.price);
        const symbol = displayTicker(row.symbol);
        const detail = `${PRICE_ALERT_NAMES[kind]} ${price}`;
        const played = raisePriceAlarm({ id: row.id, symbol, detail });
        broadcastAlertFired({ alertId: row.id, tabId, symbol, detail, at: new Date().toISOString() });
        const basis = q.priceBasis === "bid-ask" ? "" : " · Indicative/last quote";
        toast.warning(`${symbol} · Price alert`, `${detail}${basis}${played ? "" : " · Sound not enabled"}`);
        // Re-read once more before saving, inside the same lock, so the
        // trigger_count bump is atomic with respect to other tabs.
        const fresh = alertsCollection.get(row.id) ?? current;
        const saved = alertsCollection.save({ ...fresh, enabled: false, trigger_count: fresh.trigger_count + 1, last_triggered_at: new Date().toISOString() });
        window.dispatchEvent(new Event(ALERTS_CHANGED));
        // G10: a failed fire-time write is surfaced, never swallowed —
        // the trigger is recorded locally either way, but the cloud
        // write retries from the outbox (see the sync panel's dead letters).
        const ok = await saved.catch(() => false);
        if (!ok) toast.warning(`${symbol} · Price alert`, "Alert fired, but the trigger could not be saved to the cloud yet — it will retry. Check the sync panel if it stays pending.");
      }).catch(() => {
        if (active && ownerId() === effectOwner) toast.warning("Price alert", "Alert firing could not be coordinated; waiting for the next valid crossing.");
        return false;
      });
      if (!fired) firing.delete(row.id);
    }

    // The UI coalesces store updates to animation frames. An alert must see
    // each accepted market tick to catch a crossing followed by a reversal.
    const unsubscribe = getAdapter().marketData.subscribe(event => {
      if (event.type !== "tick" || event.timestamp == null) return;
      const watches = bySymbol.get(event.symbol);
      if (!watches) return;
      const quote = { ...event, timestamp: event.timestamp };
      if (!quoteIsFresh(quote)) return;
      const last = previous.get(event.symbol);
      if (last && last.source === quote.source && last.timestamp > quote.timestamp) return;
      // G7: never compare prices across feeds as if they were one
      // series. Keep the old baseline for one more tick; a flap back
      // to the old feed is judged against it. A second consecutive tick
      // on the new feed means the old feed is gone — re-arm on the new
      // feed's baseline instead (the crossing across the change is not
      // fired; the G6 "already past level" state shows if the new
      // price is already past the level).
      if (last && quoteSeriesChanged(last, quote)) {
        const rearm = pendingRearm.get(event.symbol);
        if (rearm && !quoteSeriesChanged(rearm.candidate, quote)) {
          pendingRearm.delete(event.symbol);
          previous.set(event.symbol, quote);
        } else {
          // A -> B -> C is not two consecutive quotes from B. Preserve
          // the original comparable baseline until one source stabilizes.
          pendingRearm.set(event.symbol, {baseline:last,candidate:quote});
        }
        return;
      }
      const kept = pendingRearm.get(event.symbol);
      if (kept && !quoteSeriesChanged(kept.baseline,quote)) {
        pendingRearm.delete(event.symbol);
        previous.set(event.symbol, quote);
        // A long outage invalidates the original baseline even if the
        // same source eventually returns.
        if (!quoteIsFresh(kept.baseline)) return;
        for (const row of watches) {
          if (firing.has(row.id)) continue;
          const kind = row.condition.kind as PriceAlertType;
          if (!crossesPrice(kind, Number(row.condition.price), kept.baseline, quote)) continue;
          void fireAlert(row, quote);
        }
        return;
      }
      pendingRearm.delete(event.symbol);
      previous.set(event.symbol, quote);
      if (!last || last.source !== quote.source || !quoteIsFresh(last)) return;

      for (const row of watches) {
        if (firing.has(row.id)) continue;
        const kind = row.condition.kind as PriceAlertType;
        const price = Number(row.condition.price);
        if (!crossesPrice(kind, price, last, quote)) continue;
        void fireAlert(row, quote);
      }
    });
    return () => { active = false; unsubscribe(); unsubscribeFired(); };
  }, [rows]);
}
