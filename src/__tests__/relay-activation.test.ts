/**
 * Staged TV Relay switch-on (1 Dec 2026, Prtha's order: switching back
 * to TV must check the connection exactly like switching to backup
 * servers does).
 *
 * Before: flipping back to the relay was a silent flip — no visible
 * check that the relay was actually live. After: the monitor shows
 * "Turning on the TV Relay…" and checks /health, a quote for the
 * current symbol, then the first live tick, one step at a time.
 */
import { describe, expect, it, beforeEach } from "vitest";
import {
  RELAY_ACTIVATION_FALLBACK_SYMBOL,
  getRelayActivation,
  resetRelayActivation,
  runRelayActivation,
} from "../market/relayActivation.ts";
import { makeSymbol } from "../market/symbols.ts";
import type { MarketProvider } from "../market/types.ts";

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

/** A relay that answers every check. */
function liveRelay(): { provider: MarketProvider; seenQuoteSymbols: string[] } {
  const seenQuoteSymbols: string[] = [];
  const provider = fakeProvider("tvrelay", {
    latencyProbe: async () => ({ ok: true, msg: "relay reachable" }),
    getStats: async (id) => {
      seenQuoteSymbols.push(id);
      return { symbol: id, last: 1.0917, asOfMs: Date.now(), change: 0, changePct: 0, provider: "tvrelay", delayed: false };
    },
  });
  return { provider, seenQuoteSymbols };
}

describe("staged TV Relay switch-on", () => {
  beforeEach(() => {
    resetRelayActivation();
  });

  it("checks health, quote, then stream in order, and ends active when all pass", async () => {
    const order: string[] = [];
    const provider = fakeProvider("tvrelay", {
      latencyProbe: async () => { order.push("health"); return { ok: true, msg: "relay reachable" }; },
      getStats: async (id) => { order.push(`quote:${id}`); return { symbol: id, last: 1.0917, asOfMs: Date.now(), change: 0, changePct: 0, provider: "tvrelay", delayed: false }; },
    });
    runRelayActivation(provider, "FX:EURUSD", () => true, { pollMs: 5 });
    expect(getRelayActivation().phase).toBe("activating");
    expect(getRelayActivation().checks.map((c) => c.state)).toEqual(["checking", "pending", "pending"]);
    expect(getRelayActivation().symbol).toBe("FX:EURUSD");
    await flush();
    await flush();
    await flush();
    await flush();
    expect(order).toEqual(["health", "quote:FX:EURUSD"]);
    expect(getRelayActivation().phase).toBe("active");
    expect(getRelayActivation().checks.map((c) => c.state)).toEqual(["ok", "ok", "ok"]);
  });

  it("uses FX:EURUSD for the quote check when no symbol is in view yet", async () => {
    const { provider, seenQuoteSymbols } = liveRelay();
    runRelayActivation(provider, undefined, () => true, { pollMs: 5 });
    await flush();
    await flush();
    await flush();
    expect(getRelayActivation().symbol).toBe(RELAY_ACTIVATION_FALLBACK_SYMBOL);
    expect(seenQuoteSymbols).toEqual(["FX:EURUSD"]);
    expect(getRelayActivation().phase).toBe("active");
  });

  it("waits for the first live tick instead of trusting a reachable server", async () => {
    const provider = fakeProvider("tvrelay", {
      latencyProbe: async () => ({ ok: true, msg: "relay reachable" }),
      getStats: async (id) => ({ symbol: id, last: 1.0917, asOfMs: Date.now(), change: 0, changePct: 0, provider: "tvrelay", delayed: false }),
    });
    runRelayActivation(provider, "FX:EURUSD", () => false, { pollMs: 5, streamTimeoutMs: 1000 });
    await flush();
    await flush();
    await flush();
    // No tick ever arrives: the stream step fails honestly after the timeout.
    await new Promise((r) => setTimeout(r, 1200));
    const state = getRelayActivation();
    expect(state.phase).toBe("partial");
    expect(state.checks).toEqual([
      { id: "health", label: "Relay reachable", state: "ok" },
      { id: "quote", label: "Quote for FX:EURUSD", state: "ok" },
      { id: "stream", label: "Live stream", state: "failed", msg: "no live tick within 1s" },
    ]);
  });

  it("reports a missing quote honestly and ends partial — never faked as connected", async () => {
    const provider = fakeProvider("tvrelay", {
      latencyProbe: async () => ({ ok: true, msg: "relay reachable" }),
      getStats: async () => null,
    });
    runRelayActivation(provider, "FX:XAUUSD", () => true, { pollMs: 5 });
    await flush();
    await flush();
    await flush();
    const state = getRelayActivation();
    expect(state.phase).toBe("partial");
    expect(state.checks[1]).toEqual({
      id: "quote",
      label: "Quote for FX:XAUUSD",
      state: "failed",
      msg: "relay returned no usable quote for FX:XAUUSD",
    });
  });

  it("falls back to selftest when there is no latency probe", async () => {
    const provider = fakeProvider("tvrelay", {
      selftest: async () => ({ ok: true, msg: "relay reachable; last price available (not proof of live ticks)" }),
      getStats: async (id) => ({ symbol: id, last: 1.0917, asOfMs: Date.now(), change: 0, changePct: 0, provider: "tvrelay", delayed: false }),
    });
    runRelayActivation(provider, "FX:EURUSD", () => true, { pollMs: 5 });
    await flush();
    await flush();
    await flush();
    expect(getRelayActivation().phase).toBe("active");
  });

  it("marks a relay with no health check as failed, not as connected", async () => {
    runRelayActivation(fakeProvider("tvrelay"), "FX:EURUSD", () => true, { pollMs: 5 });
    await flush();
    await flush();
    await flush();
    const state = getRelayActivation();
    expect(state.phase).toBe("partial");
    expect(state.checks[0]).toEqual({ id: "health", label: "Relay reachable", state: "failed", msg: "no health check available" });
  });

  it("leaves the state off when the relay provider is not configured", () => {
    runRelayActivation(undefined, "FX:EURUSD", () => true);
    expect(getRelayActivation().phase).toBe("off");
    expect(getRelayActivation().checks).toEqual([]);
  });

  it("aborts when the user flips away mid-way and the late check changes nothing", async () => {
    let resolveHealth: (v: { ok: boolean; msg: string }) => void = () => undefined;
    const health = new Promise<{ ok: boolean; msg: string }>((r) => {
      resolveHealth = r;
    });
    const provider = fakeProvider("tvrelay", {
      latencyProbe: () => health,
      getStats: async (id) => ({ symbol: id, last: 1.0917, asOfMs: Date.now(), change: 0, changePct: 0, provider: "tvrelay", delayed: false }),
    });
    runRelayActivation(provider, "FX:EURUSD", () => true, { pollMs: 5 });
    expect(getRelayActivation().checks[0]?.state).toBe("checking");
    resetRelayActivation();
    expect(getRelayActivation().phase).toBe("off");
    resolveHealth({ ok: true, msg: "relay reachable" });
    await flush();
    await flush();
    await flush();
    expect(getRelayActivation().phase).toBe("off");
    expect(getRelayActivation().checks).toEqual([]);
  });
});
