import { afterEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import * as engine from "../services/paper/engine.ts";
import { initPaperPersistence, stopPaperPersistence } from "../services/paperSync.ts";
import { paperOutboxState, resetRetryState } from "../services/supabase.ts";
import { installLocksMock } from "./locks-mock.ts";

import { contentForTableRow } from "../services/revisions.ts";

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
    let operations: Array<{table:string;base_revision:number;row:Record<string,unknown>;hlc_ms:number;hlc_counter:number}> = [];
    const fetcher=vi.fn(async(url:string,init:RequestInit)=>{
      if(url.endsWith("/rpc/axionex_read_paper_snapshot")) return {ok:true,status:200,json:()=>new Promise(resolve=>{finishRead=resolve;})};
      if(url.endsWith("/rpc/axionex_commit_mutations_v2")){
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
    expect(operations[0]?.base_revision).toBe(7);
    finishWrite!({ok:true,status:200,json:async()=>operations.map(o=>({table:o.table,revision:o.base_revision+1,hlc_ms:o.hlc_ms,hlc_counter:o.hlc_counter,result:"applied",content:contentForTableRow(o.table,o.row)}))});
    await waitFor(()=>expect(paperOutboxState()).toBe("clear"));
    expect(place).toThrow(/awaiting confirmation|synchronizing/);
  });

  it("checks a fresh protective-order quote after the account is confirmed",async()=>{
    setup();
    let finishRead:((value:unknown)=>void)|undefined;
    let operations: Array<{table:string;base_revision:number;row:Record<string,unknown>;hlc_ms:number;hlc_counter:number}>=[];
    const positionId="44444444-4444-4444-8444-444444444444";
    const protectedSnapshot={...snapshot,positions:[{id:positionId,user_id:owner,account_id:accountId,symbol:"BTCUSD",side:"LONG",
      quantity:1,entry_price:50000,current_price:50000,unrealized_pnl:0,margin:500,stop_loss:49500,take_profit:null,
      opened_at:"2026-01-01T00:00:00Z",created_at:"2026-01-01T00:00:00Z",updated_at:"2026-01-01T00:00:00Z",revision:3,deleted_at:null}]};
    vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
      if(url.endsWith("/rpc/axionex_read_paper_snapshot"))return {ok:true,status:200,json:()=>new Promise(resolve=>{finishRead=resolve;})};
      operations=JSON.parse(String(init.body)).p_operations;
      return {ok:true,status:200,json:async()=>operations.map(o=>({table:o.table,revision:o.base_revision+1,hlc_ms:o.hlc_ms,hlc_counter:o.hlc_counter,result:"applied",content:contentForTableRow(o.table,o.row)}))};
    }));
    initPaperPersistence();
    engine.mark("BTCUSD",49000);
    await waitFor(()=>expect(finishRead).toBeDefined());
    finishRead!(protectedSnapshot);
    await waitFor(()=>expect(operations.some(op=>op.table==="paper_history")).toBe(true));
    expect(engine.getPositions()).toHaveLength(0);
    expect(operations.find(op=>op.table==="paper_positions")).toMatchObject({base_revision:3,row:{id:positionId,deleted_at:expect.any(String)}});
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
