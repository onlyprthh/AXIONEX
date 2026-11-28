import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceHealth } from "../components/WorkspaceHealth.tsx";
import { diagnostics } from "../market/diagnostics.ts";

/**
 * Part B (drawings reconstruction): the large market-closure banner row is
 * gone; closure information survives only in compact form — the
 * WorkspaceHealth chip (same `useMarketClosure` hook) in both hosted and
 * non-hosted modes, and the legend pill (see market-status-pill.test.tsx).
 *
 * Rendering the whole TradingPage here would drag in the terminal context,
 * Supabase sync and the chart; the removal itself is proven by the deleted
 * module (it can no longer be imported) and the chip is proven by rendering
 * the exact component TradingPage mounts in both modes, with the same props.
 */

const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
type ChipProps = {
  symbol?: string;
  provider?: string | null;
  category?: string;
  timestamp?: number;
  delayed?: boolean;
  replay?: boolean;
};
const chip = (props: ChipProps = {}) => (
  <QueryClientProvider client={client}>
    <WorkspaceHealth
      symbol="FX:EURUSD"
      provider="deriv"
      category="forex"
      timestamp={Date.now() - 120_000}
      replay={false}
      {...props}
    />
  </QueryClientProvider>
);

afterEach(() => {
  diagnostics.clearMarketClosed("deriv", "FX:EURUSD");
});

describe("market-closure banner removal", () => {
  it("the MarketClosedBanner module no longer exists", async () => {
    const path = "../pages/trading/MarketClosedBanner.tsx";
    await expect(import(/* @vite-ignore */ path)).rejects.toThrow();
  });

  it("shows the closed chip with the closure detail when Deriv reports a closure", () => {
    diagnostics.marketClosed("deriv", "FX:EURUSD", "Market closed — last traded bars");
    const { container } = render(chip());
    const el = container.querySelector(".nexus-quote-health");
    expect(el).not.toBeNull();
    expect(el!.getAttribute("data-health")).toBe("closed");
    expect(el!.textContent).toContain("Market closed");
    expect(el!.getAttribute("title")).toContain("Market closed — last traded bars");
  });

  it("shows a fresh quote as recent when there is no closure", () => {
    render(chip({ timestamp: Date.now() }));
    const el = screen.getByText("Recent quote");
    expect(el.getAttribute("data-health")).toBe("recent");
  });

  it("reads replay, not closed, during a replay", () => {
    diagnostics.marketClosed("deriv", "FX:EURUSD", "Market closed — last traded bars");
    render(chip({ replay: true }));
    const el = screen.getByText("Replay");
    expect(el.getAttribute("data-health")).toBe("replay");
  });
});
