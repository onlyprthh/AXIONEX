// @vitest-environment node
import { describe, it } from "vitest";
import { runAdapterConformance } from "@/adapter/conformance";
import { createBinanceMarketData } from "../../examples/binance-adapter/binance-adapter";

/**
 * Runs the conformance suite against the real Binance API.
 *
 * Opt-in (`OC_LIVE_TESTS=1 npm run test`) so CI stays hermetic and nobody's
 * pull request fails because an exchange was slow, rate-limited the runner, or
 * is unavailable in its region.
 *
 * Use the native Node WebSocket for network verification. Browser-local
 * storage and paper trading are covered by their own tests.
 */
if (import.meta.env?.OC_LIVE_TESTS === "1" || import.meta.env?.VITE_LIVE_TESTS === "1") {
  runAdapterConformance("binance (live)", () => ({ marketData: createBinanceMarketData({ symbols: ["BTCUSD"] }) }), {
    symbol: "BTCUSD",
    timeframe: "1m",
    tickTimeoutMs: 15_000,
    requireMarketEvents: true,
    allowTrading: false,
  });
} else {
  describe("adapter conformance: binance (live)", () => {
    it.skip("set OC_LIVE_TESTS=1 to run against the real API", () => {});
  });
}
