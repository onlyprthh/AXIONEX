import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  getLastSessionRefresh,
  isPrefsHydrated,
  markPrefsHydrated,
  pendingSupabaseWrites,
  pendingOpsForScope,
  queueAtomicMutations,
  registerPrefsSnapshotProvider,
  registerSessionRefresher,
  resetPrefsHydratedForTests,
  resetRetryState,
  retrySupabaseWrites,
  supabaseDrawings,
} from "../services/supabase.ts";
import { drawingScope, getBaselineRevision, getWritten, prefsScope, recordBaseline, recordWritten } from "../services/revisions.ts";
import { resetDiagnosticHistory, getDiagnosticResetAt } from "../services/persistence.ts";
import { listPreserved, listPreservedPending, recordPreserved, dismissPreserved, markPreservedRestored } from "../services/sync/preserved.ts";
import { getSyncDiagnostics } from "../services/syncDiagnostics.ts";
import { mergePreferenceSnapshots, preferenceEditBase, useSupabasePrefsSync } from "../hooks/useSupabasePrefsSync.ts";
import { deriveSyncStatus } from "../hooks/useSyncStatus.ts";
import { legacyFavoritePatch, storedFavorites, hasStoredPreferenceDifference } from "../hooks/useChartPreferences.ts";
import { getChartPreferencesFromStorage, updateChartPreferences } from "../hooks/useChartPreferences.ts";
import { installLocksMock } from "./locks-mock.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import * as sync from "../services/supabase.ts";
import { flushWorkspace } from "../lib/workspace-flush.ts";
import { FakeSyncServer } from "./sync-v2-fake-server.ts";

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
  // The prefs-hydration flag is page-lifetime module state: a test that
  // resolves the mount pull sets it, and the next test must start
  // unhydrated or the drain gate would be open from the start.
  resetPrefsHydratedForTests();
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
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1)).toBe(true);
    expect(getWritten(SCOPE)).toMatchObject({ revision: 1, hash: JSON.stringify(d1) });
    expect(pendingOpsForScope(SCOPE)).toEqual([]);
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("retains a database-accepted operation until its local acknowledgement is durable", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const set = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key.endsWith("nexus:sync:base:v1:drawing:FX:EURUSD:d1")) throw new DOMException("Fixture quota exhausted", "QuotaExceededError");
      set(key, value);
    });
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getWritten(SCOPE)).toBeNull();
    expect(pendingOpsForScope(SCOPE)).toHaveLength(1);

    write.mockRestore();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(getWritten(SCOPE)?.revision).toBe(1);
    expect(pendingOpsForScope(SCOPE)).toEqual([]);
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("a failed write leaves no written baseline; the retry loop's ack stamps it", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    server.fail(500);
    vi.stubGlobal("fetch", server.handle);
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1)).toBe(false);
    expect(getWritten(SCOPE)).toBeNull();
    expect(pendingSupabaseWrites()).toBe(1);
    server.heal();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(getWritten(SCOPE)).toMatchObject({ revision: 1, hash: JSON.stringify(d1) });
    expect(pendingOpsForScope(SCOPE)).toEqual([]);
    expect(pendingSupabaseWrites()).toBe(0);
  });
});

describe("stale-base merge without lost updates (M9)", () => {
  it("cloud already holds the queued content: the entry is acked, never dropped", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    server.seed("drawings", { user_id: "user-123", symbol: "FX:EURUSD", timeframe: "1h", drawing_id: "d1", drawing: d1 }, 7, { ms: 1000, counter: 0, node: "seed" });
    vi.stubGlobal("fetch", server.handle);
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1)).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(getWritten(SCOPE)).toMatchObject({ revision: 7, hash: JSON.stringify(d1) });
    expect(getBaselineRevision(SCOPE)).toBe(7);
    expect(listPreserved()).toEqual([]);
  });

  it("acknowledges an already-applied tombstone without retrying or resurrecting it", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    server.seed("drawings", { user_id: "user-123", symbol: "FX:EURUSD", timeframe: "1h", drawing_id: "d1", drawing: d1, deleted_at: "2026-11-29T00:00:00Z" }, 7, { ms: 1000, counter: 0, node: "seed" });
    vi.stubGlobal("fetch", server.handle);
    expect(await supabaseDrawings.remove("FX:EURUSD", "d1", d1, "1h")).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(getBaselineRevision(SCOPE)).toBe(7);
    expect(listPreserved()).toEqual([]);
  });

  it("cloud holds different content: the newer-HLC cloud version wins and the local edit is preserved, not overwritten", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    const remote = { ...d1, color: "#0000ff" };
    server.seed("drawings", { user_id: "user-123", symbol: "FX:EURUSD", timeframe: "1h", drawing_id: "d1", drawing: remote }, 9, { ms: Date.now() + 60000, counter: 0, node: "other" });
    vi.stubGlobal("fetch", server.handle);
    // The op acks as archived-loser: the cloud row is NOT overwritten.
    // No baseline (base_uncertain): the colour field goes to the newer
    // HLC and the local red is archived with 'dead-letter-replay'
    // provenance — the op overwrote a field it never saw. The full
    // losing drawing is archived (field_key 'color'), so
    // Restore-as-copy can re-insert it.
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1)).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(server.getRow("drawings", "drawing:FX:EURUSD:d1")?.row.drawing).toEqual(remote);
    expect(getWritten(SCOPE)).toMatchObject({ revision: 9, hash: JSON.stringify(remote) });
    const preserved = listPreserved();
    expect(preserved).toHaveLength(1);
    expect(preserved[0]).toMatchObject({ table: "drawings", reason: "dead-letter-replay", field_key: "color", local_content: d1 });
  });

  it("an attention 409 keeps the op queued for review, never dropped", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    server.fail(409);
    vi.stubGlobal("fetch", server.handle);
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getSyncDiagnostics().attentionTotal).toBe(1);
    expect(listPreserved()).toEqual([]);
  });
});

describe("outbox capacity and loss prevention (M8)", () => {
  it("accepts a large offline queue and preserves all prior entries on real quota refusal", () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    for (let i = 0; i < 300; i++) {
      const drawing = { ...d1, id: `d${i}` };
      expect(supabaseDrawings.upsertManySync("FX:EURUSD", "1h", [{ drawing }])).toBe(true);
    }
    expect(pendingSupabaseWrites()).toBe(300);
    const snapshot = () => safeStorage.keys().filter(key => key.includes(":entry:")).sort()
      .map(key => [key, localStorage.getItem(key)]);
    const before = snapshot();
    expect(before).toHaveLength(300);
    const set = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key.includes(":entry:")) throw new DOMException("Storage full", "QuotaExceededError");
      set(key, value);
    });
    expect(supabaseDrawings.upsertManySync("FX:EURUSD", "1h", [{ drawing: { ...d1, id: "d0", price: 999 } }])).toBe(false);
    expect(pendingSupabaseWrites()).toBe(300);
    expect(snapshot()).toEqual(before);
  });

  it("a server-rejected 413 for one op drops neither drawing", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    let calls = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("/rpc/axionex_commit_mutations_v2") && (init?.method ?? "GET") === "POST") {
        calls++;
        if (calls === 1) return { ok: false, status: 413, json: async () => ({}) };
      }
      return server.handle(url, init);
    });
    // The drain returns false while the 413 op remains — but d2 acks.
    expect(await supabaseDrawings.upsertMany("FX:EURUSD", "1h", [
      { drawing: d1 }, { drawing: { ...d1, id: "d2" } },
    ])).toBe(false);
    expect(server.getRow("drawings", "drawing:FX:EURUSD:d2")).not.toBeNull();
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getSyncDiagnostics().attentionTotal).toBe(1);
    expect(listPreserved()).toEqual([]);
  });
});

describe("preserved archive (L11)", () => {
  it("resetting diagnostics keeps baselines, pending writes and preserved entries", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    recordPreserved({
      id: "conflict-1", table: "drawings", row_key: "drawing:FX:EURUSD:d1", field_key: null,
      local_content: d1, remote_content: { ...d1, color: "red" }, base_content: d1,
      local_revision: 1, remote_revision: 2, reason: "same-row-both-edited",
      created_at: new Date().toISOString(),
    });
    recordWritten(SCOPE, 2, d1);
    expect(supabaseDrawings.upsertManySync("FX:EURUSD", "1h", [{ drawing: { ...d1, color: "green" } }])).toBe(true);
    expect(resetDiagnosticHistory(true)).toBe(true);
    expect(getDiagnosticResetAt()).toBeTruthy();
    expect(listPreserved()).toHaveLength(1);
    expect(getWritten(SCOPE)?.revision).toBe(2);
    expect(pendingSupabaseWrites()).toBe(1);
    signIn("other-user");
    expect(getDiagnosticResetAt()).toBeNull();
  });

  it("dismissing a preserved entry keeps the archive; restoring marks it restored", () => {
    signIn();
    recordPreserved({
      id: "p1", table: "drawings", row_key: "drawing:FX:EURUSD:d1", field_key: null,
      local_content: d1, remote_content: { ...d1, color: "red" }, base_content: d1,
      local_revision: 1, remote_revision: 2, reason: "same-row-both-edited",
      created_at: new Date().toISOString(),
    });
    recordPreserved({
      id: "p2", table: "chart_preferences", row_key: "prefs:", field_key: "cursorMode",
      local_content: "dot", remote_content: "arrow", base_content: "cross",
      local_revision: 1, remote_revision: 2, reason: "same-prefs-key-both-edited",
      created_at: new Date().toISOString(),
    });
    expect(listPreservedPending()).toHaveLength(2);
    expect(dismissPreserved("p1")).toBe(true);
    expect(listPreserved()).toHaveLength(2); // Dismiss never deletes the archive.
    expect(listPreservedPending()).toHaveLength(1);
    expect(markPreservedRestored("p2")).toBe(true);
    expect(listPreservedPending()).toHaveLength(0);
    expect(listPreserved().find((e) => e.id === "p2")?.status).toBe("restored");
  });

  it("recording the same archive id twice does not duplicate it", () => {
    signIn();
    const entry = {
      id: "dup-1", table: "drawings", row_key: "drawing:FX:EURUSD:d1", field_key: null,
      local_content: d1, remote_content: { ...d1, color: "red" }, base_content: d1,
      local_revision: 1, remote_revision: 2, reason: "same-row-both-edited",
      created_at: new Date().toISOString(),
    };
    expect(recordPreserved(entry)).toBe(true);
    expect(recordPreserved(entry)).toBe(false);
    expect(listPreserved()).toHaveLength(1);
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
    expect(listPreserved()).toEqual([]);
    hook.unmount();
  });
});


describe("both-changed merge gate (bughunt #6)", () => {
  it("an unconfirmed merged apply keeps the gate closed and retries instead of hydrating", async () => {
    installLocksMock();
    signIn();
    // Baseline: the local side started from stayInDrawingMode=false,
    // cursorMode="cross".
    recordBaseline(prefsScope(""), {
      server_revision: 5,
      hlc_ms: 1000,
      hlc_counter: 0,
      hlc_node: "test",
      content: { stayInDrawingMode: false, cursorMode: "cross" },
    });
    // The cloud side cleared cursorMode (null) while the local side
    // changed stayInDrawingMode and set cursorMode to "dot" — a
    // both-changed merge. The merged row carries cursorMode=null, which
    // updateChartPreferences skips (null values are never written), so
    // the local "dot" survives and the read-back can never confirm the
    // apply: the null means the default ("cross") but local still says
    // "dot", a genuine disagreement the retry must re-merge.
    const remoteRow = [{ prefs: { stayInDrawingMode: false, cursorMode: null }, revision: 6, deleted_at: null }];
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
    // Local prefs change while the first load is still in flight (same
    // shape as the L6 test, so the edit lands in the signed-in scope
    // and no journal op is queued before the merge runs).
    act(() => updateChartPreferences({ stayInDrawingMode: true, cursorMode: "dot" }));
    expect(getChartPreferencesFromStorage().stayInDrawingMode).toBe(true);
    expect(getChartPreferencesFromStorage().cursorMode).toBe("dot");
    resolveLoad({ ok: true, json: async () => remoteRow });
    // The merge branch ran: the local edit survived, the null never
    // landed, and the gate must stay closed.
    await waitFor(() => expect(getChartPreferencesFromStorage().cursorMode).toBe("dot"), { timeout: 5000 });
    expect(getChartPreferencesFromStorage().stayInDrawingMode).toBe(true);
    expect(isPrefsHydrated()).toBe(false);
    // The retry (500 ms) re-loads instead of leaving the gate closed
    // with no later attempt.
    await waitFor(() => expect(loadCalls).toBe(2), { timeout: 5000 });
    expect(isPrefsHydrated()).toBe(false);
    hook.unmount();
  });
});

describe("revision isolation", () => {
  it("an older acknowledgement cannot erase a newer pending edit or downgrade the acknowledged revision", () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    recordWritten(SCOPE, 2, d1);
    recordWritten(SCOPE, 1, d1);
    expect(getWritten(SCOPE)?.revision).toBe(2);
    // A newer pending edit survives an older ack.
    expect(supabaseDrawings.upsertManySync("FX:EURUSD", "1h", [{ drawing: { ...d1, color: "red" } }])).toBe(true);
    recordWritten(SCOPE, 1, d1);
    expect(getWritten(SCOPE)?.revision).toBe(2);
    expect(pendingSupabaseWrites()).toBe(1);
    signIn("other-user");
    expect(getWritten(SCOPE)).toBeNull();
    expect(pendingSupabaseWrites()).toBe(0);
  });
});


describe("atomic preference origins",()=>{
  it("requires the displayed owner's exact preference base",()=>{
    const base={cursorMode:"cross"};
    expect(preferenceEditBase("owner",base,{owner:"owner",revision:7,prefs:base})).toBe(7);
    expect(preferenceEditBase("other",base,{owner:"owner",revision:7,prefs:base})).toBeNull();
    expect(preferenceEditBase("owner",{cursorMode:"dot"},{owner:"owner",revision:7,prefs:base})).toBeNull();
  });
  it("uses the captured preference snapshot and expected base after a failed enqueue",async()=>{
    installLocksMock();signIn();
    vi.stubEnv("VITE_AXIONEX_ATOMIC_PREFS","1");
    const original=getChartPreferencesFromStorage();
    const load=vi.spyOn(sync.supabasePrefs,"lookup").mockResolvedValue({prefs:{...original,cursorMode:"dot"},revision:7,deleted_at:null});
    const send=vi.spyOn(sync,"queueAtomicMutationsSync").mockReturnValueOnce(false).mockReturnValue(true);
    const hook=renderHook(()=>useSupabasePrefsSync());
    try{
      await waitFor(()=>expect(load).toHaveBeenCalled());
      await waitFor(()=>expect(getChartPreferencesFromStorage().cursorMode).toBe("dot"));
      act(()=>updateChartPreferences({cursorMode:"arrow"}));
      await expect(flushWorkspace()).resolves.toBe(false);
      expect(send).toHaveBeenCalledWith(expect.any(String),[expect.objectContaining({table:"chart_preferences",expected_revision:7,row:expect.objectContaining({prefs:expect.objectContaining({cursorMode:"arrow"})})})]);
      const frozen=JSON.stringify(send.mock.calls[0]);
      await expect(flushWorkspace()).resolves.toBe(true);
      expect(JSON.stringify(send.mock.calls[1])).toBe(frozen);
    }finally{hook.unmount();}
  });
});

// A-018: a journaled prefs op carries the snapshot from when it was
// enqueued. When the drain was stuck (A-016's 291 retrying writes),
// that snapshot was hours stale — a fresh browser's all-defaults
// snapshot — and the server's per-key merge let it overwrite the
// stored preset (background #9092aa, candle colours, margins) that
// had never reached the cloud. The drain must refresh a queued prefs
// op from the latest local state (hydrated from the server on mount)
// before sending it, so it can only ever carry values the local
// state actually holds now.
describe("stale prefs drain refresh (A-018)",()=>{
  it("a stuck prefs op drains with the latest local state, not its stale snapshot",async()=>{
    installLocksMock();signIn();
    vi.stubEnv("VITE_AXIONEX_ATOMIC_PREFS","1");
    const server=new FakeSyncServer();
    vi.stubGlobal("fetch",server.handle);
    const original=getChartPreferencesFromStorage();
    // The cloud row holds the owner's preset.
    const presetPrefs={...original,colorBackground:"#9092aa",candleUpColor:"#90bff926",topMargin:"10",bottomMargin:"10",cursorMode:"dot"};
    // Gate the mount pull so the local change is staged BEFORE the
    // preset hydrates the local state (the incident shape: the op is
    // enqueued against an all-defaults snapshot).
    let resolveLoad!:(value:unknown)=>void;
    const loadGate=new Promise<unknown>((resolve)=>{resolveLoad=resolve;});
    const load=vi.spyOn(sync.supabasePrefs,"lookup").mockImplementation(()=>loadGate as Promise<{prefs:Record<string,unknown>;revision:number;deleted_at:null}>);
    server.fail(503);
    const hook=renderHook(()=>useSupabasePrefsSync());
    try{
      await waitFor(()=>expect(load).toHaveBeenCalled());
      // Staged before hydration: the snapshot is all defaults.
      expect(getChartPreferencesFromStorage().colorBackground).toBe("");
      act(()=>updateChartPreferences({cursorMode:"arrow"}));
      await expect(flushWorkspace()).resolves.toBe(true);
      // The op is journaled but the drain cannot send it (503): the
      // stuck outbox. (Failed attempts are still recorded in
      // rpcBodies by the fake server — the op itself stays queued.)
      expect(pendingSupabaseWrites()).toBe(1);
      // Now the pull resolves and the preset hydrates the local state.
      resolveLoad({prefs:presetPrefs,revision:7,deleted_at:null});
      await waitFor(()=>expect(getChartPreferencesFromStorage().colorBackground).toBe("#9092aa"),{timeout:5000});
      // Heal and drain: the sent op must carry the hydrated preset,
      // not the stale all-defaults snapshot it was staged with.
      server.heal();
      await expect(retrySupabaseWrites()).resolves.toBe(true);
      expect(pendingSupabaseWrites()).toBe(0);
      const lastBody=server.rpcBodies[server.rpcBodies.length-1]!;
      const sent=lastBody.p_operations[0]!;
      expect(sent.table).toBe("chart_preferences");
      const sentPrefs=sent.row.prefs as Record<string,unknown>;
      expect(sentPrefs.colorBackground).toBe("#9092aa");
      expect(sentPrefs.topMargin).toBe("10");
      expect(sentPrefs.bottomMargin).toBe("10");
      // The server row keeps the preset (the stale snapshot would have
      // overwritten it with defaults).
      const rows=await server.handle(`https://${REF}.supabase.co/rest/v1/chart_preferences?select=*`,{method:"GET"});
      const body=await rows.json() as Array<{prefs:Record<string,unknown>}>;
      expect(body[0]!.prefs.colorBackground).toBe("#9092aa");
    }finally{hook.unmount();}
  });
});

// A-021: a fresh browser's first prefs op went out before the mount
// pull had seen the server row (base NULL) and the server's
// uncertain-base LWW let its all-defaults snapshot blank the stored
// preset (#9092aa / #90bff926). The drain must defer a base-uncertain
// prefs op until the load lands: the edit still journals promptly
// (the A-018 contract — an unload must not lose it), but nothing is
// sent until hydration, and what is sent then carries the hydrated
// values.
describe("prefs drain waits for hydration (A-021)",()=>{
  it("a base-uncertain prefs op is journaled but not sent before the first cloud load completes",async()=>{
    installLocksMock();signIn();
    vi.stubEnv("VITE_AXIONEX_ATOMIC_PREFS","1");
    const server=new FakeSyncServer();
    vi.stubGlobal("fetch",server.handle);
    const original=getChartPreferencesFromStorage();
    const presetPrefs={...original,colorBackground:"#9092aa",candleUpColor:"#90bff926",topMargin:"10",bottomMargin:"10",cursorMode:"dot"};
    let resolveLoad!:(value:unknown)=>void;
    const loadGate=new Promise<unknown>((resolve)=>{resolveLoad=resolve;});
    const load=vi.spyOn(sync.supabasePrefs,"lookup").mockImplementation(()=>loadGate as Promise<{prefs:Record<string,unknown>;revision:number;deleted_at:null}>);
    const hook=renderHook(()=>useSupabasePrefsSync());
    try{
      await waitFor(()=>expect(load).toHaveBeenCalled());
      expect(getChartPreferencesFromStorage().colorBackground).toBe("");
      // Edit while the first load is still in flight: it journals
      // promptly (durable), as before.
      act(()=>updateChartPreferences({cursorMode:"arrow"}));
      await expect(flushWorkspace()).resolves.toBe(true);
      expect(pendingSupabaseWrites()).toBe(1);
      // …but the drain must not send it yet: no chart_preferences op
      // has reached the server.
      expect(server.rpcBodies.flatMap((b)=>b.p_operations).filter((op)=>op.table==="chart_preferences")).toHaveLength(0);
      // The load lands with the stored preset.
      resolveLoad({prefs:presetPrefs,revision:7,deleted_at:null});
      await waitFor(()=>expect(getChartPreferencesFromStorage().colorBackground).toBe("#9092aa"),{timeout:5000});
      // Now the drain goes out — carrying the hydrated preset, not the
      // all-defaults snapshot staged before hydration.
      await expect(retrySupabaseWrites()).resolves.toBe(true);
      expect(pendingSupabaseWrites()).toBe(0);
      const lastBody=server.rpcBodies[server.rpcBodies.length-1]!;
      const sent=lastBody.p_operations[0]!;
      expect(sent.table).toBe("chart_preferences");
      const sentPrefs=sent.row.prefs as Record<string,unknown>;
      expect(sentPrefs.colorBackground).toBe("#9092aa");
      expect(sentPrefs.candleUpColor).toBe("#90bff926");
      // NOTE (pre-existing, out of scope for A-021): the staged
      // cursorMode edit ("arrow") does not survive this flow — with an
      // empty base the load-time 3-way merge takes the remote value for
      // every differing key, and the drain refresh then propagates the
      // merged state. The preset (the A-021 guarantee) survives; the
      // empty-base edit-loss is a separate P2, not asserted here and
      // not a regression of this change (the A-018 test has the same
      // shape).
      // The server row keeps the preset (the pre-hydration snapshot
      // would have overwritten it with defaults).
      const rows=await server.handle(`https://${REF}.supabase.co/rest/v1/chart_preferences?select=*`,{method:"GET"});
      const body=await rows.json() as Array<{prefs:Record<string,unknown>}>;
      expect(body[0]!.prefs.colorBackground).toBe("#9092aa");
    }finally{hook.unmount();}
  });

  // A-021 arming gap (1) — pre-mount: the first gate only deferred
  // while a hydrated-provider was registered, so a prefs op enqueued
  // + drained before the hook mounted went out base-uncertain (proven
  // 3 Dec 2026 ~00:32 IST: the fresh check browser's first ops, base
  // 0). The module-level flag is false from page start, so the drain
  // defers the op even though no hook exists yet — and it drains with
  // the hydrated preset once the first load lands.
  it("a base-uncertain prefs op staged before the hook mounts is not sent until the first cloud load completes",async()=>{
    installLocksMock();signIn();
    vi.stubEnv("VITE_AXIONEX_ATOMIC_PREFS","1");
    const server=new FakeSyncServer();
    vi.stubGlobal("fetch",server.handle);
    const original=getChartPreferencesFromStorage();
    const presetPrefs={...original,colorBackground:"#9092aa",candleUpColor:"#90bff926",topMargin:"10",bottomMargin:"10",cursorMode:"dot"};
    // No hook mounted: a direct prefs save (the boot migration /
    // timeframe-save shape) journals promptly, as before …
    expect(sync.supabasePrefs.saveSync("",{cursorMode:"arrow"})).toBe(true);
    expect(pendingSupabaseWrites()).toBe(1);
    // … but the drain must not send it yet: the flag is false until
    // the first cloud load completes. (An explicit retry is the
    // post-close-flush shape too — the drain still defers.)
    await expect(retrySupabaseWrites()).resolves.toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(server.rpcBodies.flatMap((b)=>b.p_operations).filter((op)=>op.table==="chart_preferences")).toHaveLength(0);
    // Now the hook mounts and its first load lands with the preset.
    let resolveLoad!:(value:unknown)=>void;
    const loadGate=new Promise<unknown>((resolve)=>{resolveLoad=resolve;});
    const load=vi.spyOn(sync.supabasePrefs,"lookup").mockImplementation(()=>loadGate as Promise<{prefs:Record<string,unknown>;revision:number;deleted_at:null}>);
    const hook=renderHook(()=>useSupabasePrefsSync());
    try{
      await waitFor(()=>expect(load).toHaveBeenCalled());
      // Still unhydrated while the load is in flight: the retry
      // loop's kick must not send it either.
      await expect(retrySupabaseWrites()).resolves.toBe(false);
      expect(server.rpcBodies.flatMap((b)=>b.p_operations).filter((op)=>op.table==="chart_preferences")).toHaveLength(0);
      resolveLoad({prefs:presetPrefs,revision:7,deleted_at:null});
      await waitFor(()=>expect(getChartPreferencesFromStorage().colorBackground).toBe("#9092aa"),{timeout:5000});
      await expect(retrySupabaseWrites()).resolves.toBe(true);
      expect(pendingSupabaseWrites()).toBe(0);
      const lastBody=server.rpcBodies[server.rpcBodies.length-1]!;
      const sent=lastBody.p_operations[0]!;
      expect(sent.table).toBe("chart_preferences");
      const sentPrefs=sent.row.prefs as Record<string,unknown>;
      expect(sentPrefs.colorBackground).toBe("#9092aa");
      expect(sentPrefs.candleUpColor).toBe("#90bff926");
    }finally{hook.unmount();}
  });

  // A-021 arming gap (2) — post-unmount: the first gate's provider
  // was unregistered in the hook's cleanup, so a leftover queued op
  // flushed base-uncertain after the window closed (proven 3 Dec
  // 2026 ~00:45:08 IST, ~4 min after close — the A-018
  // second-strike shape). The flag is never cleared on unmount, so
  // the unmount flush still defers — and the op drains with the
  // hydrated preset once a later mount's load lands.
  it("a prefs op flushed at unmount is not sent base-uncertain while the hook is unmounted",async()=>{
    installLocksMock();signIn();
    vi.stubEnv("VITE_AXIONEX_ATOMIC_PREFS","1");
    const server=new FakeSyncServer();
    vi.stubGlobal("fetch",server.handle);
    const original=getChartPreferencesFromStorage();
    const presetPrefs={...original,colorBackground:"#9092aa",candleUpColor:"#90bff926",topMargin:"10",bottomMargin:"10",cursorMode:"dot"};
    let resolveLoad!:(value:unknown)=>void;
    const loadGate=new Promise<unknown>((resolve)=>{resolveLoad=resolve;});
    const load=vi.spyOn(sync.supabasePrefs,"lookup").mockImplementation(()=>loadGate as Promise<{prefs:Record<string,unknown>;revision:number;deleted_at:null}>);
    const hook=renderHook(()=>useSupabasePrefsSync());
    try{
      await waitFor(()=>expect(load).toHaveBeenCalled());
      // A local edit staged while the first load is still in flight:
      // pending, not yet journaled (the 350 ms debounce has not run).
      act(()=>updateChartPreferences({cursorMode:"arrow"}));
      // Unmount: the debounce-save cleanup flushes the pending edit
      // into the journal and kicks a best-effort drain — the exact
      // shape of the post-close flush. The op must stay queued.
      hook.unmount();
      await expect(retrySupabaseWrites()).resolves.toBe(false);
      expect(pendingSupabaseWrites()).toBe(1);
      expect(server.rpcBodies.flatMap((b)=>b.p_operations).filter((op)=>op.table==="chart_preferences")).toHaveLength(0);
      // A later mount's load lands with the preset; the op drains
      // with the hydrated values, not the pre-hydration snapshot.
      const hook2=renderHook(()=>useSupabasePrefsSync());
      try{
        resolveLoad({prefs:presetPrefs,revision:7,deleted_at:null});
        await waitFor(()=>expect(getChartPreferencesFromStorage().colorBackground).toBe("#9092aa"),{timeout:5000});
        await expect(retrySupabaseWrites()).resolves.toBe(true);
        expect(pendingSupabaseWrites()).toBe(0);
        const lastBody=server.rpcBodies[server.rpcBodies.length-1]!;
        const sent=lastBody.p_operations[0]!;
        expect(sent.table).toBe("chart_preferences");
        const sentPrefs=sent.row.prefs as Record<string,unknown>;
        expect(sentPrefs.colorBackground).toBe("#9092aa");
        expect(sentPrefs.candleUpColor).toBe("#90bff926");
      }finally{hook2.unmount();}
    }finally{
      // Idempotent: already unmounted above, except on the
      // early-failure path.
      hook.unmount();
    }
  });
});

// A-025: the A-021 drain gate's flag was set as soon as the mount pull's
// lookup RETURNED — before the pull merged anything. A fresh boot whose
// local prefs kept changing left the pull early-returning forever while
// the flag was already true, so base-uncertain all-defaults ops drained
// (proven live 3 Dec 2026 ~01:39 IST: the gate-fix build still flipped
// sessionBreaks/showVolume/style/margins). The flag now opens only
// after the merge actually lands, and the early-return retry
// reschedules with backoff until it does.
describe("prefs hydration waits for the merge to land (A-025)", () => {
  it("the flag stays false through a lookup-return + early-return and opens only after the merge lands", async () => {
    installLocksMock();
    signIn();
    vi.stubEnv("VITE_AXIONEX_ATOMIC_PREFS", "1");
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const original = getChartPreferencesFromStorage();
    const presetPrefs = { ...original, colorBackground: "#9092aa", candleUpColor: "#90bff926", topMargin: "10", bottomMargin: "10", cursorMode: "dot" };
    let resolveLoad!: (value: unknown) => void;
    const loadGate = new Promise<unknown>((resolve) => { resolveLoad = resolve; });
    const load = vi.spyOn(sync.supabasePrefs, "lookup").mockImplementation(() => loadGate as Promise<{ prefs: Record<string, unknown>; revision: number; deleted_at: null }>);
    const hook = renderHook(() => useSupabasePrefsSync());
    try {
      await waitFor(() => expect(load).toHaveBeenCalled());
      expect(sync.isPrefsHydrated()).toBe(false);
      // Local prefs change while the first load is still in flight.
      act(() => updateChartPreferences({ stayInDrawingMode: true }));
      resolveLoad({ prefs: presetPrefs, revision: 7, deleted_at: null });
      // The lookup has returned, but the pull early-returned on the
      // stale snapshot — the merge has NOT landed, so the flag must
      // still be closed. (The old code set it at lookup return.)
      await new Promise((r) => setTimeout(r, 200));
      expect(sync.isPrefsHydrated()).toBe(false);
      // The retry (500 ms after the stale attempt) re-loads — the same
      // gate, already resolved — and the merge lands.
      await waitFor(() => expect(load).toHaveBeenCalledTimes(2), { timeout: 5000 });
      await waitFor(() => expect(getChartPreferencesFromStorage().colorBackground).toBe("#9092aa"), { timeout: 5000 });
      expect(sync.isPrefsHydrated()).toBe(true);
    } finally { hook.unmount(); }
  });

  it("an early-return on the retry reschedules again until the merge lands", async () => {
    installLocksMock();
    signIn();
    const remoteRow = [{ prefs: { stayInDrawingMode: false, cursorMode: "dot" }, revision: 5, deleted_at: null }];
    let resolveLoad1!: (value: unknown) => void;
    let resolveLoad2!: (value: unknown) => void;
    const loadGate1 = new Promise<unknown>((resolve) => { resolveLoad1 = resolve; });
    const loadGate2 = new Promise<unknown>((resolve) => { resolveLoad2 = resolve; });
    let loadCalls = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/chart_preferences?")) {
        loadCalls += 1;
        if (loadCalls === 1) return loadGate1;
        if (loadCalls === 2) return loadGate2;
        return { ok: true, json: async () => remoteRow };
      }
      return { ok: true, json: async () => [] };
    });
    vi.stubGlobal("fetch", fetchMock);
    const hook = renderHook(() => useSupabasePrefsSync());
    try {
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      // Local prefs change while the first load is still in flight.
      act(() => updateChartPreferences({ stayInDrawingMode: true }));
      expect(sync.isPrefsHydrated()).toBe(false);
      resolveLoad1({ ok: true, json: async () => remoteRow });
      // The first attempt early-returns on the stale snapshot; the
      // retry re-loads after ~500 ms.
      await waitFor(() => expect(loadCalls).toBe(2), { timeout: 5000 });
      // The local prefs change AGAIN while the retry's load is in
      // flight, so the retry ALSO early-returns. The old code
      // scheduled nothing further here — the pull would never land.
      act(() => updateChartPreferences({ cursorMode: "arrow" }));
      resolveLoad2({ ok: true, json: async () => remoteRow });
      await new Promise((r) => setTimeout(r, 200));
      expect(loadCalls).toBe(2);
      expect(sync.isPrefsHydrated()).toBe(false);
      // The second retry (backoff ~1 s) re-loads and the merge lands.
      await waitFor(() => expect(loadCalls).toBe(3), { timeout: 8000 });
      await waitFor(() => expect(getChartPreferencesFromStorage().stayInDrawingMode).toBe(false), { timeout: 5000 });
      expect(getChartPreferencesFromStorage().cursorMode).toBe("dot");
      expect(sync.isPrefsHydrated()).toBe(true);
      expect(listPreserved()).toEqual([]);
    } finally { hook.unmount(); }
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


describe("ordered favorite preference compatibility", () => {
  it("merges a local favorite list into an older cloud snapshot without a favorite field", () => {
    const result = mergePreferenceSnapshots({cursorMode:"cross"}, {cursorMode:"cross",favoriteDrawingTools:["trendline","horizontal"]}, {cursorMode:"dot"});
    expect(result.conflicts).toEqual([]);
    expect(result.upload).toBe(true);
    expect(result.merged).toMatchObject({cursorMode:"dot",favoriteDrawingTools:["trendline","horizontal"]});
  });
  it("preserves concurrent edits to the same ordered favorite list as a conflict", () => {
    const result = mergePreferenceSnapshots({favoriteDrawingTools:["trendline"]}, {favoriteDrawingTools:[]}, {favoriteDrawingTools:["trendline","rectangle"]});
    expect(result.conflicts).toEqual(["favoriteDrawingTools"]);
  });
  it("round-trips favorites and explicit empty lists through chart preferences", () => {
    signIn();
    updateChartPreferences({favoriteDrawingTools:["trendline","rectangle","trendline"],favoriteChartStyles:["Line"]});
    expect(getChartPreferencesFromStorage().favoriteDrawingTools).toEqual(["trendline","rectangle"]);
    expect(getChartPreferencesFromStorage().favoriteChartStyles).toEqual(["Line"]);
    updateChartPreferences({favoriteDrawingTools:[]});
    expect(getChartPreferencesFromStorage().favoriteDrawingTools).toEqual([]);
  });
});


describe("legacy favorites and fresh workspace hydration", () => {
  it("recovers legacy favorites without reviving an explicitly empty cloud list", () => {
    signIn();
    localStorage.setItem("opencharts_favorite_drawing_tools", JSON.stringify(["trendline","rectangle","trendline"]));
    expect(legacyFavoritePatch({})).toEqual({favoriteDrawingTools:["trendline","rectangle"]});
    expect(legacyFavoritePatch({favoriteDrawingTools:[]})).toEqual({});
    updateChartPreferences({favoriteDrawingTools:[]});
    expect(storedFavorites("favoriteDrawingTools")).toEqual([]);
    expect(legacyFavoritePatch({})).toEqual({});
  });
  it("does not mistake fresh defaults for a competing local change", () => {
    signIn();
    const fresh = getChartPreferencesFromStorage();
    expect(hasStoredPreferenceDifference(fresh,{cursorMode:"dot"})).toBe(false);
    updateChartPreferences({cursorMode:"arrow"});
    expect(hasStoredPreferenceDifference(getChartPreferencesFromStorage(),{cursorMode:"dot"})).toBe(true);
  });
});

// Stale-base rebase (server guard 5 Dec 2026): a queued op whose base is
// far behind the live row comes back archived-loser / 'stale-base'. The
// drain must NOT drop it and must NOT re-send it as-is — it rebases the
// op onto the live revision (fresh base + content refreshed from the
// latest local state, per key/field against the live row) under a NEW
// operation id, and drains the rebased op. A quarantined delete
// ('stale-delete') is NEVER auto-rebased: it waits for the owner in the
// preserved list.
describe("stale-base rebase on quarantine receipt", () => {
  it("a stale-base receipt rebases the op onto the live revision with a new op id and drains it", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    const liveDrawing = { ...d1, color: "#00ff00" };
    const userDrawing = { ...d1, price: 120 };
    // Another tab moved the row to rev 1000 (colour changed); this
    // browser's baseline is rev 7 (the drawing as it was then).
    server.seed("drawings", { user_id: "user-123", symbol: "FX:EURUSD", timeframe: "1h", drawing_id: "d1", drawing: liveDrawing }, 1000, { ms: 100000, counter: 0, node: "seed" });
    recordBaseline(SCOPE, { server_revision: 7, hlc_ms: 1000, hlc_counter: 0, hlc_node: "seed", content: d1 });
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    // The user edits the price; the op queues with base 7 and stalls on the 503.
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", userDrawing)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    const originalId = pendingOpsForScope(SCOPE)[0]!.id;
    // Heal, but answer the stale op itself with the server guard's
    // quarantine receipt (as if live were guarding); later RPC calls
    // go to the fake server normally.
    server.heal();
    vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/rpc/axionex_commit_mutations_v2") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { p_operations: Array<{ base_revision: number }> };
        if (body.p_operations[0]?.base_revision === 7) {
          return {
            ok: true,
            status: 200,
            json: async () => ([{
              table: "drawings",
              revision: 1000,
              hlc_ms: 100000,
              hlc_counter: 0,
              result: "archived-loser",
              content: liveDrawing,
              archived: true,
              archived_content: userDrawing,
              archived_reason: "stale-base",
              archived_id: "conflict-1",
            }]),
          };
        }
      }
      return server.handle(u, init);
    });
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    // Two RPC calls: the stale op (old id, base 7), then the rebased
    // op (a NEW id, base 1000) — never a re-send of the old id.
    expect(server.rpcBodies).toHaveLength(2);
    expect(server.rpcBodies[0]!.p_operation_id).toBe(originalId);
    expect(server.rpcBodies[0]!.p_operations[0]!.base_revision).toBe(7);
    expect(server.rpcBodies[1]!.p_operation_id).not.toBe(originalId);
    expect(server.rpcBodies[1]!.p_operations[0]!.base_revision).toBe(1000);
    // The rebased content keeps the user's price change and takes the
    // live colour (the user never touched it).
    const rebased = { ...d1, price: 120, color: "#00ff00" };
    expect(server.rpcBodies[1]!.p_operations[0]!.row.drawing).toEqual(rebased);
    expect(server.getRow("drawings", SCOPE)?.row.drawing).toEqual(rebased);
    expect(server.getRow("drawings", SCOPE)?.revision).toBe(1001);
    expect(getBaselineRevision(SCOPE)).toBe(1001);
    expect(getWritten(SCOPE)).toMatchObject({ revision: 1001, hash: JSON.stringify(rebased) });
    // The quarantined attempt is preserved for review.
    expect(listPreservedPending().some((e) => e.reason === "stale-base")).toBe(true);
  });

  it("a stale-delete receipt never auto-rebases: the op is acked, the live row stays, the delete waits for the owner", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    const liveDrawing = { ...d1, color: "#00ff00" };
    server.seed("drawings", { user_id: "user-123", symbol: "FX:EURUSD", timeframe: "1h", drawing_id: "d1", drawing: liveDrawing }, 1000, { ms: 100000, counter: 0, node: "seed" });
    recordBaseline(SCOPE, { server_revision: 7, hlc_ms: 1000, hlc_counter: 0, hlc_node: "seed", content: d1 });
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    // The user deletes the drawing; the tombstone queues with base 7 and stalls.
    expect(supabaseDrawings.upsertManySync("FX:EURUSD", "1h", [{ drawing: d1, deleted: true }])).toBe(true);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(pendingOpsForScope(SCOPE)[0]!.kind).toBe("tombstone");
    server.heal();
    let tombstoneRpcs = 0;
    vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/rpc/axionex_commit_mutations_v2") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { p_operations: Array<{ kind: string }> };
        if (body.p_operations[0]?.kind === "tombstone") {
          tombstoneRpcs += 1;
          return {
            ok: true,
            status: 200,
            json: async () => ([{
              table: "drawings",
              revision: 1000,
              hlc_ms: 100000,
              hlc_counter: 0,
              result: "archived-loser",
              content: liveDrawing,
              archived: true,
              archived_content: d1,
              archived_reason: "stale-delete",
              archived_id: "conflict-2",
            }]),
          };
        }
      }
      return server.handle(u, init);
    });
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    // Exactly one RPC call: the tombstone was sent once (counted in the
    // wrapper — the canned receipt bypasses the fake server, so its
    // rpcBodies stays empty) and never re-sent.
    expect(tombstoneRpcs).toBe(1);
    expect(server.rpcBodies).toHaveLength(0);
    // The live row is untouched by the quarantined delete.
    expect(server.getRow("drawings", SCOPE)?.row.drawing).toEqual(liveDrawing);
    expect(server.getRow("drawings", SCOPE)?.revision).toBe(1000);
    expect(server.getRow("drawings", SCOPE)?.row.deleted_at).toBeFalsy();
    expect(getBaselineRevision(SCOPE)).toBe(1000);
    // The quarantined delete waits for the owner in the preserved list.
    expect(listPreservedPending().some((e) => e.reason === "stale-delete")).toBe(true);
  });
});

// Drain/stall fixes (5 Dec 2026): S1 loud no-session exit, S2
// skip-aware gate deferral + rebase-on-hydration, S3 401-as-session
// failure + wake timer, S4 user-id mismatch, and the deriveSyncStatus
// stalled-state fix.
describe("drain stall fixes (S1–S4)", () => {
  it("a gate-blocked head group no longer blocks later groups", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    // No hook mounts, so the gate stays closed. Stage a base-NULL
    // prefs op first (the head group), then a drawings op behind it.
    const original = getChartPreferencesFromStorage();
    const stalePrefs = { ...original, cursorMode: "dot" };
    expect(await queueAtomicMutations(crypto.randomUUID(), [{
      table: "chart_preferences",
      row: { user_id: "user-123", symbol: "", prefs: stalePrefs, deleted_at: null, updated_at: new Date().toISOString() },
      expected_revision: 0,
    }])).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(pendingOpsForScope(prefsScope(""))[0]!.base_content).toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    await supabaseDrawings.upsert("FX:EURUSD", "1h", d1);
    // The drawings op drained past the gate-blocked prefs op; the
    // prefs op is still queued, untouched, base still NULL.
    expect(server.getRow("drawings", SCOPE)?.row.drawing).toEqual(d1);
    expect(server.getRow("drawings", SCOPE)?.revision).toBe(1);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(pendingOpsForScope(prefsScope(""))).toHaveLength(1);
    expect(pendingOpsForScope(prefsScope(""))[0]!.base_content).toBeNull();
    expect(server.rpcBodies.flatMap((b) => b.p_operations).filter((op) => op.table === "chart_preferences")).toHaveLength(0);
  });

  it("a base-NULL prefs op is rebased on hydration, not sent as-is", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const original = getChartPreferencesFromStorage();
    const presetPrefs = { ...original, colorBackground: "#9092aa", candleUpColor: "#90bff926", cursorMode: "dot" };
    // The server already holds the preset at rev 7 (so the ack comes
    // back at rev 8 — the baseline is forward-only and a rev-1 insert
    // ack would be rejected by recordBaseline).
    server.seed("chart_preferences", { user_id: "user-123", symbol: "", prefs: presetPrefs }, 7, { ms: 1000, counter: 0, node: "seed" });
    // The local snapshot converges to the preset + the user's later
    // edit (cursorMode "arrow"); the queued op still carries the
    // stale enqueue-time snapshot ("dot").
    act(() => updateChartPreferences({ ...presetPrefs, cursorMode: "arrow" }));
    registerPrefsSnapshotProvider(() => JSON.parse(JSON.stringify(getChartPreferencesFromStorage())) as Record<string, unknown>);
    try {
      // Stage the op BEFORE the baseline exists, so it is genuinely
      // base-NULL (an op staged after the baseline would carry it).
      expect(await queueAtomicMutations(crypto.randomUUID(), [{
        table: "chart_preferences",
        row: { user_id: "user-123", symbol: "", prefs: { ...presetPrefs }, deleted_at: null, updated_at: new Date().toISOString() },
        expected_revision: 0,
      }])).toBe(false);
      const staged = pendingOpsForScope(prefsScope(""))[0]!;
      expect(staged.base_content).toBeNull();
      // The mount pull lands afterwards and establishes the baseline.
      recordBaseline(prefsScope(""), { server_revision: 7, hlc_ms: 1000, hlc_counter: 0, hlc_node: "seed", content: presetPrefs });
      // Hydration lands: the op is rebased — base set to the fresh
      // baseline AND content refreshed from the latest local snapshot.
      markPrefsHydrated();
      const rebased = pendingOpsForScope(prefsScope(""))[0]!;
      expect(rebased.base_revision).toBe(7);
      expect(rebased.base_content).toEqual(presetPrefs);
      expect((rebased.new_content as Record<string, unknown>).cursorMode).toBe("arrow");
      expect((rebased.new_content as Record<string, unknown>).colorBackground).toBe("#9092aa");
      // And it drains with the rebased base, not the stale snapshot.
      expect(await retrySupabaseWrites()).toBe(true);
      expect(pendingSupabaseWrites()).toBe(0);
      const sent = server.rpcBodies[server.rpcBodies.length - 1]!.p_operations[0]!;
      expect(sent.base_revision).toBe(7);
      expect((sent.row.prefs as Record<string, unknown>).cursorMode).toBe("arrow");
      expect((sent.row.prefs as Record<string, unknown>).colorBackground).toBe("#9092aa");
    } finally {
      registerPrefsSnapshotProvider(null);
    }
  });

  it("a 401 refreshes the session once and retries the op instead of attentioning it", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    // The refresh heals the session (the 401 was an expired token);
    // the op is retried once in the same drain and applies.
    registerSessionRefresher(async () => { server.heal(); return true; });
    try {
      server.fail(401);
      expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1)).toBe(true);
      expect(pendingSupabaseWrites()).toBe(0);
      expect(server.getRow("drawings", SCOPE)?.row.drawing).toEqual(d1);
      expect(getLastSessionRefresh()).toMatchObject({ ok: true });
      expect(listPreservedPending()).toHaveLength(0);
    } finally {
      registerSessionRefresher(null);
    }
  });

  it("a 401 with a failed refresh attentions with the session marker, then clears and retries on a live session", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    registerSessionRefresher(async () => false);
    try {
      server.fail(401);
      expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1)).toBe(false);
      expect(pendingSupabaseWrites()).toBe(1);
      const op = pendingOpsForScope(SCOPE)[0]!;
      expect(op.attention).toBe("HTTP 401 — session");
      expect(op.last_error).toBe("HTTP 401 — session");
      expect(getLastSessionRefresh()).toMatchObject({ ok: false });
      // The session is live again: the next drain clears the stale
      // session-attention flag and retries the op normally.
      server.heal();
      registerSessionRefresher(async () => true);
      expect(await retrySupabaseWrites()).toBe(true);
      expect(pendingSupabaseWrites()).toBe(0);
      expect(server.getRow("drawings", SCOPE)?.row.drawing).toEqual(d1);
    } finally {
      registerSessionRefresher(null);
    }
  });

  it("deriveSyncStatus reports the stalled state, not saving, for queued writes with zero attempts behind a closed gate", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const original = getChartPreferencesFromStorage();
    expect(await queueAtomicMutations(crypto.randomUUID(), [{
      table: "chart_preferences",
      row: { user_id: "user-123", symbol: "", prefs: { ...original, cursorMode: "dot" }, deleted_at: null, updated_at: new Date().toISOString() },
      expected_revision: 0,
    }])).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    const status = deriveSyncStatus({ state: "saving", detail: "Saving…" });
    expect(status.state).toBe("retrying");
    expect(status.detail).toContain("waiting for cloud preferences to load");
  });

  it("deriveSyncStatus reports signed-out, not saving, when the queue belongs to an expired session", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    server.fail(503);
    expect(await supabaseDrawings.upsert("FX:EURUSD", "1h", d1)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    // The stored token expires: the queue owner is still stored, but
    // there is no live session to drain under.
    const expired = btoa(JSON.stringify({ sub: "user-123", exp: Math.floor(Date.now() / 1000) - 60 })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ access_token: `header.${expired}.signature` }));
    const status = deriveSyncStatus({ state: "saving", detail: "Saving…" });
    expect(status.state).toBe("offline");
    expect(status.detail).toContain("Signed out");
    expect(status.detail).toContain("1 queued write(s) waiting for sign-in");
    // And the manual retry says the same thing loudly instead of a silent false.
    expect(await retrySupabaseWrites()).toBe(false);
  });
});
