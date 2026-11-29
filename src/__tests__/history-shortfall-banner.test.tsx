import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HistoryShortfallBanner } from "../pages/trading/HistoryShortfallBanner.tsx";
import type { HistoryShortfall } from "../adapter/types.ts";

const DAY = 86400;
const NEWEST = 1760000000;

const base: HistoryShortfall = {
  provider: "deriv",
  timeframe: "1d",
  requested: 2000,
  loaded: 260,
  baseTimeframe: "1d",
  baseRequested: 2000,
  baseLoaded: 260,
  baseLimit: 32000,
  stopReason: "ended-empty-page",
  oldestLoaded: (NEWEST - 259 * DAY) * 1000,
  newestLoaded: NEWEST * 1000,
  pagesTried: 5,
  retryPossible: false,
};

const date = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

describe("HistoryShortfallBanner (compact honest diagnostic)", () => {
  it("shows counts, provider, coverage dates, pages tried, stop reason and recovery", () => {
    const { container } = render(
      <HistoryShortfallBanner debug shortfall={base} engineState={{ inFlight: false, cooldownMs: 0 }} />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("Only 260 of 2,000 requested 1d bars loaded");
    expect(text).toContain("Deriv");
    expect(text).toContain(`Coverage ${date(base.oldestLoaded!)} → ${date(base.newestLoaded!)}`);
    expect(text).toContain("Deriv returned no older bars");
    expect(text).toContain("5 pages tried");
    expect(text).toContain("further history is not available from Deriv for this instrument");
    expect(text).toContain("idle — no history request in flight");
    // Never a spinner, never an invented progress %.
    expect(text).not.toContain("%");
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByRole("status")).toBeVisible();
  });

  it("says the deadline and that retrying may load more when the walk stopped early", () => {
    const { container } = render(
      <HistoryShortfallBanner debug
        shortfall={{ ...base, stopReason: "ended-deadline", budgetMs: 23_000, retryPossible: true }}
        engineState={{ inFlight: true }}
      />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("stopped: history deadline reached (23s budget)");
    expect(text).toContain("retrying may load more");
    expect(text).toContain("history load in progress");
  });

  it("names the rate-limit cooldown honestly instead of spinning", () => {
    const { container } = render(
      <HistoryShortfallBanner debug
        shortfall={{ ...base, stopReason: "ended-rate-limit", retryPossible: true }}
        engineState={{ inFlight: false, cooldownMs: 45_000 }}
      />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("stopped: Deriv rate-limited");
    expect(text).toContain("retry after the cooldown");
    expect(text).toContain("Deriv cooling down — retry in 45s");
  });

  it("says 'cause under investigation' only when the reason genuinely is unknown", () => {
    const { container } = render(
      <HistoryShortfallBanner debug
        shortfall={{ ...base, stopReason: "unknown", retryPossible: undefined, pagesTried: undefined }}
      />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("cause under investigation");
    expect(text).not.toContain("retrying may load more");
    expect(text).not.toContain("further history is not available");
  });

  it("keeps main's budget wording when the per-load budget is hit", () => {
    const { container } = render(
      <HistoryShortfallBanner debug
        shortfall={{
          ...base,
          loaded: 478,
          baseLoaded: 32_000,
          stopReason: "ended-budget",
          retryPossible: true,
        }}
      />,
    );
    expect(container.textContent).toContain(
      "AXIONEX reached its Deriv history-load budget of 32,000 1d bars. Additional history requires further backfill.",
    );
  });

  it("renders nothing when there is no shortfall", () => {
    const { container } = render(<HistoryShortfallBanner debug shortfall={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

it("keeps the actual shortfall available to diagnostics without consuming chart space", () => {
  const {container} = render(<HistoryShortfallBanner shortfall={base} debug={false}/>);
  const diagnostic = container.querySelector('[data-axionex-diagnostic="history-shortfall"]');
  expect(diagnostic).not.toBeVisible();
  expect(diagnostic).toHaveTextContent("Only 260 of 2,000 requested 1d bars loaded");
  expect(screen.queryByRole("status")).toBeNull();
});
