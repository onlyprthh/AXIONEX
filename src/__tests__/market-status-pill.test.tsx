import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChartLegendHeader } from "../pages/trading/ChartPanel.tsx";
import { MarketStatusPill } from "../pages/trading/MarketStatusPill.tsx";
import { DEFAULT_CHART_PREFS } from "../hooks/useChartPreferences.ts";
import { diagnostics } from "../market/diagnostics.ts";
import { createTestAdapter } from "./test-adapter.ts";
import { setAdapter } from "../adapter/registry.ts";

/**
 * Part B (drawings reconstruction): the legend pill's null-sessions fallback
 * must not claim "Live data" during a closure. Sessions come from TradingView
 * (`useSymbolSessions`), which is disabled in cloud mode, so `sessions` is
 * normally null there — the fallback is fed by the same `useMarketClosure`
 * the removed banner used.
 */

const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });

const legend = (props: { tick?: { bid: number; ask: number; timestamp: number } }) => (
  <QueryClientProvider client={client}>
    <ChartLegendHeader
      selectedSymbol="FX:EURUSD"
      timeframe="1d"
      legend={null}
      tick={props.tick}
      pipDigits={5}
      prefs={{ ...DEFAULT_CHART_PREFS, showMarketStatus: true, showSymbolTitle: true }}
      isReplaying={false}
      availableWidth={680}
      symbolCategory="forex"
      hasLegendRows={false}
      hasIndicatorRows={false}
    />
  </QueryClientProvider>
);

let restoreAdapter: (() => void) | undefined;
beforeEach(() => {
  const test = createTestAdapter();
  restoreAdapter = setAdapter({ ...test, name: "deriv",
    marketData: { ...test.marketData, getActiveProvider: () => "deriv" } });
  vi.useFakeTimers();
  // Open FX session: an explicit provider closure must win independently
  // of the weekend calendar and the runner's wall clock.
  vi.setSystemTime(new Date("2026-11-30T15:00:00Z"));
});
afterEach(() => {
  diagnostics.clearMarketClosed("deriv", "FX:EURUSD");
  diagnostics.clearMarketClosed("bybit", "FX:EURUSD");
  restoreAdapter?.();
  vi.useRealTimers();
});

describe("market status pill (null-sessions fallback)", () => {
  it("shows the grey closed pill, not the green Live dot, during a closure", () => {
    diagnostics.marketClosed("deriv", "FX:EURUSD", "Standard FX weekend hours (New York time)");
    const { container } = render(legend({ tick: { bid: 1.1, ask: 1.1, timestamp: Date.now() - 120_000 } }));
    const pill = screen.getByLabelText("Market closed");
    expect(pill).toBeVisible();
    expect(pill.getAttribute("title")).toContain("Standard FX weekend hours (New York time)");
    expect(container.querySelector('[title="Live data"]')).toBeNull();
  });

  it("keeps the green Live dot when there is no closure and the quote is fresh", () => {
    const { container } = render(legend({ tick: { bid: 1.1, ask: 1.1, timestamp: Date.now() } }));
    expect(container.querySelector('[title="Live data"]')).not.toBeNull();
    expect(screen.queryByLabelText("Market closed")).toBeNull();
  });

  it("does not advertise a stale quote or absent quote as live during open hours", () => {
    const { container, rerender } = render(legend({ tick: { bid: 1.1, ask: 1.1, timestamp: Date.now() - 120_000 } }));
    expect(screen.getByLabelText("Quote is stale")).toBeVisible();
    expect(container.querySelector('[title="Live data"]')).toBeNull();
    rerender(legend({}));
    expect(screen.getByLabelText("Waiting for quote")).toBeVisible();
    expect(container.querySelector('[title="Live data"]')).toBeNull();
  });

  it("does not attribute a different provider's closure to the active source", () => {
    diagnostics.marketClosed("bybit", "FX:EURUSD", "Other source closed");
    const { container } = render(legend({ tick: { bid: 1.1, ask: 1.1, timestamp: Date.now() } }));
    expect(container.querySelector('[title="Live data"]')).not.toBeNull();
    expect(screen.queryByLabelText("Market closed")).toBeNull();
  });

  it("shows the closed pill when the quote is stale and the calendar says closed", () => {
    // A Saturday in New York: the FX weekend rule fires even with no
    // provider notice, once the last quote is older than 60 s.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-28T17:00:00Z")); // Saturday 12:00 NY time
    const { container } = render(legend({ tick: { bid: 1.1, ask: 1.1, timestamp: Date.now() - 120_000 } }));
    expect(screen.getByLabelText("Market closed")).toBeVisible();
    expect(container.querySelector('[title="Live data"]')).toBeNull();
  });
});

describe("MarketStatusPill (sessions present)", () => {
  it("shows the closed ring and opens a card with the countdown to the next edge", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-28T17:00:00Z")); // Saturday 12:00 NY time
    render(
      <MarketStatusPill sessions={{ timezone: "America/New_York", session: "0930-1600" }} />,
    );
    const pill = screen.getByLabelText("Market closed");
    expect(pill).toBeVisible();
    fireEvent.click(pill);
    // The card carries the countdown to the next session edge (Monday open).
    expect(screen.getByText(/It'll open in/)).toBeVisible();
    expect(screen.getByText(/Exchange timezone:/)).toBeVisible();
  });
});
