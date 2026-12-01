import { afterEach, describe, expect, it, vi } from "vitest";
import { createBybitProvider } from "../market/feeds/bybit.ts";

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
 * Bybit WS stall (fix/sweep-correctness): a socket whose handshake never
 * completes is closed after 10 s so onclose drives the reconnect, like
 * the relay (and Binance). One timer per category.
 */
describe("bybit connect timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
    FakeSocket.instances = [];
  });

  it("closes a socket that never opens after 10s, and onclose drives the reconnect", async () => {
    vi.useFakeTimers();
    const p = createBybitProvider({ webSocketImpl: FakeSocket as unknown as typeof WebSocket });
    p.setInterest(["BYBIT:BTCUSDT"], () => undefined);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0]!.url).toBe("wss://stream.bybit.com/v5/public/linear");
    const ws = FakeSocket.instances[0]!;
    expect(ws.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(9999);
    expect(ws.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.close).toHaveBeenCalledTimes(1);
    // onclose schedules a reconnect after RECONNECT_MS (2 s).
    ws.onclose?.();
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeSocket.instances).toHaveLength(2);
    p.dispose?.();
  });

  it("does not close a socket that opened in time", async () => {
    vi.useFakeTimers();
    const p = createBybitProvider({ webSocketImpl: FakeSocket as unknown as typeof WebSocket });
    p.setInterest(["BYBIT:BTCUSDT"], () => undefined);
    const ws = FakeSocket.instances[0]!;
    ws.readyState = 1;
    ws.onopen?.();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ws.close).not.toHaveBeenCalled();
    p.dispose?.();
  });
});
