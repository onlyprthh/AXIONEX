import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { CandleRequest } from "../adapter/types.ts";
import { __clearAdapter, setAdapter } from "../adapter/registry.ts";
import {
  getFeedMode,
  isBackupEnabled,
  isRelayDown,
  resetBackupStateForTests,
  setBackupEnabled,
} from "../market/backupFailover.ts";
import { createCompositeMarketData } from "../market/composite.ts";
import { isAbortError } from "../market/abort.ts";
import { feedStatus } from "../market/feeds/status.ts";
import { makeSymbol } from "../market/symbols.ts";
import { useFeedMode } from "../market/hooks.ts";
import type { Candle } from "../services/schemas.ts";
import type { MarketProvider } from "../market/types.ts";
import type { LiveTick } from "../market/types.ts";
import { act, renderHook } from "@testing-library/react";

const candle = (time: number, close = 1): Candle => ({ time, open: close, high: close, low: close, close, volume: 1 });

function fakeProvider(id: string, opts: Partial<MarketProvider> = {}): MarketProvider {
  return {
    id,
    timeframes: ["1h"],
    canHandle: () => true,
    search: async () => [],
    resolve: async (s) => makeSymbol({ id: s }),
    getCandles: async () => [],
    getStats: async () => null,
    setInterest: () => undefined,
    ...opts,
  };
}

const req = (over: Partial<CandleRequest> = {}): CandleRequest => ({ symbol: "FX:EURUSD", timeframe: "1h", limit: 10, ...over });

describe("backup servers switch", () => {
  beforeEach(() => {
    window.localStorage.removeItem("tvBackupServers");
    resetBackupStateForTests();
    feedStatus.reset();
  });

  it("is off by default and persists across reloads", () => {
    expect(isBackupEnabled()).toBe(false);
    setBackupEnabled(true);
    expect(isBackupEnabled()).toBe(true);
    expect(window.localStorage.getItem("tvBackupServers")).toBe("1");
    resetBackupStateForTests();
    expect(isBackupEnabled()).toBe(true);
    setBackupEnabled(false);
    expect(window.localStorage.getItem("tvBackupServers")).toBe("0");
  });

  it("never calls the relay down before the first check", () => {
    expect(isRelayDown()).toBe(false);
    expect(getFeedMode()).toBe("relay");
  });

  it("calls the relay down on an offline report, up again on a fresh tick", () => {
    feedStatus.report("tvrelay", "offline", "relay stream failed");
    expect(isRelayDown()).toBe(true);
    feedStatus.tick("tvrelay", "streaming FX:EURUSD");
    expect(isRelayDown()).toBe(false);
  });

  it("the toggle alone chooses the feed — a down relay never flips it", () => {
    // Relay down, toggle off: still relay (shown as down, never silent failover).
    feedStatus.report("tvrelay", "offline", "relay stream failed");
    expect(isRelayDown()).toBe(true);
    expect(getFeedMode()).toBe("relay");
    // Toggle on: backup serves immediately — no relay outage needed.
    setBackupEnabled(true);
    expect(getFeedMode()).toBe("backup");
    // Toggle off: back to the relay, even though it is still down.
    setBackupEnabled(false);
    expect(getFeedMode()).toBe("relay");
  });
});

describe("composite feed switch", () => {
  beforeEach(() => {
    window.localStorage.removeItem("tvBackupServers");
    resetBackupStateForTests();
    feedStatus.reset();
  });

  it("switches to backup on the toggle alone and back on toggle off, disconnecting the old feed", async () => {
    const relayCandles = vi.fn(async () => [candle(60, 1)]);
    const derivCandles = vi.fn(async () => [candle(60, 2)]);
    const relaySetInterest = vi.fn((_ids: string[], _emit: (tick: LiveTick) => void) => undefined);
    const derivSetInterest = vi.fn((_ids: string[], _emit: (tick: LiveTick) => void) => undefined);
    const derivDispose = vi.fn(() => undefined);
    const relay = fakeProvider("tvrelay", { getCandles: relayCandles, setInterest: relaySetInterest });
    const deriv = fakeProvider("deriv", { getCandles: derivCandles, setInterest: derivSetInterest, dispose: derivDispose });
    const md = createCompositeMarketData([relay, deriv], { hybrid: true, backupProviders: ["deriv"] });
    const modes: string[] = [];
    md.onFeedModeChange((mode) => modes.push(mode));
    // Relay up: a fresh tick proves the stream is live.
    feedStatus.tick("tvrelay", "streaming FX:EURUSD");
    md.connect?.();
    try {
      md.setSymbolInterest?.(["FX:EURUSD"]);
      expect(md.getFeedMode()).toBe("relay");
      expect(await md.getCandles(req())).toEqual([candle(60, 1)]);
      expect(derivCandles).not.toHaveBeenCalled();

      // Flip the switch to backup: Deriv takes over at once, relay or not.
      setBackupEnabled(true);
      expect(md.getFeedMode()).toBe("backup");
      expect(modes).toEqual(["backup"]);
      expect(await md.getCandles(req())).toEqual([candle(60, 2)]);
      expect(relayCandles).toHaveBeenCalledTimes(1);
      expect(derivSetInterest).toHaveBeenCalledWith(["FX:EURUSD"], expect.any(Function));
      // The relay was unsubscribed on the way out.
      expect(relaySetInterest).toHaveBeenCalledWith([], expect.any(Function));

      // Flip back: the relay takes over and Deriv disconnects all at once.
      setBackupEnabled(false);
      expect(md.getFeedMode()).toBe("relay");
      expect(modes).toEqual(["backup", "relay"]);
      expect(derivSetInterest).toHaveBeenCalledWith([], expect.any(Function));
      expect(derivDispose).toHaveBeenCalled();
      expect(await md.getCandles(req())).toEqual([candle(60, 1)]);
    } finally {
      md.disconnect?.();
      setBackupEnabled(false);
    }
  });

  it("never searches the backup provider while the relay is serving", async () => {
    const relaySearch = vi.fn(async () => [{ id: "FX:EURUSD", symbol: "EURUSD", exchange: "FX", description: "Euro / U.S. Dollar", type: "forex", provider: "tvrelay" }]);
    const derivSearch = vi.fn(async () => [{ id: "FX:EURUSD", symbol: "EURUSD", exchange: "FX", description: "Euro / U.S. Dollar (Deriv)", type: "forex", provider: "deriv" }]);
    const md = createCompositeMarketData(
      [fakeProvider("tvrelay", { search: relaySearch }), fakeProvider("deriv", { search: derivSearch })],
      { hybrid: true, backupProviders: ["deriv"] },
    );
    feedStatus.tick("tvrelay", "streaming FX:EURUSD");
    md.connect?.();
    try {
      const res = await md.searchSymbols("EURUSD");
      expect(relaySearch).toHaveBeenCalled();
      expect(derivSearch).not.toHaveBeenCalled();
      expect(res.results.map((r) => r.provider)).toEqual(["tvrelay"]);
    } finally {
      md.disconnect?.();
    }
  });

  it("A-006: a feed flip mid-load never re-pins or re-subscribes the outgoing relay", async () => {
    // Validator's scenario: slow relay (300 ms) vs fast Deriv (10 ms),
    // flip via the real setBackupEnabled at 50 ms, symbol in interest.
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const relaySetInterest = vi.fn((_ids: string[], _emit: (tick: LiveTick) => void) => undefined);
    const derivSetInterest = vi.fn((_ids: string[], _emit: (tick: LiveTick) => void) => undefined);
    let relayEmit: ((tick: LiveTick) => void) | null = null;
    let derivEmit: ((tick: LiveTick) => void) | null = null;
    const relay = fakeProvider("tvrelay", {
      getCandles: async () => { await sleep(300); return [candle(60, 1)]; },
      setInterest: (ids, emit) => { relaySetInterest(ids, emit); relayEmit = emit; },
    });
    const deriv = fakeProvider("deriv", {
      getCandles: async () => { await sleep(10); return [candle(60, 2)]; },
      setInterest: (ids, emit) => { derivSetInterest(ids, emit); derivEmit = emit; },
    });
    const md = createCompositeMarketData([relay, deriv], { hybrid: true, backupProviders: ["deriv"] });
    const seen: Array<{ symbol: string; source?: string }> = [];
    md.subscribe((event) => {
      if (event.type === "tick") seen.push({ symbol: event.symbol, source: event.source });
    });
    feedStatus.tick("tvrelay", "streaming FX:EURUSD");
    md.connect?.();
    try {
      md.setSymbolInterest?.(["FX:EURUSD"]);
      expect(md.getFeedMode()).toBe("relay");
      // The chart load starts on the relay; flip mid-load.
      const load = md.getCandles(req());
      setTimeout(() => setBackupEnabled(true), 50);
      // The in-flight load is aborted by the flip — it must never deliver
      // the outgoing feed's bars late.
      const err = await load.catch((e) => e);
      expect(isAbortError(err)).toBe(true);
      expect(md.getFeedMode()).toBe("backup");
      // The relay was subscribed once (before the flip) and only ever
      // unsubscribed afterwards — never re-subscribed by the late resolve.
      const relaySubscribes = relaySetInterest.mock.calls.filter(([ids]) => ids.length > 0);
      expect(relaySubscribes).toHaveLength(1);
      expect(relaySetInterest).toHaveBeenCalledWith([], expect.any(Function));
      // Deriv holds the interest now and serves the next load.
      expect(derivSetInterest).toHaveBeenCalledWith(["FX:EURUSD"], expect.any(Function));
      expect(await md.getCandles(req())).toEqual([candle(60, 2)]);
      // Ticks follow the mode, not the late resolve: relay ticks are
      // dropped, Deriv ticks arrive.
      const tick = (over: Partial<LiveTick> = {}): LiveTick => ({
        symbol: "FX:EURUSD", bid: 1.0871, ask: 1.0872, timestamp: Date.now(), ...over,
      });
      relayEmit!(tick());
      expect(seen).toHaveLength(0);
      derivEmit!(tick());
      expect(seen).toEqual([{ symbol: "FX:EURUSD", source: "deriv" }]);
    } finally {
      md.disconnect?.();
      setBackupEnabled(false);
    }
  });

  it("never delivers a tick from the inactive feed", async () => {    let relayEmit: ((tick: LiveTick) => void) | null = null;
    let derivEmit: ((tick: LiveTick) => void) | null = null;
    const relay = fakeProvider("tvrelay", {
      setInterest: (_ids, emit) => { relayEmit = emit; },
    });
    const deriv = fakeProvider("deriv", {
      setInterest: (_ids, emit) => { derivEmit = emit; },
    });
    const md = createCompositeMarketData([relay, deriv], { hybrid: true, backupProviders: ["deriv"] });
    const seen: Array<{ symbol: string; source?: string }> = [];
    md.subscribe((event) => {
      if (event.type === "tick") seen.push({ symbol: event.symbol, source: event.source });
    });
    md.connect?.();
    try {
      md.setSymbolInterest?.(["FX:EURUSD"]);
      expect(relayEmit).not.toBeNull();
      const tick = (over: Partial<LiveTick> = {}): LiveTick => ({
        symbol: "FX:EURUSD", bid: 1.0871, ask: 1.0872, timestamp: Date.now(), ...over,
      });
      // Relay mode: a relay tick arrives.
      relayEmit!(tick());
      expect(seen).toEqual([{ symbol: "FX:EURUSD", source: "tvrelay" }]);
      // Switch to backup: the relay's ticks are dropped, Deriv's arrive.
      setBackupEnabled(true);
      expect(md.getFeedMode()).toBe("backup");
      relayEmit!(tick());
      expect(seen).toHaveLength(1);
      expect(derivEmit).not.toBeNull();
      derivEmit!(tick());
      expect(seen).toHaveLength(2);
      expect(seen[1]).toEqual({ symbol: "FX:EURUSD", source: "deriv" });
    } finally {
      md.disconnect?.();
      setBackupEnabled(false);
    }
  });

  it("health checks probe only the active feed", async () => {
    vi.useFakeTimers();
    try {
      const relaySelftest = vi.fn(async () => ({ ok: true, msg: "relay up", live: true }));
      const derivSelftest = vi.fn(async () => ({ ok: true, msg: "3 symbols", live: true }));
      const relay = fakeProvider("tvrelay", { selftest: relaySelftest });
      const deriv = fakeProvider("deriv", { selftest: derivSelftest });
      const md = createCompositeMarketData([relay, deriv], { hybrid: true, backupProviders: ["deriv"] });
      md.connect?.();
      // Relay mode: only the relay is probed; Deriv's socket is never touched.
      const stop = md.startFeedHealth?.(5000);
      await vi.advanceTimersByTimeAsync(1500);
      expect(relaySelftest).toHaveBeenCalled();
      expect(derivSelftest).not.toHaveBeenCalled();
      // Switch to backup: Deriv is probed now, the relay no longer is.
      relaySelftest.mockClear();
      derivSelftest.mockClear();
      setBackupEnabled(true);
      expect(md.getFeedMode()).toBe("backup");
      await vi.advanceTimersByTimeAsync(1500);
      expect(derivSelftest).toHaveBeenCalled();
      expect(relaySelftest).not.toHaveBeenCalled();
      // The relay's stale Online is reset to Disconnected on the switch.
      expect(feedStatus.get("tvrelay").state).toBe("disconnected");
      stop?.();
      md.disconnect?.();
    } finally {
      vi.useRealTimers();
      setBackupEnabled(false);
    }
  });
});

describe("useFeedMode", () => {
  beforeEach(() => {
    window.localStorage.removeItem("tvBackupServers");
    resetBackupStateForTests();
    feedStatus.reset();
    __clearAdapter();
  });
  afterEach(() => {
    __clearAdapter();
    setBackupEnabled(false);
  });

  it("reads the switch and updates when it flips", () => {
    const md = createCompositeMarketData(
      [fakeProvider("tvrelay"), fakeProvider("deriv")],
      { hybrid: true, backupProviders: ["deriv"] },
    );
    const restore = setAdapter({ name: "test", marketData: md } as never);
    md.connect?.();
    try {
      const { result, unmount } = renderHook(() => useFeedMode());
      expect(result.current).toBe("relay");
      act(() => setBackupEnabled(true));
      expect(result.current).toBe("backup");
      act(() => setBackupEnabled(false));
      expect(result.current).toBe("relay");
      unmount();
    } finally {
      md.disconnect?.();
      restore();
    }
  });
});
