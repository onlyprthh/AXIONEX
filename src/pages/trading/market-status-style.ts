import type { MarketStatus } from "../../market/index.ts";

/**
 * TradingView market-status text and colours, shared by the legend pill
 * (`MarketStatusPill`) and the legend's null-sessions fallback pill
 * (`ChartLegendHeader`). Kept out of the component file so both can import
 * the maps without tripping the fast-refresh "only export components" rule.
 */

export const TITLE: Record<MarketStatus, string> = {
  open: "Market open",
  pre: "Pre-market",
  post: "Post-market",
  overnight: "Overnight via BOATS",
  close: "Market closed",
  holiday: "Holiday",
};

export const DESCRIPTION: Record<MarketStatus, string> = {
  open: "All's well — market is open.",
  pre: "Morning. Market is open for pre-market trading.",
  post: "Evening. Market is open for post-market trading.",
  overnight:
    "Hey there, night owl. Market is currently open for overnight trading. The data during this session is provided by the BOATS exchange.",
  close: "Time for a walk — this market is closed.",
  holiday: "Market is currently on holiday. Lucky them.",
};

// classNameMap / titleColorMap: the content colour, and the pill's overlay
// (light / normal on hover / bold when pressed), for light and dark themes.
export const TONE: Record<MarketStatus, string> = {
  open: "text-[var(--market-bull)] [--pill:var(--market-bull-surface)] [--pill-hover:var(--market-bull-hover)] [--pill-active:var(--market-bull-active)]",
  pre: "text-[var(--market-warn)] [--pill:var(--market-warn-surface)] [--pill-hover:var(--market-warn-hover)] [--pill-active:var(--market-warn-active)]",
  post: "text-[var(--market-warn)] [--pill:var(--market-warn-surface)] [--pill-hover:var(--market-warn-hover)] [--pill-active:var(--market-warn-active)]",
  overnight: "text-[var(--market-neutral)] [--pill:var(--market-neutral-surface)] [--pill-hover:var(--market-neutral-hover)] [--pill-active:var(--market-neutral-active)]",
  close: "text-[var(--market-neutral)] [--pill:var(--market-neutral-surface)] [--pill-hover:var(--market-neutral-hover)] [--pill-active:var(--market-neutral-active)]",
  holiday: "text-[var(--market-neutral)] [--pill:var(--market-neutral-surface)] [--pill-hover:var(--market-neutral-hover)] [--pill-active:var(--market-neutral-active)]",
};
