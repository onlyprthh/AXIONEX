import { afterEach, describe, expect, it, vi } from "vitest";
import { queueAtomicMutations, pendingSupabaseWrites, pendingSupabaseWritesChecked, pendingWritesByTable, retrySupabaseWrites, resetRetryState, paperOutboxState, type AtomicMutation } from "../services/supabase.ts";
import { getWritten, drawingScope } from "../services/revisions.ts";
import { journalEntryPrefix } from "../services/sync/journal.ts";
import { getOutboxHealth, quarantineOutbox } from "../services/syncRecovery.ts";
import { FakeSyncServer } from "./sync-v2-fake-server.ts";
import { installLocksMock } from "./locks-mock.ts";
import { strictLocalStorage } from "../lib/safe-storage.ts";

const REF = "atomic-fixture";
const owner = "11111111-1111-4111-8111-111111111111";
const operation = "22222222-2222-4222-8222-222222222222";
const row = { user_id: owner, symbol: "FX:EURUSD", drawing_id: "d1", drawing: { id: "d1", price: 1 }, deleted_at: null };
const mutations: AtomicMutation[] = [{ table: "drawings", expected_revision: 4, row }];
function setup() {
  installLocksMock();
  vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "fixture");
  localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({access_token: "header."+btoa(JSON.stringify({sub:owner}))+".signature"}));
}
afterEach(async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  resetRetryState();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  localStorage.clear();
});
describe("atomic outbox transport (sync v2)", () => {
  it("replays the exact UUID and expected base after ambiguous delivery", async () => {
    setup();
    const server = new FakeSyncServer();
    // The server row holds an OLDER drawing than the op's new content,
    // so the op is a real apply (revision 4 → 5), not a noop.
    server.seed("drawings", { ...row, drawing: { id: "d1", price: 2 } }, 4, { ms: 1000, counter: 0, node: "other" });
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    expect(await queueAtomicMutations(operation, mutations)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(pendingWritesByTable()).toEqual({drawings:1});
    expect(getWritten(drawingScope(row.symbol,row.drawing_id))).toBeNull();
    server.heal();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(server.rpcBodies).toHaveLength(2);
    expect(server.rpcBodies[1]).toEqual(server.rpcBodies[0]);
    expect(server.rpcBodies[0]!.p_operation_id).toBe(operation);
    expect(server.rpcBodies[0]!.p_operations[0]!.base_revision).toBe(4);
    expect(server.rpcBodies[0]!.p_operations[0]!.kind).toBe("upsert");
    expect(getWritten(drawingScope(row.symbol,row.drawing_id))?.revision).toBe(5);
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("never retires a transaction on malformed success or rebases a conflict", async () => {
    setup();
    const bodies: string[] = [];
    let status = 200;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return status === 200
        ? {ok:true,status:200,json:async()=>[{table:"drawings",revision:99}]}
        : {ok:false,status:409,json:async()=>({message:"conflict"})};
    }));
    expect(await queueAtomicMutations(operation, mutations)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    status=409;
    expect(await retrySupabaseWrites()).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(getWritten(drawingScope(row.symbol,row.drawing_id))).toBeNull();
  });

  it("fails closed when the queue cannot be enumerated",async()=>{
    setup();
    vi.spyOn(strictLocalStorage,"keys").mockImplementation(()=>{throw new DOMException("denied","SecurityError");});
    expect(paperOutboxState()).toBe("blocked");
    expect(pendingSupabaseWritesChecked()).toBeNull();
    expect(getOutboxHealth().status).toBe("corrupt");
    expect(quarantineOutbox().quarantined).toBe(false);
    expect(await retrySupabaseWrites()).toBe(false);
  });

  it("blocks paper trading when a journal entry cannot be decoded",()=>{
    setup();
    localStorage.setItem(journalEntryPrefix(owner)+"unreadable","{");
    expect(paperOutboxState()).toBe("blocked");
  });

  it("rejects invalid bases and cross-owner input before enqueueing", async () => {
    setup();
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await queueAtomicMutations(operation, [{...mutations[0]!, expected_revision:-1}])).toBe(false);
    expect(await queueAtomicMutations(operation, [{...mutations[0]!, row:{...row,user_id:"other"}}])).toBe(false);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
