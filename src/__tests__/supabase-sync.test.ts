import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canSyncToSupabase,
  getSupabaseUserId,
  isSupabaseConfigured,
  outboxKeyFor,
  pendingSupabaseWrites,
  retrySupabaseWrites,
  supabaseDrawings,
  supabasePrefs,
} from "../services/supabase.ts";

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
    const rows = JSON.parse(localStorage.getItem(outboxKeyFor("user-123")) ?? "[]") as Array<{ path: string; method: string; body?: string }>;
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
