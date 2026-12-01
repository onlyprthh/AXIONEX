import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OpenChartsAdapter } from "../adapter/types.ts";
import { __clearAdapter, setAdapter } from "../adapter/registry.ts";
import { MarketMonitor } from "../components/MarketMonitor.tsx";
import { createCompositeMarketData } from "../market/composite.ts";
import { diagnostics } from "../market/diagnostics.ts";
import {
  resetBackupStateForTests,
  setBackupEnabled,
} from "../market/backupFailover.ts";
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
    getCandles: async () => [candle(60)],
    getStats: async () => null,
    setInterest: () => undefined,
    selftest: async () => ({ ok: true, msg: "ok" }),
    ...opts,
  };
}

describe("connection refresh", () => {
  beforeEach(() => {
    window.localStorage.removeItem("tvBackupServers");
    resetBackupStateForTests();
    feedStatus.reset();
  });
  afterEach(() => {
    setBackupEnabled(false);
    resetBackupStateForTests();
    feedStatus.reset();
    __clearAdapter();
  });

  it("reconnects and re-probes the relay only, never the backup providers", async () => {
    const relay = fakeProvider("tvrelay", {
      setInterest: vi.fn(),
      dispose: vi.fn(),
      selftest: vi.fn(async () => ({ ok: true, msg: "relay reachable" })),
    });
    const deriv = fakeProvider("deriv", {
      setInterest: vi.fn(),
      dispose: vi.fn(),
      selftest: vi.fn(async () => ({ ok: true, msg: "deriv ok" })),
    });
    const md = createCompositeMarketData([relay, deriv], { hybrid: true, backupProviders: ["deriv"] });
    md.connect?.();
    md.setSymbolInterest?.(["FX:EURUSD"]);
    try {
      vi.mocked(relay.setInterest).mockClear();
      vi.mocked(relay.dispose!).mockClear();
      vi.mocked(relay.selftest!).mockClear();
      vi.mocked(deriv.setInterest).mockClear();
      vi.mocked(deriv.dispose!).mockClear();
      vi.mocked(deriv.selftest!).mockClear();

      await md.refreshActiveFeed();

      // The relay is dropped and re-subscribed on the current interest.
      expect(relay.dispose).toHaveBeenCalledTimes(1);
      expect(relay.setInterest).toHaveBeenCalledTimes(1);
      expect(vi.mocked(relay.setInterest).mock.calls[0]![0]).toEqual(["FX:EURUSD"]);
      // A fresh probe ran for the relay and its result landed in diagnostics.
      expect(relay.selftest).toHaveBeenCalledTimes(1);
      expect(diagnostics.snapshot().providers["tvrelay"]?.lastProbeOk).toBe(true);
      // The inactive feed was never touched: no teardown, no
      // re-subscribe, no probe.
      expect(deriv.dispose).not.toHaveBeenCalled();
      expect(deriv.setInterest).not.toHaveBeenCalled();
      expect(deriv.selftest).not.toHaveBeenCalled();
    } finally {
      md.disconnect?.();
    }
  });

  it("reconnects and re-probes the backup providers only, never the relay", async () => {
    setBackupEnabled(true);
    const relay = fakeProvider("tvrelay", {
      setInterest: vi.fn(),
      dispose: vi.fn(),
      selftest: vi.fn(async () => ({ ok: true, msg: "relay reachable" })),
    });
    const deriv = fakeProvider("deriv", {
      setInterest: vi.fn(),
      dispose: vi.fn(),
      selftest: vi.fn(async () => ({ ok: true, msg: "deriv ok" })),
    });
    const md = createCompositeMarketData([relay, deriv], { hybrid: true, backupProviders: ["deriv"] });
    md.connect?.();
    md.setSymbolInterest?.(["FX:EURUSD"]);
    try {
      vi.mocked(relay.setInterest).mockClear();
      vi.mocked(relay.dispose!).mockClear();
      vi.mocked(relay.selftest!).mockClear();
      vi.mocked(deriv.setInterest).mockClear();
      vi.mocked(deriv.dispose!).mockClear();
      vi.mocked(deriv.selftest!).mockClear();

      await md.refreshActiveFeed();

      expect(deriv.dispose).toHaveBeenCalledTimes(1);
      expect(deriv.setInterest).toHaveBeenCalledTimes(1);
      expect(vi.mocked(deriv.setInterest).mock.calls[0]![0]).toEqual(["FX:EURUSD"]);
      expect(deriv.selftest).toHaveBeenCalledTimes(1);
      expect(diagnostics.snapshot().providers["deriv"]?.lastProbeOk).toBe(true);
      expect(relay.dispose).not.toHaveBeenCalled();
      expect(relay.setInterest).not.toHaveBeenCalled();
      expect(relay.selftest).not.toHaveBeenCalled();
    } finally {
      md.disconnect?.();
    }
  });

  it("shares one in-flight refresh instead of stacking reconnects", async () => {
    let resolveProbe!: () => void;
    const relay = fakeProvider("tvrelay", {
      setInterest: vi.fn(),
      dispose: vi.fn(),
      selftest: vi.fn(() => new Promise<{ ok: boolean; msg: string }>((resolve) => { resolveProbe = () => resolve({ ok: true, msg: "ok" }); })),
    });
    const md = createCompositeMarketData([relay], { hybrid: true });
    md.connect?.();
    md.setSymbolInterest?.(["FX:EURUSD"]);
    try {
      vi.mocked(relay.dispose!).mockClear();
      vi.mocked(relay.selftest!).mockClear();
      const first = md.refreshActiveFeed();
      const second = md.refreshActiveFeed();
      expect(second).toBe(first);
      // The probe is invoked on a microtask inside the health runner;
      // wait until it has actually started before releasing it.
      await vi.waitFor(() => expect(relay.selftest).toHaveBeenCalledTimes(1));
      resolveProbe();
      await Promise.all([first, second]);
      expect(relay.dispose).toHaveBeenCalledTimes(1);
      expect(relay.selftest).toHaveBeenCalledTimes(1);
    } finally {
      md.disconnect?.();
    }
  });

  it("clears the quote-stats cache so the next poll fetches fresh quotes", async () => {
    const prices = [1.0, 1.5];
    const relay = fakeProvider("tvrelay", {
      getStats: vi.fn(async () => ({ symbol: "FX:EURUSD", last: prices.shift() ?? 1.5, change: 0, changePct: 0, provider: "tvrelay" })),
      setInterest: vi.fn(),
      dispose: vi.fn(),
    });
    const md = createCompositeMarketData([relay], { hybrid: true });
    md.connect?.();
    md.setSymbolInterest?.(["FX:EURUSD"]);
    try {
      expect((await md.getQuoteStats("FX:EURUSD"))?.last).toBe(1.0);
      // Within the 5 s cache window the second read is the cached row.
      expect((await md.getQuoteStats("FX:EURUSD"))?.last).toBe(1.0);
      expect(relay.getStats).toHaveBeenCalledTimes(1);
      await md.refreshActiveFeed();
      expect((await md.getQuoteStats("FX:EURUSD"))?.last).toBe(1.5);
      expect(relay.getStats).toHaveBeenCalledTimes(2);
    } finally {
      md.disconnect?.();
    }
  });

  it("refresh button: one tap reconnects and re-probes, a second tap waits out the cooldown", async () => {
    let resolveRefresh!: () => void;
    const refreshActiveFeed = vi.fn(
      () => new Promise<void>((resolve) => { resolveRefresh = resolve; }),
    );
    const restore = setAdapter({
      name: "test",
      marketData: {
        startFeedHealth: () => () => undefined,
        getFeedMode: () => "relay",
        refreshActiveFeed,
      },
      trading: {},
      storage: {},
    } as unknown as OpenChartsAdapter);
    const user = userEvent.setup();
    try {
      render(<MarketMonitor onClose={() => {}} />);
      const button = screen.getByTestId("refresh-connection");
      expect(button).toBeEnabled();
      expect(button).toHaveTextContent("Refresh connection");

      await user.click(button);
      expect(refreshActiveFeed).toHaveBeenCalledTimes(1);
      expect(button).toBeDisabled();
      expect(button).toHaveTextContent("Refreshing…");

      resolveRefresh();
      await waitFor(() => expect(button).toHaveTextContent("Refresh connection"));
      expect(screen.getByText(/Last refresh/)).toBeInTheDocument();
      // Still cooling down: the button stays disabled for 3 s.
      expect(button).toBeDisabled();
      await waitFor(() => expect(button).toBeEnabled(), { timeout: 5000 });
      await user.click(button);
      expect(refreshActiveFeed).toHaveBeenCalledTimes(2);
    } finally {
      restore();
    }
  });
});
