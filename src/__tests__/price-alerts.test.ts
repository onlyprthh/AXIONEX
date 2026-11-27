import {describe,it,expect} from "vitest";
import {crossesPrice,quoteIsFresh} from "../lib/price-alerts.ts";
const q=(bid:number,ask:number,source="a",timestamp=Date.now(),priceBasis=bid===ask?"indicative":"bid-ask")=>({bid,ask,source,timestamp,priceBasis});
describe("live price alerts",()=>{
 it("fires once at equality in the requested direction",()=>{expect(crossesPrice("above",10,q(9,9),q(10,10))).toBe(true);expect(crossesPrice("above",10,q(10,10),q(11,11))).toBe(false);expect(crossesPrice("below",10,q(11,11),q(10,10))).toBe(true);});
 it("uses ask for buy and bid for sell order-style alerts",()=>{expect(crossesPrice("buy-stop",10,q(9,9.5),q(9.7,10))).toBe(true);expect(crossesPrice("sell-limit",10,q(9.5,10),q(10,10.5))).toBe(true);expect(crossesPrice("buy-limit",10,q(10.5,11),q(9.5,10))).toBe(true);});
 it("rejects source and quote basis changes, supports indicative price notifications",()=>{expect(crossesPrice("cross",10,q(9,9,"a"),q(11,11,"b"))).toBe(false);expect(crossesPrice("buy-stop",10,q(9,9),q(11,11))).toBe(true);expect(crossesPrice("buy-stop",10,q(9,9),q(10,11))).toBe(false);});
 it("rejects stale or invalid quotes",()=>{expect(quoteIsFresh(q(9,10,"a",Date.now()-61000))).toBe(false);expect(quoteIsFresh(q(10,9))).toBe(false);});
});
