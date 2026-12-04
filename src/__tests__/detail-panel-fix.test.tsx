import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { technicalSummary, type DailyBarLike } from "../pages/chart/detailData.ts";
import fxDailyFixture from "./fixtures/fx-eurusd-daily-2026-11-30.json";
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
  it("rates a steady uptrend a strong buy — all 15 moving averages vote buy", () => {
    // Gently accelerating (not perfectly linear): a perfectly linear
    // series pins every oscillator at a constant, so the direction rules
    // hinge on float noise; acceleration makes the votes determinate.
    const closes = Array.from({ length: 300 }, (_, i) => 1.0 + i * 0.001 + i * i * 0.000002);
    const s = technicalSummary(bars(closes));
    expect(s).not.toBeNull();
    expect(s!.rating).toBe("Strong buy");
    expect(s!.movingAverages).toEqual({ buy: 15, sell: 0, neutral: 0 });
    expect(s!.signals.map((x) => x.name)).toContain("Exponential Moving Average (200)");
    expect(s!.signals.map((x) => x.name)).toContain("Hull Moving Average (9)");
    expect(s!.signals.map((x) => x.name)).toContain("Ichimoku Base Line (9, 26, 52, 26)");
    expect(s!.signals.map((x) => x.name)).toContain("Volume Weighted Moving Average (20)");
  });

  it("rates a steady downtrend a strong sell — all 15 moving averages vote sell", () => {
    // Gently accelerating down (see the uptrend test for why not linear).
    const closes = Array.from({ length: 300 }, (_, i) => 1.3 - i * 0.001 - i * i * 0.000002);
    const s = technicalSummary(bars(closes));
    expect(s).not.toBeNull();
    expect(s!.rating).toBe("Strong sell");
    expect(s!.movingAverages).toEqual({ buy: 0, sell: 15, neutral: 0 });
    expect(s!.oscillators.sell).toBeGreaterThan(0);
    expect(s!.signals.map((x) => x.name)).toContain("Average Directional Index (14)");
    expect(s!.signals.map((x) => x.name)).toContain("Ultimate Oscillator (7, 14, 28)");
    expect(s!.signals.map((x) => x.name)).toContain("Williams Percent Range (14)");
  });

  it("rates a flat market neutral — every moving average neutral, no oscillator vote", () => {
    const closes = Array.from({ length: 300 }, () => 1.0);
    const s = technicalSummary(bars(closes));
    expect(s).not.toBeNull();
    expect(s!.rating).toBe("Neutral");
    expect(s!.movingAverages).toEqual({ buy: 0, sell: 0, neutral: 15 });
    expect(s!.oscillators.buy).toBe(0);
    expect(s!.oscillators.sell).toBe(0);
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

  it("ignores the still-forming current daily bar — it is live price, not a completed close", () => {
    // Live failure 1 Dec 2026: the relay returns the forming current
    // daily bar as the last bar (volume 876 vs ~100–140k for a full
    // day), and its live-moving close flipped RSI/Momentum/Stochastic
    // RSI to buy — "Sell" instead of TV's "Strong sell" — with the
    // votes drifting again within 5 minutes. Dropping it reproduces
    // TV's "Strong sell" rating; the oscillator split is
    // symbol-dependent (the card's FX:EURUSD bars read 1 buy · 4 sell ·
    // 6 neutral — see the fixture test below — while OANDA:EURUSD bars
    // read 1 buy · 3 sell · 7 neutral).
    const nowMs = Date.UTC(2026, 10, 30, 23, 8);
    const closes = Array.from({ length: 300 }, (_, i) => 1.3 - i * 0.001 - i * i * 0.000002);
    const timed = (cs: number[], lastTimeMs: number): DailyBarLike[] =>
      cs.map((close, i) => ({
        time: (lastTimeMs - (cs.length - 1 - i) * 86400_000) / 1000,
        open: close,
        high: close + 0.002,
        low: close - 0.002,
        close,
        volume: 1000,
      }));
    const complete = timed(closes, nowMs - 86400_000);
    const lastClose = closes[closes.length - 1]!;
    const forming: DailyBarLike = {
      time: (nowMs - 3600_000) / 1000,
      open: lastClose + 0.05,
      high: lastClose + 0.052,
      low: lastClose + 0.048,
      close: lastClose + 0.05,
      volume: 50,
    };
    const withForming = technicalSummary([...complete, forming], nowMs);
    const withoutForming = technicalSummary(complete, nowMs);
    expect(withForming).toEqual(withoutForming);
    expect(withForming!.rating).toBe("Strong sell");
    // Re-pinned 1 Dec 2026 with the script's rules: Williams %R needs
    // a rising WR (here it keeps falling, so neutral, not buy) and Bull
    // Bear Power needs bull power positive (here negative, so neutral,
    // not sell). CCI is the one buy; Momentum and MACD the two sells.
    expect(withForming!.oscillators).toEqual({ buy: 1, sell: 2, neutral: 7 });
  });

  it("keeps a completed last bar — a bar stamped exactly one day ago counts", () => {
    // Boundary: last bar time + 24h === now is complete, so its
    // up-jumping close must move the votes (unlike the forming bar).
    const nowMs = Date.UTC(2026, 10, 30, 23, 8);
    const closes = Array.from({ length: 300 }, (_, i) => 1.3 - i * 0.001 - i * i * 0.000002);
    closes[closes.length - 1] = closes[closes.length - 1]! + 0.05;
    const timed = (cs: number[], lastTimeMs: number): DailyBarLike[] =>
      cs.map((close, i) => ({
        time: (lastTimeMs - (cs.length - 1 - i) * 86400_000) / 1000,
        open: close,
        high: close + 0.002,
        low: close - 0.002,
        close,
        volume: 1000,
      }));
    const full = timed(closes, nowMs - 86400_000);
    const sFull = technicalSummary(full, nowMs);
    const sTrunc = technicalSummary(full.slice(0, -1), nowMs);
    expect(sFull!.movingAverages.buy).toBeGreaterThan(sTrunc!.movingAverages.buy);
  });

  it("still returns a rating when the forming bar leaves exactly 35 complete bars, and null below that", () => {
    const nowMs = Date.UTC(2026, 10, 30, 23, 8);
    const timed = (n: number): DailyBarLike[] =>
      Array.from({ length: n }, (_, i) => ({
        time: (nowMs - 86400_000 - (n - 1 - i) * 86400_000) / 1000,
        open: 1.0,
        high: 1.002,
        low: 0.998,
        close: 1.0,
        volume: 1000,
      }));
    const forming: DailyBarLike = {
      time: (nowMs - 3600_000) / 1000,
      open: 1.0,
      high: 1.002,
      low: 0.998,
      close: 1.0,
      volume: 50,
    };
    expect(technicalSummary([...timed(35), forming], nowMs)).not.toBeNull();
    expect(technicalSummary([...timed(34), forming], nowMs)).toBeNull();
  });

  it("reads the live card's exact breakdown on the app's own FX:EURUSD bars — not the OANDA variant", () => {
    // Residual 1 Dec 2026: the live Preview card read oscillators
    // 1 buy · 4 sell · 6 neutral while the first offline re-run expected
    // 1 buy · 3 sell · 7 neutral. The re-run had fetched OANDA:EURUSD
    // bars; the card computes from the app's own symbol id FX:EURUSD,
    // whose daily OHLC differ slightly — and every live row (RSI 29.1,
    // CCI −105.6, ADX 42.4) matches the FX bars exactly. The only
    // differing vote is Awesome Oscillator, a knife-edge local-peak test
    // (see detailData.ts).
    // Re-pinned 1 Dec 2026 with TradingView's own script rules
    // (fix/sweep-correctness): the old pins — Stochastic %K 6.2,
    // Stochastic RSI Fast 32.6, Bull Bear Power sell — captured the
    // WRONG behaviour. The script smooths %K with SMA3, so the displayed
    // K values are the smoothed ones (14.7 and 39.7, verified by an
    // independent re-computation from the fixture bars); Bull Bear
    // Power votes sell only while bull power is positive (here
    // −0.004, so neutral); Williams %R votes buy only while rising
    // (here −93.8 and falling, so neutral). The three sells are
    // Awesome Oscillator, Momentum and MACD. The rating is
    // "Strong sell" — what TradingView shows.
    const fixture = fxDailyFixture as {
      source: string;
      bars: [number, number, number, number, number, number | null][];
    };
    const bars: DailyBarLike[] = fixture.bars.map(([time, open, high, low, close, volume]) => ({
      time,
      open,
      high,
      low,
      close,
      volume: volume ?? undefined,
    }));
    // Live re-check window: 1 Dec 04:51–04:55 IST = 30 Nov 23:21–23:25 UTC.
    const s = technicalSummary(bars, Date.parse("2026-11-30T23:23:00Z"));
    expect(s).not.toBeNull();
    expect(s!.rating).toBe("Strong sell");
    expect(s!.oscillators).toEqual({ buy: 0, sell: 3, neutral: 8 });
    expect(s!.movingAverages).toEqual({ buy: 0, sell: 15, neutral: 0 });
    const vote = (name: string) => s!.signals.find((x) => x.name === name)?.signal;
    expect(vote("Awesome Oscillator")).toBe("sell");
    expect(vote("Momentum (10)")).toBe("sell");
    expect(vote("MACD Level (12, 26)")).toBe("sell");
    expect(vote("Bull Bear Power")).toBe("neutral");
    expect(vote("Williams Percent Range (14)")).toBe("neutral");
    expect(s!.signals.find((x) => x.name === "RSI (14)")?.display).toBe("29.1");
    expect(s!.signals.find((x) => x.name === "Stochastic %K (14, 3, 3)")?.display).toBe("14.7");
    expect(s!.signals.find((x) => x.name === "Stochastic RSI Fast (3, 3, 14, 14)")?.display).toBe("39.7");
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
      "technicals",
      "community",
    ]);
    // Technicals is ON by default (Prtha's decision 1 Dec 2026, like real
    // TradingView) — it is computed from real daily bars, not relay-fed
    // as a summary, and shows as soon as the history loads.
    expect(DETAIL_SECTIONS.find((s) => s.id === "technicals")!.defaultOn).toBe(true);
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

  it("Technicals shows by default on a fresh profile", async () => {
    const view = render(<WatchlistHarness />);
    try {
      // On by default (Prtha's decision 1 Dec 2026, like real TradingView):
      // visible without any manual enabling. With no daily history in
      // this harness the section is honestly empty.
      expect(screen.getByText("Technicals")).toBeTruthy();
      expect(screen.getByText(/Technicals need daily history/)).toBeTruthy();
    } finally {
      view.unmount();
    }
  });

  it("Metrics turns a section on and shows it", async () => {
    const view = render(<WatchlistHarness />);
    try {
      // Technicals is on by default now — use News (Latest news), which
      // is still off by default, as the section Metrics turns on.
      expect(screen.queryByText("Latest news")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Metrics" }));
      fireEvent.click(screen.getByRole("button", { name: "News" }));
      expect(screen.getByText("Latest news")).toBeTruthy();
      // With no news feed in this harness the section is honestly empty.
      expect(screen.getByText(/Latest news is not available yet/)).toBeTruthy();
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
      // The header abbreviates the column to "Ext. Hours" (F1) with the
      // full name kept as a tooltip; the menu row still says it in full.
      const header = screen.getByText("Ext. Hours");
      expect(header).toBeTruthy();
      expect(header.getAttribute("title")).toBe("Extended Hours");
    } finally {
      view.unmount();
    }
  });
});
