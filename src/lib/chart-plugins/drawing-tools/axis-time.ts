/**
 * Time-axis label formatting, kept dependency-free so the drawing engine
 * can use it without an import cycle: `drawings-primitive` renders entries
 * through `renderers` → `measuretools` → `measure`, and `measure` needs
 * these labels — if they lived in `drawings-primitive`, `measure` would
 * import the file that (transitively) imports it. The mutable
 * `axisTimeOptions` object is the shared Scales-settings state; ChartPanel
 * pushes the saved preferences here so crosshair and drawing labels match.
 */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Time-axis label options, driven by the Scales settings tab (date format,
 * 12/24-hour clock, weekday on labels). Defaults reproduce the previous
 * labels exactly ("Mon 19 Oct '26 18:45"); ChartPanel pushes the saved
 * preferences here so the crosshair and drawing labels match.
 */
export const axisTimeOptions: {
  hour12: boolean;
  dateFormat: string;
  showDayOfWeek: boolean;
} = { hour12: false, dateFormat: "29 Sep '97", showDayOfWeek: true };

export function setAxisTimeOptions(next: Partial<typeof axisTimeOptions>): void {
  Object.assign(axisTimeOptions, next);
}

function formatTimeOfDay(d: Date): string {
  const hours = d.getUTCHours();
  const minutes = String(d.getUTCMinutes()).padStart(2, "0");
  if (!axisTimeOptions.hour12) return `${String(hours).padStart(2, "0")}:${minutes}`;
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12}:${minutes} ${hours < 12 ? "AM" : "PM"}`;
}

/** TradingView's time-axis label: "Mon 19 Oct '26 18:45" (date only for daily bars). */
export function formatAxisTime(sec: number, intraday: boolean, fullYear = false): string {
  const d = new Date(sec * 1000);
  const yearNum = d.getUTCFullYear();
  const year = fullYear || axisTimeOptions.dateFormat === "29 Sep 1997"
    ? String(yearNum)
    : `'${String(yearNum).slice(2)}`;
  const dayMonth = axisTimeOptions.dateFormat === "1997-09-29"
    ? `${yearNum}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`
    : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${year}`;
  const date = axisTimeOptions.showDayOfWeek ? `${WEEKDAYS[d.getUTCDay()]} ${dayMonth}` : dayMonth;
  if (!intraday) return date;
  return `${date} ${formatTimeOfDay(d)}`;
}
