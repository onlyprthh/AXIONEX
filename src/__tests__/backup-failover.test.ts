import { describe, expect, it, vi, beforeEach } from "vitest";
import type { CandleRequest } from "../adapter/types.ts";
import {
  getFeedMode,
  isBackupEnabled,
  isRelayDown,
  resetBackupStateForTests,
  setBackupEnabled,
} from "../market/backupFailover.ts";
import { createCompositeMarketData } from "../market/composite.ts";
import { feedStatus } from "../market/feeds/status.ts";
import { makeSymbol } from "../market/symbols.ts";
import type { Candle } from "../services/schemas.ts";
import type { MarketProvider } from "../market/types.ts";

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

describe("backup servers toggle", () => {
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

  it("stays on the relay while backups are off, even when the relay is down", () => {
    feedStatus.report("tvrelay", "offline", "relay stream failed");
    expect(getFeedMode()).toBe("relay");
    setBackupEnabled(true);
    expect(getFeedMode()).toBe("backup");
    setBackupEnabled(false);
    expect(getFeedMode()).toBe("relay");
  });
});

describe("composite backup failover", () => {
  beforeEach(() => {
    window.localStorage.removeItem("tvBackupServers");
    resetBackupStateForTests();
    feedStatus.reset();
  });

  it("serves from the relay while it is up, falls back to Deriv when it drops, and returns when it recovers", async () => {
    const relayCandles = vi.fn(async () => [candle(60, 1)]);
    const derivCandles = vi.fn(async () => [candle(60, 2)]);
    const derivSetInterest = vi.fn(() => undefined);
    const derivDispose = vi.fn(() => undefined);
    const relay = fakeProvider("tvrelay", { getCandles: relayCandles });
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

      // Arm backups, then the relay drops: Deriv takes over.
      setBackupEnabled(true);
      feedStatus.report("tvrelay", "offline", "relay stream failed");
      expect(md.getFeedMode()).toBe("backup");
      expect(modes).toEqual(["backup"]);
      expect(await md.getCandles(req())).toEqual([candle(60, 2)]);
      expect(relayCandles).toHaveBeenCalledTimes(1);
      expect(derivSetInterest).toHaveBeenCalledWith(["FX:EURUSD"], expect.any(Function));

      // The relay recovers: it takes over and Deriv disconnects all at once.
      feedStatus.tick("tvrelay", "streaming FX:EURUSD");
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
});
