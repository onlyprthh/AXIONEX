import { parseTimeframe } from "../../../market/timeframes.ts";
import type { DrawingLine } from "../../../pages/trading/constants.ts";

/** TradingView's Visibility-tab defaults: the interval counts a drawing shows on.
 * Verified live 28 Nov 2026 on the owner's trendline: Ticks off, Seconds off
 * (range 1–59, shown disabled), Minutes 1–59, Hours 1–24, Days 1–366,
 * Weeks 1–52, Months 1–12, Ranges on. */
export const VISIBILITY_DEFAULTS = {
  ticks: false,
  secondsOn: false,
  seconds: [1, 59] as [number, number],
  minutesOn: true,
  hoursOn: true,
  daysOn: true,
  weeksOn: true,
  monthsOn: true,
  minutes: [1, 59] as [number, number],
  hours: [1, 24] as [number, number],
  days: [1, 366] as [number, number],
  weeks: [1, 52] as [number, number],
  months: [1, 12] as [number, number],
  ranges: true,
};

/**
 * Whether a drawing shows on a timeframe: scoped-to-timeframe drawings
 * only on their created timeframe, plus the Visibility tab's per-interval
 * ranges (a 67m drawing hides on 1–59-minute charts, a 7D one shows on
 * day charts 1–366). No ranges stored means visible everywhere.
 * Seconds / ticks / ranges have no chart in this terminal, so those stored
 * rows never hide anything here.
 */
export function isDrawingVisibleOn(d: DrawingLine, timeframe: string): boolean {
  if (d.visibility === "tf" && d.createdTf !== timeframe) return false;
  const r = d.visibilityRanges;
  if (!r) return true;
  const p = parseTimeframe(timeframe);
  if (!p) return true;
  const enabled = p.unit === "m" ? r.minutesOn : p.unit === "h" ? r.hoursOn : p.unit === "d" ? r.daysOn : p.unit === "w" ? r.weeksOn : r.monthsOn;
  if (enabled === false) return false;
  const range =
    p.unit === "m"
      ? r.minutes
      : p.unit === "h"
        ? r.hours
        : p.unit === "d"
          ? r.days
          : p.unit === "w"
            ? r.weeks
            : r.months;
  if (!range) return true;
  return p.n >= range[0] && p.n <= range[1];
}
