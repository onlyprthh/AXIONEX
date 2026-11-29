import {act,renderHook} from "@testing-library/react";
import {afterEach,describe,expect,it,vi} from "vitest";
import {useTradeSound} from "../hooks/useTradeSound.ts";
afterEach(()=>{vi.unstubAllGlobals();localStorage.clear();});
describe("trade sound resource lifecycle",()=>{
  it("closes the context on unmount and ignores a late resume",async()=>{
    let finish!:()=>void;
    const createOscillator=vi.fn();
    const close=vi.fn(async()=>undefined);
    const context={state:"suspended",resume:()=>new Promise<void>(resolve=>{finish=resolve;}),createOscillator,close};
    vi.stubGlobal("AudioContext",class {constructor(){return context;}});
    const hook=renderHook(()=>useTradeSound());
    act(()=>hook.result.current.playTradeSound());
    hook.unmount();
    expect(close).toHaveBeenCalledTimes(1);
    context.state="running";
    await act(async()=>{finish();});
    expect(createOscillator).not.toHaveBeenCalled();
  });

  it("handles autoplay denial without an unhandled rejection",async()=>{
    const close=vi.fn(async()=>undefined);
    const context={state:"suspended",resume:()=>Promise.reject(new Error("autoplay denied")),close,createOscillator:vi.fn()};
    vi.stubGlobal("AudioContext",class {constructor(){return context;}});
    const hook=renderHook(()=>useTradeSound());
    await act(async()=>hook.result.current.playTradeSound());
    expect(context.createOscillator).not.toHaveBeenCalled();
    hook.unmount();
  });
});
