import { render,screen,fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe,expect,it,vi } from "vitest";
import { SymbolSearchDialog } from "../pages/chart/SymbolSearchDialog.tsx";
vi.mock("../market/index.ts",async(importOriginal)=>{
 const actual=await importOriginal<typeof import("../market/index.ts")>();
 const groups=["USDJPY","EURUSD"].map(key=>({key,name:key+" market",category:"FOREX",sources:[{source:"deriv",short:"DER",id:"DERIV:frx"+key,ticker:"frx"+key}]}));
 return {...actual,getConfiguredProviders:()=>["deriv"],useInstrumentSearch:(query:string)=>({groups:groups.filter(g=>g.key.includes(query.toUpperCase())),total:groups.length,loading:false,errors:[]})};
});
describe("watchlist multi-add dialog",()=>{
 it("stays open and selects the previous query after each addition",async()=>{
  const original=Object.getOwnPropertyDescriptor(HTMLElement.prototype,"scrollIntoView");
  Object.defineProperty(HTMLElement.prototype,"scrollIntoView",{configurable:true,value:vi.fn()});
  const onPick=vi.fn(),onClose=vi.fn(),user=userEvent.setup();
  const view=render(<SymbolSearchDialog open multiAdd initialQuery="USDJPY" onPick={onPick} onClose={onClose}/>);
  try{
   const input=screen.getByPlaceholderText("Symbol, name, or keyword") as HTMLInputElement;
   await user.click(screen.getByText("USDJPY market"));
   expect(onPick).toHaveBeenCalledWith("DERIV:frxUSDJPY");
   expect(onClose).not.toHaveBeenCalled();
   expect(screen.getByRole("dialog",{name:"Add symbols"})).toBeVisible();
   expect(input).toHaveFocus();
   expect(input.selectionStart).toBe(0);
   expect(input.selectionEnd).toBe(input.value.length);
   await user.type(input,"EURUSD",{skipClick:true});
   expect(input).toHaveValue("EURUSD");
   await user.click(screen.getByText("EURUSD market"));
   expect(onPick).toHaveBeenCalledWith("DERIV:frxEURUSD");
   fireEvent.mouseDown(document.body);
   expect(onClose).not.toHaveBeenCalled();
   await user.keyboard("{Escape}");
   expect(onClose).toHaveBeenCalledTimes(1);
  }finally{
   view.unmount();
   if(original)Object.defineProperty(HTMLElement.prototype,"scrollIntoView",original);
   else Reflect.deleteProperty(HTMLElement.prototype,"scrollIntoView");
  }
 });
});
