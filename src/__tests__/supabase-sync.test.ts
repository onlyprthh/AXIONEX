import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canSyncToSupabase,
  getSupabaseUserId,
  isSupabaseConfigured,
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
    expect(drawings).toEqual([{ id: "d1", type: "trendline" }]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(`${REF}.supabase.co/rest/v1/drawings?`);
    expect(url).toContain("user_id=eq.user-123");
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
    const remove = supabaseDrawings.remove("FX:EURUSD", "d1");
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release({ ok: true, json: async () => [] });
    expect(await write).toBe(true);
    expect(await remove).toBe(true);
    expect(fetchMock.mock.calls.map((call) => call[1].method)).toEqual(["POST", "DELETE"]);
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
