import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { SymbolSearchDialog } from "../pages/chart/SymbolSearchDialog.tsx";
import {
  EMPTY_STATE_SAMPLE_SIZE,
  buildEmptyStatePool,
  emptyStateSample,
  poolCategoryForId,
  shuffleSample,
} from "../pages/chart/searchEmptyState.ts";

// Empty query: the browse list is empty (the TV relay is search-only),
// exactly the production case in Prtha's screenshot. A typed query
// returns the two mocked rows, like the multi-add test.
vi.mock("../market/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../market/index.ts")>();
  const groups = ["USDJPY", "EURUSD"].map((key) => ({
    key,
    name: key + " market",
    category: "FOREX",
    sources: [{ source: "tvrelay", short: "TVR", id: "FX:" + key, ticker: key, label: "FX" }],
  }));
  return {
    ...actual,
    getConfiguredProviders: () => ["tvrelay"],
    useInstrumentSearch: (query: string) => {
      const q = query.trim().toUpperCase();
      return q
        ? { groups: groups.filter((g) => g.key.includes(q)), total: groups.length, loading: false, errors: [] }
        : { groups: [], total: 0, loading: false, errors: [] };
    },
  };
});

function stubScrollIntoView() {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  return original;
}

describe("symbol search empty state", () => {
  let scrollIntoViewOriginal: PropertyDescriptor | undefined;
  let randomSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    scrollIntoViewOriginal = stubScrollIntoView();
    // A pinned shuffle, so the sample is deterministic in these tests.
    randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
  });

  afterEach(() => {
    randomSpy.mockRestore();
    if (scrollIntoViewOriginal) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scrollIntoViewOriginal);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });

  it("shows a random sample instead of the blank state on an empty search", () => {
    const onPick = vi.fn();
    const view = render(<SymbolSearchDialog open onPick={onPick} onClose={vi.fn()} />);
    try {
      expect(screen.queryByText("Start typing to search")).toBeNull();
      expect(screen.queryByText("0 symbols")).toBeNull();
      expect(screen.getByText("Browse")).toBeVisible();
      expect(screen.getByTestId("symbol-search-count")).toHaveTextContent(`${EMPTY_STATE_SAMPLE_SIZE} symbols`);
      const rows = document.querySelectorAll("[data-row]");
      expect(rows.length).toBe(EMPTY_STATE_SAMPLE_SIZE);
      // Every sampled row is a real symbol id the relay can quote.
      for (const row of rows) {
        expect(row.getAttribute("data-symbol-key")).toMatch(/^[A-Z0-9!]+$/);
      }
    } finally {
      view.unmount();
    }
  });

  it("clicking a sampled symbol opens it and records it as a recent", async () => {
    const onPick = vi.fn();
    const view = render(<SymbolSearchDialog open onPick={onPick} onClose={vi.fn()} />);
    try {
      const first = document.querySelector('[data-row="0"]') as HTMLElement;
      fireEvent.click(first);
      expect(onPick).toHaveBeenCalledTimes(1);
      expect(onPick.mock.calls[0]![0]).toMatch(/^[A-Z]+:[A-Z0-9!]+$/);
      const stored = JSON.parse(localStorage.getItem("tvRecentSymbols") ?? "[]") as Array<{ key: string; id: string }>;
      expect(stored[0]?.id).toBe(onPick.mock.calls[0]![0]);
    } finally {
      view.unmount();
    }
  });

  it("shows recents on top of the sample", () => {
    localStorage.setItem("tvRecentSymbols", JSON.stringify([{ key: "EURUSD", id: "FX:EURUSD" }]));
    const view = render(<SymbolSearchDialog open onPick={vi.fn()} onClose={vi.fn()} />);
    try {
      expect(screen.getByText("Recent")).toBeVisible();
      expect(screen.getByText("Browse")).toBeVisible();
      expect(screen.getByTestId("symbol-search-count")).toHaveTextContent(`${EMPTY_STATE_SAMPLE_SIZE + 1} symbols`);
      expect(screen.queryByText("Start typing to search")).toBeNull();
      // The recent row comes first, ahead of the sample.
      const rows = [...document.querySelectorAll("[data-row]")];
      expect(rows[0]?.getAttribute("data-symbol-key")).toBe("EURUSD");
    } finally {
      view.unmount();
    }
  });

  it("typing a query replaces the empty state with normal search results", async () => {
    const user = userEvent.setup();
    const view = render(<SymbolSearchDialog open onPick={vi.fn()} onClose={vi.fn()} />);
    try {
      const input = screen.getByPlaceholderText("Symbol, name, or keyword") as HTMLInputElement;
      await user.type(input, "EURUSD");
      expect(screen.queryByText("Browse")).toBeNull();
      expect(screen.queryByText("Recent")).toBeNull();
      expect(screen.getByText("EURUSD market")).toBeVisible();
      expect(screen.getByTestId("symbol-search-count")).toHaveTextContent('matching "EURUSD"');
    } finally {
      view.unmount();
    }
  });

  it("says so honestly when a tab has no available symbols", async () => {
    const user = userEvent.setup();
    const view = render(<SymbolSearchDialog open onPick={vi.fn()} onClose={vi.fn()} />);
    try {
      await user.click(screen.getByRole("tab", { name: "Funds" }));
      expect(screen.queryByText("Browse")).toBeNull();
      expect(screen.getByText(/No funds in the browse index/)).toBeVisible();
    } finally {
      view.unmount();
    }
  });
});

describe("empty-state pool", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("shuffleSample returns distinct items from the pool, capped at count", () => {
    const pool = ["a", "b", "c", "d", "e"];
    const sampled = shuffleSample(pool, 3, () => 0);
    expect(sampled).toEqual(["a", "b", "c"]);
    const shuffled = shuffleSample(pool, 5, () => 0.5);
    expect(shuffled).toHaveLength(5);
    expect(new Set(shuffled).size).toBe(5);
    expect([...shuffled].sort()).toEqual([...pool].sort());
    expect(shuffleSample(pool, 99, () => 0.5)).toHaveLength(5);
  });

  it("buildEmptyStatePool is real TradingView ids only, no duplicates", () => {
    const pool = buildEmptyStatePool();
    expect(pool.length).toBeGreaterThanOrEqual(34);
    const ids = pool.map((g) => g.sources[0]!.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Real TradingView exchange ids include underscores (FX_IDC, CME_MINI).
    for (const id of ids) expect(id).toMatch(/^[A-Z_]+:[A-Z0-9!.-]+$/);
    for (const key of ["EURUSD", "XAUUSD", "AAPL", "BTCUSD", "SPX"]) {
      expect(pool.some((g) => g.key === key)).toBe(true);
    }
    const categories = new Set(pool.map((g) => g.category));
    for (const c of ["FOREX", "CRYPTO", "STOCK", "INDEX", "COMMODITY"]) {
      expect(categories.has(c)).toBe(true);
    }
  });

  it("poolCategoryForId reads metals and futures as commodities", () => {
    expect(poolCategoryForId("FX:XAUUSD")).toBe("COMMODITY");
    expect(poolCategoryForId("FX:XAGUSD")).toBe("COMMODITY");
    expect(poolCategoryForId("COMEX:GC1!")).toBe("COMMODITY");
    expect(poolCategoryForId("FX:EURUSD")).toBe("FOREX");
    expect(poolCategoryForId("NASDAQ:AAPL")).toBe("STOCK");
    expect(poolCategoryForId("BINANCE:BTCUSDT")).toBe("CRYPTO");
    expect(poolCategoryForId("SP:SPX")).toBe("INDEX");
    expect(poolCategoryForId("FX:EURUSD", "FOREX")).toBe("FOREX");
    expect(poolCategoryForId("FX:XAUUSD", "METALS")).toBe("COMMODITY");
  });

  it("emptyStateSample filters by tab, drops recents, and caps the size", () => {
    const pool = buildEmptyStatePool();
    const shuffled = shuffleSample(pool, pool.length, () => 0.5);
    const forex = emptyStateSample(shuffled, "forex", new Set());
    expect(forex.length).toBeGreaterThan(0);
    expect(forex.every((g) => g.category === "FOREX")).toBe(true);
    const withoutEur = emptyStateSample(shuffled, undefined, new Set(["EURUSD"]));
    expect(withoutEur.some((g) => g.key === "EURUSD")).toBe(false);
    expect(withoutEur.length).toBe(EMPTY_STATE_SAMPLE_SIZE);
    expect(emptyStateSample(shuffled, "fund", new Set())).toEqual([]);
  });
});
