import { afterEach, describe, expect, it, vi } from "vitest";
import { startFeedHealth, runFeedHealthCheck, MONITOR_HEALTH_INTERVAL_MS } from "../market/feeds/health.ts";
import { diagnostics } from "../market/diagnostics.ts";
import type { MarketProvider } from "../market/types.ts";
import { createBybitProvider } from "../market/legacy-providers/bybit.ts";

afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});
const provider=(id:string,fn:()=>Promise<{ok:boolean;msg:string}>)=>({id,selftest:fn} as unknown as MarketProvider);
describe("live provider measurements",()=>{
  it("records actual in-flight and completed measurement state, without duplicate requests",async()=>{
    let finish!: (value:{ok:boolean;msg:string})=>void;
    const check=vi.fn(()=>new Promise<{ok:boolean;msg:string}>(resolve=>{finish=resolve;}));
    const p=provider("probe-inflight-test",check);
    const first=runFeedHealthCheck([p]);
    await Promise.resolve();
    expect(diagnostics.snapshot().providers[p.id]?.probeStartedAt).toBeDefined();
    await runFeedHealthCheck([p]);
    expect(check).toHaveBeenCalledTimes(1);
    finish({ok:true,msg:"ok"});await first;
    expect(diagnostics.snapshot().providers[p.id]).toMatchObject({lastProbeOk:true,lastProbeMs:expect.any(Number),lastProbeAt:expect.any(Number)});
    expect(diagnostics.snapshot().providers[p.id]?.probeStartedAt).toBeUndefined();
  });
  it("shares the scheduler, accelerates on open, and returns to normal cadence on close",async()=>{
    vi.useFakeTimers();
    vi.spyOn(document,"visibilityState","get").mockReturnValue("visible");
    const check=vi.fn(async()=>({ok:true,msg:"ok"}));
    const p=provider("probe-cadence-test",check);
    const stopNormal=startFeedHealth([p]);
    try{
      await vi.advanceTimersByTimeAsync(100);
      expect(check).toHaveBeenCalledTimes(1);
      const stopFast=startFeedHealth([p],MONITOR_HEALTH_INTERVAL_MS);
      try{await vi.advanceTimersByTimeAsync(5500);expect(check).toHaveBeenCalledTimes(2);}
      finally{stopFast();}
      await vi.advanceTimersByTimeAsync(10000);
      expect(check).toHaveBeenCalledTimes(2);
    }finally{stopNormal();}
  });
  it("uses a fresh Bybit quote request on every lightweight measurement",async()=>{
    const fetchImpl=vi.fn(async()=>Response.json({retCode:0,result:{list:[{symbol:"BTCUSDT",lastPrice:"90000"}]}}));
    const p=createBybitProvider({fetchImpl});
    await runFeedHealthCheck([p],true);
    await runFeedHealthCheck([p],true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("symbol=BTCUSDT"),expect.anything());
    p.dispose?.();
  });
});
