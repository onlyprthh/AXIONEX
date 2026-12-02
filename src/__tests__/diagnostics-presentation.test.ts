import { describe, expect, it } from "vitest";
import { describeProvider, summarizeSync } from "../lib/diagnostics-presentation.ts";
import { diagnostics } from "../market/diagnostics.ts";
import type { SyncDiagnostics } from "../services/syncDiagnostics.ts";
import type { ProviderMetrics } from "../market/diagnostics.ts";
const now=100000;
const metrics:ProviderMetrics={received:0,accepted:0,rejected:0,historyOk:0,historyFailed:0,probeSamples:[],lastProbeOk:true,lastProbeMs:250};
describe("plain language diagnostics",()=>{
  it("does not imply streaming from a successful HTTP probe",()=>{
    const v=describeProvider(true,{state:"cached",msg:"reachable",updatedAt:now},metrics,now);
    expect(v).toMatchObject({label:"Available · idle",recent:false,reachable:true});
  });
  it("shows recent accepted prices and preserves connection failures",()=>{
    expect(describeProvider(true,{state:"online",msg:"trade",updatedAt:now},{...metrics,lastTickAt:now-100},now)).toMatchObject({label:"Receiving prices",recent:true});
    expect(describeProvider(true,{state:"offline",msg:"HTTP 500",updatedAt:now},metrics,now)).toMatchObject({tone:"bad",detail:"HTTP 500",reachable:false});
  });
  it("distinguishes closed markets, missing bridge configuration, and never checked feeds",()=>{
    expect(describeProvider(true,{state:"cached",msg:"market closed",updatedAt:now},metrics,now).label).toBe("Market closed");
    expect(describeProvider(false,undefined,undefined,now,true).label).toBe("Setup required");
    expect(describeProvider(true,undefined,undefined,now).label).toBe("Not checked yet");
  });
  it("does not certify cloud content from an empty queue, and surfaces recovery problems",()=>{
    const base={conflicts:[],deadLetters:[],retry:{stuck:false},outbox:{status:"empty"},pendingTotal:0,realtime:{status:"connected"}} as unknown as SyncDiagnostics;
    expect(summarizeSync(base)).toMatchObject({title:"No sync issues recorded",tone:"good"});
    expect(summarizeSync({...base,outbox:{...base.outbox,status:"corrupt"}}).tone).toBe("bad");
    expect(summarizeSync({...base,realtime:{...base.realtime,status:"failed"}}).tone).toBe("warn");
    expect(summarizeSync({...base,pendingTotal:1}).title).toBe("Saving changes");
  });
  it("does not report routine duplicate-tick dedup as a provider failure",()=>{
    // The relay legitimately re-emits the forming bar and the /quotes poll
    // can lag, so duplicate/out-of-order ticks are routine dedup: counted
    // in `rejected`, but they must never become the provider's last error.
    const id="dup-tick-regression";
    diagnostics.tick(id,"FX:EURUSD",1000,false,"duplicate or out-of-order tick");
    let m=diagnostics.snapshot().providers[id]!;
    expect(m.rejected).toBe(1);
    expect(m.lastError).toBeUndefined();
    // A real rejection still records the failure...
    diagnostics.tick(id,"FX:EURUSD",1000,false,"stale tick");
    m=diagnostics.snapshot().providers[id]!;
    expect(m.rejected).toBe(2);
    expect(m.lastError).toBe("stale tick");
    // ...and a later duplicate must not overwrite it.
    diagnostics.tick(id,"FX:EURUSD",1000,false,"duplicate or out-of-order tick");
    m=diagnostics.snapshot().providers[id]!;
    expect(m.rejected).toBe(3);
    expect(m.lastError).toBe("stale tick");
  });
  it("keeps the real probe error visible after duplicate-tick rejections",()=>{
    const id="dup-tick-probe-regression";
    diagnostics.probe(id,2,false,"relay health check failed");
    diagnostics.tick(id,"FX:EURUSD",1000,false,"duplicate or out-of-order tick");
    const m=diagnostics.snapshot().providers[id]!;
    expect(m.lastProbeOk).toBe(false);
    expect(m.lastError).toBe("relay health check failed");
    expect(describeProvider(true,{state:"online",msg:"trade",updatedAt:now},m,now)).toMatchObject({label:"Check failed",detail:"relay health check failed"});
  });
  it("does not flip a healthy provider to Check failed on duplicate ticks",()=>{
    const id="dup-tick-healthy-regression";
    diagnostics.probe(id,2,true);
    diagnostics.tick(id,"FX:EURUSD",1000,true);
    diagnostics.tick(id,"FX:EURUSD",1000,false,"duplicate or out-of-order tick");
    const m=diagnostics.snapshot().providers[id]!;
    expect(m.lastError).toBeUndefined();
    expect(describeProvider(true,{state:"online",msg:"trade",updatedAt:Date.now()},m,Date.now())).toMatchObject({label:"Receiving prices",recent:true});
  });
  it("does not report a dropped symbol's ticks as a provider failure",()=>{
    // The relay keeps streaming a symbol the app dropped from its interest
    // until it hears `unsubscribe`, so those ticks are routine routing:
    // counted in `rejected`, but they must never become the provider's last
    // error — otherwise the monitor shows "Check failed" with this detail
    // while prices are ticking fine.
    const id="dropped-symbol-regression";
    diagnostics.tick(id,"FX:EURUSD",1000,false,"symbol no longer in view");
    let m=diagnostics.snapshot().providers[id]!;
    expect(m.rejected).toBe(1);
    expect(m.lastError).toBeUndefined();
    // A real rejection still records the failure...
    diagnostics.tick(id,"FX:EURUSD",1000,false,"stale tick");
    m=diagnostics.snapshot().providers[id]!;
    expect(m.rejected).toBe(2);
    expect(m.lastError).toBe("stale tick");
    // ...and a later dropped-symbol tick must not overwrite it.
    diagnostics.tick(id,"FX:EURUSD",1000,false,"symbol no longer in view");
    m=diagnostics.snapshot().providers[id]!;
    expect(m.rejected).toBe(3);
    expect(m.lastError).toBe("stale tick");
  });
  it("keeps the real probe error visible after dropped-symbol ticks",()=>{
    const id="dropped-symbol-probe-regression";
    diagnostics.probe(id,2,false,"relay health check failed");
    diagnostics.tick(id,"FX:EURUSD",1000,false,"symbol no longer in view");
    const m=diagnostics.snapshot().providers[id]!;
    expect(m.lastProbeOk).toBe(false);
    expect(m.lastError).toBe("relay health check failed");
    expect(describeProvider(true,{state:"online",msg:"trade",updatedAt:now},m,now)).toMatchObject({label:"Check failed",detail:"relay health check failed"});
  });
  it("does not report Check failed while prices are still flowing",()=>{
    // The owner's report, 3 Dec 2026: the dialog showed TV Relay "Check
    // failed" while 1/1 services were receiving prices and Bid/Ask
    // streamed. A failed probe never hides a feed that is still ticking
    // (same rule as isRelayDown in backupFailover.ts): with a fresh
    // accepted tick the provider is receiving prices, whatever the last
    // probe said.
    const id="probe-failed-but-ticking-regression";
    diagnostics.probe(id,2,false,"relay health check failed");
    diagnostics.tick(id,"FX:GBPUSD",1000,true);
    const m=diagnostics.snapshot().providers[id]!;
    expect(m.lastProbeOk).toBe(false);
    expect(describeProvider(true,{state:"online",msg:"trade",updatedAt:now},{...m,lastTickAt:now-1000},now)).toMatchObject({label:"Receiving prices",recent:true});
    // ...but with no fresh tick the failed probe still reads Check failed.
    const staleId="probe-failed-no-tick-regression";
    diagnostics.probe(staleId,2,false,"relay health check failed");
    const stale=diagnostics.snapshot().providers[staleId]!;
    expect(describeProvider(true,{state:"online",msg:"trade",updatedAt:now},stale,now)).toMatchObject({label:"Check failed",detail:"relay health check failed"});
  });
});
