import type { MarketProvider } from "../types.ts";
import { feedStatus } from "./status.ts";

export interface TradeEvent { product: string; price: number; timestamp: number }
interface Options {
  provider: string;
  url: string;
  map: (id: string) => string | null;
  subscribe: (products: string[]) => unknown;
  decode: (message: unknown) => TradeEvent[];
  fallback: Pick<MarketProvider, "setInterest" | "dispose">;
  socket?: typeof WebSocket;
  ping?: string;
}

/** Native trade stream with a cancellable REST fallback. No synthetic ticks.
 * Every event must retain its venue product and original exchange clock. */
export function createTradeStream(o: Options): Pick<MarketProvider, "setInterest" | "dispose"> {
  if (!o.socket) return o.fallback;
  const Socket = o.socket;
  let wanted = new Map<string, string>();
  let emit: Parameters<MarketProvider["setInterest"]>[1] | undefined;
  let ws: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setInterval> | undefined;
  let lastFrame = 0, lastTrade = 0, attempts = 0;
  let fallbackOn = false;
  const lastById = new Map<string, TradeEvent>();
  function startFallback() {
    if (fallbackOn || !emit || !wanted.size) return;
    fallbackOn = true;
    o.fallback.setInterest([...wanted.keys()], tick => {
      if (!fallbackOn || !wanted.has(tick.symbol)) return;
      const prev = lastById.get(tick.symbol);
      if (prev && (tick.timestamp < prev.timestamp || (tick.timestamp === prev.timestamp && tick.bid === prev.price))) return;
      lastById.set(tick.symbol, { product: wanted.get(tick.symbol)!, price: tick.bid, timestamp: tick.timestamp });
      emit?.(tick);
    });
  }
  function stopFallback() {
    fallbackOn = false;
    o.fallback.dispose?.();
  }
  function closeSocket() {
    const old = ws;
    ws = undefined;
    if (watchdog !== undefined) clearInterval(watchdog);
    watchdog = undefined;
    if (old) { old.onclose = null; old.onmessage = null; old.onerror = null; old.onopen = null; try { old.close(); } catch { /* already closed */ } }
  }
  function reconnect(reason: string) {
    closeSocket();
    if (!wanted.size || retry !== undefined) return;
    feedStatus.report(o.provider, "reconnecting", reason);
    startFallback();
    retry = setTimeout(() => { retry = undefined; open(); }, Math.min(30_000, 1000 * 2 ** Math.min(attempts++, 5)));
  }
  function open() {
    if (!wanted.size || ws) return;
    let current: WebSocket;
    try { current = new Socket(o.url); } catch { reconnect("WebSocket unavailable; trying REST"); return; }
    ws = current;
    lastFrame = Date.now();
    lastTrade = 0;
    current.onopen = () => {
      if (ws !== current) return;
      lastFrame = Date.now();
      try { current.send(JSON.stringify(o.subscribe([...new Set(wanted.values())]))); }
      catch { reconnect("Subscription failed; retrying"); }
    };
    current.onmessage = event => {
      if (ws !== current) return;
      lastFrame = Date.now();
      let trades: TradeEvent[];
      try {
        if (event.data === "pong") return;
        trades = o.decode(JSON.parse(String(event.data)));
      } catch { return; }
      for (const trade of trades) {
        const age = Date.now() - trade.timestamp;
        if (!Number.isFinite(trade.price) || trade.price <= 0 || !Number.isFinite(age) || age < -5000 || age > 60_000) continue;
        const ids = [...wanted].filter(([, product]) => product === trade.product).map(([id]) => id);
        if (!ids.length) continue;
        lastTrade = Date.now();
        attempts = 0;
        if (fallbackOn) stopFallback();
        feedStatus.tick(o.provider, "Live exchange trades");
        for (const id of ids) {
          const prev = lastById.get(id);
          if (prev && (trade.timestamp < prev.timestamp || (trade.timestamp === prev.timestamp && trade.price === prev.price))) continue;
          lastById.set(id, trade);
          emit?.({ symbol: id, bid: trade.price, ask: trade.price, timestamp: trade.timestamp, priceBasis: "last" });
        }
      }
    };
    current.onerror = () => { if (ws === current) reconnect("WebSocket error; trying REST"); };
    current.onclose = () => { if (ws === current) reconnect("WebSocket closed; retrying"); };
    watchdog = setInterval(() => {
      if (ws !== current) return;
      const now = Date.now();
      if (now - lastFrame > 30_000) { reconnect("WebSocket heartbeat timed out"); return; }
      if (o.ping && current.readyState === 1 && now - lastFrame > 10_000) {
        try { current.send(o.ping); } catch { reconnect("WebSocket heartbeat failed"); return; }
      }
      if (!lastTrade || now - lastTrade > 30_000) {
        if (!fallbackOn) feedStatus.report(o.provider, "cached", "Connected; awaiting recent trades");
        startFallback();
      }
    }, 5000);
  }
  function dispose() {
    if (retry !== undefined) clearTimeout(retry);
    retry = undefined;
    closeSocket();
    stopFallback();
    wanted.clear();
    lastById.clear();
    emit = undefined;
    attempts = 0;
    feedStatus.report(o.provider, "idle", "No active subscription");
  }
  return {
    setInterest(ids, onTick) {
      const next = new Map<string, string>();
      for (const id of ids) { const product = o.map(id); if (product) next.set(id, product); }
      if (next.size === wanted.size && [...next].every(([id, p]) => wanted.get(id) === p)) { emit = onTick; return; }
      dispose();
      wanted = next;
      emit = onTick;
      if (!wanted.size) return;
      feedStatus.report(o.provider, "connecting", "Subscribing to exchange trades");
      startFallback();
      open();
    },
    dispose,
  };
}
