import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { technicalSummary, type DailyBarLike } from "../pages/chart/detailData.ts";
import { DETAIL_SECTIONS } from "../pages/chart/detailSections.ts";
import { parseDetailSplit, parseSymbolNotes } from "../hooks/useChartPreferences.ts";
import { WatchlistPage } from "../pages/chart/RightSidebar.tsx";
import { useWatchlist } from "../pages/chart/shared.ts";

// The details-card fix (branch fix/detail-panel-drag-sort):
//  - Technicals is computed from real daily bars, never guessed.
//  - detailSplit / symbolNotes round-trip through chart preferences.
//  - Sections render in TradingView's own menu order.
//  - The watchlist/details divider drags, collapses and persists.
//  - Metrics opens an analysis dock that turns a section on and scrolls
//    to it; Add note saves a per-symbol note.
//  - The watchlist "..." menu carries the Extended Hours row, like TV.

function bars(closes: number[]): DailyBarLike[] {
  return closes.map((close, i) => ({
    time: 1700000000 + i * 86400,
    open: close,
    high: close + 0.002,
    low: close - 0.002,
    close,
    volume: 1000,
  }));
}

describe("technicalSummary", () => {
  it("rates a steady uptrend a buy", () => {
    const closes = Array.from({ length: 300 }, (_, i) => 1.0 + i * 0.001);
    const s = technicalSummary(bars(closes));
    expect(s).not.toBeNull();
    expect(s!.rating).toMatch(/buy/i);
    expect(s!.oscillators.buy + s!.movingAverages.buy).toBeGreaterThan(
      s!.oscillators.sell + s!.movingAverages.sell,
    );
  });

  it("rates a steady downtrend a sell", () => {
    const closes = Array.from({ length: 300 }, (_, i) => 1.3 - i * 0.001);
    const s = technicalSummary(bars(closes));
    expect(s).not.toBeNull();
    expect(s!.rating).toMatch(/sell/i);
    expect(s!.oscillators.sell + s!.movingAverages.sell).toBeGreaterThan(
      s!.oscillators.buy + s!.movingAverages.buy,
    );
  });

  it("rates a flat market neutral", () => {
    const closes = Array.from({ length: 300 }, () => 1.0);
    const s = technicalSummary(bars(closes));
    expect(s).not.toBeNull();
    expect(s!.rating).toBe("Neutral");
  });

  it("returns null with too few bars — never a guessed rating", () => {
    expect(technicalSummary(bars(Array.from({ length: 20 }, () => 1.0)))).toBeNull();
  });

  it("accepts second-based bar times, like the relay returns", () => {
    const closes = Array.from({ length: 300 }, (_, i) => 1.0 + i * 0.001);
    const s = technicalSummary(bars(closes));
    const ms = technicalSummary(
      bars(closes).map((b) => ({ ...b, time: b.time * 1000 })),
    );
    expect(s?.rating).toBe(ms?.rating);
  });
});

describe("parseDetailSplit / parseSymbolNotes", () => {
  it("accepts a fraction in range and falls back out of range", () => {
    expect(parseDetailSplit("0.5")).toBe("0.5");
    expect(parseDetailSplit("0.12")).toBe("0.12");
    expect(parseDetailSplit("0.85")).toBe("0.85");
    expect(parseDetailSplit("0.05")).toBe("0.48");
    expect(parseDetailSplit("0.9")).toBe("0.48");
    expect(parseDetailSplit("abc")).toBe("0.48");
    expect(parseDetailSplit(undefined)).toBe("0.48");
  });

  it("parses a notes map and drops bad entries", () => {
    expect(parseSymbolNotes(JSON.stringify({ "FX:EURUSD": "hello" }))).toEqual({ "FX:EURUSD": "hello" });
    expect(parseSymbolNotes("not json")).toEqual({});
    expect(parseSymbolNotes(JSON.stringify({ "FX:EURUSD": 42, "FX:GBPUSD": "ok" }))).toEqual({
      "FX:GBPUSD": "ok",
    });
    expect(parseSymbolNotes(JSON.stringify({ "FX:EURUSD": "" }))).toEqual({});
  });

  it("truncates over-long notes and caps the map at 50 entries", () => {
    const long = "x".repeat(2000);
    const parsed = parseSymbolNotes(JSON.stringify({ "FX:EURUSD": long }));
    expect(parsed["FX:EURUSD"]!.length).toBe(1000);
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`SYM${i}`, "n"]));
    expect(Object.keys(parseSymbolNotes(JSON.stringify(many))).length).toBe(50);
  });
});

describe("DETAIL_SECTIONS order", () => {
  it("matches TradingView's own menu order (user's video, frame ~51s)", () => {
    expect(DETAIL_SECTIONS.map((s) => s.id)).toEqual([
      "bidAsk",
      "volume",
      "priceRanges",
      "latestNews",
      "notes",
      "keyStats",
      "valuationHistory",
      "pricingModel",
      "earnings",
      "dividends",
      "financials",
      "marketBreadth",
      "performance",
      "seasonals",
      "technicals",
      "analysts",
      "bonds",
      "community",
      "profile",
    ]);
  });

  it("keeps TradingView's checked-by-default set", () => {
    expect(DETAIL_SECTIONS.filter((s) => s.defaultOn).map((s) => s.id)).toEqual([
      "bidAsk",
      "volume",
      "priceRanges",
      "valuationHistory",
      "marketBreadth",
      "performance",
      "seasonals",
      "community",
    ]);
    // Technicals is off by default on TV — it is computed, not relay-fed
    // as a summary, and only appears when the user turns it on.
    expect(DETAIL_SECTIONS.find((s) => s.id === "technicals")!.defaultOn).toBe(false);
  });
});

// --- Component tests: WatchlistPage renders SymbolDetails -------------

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

describe("SymbolDetails panel (fix/detail-panel-drag-sort)", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(CATALOG_KEY, JSON.stringify(SEED));
  });

  it("renders its sections in TradingView's order when all are on", async () => {
    const { updateChartPreferences } = await import("../hooks/useChartPreferences.ts");
    const allOn = Object.fromEntries(DETAIL_SECTIONS.map((s) => [s.id, true]));
    updateChartPreferences({ detailSections: allOn as never });
    const view = render(<WatchlistHarness />);
    try {
      const headings = Array.from(
        document.querySelectorAll(".nexus-symbol-details h3"),
      ).map((h) => h.textContent);
      // The panel's headings follow DETAIL_SECTIONS, in order.
      expect(headings).toEqual(DETAIL_SECTIONS.map((s) => s.label));
    } finally {
      view.unmount();
    }
  });

  // NOTE: the pointer drag itself is not unit-testable here — jsdom has
  // no PointerEvent constructor, and React does not even register a
  // pointerdown listener without one, so no synthetic pointer event
  // reaches beginSplitDrag. The drag is verified live on the dev server
  // (Playwright, real Chromium). These tests cover the same state and
  // persistence paths through the keyboard, which shares them exactly.
  it("nudges the divider with the keyboard and persists the split", async () => {
    const { getChartPreferencesFromStorage } = await import("../hooks/useChartPreferences.ts");
    const view = render(<WatchlistHarness />);
    try {
      const sep = screen.getByRole("separator", { name: "Resize details panel" });
      expect(sep.getAttribute("aria-valuenow")).toBe("48");
      fireEvent.keyDown(sep, { key: "ArrowUp" });
      expect(sep.getAttribute("aria-valuenow")).toBe("52");
      expect(getChartPreferencesFromStorage().detailSplit).toBe("0.52");
      fireEvent.keyDown(sep, { key: "ArrowDown" });
      expect(sep.getAttribute("aria-valuenow")).toBe("48");
    } finally {
      view.unmount();
    }
  });

  it("collapses to the header at the minimum split and resets on double-click", async () => {
    const { updateChartPreferences } = await import("../hooks/useChartPreferences.ts");
    updateChartPreferences({ detailSplit: "0.12" });
    const view = render(<WatchlistHarness />);
    try {
      const sep = screen.getByRole("separator", { name: "Resize details panel" });
      expect(sep.getAttribute("aria-valuenow")).toBe("12");
      // Header-only: the section bodies are gone, the header stays.
      expect(screen.queryByText("Bid & Ask")).toBeNull();
      expect(document.querySelector(".nexus-symbol-details")!.textContent).toContain("EURUSD");
      // Double-click resets to the default split and restores the panel.
      fireEvent.doubleClick(sep);
      expect(sep.getAttribute("aria-valuenow")).toBe("48");
      expect(screen.getByText("Bid & Ask")).toBeTruthy();
    } finally {
      view.unmount();
    }
  });

  it("Metrics turns a section on and shows it", async () => {
    const view = render(<WatchlistHarness />);
    try {
      // Technicals is off by default (TV's default).
      expect(screen.queryByText("Technicals")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Metrics" }));
      fireEvent.click(screen.getByRole("button", { name: "Technicals" }));
      expect(screen.getByText("Technicals")).toBeTruthy();
      // With no daily history in this harness the section is honestly empty.
      expect(screen.getByText(/Technicals need daily history/)).toBeTruthy();
    } finally {
      view.unmount();
    }
  });

  it("Add note saves a per-symbol note and shows it in the Notes section", async () => {
    const { getChartPreferencesFromStorage } = await import("../hooks/useChartPreferences.ts");
    const view = render(<WatchlistHarness />);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Add note" }));
      fireEvent.change(screen.getByLabelText("Note for EURUSD"), { target: { value: "watch the 1.09 level" } });
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      expect(screen.getByText("watch the 1.09 level")).toBeTruthy();
      // symbolNotes is stored as a JSON string in chart preferences.
      expect(parseSymbolNotes(getChartPreferencesFromStorage().symbolNotes)["FX:EURUSD"]).toBe(
        "watch the 1.09 level",
      );
      // A fresh mount keeps the note.
      view.unmount();
      const again = render(<WatchlistHarness />);
      try {
        expect(screen.getByText("watch the 1.09 level")).toBeTruthy();
      } finally {
        again.unmount();
      }
    } finally {
      view.unmount();
    }
  });

  it("the watchlist ... menu carries the Extended Hours row like TV", async () => {
    const view = render(<WatchlistHarness />);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Watchlist options" }));
      const checkbox = screen.getByLabelText("Extended Hours") as HTMLInputElement;
      expect(checkbox.checked).toBe(false);
      fireEvent.click(checkbox);
      fireEvent.mouseDown(document.body);
      expect(screen.getByText("Extended Hours")).toBeTruthy();
    } finally {
      view.unmount();
    }
  });
});
