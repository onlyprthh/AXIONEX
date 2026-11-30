import { describe, expect, it } from "vitest";
import {
  detailExchangeLabel,
  isAggregateListingExchange,
  selectCanonicalListingExchange,
  type ListingSearchRow,
} from "../market/exchangeLabel.ts";

// Prtha, 30 Nov 2026 — corrected: the label is the exchange of the
// CONNECTION currently serving the symbol, resolved per symbol — NOT
// "forex → OANDA". TradingView mode shows TradingView's own listing
// exchange (NASDAQ for AAPL, BINANCE for BTCUSDT, OANDA for the FX
// bucket via TV's search); backup mode shows the backup provider's own
// record or venue name. Never a hardcoded per-pair rule, never an
// invented label.

// Search rows recorded live 30 Nov 2026 from the relay's /symbols
// (TradingView's own search, in TradingView's ranking order).
const EURUSD_ROWS: ListingSearchRow[] = [
  { id: "FX_IDC:EURUSD", symbol: "EURUSD", exchange: "ICE" },
  { id: "OANDA:EURUSD", symbol: "EURUSD", exchange: "OANDA" },
  { id: "FX:EURUSD", symbol: "EURUSD", exchange: "FXCM" },
  { id: "FOREXCOM:EURUSD", symbol: "EURUSD", exchange: "FOREXCOM" },
  { id: "PEPPERSTONE:EURUSD", symbol: "EURUSD", exchange: "Pepperstone" },
  { id: "TICKMILL:EURUSD", symbol: "EURUSD", exchange: "Tickmill" },
  { id: "OANDA:GBPUSD", symbol: "GBPUSD", exchange: "OANDA" },
];

// TV's ranking puts Vantage first for gold, not OANDA — recorded live,
// not assumed.
const XAUUSD_ROWS: ListingSearchRow[] = [
  { id: "FX_IDC:XAUUSD", symbol: "XAUUSD", exchange: "ICE" },
  { id: "VANTAGE:XAUUSD", symbol: "XAUUSD", exchange: "Vantage" },
  { id: "FOREXCOM:XAUUSD", symbol: "XAUUSD", exchange: "FOREXCOM" },
  { id: "CAPITALCOM:XAUUSD", symbol: "XAUUSD", exchange: "Capital.com" },
  { id: "OANDA:XAUUSD", symbol: "XAUUSD", exchange: "OANDA" },
  { id: "FX:XAUUSD", symbol: "XAUUSD", exchange: "FXCM" },
];

describe("isAggregateListingExchange", () => {
  it("treats the generic forex feeds as aggregates, real exchanges as not", () => {
    expect(isAggregateListingExchange("FX")).toBe(true);
    expect(isAggregateListingExchange("FX_IDC")).toBe(true);
    expect(isAggregateListingExchange("fx")).toBe(true);
    expect(isAggregateListingExchange("NASDAQ")).toBe(false);
    expect(isAggregateListingExchange("BINANCE")).toBe(false);
    expect(isAggregateListingExchange("")).toBe(false);
    expect(isAggregateListingExchange(null)).toBe(false);
    expect(isAggregateListingExchange(undefined)).toBe(false);
  });
});

describe("selectCanonicalListingExchange", () => {
  it("takes the first non-aggregate listing in TradingView's search order", () => {
    expect(selectCanonicalListingExchange(EURUSD_ROWS, "EURUSD")).toBe("OANDA");
    // Only rows for the requested ticker count, even when they come later.
    expect(selectCanonicalListingExchange(EURUSD_ROWS, "GBPUSD")).toBe("OANDA");
  });

  it("follows TV's ranking for gold — Vantage, not OANDA", () => {
    expect(selectCanonicalListingExchange(XAUUSD_ROWS, "XAUUSD")).toBe("Vantage");
  });

  it("returns empty when there is no non-aggregate listing — never an invented name", () => {
    expect(selectCanonicalListingExchange(EURUSD_ROWS, "EURGBP")).toBe("");
    expect(selectCanonicalListingExchange([], "EURUSD")).toBe("");
    expect(selectCanonicalListingExchange(null, "EURUSD")).toBe("");
    expect(selectCanonicalListingExchange(undefined, "EURUSD")).toBe("");
    expect(
      selectCanonicalListingExchange(
        [
          { id: "FX_IDC:EURUSD", symbol: "EURUSD", exchange: "ICE" },
          { id: "FX:EURUSD", symbol: "EURUSD", exchange: "FXCM" },
        ],
        "EURUSD",
      ),
    ).toBe("");
  });

  it("skips listings whose exchange is blank", () => {
    expect(
      selectCanonicalListingExchange(
        [
          { id: "OANDA:EURUSD", symbol: "EURUSD", exchange: "  " },
          { id: "FOREXCOM:EURUSD", symbol: "EURUSD", exchange: "FOREXCOM" },
        ],
        "EURUSD",
      ),
    ).toBe("FOREXCOM");
  });
});

describe("detailExchangeLabel — TradingView (relay) mode", () => {
  it("uses the listing exchange for every symbol, never the data-source exchange", () => {
    // The trap: the relay record for AAPL says exchange "Cboe One" (the
    // data source) while TradingView lists it under NASDAQ.
    expect(
      detailExchangeLabel("tvrelay", { listedExchange: "NASDAQ", recordExchange: "Cboe One" }),
    ).toBe("NASDAQ");
    expect(
      detailExchangeLabel("tvrelay", { listedExchange: "BINANCE", recordExchange: "Binance" }),
    ).toBe("BINANCE");
    expect(detailExchangeLabel("tvrelay", { listedExchange: "TVC", recordExchange: "TVC" })).toBe("TVC");
    expect(detailExchangeLabel("tvrelay", { listedExchange: "SP", recordExchange: "SP" })).toBe("SP");
  });

  it("uses the listing exchange while the provider is still unknown (relay is the default feed)", () => {
    expect(
      detailExchangeLabel(null, { listedExchange: "NASDAQ", recordExchange: "Cboe One" }),
    ).toBe("NASDAQ");
  });

  it("canonicalizes a generic-bucket symbol from TradingView's search", () => {
    expect(
      detailExchangeLabel("tvrelay", { listedExchange: "FX", recordExchange: "FXCM", canonicalExchange: "OANDA" }),
    ).toBe("OANDA");
    expect(
      detailExchangeLabel("tvrelay", { listedExchange: "FX", recordExchange: "FXCM", canonicalExchange: "Vantage" }),
    ).toBe("Vantage");
  });

  it("shows nothing for a bucket symbol until the search has resolved it", () => {
    expect(
      detailExchangeLabel("tvrelay", { listedExchange: "FX", recordExchange: "FXCM", canonicalExchange: "" }),
    ).toBe("");
    expect(
      detailExchangeLabel("tvrelay", { listedExchange: "FX", recordExchange: "FXCM" }),
    ).toBe("");
  });

  it("never falls back to the data-source exchange when the listing is missing", () => {
    // FXCM is the data source for FX:EURUSD, not what TradingView displays.
    expect(detailExchangeLabel("tvrelay", { listedExchange: null, recordExchange: "FXCM" })).toBe("");
    expect(detailExchangeLabel("tvrelay", { listedExchange: undefined, recordExchange: "Cboe One" })).toBe("");
    expect(detailExchangeLabel("tvrelay", {})).toBe("");
  });
});

describe("detailExchangeLabel — backup mode", () => {
  it("uses the backup provider's own listing exchange when the record has one", () => {
    expect(
      detailExchangeLabel("deriv", { listedExchange: "NASDAQ", recordExchange: "NASDAQ", providerDisplayName: "Deriv (backup)" }),
    ).toBe("NASDAQ");
  });

  it("uses the backup record's exchange when there is no listing exchange", () => {
    expect(
      detailExchangeLabel("deriv", { listedExchange: null, recordExchange: "FXCM", providerDisplayName: "Deriv (backup)" }),
    ).toBe("FXCM");
  });

  it("falls back to the serving venue itself — Deriv's records carry no exchange", () => {
    expect(
      detailExchangeLabel("deriv", { listedExchange: null, recordExchange: null, providerDisplayName: "Deriv (backup)" }),
    ).toBe("Deriv (backup)");
  });

  it("shows nothing when the backup provider has no exchange data at all", () => {
    expect(detailExchangeLabel("deriv", {})).toBe("");
    expect(detailExchangeLabel("deriv", { providerDisplayName: "  " })).toBe("");
  });
});
