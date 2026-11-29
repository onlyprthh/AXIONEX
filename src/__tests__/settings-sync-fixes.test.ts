import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  listDeadLetters,
  pendingSupabaseWrites,
  resetRetryState,
  retrySupabaseWrites,
  supabaseDrawings,
} from "../services/supabase.ts";
import { bumpRevision, currentRevision, drawingScope, getPending, getWritten, recordPending, recordWritten, clearPending } from "../services/revisions.ts";
import { getConflicts, recordConflict } from "../services/persistence.ts";
import { mergePreferenceSnapshots, useSupabasePrefsSync } from "../hooks/useSupabasePrefsSync.ts";
import { getChartPreferencesFromStorage, updateChartPreferences } from "../hooks/useChartPreferences.ts";
import { installLocksMock } from "./locks-mock.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

const REF = "sgnnvnvejarygpzydaqk";

function fakeJwt(sub: string): string {
  const payload = btoa(JSON.stringify({ sub })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `header.${payload}.signature`;
}

function signIn(userId = "user-123") {
  vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
  localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ access_token: fakeJwt(userId) }));
}

afterEach(async () => {
  // Let any in-flight drain chain settle (it schedules backoff timers on
  // failure), then clear the retry state so no timer fires into the next
  // test with a different fetch stub.
  await new Promise((r) => setTimeout(r, 0));
  resetRetryState();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllTimers();
});

const d1: DrawingLine = { id: "d1", type: "trendline", price: 100, time: 1000, price2: 101, time2: 2000, color: "#2962ff" } as DrawingLine;
const SCOPE = drawingScope("FX:EURUSD", "d1");

describe("drain-ack baselines (M6-sync)", () => {
  it("a DB-acked write stamps the written baseline; a failed write stamps nothing", async () => {
    installLocksMock();
    signIn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] }));
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1, 1)).toBe(true);
    expect(getWritten(SCOPE)).toMatchObject({ revision: 1, hash: JSON.stringify(d1) });
    expect(getPending(SCOPE)).toBeNull();
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("retains a database-accepted operation until its local acknowledgement is durable", async () => {
    installLocksMock();
    signIn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] }));
    const set = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key.endsWith("nexus:revisions:written:v1")) throw new DOMException("Fixture quota exhausted", "QuotaExceededError");
      set(key, value);
    });
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1, 1)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getWritten(SCOPE)).toBeNull();
    expect(getPending(SCOPE)?.revision).toBe(1);

    write.mockRestore();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(getWritten(SCOPE)?.revision).toBe(1);
    expect(getPending(SCOPE)).toBeNull();
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("a failed write leaves no written baseline; the retry loop's ack stamps it", async () => {
    installLocksMock();
    signIn();
    let fail = true;
    vi.stubGlobal("fetch", vi.fn(async () =>
      (fail
        ? { ok: false, status: 500, json: async () => ({}) }
        : { ok: true, status: 200, json: async () => [] }),
    ));
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1, 1)).toBe(false);
    expect(getWritten(SCOPE)).toBeNull();
    expect(pendingSupabaseWrites()).toBe(1);
    fail = false;
    expect(await retrySupabaseWrites()).toBe(true);
    expect(getWritten(SCOPE)).toMatchObject({ revision: 1, hash: JSON.stringify(d1) });
    expect(getPending(SCOPE)).toBeNull();
    expect(pendingSupabaseWrites()).toBe(0);
  });
});

describe("409 reconciliation without lost updates (M9)", () => {
  function fetch409(getRows: () => unknown[]) {
    return vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "GET") return { ok: true, json: async () => getRows() };
      return { ok: false, status: 409, json: async () => ({}) };
    });
  }

  it("cloud already holds the queued content: the entry is acked, never dead-lettered", async () => {
    installLocksMock();
    signIn();
    vi.stubGlobal("fetch", fetch409(() => [{ user_id: "user-123", symbol: "FX:EURUSD", timeframe: "1h", drawing_id: "d1", drawing: d1, revision: 7, deleted_at: null }]));
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1, 1)).toBe(true);
    expect(listDeadLetters()).toEqual([]);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(getWritten(SCOPE)).toMatchObject({ revision: 7, hash: JSON.stringify(d1) });
    expect(currentRevision(SCOPE)).toBe(7);
  });

  it("cloud holds different content: do not silently overwrite it", async () => {
    installLocksMock();
    signIn();
    const rev = bumpRevision(SCOPE);
    const posts: Array<Record<string, unknown>> = [];
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "GET") {
        return { ok: true, json: async () => [{ drawing_id: "d1", drawing: { ...d1, color: "#0000ff" }, revision: 9, deleted_at: null }] };
      }
      calls += 1;
      posts.push(JSON.parse(init?.body as string)[0] as Record<string, unknown>);
      if (calls === 1) return { ok: false, status: 409, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => [] };
    }));
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1, rev)).toBe(false);
    expect(calls).toBe(1);
    expect(posts[0]?.revision).toBe(rev);
    expect(currentRevision(SCOPE)).toBe(rev);
    expect(listDeadLetters()).toEqual([]);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getWritten(SCOPE)).toBeNull();
    expect(getPending(SCOPE)?.revision).toBe(rev);
  });

  it("a conflicting 409 retains its unacknowledged mutation for recovery", async () => {
    installLocksMock();
    signIn();
    vi.stubGlobal("fetch", fetch409(() => [{ drawing_id: "d1", drawing: { ...d1, color: "#0000ff" }, revision: 9, deleted_at: null }]));
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1, 1)).toBe(false);
    expect(listDeadLetters()).toEqual([]);
    expect(pendingSupabaseWrites()).toBe(1);
  });
});

describe("outbox capacity and loss prevention (M8)", () => {
  it("retries a drawing batch rejected for size as smaller durable requests", async () => {
    installLocksMock();
    signIn();
    const delivered: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const rows: { drawing_id: string }[] = JSON.parse(String(init.body));
      if (rows.length > 1) return { ok: false, status: 413 };
      delivered.push(rows[0]!.drawing_id);
      return { ok: true, status: 200, json: async () => [] };
    }));
    expect(await supabaseDrawings.upsertMany("FX:EURUSD", "1h", [
      { drawing: d1, revision: 1 }, { drawing: { ...d1, id: "d2" }, revision: 1 },
    ])).toBe(true);
    expect(delivered).toEqual(["d1", "d2"]);
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("accepts more than 256 offline writes and preserves them when browser storage is exhausted", () => {
    installLocksMock();
    signIn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    const pending = 300;
    for (let i = 0; i < pending; i++) {
      const drawing = { ...d1, id: `d${i}` };
      expect(supabaseDrawings.upsertManySync("FX:EURUSD", "1h", [{ drawing, revision: 1 }])).toBe(true);
    }
    const snapshot = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
      .filter((key): key is string => !!key?.includes(":entry:"))
      .map((key) => [key, localStorage.getItem(key)]);
    const originalEntries = snapshot();
    const set = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key.includes(":entry:")) throw new DOMException("Fixture quota exhausted", "QuotaExceededError");
      set(key, value);
    });
    expect(supabaseDrawings.upsertManySync("FX:EURUSD", "1h", [{ drawing: d1, revision: 2 }])).toBe(false);
    expect(pendingSupabaseWrites()).toBe(pending);
    expect(snapshot()).toEqual(originalEntries);
  });

});

describe("conflict registry (L11)", () => {
  it("re-recording a conflict keeps the earliest preserved local and refreshes the remote", () => {
    recordConflict("drawings", "d1", { id: "d1", color: "red" }, { id: "d1", color: "blue" }, 1, 2, { symbol: "FX:EURUSD" });
    recordConflict("drawings", "d1", { id: "d1", color: "green" }, { id: "d1", color: "yellow" }, 1, 3, { symbol: "FX:EURUSD" });
    const conflicts = getConflicts().filter((c) => c.table === "drawings" && c.key === "d1");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.local).toEqual({ id: "d1", color: "red" });
    expect(conflicts[0]?.remote).toEqual({ id: "d1", color: "yellow" });
    expect(conflicts[0]?.remoteRevision).toBe(3);
  });
});

describe("prefs restore retry (L6)", () => {
  it("a local change mid-load retries the merge once instead of aborting", async () => {
    installLocksMock();
    signIn();
    const remoteRow = [{ prefs: { stayInDrawingMode: false, cursorMode: "dot" }, revision: 5, deleted_at: null }];
    let resolveLoad!: (value: unknown) => void;
    const loadGate = new Promise<unknown>((resolve) => { resolveLoad = resolve; });
    let loadCalls = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/chart_preferences?")) {
        loadCalls += 1;
        if (loadCalls === 1) return loadGate;
        return { ok: true, json: async () => remoteRow };
      }
      return { ok: true, json: async () => [] };
    });
    vi.stubGlobal("fetch", fetchMock);
    const hook = renderHook(() => useSupabasePrefsSync());
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // Local prefs change while the first load is still in flight.
    act(() => updateChartPreferences({ stayInDrawingMode: true }));
    expect(getChartPreferencesFromStorage().stayInDrawingMode).toBe(true);
    resolveLoad({ ok: true, json: async () => remoteRow });
    // The retry (500 ms after the stale attempt) re-loads and applies the
    // remote values instead of leaving the local edit unmerged.
    await waitFor(() => expect(loadCalls).toBe(2), { timeout: 5000 });
    await waitFor(() => expect(getChartPreferencesFromStorage().stayInDrawingMode).toBe(false), { timeout: 5000 });
    expect(getChartPreferencesFromStorage().cursorMode).toBe("dot");
    expect(getConflicts()).toEqual([]);
    hook.unmount();
  });
});


describe("revision isolation", () => {
  it("an older acknowledgement cannot erase a newer pending edit or downgrade the acknowledged revision", () => {
    signIn();
    recordPending(SCOPE, 3, { ...d1, color: "red" });
    recordWritten(SCOPE, 2, d1);
    clearPending(SCOPE, 2);
    expect(getPending(SCOPE)?.revision).toBe(3);
    recordWritten(SCOPE, 1, d1);
    expect(getWritten(SCOPE)?.revision).toBe(2);
    signIn("other-user");
    expect(getPending(SCOPE)).toBeNull();
    expect(getWritten(SCOPE)).toBeNull();
  });
});


describe("independent preference edits",()=>{
  it("merges independent settings and drawing tool defaults without a conflict",()=>{
    const base={cursorMode:"cross",showGrid:true,drawingDefaults:JSON.stringify({trendline:{width:1},rectangle:{width:1}})};
    const local={...base,showGrid:false,drawingDefaults:JSON.stringify({trendline:{width:0.5},rectangle:{width:1}})};
    const remote={...base,cursorMode:"dot",drawingDefaults:JSON.stringify({trendline:{width:1},rectangle:{width:0.75}})};
    const outcome=mergePreferenceSnapshots(base,local,remote);
    expect(outcome.conflicts).toEqual([]);
    expect(outcome.upload).toBe(true);
    expect(outcome.merged).toMatchObject({cursorMode:"dot",showGrid:false});
    expect(JSON.parse(outcome.merged.drawingDefaults as string)).toEqual({trendline:{width:0.5},rectangle:{width:0.75}});
  });
  it("preserves a real same-field conflict rather than silently claiming success",()=>{
    const result=mergePreferenceSnapshots({cursorMode:"cross"},{cursorMode:"dot"},{cursorMode:"arrow"});
    expect(result.conflicts).toEqual(["cursorMode"]);
  });
});
