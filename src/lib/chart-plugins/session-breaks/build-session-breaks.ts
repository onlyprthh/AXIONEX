import type { ISeriesPrimitive, Time } from "lightweight-charts";
import { timeframeSeconds, type Timeframe } from "../../../market/timeframes.ts";
import { SessionBreaks } from "./session-breaks.ts";
import { ruleForSessionSpec } from "../../session-calendar.ts";

export interface PluginBuildCtx {
  isDark: boolean;
  timeframe: Timeframe;
  symbolCategory?: string;
  /** TradingView session string for the symbol (relay /symbol `session`); the rule derives from this, not the category. */
  symbolSession?: string | null;
  /** IANA timezone of `symbolSession`. */
  symbolSessionTimezone?: string | null;
  // Settings → Session breaks: the daily/weekly toggles and line styles.
  // Empty colour = the theme default.
  sessionBreaksDaily?: boolean;
  sessionBreaksWeekly?: boolean;
  sessionBreaksFuture?: boolean;
  sessionBreaksOpacity?: string;
  sessionBreaksColor?: string;
  sessionBreaksLineWidth?: string;
  sessionBreaksLineStyle?: string;
  sessionBreaksWeeklyColor?: string;
  sessionBreaksWeeklyLineWidth?: string;
  sessionBreaksWeeklyLineStyle?: string;
}

// Session breaks are intraday-only — on daily+ charts every bar is already a
// full session. The rule comes from the instrument's own session spec
// (session-calendar.ts): the relay's /symbol session string + timezone
// (FX "1700-1700" New York, XAUUSD "1800-1700" New York, crypto "24x7");
// the category is ONLY the fallback for providers with no spec (Deriv,
// Biquote), because a missing category silently fell back to UTC midnight
// on live FX charts (2 Dec 2026).
export function buildSessionBreaks(ctx: PluginBuildCtx): ISeriesPrimitive<Time> | null {
  const intervalMs = timeframeSeconds(ctx.timeframe) * 1000 || 60_000;
  if (intervalMs >= 86_400_000) return null;
  const showDaily = ctx.sessionBreaksDaily ?? true;
  const showWeekly = ctx.sessionBreaksWeekly ?? false;
  // Both separators off (Settings, or the legend eye) — no primitive at
  // all, so the indicator is fully hidden rather than an empty overlay.
  if (!showDaily && !showWeekly) return null;
  // Fallback matches DEFAULT_CHART_PREFS: TradingView renders session-break
  // lines SOLID (decisive live-TV check, 2 Dec 2026). A stored style, when
  // present, always wins — this only fills an absent value.
  const dailyStyle = ctx.sessionBreaksLineStyle ?? "solid";
  const weeklyStyle = ctx.sessionBreaksWeeklyLineStyle ?? "solid";
  const opacity = Math.max(0, Math.min(100, Number(ctx.sessionBreaksOpacity) || 50)) / 100;
  return new SessionBreaks({
    color:
      ctx.sessionBreaksColor ||
      (ctx.isDark ? "rgba(130, 150, 190, 0.5)" : "rgba(90, 110, 150, 0.45)"),
    weeklyColor:
      ctx.sessionBreaksWeeklyColor ||
      (ctx.isDark ? "rgba(130, 150, 190, 0.85)" : "rgba(90, 110, 150, 0.8)"),
    width: Math.max(1, Math.min(4, Number(ctx.sessionBreaksLineWidth) || 1)),
    weeklyWidth: Math.max(1, Math.min(4, Number(ctx.sessionBreaksWeeklyLineWidth) || 1)),
    dash: dailyStyle === "solid" ? [] : dailyStyle === "dotted" ? [1, 4] : [5, 5],
    weeklyDash: weeklyStyle === "solid" ? [] : weeklyStyle === "dotted" ? [1, 4] : [5, 5],
    opacity,
    showDaily,
    showWeekly,
    showFuture: ctx.sessionBreaksFuture ?? true,
    showLabels: true,
    labelColor: ctx.isDark ? "rgba(148, 163, 184, 0.95)" : "rgba(100, 116, 139, 0.95)",
    rule: ruleForSessionSpec(
      { session: ctx.symbolSession ?? undefined, timezone: ctx.symbolSessionTimezone ?? undefined },
      ctx.symbolCategory,
    ),
    intervalSec: Math.max(1, Math.round(intervalMs / 1000)),
  });
}
