import {describe,it,expect} from "vitest";
import {volumeProfile} from "../lib/chart-plugins/drawing-tools/measuretools.ts";
describe("volume profile real-data calculation",()=>{
 it("conserves volume with partial price-bin overlaps",()=>{
 const p=volumeProfile([{low:1,high:5,open:1,close:5,volume:100},{low:2,high:4,open:4,close:2,volume:30}],4)!;
 expect(p.up.reduce((a,b)=>a+b,0)).toBeCloseTo(100);
 expect(p.down.reduce((a,b)=>a+b,0)).toBeCloseTo(30);
 expect(p.coveredBars).toBe(2);
 });
 it("reports incomplete coverage and rejects missing or invalid values",()=>{
 const b={low:1,high:2,open:1,close:2};
 expect(volumeProfile([b])).toBeNull();
 const p=volumeProfile([{...b,volume:4},b,{...b,volume:NaN},{...b,volume:-2}])!;
 expect(p.coveredBars).toBe(1);expect(p.rangeBars).toBe(4);
 expect(p.up.reduce((a,b)=>a+b,0)).toBeCloseTo(4);
 });
 it("keeps flat-price volume and bounds malformed settings",()=>{
 const b={low:1.12345,high:1.12345,open:1.12345,close:1.12345,volume:7};
 const p=volumeProfile([b],Infinity,NaN,.00001)!;
 expect(p.pocPrice).toBeCloseTo(b.close,7);expect(p.down[0]).toBe(7);
 expect(volumeProfile([{...b,high:2,close:2}],1000000)!.up.length).toBe(500);
 });
});
