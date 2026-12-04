import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MarketDataBridge } from "../components/MarketDataBridge.tsx";
import { useTradingStore } from "../services/store.tsx";
import { wsClient } from "../services/ws.ts";
import { queryKeys } from "../services/queries.ts";
import { setAdapter } from "../adapter/registry.ts";
import { type MarketEvent, type MarketDataSource } from "../adapter/types.ts";

afterEach(() => { wsClient.disconnect(); vi.restoreAllMocks(); });

describe("market event integrity", () => {
  it("does not forward a tick with absent or invalid exchange time", () => {
    const previous = useTradingStore.getState().updateTick;
    const updateTick = vi.fn();
    useTradingStore.setState({ updateTick });
    const client = new QueryClient();
    const view = render(<QueryClientProvider client={client}><MarketDataBridge /></QueryClientProvider>);
    try {
      act(() => {
        const base = {eventType:"MarketTick",symbol:"FX:EURUSD",bid:1,ask:1};
        wsClient.emit("market-data", base);
        wsClient.emit("market-data", {...base, occurredAt:"unparseable"});
        wsClient.emit("market-data", {...base, occurredAt:1760000000000});
      });
      expect(updateTick).toHaveBeenCalledTimes(1);
      // 7th arg is the relay's TradingView server time (undefined here:
      // the event carries none, and the countdown falls back to the laptop).
      // 8th arg is the last trade price (undefined here: the event carries
      // none, and the live candle falls back to the bid/ask mid).
      expect(updateTick).toHaveBeenCalledWith("FX:EURUSD",1,1,1760000000000,undefined,undefined,undefined,undefined);
    } finally { view.unmount(); client.clear(); useTradingStore.setState({updateTick:previous}); }
  });
  it("forwards the last trade price to the store as the 8th arg", () => {
    // fix/live-candle: the live candle's close tracks `last`, so the
    // bridge must pass it through — a MarketTick that carries one must
    // reach updateTick with it intact.
    const previous = useTradingStore.getState().updateTick;
    const updateTick = vi.fn();
    useTradingStore.setState({ updateTick });
    const client = new QueryClient();
    const view = render(<QueryClientProvider client={client}><MarketDataBridge /></QueryClientProvider>);
    try {
      act(() => {
        wsClient.emit("market-data", {eventType:"MarketTick",symbol:"FX:EURUSD",bid:1,ask:1,occurredAt:1760000000000,last:1.0005});
      });
      expect(updateTick).toHaveBeenCalledTimes(1);
      expect(updateTick).toHaveBeenCalledWith("FX:EURUSD",1,1,1760000000000,undefined,undefined,undefined,1.0005);
    } finally { view.unmount(); client.clear(); useTradingStore.setState({updateTick:previous}); }
  });
  it("rejects malformed and out-of-order candles while allowing updates within a bar", () => {
    const store = useTradingStore.getState();
    const saved = store.liveCandleUpdates;
    const symbol = "TEST:INTEGRITY";
    const key = symbol + ":1m";
    const bar = {open:1,high:2,low:1,close:2,timestamp:1760000000000};
    try {
      store.updateCandleFromWs(symbol,"1m",bar);
      store.updateCandleFromWs(symbol,"1m",{...bar,timestamp:bar.timestamp-60000});
      store.updateCandleFromWs(symbol,"1m",{...bar,high:0});
      store.updateCandleFromWs(symbol,"1m",{...bar,volume:NaN});
      expect(useTradingStore.getState().liveCandleUpdates[key]).toEqual(bar);
      store.updateCandleFromWs(symbol,"1m",{...bar,close:1.5});
      expect(useTradingStore.getState().liveCandleUpdates[key]?.close).toBe(1.5);
    } finally { useTradingStore.setState({liveCandleUpdates:saved}); }
  });
  it("ignores delayed callbacks and connection timers after disconnect", async () => {
    let emit!: (event: MarketEvent) => void;
    const marketData: MarketDataSource = {getSymbols:async()=>[],getCandles:async()=>[],subscribe:handler=>{emit=handler;return()=>undefined;}};
    const restore = setAdapter({name:"delayed",marketData});
    const handler = vi.fn();
    const off = wsClient.subscribe("market-data",handler);
    try {
      wsClient.connect();
      wsClient.disconnect();
      emit({type:"tick",symbol:"FX:EURUSD",bid:1,ask:1,timestamp:1760000000000});
      await new Promise(resolve=>setTimeout(resolve,5));
      expect(handler).not.toHaveBeenCalled();
      expect(wsClient.state).toBe("disconnected");
    } finally { off(); wsClient.disconnect(); restore(); }
  });
});

describe("position event ordering",()=>{
  it("does not resurrect a position closed before its batched open is flushed",()=>{
    vi.useFakeTimers();
    const client=new QueryClient();
    const view=render(<QueryClientProvider client={client}><MarketDataBridge /></QueryClientProvider>);
    const accountId="account-ordering",positionId="position-ordering";
    const key=queryKeys.trading.positions(accountId);
    try {
      act(()=>{
        wsClient.emit("positions",{eventType:"PositionOpened",accountId,positionId,_entity:{id:positionId,symbolName:"FX:EURUSD",side:"BUY",quantity:1}});
        wsClient.emit("positions",{eventType:"PositionClosed",accountId,positionId});
        vi.advanceTimersByTime(60);
      });
      expect(client.getQueryData(key)).toEqual([]);
    } finally {view.unmount();client.clear();vi.useRealTimers();}
  });
  it("retains an update received before a buffered open is flushed",()=>{
    vi.useFakeTimers();
    const client=new QueryClient();
    const view=render(<QueryClientProvider client={client}><MarketDataBridge /></QueryClientProvider>);
    const accountId="account-update",positionId="position-update";
    try {
      act(()=>{
        wsClient.emit("positions",{eventType:"PositionOpened",accountId,positionId,_entity:{id:positionId,symbolName:"FX:EURUSD",side:"BUY",quantity:1}});
        wsClient.emit("positions",{eventType:"PositionUpdated",accountId,positionId,quantity:2,unrealizedPnl:9});
        vi.advanceTimersByTime(60);
      });
      expect(client.getQueryData(queryKeys.trading.positions(accountId))).toEqual([expect.objectContaining({id:positionId,quantity:2,unrealizedPnl:9})]);
    } finally {view.unmount();client.clear();vi.useRealTimers();}
  });
});
