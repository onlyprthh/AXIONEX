import { describe, expect, it } from "vitest";
import { detailExchangeLabel } from "../market/exchangeLabel.ts";

// Prtha, 30 Nov 2026 — keep both labels, switched by the active source:
// TradingView (relay) mode shows OANDA for the forex pairs; Backup
// servers mode shows FXCM. Never one hardcoded label for both modes.
describe("detail exchange label follows the active source", () => {
  it("shows OANDA for forex pairs in TradingView (relay) mode", () => {
    expect(detailExchangeLabel("FX:EURUSD", "tvrelay", "FXCM")).toBe("OANDA");
    expect(detailExchangeLabel("FX:GBPUSD", "tvrelay", "FXCM")).toBe("OANDA");
    expect(detailExchangeLabel("FX:USDJPY", "tvrelay", "FXCM")).toBe("OANDA");
    expect(detailExchangeLabel("FX:XAUUSD", "tvrelay", "FXCM")).toBe("OANDA");
    expect(detailExchangeLabel("FX:AUDUSD", "tvrelay", "FXCM")).toBe("OANDA");
  });

  it("shows OANDA while the provider is still unknown (relay is the default feed)", () => {
    expect(detailExchangeLabel("FX:EURUSD", null, "FXCM")).toBe("OANDA");
  });

  it("shows FXCM for forex pairs when the backup feed is serving", () => {
    expect(detailExchangeLabel("FX:EURUSD", "deriv", "FXCM")).toBe("FXCM");
    expect(detailExchangeLabel("FX:GBPUSD", "deriv", "FXCM")).toBe("FXCM");
    expect(detailExchangeLabel("FX:XAUUSD", "deriv", "FXCM")).toBe("FXCM");
  });

  it("uses the resolved record's exchange for non-forex symbols in either mode", () => {
    expect(detailExchangeLabel("NASDAQ:AAPL", "tvrelay", "NASDAQ")).toBe("NASDAQ");
    expect(detailExchangeLabel("NASDAQ:AAPL", "deriv", "NASDAQ")).toBe("NASDAQ");
    expect(detailExchangeLabel("BINANCE:BTCUSDT", "tvrelay", "BINANCE")).toBe("BINANCE");
    expect(detailExchangeLabel("BINANCE:BTCUSDT", "deriv", "BINANCE")).toBe("BINANCE");
  });

  it("shows nothing when there is no honest exchange to show", () => {
    expect(detailExchangeLabel("NASDAQ:AAPL", "tvrelay", null)).toBe("");
    expect(detailExchangeLabel("NASDAQ:AAPL", "tvrelay", undefined)).toBe("");
  });
});
