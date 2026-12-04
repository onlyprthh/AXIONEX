import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { WatchlistPage } from "../pages/chart/RightSidebar.tsx";
import { useWatchlist } from "../pages/chart/shared.ts";

// Reorder / delete ops on the existing useWatchlist handle
// (src/pages/chart/shared.ts): moveSection / moveSymbol use the pure
// reorder helpers from src/pages/chart/watchlistCatalog.ts and save
// through the same path as every other watchlist edit, so the order
// syncs like everything else. deleteList tombstones the cloud row so
// the delete stays deleted on every device.
const CATALOG_KEY = "tv_watchlists_v2";
const LEGACY_KEY = "tv_watchlist_v1";

const SEED = {
  lists: [
    {
      id: "tradingview",
      name: "My watchlist",
      kind: "flagged",
      sections: [
        { section: "MAJORS", symbols: ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY"] },
        // Legacy FX: metal ids in the stored list canonicalise to FX_IDC: on load.
        { section: "METALS", symbols: ["FX:XAUUSD", "FX:XAGUSD"] },
      ],
    },
    {
      id: "custom",
      name: "Custom",
      kind: "created",
      sections: [{ section: "CRYPTO", symbols: ["BINANCE:BTCUSDT"] }],
    },
  ],
  activeId: "tradingview",
};

function seed() {
  localStorage.setItem(CATALOG_KEY, JSON.stringify(SEED));
}

describe("useWatchlist reorder ops", () => {
  beforeEach(() => {
    localStorage.removeItem(CATALOG_KEY);
    localStorage.removeItem(LEGACY_KEY);
    seed();
  });

  it("moves a section one step up and down", () => {
    const hook = renderHook(() => useWatchlist());
    expect(hook.result.current.sections.map((s) => s.section)).toEqual(["MAJORS", "METALS"]);
    act(() => hook.result.current.moveSection("tradingview", "METALS", -1));
    expect(hook.result.current.sections.map((s) => s.section)).toEqual(["METALS", "MAJORS"]);
    act(() => hook.result.current.moveSection("tradingview", "METALS", 1));
    expect(hook.result.current.sections.map((s) => s.section)).toEqual(["MAJORS", "METALS"]);
  });

  it("moves a symbol one step within its own section only", () => {
    const hook = renderHook(() => useWatchlist());
    act(() => hook.result.current.moveSymbol("FX:GBPUSD", -1));
    expect(hook.result.current.sections[0]!.symbols).toEqual(["FX:GBPUSD", "FX:EURUSD", "FX:USDJPY"]);
    // The other section is untouched, and the symbol never crosses sections.
    expect(hook.result.current.sections[1]!.symbols).toEqual(["FX_IDC:XAUUSD", "FX_IDC:XAGUSD"]);
    act(() => hook.result.current.moveSymbol("FX:GBPUSD", 1));
    expect(hook.result.current.sections[0]!.symbols).toEqual(["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY"]);
  });

  it("is a no-op at the ends and for unknown lists, sections and symbols", () => {
    const hook = renderHook(() => useWatchlist());
    const before = JSON.stringify(hook.result.current.sections);
    act(() => hook.result.current.moveSection("tradingview", "MAJORS", -1));
    act(() => hook.result.current.moveSection("tradingview", "METALS", 1));
    act(() => hook.result.current.moveSymbol("FX:EURUSD", -1));
    act(() => hook.result.current.moveSymbol("FX:USDJPY", 1));
    act(() => hook.result.current.moveSection("no-such-list", "MAJORS", 1));
    act(() => hook.result.current.moveSection("tradingview", "NOPE", 1));
    act(() => hook.result.current.moveSymbol("FX:NOPE", 1));
    expect(JSON.stringify(hook.result.current.sections)).toBe(before);
  });

  it("persists the new order through the existing save path", () => {
    const hook = renderHook(() => useWatchlist());
    act(() => hook.result.current.moveSymbol("FX:USDJPY", -1));
    // The legacy single-list key stays in sync with the active list.
    const legacy = JSON.parse(localStorage.getItem(LEGACY_KEY)!);
    expect(legacy[0].symbols).toEqual(["FX:EURUSD", "FX:USDJPY", "FX:GBPUSD"]);
    // A fresh hook reads the moved order back.
    const again = renderHook(() => useWatchlist());
    expect(again.result.current.sections[0]!.symbols).toEqual(["FX:EURUSD", "FX:USDJPY", "FX:GBPUSD"]);
  });
});

describe("useWatchlist delete ops", () => {
  beforeEach(() => {
    localStorage.removeItem(CATALOG_KEY);
    localStorage.removeItem(LEGACY_KEY);
    seed();
  });

  it("deletes a created list and moves the active list to the next owned list", () => {
    const hook = renderHook(() => useWatchlist());
    act(() => hook.result.current.setActive("custom"));
    let ok = false;
    act(() => {
      ok = hook.result.current.deleteList("custom");
    });
    expect(ok).toBe(true);
    expect(hook.result.current.lists.map((l) => l.id)).not.toContain("custom");
    expect(hook.result.current.activeId).toBe("tradingview");
    // The deletion persists through the same save path as every edit.
    const again = renderHook(() => useWatchlist());
    expect(again.result.current.lists.map((l) => l.id)).not.toContain("custom");
  });

  it("refuses hotlists, unknown lists and the last owned list", () => {
    const hook = renderHook(() => useWatchlist());
    let ok = true;
    act(() => {
      ok = hook.result.current.deleteList("hotlist-1");
    });
    expect(ok).toBe(false);
    act(() => {
      ok = hook.result.current.deleteList("no-such-list");
    });
    expect(ok).toBe(false);
    // Delete the custom list first, then the last owned list is refused.
    act(() => {
      hook.result.current.deleteList("custom");
    });
    act(() => {
      ok = hook.result.current.deleteList("tradingview");
    });
    expect(ok).toBe(false);
    expect(hook.result.current.lists.map((l) => l.id)).toContain("tradingview");
  });
});

describe("SymbolDetails section toggles", () => {
  beforeEach(() => {
    localStorage.clear();
    seed();
  });

  function WatchlistHarness() {
    const watchlist = useWatchlist();
    const client = useMemo(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }), []);
    return (
      <QueryClientProvider client={client}>
        <WatchlistPage selected="FX:EURUSD" onSelect={() => {}} onAdd={() => {}} watchlist={watchlist} />
      </QueryClientProvider>
    );
  }

  it("toggles a section off from the ... menu and persists it in chart preferences", async () => {
    const { getChartPreferencesFromStorage } = await import("../hooks/useChartPreferences.ts");
    const view = render(<WatchlistHarness />);
    try {
      // Bid & Ask is on by default (TradingView's default).
      expect(screen.getByText("Bid & Ask")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Detail sections" }));
      const checkbox = screen.getByLabelText("Bid & Ask") as HTMLInputElement;
      expect(checkbox.checked).toBe(true);
      fireEvent.click(checkbox);
      // The section disappears once the menu closes.
      fireEvent.mouseDown(document.body);
      expect(screen.queryByText("Bid & Ask")).toBeNull();
      // The toggle persisted through the existing chart-preferences store.
      expect(getChartPreferencesFromStorage().detailSections?.bidAsk).toBe(false);
      // A fresh mount keeps the section hidden.
      view.unmount();
      const again = render(<WatchlistHarness />);
      try {
        expect(screen.queryByText("Bid & Ask")).toBeNull();
      } finally {
        again.unmount();
      }
    } finally {
      view.unmount();
    }
  });
});
