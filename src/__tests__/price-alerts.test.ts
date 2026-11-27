import {describe,it,expect} from "vitest";
import {crossesPrice,quoteIsFresh,alreadyPastLevel,quoteSeriesChanged,findDuplicateAlert} from "../lib/price-alerts.ts";
import type { AlertRow } from "../services/persistence.ts";
const q=(bid:number,ask:number,source="a",timestamp=Date.now(),priceBasis=bid===ask?"indicative":"bid-ask")=>({bid,ask,source,timestamp,priceBasis});
const alertRow=(symbol:string,kind:string,price:number,enabled:boolean)=>({symbol,condition:{kind,price},enabled} as unknown as AlertRow);
describe("live price alerts",()=>{
 it("fires once at equality in the requested direction",()=>{expect(crossesPrice("above",10,q(9,9),q(10,10))).toBe(true);expect(crossesPrice("above",10,q(10,10),q(11,11))).toBe(false);expect(crossesPrice("below",10,q(11,11),q(10,10))).toBe(true);});
 it("uses ask for buy and bid for sell order-style alerts",()=>{expect(crossesPrice("buy-stop",10,q(9,9.5),q(9.7,10))).toBe(true);expect(crossesPrice("sell-limit",10,q(9.5,10),q(10,10.5))).toBe(true);expect(crossesPrice("buy-limit",10,q(10.5,11),q(9.5,10))).toBe(true);});
 // G7: crossesPrice STILL rejects a cross-feed comparison — comparing
 // prices across feeds as if they were one series can false-fire. The
 // fix lives in the hook, not here: on a source/basis change it keeps
 // the old baseline for one more tick (a flap back to the old feed can
 // still be judged) and otherwise re-arms on the new feed, so the
 // crossing is deferred to a re-arm check instead of silently dropped.
 it("rejects source and quote basis changes, supports indicative price notifications",()=>{expect(crossesPrice("cross",10,q(9,9,"a"),q(11,11,"b"))).toBe(false);expect(crossesPrice("buy-stop",10,q(9,9),q(11,11))).toBe(true);expect(crossesPrice("buy-stop",10,q(9,9),q(10,11))).toBe(false);});
 it("rejects stale or invalid quotes",()=>{expect(quoteIsFresh(q(9,10,"a",Date.now()-61000))).toBe(false);expect(quoteIsFresh(q(10,9))).toBe(false);});
 it("detects a source, basis or timestamp break between two quotes (G7)",()=>{
   expect(quoteSeriesChanged(q(9,9,"a"),q(11,11,"b"))).toBe(true);
   expect(quoteSeriesChanged(q(9,9,"a",Date.now(),"indicative"),q(11,11,"a",Date.now(),"bid-ask"))).toBe(true);
   expect(quoteSeriesChanged(q(9,9,"a",Date.now()),q(11,11,"a",Date.now()-5000))).toBe(true);
   expect(quoteSeriesChanged(q(9,9,"a"),q(11,11,"a"))).toBe(false);
 });
 it("reports an armed directional alert whose level is already past (G6)",()=>{
   expect(alreadyPastLevel("above",10,q(11,11))).toBe(true);
   expect(alreadyPastLevel("above",10,q(9,9))).toBe(false);
   expect(alreadyPastLevel("below",10,q(9,9))).toBe(true);
   expect(alreadyPastLevel("below",10,q(11,11))).toBe(false);
   expect(alreadyPastLevel("buy-limit",10,q(9,10))).toBe(true); // ask 10 <= 10
   expect(alreadyPastLevel("sell-limit",10,q(10,11))).toBe(true); // bid 10 >= 10
   // A "cross" alert fires on any crossing — being on one side of the
   // level is its normal armed state, not an already-crossed trap.
   expect(alreadyPastLevel("cross",10,q(11,11))).toBe(false);
   expect(alreadyPastLevel("cross",10,q(9,9))).toBe(false);
 });
 it("finds an identical enabled alert before creating a duplicate (G8)",()=>{
   const rows=[alertRow("EURUSD","above",1.5,true),alertRow("EURUSD","below",1.4,false)];
   expect(findDuplicateAlert(rows,"EURUSD","above",1.5)).toBe(rows[0]);
   expect(findDuplicateAlert(rows,"EURUSD","below",1.4)).toBe(null); // triggered, not armed
   expect(findDuplicateAlert(rows,"EURUSD","above",1.6)).toBe(null);
   expect(findDuplicateAlert(rows,"GBPUSD","above",1.5)).toBe(null);
   expect(findDuplicateAlert([],"EURUSD","above",1.5)).toBe(null);
 });
});

 it("treats 1.50 and 1.5 as the same level and never matches a NaN price", () => {
   const rows = [alertRow("EURUSD", "above", 1.5, true)];
   expect(findDuplicateAlert(rows, "EURUSD", "above", 1.5)).toBe(rows[0]);
   expect(findDuplicateAlert(rows, "EURUSD", "above", NaN)).toBe(null);
 });
