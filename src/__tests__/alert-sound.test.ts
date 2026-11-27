import { describe,it,expect,vi } from "vitest";
import {enableAlertAudio,getPriceAlarms,raisePriceAlarm,stopAllPriceAlarms} from "../lib/alert-sound.ts";
describe("repeating price alarm",()=>{
 it("continues sounding until explicitly acknowledged and cancels scheduled notes",async()=>{
  vi.useFakeTimers();
  const start=vi.fn(), stop=vi.fn(),disconnect=vi.fn();
  vi.stubGlobal("AudioContext",class{
   state="running";currentTime=0;destination={};
   createOscillator(){return {type:"sine",frequency:{value:0},connect:vi.fn(),disconnect,start,stop,onended:null};}
   createGain(){return {gain:{setValueAtTime:vi.fn(),exponentialRampToValueAtTime:vi.fn()},connect:vi.fn(),disconnect:vi.fn()};}
  });
  try{
   expect(await enableAlertAudio()).toBe(true);
   expect(raisePriceAlarm({id:"test",symbol:"EURUSD",detail:"Target hit"})).toBe(true);
   expect(getPriceAlarms()).toHaveLength(1);
   const first=start.mock.calls.length;
   expect(first).toBeGreaterThan(0);
   vi.advanceTimersByTime(6300);
   expect(start.mock.calls.length).toBeGreaterThan(first);
   raisePriceAlarm({id:"test",symbol:"EURUSD",detail:"Target hit"});
   expect(getPriceAlarms()).toHaveLength(1);
   stopAllPriceAlarms();
   expect(getPriceAlarms()).toHaveLength(0);
   const last=start.mock.calls.length;
   vi.advanceTimersByTime(10000);
   expect(start.mock.calls.length).toBe(last);
   expect(disconnect).toHaveBeenCalled();
  }finally{stopAllPriceAlarms();vi.unstubAllGlobals();vi.useRealTimers();}
 });
});
