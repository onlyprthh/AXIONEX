import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQuoteStats } from "../market/hooks.ts";
import { toQuoteStats } from "../market/feeds/tvRelayAdapter.ts";
import type { QuoteStats } from "../market/types.ts";
import { WatchlistPage } from "../pages/chart/RightSidebar.tsx";
import { useWatchlist } from "../pages/chart/shared.ts";
import { api } from "../services/api.ts";
import { useTradingStore, type TickEntry } from "../services/store.tsx";

const SYMBOL = "FX:EURUSD";

// A relay quote with a last price but no ch/chp — the 8a leftover: the
// relay omits the day change for symbols it has no reference close for.
const NO_CHANGE_STAT: QuoteStats = {
  symbol: SYMBOL,
  last: 1.08723,
  asOfMs: Date.now(),
  provider: "tvrelay",
};

const WITH_CHANGE_STAT: QuoteStats = {
  ...NO_CHANGE_STAT,
  change: -0.006,
  changePct: -0.55,
  prevClose: 1.09323,
};

describe("toQuoteStats with omitted ch/chp", () => {
  it("leaves change/changePct undefined instead of fabricating 0", () => {
    const stat = toQuoteStats(SYMBOL, { lp: 1.08723, lp_time: Date.now() / 1000 });
    expect(stat).not.toBeNull();
    expect(stat!.last).toBe(1.08723);
    expect(stat!.change).toBeUndefined();
    expect(stat!.changePct).toBeUndefined();
  });

  it("still passes a present ch/chp through", () => {
    const stat = toQuoteStats(SYMBOL, { lp: 1.08723, ch: -0.006, chp: -0.55 });
    expect(stat!.change).toBe(-0.006);
    expect(stat!.changePct).toBe(-0.55);
  });
});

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

describe("useQuoteStats tick merge with no change", () => {
  afterEach(() => {
    useTradingStore.setState({ ticks: {} });
    vi.restoreAllMocks();
  });

  function setup(base: QuoteStats) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(api, "getQuoteStats").mockResolvedValue(base);
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return { wrapper };
  }

  it("a stat with no change and no prevClose keeps change undefined — never NaN", async () => {
    const { wrapper } = setup(NO_CHANGE_STAT);
    const { result, unmount } = renderHook(() => useQuoteStats([SYMBOL]), { wrapper });
    try {
      await waitFor(() => expect(result.current.stats[SYMBOL]).toBeDefined());
      expect(result.current.stats[SYMBOL]?.change).toBeUndefined();
      expect(result.current.stats[SYMBOL]?.changePct).toBeUndefined();
      // A fresh tick moves `last` but must not invent a change from nothing.
      act(() => {
        useTradingStore.setState({
          ticks: { [SYMBOL]: tickEntry({ priceBasis: "last" }) },
        });
      });
      expect(result.current.stats[SYMBOL]?.last).toBe(1.0872);
      expect(result.current.stats[SYMBOL]?.change).toBeUndefined();
      expect(result.current.stats[SYMBOL]?.changePct).toBeUndefined();
    } finally {
      unmount();
    }
  });

  it("a stat with a change still re-derives it from a fresh tick", async () => {
    const { wrapper } = setup(WITH_CHANGE_STAT);
    const { result, unmount } = renderHook(() => useQuoteStats([SYMBOL]), { wrapper });
    try {
      await waitFor(() => expect(result.current.stats[SYMBOL]).toBeDefined());
      act(() => {
        useTradingStore.setState({
          ticks: { [SYMBOL]: tickEntry({ priceBasis: "last" }) },
        });
      });
      expect(result.current.stats[SYMBOL]?.change).toBeCloseTo(1.0872 - 1.09323, 10);
      expect(result.current.stats[SYMBOL]?.changePct).toBeCloseTo(((1.0872 - 1.09323) / 1.09323) * 100, 10);
    } finally {
      unmount();
    }
  });
});

// --- Watchlist render: a quote with no ch/chp shows "—", never NaN ------

const CATALOG_KEY = "tv_watchlists_v2";
const SEED = {
  lists: [
    {
      id: "tradingview",
      name: "My watchlist",
      kind: "flagged",
      sections: [{ section: "MAJORS", symbols: ["FX:EURUSD"] }],
    },
  ],
  activeId: "tradingview",
};

function WatchlistHarness() {
  const watchlist = useWatchlist();
  const client = useMemo(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }), []);
  return (
    <QueryClientProvider client={client}>
      <WatchlistPage selected="FX:EURUSD" onSelect={() => {}} onAdd={() => {}} watchlist={watchlist} />
    </QueryClientProvider>
  );
}

describe("watchlist/details with a quote that omits ch/chp", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(CATALOG_KEY, JSON.stringify(SEED));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders '—' in the change cells and never NaN", async () => {
    vi.spyOn(api, "getQuoteStats").mockResolvedValue(NO_CHANGE_STAT);
    const view = render(<WatchlistHarness />);
    try {
      const row = view.container.querySelector('[data-nexus-watch-row=""]');
      expect(row).not.toBeNull();
      // Wait until the live price lands — otherwise "—" would pass vacuously.
      await waitFor(() => expect(row!.textContent).toContain("1.08723"));
      expect(row!.textContent).not.toContain("NaN");
      expect(row!.textContent).not.toContain("0.00%");
      // Last + change + changePct: the two change cells are "—".
      const dashes = Array.from(row!.querySelectorAll(".nexus-watch-value")).filter(
        (el) => el.textContent === "—",
      );
      expect(dashes.length).toBe(2);
      // The details header shows "—" for the missing change too, never NaN.
      // (Scoped to the details card: the watchlist row also carries a
      // text-[13px] class.)
      expect(document.body.textContent).not.toContain("NaN");
      const changeLine = view.container.querySelector(
        '.nexus-symbol-details div[class*="text-[13px]"][class*="tabular-nums"]',
      );
      expect(changeLine?.textContent).toBe("—");
    } finally {
      view.unmount();
    }
  });

  it("still renders a present change (control)", async () => {
    vi.spyOn(api, "getQuoteStats").mockResolvedValue(WITH_CHANGE_STAT);
    const view = render(<WatchlistHarness />);
    try {
      const row = view.container.querySelector('[data-nexus-watch-row=""]');
      expect(row).not.toBeNull();
      await waitFor(() => expect(row!.textContent).toContain("1.08723"));
      expect(row!.textContent).toContain("−0.00600");
      expect(row!.textContent).toContain("−0.55%");
      expect(document.body.textContent).not.toContain("NaN");
    } finally {
      view.unmount();
    }
  });
});
