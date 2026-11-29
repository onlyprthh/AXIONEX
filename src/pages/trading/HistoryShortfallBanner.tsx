import { TriangleAlert } from "lucide-react";
import type { HistoryShortfall, HistoryStopReason } from "../../adapter/types.ts";

/**
 * Says when the loaded window came back shorter than asked for, instead of
 * silently presenting the short window as the full depth.
 *
 * A compact honest diagnostic, built only from the actual shortfall record
 * and actual engine state — nothing invented:
 * - requested vs loaded counts, provider and timeframe;
 * - coverage dates (oldest → newest loaded bar), never a fake coverage %;
 * - pages tried and the stop reason in plain words;
 * - whether a retry could load more;
 * - whether the engine is waiting (a history load in flight, a rate-limit
 *   cooldown, or idle).
 * Never a spinner, never an invented progress %, never a partial window
 * presented as complete. The row clears only when a genuinely complete
 * load for the same key arrives (the composite deletes the recorded
 * shortfall then), or when the key changes.
 *
 * Custom intervals are built by merging finer bars: a 67m chart needs
 * (limit + 1) × 67 1m bars for a 5,000-bar window, but the feed answers at
 * most `baseLimit` base bars per load, so aggregation only yields a
 * fraction of it.
 */

const STOP_WORDS: Record<HistoryStopReason, string> = {
  completed: "load completed",
  "ended-empty-page": "Deriv returned no older bars",
  "ended-error": "stopped: Deriv error",
  "ended-deadline": "stopped: history deadline reached",
  "ended-rate-limit": "stopped: Deriv rate-limited",
  "ended-malformed-page": "stopped: Deriv returned a malformed history page",
  "ended-budget": "stopped: history-load budget reached",
  unknown: "cause under investigation",
};

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export interface HistoryEngineState {
  /** A history load for this key is in flight right now. */
  inFlight?: boolean;
  /** Milliseconds until a cooling-down provider may be tried again, 0 / null when not cooling. */
  cooldownMs?: number | null;
}

/** Explicit developer opt-in; no claim of additional history coverage. */
function diagnosticsEnabled(): boolean {
  try { return typeof window !== "undefined" && window.localStorage.getItem("axionex_internal_debug") === "1"; }
  catch { return false; }
}
export function HistoryShortfallBanner({ shortfall, engineState, debug = diagnosticsEnabled() }: {
  shortfall: HistoryShortfall | null;
  engineState?: HistoryEngineState;
  debug?: boolean;
}) {
  if (!shortfall) return null;
  const provider = shortfall.provider === "deriv" ? "Deriv" : shortfall.provider;
  const loaded = shortfall.loaded.toLocaleString();
  const requested = shortfall.requested.toLocaleString();
  const head =
    shortfall.baseLimit != null && shortfall.baseLoaded >= shortfall.baseLimit
      ? `Only ${loaded} of ${requested} requested ${shortfall.timeframe} bars loaded — ` +
        `AXIONEX reached its ${provider} history-load budget of ${shortfall.baseLimit.toLocaleString()} ${shortfall.baseTimeframe} bars. ` +
        `Additional history requires further backfill.`
      : `Only ${loaded} of ${requested} requested ${shortfall.timeframe} bars loaded — ` +
        `the feed returned only ${shortfall.baseLoaded.toLocaleString()} ${shortfall.baseTimeframe} bars for this interval.`;

  const parts: string[] = [head];
  if (shortfall.oldestLoaded != null && shortfall.newestLoaded != null) {
    parts.push(`Coverage ${formatDate(shortfall.oldestLoaded)} → ${formatDate(shortfall.newestLoaded)}`);
  }
  const stop = STOP_WORDS[shortfall.stopReason] ?? STOP_WORDS.unknown;
  const stopDetail =
    shortfall.stopReason === "ended-error" && shortfall.errorMessage
      ? `${stop} — ${shortfall.errorMessage}`
      : shortfall.stopReason === "ended-deadline" && shortfall.budgetMs != null
        ? `${stop} (${Math.round(shortfall.budgetMs / 1000)}s budget)`
        : stop;
  parts.push(shortfall.pagesTried != null ? `${stopDetail} · ${shortfall.pagesTried} page${shortfall.pagesTried === 1 ? "" : "s"} tried` : stopDetail);
  if (shortfall.retryPossible === false) {
    parts.push("further history is not available from Deriv for this instrument");
  } else if (shortfall.retryPossible === true) {
    parts.push(shortfall.stopReason === "ended-rate-limit" ? "retry after the cooldown" : "retrying may load more");
  }
  if (engineState) {
    if (engineState.inFlight) {
      parts.push("history load in progress");
    } else if (engineState.cooldownMs != null && engineState.cooldownMs > 0) {
      parts.push(`Deriv cooling down — retry in ${Math.ceil(engineState.cooldownMs / 1000)}s`);
    } else {
      parts.push("idle — no history request in flight");
    }
  }

  return (
    <div
      data-axionex-diagnostic="history-shortfall"
      hidden={!debug}
      style={debug ? undefined : {display:"none"}}
      role={debug ? "status" : undefined}
      aria-live={debug ? "polite" : undefined}
      className="flex items-center justify-center gap-2 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-600 dark:text-amber-400"
    >
      <TriangleAlert className="h-3 w-3 shrink-0" />
      <span>{parts.join(" · ")}</span>
    </div>
  );
}
