import { afterEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import * as engine from "../services/demo/engine.ts";
import { initPaperPersistence, stopPaperPersistence } from "../services/paperSync.ts";
import { paperOutboxState, resetRetryState } from "../services/supabase.ts";
import { installLocksMock } from "./locks-mock.ts";

const owner = "11111111-1111-4111-8111-111111111111";
const accountId = "33333333-3333-4333-8333-333333333333";
function setup() {
  installLocksMock();
  vi.stubEnv("VITE_AXIONEX_ATOMIC_PAPER", "1");
  vi.stubEnv("VITE_SUPABASE_URL","https://atomic-paper.example");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY","fixture");
  localStorage.setItem("sb-atomic-paper-auth-token",JSON.stringify({access_token:"header."+btoa(JSON.stringify({sub:owner}))+".signature"}));
  engine.__resetForTests();
}
afterEach(async () => {
  stopPaperPersistence();
  await new Promise(resolve=>setTimeout(resolve,0));
  resetRetryState();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});
const snapshot = {accounts:[{id:accountId,user_id:owner,label:"Demo Account",revision:7,deleted_at:null,
  balance:100000,equity:100000,margin:0,free_margin:100000,starting_balance:100000}],
  positions:[],orders:[],history:[]};
const place = () => engine.placeOrder({accountId,symbol:"BTCUSD",side:"BUY",type:"MARKET",quantity:1});
describe("atomic paper runtime", () => {
  it("blocks trading until a confirmed snapshot and checkpoints every structural mutation",async()=>{
    setup();
    let finishRead: ((value:unknown)=>void)|undefined;
    let finishWrite: ((value:unknown)=>void)|undefined;
    let operations: Array<{table:string;expected_revision:number;row:Record<string,unknown>}> = [];
    const fetcher=vi.fn(async(url:string,init:RequestInit)=>{
      if(url.endsWith("/rpc/axionex_read_paper_snapshot")) return {ok:true,status:200,json:()=>new Promise(resolve=>{finishRead=resolve;})};
      if(url.endsWith("/rpc/axionex_commit_mutations")){
        const envelope=JSON.parse(String(init.body));
        operations=envelope.p_operations;
        return new Promise(resolve=>{finishWrite=resolve;});
      }
      throw new Error("Unexpected legacy request: "+url);
    });
    vi.stubGlobal("fetch",fetcher);
    initPaperPersistence();
    engine.mark("BTCUSD",50000);
    expect(place).toThrow(/synchronizing/);
    await waitFor(()=>expect(finishRead).toBeDefined());
    finishRead!(snapshot);
    await waitFor(()=>expect(engine.getAccount().id).toBe(accountId));
    expect(place().status).toBe("FILLED");
    expect(paperOutboxState()).toBe("pending");
    expect(place).toThrow(/awaiting confirmation/);
    await waitFor(()=>expect(finishWrite).toBeDefined());
    expect(operations.map(o=>o.table)).toEqual(["paper_accounts","paper_positions","paper_orders"]);
    expect(operations[0]?.expected_revision).toBe(7);
    finishWrite!({ok:true,status:200,json:async()=>operations.map(o=>({table:o.table,revision:o.expected_revision+1}))});
    await waitFor(()=>expect(paperOutboxState()).toBe("clear"));
    expect(place).toThrow(/awaiting confirmation|synchronizing/);
  });

  it("does not trade or fall back when the snapshot RPC is unavailable",async()=>{
    setup();
    const fetcher=vi.fn(async()=>({ok:false,status:404}));
    vi.stubGlobal("fetch",fetcher);
    initPaperPersistence();
    await waitFor(()=>expect(fetcher).toHaveBeenCalled());
    engine.mark("BTCUSD",50000);
    expect(place).toThrow(/synchronizing/);
    expect(engine.getPositions()).toHaveLength(0);
    expect(fetcher.mock.calls).toHaveLength(1);
  });
});
