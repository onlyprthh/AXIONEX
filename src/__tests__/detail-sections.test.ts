import { describe, expect, it } from "vitest";
import {
  DEFAULT_DETAIL_SECTIONS,
  DETAIL_SECTIONS,
  isDetailSectionOn,
  parseDetailSections,
} from "../pages/chart/detailSections.ts";

// TradingView's own "..." menu defaults, from the user's screenshot of
// real TradingView: Bid & Ask, Volume, Price ranges, Valuation history,
// Market breadth, Performance, Seasonals, Technicals, Community checked;
// everything else unchecked. (Technicals was first read as unchecked —
// Prtha corrected it 1 Dec 2026: on by default, like real TradingView.)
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
      "technicals",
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
      "analysts",
      "bonds",
      "profile",
    ]);
    expect(DEFAULT_DETAIL_SECTIONS.bidAsk).toBe(true);
    expect(DEFAULT_DETAIL_SECTIONS.latestNews).toBe(false);
    expect(DEFAULT_DETAIL_SECTIONS.technicals).toBe(true);
  });

  it("reads a stored override, falling back to the TV default", () => {
    expect(isDetailSectionOn(null, "bidAsk")).toBe(true);
    expect(isDetailSectionOn(null, "latestNews")).toBe(false);
    expect(isDetailSectionOn({ bidAsk: false }, "bidAsk")).toBe(false);
    expect(isDetailSectionOn({ latestNews: true }, "latestNews")).toBe(true);
    // Technicals is on by default — but a stored override still wins:
    // a profile that saved technicals: false keeps it off until the user
    // turns it on once (the code default never rewrites saved data).
    expect(isDetailSectionOn(null, "technicals")).toBe(true);
    expect(isDetailSectionOn({}, "technicals")).toBe(true);
    expect(isDetailSectionOn({ technicals: false }, "technicals")).toBe(false);
    expect(isDetailSectionOn({ technicals: true }, "technicals")).toBe(true);
  });

  it("parses only known sections with boolean values", () => {
    expect(parseDetailSections(null)).toBeNull();
    expect(parseDetailSections("not json")).toBeNull();
    expect(parseDetailSections({ bidAsk: false, nope: true, latestNews: "yes" })).toEqual({ bidAsk: false });
    expect(parseDetailSections(JSON.stringify({ performance: false }))).toEqual({ performance: false });
  });
});
