import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTvRelayProvider,
  HISTORY_CACHE_MAX_ENTRIES,
  HISTORY_CACHE_TTL_MS,
  httpToWsUrl,
  mapRelayBar,
  relayBaseUrl,
  TV_RELAY_DEFAULT_URL,
} from "../market/feeds/tvRelayAdapter.ts";

const BASE = "http://localhost:8787";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("relay URL handling", () => {
  it("defaults to localhost:8787", () => {
    expect(relayBaseUrl(undefined)).toBe(TV_RELAY_DEFAULT_URL);
  });

  it("strips a trailing slash and path", () => {
    expect(relayBaseUrl("https://tv-relay.example.onrender.com/")).toBe("https://tv-relay.example.onrender.com");
  });

  it("rejects non-http(s) and credentialed URLs", () => {
    expect(() => relayBaseUrl("ws://localhost:8787")).toThrow(/http\(s\)/);
    expect(() => relayBaseUrl("https://user:secret@relay.example/")).toThrow(/bare origin/);
    expect(() => relayBaseUrl("not a url")).toThrow(/not a valid URL/);
  });

  it("converts http->ws and https->wss for the stream", () => {
    expect(httpToWsUrl("http://localhost:8787")).toBe("ws://localhost:8787/stream");
    expect(httpToWsUrl("https://tv-relay.example.onrender.com")).toBe("wss://tv-relay.example.onrender.com/stream");
  });
});

describe("relay bar mapping", () => {
  it("keeps time in Unix seconds and never invents volume", () => {
    expect(mapRelayBar({ time: 1796021100, open: 1, high: 2, low: 0.5, close: 1.5 })).toEqual({
      time: 1796021100, open: 1, high: 2, low: 0.5, close: 1.5,
    });
    expect(mapRelayBar({ time: 1, open: 1, high: 1, low: 1, close: 1, volume: 0 })).not.toHaveProperty("volume");
    expect(mapRelayBar({ time: 1, open: 1, high: 1, low: 1, close: 1, volume: 12.5 }).volume).toBe(12.5);
  });
});

describe("tvRelay provider contract", () => {
  it("identifies itself and handles any exchange except DERIV/Yahoo", () => {
    const p = createTvRelayProvider({ baseUrl: BASE });
    expect(p.id).toBe("tvrelay");
    expect(p.canHandle("BINANCE:BTCUSDT")).toBe(true);
    expect(p.canHandle("NSE:NIFTY")).toBe(true);
    expect(p.canHandle("FX:EURUSD")).toBe(true);
    expect(p.canHandle("NASDAQ:AAPL")).toBe(true);
    expect(p.canHandle("DERIV:frxEURUSD")).toBe(false);
    expect(p.canHandle("YAHOO:AAPL")).toBe(false);
    expect(p.canHandle("BTCUSD")).toBe(false);
    // 2m/10m are built from 1m/5m by the composite, like the old bridge provider.
    expect(p.timeframes).toContain("1m");
    expect(p.timeframes).toContain("15m");
    expect(p.timeframes).not.toContain("2m");
    expect(p.timeframes).not.toContain("10m");
    p.dispose?.();
  });

  it("loads history from /history, oldest first, honouring the window", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain("/history?symbol=BINANCE%3ABTCUSDT&timeframe=15m&range=300");
      return jsonResponse({
        symbol: "BINANCE:BTCUSDT",
        timeframe: "15m",
        bars: [
          { time: 300, open: 3, high: 3, low: 3, close: 3, volume: 2 },
          { time: 100, open: 1, high: 1, low: 1, close: 1 },
          { time: 200, open: 2, high: 2, low: 2, close: 2, volume: 0 },
        ],
      });
    });
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const bars = await p.getCandles({ symbol: "BINANCE:BTCUSDT", timeframe: "15m", limit: 300 });
    expect(bars.map((b) => b.time)).toEqual([100, 200, 300]);
    // cleanCandles normalises a missing/zero volume to undefined (never 0).
    expect(bars[0]!.volume).toBeUndefined();
    expect(bars[1]!.volume).toBeUndefined();
    expect(bars[2]!.volume).toBe(2);
    p.dispose?.();
  });

  it("searches through /symbols and resolves through /symbol", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("/symbols")) {
        return jsonResponse([{ id: "NSE:NIFTY", exchange: "NSE", symbol: "NIFTY", description: "Nifty 50", type: "index", currency: "INR", country: "IN" }]);
      }
      return jsonResponse({ description: "Nifty 50", type: "index", pricescale: 100, minmov: 1, exchange: "NSE" });
    });
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const results = await p.search("NIFTY");
    expect(results).toEqual([{ id: "NSE:NIFTY", symbol: "NIFTY", exchange: "NSE", description: "Nifty 50", type: "index", currency: "INR", country: "IN", provider: "tvrelay" }]);
    const symbol = await p.resolve("NSE:NIFTY");
    expect(symbol?.id).toBe("NSE:NIFTY");
    expect(symbol?.tickSize).toBe(0.01);
    // The relay's own exchange attribution (NSE here; FXCM for FX:EURUSD)
    // is plumbed through, so the detail card shows the feed's source.
    expect(symbol?.exchange).toBe("NSE");
    p.dispose?.();
  });

  it("maps commodity/fund to the search types TradingView's API accepts", async () => {
    // TV's search API rejects `commodity` and `fund` as type filters
    // (HTTP 400, verified live 1 Dec 2026); commodities are CFDs in its
    // data model and funds surface under `stock`. Other types pass
    // through untouched.
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      seen.push(new URL(url).searchParams.get("type") ?? "");
      return jsonResponse([]);
    });
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    await p.search("XAUUSD", "commodity");
    await p.search("VOO", "fund");
    await p.search("EURUSD", "forex");
    await p.search("AAPL", "stock");
    expect(seen).toEqual(["cfd", "stock", "forex", "stock"]);
    p.dispose?.();
  });

  it("resolves the listing exchange (listed_exchange) alongside the data-source exchange", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      // NASDAQ:AAPL: data source "Cboe One", listed under NASDAQ — the
      // display exchange is the listing, never the data source.
      if (url.includes("AAPL")) {
        return jsonResponse({ description: "Apple Inc", type: "stock", pricescale: 100, minmov: 1, exchange: "Cboe One", listed_exchange: "NASDAQ" });
      }
      // FX:EURUSD: data source FXCM, generic bucket "FX" — the bucket is
      // canonicalized from TV's search, not displayed as-is.
      return jsonResponse({ description: "Euro / U.S. Dollar", type: "forex", pricescale: 100000, minmov: 1, exchange: "FXCM", listed_exchange: "FX" });
    });
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const aapl = await p.resolve("NASDAQ:AAPL");
    expect(aapl?.exchange).toBe("Cboe One");
    expect(aapl?.listedExchange).toBe("NASDAQ");
    const eur = await p.resolve("FX:EURUSD");
    expect(eur?.exchange).toBe("FXCM");
    expect(eur?.listedExchange).toBe("FX");
    p.dispose?.();
  });

  it("resolves the TradingView session spec (session + timezone) for session breaks", async () => {
    // The session rule derives from the symbol's own spec, not its
    // category: FX:GBPUSD / FX:EURUSD report "1700-1700" New York, while
    // FX:XAUUSD reports "1800-1700" — the spec must survive resolve()
    // verbatim, including the multi-segment form.
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("GBPUSD")) {
        return jsonResponse({ description: "Great British Pound vs. US Dollar", type: "forex", pricescale: 100000, minmov: 1, exchange: "FXCM", listed_exchange: "FX", session: "1700-1700", timezone: "America/New_York" });
      }
      return jsonResponse({ description: "Gold vs. US Dollar", type: "commodity", pricescale: 100, minmov: 1, exchange: "FXCM", listed_exchange: "FX", session: "1800-1700|1800-1645:6", timezone: "America/New_York" });
    });
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const gbp = await p.resolve("FX:GBPUSD");
    expect(gbp?.category).toBe("FOREX");
    expect(gbp?.session).toBe("1700-1700");
    expect(gbp?.sessionTimezone).toBe("America/New_York");
    const xau = await p.resolve("FX:XAUUSD");
    expect(xau?.category).toBe("COMMODITY");
    expect(xau?.session).toBe("1800-1700|1800-1645:6");
    expect(xau?.sessionTimezone).toBe("America/New_York");
    p.dispose?.();
  });

  it("reports a fresh quote as live and a stale quote as delayed", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const fresh = vi.fn(async () =>
      jsonResponse({ "FX:EURUSD": { lp: 1.09147, lp_time: nowSec, ch: -0.00188, chp: -0.17, open_price: 1.09387, high_price: 1.09399, low_price: 1.09038, prev_close_price: 1.09335, volume: 51486, bid: 1.09142, ask: 1.09152 } }),
    );
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fresh as unknown as typeof fetch });
    const stats = await p.getStats("FX:EURUSD");
    expect(stats?.last).toBe(1.09147);
    expect(stats?.asOfMs).toBe(nowSec * 1000);
    expect(stats?.delayed).toBe(false);
    expect(stats?.provider).toBe("tvrelay");
    // Bid/ask from the relay quote feed the detail card's Bid & Ask pills.
    expect(stats?.bid).toBe(1.09142);
    expect(stats?.ask).toBe(1.09152);
    p.dispose?.();

    const stale = vi.fn(async () =>
      jsonResponse({ "FX:EURUSD": { lp: 1.09147, lp_time: nowSec - 3600, ch: -0.00188, chp: -0.17, open_price: 1.09387, high_price: 1.09399, low_price: 1.09038, prev_close_price: 1.09335, volume: 51486 } }),
    );
    const p2 = createTvRelayProvider({ baseUrl: BASE, fetchImpl: stale as unknown as typeof fetch });
    const staleStats = await p2.getStats("FX:EURUSD");
    expect(staleStats?.delayed).toBe(true);
    p2.dispose?.();
  });

  it("coalesces concurrent getStats calls into one batched /quotes request", async () => {
    // Regression: 16 parallel single-symbol requests starved the tail —
    // the relay serializes them (~3.5–6s each under 16-way concurrency),
    // so the tail never answered inside the composite's 6s timeout and
    // those watchlist rows stayed "—". One batched request answers all 16.
    const nowSec = Math.floor(Date.now() / 1000);
    const symbols = [
      "FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX:XAUUSD",
      "FX:AUDUSD", "FX:USDCAD", "BINANCE:BTCUSDT", "BINANCE:ETHUSDT",
      "BINANCE:SOLUSDT", "NASDAQ:AAPL", "NASDAQ:MSFT", "NASDAQ:NVDA",
      "SP:SPX", "NASDAQ:NDX", "FX:XAGUSD", "TVC:DXY",
    ];
    const fetchImpl = vi.fn(async (url: string) => {
      const params = new URL(url).searchParams.get("symbols")?.split(",") ?? [];
      expect(params.sort()).toEqual([...symbols].sort());
      const body: Record<string, unknown> = {};
      for (const [i, s] of symbols.entries()) body[s] = { lp: 1 + i, lp_time: nowSec, ch: 0, chp: 0 };
      return jsonResponse(body);
    });
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const results = await Promise.all(symbols.map((s) => p.getStats(s)));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r?.symbol)).toEqual(symbols);
    expect(results.map((r) => r?.last)).toEqual(symbols.map((_, i) => 1 + i));
    p.dispose?.();
  });

  it("selftest reports the relay reachable without claiming a live stream", async () => {
    const ok = vi.fn(async (url: string) =>
      url.includes("/health") ? jsonResponse({ status: "ok" }) : jsonResponse({ "FX:EURUSD": { lp: 1.09 } }),
    );
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: ok as unknown as typeof fetch });
    await expect(p.selftest?.()).resolves.toEqual({ ok: true, msg: expect.stringContaining("not proof of live ticks") });
    p.dispose?.();

    const down = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
    const p2 = createTvRelayProvider({ baseUrl: BASE, fetchImpl: down as unknown as typeof fetch });
    await expect(p2.selftest?.()).resolves.toEqual({ ok: false, msg: expect.stringContaining("ECONNREFUSED") });
    p2.dispose?.();
  });
});

describe("tvRelay live stream", () => {
  const realWebSocket = globalThis.WebSocket;
  afterEach(() => {
    globalThis.WebSocket = realWebSocket;
  });

  it("subscribes on the socket and turns bars into fresh ticks", async () => {
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; readyState: number; close: () => void }> = [];
    class FakeSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      static CLOSED = 3;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      readyState = 1;
      constructor(public readonly url: string) { sockets.push(this); }
      send(data: string) { this.sent.push(data); }
      close() { this.readyState = 3; }
    }
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;

    const p = createTvRelayProvider({ baseUrl: BASE });
    const ticks: Array<{ symbol: string; bid: number; ask: number; timestamp: number }> = [];
    p.setInterest(["BINANCE:BTCUSDT"], (t) => ticks.push(t));
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe("ws://localhost:8787/stream");
    sockets[0]!.onopen?.();
    expect(sockets[0]!.sent).toContain(JSON.stringify({ type: "subscribe", symbol: "BINANCE:BTCUSDT", timeframe: "15m" }));
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "bar", symbol: "BINANCE:BTCUSDT", timeframe: "15m", bar: { time: 1796021100, open: 1, high: 2, low: 1, close: 60082.03, volume: 3 } }) });
    expect(ticks).toHaveLength(1);
    expect(ticks[0]!.symbol).toBe("BINANCE:BTCUSDT");
    expect(ticks[0]!.bid).toBe(60082.03);
    expect(ticks[0]!.ask).toBe(60082.03);
    // Arrival-stamped, not bar-open time, so the composite never rejects it as stale.
    expect(Date.now() - ticks[0]!.timestamp).toBeLessThan(5000);
    p.dispose?.();
  });

  it("carries the relay's TradingView server time on ticks", async () => {
    // The bar countdown runs on TV's clock, not the laptop's (4 Dec 2026:
    // a 1–2 s fast laptop clock read the countdown 1–2 s short vs TV).
    // The relay attaches the quote session's lp_time as `serverTime` on
    // each bar message; the adapter must surface it on the tick, and drop
    // it — never trust it — when it is absent or invalid.
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; readyState: number; close: () => void }> = [];
    class FakeSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      static CLOSED = 3;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      readyState = 1;
      constructor(public readonly url: string) { sockets.push(this); }
      send(data: string) { this.sent.push(data); }
      close() { this.readyState = 3; }
    }
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;

    const p = createTvRelayProvider({ baseUrl: BASE });
    const ticks: Array<{ symbol: string; serverTime?: number }> = [];
    p.setInterest(["FX:EURUSD"], (t) => ticks.push(t));
    sockets[0]!.onopen?.();
    const serverTime = Date.now() - 400;
    const bar = (close: number, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ type: "bar", symbol: "FX:EURUSD", timeframe: "15m", bar: { time: 1796021100, open: 1, high: 2, low: 1, close }, ...extra });
    sockets[0]!.onmessage?.({ data: bar(1.0812, { serverTime }) });
    expect(ticks).toHaveLength(1);
    expect(ticks[0]!.serverTime).toBe(serverTime);
    // No serverTime on the message → undefined; the countdown falls back to the laptop.
    sockets[0]!.onmessage?.({ data: bar(1.0813) });
    expect(ticks).toHaveLength(2);
    expect(ticks[1]!.serverTime).toBeUndefined();
    // An invalid serverTime is dropped, never trusted.
    sockets[0]!.onmessage?.({ data: bar(1.0814, { serverTime: -5 }) });
    expect(ticks).toHaveLength(3);
    expect(ticks[2]!.serverTime).toBeUndefined();
    p.dispose?.();
  });

  it("turns relay quote ticks into ticks carrying the last price", async () => {
    // fix/live-candle: the relay broadcasts a lightweight `tick` whenever
    // the quote session's lp/bid/ask changes, between bar messages. The
    // live candle's close tracks `last` (the last price), which changes
    // ~2x as often as the bid/ask mid; the tick still carries the book,
    // so the spread and paper fills are untouched. Malformed ticks are
    // dropped, never trusted.
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; readyState: number; close: () => void }> = [];
    class FakeSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      static CLOSED = 3;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      readyState = 1;
      constructor(public readonly url: string) { sockets.push(this); }
      send(data: string) { this.sent.push(data); }
      close() { this.readyState = 3; }
    }
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;

    const p = createTvRelayProvider({ baseUrl: BASE });
    const ticks: Array<{ symbol: string; bid: number; ask: number; last?: number; serverTime?: number }> = [];
    p.setInterest(["FX_IDC:XAGUSD"], (t) => ticks.push(t));
    sockets[0]!.onopen?.();
    const tick = (over: Record<string, unknown> = {}) =>
      JSON.stringify({ type: "tick", symbol: "FX_IDC:XAGUSD", lp: 43.5348, bid: 43.5268, ask: 43.5428, serverTime: 1796364943000, ...over });
    sockets[0]!.onmessage?.({ data: tick() });
    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toMatchObject({ symbol: "FX_IDC:XAGUSD", bid: 43.5268, ask: 43.5428, last: 43.5348, serverTime: 1796364943000 });
    // A bar message also carries its close as `last`, so the candle never
    // jumps between the mid and the last price across message types.
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "bar", symbol: "FX_IDC:XAGUSD", timeframe: "15m", bar: { time: 1796021100, open: 43.5, high: 43.6, low: 43.4, close: 43.535, bid: 43.527, ask: 43.543 } }) });
    expect(ticks).toHaveLength(2);
    expect(ticks[1]).toMatchObject({ bid: 43.527, ask: 43.543, last: 43.535 });
    // Malformed ticks are dropped: no lp, non-positive lp, inverted book.
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "tick", symbol: "FX_IDC:XAGUSD", bid: 43.5268, ask: 43.5428 }) });
    sockets[0]!.onmessage?.({ data: tick({ lp: 0 }) });
    sockets[0]!.onmessage?.({ data: tick({ lp: -1 }) });
    sockets[0]!.onmessage?.({ data: tick({ bid: 43.55, ask: 43.54 }) });
    expect(ticks).toHaveLength(2);
    p.dispose?.();
  });

  it("revives after dispose: the composite disposes on every disconnect (StrictMode remount included)", async () => {
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; readyState: number; close: () => void }> = [];
    class FakeSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      static CLOSED = 3;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      readyState = 1;
      constructor(public readonly url: string) { sockets.push(this); }
      send(data: string) { this.sent.push(data); }
      close() { this.readyState = 3; this.onclose?.(); }
    }
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;

    const p = createTvRelayProvider({ baseUrl: BASE });
    const ticks: Array<{ symbol: string }> = [];
    p.setInterest(["FX:EURUSD"], (t) => ticks.push(t));
    expect(sockets).toHaveLength(1);
    // StrictMode mount/unmount/remount: disconnect disposes the provider…
    p.setInterest([], () => undefined);
    p.dispose?.();
    // …and the remount subscribes again on the SAME instance.
    p.setInterest(["FX:EURUSD"], (t) => ticks.push(t));
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.url).toBe("ws://localhost:8787/stream");
    sockets[1]!.onopen?.();
    expect(sockets[1]!.sent).toContain(JSON.stringify({ type: "subscribe", symbol: "FX:EURUSD", timeframe: "15m" }));
    p.dispose?.();
  });

  it("unsubscribes symbols that leave the interest, and old timeframes on a switch", async () => {
    // The relay keeps a subscription until it hears `unsubscribe` (or the
    // socket dies): without this, every bar of a dropped symbol keeps
    // arriving and the composite rejects it ("symbol no longer in view"),
    // and the stale feeds count toward the relay's 32-subscribe cap.
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; readyState: number; close: () => void }> = [];
    class FakeSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      static CLOSED = 3;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      readyState = 1;
      constructor(public readonly url: string) { sockets.push(this); }
      send(data: string) { this.sent.push(data); }
      close() { this.readyState = 3; this.onclose?.(); }
    }
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const fetchImpl = vi.fn(async () => jsonResponse({ symbol: "FX:EURUSD", timeframe: "1h", bars: [] }));
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const ticks: Array<{ symbol: string }> = [];
    p.setInterest(["FX:EURUSD", "FX:GBPUSD"], (t) => ticks.push(t));
    sockets[0]!.onopen?.();
    expect(sockets[0]!.sent).toContain(JSON.stringify({ type: "subscribe", symbol: "FX:EURUSD", timeframe: "15m" }));
    expect(sockets[0]!.sent).toContain(JSON.stringify({ type: "subscribe", symbol: "FX:GBPUSD", timeframe: "15m" }));
    // GBPUSD leaves the view: the relay must hear `unsubscribe`; EURUSD
    // stays subscribed (and is not re-subscribed).
    p.setInterest(["FX:EURUSD"], (t) => ticks.push(t));
    expect(sockets[0]!.sent).toContain(JSON.stringify({ type: "unsubscribe", symbol: "FX:GBPUSD", timeframe: "15m" }));
    expect(sockets[0]!.sent).not.toContain(JSON.stringify({ type: "unsubscribe", symbol: "FX:EURUSD", timeframe: "15m" }));
    expect(sockets[0]!.sent.filter((s) => s === JSON.stringify({ type: "subscribe", symbol: "FX:EURUSD", timeframe: "15m" }))).toHaveLength(1);
    // A timeframe switch unsubscribes the old resolution before
    // subscribing the new one.
    await p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 100 });
    expect(sockets[0]!.sent).toContain(JSON.stringify({ type: "unsubscribe", symbol: "FX:EURUSD", timeframe: "15m" }));
    expect(sockets[0]!.sent).toContain(JSON.stringify({ type: "subscribe", symbol: "FX:EURUSD", timeframe: "1h" }));
    p.dispose?.();
  });
});

describe("tvRelay tick spread (A-007)", () => {
  const realWebSocket = globalThis.WebSocket;
  afterEach(() => {
    globalThis.WebSocket = realWebSocket;
    vi.useRealTimers();
  });

  function fakeSocketClass(sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; readyState: number; close: () => void }>) {
    return class FakeSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      static CLOSED = 3;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      readyState = 1;
      constructor(public readonly url: string) { sockets.push(this); }
      send(data: string) { this.sent.push(data); }
      close() { this.readyState = 3; }
    };
  }

  const bar = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    type: "bar", symbol: "FX:EURUSD", timeframe: "15m",
    bar: { time: 1796021100, open: 1.0858, high: 1.0859, low: 1.0857, close: 1.08588, volume: 10, ...overrides },
  });

  it("emits a bid-ask tick when the bar carries the relay's book", async () => {
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; readyState: number; close: () => void }> = [];
    globalThis.WebSocket = fakeSocketClass(sockets) as unknown as typeof WebSocket;
    const p = createTvRelayProvider({ baseUrl: BASE });
    const ticks: Array<{ symbol: string; bid: number; ask: number; priceBasis?: string }> = [];
    p.setInterest(["FX:EURUSD"], (t) => ticks.push(t));
    sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.({ data: bar({ bid: 1.08587, ask: 1.08589 }) });
    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toMatchObject({ symbol: "FX:EURUSD", bid: 1.08587, ask: 1.08589, priceBasis: "bid-ask" });
    p.dispose?.();
  });

  it("merges the cached /quotes book when the bar carries none", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ "FX:EURUSD": { lp: 1.08588, lp_time: nowSec, bid: 1.08587, ask: 1.08589 } }),
    );
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; readyState: number; close: () => void }> = [];
    globalThis.WebSocket = fakeSocketClass(sockets) as unknown as typeof WebSocket;
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    // The batched /quotes call seeds the book before any bar arrives.
    const stats = await p.getStats("FX:EURUSD");
    expect(stats?.bid).toBe(1.08587);
    expect(stats?.ask).toBe(1.08589);
    const ticks: Array<{ symbol: string; bid: number; ask: number; priceBasis?: string }> = [];
    p.setInterest(["FX:EURUSD"], (t) => ticks.push(t));
    sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.({ data: bar() });
    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toMatchObject({ bid: 1.08587, ask: 1.08589, priceBasis: "bid-ask" });
    p.dispose?.();
  });

  it("falls back to bid=ask=close only when no book is known at all", async () => {
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; readyState: number; close: () => void }> = [];
    globalThis.WebSocket = fakeSocketClass(sockets) as unknown as typeof WebSocket;
    const p = createTvRelayProvider({ baseUrl: BASE });
    const ticks: Array<{ symbol: string; bid: number; ask: number; priceBasis?: string }> = [];
    p.setInterest(["FX:EURUSD"], (t) => ticks.push(t));
    sockets[0]!.onopen?.();
    // An invalid book (ask below bid) is not a book — it must not leak through.
    sockets[0]!.onmessage?.({ data: bar({ bid: 1.08589, ask: 1.08587 }) });
    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toMatchObject({ bid: 1.08588, ask: 1.08588, priceBasis: "last" });
    p.dispose?.();
  });

  it("ignores a stale cached book (older than 60 s)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T04:00:00.000Z"));
    const nowSec = Math.floor(Date.now() / 1000);
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ "FX:EURUSD": { lp: 1.08588, lp_time: nowSec, bid: 1.08587, ask: 1.08589 } }),
    );
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; readyState: number; close: () => void }> = [];
    globalThis.WebSocket = fakeSocketClass(sockets) as unknown as typeof WebSocket;
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    await p.getStats("FX:EURUSD");
    vi.setSystemTime(new Date("2026-12-02T04:01:01.000Z")); // 61 s later
    const ticks: Array<{ symbol: string; bid: number; ask: number; priceBasis?: string }> = [];
    p.setInterest(["FX:EURUSD"], (t) => ticks.push(t));
    sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.({ data: bar() });
    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toMatchObject({ bid: 1.08588, ask: 1.08588, priceBasis: "last" });
    p.dispose?.();
  });
});

describe("tvRelay secret (B-001)", () => {
  const realWebSocket = globalThis.WebSocket;
  afterEach(() => {
    globalThis.WebSocket = realWebSocket;
  });

  it("sends X-Relay-Secret on REST calls when a secret is configured", async () => {
    const seen: Array<Record<string, string> | undefined> = [];
    const fetchImpl = vi.fn(async (_url: string, init?: { headers?: Record<string, string> }) => {
      seen.push(init?.headers);
      return jsonResponse({ "FX:EURUSD": { lp: 1.09, lp_time: Math.floor(Date.now() / 1000) } });
    });
    const p = createTvRelayProvider({ baseUrl: BASE, secret: "s3cr3t", fetchImpl: fetchImpl as unknown as typeof fetch });
    await p.getStats("FX:EURUSD");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({ "X-Relay-Secret": "s3cr3t" });
    p.dispose?.();
  });

  it("sends no secret header when none is configured", async () => {
    const seen: Array<Record<string, string> | undefined> = [];
    const fetchImpl = vi.fn(async (_url: string, init?: { headers?: Record<string, string> }) => {
      seen.push(init?.headers);
      return jsonResponse({ "FX:EURUSD": { lp: 1.09, lp_time: Math.floor(Date.now() / 1000) } });
    });
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    await p.getStats("FX:EURUSD");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeUndefined();
    p.dispose?.();
  });

  it("proves the secret with an auth message first on socket open, before subscribing", async () => {
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; readyState: number; close: () => void }> = [];
    class FakeSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      static CLOSED = 3;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      readyState = 1;
      constructor(public readonly url: string) { sockets.push(this); }
      send(data: string) { this.sent.push(data); }
      close() { this.readyState = 3; }
    }
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const p = createTvRelayProvider({ baseUrl: BASE, secret: "s3cr3t" });
    p.setInterest(["FX:EURUSD"], () => undefined);
    sockets[0]!.onopen?.();
    expect(sockets[0]!.sent[0]).toBe(JSON.stringify({ type: "auth", secret: "s3cr3t" }));
    expect(sockets[0]!.sent[1]).toBe(JSON.stringify({ type: "subscribe", symbol: "FX:EURUSD", timeframe: "15m" }));
    p.dispose?.();
  });

  it("sends no auth message when no secret is configured", async () => {
    const sockets: Array<{ url: string; sent: string[]; onopen: (() => void) | null; readyState: number; close: () => void }> = [];
    class FakeSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      static CLOSED = 3;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      readyState = 1;
      constructor(public readonly url: string) { sockets.push(this); }
      send(data: string) { this.sent.push(data); }
      close() { this.readyState = 3; }
    }
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const p = createTvRelayProvider({ baseUrl: BASE });
    p.setInterest(["FX:EURUSD"], () => undefined);
    sockets[0]!.onopen?.();
    expect(sockets[0]!.sent).toEqual([JSON.stringify({ type: "subscribe", symbol: "FX:EURUSD", timeframe: "15m" })]);
    p.dispose?.();
  });
});

describe("tvRelay history cache (F5)", () => {
  function historyFetch(bars: Array<Record<string, number>> = [
    { time: 100, open: 1, high: 1, low: 1, close: 1 },
    { time: 200, open: 2, high: 2, low: 2, close: 2 },
    { time: 300, open: 3, high: 3, low: 3, close: 3 },
  ]) {
    return vi.fn(async () => jsonResponse({ symbol: "FX:EURUSD", timeframe: "15m", bars }));
  }

  it("serves a repeat request from cache without a second /history call", async () => {
    const fetchImpl = historyFetch();
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const first = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 300 });
    const second = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 300 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    p.dispose?.();
  });

  it("misses on a different timeframe, range, or window", async () => {
    const fetchImpl = historyFetch();
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 300 });
    await p.getCandles({ symbol: "FX:EURUSD", timeframe: "1h", limit: 300 });
    await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 100 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    // The original window is still cached — a switch-back is a hit.
    await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 300 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    p.dispose?.();
  });

  it("expires entries after the TTL", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = historyFetch();
      const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
      await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 300 });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + HISTORY_CACHE_TTL_MS + 1000);
      await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 300 });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      p.dispose?.();
    } finally {
      vi.useRealTimers();
    }
  });

  it("evicts the oldest entry past the bound", async () => {
    const fetchImpl = historyFetch();
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const symbols = ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX:AUDUSD", "FX:USDCAD", "FX:USDCHF", "FX:NZDUSD", "FX:EURGBP", "FX:EURJPY"];
    expect(symbols.length).toBe(HISTORY_CACHE_MAX_ENTRIES + 1);
    for (const symbol of symbols) await p.getCandles({ symbol, timeframe: "15m", limit: 300 });
    expect(fetchImpl).toHaveBeenCalledTimes(symbols.length);
    // The first entry was evicted by the ninth. Re-fetching it evicts the
    // next-oldest (the second); the most recent entry stays cached.
    await p.getCandles({ symbol: symbols[0]!, timeframe: "15m", limit: 300 });
    expect(fetchImpl).toHaveBeenCalledTimes(symbols.length + 1);
    await p.getCandles({ symbol: symbols[symbols.length - 1]!, timeframe: "15m", limit: 300 });
    expect(fetchImpl).toHaveBeenCalledTimes(symbols.length + 1);
    await p.getCandles({ symbol: symbols[1]!, timeframe: "15m", limit: 300 });
    expect(fetchImpl).toHaveBeenCalledTimes(symbols.length + 2);
    p.dispose?.();
  });

  it("does not cache empty responses", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ symbol: "FX:EURUSD", timeframe: "15m", bars: [] }));
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 300 })).toEqual([]);
    expect(await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 300 })).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    p.dispose?.();
  });

  it("returns a fresh array so callers cannot mutate the cached entry", async () => {
    const fetchImpl = historyFetch();
    const p = createTvRelayProvider({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const first = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 300 });
    first.push({ time: 999, open: 9, high: 9, low: 9, close: 9 });
    const second = await p.getCandles({ symbol: "FX:EURUSD", timeframe: "15m", limit: 300 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(second).toHaveLength(3);
    p.dispose?.();
  });
});
