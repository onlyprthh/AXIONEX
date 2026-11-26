import { describe, it, expect } from "vitest";
import { compareReturns } from "../lib/comparison.ts";
const bar=(time:number,close:number)=>({time,open:close,high:close,low:close,close});
describe("comparison returns",()=>{it("uses only exact overlapping timestamps and a common baseline",()=>{const rows=compareReturns([bar(1,10),bar(2,20),bar(3,22)],[bar(2,100),bar(3,120),bar(4,130)]);expect(rows.map(r=>r.time)).toEqual([2,3]);expect(rows[0]).toEqual({time:2,a:0,b:0});expect(rows[1]!.a).toBeCloseTo(10);expect(rows[1]!.b).toBeCloseTo(20);});});
