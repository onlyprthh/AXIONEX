/**
 * The symbol-detail sections, with TradingView's own "..." menu defaults.
 *
 * TradingView's detail card has a "..." menu with a checkbox per section.
 * From the user's screenshot of real TradingView, CHECKED by default are:
 * Bid & Ask, Volume, Price ranges, Valuation history, Market breadth,
 * Performance, Seasonals, Technicals, Community. UNCHECKED by default are:
 * Latest news, Notes, Key stats, Pricing model, Earnings, Dividends,
 * Financials, Analysts, Bonds, Profile.
 *
 * Technicals was first read as unchecked from that screenshot — Prtha
 * corrected it 1 Dec 2026: Technicals is ON by default, like real
 * TradingView (TV's own details card shows the Technicals rating).
 *
 * The list order is TradingView's own menu order, from the user's video
 * of real TradingView (frame ~51s): Bid & Ask, Volume, Price ranges,
 * Latest news, Notes, Key stats, Valuation history, Pricing model,
 * Earnings, Dividends, Financials, Market breadth, Performance,
 * Seasonals, Technicals, Analysts, Bonds, Community, Profile. The panel
 * renders its sections in this same order.
 *
 * Only the sections the relay can actually feed carry data here (bid/ask,
 * volume, price ranges, performance, seasonals, technicals — the last
 * computed from real daily bars). The rest have no relay source — the
 * panel says so honestly instead of inventing numbers.
 */

export type DetailSectionId =
  | "bidAsk"
  | "volume"
  | "priceRanges"
  | "valuationHistory"
  | "marketBreadth"
  | "performance"
  | "seasonals"
  | "community"
  | "latestNews"
  | "notes"
  | "keyStats"
  | "pricingModel"
  | "earnings"
  | "dividends"
  | "financials"
  | "technicals"
  | "analysts"
  | "bonds"
  | "profile";

/** One section in the detail card's "..." menu, in TradingView's order. */
export interface DetailSectionDef {
  id: DetailSectionId;
  label: string;
  /** TradingView's default for this section (checked = shown). */
  defaultOn: boolean;
  /** The relay feeds this section with real data. */
  hasData: boolean;
}

export const DETAIL_SECTIONS: DetailSectionDef[] = [
  { id: "bidAsk", label: "Bid & Ask", defaultOn: true, hasData: true },
  { id: "volume", label: "Volume", defaultOn: true, hasData: true },
  { id: "priceRanges", label: "Price ranges", defaultOn: true, hasData: true },
  { id: "latestNews", label: "Latest news", defaultOn: false, hasData: false },
  { id: "notes", label: "Notes", defaultOn: false, hasData: false },
  { id: "keyStats", label: "Key stats", defaultOn: false, hasData: false },
  { id: "valuationHistory", label: "Valuation history", defaultOn: true, hasData: false },
  { id: "pricingModel", label: "Pricing model", defaultOn: false, hasData: false },
  { id: "earnings", label: "Earnings", defaultOn: false, hasData: false },
  { id: "dividends", label: "Dividends", defaultOn: false, hasData: false },
  { id: "financials", label: "Financials", defaultOn: false, hasData: false },
  { id: "marketBreadth", label: "Market breadth", defaultOn: true, hasData: false },
  { id: "performance", label: "Performance", defaultOn: true, hasData: true },
  { id: "seasonals", label: "Seasonals", defaultOn: true, hasData: true },
  { id: "technicals", label: "Technicals", defaultOn: true, hasData: true },
  { id: "analysts", label: "Analysts", defaultOn: false, hasData: false },
  { id: "bonds", label: "Bonds", defaultOn: false, hasData: false },
  { id: "community", label: "Community", defaultOn: true, hasData: false },
  { id: "profile", label: "Profile", defaultOn: false, hasData: false },
];

/** TradingView's defaults as a visibility map (missing keys read as the default). */
export const DEFAULT_DETAIL_SECTIONS: Record<DetailSectionId, boolean> = Object.fromEntries(
  DETAIL_SECTIONS.map((s) => [s.id, s.defaultOn]),
) as Record<DetailSectionId, boolean>;

/** A stored visibility map: only the user's overrides are kept. */
export type DetailSectionVisibility = Partial<Record<DetailSectionId, boolean>>;

/** Resolve one section's visibility from stored overrides (or the TV default). */
export function isDetailSectionOn(
  visibility: DetailSectionVisibility | null | undefined,
  id: DetailSectionId,
): boolean {
  const override = visibility?.[id];
  return override ?? DEFAULT_DETAIL_SECTIONS[id];
}

/** Parse a stored visibility map, ignoring unknown sections and non-boolean values. */
export function parseDetailSections(value: unknown): DetailSectionVisibility | null {
  if (value == null) return null;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const known = new Set(DETAIL_SECTIONS.map((s) => s.id));
  const out: DetailSectionVisibility = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (known.has(key as DetailSectionId) && typeof val === "boolean") {
      out[key as DetailSectionId] = val;
    }
  }
  return out;
}
