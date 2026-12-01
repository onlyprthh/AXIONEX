import { afterEach, describe, expect, it, vi } from "vitest";
import { createBinanceProvider } from "../market/feeds/binance.ts";

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 0; // CONNECTING — never opens on its own
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send = vi.fn();
  close = vi.fn();
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
}

/**
 * Binance backup connect timeout + WS stall (fix/sweep-correctness):
 * exchangeInfo is bounded by 8 s (a hung fetch used to memoise a dead
 * promise) and a socket whose handshake never completes is closed
 * after 10 s so onclose drives the reconnect, like the relay.
 */
describe("binance connect timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
    FakeSocket.instances = [];
  });

  it("closes a socket that never opens after 10s, and onclose drives the reconnect", async () => {
    vi.useFakeTimers();
    const p = createBinanceProvider({ webSocketImpl: FakeSocket as unknown as typeof WebSocket });
    p.setInterest(["BINANCE:BTCUSDT"], () => undefined);
    expect(FakeSocket.instances).toHaveLength(1);
    const ws = FakeSocket.instances[0]!;
    expect(ws.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(9999);
    expect(ws.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.close).toHaveBeenCalledTimes(1);
    // The close drives onclose, which schedules a reconnect (1 s
    // backoff on the first attempt); the new socket opens the stream.
    ws.onclose?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    p.dispose?.();
  });

  it("does not close a socket that opened in time", async () => {
    vi.useFakeTimers();
    const p = createBinanceProvider({ webSocketImpl: FakeSocket as unknown as typeof WebSocket });
    p.setInterest(["BINANCE:BTCUSDT"], () => undefined);
    const ws = FakeSocket.instances[0]!;
    ws.readyState = 1;
    ws.onopen?.();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ws.close).not.toHaveBeenCalled();
    p.dispose?.();
  });

  it("times out a hung exchangeInfo after 8s and clears the memoised promise", async () => {
    // Real timers: Node's AbortSignal.timeout is not driven by fake timers.
    let calls = 0;
    const fetchImpl = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      calls += 1;
      if (calls === 1) {
        return new Promise<never>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) return;
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify({ symbols: [{ symbol: "BTCUSDT", status: "TRADING", baseAsset: "BTC", quoteAsset: "USDT", filters: [] }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    const p = createBinanceProvider({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const listSymbols = p.listSymbols!;
    await expect(listSymbols()).rejects.toThrow();
    // The dead promise was cleared: the next call re-fetches and succeeds.
    await expect(listSymbols()).resolves.toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    p.dispose?.();
  }, 20_000);
});
