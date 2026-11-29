import { raceWithSignal } from "../abort.ts";
import type { LiveTick, MarketProvider } from "../types.ts";
import { feedStatus } from "./status.ts";

/** Poll exact exchange trade events without substituting candle times or receipt times. */
export function createRecentTradesPoll(
  provider: string,
  toVenueId: (id: string) => string | null,
  fetchTrade: (venueId: string, signal: AbortSignal) => Promise<{ price: number; timestamp: number }>,
): Pick<MarketProvider, "setInterest" | "dispose"> {
  let wanted = new Map<string, string>();
  let emit: ((tick: LiveTick) => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let request: AbortController | undefined;
  let failures = 0;
  const previous = new Map<string, { price: number; timestamp: number }>();

  async function poll() {
    if (!wanted.size || request) return;
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort(), 6_000);
    let available = false;
    try {
      const batch = await raceWithSignal(Promise.allSettled([...new Set(wanted.values())].map(async venueId => {
        const trade = await fetchTrade(venueId, controller.signal);
        return { venueId, trade };
      })), controller.signal);
      if (controller.signal.aborted) return;
      for (const result of batch) {
        if (result.status !== "fulfilled") continue;
        const { venueId, trade } = result.value;
        const { price, timestamp } = trade;
        const age = Date.now() - timestamp;
        if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(age) || age < -5_000 || age > 60_000) continue;
        for (const [id, mapped] of wanted) {
          if (mapped !== venueId) continue;
          available = true;
          const last = previous.get(id);
          if (last && (timestamp < last.timestamp || (timestamp === last.timestamp && price === last.price))) continue;
          previous.set(id, trade);
          emit?.({ symbol: id, bid: price, ask: price, timestamp, priceBasis: "last" });
        }
      }
    } catch {
      // Deadline or a caller ending interest. Polled trades have no fallback to candles.
    } finally {
      clearTimeout(timeout);
      if (request === controller) {
        request = undefined;
        if (available) {
          failures = 0;
          if (feedStatus.get(provider).msg !== "serving recent trades via REST poll") feedStatus.report(provider, "cached", "serving recent trades via REST poll");
        } else if (++failures === 3) {
          feedStatus.report(provider, "reconnecting", "no recent trades — retrying");
        }
      }
    }
  }

  function dispose() {
    wanted.clear();
    previous.clear();
    emit = undefined;
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    request?.abort();
    request = undefined;
    failures = 0;
  }

  return {
    setInterest(ids, onTick) {
      const next = new Map<string, string>();
      for (const id of ids) {
        const venueId = toVenueId(id);
        if (venueId) next.set(id, venueId);
      }
      if (next.size === 0) {
        dispose();
        return;
      }
      for (const id of previous.keys()) if (!next.has(id)) previous.delete(id);
      wanted = next;
      emit = onTick;
      if (timer === undefined) {
        feedStatus.report(provider, "connecting", "requesting recent trades");
        timer = setInterval(() => void poll(), 2_000);
      }
      void poll();
    },
    dispose,
  };
}
