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
  open: "text-[#056656] dark:text-[#42bda8] [--pill:#08998126] [--pill-hover:#0899814d] [--pill-active:#08998166] dark:[--pill:#22ab9433] dark:[--pill-hover:#22ab944d] dark:[--pill-active:#22ab9466]",
  pre: "text-[#ef6c00] dark:text-[#ff9100] [--pill:#ff980026] [--pill-hover:#ff98004d] [--pill-active:#ff980066] dark:[--pill:#ff980033]",
  post: "text-[#143eb2] dark:text-[#82b1ff] [--pill:#2962ff26] [--pill-hover:#2962ff4d] [--pill-active:#2962ff66] dark:[--pill:#448aff33] dark:[--pill-hover:#448aff4d] dark:[--pill-active:#448aff66]",
  overnight: "text-[#8e24aa] dark:text-[#ba68c8] [--pill:#9c27b026] [--pill-hover:#9c27b04d] [--pill-active:#9c27b066] dark:[--pill:#ea80fc33] dark:[--pill-hover:#ea80fc4d] dark:[--pill-active:#ea80fc66]",
  close: "text-[#464646] dark:text-[#b8b8b8] [--pill:#63636326] [--pill-hover:#6363634d] [--pill-active:#63636366] dark:[--pill:#b8b8b833] dark:[--pill-hover:#b8b8b84d] dark:[--pill-active:#b8b8b866]",
  holiday: "text-[#464646] dark:text-[#b8b8b8] [--pill:#63636326] [--pill-hover:#6363634d] [--pill-active:#63636366] dark:[--pill:#b8b8b833] dark:[--pill-hover:#b8b8b84d] dark:[--pill-active:#b8b8b866]",
};
