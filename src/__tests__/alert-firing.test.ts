import {describe,it,expect,vi,afterEach} from "vitest";
import {claimAlertFiring,releaseAlertFiring,broadcastAlertFired,subscribeAlertFired} from "../lib/alert-firing.ts";

// Cross-tab firing coordination (Issue #19, G2): exactly one tab may fire
// a given crossing. The claim writes first, then verifies after one beat
// — a competing tab's later write wins the read-back.
describe("cross-tab alert firing claims",()=>{
 afterEach(()=>{window.localStorage.clear();vi.useRealTimers();});
 it("lets exactly one of two tabs claim the same crossing",async()=>{
  vi.useFakeTimers();
  const first=claimAlertFiring("alert-1","tab-a");
  vi.advanceTimersByTime(10);
  const second=claimAlertFiring("alert-1","tab-b");
  vi.advanceTimersByTime(60);
  await expect(first).resolves.toBe(false);
  await expect(second).resolves.toBe(true);
 });
 it("lets a lone tab claim and fire",async()=>{
  vi.useFakeTimers();
  const claim=claimAlertFiring("alert-2","tab-a");
  vi.advanceTimersByTime(60);
  await expect(claim).resolves.toBe(true);
  releaseAlertFiring("alert-2");
  expect(window.localStorage.getItem("nexus:alert-fire-claim:alert-2")).toBe(null);
 });
 it("lets a later tab claim over a stale claim from a dead tab",async()=>{
  vi.useFakeTimers();
  window.localStorage.setItem("nexus:alert-fire-claim:alert-3",JSON.stringify({tabId:"tab-a",at:Date.now()-31_000}));
  const retry=claimAlertFiring("alert-3","tab-b");
  vi.advanceTimersByTime(60);
  await expect(retry).resolves.toBe(true);
 });
 it("broadcasting a firing never throws when no channel exists",()=>{
  expect(()=>broadcastAlertFired({alertId:"alert-4",tabId:"tab-a",symbol:"EURUSD",detail:"Crosses above 1.5",at:new Date().toISOString()})).not.toThrow();
  expect(()=>subscribeAlertFired(()=>undefined)()).not.toThrow();
 });
});
