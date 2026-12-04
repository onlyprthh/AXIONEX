import { useCallback, useEffect, useRef, useState } from "react";
import { safeStorage } from "../lib/safe-storage.ts";
import { isTimeframe, type Timeframe } from "../pages/trading/constants.ts";
import { readChartUrl, writeChartInterval } from "../routing.ts";
import { prefsScope, recordWritten } from "../services/revisions.ts";
import { canSyncToSupabase, supabasePrefs } from "../services/supabase.ts";
import { workspaceKey, workspaceScope } from "../services/workspace-scope.ts";

/**
 * The chart's timeframe, held at chart level — TradingView keeps the
 * CHART's timeframe across symbol switches; it is not a per-symbol
 * setting. (Before this, the timeframe was stored per symbol
 * (`tf_<symbol>`), so switching GBPUSD 4h → XAUUSD silently reset the
 * chart to 15m.)
 *
 * Persistence, in order:
 * - a global local key (`timeframe`, workspace-scoped) — the live value;
 * - the legacy per-symbol key (`tf_<symbol>`) — still written on every
 *   change, so an older session's restore and the prefetch path keep
 *   working, and still read as the fallback for the opening symbol;
 * - the current symbol's `chart_preferences` row — the debounced
 *   `supabasePrefs.save(symbol, { timeframe })` call is unchanged, so the
 *   timeframe still syncs across devices into that symbol's row.
 * The URL's `?interval=` is kept in step (replaceState, no history entry).
 */

/** The global (chart-level) timeframe key. */
const GLOBAL_TIMEFRAME_KEY = "timeframe";

/** Stored timeframe for a symbol, or the 15m default (legacy per-symbol restore). */
export function readStoredTimeframe(symbol: string): Timeframe {
  const saved = safeStorage.getItem(workspaceKey(`tf_${symbol}`));
  return isTimeframe(saved) ? saved : "15m";
}

function readGlobalTimeframe(): Timeframe | null {
  const saved = safeStorage.getItem(workspaceKey(GLOBAL_TIMEFRAME_KEY));
  return isTimeframe(saved) ? saved : null;
}

/**
 * Resolve the opening timeframe once: URL `?interval=`, else the stored
 * global timeframe, else the legacy per-symbol value for the opening
 * symbol, else 15m.
 */
export function resolveInitialTimeframe(openingSymbol: string): Timeframe {
  const url = readChartUrl();
  if (url.timeframe) return url.timeframe;
  return readGlobalTimeframe() ?? readStoredTimeframe(openingSymbol);
}

export function useChartTimeframe(selectedSymbol: string): {
  timeframe: Timeframe;
  setTimeframe: (tf: Timeframe) => void;
} {
  const [timeframe, setTimeframeState] = useState<Timeframe>(() =>
    resolveInitialTimeframe(selectedSymbol),
  );
  const touchedRef = useRef(false);
  const cloudRestoreDoneRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setTimeframe = useCallback(
    (tf: Timeframe) => {
      touchedRef.current = true;
      setTimeframeState(tf);
      const scope = workspaceScope();
      safeStorage.setItem(workspaceKey(GLOBAL_TIMEFRAME_KEY, scope), tf);
      safeStorage.setItem(workspaceKey(`tf_${selectedSymbol}`, scope), tf);
      writeChartInterval(tf);
      if (canSyncToSupabase()) {
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        const symbol = selectedSymbol;
        saveTimerRef.current = setTimeout(() => {
          if (workspaceScope() === scope) {
            void supabasePrefs.save(symbol, { timeframe: tf });
          }
        }, 800);
      }
    },
    [selectedSymbol],
  );

  // The per-symbol prefs lookup still runs on every symbol switch: it
  // records the server-acked baseline for that symbol's row (the merge
  // base for the next save), exactly as before. What changed is the
  // timeframe adoption: the cloud row's timeframe is applied only once,
  // for the opening symbol, before any user timeframe change — it is the
  // one restore source the local keys cannot see on a fresh browser.
  // Later switches must never re-apply a stored per-symbol timeframe.
  useEffect(() => {
    if (!canSyncToSupabase()) return;
    const isFirstRun = !cloudRestoreDoneRef.current;
    cloudRestoreDoneRef.current = true;
    const scope = workspaceScope();
    const key = workspaceKey(`tf_${selectedSymbol}`, scope);
    const before = safeStorage.getItem(key);
    let cancelled = false;
    void supabasePrefs.lookup(selectedSymbol).then((row) => {
      if (cancelled || workspaceScope() !== scope || safeStorage.getItem(key) !== before || !row) return;
      recordWritten(prefsScope(selectedSymbol), row.revision, row.prefs);
      if (row.deleted_at || !isFirstRun || touchedRef.current) return;
      const tf = typeof row.prefs?.timeframe === "string" ? row.prefs.timeframe : null;
      if (!tf || !isTimeframe(tf)) return;
      const local = readStoredTimeframe(selectedSymbol);
      if (tf === local) return;
      setTimeframeState(tf);
      safeStorage.setItem(workspaceKey(GLOBAL_TIMEFRAME_KEY, scope), tf);
      safeStorage.setItem(key, tf);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedSymbol]);

  return { timeframe, setTimeframe };
}
