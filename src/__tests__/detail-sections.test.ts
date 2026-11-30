import { describe, expect, it } from "vitest";
import {
  DEFAULT_DETAIL_SECTIONS,
  DETAIL_SECTIONS,
  isDetailSectionOn,
  parseDetailSections,
} from "../pages/chart/detailSections.ts";

// TradingView's own "..." menu defaults, from the user's screenshot of
// real TradingView: Bid & Ask, Volume, Price ranges, Valuation history,
// Market breadth, Performance, Seasonals, Community checked; everything
// else unchecked.
describe("detail section toggles", () => {
  it("matches TradingView's defaults", () => {
    const checked = DETAIL_SECTIONS.filter((s) => s.defaultOn).map((s) => s.id);
    expect(checked).toEqual([
      "bidAsk",
      "volume",
      "priceRanges",
      "valuationHistory",
      "marketBreadth",
      "performance",
      "seasonals",
      "community",
    ]);
    const unchecked = DETAIL_SECTIONS.filter((s) => !s.defaultOn).map((s) => s.id);
    expect(unchecked).toEqual([
      "latestNews",
      "notes",
      "keyStats",
      "pricingModel",
      "earnings",
      "dividends",
      "financials",
      "technicals",
      "analysts",
      "bonds",
      "profile",
    ]);
    expect(DEFAULT_DETAIL_SECTIONS.bidAsk).toBe(true);
    expect(DEFAULT_DETAIL_SECTIONS.latestNews).toBe(false);
  });

  it("reads a stored override, falling back to the TV default", () => {
    expect(isDetailSectionOn(null, "bidAsk")).toBe(true);
    expect(isDetailSectionOn(null, "latestNews")).toBe(false);
    expect(isDetailSectionOn({ bidAsk: false }, "bidAsk")).toBe(false);
    expect(isDetailSectionOn({ latestNews: true }, "latestNews")).toBe(true);
  });

  it("parses only known sections with boolean values", () => {
    expect(parseDetailSections(null)).toBeNull();
    expect(parseDetailSections("not json")).toBeNull();
    expect(parseDetailSections({ bidAsk: false, nope: true, latestNews: "yes" })).toEqual({ bidAsk: false });
    expect(parseDetailSections(JSON.stringify({ performance: false }))).toEqual({ performance: false });
  });
});
