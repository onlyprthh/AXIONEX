import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { __clearAdapter, setAdapter } from "../adapter/registry.ts";
import { OpenChartsProvider } from "../adapter/provider.tsx";
import { createCompositeMarketData } from "../market/composite.ts";
import { createTvRelayProvider, TV_RELAY_PROVIDER_ID } from "../market/feeds/tvRelayAdapter.ts";
import { feedStatus } from "../market/feeds/status.ts";
import { useChartHistoryState } from "../services/queries.ts";
import { useMarketInterest } from "../market/hooks.ts";
import type { MarketProvider } from "../market/types.ts";
import { wsClient } from "../services/ws.ts";

const BASE = "http://localhost:8787";
const SYMBOL = "FX:EURUSD";
const TIMEFRAME = "15m";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function bars(count: number) {
  const nowSec = Math.floor(Date.now() / 1000 / 900) * 900;
  return Array.from({ length: count }, (_, i) => {
    const time = nowSec - (count - 1 - i) * 900;
    const close = 1.09 + i * 0.00001;
    return { time, open: close, high: close + 0.00005, low: close - 0.00005, close, volume: 10 };
  });
}

type FakeSocketShape = {
  url: string;
  sent: string[];
  onopen: (() => void) | null;
  onmessage: ((e: { data: string }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  readyState: number;
  close: () => void;
};

let sockets: FakeSocketShape[] = [];

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  constructor(public readonly url: string) {
    sockets.push(this as unknown as FakeSocketShape);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

const realWebSocket = globalThis.WebSocket;

function makeFetch(historyStatus = 200) {
  return vi.fn(async (url: string) => {
    if (url.includes("/history")) return jsonResponse({ bars: bars(300) }, historyStatus);
    if (url.includes("/quotes")) {
      return jsonResponse({ [SYMBOL]: { symbol: SYMBOL, last: 1.0917, bid: 1.09165, ask: 1.09175, provider: TV_RELAY_PROVIDER_ID, asOfMs: Date.now() } });
    }
    if (url.includes("/health")) return jsonResponse({ ok: true });
    if (url.includes("/symbol")) {
      return jsonResponse({ description: "Euro / U.S. Dollar", type: "forex", pricescale: 100000, minmov: 1, exchange: "FX", listed_exchange: "OANDA" });
    }
    return jsonResponse({}, 404);
  });
}

function Probe({ onHistory }: { onHistory: (n: number) => void }) {
  useMarketInterest([SYMBOL]);
  const { data } = useChartHistoryState(SYMBOL, TIMEFRAME, 300, 2000);
  onHistory(data?.candles.length ?? 0);
  return null;
}

beforeEach(() => {
  sockets = [];
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  localStorage.clear();
});

afterEach(() => {
  globalThis.WebSocket = realWebSocket;
  wsClient.disconnect();
  __clearAdapter();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("chart auto-load on first mount", () => {
  it("subscribes the relay stream and loads chart history without any click", async () => {
    const fetchImpl = makeFetch();
    const md = createCompositeMarketData(
      [createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch })],
      { hybrid: true, backupProviders: [] },
    );
    const adapter = { name: "test-live", marketData: md } as Parameters<typeof setAdapter>[0];
    setAdapter(adapter);

    const seenHistory: number[] = [];
    const view = render(
      <OpenChartsProvider adapter={adapter} fallback={<div>loading</div>}>
        <Probe onHistory={(n) => seenHistory.push(n)} />
      </OpenChartsProvider>,
    );
    try {
      // Boot completes and the probe mounts; interest + history fire.
      await waitFor(() => expect(sockets.length).toBeGreaterThan(0), { timeout: 5000 });
      expect(sockets[0]!.url).toBe("ws://localhost:8787/stream");
      // The relay must have been contacted at all: no longer "not contacted yet".
      expect(feedStatus.get(TV_RELAY_PROVIDER_ID).state).not.toBe("idle");
      // The chart history query fired for the chart symbol/timeframe.
      await waitFor(
        () => expect(fetchImpl.mock.calls.some(([url]) => String(url).includes("/history") && String(url).includes("FX%3AEURUSD"))).toBe(true),
        { timeout: 5000 },
      );
      await waitFor(() => expect(seenHistory.some((n) => n > 0)).toBe(true), { timeout: 5000 });

      // A bar arriving on the stream reaches the market-data subscribers as a tick.
      const ticks: Array<{ symbol: string }> = [];
      const off = md.subscribe((event) => {
        if (event.type === "tick") ticks.push(event);
      });
      await act(async () => {
        sockets[0]!.onopen?.();
        sockets[0]!.onmessage?.({
          data: JSON.stringify({
            type: "bar",
            symbol: SYMBOL,
            timeframe: TIMEFRAME,
            bar: { time: Math.floor(Date.now() / 1000), open: 1.09, high: 1.09, low: 1.09, close: 1.0917, volume: 1 },
          }),
        });
      });
      expect(ticks.map((t) => t.symbol)).toContain(SYMBOL);
      off();
    } finally {
      view.unmount();
    }
  });

  it("recovers the chart history when the first loads fail (cold relay) — no click needed", async () => {
    let historyCalls = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("/history")) {
        historyCalls += 1;
        // A cold relay 502s the first loads (new TradingView session /
        // rate limit), then answers.
        if (historyCalls <= 3) return jsonResponse({ error: "WebSocket error: Unexpected server response: 429" }, 502);
        return jsonResponse({ bars: bars(300) });
      }
      if (url.includes("/quotes")) {
        return jsonResponse({ [SYMBOL]: { symbol: SYMBOL, last: 1.0917, bid: 1.09165, ask: 1.09175, provider: TV_RELAY_PROVIDER_ID, asOfMs: Date.now() } });
      }
      return jsonResponse({}, 404);
    });
    const md = createCompositeMarketData(
      [createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch })],
      { hybrid: true, backupProviders: [] },
    );
    const adapter = { name: "test-live", marketData: md } as Parameters<typeof setAdapter>[0];
    setAdapter(adapter);

    const seenHistory: number[] = [];
    const view = render(
      <OpenChartsProvider adapter={adapter} fallback={<div>loading</div>}>
        <Probe onHistory={(n) => seenHistory.push(n)} />
      </OpenChartsProvider>,
    );
    try {
      // The chart must recover on its own, well inside a minute, without
      // any click: the first loads 502, the query retries, and the
      // no-data refetch keeps trying until bars arrive.
      await waitFor(() => expect(seenHistory.some((n) => n > 0)).toBe(true), { timeout: 45000 });
    } finally {
      view.unmount();
    }
  }, 60000);

  it("recovers the stream when the first socket drops — no click needed", async () => {
    const fetchImpl = makeFetch();
    const md = createCompositeMarketData(
      [createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch })],
      { hybrid: true, backupProviders: [] },
    );
    const adapter = { name: "test-live", marketData: md } as Parameters<typeof setAdapter>[0];
    setAdapter(adapter);

    const seenHistory: number[] = [];
    const view = render(
      <OpenChartsProvider adapter={adapter} fallback={<div>loading</div>}>
        <Probe onHistory={(n) => seenHistory.push(n)} />
      </OpenChartsProvider>,
    );
    try {
      await waitFor(() => expect(sockets.length).toBeGreaterThan(0), { timeout: 5000 });
      // The first handshake dies immediately (cold relay).
      await act(async () => {
        sockets[0]!.onclose?.();
      });
      // The provider must reconnect on its own and re-subscribe.
      await waitFor(() => expect(sockets.length).toBe(2), { timeout: 5000 });
      const ticks: Array<{ symbol: string }> = [];
      const off = md.subscribe((event) => {
        if (event.type === "tick") ticks.push(event);
      });
      await act(async () => {
        sockets[1]!.onopen?.();
        sockets[1]!.onmessage?.({
          data: JSON.stringify({
            type: "bar",
            symbol: SYMBOL,
            timeframe: TIMEFRAME,
            bar: { time: Math.floor(Date.now() / 1000), open: 1.09, high: 1.09, low: 1.09, close: 1.0917, volume: 1 },
          }),
        });
      });
      expect(sockets[1]!.sent).toContain(JSON.stringify({ type: "subscribe", symbol: SYMBOL, timeframe: TIMEFRAME }));
      expect(ticks.map((t) => t.symbol)).toContain(SYMBOL);
      off();
    } finally {
      view.unmount();
    }
  });

  it("retries the interest push after a throw instead of wedging it", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const setSymbolInterest = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("boom");
      })
      .mockImplementation(() => undefined);
    const md = { setSymbolInterest, getFeedMode: () => "relay" as const };
    setAdapter({ name: "throwing", marketData: md } as unknown as Parameters<typeof setAdapter>[0]);

    function Probe({ symbols }: { symbols: string[] }) {
      useMarketInterest(symbols);
      return null;
    }
    const view = render(<Probe symbols={[SYMBOL]} />);
    try {
      // First push throws; the dedup must NOT record it.
      await act(async () => {});
      expect(setSymbolInterest).toHaveBeenCalledTimes(1);
      // A second owner with the SAME symbols re-pushes and succeeds —
      // with the old record-first order this second push was swallowed
      // by the dedup and the relay was never contacted.
      view.rerender(
        <>
          <Probe symbols={[SYMBOL]} />
          <Probe symbols={[SYMBOL]} />
        </>,
      );
      await act(async () => {});
      expect(setSymbolInterest).toHaveBeenCalledTimes(2);
      expect(setSymbolInterest).toHaveBeenNthCalledWith(2, [SYMBOL]);
    } finally {
      view.unmount();
      errorSpy.mockRestore();
    }
  });

  it("a throwing provider does not block the relay subscription", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const relay = createTvRelayProvider({ baseUrl: BASE, fetchImpl: makeFetch() as unknown as typeof fetch });
    const relayInterest: string[][] = [];
    const origSetInterest = relay.setInterest.bind(relay);
    relay.setInterest = (ids, emit) => {
      relayInterest.push(ids);
      return origSetInterest(ids, emit);
    };
    // Handles only a symbol the relay cannot, and throws on subscribe.
    // Ordered FIRST, so without the per-provider guard its throw would
    // abort the loop before the relay is ever subscribed.
    const bad: MarketProvider = {
      id: "bad",
      timeframes: ["15m"],
      canHandle: (id) => id === "DERIV:frxEURUSD",
      search: async () => [],
      resolve: async () => null,
      getCandles: async () => [],
      getStats: async () => null,
      setInterest: () => {
        throw new Error("bad provider boom");
      },
    };
    const md = createCompositeMarketData([bad, relay], { hybrid: true, backupProviders: [] });
    try {
      md.setSymbolInterest!(["FX:EURUSD", "DERIV:frxEURUSD"]);
      expect(relayInterest).toContainEqual(["FX:EURUSD"]);
    } finally {
      md.disconnect?.();
      errorSpy.mockRestore();
    }
  });

  it("drops a handshake that never completes so the reconnect can rebuild it", async () => {
    vi.useFakeTimers();
    try {
      class HangingSocket {
        static OPEN = 1;
        static CONNECTING = 0;
        static CLOSED = 3;
        sent: string[] = [];
        onopen: (() => void) | null = null;
        onmessage: ((e: { data: string }) => void) | null = null;
        onclose: (() => void) | null = null;
        onerror: (() => void) | null = null;
        readyState = 0;
        constructor(public readonly url: string) {
          sockets.push(this as unknown as FakeSocketShape);
        }
        send(data: string) {
          this.sent.push(data);
        }
        close() {
          this.readyState = 3;
          this.onclose?.();
        }
      }
      globalThis.WebSocket = HangingSocket as unknown as typeof WebSocket;
      const p = createTvRelayProvider({ baseUrl: BASE });
      const ticks: Array<{ symbol: string }> = [];
      p.setInterest(["FX:EURUSD"], (t) => ticks.push(t));
      expect(sockets).toHaveLength(1);
      // Past the 10 s connect timeout the stuck socket is closed, and
      // the 1 s reconnect then opens a fresh one.
      await vi.advanceTimersByTimeAsync(11_500);
      expect(sockets.length).toBe(2);
      p.dispose?.();
    } finally {
      vi.useRealTimers();
    }
  });
});
