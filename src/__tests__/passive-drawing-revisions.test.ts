import {describe,expect,it} from "vitest";
import {mergePassiveDrawings} from "../hooks/usePassiveDrawingSnapshot.ts";
import {drawingScope} from "../services/revisions.ts";
import type {DrawingLine} from "../pages/trading/constants.ts";

const symbol="FX:EURUSD";
const drawing=(price:number):DrawingLine=>({id:"d1",type:"horizontal",price} as DrawingLine);
const old=drawing(1),next=drawing(2);
const scope=drawingScope(symbol,"d1");
const written={[scope]:{revision:4,hash:JSON.stringify(old)}};
const remote=(revision=5,deleted_at:string|null=null)=>[{drawing_id:"d1",drawing:next,revision,deleted_at}];

describe("passive drawing revision reconciliation",()=>{
  it("updates an acknowledged drawing in another inactive pane",()=>{
    expect(mergePassiveDrawings(symbol,[old],remote(),written,{})).toEqual([next]);
  });
  it("does not resurrect pending deletes or overwrite a pending gesture",()=>{
    expect(mergePassiveDrawings(symbol,[],remote(),written,{[scope]:{revision:5,hash:'{"deleted":true}'}})).toEqual([]);
    expect(mergePassiveDrawings(symbol,[old],remote(),written,{[scope]:{revision:5,hash:JSON.stringify(old)}})).toEqual([old]);
  });
  it("ignores stale reads and preserves a genuinely dirty local drawing",()=>{
    expect(mergePassiveDrawings(symbol,[old],remote(3),written,{})).toEqual([old]);
    expect(mergePassiveDrawings(symbol,[drawing(3)],remote(),written,{})).toEqual([drawing(3)]);
  });
  it("removes a clean local drawing on a newer remote tombstone",()=>{
    expect(mergePassiveDrawings(symbol,[old],remote(5,"2026-11-30"),written,{})).toEqual([]);
  });
});
