import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ATTENTION_PARK_AFTER,
  buildRebasedOp,
  canSyncToSupabase,
  getSupabaseUserId,
  getWakeTimerDueMs,
  isSupabaseConfigured,
  markPrefsHydrated,
  outboxKeyFor,
  pendingSupabaseWrites,
  REBASE_MAX_GENERATIONS,
  resetPrefsHydratedForTests,
  resetRetryState,
  retrySupabaseWrites,
  supabaseDrawings,
  supabasePrefs,
  supabaseRows,
} from "../services/supabase.ts";
import { listJournalOps, persistJournalOp } from "../services/sync/journal.ts";
import type { SyncOp } from "../services/sync/journal.ts";
import type { RpcV2OpResult } from "../services/sync/rpc-v2.ts";
import { getTableAck, getSyncDiagnostics } from "../services/syncDiagnostics.ts";
import { getBaselineRevision, prefsScope } from "../services/revisions.ts";
import { listPreserved } from "../services/sync/preserved.ts";
import { runSyncV2Cutover } from "../services/sync/cutover.ts";
import { installLocksMock, removeLocksMock } from "./locks-mock.ts";
import { FakeSyncServer } from "./sync-v2-fake-server.ts";

const REF = "sgnnvnvejarygpzydaqk";

function fakeJwt(sub: string): string {
  const payload = btoa(JSON.stringify({ sub })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `header.${payload}.signature`;
}

function signIn(user = "user-123"): void {
  vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
  // These scenarios simulate a browser that has completed its first
  // cloud prefs load: the drain gate's hydration flag is set, so
  // base-uncertain prefs ops drain as they did before the gate (the
  // unhydrated case is covered by the A-021 tests in
  // settings-sync-fixes.test.ts).
  markPrefsHydrated();
  localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ access_token: fakeJwt(user) }));
}

afterEach(() => {
  resetPrefsHydratedForTests();
  vi.unstubAllEnvs();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("supabase autosave client", () => {
  it("is a safe no-op when Supabase is not configured", async () => {
    // Explicitly clear the vars: a developer's .env.local may provide
    // them, and this test is about the unconfigured state, not the machine.
    vi.stubEnv("VITE_SUPABASE_URL", "");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "");
    expect(isSupabaseConfigured()).toBe(false);
    expect(canSyncToSupabase()).toBe(false);
    expect(await supabaseDrawings.list("FX:EURUSD")).toBeNull();
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", { id: "d1" } as never)).toBe(false);
    expect(await supabasePrefs.load("")).toBeNull();
    expect(await supabasePrefs.save("", {})).toBe(false);
  });

  it("stays local when configured but nobody is signed in (no Supabase session)", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    expect(isSupabaseConfigured()).toBe(true);
    expect(canSyncToSupabase()).toBe(false);
    expect(getSupabaseUserId()).toBeNull();
    expect(await supabaseDrawings.list("FX:EURUSD")).toBeNull();
  });

  it("bounds a stalled response body and refuses credentialed redirects", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    localStorage.setItem(`sb-${REF}-auth-token`,JSON.stringify({access_token:fakeJwt("user-123")}));
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn(async (_url: string, _init: RequestInit) => ({
        ok:true, json:()=>new Promise<unknown>(()=>{ /* provider body never completes */ }),
      }));
      vi.stubGlobal("fetch",fetcher);
      const reading = supabaseDrawings.list("FX:EURUSD");
      await vi.advanceTimersByTimeAsync(12_000);
      expect(await reading).toBeNull();
      expect(fetcher.mock.calls[0]?.[1].redirect).toBe("error");
      expect(fetcher.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads every drawing across multiple pages, including tombstones",async()=>{
    vi.stubEnv("VITE_SUPABASE_URL",`https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY","anon-key");
    localStorage.setItem(`sb-${REF}-auth-token`,JSON.stringify({access_token:fakeJwt("user-123")}));
    const rows=Array.from({length:1201},(_,i)=>({id:String(i).padStart(6,"0"),drawing_id:"d"+i,deleted_at:i===1001?"2026-01-01":null,updated_at:"2026-01-01"}));
    const fetchMock=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>rows.slice(0,500)}).mockResolvedValueOnce({ok:true,json:async()=>rows.slice(500,1000)}).mockResolvedValueOnce({ok:true,json:async()=>rows.slice(1000)});
    vi.stubGlobal("fetch",fetchMock);
    expect(await supabaseDrawings.list("FX:EURUSD")).toHaveLength(1201);
    expect(fetchMock.mock.calls[1]?.[0]).toContain("id=gt.000499");
    expect(fetchMock.mock.calls[2]?.[0]).toContain("id=gt.000999");
  });

  it("syncs under the Supabase Auth user id when a session exists", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ access_token: fakeJwt("user-123") }));
    expect(canSyncToSupabase()).toBe(true);
    expect(getSupabaseUserId()).toBe("user-123");

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ drawing: { id: "d1", type: "trendline" } }],
    });
    vi.stubGlobal("fetch", fetchMock);

    const drawings = await supabaseDrawings.list("FX:EURUSD");
    // list returns the full rows (drawing + revision + deleted_at) so the
    // caller can propagate tombstones and detect conflicts.
    expect(drawings).toEqual([{ drawing: { id: "d1", type: "trendline" } }]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(`${REF}.supabase.co/rest/v1/drawings?`);
    expect(url).toContain("user_id=eq.user-123");
    expect(url).toContain("revision");
    expect(url).toContain("deleted_at");
    expect((init.headers as Record<string, string>).apikey).toBe("anon-key");
    expect((init.headers as Record<string, string>).Authorization).toContain("Bearer header.");

    // A failed request surfaces as false/null, never a throw.
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, json: async () => null });
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", { id: "d1" } as never)).toBe(false);
  });
});


describe("Supabase ordered writes", () => {
  it("does not let a late upsert recreate a deleted drawing", async () => {
    signIn();
    const server = new FakeSyncServer();
    let release!: (value: unknown) => void;
    const first = new Promise((resolve) => { release = resolve; });
    let held = true;
    let calls = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls++;
      if (held) {
        held = false;
        await first;
      }
      return server.handle(url, init);
    });
    const write = supabaseDrawings.upsert("FX:EURUSD", "1h", { id: "d1" } as never);
    const remove = supabaseDrawings.remove("FX:EURUSD", "d1");
    await vi.waitFor(() => expect(calls).toBe(1));
    release({ ok: true, json: async () => [] });
    expect(await write).toBe(true);
    expect(await remove).toBe(true);
    expect(server.rpcBodies).toHaveLength(2);
    expect(server.rpcBodies[0]!.p_operations[0]!.kind).toBe("upsert");
    expect(server.rpcBodies[1]!.p_operations[0]!.kind).toBe("tombstone");
    expect(server.rpcBodies[1]!.p_operations[0]!.row.deleted_at).toBeTruthy();
    // The tombstone is what the server holds — the drawing is gone.
    expect(server.getRow("drawings", "drawing:FX:EURUSD:d1")!.row.deleted_at).toBeTruthy();
  });

  it("writes a batch as one RPC call per op, each carrying its own row", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    expect(await supabaseDrawings.upsertMany("FX:EURUSD", "1h", [{ drawing: { id: "d1" } }, { drawing: { id: "d2" } }] as never)).toBe(true);
    // Sync v2 sends one op per RPC call (per-row order, idempotent).
    expect(server.rpcBodies).toHaveLength(2);
    const rows = server.rpcBodies.map((b) => b.p_operations[0]!.row as Record<string, unknown>);
    expect(rows[0]).toEqual(expect.objectContaining({ user_id: "user-123", symbol: "FX:EURUSD", drawing_id: "d1", deleted_at: null }));
    expect(rows[1]).toEqual(expect.objectContaining({ user_id: "user-123", symbol: "FX:EURUSD", drawing_id: "d2", deleted_at: null }));
    // The client never stamps a revision — the server assigns it.
    for (const row of rows) expect(row.revision).toBeUndefined();
  });

  it("drops queued work if the account changes", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    const key = "sb-" + REF + "-auth-token";
    localStorage.setItem(key, JSON.stringify({ access_token: fakeJwt("old-user") }));
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    const write = supabaseDrawings.upsert("FX:EURUSD", "1h", { id: "d1" } as never);
    localStorage.setItem(key, JSON.stringify({ access_token: fakeJwt("new-user") }));
    expect(await write).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("durable sync recovery", () => {
  it("retains failed writes and retries them in order before later deletes", async () => {
    signIn("recover-user");
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    expect(await supabaseDrawings.upsert("FX:EURUSD","1h",{id:"d1"} as never)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    server.rpcBodies.length = 0; // drop the failed attempt
    server.heal();
    expect(await supabaseDrawings.remove("FX:EURUSD","d1")).toBe(true);
    expect(server.rpcBodies).toHaveLength(2);
    expect(server.rpcBodies[0]!.p_operations[0]!.kind).toBe("upsert");
    expect(server.rpcBodies[1]!.p_operations[0]!.kind).toBe("tombstone");
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("retries only the signed-in account's journal", async () => {
    signIn("first-user");
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    await supabaseDrawings.remove("FX:EURUSD","d1");
    const key="sb-" + REF + "-auth-token";
    localStorage.setItem(key, JSON.stringify({access_token:fakeJwt("second-user")}));
    expect(pendingSupabaseWrites()).toBe(0);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(server.rpcBodies).toHaveLength(1);
    localStorage.setItem(key, JSON.stringify({access_token:fakeJwt("first-user")}));
    server.heal();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(server.rpcBodies).toHaveLength(2);
  });
});

describe("synchronous unload enqueue (G4)", () => {
  it("persists a drawing write synchronously, before any fetch runs", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    // The call returns a plain boolean, not a promise: nothing async has
    // run yet, so this is safe on pagehide/beforeunload, where the async
    // queueWrite can be discarded before its lock callback runs.
    const queued = supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d1" } }] as never);
    expect(queued).toBe(true);
    expect(server.calls).toHaveLength(0);
    expect(pendingSupabaseWrites()).toBe(1);
    // Per-entry keys (Issue #19): each entry lives under its own key.
    const prefix = outboxKeyFor("user-123") + ":entry:";
    const rows: Array<{ table: string; row_key: string; kind: string; row: Record<string, unknown> }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      if (key.startsWith(prefix)) rows.push(JSON.parse(localStorage.getItem(key)!) as { table: string; row_key: string; kind: string; row: Record<string, unknown> });
    }
    expect(rows).toHaveLength(1);
    expect(rows[0]!.table).toBe("drawings");
    expect(rows[0]!.row_key).toBe("drawing:BTCUSD:d1");
    expect(rows[0]!.kind).toBe("upsert");
    expect(rows[0]!.row).toEqual(
      expect.objectContaining({ user_id: "user-123", symbol: "BTCUSD", drawing_id: "d1", deleted_at: null }),
    );
    expect(rows[0]!.row.revision).toBeUndefined();
    // A second sync enqueue appends instead of clobbering the first.
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d2" } }] as never)).toBe(true);
    expect(pendingSupabaseWrites()).toBe(2);
    // Let the best-effort drain finish so its fetch calls cannot leak
    // into the next test's stubbed fetch.
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(server.rpcBodies).toHaveLength(2);
  });

  it("persists a prefs write synchronously and drains it best-effort", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    expect(supabasePrefs.saveSync("", { colorByPreviousClose: true })).toBe(true);
    expect(server.calls).toHaveLength(0);
    expect(pendingSupabaseWrites()).toBe(1);
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(server.rpcBodies).toHaveLength(1);
    expect(server.calls[0]!.url).toContain("/rpc/axionex_commit_mutations_v2");
    expect(server.rpcBodies[0]!.p_operations[0]!.table).toBe("chart_preferences");
  });

  it("is a no-op without a signed-in owner", () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d1" } }] as never)).toBe(false);
    expect(supabasePrefs.saveSync("", {})).toBe(false);
    expect(pendingSupabaseWrites()).toBe(0);
  });
});

describe("per-entry outbox (Issue #19)", () => {
  it("two interleaved sync enqueues never lose an entry (single setItem per append)", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const setItem = vi.spyOn(window.localStorage, "setItem");
    const getItem = vi.spyOn(window.localStorage, "getItem");
    const prefix = outboxKeyFor("user-123") + ":entry:";
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d1" } }] as never)).toBe(true);
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d2" } }] as never)).toBe(true);
    // Append is a single setItem per entry, on distinct keys, with no
    // read of the outbox values — so two tabs flushing at the same
    // instant cannot clobber each other (the old read-modify-write).
    const entrySets = setItem.mock.calls.filter(([k]) => (k as string).startsWith(prefix));
    expect(entrySets).toHaveLength(2);
    expect(new Set(entrySets.map(([k]) => k)).size).toBe(2);
    const entryGets = getItem.mock.calls.filter(([k]) => (k as string).startsWith(prefix));
    expect(entryGets).toHaveLength(0);
    expect(pendingSupabaseWrites()).toBe(2);
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(server.rpcBodies).toHaveLength(2);
  });

  it("a sync-enqueued write drained by a fresh page still records ack latency", async () => {
    signIn();
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d1" } }] as never)).toBe(true);
    // The best-effort drain fails (503) and the entry stays queued.
    await vi.waitFor(() => expect(server.rpcBodies.length).toBe(1));
    expect(pendingSupabaseWrites()).toBe(1);
    server.heal();
    // Simulate the reload: fresh module state, same localStorage.
    vi.resetModules();
    const fresh = await import("../services/supabase.ts");
    expect(await fresh.retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    // The latency clock lived in the entry (enqueuedAt), not in the old
    // module's in-memory map — so the fresh page still reports it.
    const ack = getTableAck("drawings");
    expect(typeof ack.lastAckDurationMs).toBe("number");
    expect(ack.lastAckDurationMs!).toBeGreaterThanOrEqual(0);
  });

  it("two drains racing the same entry post it once (drain lock), and duplicate POSTs are identical when locks are absent", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const restoreLocks = installLocksMock();
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d1" } }] as never)).toBe(true);
    // Two concurrent drains: the drain lock serialises them, so the
    // entry is POSTed once (the second drain finds an empty outbox).
    await Promise.all([retrySupabaseWrites(), retrySupabaseWrites()]);
    expect(server.rpcBodies).toHaveLength(1);
    expect(pendingSupabaseWrites()).toBe(0);
    restoreLocks();
    // The locks-mock restore unstubs ALL globals, including the fetch
    // stub — put it back before the second half.
    vi.stubGlobal("fetch", server.handle);

    // No Web Locks: two separate module instances (two tabs) can both
    // read the same head and POST it — but the bodies must be identical
    // (same operation id, same op), never a loss or resurrection.
    // The second tab is the statically imported module: it is a distinct
    // instance (own writeTails) from the fresh dynamic import below.
    removeLocksMock();
    vi.resetModules();
    const tabA = await import("../services/supabase.ts");
    server.rpcBodies.length = 0;
    expect(tabA.supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d2" } }] as never)).toBe(true);
    await Promise.all([tabA.retrySupabaseWrites(), retrySupabaseWrites()]);
    const bodies = server.rpcBodies.map((b) => JSON.stringify(b));
    expect(bodies.length).toBeGreaterThanOrEqual(1);
    expect(new Set(bodies).size).toBe(1);
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("a legacy single-array outbox migrates exactly once via cutover and is never double-counted", async () => {
    signIn();
    const legacy = [
      { id: "e1", path: "/drawings?on_conflict=user_id,symbol,drawing_id", method: "POST", body: JSON.stringify([{ user_id: "user-123", symbol: "BTCUSD", timeframe: "15m", drawing_id: "d1", drawing: { id: "d1" }, deleted_at: null }]) },
      { id: "e2", path: "/drawings?on_conflict=user_id,symbol,drawing_id", method: "POST", body: JSON.stringify([{ user_id: "user-123", symbol: "BTCUSD", timeframe: "15m", drawing_id: "d2", drawing: { id: "d2" }, deleted_at: null }]) },
    ];
    localStorage.setItem(outboxKeyFor("user-123"), JSON.stringify(legacy));
    // The v2 drain never counts legacy entries — the cutover migrates them.
    expect(pendingSupabaseWrites()).toBe(0);
    expect(localStorage.getItem(outboxKeyFor("user-123"))).toBe(JSON.stringify(legacy));
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    await runSyncV2Cutover();
    expect(localStorage.getItem(outboxKeyFor("user-123"))).toBeNull();
    expect(pendingSupabaseWrites()).toBe(2);
    await Promise.all([retrySupabaseWrites(), retrySupabaseWrites()]);
    expect(server.rpcBodies).toHaveLength(2);
    expect(pendingSupabaseWrites()).toBe(0);
    // Migrating again is a no-op: the legacy key is gone.
    await runSyncV2Cutover();
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("concurrent attention failures lose neither entry (never dead-lettered)", async () => {
    signIn();
    const server = new FakeSyncServer();
    server.fail(400);
    vi.stubGlobal("fetch", server.handle);
    await supabaseDrawings.upsert("BTCUSD", "15m", { id: "d1" } as never);
    await supabaseDrawings.upsert("BTCUSD", "15m", { id: "d2" } as never);
    // Each drain attempt marks the head attention and moves on; nothing
    // is ever moved aside. After many retries both entries are still queued.
    for (let i = 0; i < 12; i++) {
      await retrySupabaseWrites();
    }
    expect(pendingSupabaseWrites()).toBe(2);
    expect(getSyncDiagnostics().attentionTotal).toBe(2);
    expect(Object.keys(localStorage).some((k) => k.includes("dead-letter"))).toBe(false);
    // The queue still advances past the attention ops: a later good
    // write drains once the server heals. (The drain overall returns
    // false while the attention ops remain — the d3 ack is what matters.)
    server.heal();
    await supabaseDrawings.upsert("BTCUSD", "15m", { id: "d3" } as never);
    expect(server.getRow("drawings", "drawing:BTCUSD:d3")).not.toBeNull();
    expect(pendingSupabaseWrites()).toBe(2);
  });

  it("ack-ledger updates for two tables do not clobber each other", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const [a, b] = await Promise.all([
      supabaseDrawings.upsert("BTCUSD", "15m", { id: "d1" } as never),
      supabaseRows.upsert("watchlist_favorites", [{ user_id: "user-123", symbol: "f1", sort_order: 0 }], "user_id,symbol"),
    ]);
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(getTableAck("drawings").acks).toBe(1);
    expect(getTableAck("watchlist_favorites").acks).toBe(1);
  });
});

describe("stale base merges (chart_preferences, sync v2)", () => {
  /** A stateful fake server: prefs live at some revision on another device. */
  function seedServerPrefs(server: FakeSyncServer, prefs: Record<string, unknown>, revision: number): void {
    server.seed("chart_preferences", { user_id: "user-123", symbol: "", prefs, revision, deleted_at: null }, revision, { ms: 1000, counter: 0, node: "other" });
  }

  it("a prefs write with a stale base merges instead of 409ing", async () => {
    signIn();
    const server = new FakeSyncServer();
    seedServerPrefs(server, { theme: "light" }, 187);
    vi.stubGlobal("fetch", server.handle);
    // The local client never saw revision 187 — its op carries base 0.
    // The server merges per key instead of rejecting it.
    expect(supabasePrefs.saveSync("", { theme: "dark" })).toBe(true);
    expect(pendingSupabaseWrites()).toBe(1);
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(Object.keys(localStorage).some((k) => k.includes("dead-letter"))).toBe(false);
    const row = server.getRow("chart_preferences", "prefs:")!;
    expect(row.revision).toBe(188);
    expect(row.row.prefs).toEqual({ theme: "dark" });
    // The local baseline follows the merged row.
    expect(getBaselineRevision(prefsScope(""))).toBe(188);
  });

  it("a stale head entry does not block the queue behind it", async () => {
    signIn();
    const server = new FakeSyncServer();
    seedServerPrefs(server, { theme: "light" }, 187);
    vi.stubGlobal("fetch", server.handle);
    expect(supabasePrefs.saveSync("", { theme: "dark" })).toBe(true);
    expect(supabasePrefs.saveSync("", { theme: "dark", timeframe: "1h" })).toBe(true);
    expect(pendingSupabaseWrites()).toBe(2);
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(Object.keys(localStorage).some((k) => k.includes("dead-letter"))).toBe(false);
    const row = server.getRow("chart_preferences", "prefs:")!;
    expect(row.revision).toBe(189);
    expect(row.row.prefs).toEqual({ theme: "dark", timeframe: "1h" });
    expect(getBaselineRevision(prefsScope(""))).toBe(189);
  });

  it("an op-id-reuse 409 becomes attention, never a dead letter", async () => {
    signIn();
    const server = new FakeSyncServer();
    server.fail(409);
    vi.stubGlobal("fetch", server.handle);
    expect(await supabasePrefs.save("", { theme: "dark" })).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getSyncDiagnostics().attentionTotal).toBe(1);
    for (let i = 0; i < 5; i++) {
      await retrySupabaseWrites();
    }
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getSyncDiagnostics().attentionTotal).toBe(1);
    expect(Object.keys(localStorage).some((k) => k.includes("dead-letter"))).toBe(false);
    resetRetryState();
  });

  it("a deterministic 409 parks after N identical failures and stops retrying (bughunt #2)", async () => {
    signIn();
    const server = new FakeSyncServer();
    server.fail(409);
    vi.stubGlobal("fetch", server.handle);
    expect(await supabasePrefs.save("", { theme: "dark" })).toBe(false);
    expect(getSyncDiagnostics().attentionTotal).toBe(1);
    // Drive identical 409s: the drain backs off, so force each retry
    // time into the past to re-send deterministically.
    const forceRetry = () => {
      const op = listJournalOps("user-123")?.[0];
      if (op) persistJournalOp("user-123", { ...op, next_retry_at_ms: 0 });
    };
    for (let i = 0; i < ATTENTION_PARK_AFTER; i++) {
      forceRetry();
      await retrySupabaseWrites();
    }
    const parked = listJournalOps("user-123")?.[0];
    expect(parked?.parked).toBe(true);
    expect(parked?.attentionCount).toBe(ATTENTION_PARK_AFTER);
    // Still queued (never dead-lettered, never dropped) but silent:
    // further drains send nothing for it.
    expect(pendingSupabaseWrites()).toBe(1);
    expect(Object.keys(localStorage).some((k) => k.includes("dead-letter"))).toBe(false);
    const callsAfterPark = server.calls.length;
    await retrySupabaseWrites();
    await retrySupabaseWrites();
    expect(server.calls.length).toBe(callsAfterPark);
    // A newer edit to the same row still drains normally (the parked op
    // never head-blocks the queue).
    server.heal();
    expect(supabasePrefs.saveSync("", { theme: "dark", timeframe: "1h" })).toBe(true);
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(1));
    expect(listJournalOps("user-123")?.[0]?.parked).toBe(true);
    resetRetryState();
  });

  it("a stale-base rebase parks after the generation cap (bughunt #5)", () => {
    // The live row keeps the other tab's value ({a: 3}) while the local
    // intent stays {a: 2}: every drain archives the op as stale-base and
    // the client rebases it onto the live row. Past the cap the rebased
    // intent is parked instead of rebased again.
    const receipt = (revision: number): RpcV2OpResult => ({
      table: "drawings",
      revision,
      hlc_ms: 2000,
      hlc_counter: 0,
      result: "archived-loser",
      content: { a: 3 },
      archived_reason: "stale-base",
    });
    let op: SyncOp = {
      v: 2,
      id: "op-0",
      table: "drawings",
      row_key: "drawing:EURUSD:d1",
      kind: "upsert",
      base_revision: 9,
      base_content: { a: 1 },
      new_content: { a: 2 },
      row: { id: "d1", drawing: { a: 2 } },
      hlc_ms: 1000,
      hlc_counter: 0,
      hlc_node: "test",
      enqueued_at: Date.now(),
      seq: 1,
      tab: "test",
      attempts: 0,
    };
    for (let gen = 1; gen <= REBASE_MAX_GENERATIONS; gen++) {
      const next = buildRebasedOp(op, receipt(9 + gen));
      expect(next).not.toBeNull();
      expect(next!.rebaseGeneration).toBe(gen);
      expect(next!.parked).toBeFalsy();
      expect(next!.new_content).toEqual({ a: 2 });
      op = next!;
    }
    const parked = buildRebasedOp(op, receipt(9 + REBASE_MAX_GENERATIONS + 1));
    expect(parked).not.toBeNull();
    expect(parked!.parked).toBe(true);
    expect(parked!.rebaseGeneration).toBe(REBASE_MAX_GENERATIONS + 1);
    expect(parked!.attention).toMatch(/rebase capped/);
    expect(parked!.new_content).toEqual({ a: 2 });
  });

  it("the S3 wake-at timer survives the drain result that armed it (bughunt #3)", async () => {
    signIn();
    const server = new FakeSyncServer();
    server.fail(409);
    vi.stubGlobal("fetch", server.handle);
    expect(await supabasePrefs.save("", { theme: "dark" })).toBe(false);
    expect(getSyncDiagnostics().attentionTotal).toBe(1);
    // The op is attention-blocked until its retry time, so the next
    // drain arms the wake timer for that time — and then reports the
    // drain result in the same synchronous block. The wake timer must
    // survive that report (it used to be cleared by it, so it never
    // fired and the drain never re-kicked on its own).
    await retrySupabaseWrites();
    const due = getWakeTimerDueMs();
    expect(due).not.toBeNull();
    expect(due!).toBeGreaterThan(Date.now());
    // Reset clears both timers.
    resetRetryState();
    expect(getWakeTimerDueMs()).toBeNull();
  });
});

describe("stale base merges (drawings, sync v2)", () => {
  it("a stale drawing edit merges and applies, preserving the drawing", async () => {
    signIn();
    const server = new FakeSyncServer();
    const serverDrawing = { id: "d1", type: "trendline", points: [[0, 0]] };
    server.seed("drawings", { user_id: "user-123", symbol: "BTCUSD", timeframe: "15m", drawing_id: "d1", drawing: serverDrawing, revision: 9, deleted_at: null }, 9, { ms: 1000, counter: 0, node: "other" });
    vi.stubGlobal("fetch", server.handle);
    const queued = { id: "d1", type: "trendline", points: [[0, 0], [1, 1]] };
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: queued }] as never)).toBe(true);
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(Object.keys(localStorage).some((k) => k.includes("dead-letter"))).toBe(false);
    const row = server.getRow("drawings", "drawing:BTCUSD:d1")!;
    expect(row.revision).toBe(10);
    expect(row.row.drawing).toEqual(queued);
  });

  it("a live edit is never applied over a remote tombstone (delete-wins, archived for review)", async () => {
    signIn();
    const server = new FakeSyncServer();
    server.seed("drawings", { user_id: "user-123", symbol: "BTCUSD", timeframe: "15m", drawing_id: "d1", drawing: { id: "d1" }, revision: 9, deleted_at: "2026-12-01T00:00:00.000Z" }, 9, { ms: 1000, counter: 0, node: "other" });
    vi.stubGlobal("fetch", server.handle);
    // A stale live edit for the deleted drawing: the op acks as
    // archived-loser (the edit is preserved for review, not applied),
    // and the tombstone stays.
    expect(await supabaseDrawings.upsert("BTCUSD", "15m", { id: "d1", type: "trendline" } as never)).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(server.getRow("drawings", "drawing:BTCUSD:d1")!.row.deleted_at).toBeTruthy();
    const preserved = listPreserved();
    expect(preserved).toHaveLength(1);
    expect(preserved[0]!.reason).toBe("edit-vs-delete");
  });
});
