import { afterEach, describe, expect, it } from "vitest";
import { diagnostics } from "../market/diagnostics.ts";

/**
 * Part B (drawings reconstruction): the large market-closure banner row is
 * gone; closure information survives only in compact form — the legend
 * pill (see market-status-pill.test.tsx). The WorkspaceHealth chip that
 * used to carry it was a bare dot with no label at the chart's top-right
 * and is removed on the owner's order (bughunt #1, 6 Dec 2026).
 *
 * The removals themselves are proven by the deleted modules (they can no
 * longer be imported); the notice the pill reads still round-trips.
 */

afterEach(() => {
  diagnostics.clearMarketClosed("deriv", "FX:EURUSD");
});

describe("market-closure banner removal", () => {
  it("the MarketClosedBanner module no longer exists", async () => {
    const path = "../pages/trading/MarketClosedBanner.tsx";
    await expect(import(/* @vite-ignore */ path)).rejects.toThrow();
  });

  it("the WorkspaceHealth module no longer exists", async () => {
    const path = "../components/WorkspaceHealth.tsx";
    await expect(import(/* @vite-ignore */ path)).rejects.toThrow();
  });

  it("the closure notice the legend pill reads still round-trips", () => {
    diagnostics.marketClosed("deriv", "FX:EURUSD", "Market closed — last traded bars");
    expect(diagnostics.getMarketClosed("FX:EURUSD", "deriv")).toBe("Market closed — last traded bars");
    expect(diagnostics.getMarketClosed("FX:EURUSD", "bybit")).toBeNull();
  });
});
