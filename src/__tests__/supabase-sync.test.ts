import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canSyncToSupabase,
  getSupabaseUserId,
  isSupabaseConfigured,
  listDeadLetters,
  outboxKeyFor,
  pendingSupabaseWrites,
  retrySupabaseWrites,
  supabaseDrawings,
  supabasePrefs,
  supabaseRows,
} from "../services/supabase.ts";
import { getTableAck } from "../services/syncDiagnostics.ts";
import { currentRevision, prefsScope } from "../services/revisions.ts";
import { installLocksMock, removeLocksMock } from "./locks-mock.ts";

const REF = "sgnnvnvejarygpzydaqk";

function fakeJwt(sub: string): string {
  const payload = btoa(JSON.stringify({ sub })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `header.${payload}.signature`;
}

afterEach(() => {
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
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    localStorage.setItem("sb-" + REF + "-auth-token", JSON.stringify({ access_token: fakeJwt("user-123") }));
    let release!: (value: unknown) => void;
    const first = new Promise((resolve) => { release = resolve; });
    const fetchMock = vi.fn().mockReturnValueOnce(first).mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    const write = supabaseDrawings.upsert("FX:EURUSD", "1h", { id: "d1" } as never);
    const remove = supabaseDrawings.remove("FX:EURUSD", "d1", 2);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    release({ ok: true, json: async () => [] });
    expect(await write).toBe(true);
    expect(await remove).toBe(true);
    expect(fetchMock.mock.calls.map((call) => call[1].method)).toEqual(["POST", "POST"]);
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)[0].deleted_at).toBeTruthy();
  });
  it("writes a batch with one authenticated database request", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    localStorage.setItem("sb-" + REF + "-auth-token", JSON.stringify({ access_token: fakeJwt("user-123") }));
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);

    expect(await supabaseDrawings.upsertMany("FX:EURUSD", "1h", [{ drawing: { id: "d1" }, revision: 1 }, { drawing: { id: "d2" }, revision: 2 }] as never)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual([
      expect.objectContaining({ user_id: "user-123", symbol: "FX:EURUSD", drawing_id: "d1", revision: 1, deleted_at: null }),
      expect.objectContaining({ user_id: "user-123", symbol: "FX:EURUSD", drawing_id: "d2", revision: 2, deleted_at: null }),
    ]);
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
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    localStorage.setItem("sb-" + REF + "-auth-token", JSON.stringify({ access_token: fakeJwt("recover-user") }));
    const fetchMock = vi.fn().mockResolvedValueOnce({ok:false,status:503}).mockResolvedValue({ok:true,json:async()=>[]});
    vi.stubGlobal("fetch", fetchMock);
    expect(await supabaseDrawings.upsert("FX:EURUSD","1h",{id:"d1"} as never)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(await supabaseDrawings.remove("FX:EURUSD","d1", 2)).toBe(true);
    expect(fetchMock.mock.calls.map(c=>c[1].method)).toEqual(["POST","POST","POST"]);
    expect(pendingSupabaseWrites()).toBe(0);
  });
  it("retries only the signed-in account's journal", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    const key="sb-" + REF + "-auth-token";
    localStorage.setItem(key, JSON.stringify({access_token:fakeJwt("first-user")}));
    const fetchMock=vi.fn().mockResolvedValueOnce({ok:false,status:503}).mockResolvedValue({ok:true,json:async()=>[]});
    vi.stubGlobal("fetch",fetchMock);
    await supabaseDrawings.remove("FX:EURUSD","d1", 2);
    localStorage.setItem(key, JSON.stringify({access_token:fakeJwt("second-user")}));
    expect(pendingSupabaseWrites()).toBe(0);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    localStorage.setItem(key, JSON.stringify({access_token:fakeJwt("first-user")}));
    expect(await retrySupabaseWrites()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("synchronous unload enqueue (G4)", () => {
  function signIn() {
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    localStorage.setItem("sb-" + REF + "-auth-token", JSON.stringify({ access_token: fakeJwt("user-123") }));
  }

  it("persists a drawing write synchronously, before any fetch runs", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    // The call returns a plain boolean, not a promise: nothing async has
    // run yet, so this is safe on pagehide/beforeunload, where the async
    // queueWrite can be discarded before its lock callback runs.
    const queued = supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d1" }, revision: 1 }] as never);
    expect(queued).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(pendingSupabaseWrites()).toBe(1);
    // Per-entry keys (Issue #19): each entry lives under its own key.
    const prefix = outboxKeyFor("user-123") + ":entry:";
    const rows: Array<{ path: string; method: string; body?: string }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      if (key.startsWith(prefix)) rows.push(JSON.parse(localStorage.getItem(key)!) as { path: string; method: string; body?: string });
    }
    expect(rows).toHaveLength(1);
    expect(rows[0]!.path).toBe("/drawings?on_conflict=user_id,symbol,drawing_id");
    expect(rows[0]!.method).toBe("POST");
    expect(JSON.parse(rows[0]!.body ?? "[]")[0]).toEqual(
      expect.objectContaining({ user_id: "user-123", symbol: "BTCUSD", drawing_id: "d1", revision: 1, deleted_at: null }),
    );
    // A second sync enqueue appends instead of clobbering the first.
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d2" }, revision: 1 }] as never)).toBe(true);
    expect(pendingSupabaseWrites()).toBe(2);
    // Let the best-effort drain finish so its fetch calls cannot leak
    // into the next test's stubbed fetch.
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("persists a prefs write synchronously and drains it best-effort", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    expect(supabasePrefs.saveSync("", { colorByPreviousClose: true }, 2)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(pendingSupabaseWrites()).toBe(1);
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toContain("/chart_preferences?on_conflict=user_id,symbol");
  });

  it("is a no-op without a signed-in owner", () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d1" }, revision: 1 }] as never)).toBe(false);
    expect(supabasePrefs.saveSync("", {}, 1)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(0);
  });
});

describe("per-entry outbox (Issue #19)", () => {
  function signIn() {
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    localStorage.setItem("sb-" + REF + "-auth-token", JSON.stringify({ access_token: fakeJwt("user-123") }));
  }

  it("two interleaved sync enqueues never lose an entry (single setItem per append)", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    const setItem = vi.spyOn(window.localStorage, "setItem");
    const getItem = vi.spyOn(window.localStorage, "getItem");
    const prefix = outboxKeyFor("user-123") + ":entry:";
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d1" }, revision: 1 }] as never)).toBe(true);
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d2" }, revision: 1 }] as never)).toBe(true);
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
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a sync-enqueued write drained by a fresh page still records ack latency", async () => {
    signIn();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => [] })
      .mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d1" }, revision: 1 }] as never)).toBe(true);
    // The best-effort drain fails (503) and the entry stays queued.
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(pendingSupabaseWrites()).toBe(1);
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
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    const restoreLocks = installLocksMock();
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d1" }, revision: 1 }] as never)).toBe(true);
    // Two concurrent drains: the drain lock serialises them, so the
    // entry is POSTed once (the second drain finds an empty outbox).
    await Promise.all([retrySupabaseWrites(), retrySupabaseWrites()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(pendingSupabaseWrites()).toBe(0);
    restoreLocks();
    // The locks-mock restore unstubs ALL globals, including the fetch
    // stub — put it back before the second half.
    vi.stubGlobal("fetch", fetchMock);

    // No Web Locks: two separate module instances (two tabs) can both
    // read the same head and POST it — but the bodies must be identical
    // (idempotent merge-duplicates upsert), never a loss or resurrection.
    // The second tab is the statically imported module: it is a distinct
    // instance (own writeTails) from the fresh dynamic import below.
    removeLocksMock();
    vi.resetModules();
    const tabA = await import("../services/supabase.ts");
    fetchMock.mockClear();
    expect(tabA.supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: { id: "d2" }, revision: 1 }] as never)).toBe(true);
    await Promise.all([tabA.retrySupabaseWrites(), retrySupabaseWrites()]);
    const bodies = fetchMock.mock.calls.map((c) => c[1].body as string);
    expect(bodies.length).toBeGreaterThanOrEqual(1);
    expect(new Set(bodies).size).toBe(1);
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("legacy single-array outbox migrates exactly once and is never double-counted", async () => {
    signIn();
    const legacy = [
      { id: "e1", path: "/drawings?on_conflict=user_id,symbol,drawing_id", method: "POST", body: "[]" },
      { id: "e2", path: "/drawings?on_conflict=user_id,symbol,drawing_id", method: "POST", body: "[]" },
    ];
    localStorage.setItem(outboxKeyFor("user-123"), JSON.stringify(legacy));
    expect(pendingSupabaseWrites()).toBe(2);
    expect(localStorage.getItem(outboxKeyFor("user-123"))).toBe(JSON.stringify(legacy));
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    await Promise.all([retrySupabaseWrites(), retrySupabaseWrites()]);
    expect(localStorage.getItem(outboxKeyFor("user-123"))).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("concurrent dead-lettering of two entries loses neither", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    await supabaseDrawings.upsert("BTCUSD", "15m", { id: "d1" } as never);
    await supabaseDrawings.upsert("BTCUSD", "15m", { id: "d2" } as never);
    // Each drain attempt advances one entry's failure count; after five
    // permanent failures an entry is dead-lettered and the queue moves on.
    for (let i = 0; i < 12 && listDeadLetters().length < 2; i++) {
      await retrySupabaseWrites();
    }
    expect(listDeadLetters()).toHaveLength(2);
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("ack-ledger updates for two tables do not clobber each other", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    const [a, b] = await Promise.all([
      supabaseDrawings.upsert("BTCUSD", "15m", { id: "d1" } as never),
      supabaseRows.upsert("watchlist_favorites", [{ name: "f1" }], "user_id,name"),
    ]);
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(getTableAck("drawings").acks).toBe(1);
    expect(getTableAck("watchlist_favorites").acks).toBe(1);
  });
});

describe("stale-revision heal (chart_preferences 409)", () => {
  function signIn() {
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    localStorage.setItem("sb-" + REF + "-auth-token", JSON.stringify({ access_token: fakeJwt("user-123") }));
  }

  /** A stateful relay stand-in: the server accepts only revisions above
   * its current one (the nexus_guard_sync_revision trigger) and reports
   * its current revision on reads. */
  function serverMock(serverPrefs: Record<string, unknown>, initialRevision: number) {
    let serverRev = initialRevision;
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === "GET") {
        return { ok: true, json: async () => [{ user_id: "user-123", symbol: "", prefs: serverPrefs, revision: serverRev, deleted_at: null }] };
      }
      const body = JSON.parse(String(init.body ?? "{}")) as { revision?: unknown };
      if (typeof body.revision === "number" && body.revision > serverRev) {
        serverRev = body.revision;
        return { ok: true, json: async () => [] };
      }
      return { ok: false, status: 409, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock);
    return { fetchMock, getServerRev: () => serverRev };
  }

  it("a prefs write stamped below the server revision heals and applies instead of dead-lettering", async () => {
    signIn();
    const { fetchMock } = serverMock({ theme: "light" }, 187);
    // The local counter fell behind (server 187); this write stamps 180.
    expect(supabasePrefs.saveSync("", { theme: "dark" }, 180)).toBe(true);
    expect(pendingSupabaseWrites()).toBe(1);
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(listDeadLetters()).toHaveLength(0);
    const posts = fetchMock.mock.calls.filter((c) => c[1].method === "POST");
    const gets = fetchMock.mock.calls.filter((c) => c[1].method === "GET");
    // First POST 409s (stale stamp), the heal re-reads the server
    // revision, then the same content retries with a fresh stamp.
    expect(posts.map((c) => JSON.parse(c[1].body as string).revision)).toEqual([180, 188]);
    expect(gets).toHaveLength(2); // verifyAlreadyApplied + heal re-read
    const healedBody = JSON.parse(posts[1]![1].body as string);
    expect(healedBody.prefs).toEqual({ theme: "dark" }); // content preserved
    expect(healedBody.symbol).toBe("");
    // The local counter is corrected to the server revision + 1.
    expect(currentRevision(prefsScope(""))).toBe(188);
  });

  it("a stale head entry does not block the queue behind it", async () => {
    signIn();
    const { fetchMock } = serverMock({ theme: "light" }, 187);
    expect(supabasePrefs.saveSync("", { theme: "dark" }, 180)).toBe(true);
    expect(supabasePrefs.saveSync("", { theme: "dark", timeframe: "1h" }, 189)).toBe(true);
    expect(pendingSupabaseWrites()).toBe(2);
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(listDeadLetters()).toHaveLength(0);
    const posts = fetchMock.mock.calls.filter((c) => c[1].method === "POST");
    // Head heals 180 → 190 and applies; the entry behind it was stamped
    // 189, so it 409s against the moved server and heals 189 → 191.
    // Both drain in the same pass instead of burning five failures each.
    expect(posts.map((c) => JSON.parse(c[1].body as string).revision)).toEqual([180, 190, 189, 191]);
    expect(JSON.parse(posts[1]![1].body as string).prefs).toEqual({ theme: "dark" });
    expect(JSON.parse(posts[3]![1].body as string).prefs).toEqual({ theme: "dark", timeframe: "1h" });
    expect(currentRevision(prefsScope(""))).toBe(191);
  });

  it("a 409 whose stamp is already ahead of the server is not healed", async () => {
    signIn();
    // A 409 from a cause other than the revision trigger (the trigger
    // itself would have accepted revision 10 over server revision 5).
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === "GET") {
        return { ok: true, json: async () => [{ user_id: "user-123", symbol: "", prefs: { theme: "light" }, revision: 5, deleted_at: null }] };
      }
      return { ok: false, status: 409, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await supabasePrefs.save("", { theme: "dark" }, 10)).toBe(false);
    for (let i = 0; i < 12 && listDeadLetters().length < 1; i++) {
      await retrySupabaseWrites();
    }
    expect(listDeadLetters()).toHaveLength(1);
    expect(pendingSupabaseWrites()).toBe(0);
    const posts = fetchMock.mock.calls.filter((c) => c[1].method === "POST");
    expect(posts.length).toBeGreaterThanOrEqual(5);
    expect(posts.every((c) => JSON.parse(c[1].body as string).revision === 10)).toBe(true);
  });
});

describe("stale-revision heal (drawings 409)", () => {
  function signIn() {
    vi.stubEnv("VITE_SUPABASE_URL", "https://" + REF + ".supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    localStorage.setItem("sb-" + REF + "-auth-token", JSON.stringify({ access_token: fakeJwt("user-123") }));
  }

  it("a stale drawing edit heals and applies, preserving the drawing", async () => {
    signIn();
    let serverRev = 9;
    const serverDrawing = { id: "d1", type: "trendline", points: [[0, 0]] };
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === "GET") {
        return { ok: true, json: async () => [{ user_id: "user-123", symbol: "BTCUSD", timeframe: "15m", drawing_id: "d1", drawing: serverDrawing, revision: serverRev, deleted_at: null }] };
      }
      const rows = JSON.parse(String(init.body ?? "[]")) as Array<{ revision?: unknown }>;
      const rev = rows[0]?.revision;
      if (typeof rev === "number" && rev > serverRev) {
        serverRev = rev;
        return { ok: true, json: async () => [] };
      }
      return { ok: false, status: 409, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock);
    const queued = { id: "d1", type: "trendline", points: [[0, 0], [1, 1]] };
    expect(supabaseDrawings.upsertManySync("BTCUSD", "15m", [{ drawing: queued, revision: 3 }] as never)).toBe(true);
    await vi.waitFor(() => expect(pendingSupabaseWrites()).toBe(0));
    expect(listDeadLetters()).toHaveLength(0);
    const posts = fetchMock.mock.calls.filter((c) => c[1].method === "POST");
    expect(posts.map((c) => JSON.parse(c[1].body as string)[0].revision)).toEqual([3, 10]);
    expect(JSON.parse(posts[1]![1].body as string)[0].drawing).toEqual(queued);
  });

  it("a live edit is never re-stamped over a remote tombstone (delete-wins)", async () => {
    signIn();
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === "GET") {
        // The drawing was deleted elsewhere (tombstoned at revision 9).
        return { ok: true, json: async () => [{ user_id: "user-123", symbol: "BTCUSD", timeframe: "15m", drawing_id: "d1", drawing: { id: "d1" }, revision: 9, deleted_at: "2026-12-01T00:00:00.000Z" }] };
      }
      return { ok: false, status: 409, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock);
    // A stale live edit (revision 3) for the deleted drawing.
    expect(await supabaseDrawings.upsert("BTCUSD", "15m", { id: "d1", type: "trendline" } as never, 3)).toBe(false);
    for (let i = 0; i < 12 && listDeadLetters().length < 1; i++) {
      await retrySupabaseWrites();
    }
    expect(listDeadLetters()).toHaveLength(1);
    expect(pendingSupabaseWrites()).toBe(0);
    const posts = fetchMock.mock.calls.filter((c) => c[1].method === "POST");
    expect(posts.length).toBeGreaterThanOrEqual(5);
    expect(posts.every((c) => JSON.parse(c[1].body as string)[0].revision === 3)).toBe(true);
  });
});
