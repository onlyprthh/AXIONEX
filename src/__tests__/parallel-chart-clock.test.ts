import {describe,it,expect} from "vitest";
import {createChartClock,registerChartClock,chartClockFor,setChartTimeShift,setChartTimezone} from "../lib/chart-time.ts";
describe("parallel pane clocks",()=>{
 it("daily and intraday pane coordinates are isolated from active chart settings",()=>{
  const a={},b={},stamp=Date.UTC(2026,0,1)/1000;
  registerChartClock(a,createChartClock(true,"Asia/Kolkata"));
  registerChartClock(b,createChartClock(false,"Asia/Kolkata"));
  setChartTimeShift(false);setChartTimezone("UTC");
  expect(chartClockFor(a).to(stamp)).toBe(stamp+19800);
  expect(chartClockFor(b).to(stamp)).toBe(stamp);
  expect(chartClockFor(a).from(stamp+19800)).toBe(stamp);
  setChartTimeShift(true);setChartTimezone(null);
 });
});