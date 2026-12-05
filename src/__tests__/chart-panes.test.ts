import {describe,it,expect} from "vitest";
import {PANE_LAYOUTS,normalizePaneSymbols,replacePaneSymbol,paneLayout,paneSpan,paneViewKey,panPanePrice,normalizePaneSync,effectivePaneValues,shouldRefitPaneHistory} from "../lib/chart-panes.ts";
describe("independent chart slots",()=>{
 it("keeps duplicates and changes only the requested slot",()=>{
  const slots=normalizePaneSymbols(["FX:EURUSD","FX:EURUSD","FX:USDJPY","FX:XAUUSD"],"FX:EURUSD");
  expect(replacePaneSymbol(slots,2,"FX:EURUSD")).toEqual(["FX:EURUSD","FX:EURUSD","FX:EURUSD","FX:XAUUSD"]);
  expect(slots[2]).toBe("FX:USDJPY");
  expect(paneViewKey(0,"FX:EURUSD","1h")).not.toBe(paneViewKey(1,"FX:EURUSD","1h"));
 });
 it("supports all layout counts and validates unknown preferences",()=>{
  expect(PANE_LAYOUTS.map(x=>x.count)).toEqual([1,2,2,3,3,4]);
  expect(paneLayout("bogus").id).toBe("four-grid");
  expect(paneSpan("three-grid",0)).toBe("col-span-2");
 });
});
it("vertical pan translates the entire price range without changing its span",()=>{
 expect(panPanePrice({min:100,max:120},40,.5)).toEqual({min:120,max:140});
 expect(panPanePrice({min:100,max:120},-10,.5)).toEqual({min:95,max:115});
});

it("pane sync is on by default unless explicitly disabled",()=>{
 expect(normalizePaneSync(undefined)).toEqual({symbol:true,interval:true});
 expect(normalizePaneSync({})).toEqual({symbol:true,interval:true});
 expect(normalizePaneSync({symbol:false})).toEqual({symbol:false,interval:true});
 expect(normalizePaneSync({symbol:false,interval:false})).toEqual({symbol:false,interval:false});
 expect(effectivePaneValues(["A","B","C","D"],1,"X",false,2)).toEqual(["A","X","C","D"]);
 expect(effectivePaneValues(["A","B","C","D"],1,"X",true,2)).toEqual(["X","X","C","D"]);
});

it("preserves historical panning and independently fitted price scales during a deep load",()=>{
 const fit={bars:400,min:1,max:2};
 expect(shouldRefitPaneHistory(false,false,5000,fit,fit)).toBe(false);
 expect(shouldRefitPaneHistory(true,false,5000,fit,{min:2,max:3})).toBe(false);
 expect(shouldRefitPaneHistory(true,true,5000,fit,fit)).toBe(false);
 expect(shouldRefitPaneHistory(true,false,5000,fit,fit)).toBe(true);
});
