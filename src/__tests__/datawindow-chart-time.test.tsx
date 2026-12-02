import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectTreePage } from "../pages/chart/ObjectTreePage.tsx";
import type { CrosshairBar } from "../pages/trading/ChartPanel.tsx";
import { formatTimeAxisTick } from "../pages/trading/utils.ts";
import { localOffsetSec, setChartTimezone, toWallClockSec } from "../lib/chart-time.ts";
import { setAxisTimeOptions } from "../lib/chart-plugins/drawing-tools/drawings-primitive.ts";

/**
 * A-014: multi-day bars must render in the chart timezone, not UTC.
 * A-010's aggregation is correct — a 2D bar opens at the session open
 * (22:00 UTC standard time) — but the Data window and the time axis showed
 * the raw UTC date/time. Live TradingView with chart timezone Asia/Calcutta
 * shows that bar as "2 Dec, 3:30 AM" IST, and a 1W bar opening Sunday
 * 22:00 UTC as Monday 30 Nov. These tests pin the chart-zone rendering
 * (and that intraday rendering is byte-identical), in both gate zones:
 * every case sets an explicit chart timezone, so the assertions do not
 * depend on the runner's local zone.
 */

const utc = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo, d, h, mi, 0) / 1000;

function barAt(time: number): CrosshairBar {
  return { time, open: 1.301, high: 1.309, low: 1.3, close: 1.30152, volume: 258554, prevClose: 1.3005 };
}

function renderDataWindow(opts: { bar: CrosshairBar; intervalLabel: string; intraday: boolean; subDaily: boolean }) {
  const view = render(
    <ObjectTreePage
      symbol="FX:GBPUSD"
      intervalLabel={opts.intervalLabel}
      showVolume={false}
      indicators={[]}
      onRemoveIndicator={vi.fn()}
      drawings={[]}
      onUpdateDrawing={vi.fn()}
      onRemoveDrawing={vi.fn()}
      onSelectDrawing={vi.fn()}
      bar={opts.bar}
      intraday={opts.intraday}
      subDaily={opts.subDaily}
    />,
  );
  fireEvent.click(screen.getByText("Data window"));
  return view;
}

describe("toWallClockSec (A-014)", () => {
  beforeEach(() => {
    setChartTimezone("Asia/Kolkata");
  });
  afterEach(() => {
    setChartTimezone(null);
  });

  it("passes intraday chart seconds through untouched", () => {
    // A 15m bar's chart time is already shifted by the pane clock.
    const chartSec = utc(2026, 11, 1, 10, 0) + 19800;
    expect(toWallClockSec(chartSec, true)).toBe(chartSec);
  });

  it("shifts daily+ bars into the chart zone (Kolkata, no DST)", () => {
    // 2D bar opening Tue 1 Dec 2026 22:00 UTC → Wed 2 Dec 03:30 IST.
    expect(toWallClockSec(utc(2026, 11, 1, 22), false)).toBe(utc(2026, 11, 1, 22) + 19800);
    // 1W bar opening Sun 29 Nov 2026 22:00 UTC → Mon 30 Nov 03:30 IST.
    expect(toWallClockSec(utc(2026, 10, 29, 22), false)).toBe(utc(2026, 10, 29, 22) + 19800);
  });

  it("is DST-aware in zones that observe it", () => {
    setChartTimezone("America/New_York");
    // Winter: EST, UTC−5. Summer: EDT, UTC−4.
    expect(toWallClockSec(utc(2026, 0, 15, 12), false) - utc(2026, 0, 15, 12)).toBe(-5 * 3600);
    expect(toWallClockSec(utc(2026, 6, 15, 12), false) - utc(2026, 6, 15, 12)).toBe(-4 * 3600);
  });

  it("falls back to the viewer's local zone when no chart zone is set", () => {
    setChartTimezone(null);
    const sec = utc(2026, 11, 1, 22);
    expect(toWallClockSec(sec, false)).toBe(sec + localOffsetSec(sec));
  });
});

describe("Data window in the chart timezone (A-014)", () => {
  beforeEach(() => {
    // Prtha's prefs: Kolkata chart zone, 12-hour clock, no weekday.
    setChartTimezone("Asia/Kolkata");
    setAxisTimeOptions({ hour12: true, dateFormat: "29 Sep '97", showDayOfWeek: false });
  });
  afterEach(() => {
    setChartTimezone(null);
    setAxisTimeOptions({ hour12: false, dateFormat: "29 Sep '97", showDayOfWeek: true });
  });

  it("shows a 2D bar as 2 Dec, 3:30 AM (not 1 Dec, 10:00 PM UTC)", () => {
    const view = renderDataWindow({ bar: barAt(utc(2026, 11, 1, 22)), intervalLabel: "2D", intraday: true, subDaily: false });
    expect(screen.getByText("2 Dec '26")).toBeTruthy();
    expect(screen.getByText("3:30 AM")).toBeTruthy();
    expect(screen.queryByText("1 Dec '26")).toBeNull();
    expect(screen.queryByText("10:00 PM")).toBeNull();
    view.unmount();
  });

  it("shows a 1W bar as 30 Nov, date only (not 29 Nov Sunday UTC)", () => {
    const view = renderDataWindow({ bar: barAt(utc(2026, 10, 29, 22)), intervalLabel: "1W", intraday: false, subDaily: false });
    expect(screen.getByText("30 Nov '26")).toBeTruthy();
    expect(screen.queryByText("Time")).toBeNull();
    view.unmount();
  });

  it("shows a 1D bar as 2 Dec, date only", () => {
    const view = renderDataWindow({ bar: barAt(utc(2026, 11, 1, 22)), intervalLabel: "1D", intraday: false, subDaily: false });
    expect(screen.getByText("2 Dec '26")).toBeTruthy();
    expect(screen.queryByText("Time")).toBeNull();
    view.unmount();
  });

  it("names the chart-zone weekday when weekdays are shown", () => {
    setAxisTimeOptions({ hour12: true, dateFormat: "29 Sep '97", showDayOfWeek: true });
    const weekly = renderDataWindow({ bar: barAt(utc(2026, 10, 29, 22)), intervalLabel: "1W", intraday: false, subDaily: false });
    expect(screen.getByText("Mon 30 Nov '26")).toBeTruthy();
    weekly.unmount();
    const twoDay = renderDataWindow({ bar: barAt(utc(2026, 11, 1, 22)), intervalLabel: "2D", intraday: true, subDaily: false });
    expect(screen.getByText("Wed 2 Dec '26")).toBeTruthy();
    twoDay.unmount();
  });

  it("renders a 2D bar in another zone (New York) in that zone", () => {
    setChartTimezone("America/New_York");
    const view = renderDataWindow({ bar: barAt(utc(2026, 11, 1, 22)), intervalLabel: "2D", intraday: true, subDaily: false });
    // 22:00 UTC is 17:00 EST the same day in New York.
    expect(screen.getByText("1 Dec '26")).toBeTruthy();
    expect(screen.getByText("5:00 PM")).toBeTruthy();
    view.unmount();
  });

  it("leaves intraday bars byte-identical whatever the chart zone", () => {
    // 15m bar at 10:00 UTC, already shifted to chart time (15:30 IST).
    const chartTime = utc(2026, 11, 1, 10, 0) + 19800;
    const kolkata = renderDataWindow({ bar: barAt(chartTime), intervalLabel: "15", intraday: true, subDaily: true });
    expect(screen.getByText("1 Dec '26")).toBeTruthy();
    expect(screen.getByText("3:30 PM")).toBeTruthy();
    kolkata.unmount();
    // Same bar, different chart zone: the intraday reading must not move.
    setChartTimezone("America/New_York");
    const newYork = renderDataWindow({ bar: barAt(chartTime), intervalLabel: "15", intraday: true, subDaily: true });
    expect(screen.getByText("1 Dec '26")).toBeTruthy();
    expect(screen.getByText("3:30 PM")).toBeTruthy();
    newYork.unmount();
  });
});

describe("time-axis ticks in the chart timezone (A-014)", () => {
  beforeEach(() => {
    setChartTimezone("Asia/Kolkata");
  });
  afterEach(() => {
    setChartTimezone(null);
  });

  it("labels daily+ day ticks by their chart-zone date", () => {
    // Day-boundary tick (type 2) for the 2D bar opening 22:00 UTC 1 Dec.
    expect(formatTimeAxisTick(toWallClockSec(utc(2026, 11, 1, 22), false), 2, false, true)).toBe("2 Dec");
    // …and for the 1W bar opening 22:00 UTC Sun 29 Nov.
    expect(formatTimeAxisTick(toWallClockSec(utc(2026, 10, 29, 22), false), 2, false, true)).toBe("30 Nov");
  });

  it("labels a month-boundary tick by its chart-zone month", () => {
    // Bar opening 22:00 UTC 31 Oct is already 1 Nov in Kolkata.
    expect(formatTimeAxisTick(toWallClockSec(utc(2026, 9, 31, 22), false), 1, false, true)).toBe("Nov '26");
  });

  it("leaves intraday ticks byte-identical", () => {
    // Intraday ticks arrive already shifted; the formatter sees chart time.
    // A bar at 12:30 UTC is 18:00 in Kolkata — its chart time reads 18:00.
    const chartTime = utc(2026, 10, 21, 12, 30) + 19800;
    expect(formatTimeAxisTick(toWallClockSec(chartTime, true), 2, true, true)).toBe("21");
    expect(formatTimeAxisTick(toWallClockSec(chartTime, true), 3, true, true)).toBe("06:00 PM");
  });
});
