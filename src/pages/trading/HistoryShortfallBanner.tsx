import { TriangleAlert } from "lucide-react";
import type { HistoryShortfall } from "../../adapter/types.ts";

/**
 * Says when the loaded window came back shorter than asked for, instead of
 * silently presenting the short window as the full depth.
 *
 * Custom intervals are built by merging finer bars: a 67m chart needs
 * (limit + 1) × 67 1m bars for a 5,000-bar window, but the feed answers at
 * most `baseLimit` base bars per request, so aggregation only yields a
 * fraction of it. The banner states how many bars were actually loaded vs
 * requested, and why — the per-request base-bar cap when it is known, else
 * how many base bars the feed returned.
 */
export function HistoryShortfallBanner({ shortfall }: { shortfall: HistoryShortfall | null }) {
  if (!shortfall) return null;
  const provider = shortfall.provider === "deriv" ? "Deriv" : shortfall.provider;
  const loaded = shortfall.loaded.toLocaleString();
  const requested = shortfall.requested.toLocaleString();
  const message =
    shortfall.baseLimit != null && shortfall.baseLoaded >= shortfall.baseLimit
      ? `Only ${loaded} of ${requested} requested ${shortfall.timeframe} bars loaded — ` +
        `NEXUS reached its ${provider} history-load budget of ${shortfall.baseLimit.toLocaleString()} ${shortfall.baseTimeframe} bars. ` +
        `Additional history requires further backfill.`
      : `Only ${loaded} of ${requested} requested ${shortfall.timeframe} bars loaded — ` +
        `received ${shortfall.baseLoaded.toLocaleString()} ${shortfall.baseTimeframe} source bars; further history or aggregation coverage is needed.`;
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-center gap-2 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-600 dark:text-amber-400"
    >
      <TriangleAlert className="h-3 w-3 shrink-0" />
      <span>{message}</span>
    </div>
  );
}
