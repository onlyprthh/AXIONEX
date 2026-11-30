/**
 * Backup providers restore (1 Dec 2026, Prtha's order: "other providers
 * are missing from backup") + the 0/1 count fix + the staged switch-on.
 *
 * Before: the backup chain was Deriv only (`BACKUP_PROVIDER_IDS =
 * ["deriv"]`), the other no-key providers were quarantined in
 * `src/market/legacy-providers/`, and the monitor's summary counted only
 * the live list — so backup mode read "0 / 1" while Deriv was ticking.
 * After: seven backup providers, the summary counts the active feed,
 * the outgoing feed's recency clears on flip, and flipping to backup
 * runs a staged switch-on (one provider checked at a time).
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { BACKUP_PROVIDER_IDS, resetBackupStateForTests, setBackupEnabled } from "../market/backupFailover.ts";
import { getBackupActivation, resetBackupActivation, runBackupActivation } from "../market/backupActivation.ts";
import { BACKUP_MANIFESTS, FEED_MANIFESTS } from "../market/feeds/manifest.ts";
import { KNOWN_PROVIDERS } from "../market/config.ts";
import { createCompositeMarketData } from "../market/composite.ts";
import { diagnostics } from "../market/diagnostics.ts";
import { feedStatus, FeedStatusHub } from "../market/feeds/status.ts";
import { countFeedProviders } from "../lib/diagnostics-presentation.ts";
import { createBiquoteProvider } from "../market/feeds/biquote.ts";
import { createBinanceProvider } from "../market/feeds/binance.ts";
import { createBybitProvider } from "../market/feeds/bybit.ts";
import { createCoinbaseProvider } from "../market/feeds/coinbase.ts";
import { createKrakenProvider } from "../market/feeds/kraken.ts";
import { createOkxProvider } from "../market/feeds/okx.ts";
import { makeSymbol } from "../market/symbols.ts";
import type { MarketProvider } from "../market/types.ts";

const BACKUP_IDS = ["deriv", "biquote", "binance", "bybit", "coinbase", "kraken", "okx"];

const noNetwork = (): never => {
  throw new Error("no network in tests");
};

describe("backup provider inventory", () => {
  it("wires seven backup providers, Deriv first, in failover order", () => {
    expect([...BACKUP_PROVIDER_IDS]).toEqual(BACKUP_IDS);
  });

  it("has one backup manifest per provider, none in the live list, none as a known id", () => {
    expect(BACKUP_MANIFESTS.map((m) => m.id)).toEqual(BACKUP_IDS);
    for (const m of BACKUP_MANIFESTS) {
      expect(m.name).toBeTruthy();
      expect(m.short).toBeTruthy();
      expect(m.markets).toBeTruthy();
      expect(m.default_on).toBe(false);
      expect(FEED_MANIFESTS.find((x) => x.id === m.id)).toBeUndefined();
      expect((KNOWN_PROVIDERS as readonly string[]).includes(m.id)).toBe(false);
    }
  });

  it("restored providers construct without network and route their own ids", () => {
    // Construction must not touch the network: a throwing fetch proves it.
    const biquote = createBiquoteProvider({ fetchImpl: noNetwork });
    expect(biquote.id).toBe("biquote");
    expect(biquote.canHandle("FX:EURUSD")).toBe(true);
    expect(biquote.canHandle("NASDAQ:AAPL")).toBe(false);

    const binance = createBinanceProvider({ fetchImpl: noNetwork });
    expect(binance.id).toBe("binance");
    expect(binance.canHandle("BINANCE:BTCUSDT")).toBe(true);
    expect(binance.canHandle("FX:EURUSD")).toBe(false);

    const bybit = createBybitProvider({ fetchImpl: noNetwork });
    expect(bybit.id).toBe("bybit");
    expect(bybit.canHandle("BYBIT:BTCUSDT")).toBe(true);
    expect(bybit.canHandle("FX:EURUSD")).toBe(false);

    const coinbase = createCoinbaseProvider({ fetchImpl: noNetwork });
    expect(coinbase.id).toBe("coinbase");
    expect(coinbase.canHandle("COINBASE:BTC-USD")).toBe(true);
    expect(coinbase.canHandle("FX:EURUSD")).toBe(false);

    const kraken = createKrakenProvider({ fetchImpl: noNetwork });
    expect(kraken.id).toBe("kraken");
    expect(kraken.canHandle("KRAKEN:BTCUSD")).toBe(true);
    expect(kraken.canHandle("FX:EURUSD")).toBe(false);

    const okx = createOkxProvider({ fetchImpl: noNetwork });
    expect(okx.id).toBe("okx");
    expect(okx.canHandle("OKX:BTC-USDT")).toBe(true);
    expect(okx.canHandle("FX:EURUSD")).toBe(false);
  });
});

describe("countFeedProviders (active-feed summary)", () => {
  const view = (recent: boolean, reachable: boolean, tone: "good" | "neutral" | "warn" | "bad") => ({ view: { recent, reachable, tone } });

  it("counts only the rows it is given — the old 0/1 came from counting the live list in backup mode", () => {
    // Backup mode with Deriv receiving: 1/1, not 0/1.
    expect(countFeedProviders([view(true, true, "good")])).toEqual({ total: 1, receiving: 1, reachable: 1, issues: 0 });
    // Seven backup providers, Deriv receiving, the crypto venues idle.
    expect(
      countFeedProviders([
        view(true, true, "good"),
        view(false, true, "neutral"),
        view(false, true, "neutral"),
        view(false, true, "neutral"),
        view(false, true, "neutral"),
        view(false, true, "neutral"),
        view(false, true, "neutral"),
      ]),
    ).toEqual({ total: 7, receiving: 1, reachable: 7, issues: 0 });
    // A failed provider counts as an issue, not as receiving or reachable.
    expect(
      countFeedProviders([view(true, true, "good"), view(false, false, "bad"), view(false, false, "warn")]),
    ).toEqual({ total: 3, receiving: 1, reachable: 1, issues: 2 });
    expect(countFeedProviders([])).toEqual({ total: 0, receiving: 0, reachable: 0, issues: 0 });
  });
});

describe("diagnostics.clearProvider", () => {
  it("drops a provider's tick recency but keeps its probe results", () => {
    const id = "test-clear-provider";
    diagnostics.tick(id, "TEST:CLEAR", Date.now() / 1000, true);
    diagnostics.probe(id, 42, true);
    expect(diagnostics.snapshot().providers[id]?.lastTickAt).toBeDefined();
    expect(diagnostics.snapshot().instruments["TEST:CLEAR"]).toBeDefined();
    diagnostics.clearProvider(id);
    const snap = diagnostics.snapshot();
    expect(snap.providers[id]?.lastTickAt).toBeUndefined();
    expect(snap.instruments["TEST:CLEAR"]).toBeUndefined();
    // The probe is still valid evidence: the provider was reachable.
    expect(snap.providers[id]?.lastProbeOk).toBe(true);
    expect(snap.providers[id]?.lastProbeMs).toBe(42);
  });
});

describe("feed status tick throttle", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("notifies listeners at most once a second while ticks flow, so the toolbar timestamp refreshes without per-tick re-renders", () => {
    const hub = new FeedStatusHub();
    const fn = vi.fn();
    hub.subscribe(fn);
    hub.tick("tvrelay", "streaming");
    expect(fn).toHaveBeenCalledTimes(1);
    // Same second: timestamp updates, no extra notification.
    hub.tick("tvrelay", "streaming");
    hub.tick("tvrelay", "streaming");
    expect(fn).toHaveBeenCalledTimes(1);
    // A second later: one more notification, and the snapshot refreshes.
    vi.advanceTimersByTime(1100);
    hub.tick("tvrelay", "streaming");
    expect(fn).toHaveBeenCalledTimes(2);
    expect(hub.get("tvrelay").lastTickAt).toBeDefined();
  });
});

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

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("staged backup switch-on", () => {
  beforeEach(() => {
    resetBackupActivation();
  });

  it("checks providers one by one, in order, and ends active when all pass", async () => {
    const order: string[] = [];
    const mk = (id: string) =>
      fakeProvider(id, {
        selftest: async () => {
          order.push(id);
          return { ok: true, msg: "ok" };
        },
      });
    runBackupActivation([mk("deriv"), mk("biquote"), mk("binance")]);
    expect(getBackupActivation().phase).toBe("activating");
    expect(getBackupActivation().providers.map((c) => c.state)).toEqual(["checking", "pending", "pending"]);
    await flush();
    await flush();
    await flush();
    expect(order).toEqual(["deriv", "biquote", "binance"]);
    expect(getBackupActivation().phase).toBe("active");
    expect(getBackupActivation().providers.map((c) => c.state)).toEqual(["ok", "ok", "ok"]);
  });

  it("reports a failed check honestly and ends partial — never faked as connected", async () => {
    const mk = (id: string, ok: boolean, msg?: string) =>
      fakeProvider(id, { selftest: async () => ({ ok, msg: msg ?? "ok" }) });
    runBackupActivation([mk("deriv", true), mk("binance", false, "Service unavailable from a restricted location")]);
    await flush();
    await flush();
    await flush();
    const state = getBackupActivation();
    expect(state.phase).toBe("partial");
    expect(state.providers).toEqual([
      { id: "deriv", state: "ok" },
      { id: "binance", state: "failed", msg: "Service unavailable from a restricted location" },
    ]);
  });

  it("marks a provider with no health check as failed, not as connected", async () => {
    runBackupActivation([fakeProvider("deriv")]);
    await flush();
    await flush();
    const state = getBackupActivation();
    expect(state.phase).toBe("partial");
    expect(state.providers).toEqual([{ id: "deriv", state: "failed", msg: "no health check available" }]);
  });

  it("aborts when the user flips back mid-way and the late check changes nothing", async () => {
    let resolveFirst: (v: { ok: boolean; msg: string }) => void = () => undefined;
    const first = new Promise<{ ok: boolean; msg: string }>((r) => {
      resolveFirst = r;
    });
    runBackupActivation([
      fakeProvider("deriv", { selftest: () => first }),
      fakeProvider("biquote", { selftest: async () => ({ ok: true, msg: "ok" }) }),
    ]);
    expect(getBackupActivation().providers[0]?.state).toBe("checking");
    resetBackupActivation();
    expect(getBackupActivation().phase).toBe("off");
    resolveFirst({ ok: true, msg: "ok" });
    await flush();
    await flush();
    expect(getBackupActivation().phase).toBe("off");
    expect(getBackupActivation().providers).toEqual([]);
  });
});

describe("feed flip clears the outgoing feed's recency", () => {
  beforeEach(() => {
    window.localStorage.removeItem("tvBackupServers");
    resetBackupStateForTests();
    resetBackupActivation();
    feedStatus.reset();
  });

  it("shows the relay as disconnected the moment backup takes over — no stale 30 s 'Receiving prices'", async () => {
    let relayEmit: ((tick: { symbol: string; bid: number; ask: number; timestamp: number }) => void) | undefined;
    const relaySetInterest = vi.fn((_ids: string[], emit: typeof relayEmit) => {
      relayEmit = emit as typeof relayEmit;
    });
    const relay = fakeProvider("tvrelay", { setInterest: relaySetInterest });
    const deriv = fakeProvider("deriv", { setInterest: vi.fn(() => undefined), dispose: vi.fn(() => undefined) });
    const md = createCompositeMarketData([relay, deriv], { hybrid: true, backupProviders: ["deriv"] });
    feedStatus.tick("tvrelay", "streaming FX:EURUSD");
    md.connect?.();
    try {
      md.setSymbolInterest?.(["FX:EURUSD"]);
      expect(md.getFeedMode()).toBe("relay");
      relayEmit?.({ symbol: "FX:EURUSD", bid: 1.1, ask: 1.2, timestamp: Date.now() });
      expect(diagnostics.snapshot().providers.tvrelay?.lastTickAt).toBeDefined();

      // Arm backups, then the relay drops: backup takes over and the
      // staged switch-on runs. The fake Deriv has no selftest, so its
      // check resolves immediately and the sequence ends partial — the
      // flip-clear itself is what this test proves.
      setBackupEnabled(true);
      feedStatus.report("tvrelay", "offline", "relay stream failed");
      expect(md.getFeedMode()).toBe("backup");
      expect(["activating", "partial"]).toContain(getBackupActivation().phase);
      expect(diagnostics.snapshot().providers.tvrelay?.lastTickAt).toBeUndefined();
      expect(diagnostics.snapshot().instruments["FX:EURUSD"]).toBeUndefined();
      // The hub state is the provider's own report (the real relay
      // adapter reports "disconnected" when its interest is withdrawn;
      // this fake never reports, so it stays "offline") — either way it
      // is no longer "online" with a fresh tick.
      expect(feedStatus.get("tvrelay").state).not.toBe("online");
      await flush();
      await flush();
      expect(getBackupActivation().phase).toBe("partial");
    } finally {
      md.disconnect?.();
      setBackupEnabled(false);
      resetBackupActivation();
    }
  });
});
