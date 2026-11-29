import { describe,it,expect,vi } from "vitest";
import {enableAlertAudio,getPriceAlarms,raisePriceAlarm,readPersistedAlarms,stopAllPriceAlarms,stopLocalAlarms} from "../lib/alert-sound.ts";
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
 it("persists an unacknowledged alarm until it is explicitly stopped (G5)",()=>{
  try{
   window.localStorage.clear();
   raisePriceAlarm({id:"persisted",symbol:"EURUSD",detail:"Target hit"});
   expect(getPriceAlarms()).toHaveLength(1);
   expect(readPersistedAlarms()).toEqual([{id:"persisted",symbol:"EURUSD",detail:"Target hit"}]);
   // Unmount/navigation only silences this tab — the record survives, so
   // a reload or logout resumes the alarm.
   stopLocalAlarms();
   expect(getPriceAlarms()).toHaveLength(0);
   expect(readPersistedAlarms()).toEqual([{id:"persisted",symbol:"EURUSD",detail:"Target hit"}]);
   // The explicit stop forgets it everywhere.
   raisePriceAlarm({id:"persisted",symbol:"EURUSD",detail:"Target hit"});
   stopAllPriceAlarms();
   expect(getPriceAlarms()).toHaveLength(0);
   expect(readPersistedAlarms()).toEqual([]);
  }finally{stopAllPriceAlarms();window.localStorage.clear();}
 });
});

describe("silent alarm without a gesture (G11)",()=>{
 it("raises the alarm without playing, then resumes on Enable sound",async()=>{
  // A context created without a gesture starts suspended: raise must
  // still record the alarm (banner + persisted record) but report that
  // no sound played, and enableAlertAudio — the banner's Enable sound
  // path — must resume it. A fresh module import is used because the
  // audio context is a module-level singleton created once.
  vi.resetModules();
  let state="suspended";
  const resume=vi.fn(async()=>{state="running";});
  const start=vi.fn(),stop=vi.fn();
  vi.stubGlobal("AudioContext",class{
   get state(){return state;}
   currentTime=0;destination={};
   resume=resume;
   createOscillator(){return {type:"sine",frequency:{value:0},connect:vi.fn(),disconnect:vi.fn(),start,stop,onended:null};}
   createGain(){return {gain:{setValueAtTime:vi.fn(),exponentialRampToValueAtTime:vi.fn()},connect:vi.fn(),disconnect:vi.fn()};}
  });
  const mod=await import("../lib/alert-sound.ts");
  try{
   window.localStorage.clear();
   expect(mod.isAlertAudioRunning()).toBe(false);
   expect(mod.raisePriceAlarm({id:"silent",symbol:"EURUSD",detail:"Target hit"})).toBe(false);
   expect(mod.getPriceAlarms()).toHaveLength(1);
   expect(mod.readPersistedAlarms()).toEqual([{id:"silent",symbol:"EURUSD",detail:"Target hit"}]);
   expect(start).not.toHaveBeenCalled();
   expect(await mod.enableAlertAudio()).toBe(true);
   expect(resume).toHaveBeenCalled();
   expect(mod.isAlertAudioRunning()).toBe(true);
   expect(start.mock.calls.length).toBeGreaterThan(0);
  }finally{mod.stopAllPriceAlarms();vi.unstubAllGlobals();window.localStorage.clear();}
 });
});

describe("audio context interruption recovery", () => {
 it("keeps alarms pending through a suspension and restarts the chime on recovery", async () => {
  vi.resetModules();
  vi.useFakeTimers();
  const start = vi.fn(), stop = vi.fn();
  let context: FakeAudio | undefined;
  const captureContext = (created: FakeAudio) => { context = created; };
  class FakeAudio {
   state = "running";
   currentTime = 0;
   destination = {};
   onstatechange: (() => void) | null = null;
   constructor() { captureContext(this); }
   resume = async () => { this.state = "running"; this.onstatechange?.(); };
   createOscillator(){return {type:"sine",frequency:{value:0},connect:vi.fn(),disconnect:vi.fn(),start,stop,onended:null};}
   createGain(){return {gain:{setValueAtTime:vi.fn(),exponentialRampToValueAtTime:vi.fn()},connect:vi.fn(),disconnect:vi.fn()};}
  }
  vi.stubGlobal("AudioContext", FakeAudio);
  const mod = await import("../lib/alert-sound.ts");
  try {
   mod.raisePriceAlarm({ id: "interrupt", symbol: "EURUSD", detail: "Target hit" });
   expect(start).toHaveBeenCalled();
   context!.state = "suspended";
   context!.onstatechange?.();
   expect(mod.getAlarmAudioReady()).toBe(false);
   const count = start.mock.calls.length;
   vi.advanceTimersByTime(6300);
   expect(start).toHaveBeenCalledTimes(count);
   expect(mod.getPriceAlarms()).toHaveLength(1);
   expect(mod.readPersistedAlarms()).toHaveLength(1);
   await context!.resume();
   expect(mod.getAlarmAudioReady()).toBe(true);
   expect(start.mock.calls.length).toBeGreaterThan(count);
   mod.stopAllPriceAlarms();
   const final = start.mock.calls.length;
   vi.advanceTimersByTime(6300);
   expect(start).toHaveBeenCalledTimes(final);
  } finally { mod.stopAllPriceAlarms(); vi.unstubAllGlobals(); vi.useRealTimers(); }
 });
});
