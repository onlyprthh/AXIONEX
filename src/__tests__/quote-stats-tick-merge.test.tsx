import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useQuoteStats } from "../market/hooks.ts";
import { LAST_KNOWN_STATS_KEY } from "../market/lastKnownStats.ts";
import type { QuoteStats } from "../market/types.ts";
import { api } from "../services/api.ts";
import { useTradingStore, type TickEntry } from "../services/store.tsx";

const SYMBOL = "FX:EURUSD";

// The batched /quotes response: a real spread (verified live).
const base: QuoteStats = {
  symbol: SYMBOL,
  last: 1.0871,
  change: -0.006,
  changePct: -0.55,
  prevClose: 1.0931,
  bid: 1.08713,
  ask: 1.08714,
  provider: "tvrelay",
};

function tickEntry(overrides: Partial<TickEntry>): TickEntry {
  return {
    bid: 1.0872,
    ask: 1.0872,
    timestamp: Date.now(),
    bidFmt: "1.08720",
    askFmt: "1.08720",
    ...overrides,
  };
}

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Pre-seed the stats query so the hook reads the /quotes base without fetching.
  // The stats query key carries the feed mode (["market", "stats", feedMode, ...symbols]);
  // no adapter is installed in this test env, so useFeedMode() returns its "relay" default.
  client.setQueryData(["market", "stats", "relay", SYMBOL], { [SYMBOL]: base });
  const load = vi.spyOn(api, "getQuoteStats").mockResolvedValue(base);
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper, load };
}

afterEach(() => {
  useTradingStore.setState({ ticks: {} });
  // The hook writes resolved stats into the last-known cache (localStorage);
  // clear it so one test's base can never leak into the next test's rows.
  localStorage.removeItem(LAST_KNOWN_STATS_KEY);
  vi.restoreAllMocks();
});

describe("useQuoteStats tick merge", () => {
  it("a 'last'-only tick moves last but preserves the base bid/ask", () => {
    const { wrapper } = setup();
    const { result, unmount } = renderHook(() => useQuoteStats([SYMBOL]), { wrapper });
    expect(result.current.stats[SYMBOL]?.bid).toBe(1.08713);
    expect(result.current.stats[SYMBOL]?.ask).toBe(1.08714);

    // The relay's bar stream: bid = ask = bar close, priceBasis "last".
    act(() => {
      useTradingStore.setState({
        ticks: { [SYMBOL]: tickEntry({ bid: 1.0872, ask: 1.0872, priceBasis: "last" }) },
      });
    });
    expect(result.current.stats[SYMBOL]?.last).toBe(1.0872);
    expect(result.current.stats[SYMBOL]?.bid).toBe(1.08713);
    expect(result.current.stats[SYMBOL]?.ask).toBe(1.08714);
    unmount();
  });

  it("a real bid/ask tick still overwrites bid/ask", () => {
    const { wrapper } = setup();
    const { result, unmount } = renderHook(() => useQuoteStats([SYMBOL]), { wrapper });

    act(() => {
      useTradingStore.setState({
        ticks: {
          [SYMBOL]: tickEntry({
            bid: 1.08719,
            ask: 1.08721,
            priceBasis: "bid-ask",
            bidFmt: "1.08719",
            askFmt: "1.08721",
          }),
        },
      });
    });
    expect(result.current.stats[SYMBOL]?.last).toBeCloseTo(1.0872, 10);
    expect(result.current.stats[SYMBOL]?.bid).toBe(1.08719);
    expect(result.current.stats[SYMBOL]?.ask).toBe(1.08721);
    unmount();
  });

  it("a 'last'-only tick with no base bid/ask leaves the pills empty, never invents a spread", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const noSpread: QuoteStats = { ...base, bid: undefined, ask: undefined };
    client.setQueryData(["market", "stats", "relay", SYMBOL], { [SYMBOL]: noSpread });
    vi.spyOn(api, "getQuoteStats").mockResolvedValue(noSpread);
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result, unmount } = renderHook(() => useQuoteStats([SYMBOL]), { wrapper });

    act(() => {
      useTradingStore.setState({
        ticks: { [SYMBOL]: tickEntry({ bid: 1.0872, ask: 1.0872, priceBasis: "last" }) },
      });
    });
    expect(result.current.stats[SYMBOL]?.last).toBe(1.0872);
    expect(result.current.stats[SYMBOL]?.bid).toBeUndefined();
    expect(result.current.stats[SYMBOL]?.ask).toBeUndefined();
    unmount();
  });
});
