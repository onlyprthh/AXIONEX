import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useChartDrawings, mergeRemoteDrawings } from "../hooks/useChartDrawings.ts";
import { api } from "../services/api.ts";
import { getStyleDefaults, rememberDrawingStyle } from "../pages/trading/drawingStyles.ts";
import { getChartPreferencesFromStorage } from "../hooks/useChartPreferences.ts";
import { restorePreservedEntry } from "../services/persistence.ts";
import { listPreserved } from "../services/sync/preserved.ts";
import { buildOp, persistJournalOp } from "../services/sync/journal.ts";
import { pendingOpsForScope } from "../services/supabase.ts";
import { drawingScope, recordWritten } from "../services/revisions.ts";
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
  // Drain the module-level per-key write chain in api.ts (a symbol-switch
  // or unmount cleanup's replaceAll is still in flight as microtasks)
  // BEFORE clearing storage — otherwise the stale write lands after the
  // clear and resurrects the previous test's drawings into the next one.
  await new Promise((r) => setTimeout(r, 0));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllTimers();
});

const d1: DrawingLine = { id: "d1", type: "trendline", price: 100, time: 1000, price2: 101, time2: 2000, color: "#2962ff" } as DrawingLine;
const d2: DrawingLine = { id: "d2", type: "rectangle", price: 90, time: 1000, price2: 95, time2: 2000, color: "#9c27b0" } as DrawingLine;
const d3: DrawingLine = { id: "d3", type: "trendline", price: 80, time: 1000, price2: 81, time2: 2000, color: "#2962ff" } as DrawingLine;
const d4: DrawingLine = { id: "d4", type: "rectangle", price: 70, time: 1000, price2: 75, time2: 2000, color: "#9c27b0" } as DrawingLine;
const d5: DrawingLine = { id: "d5", type: "trendline", price: 60, time: 1000, price2: 61, time2: 2000, color: "#2962ff" } as DrawingLine;

function mountDrawings(symbol = "FX:EURUSD") {
  return renderHook(({ s }: { s: string }) => useChartDrawings(s, "1h"), { initialProps: { s: symbol } });
}

/**
 * Unmount the hook, then drain the module-level per-key write chain in
 * api.ts: the unmount cleanup's replaceAll is still in flight as
 * microtasks, and localStorage.clear() in afterEach must not run before
 * it lands — otherwise the stale write resurrects the previous test's
 * drawings into the next test's store (and the next load reads them).
 * Must run inside the test body: RTL's auto-cleanup unmounts after the
 * file's afterEach, so an afterEach drain alone is too early.
 */
async function teardown(hook: ReturnType<typeof mountDrawings>) {
  hook.unmount();
  await new Promise((r) => setTimeout(r, 0));
}

describe("chart drawings history (M1/M3/M4)", () => {
  it("preserves locked drawings during bulk removal and supports explicit removal with undo", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    const locked = { ...d1, locked: true };
    act(() => { hook.result.current.addDrawing(locked); hook.result.current.addDrawing(d2); });
    act(() => hook.result.current.clearDrawings());
    expect(hook.result.current.drawings).toEqual([locked]);
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([locked, d2]);
    act(() => hook.result.current.redo());
    expect(hook.result.current.drawings).toEqual([locked]);
    act(() => hook.result.current.clearDrawings(true));
    expect(hook.result.current.drawings).toEqual([]);
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([locked]);
    await teardown(hook);
  });

  it("A-032: removeDrawing refuses a locked drawing but removes it once unlocked", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    const locked = { ...d1, locked: true };
    act(() => { hook.result.current.addDrawing(locked); hook.result.current.addDrawing(d2); });
    // The floating toolbar's trash, the context menu and the dialog Delete
    // all funnel through here — a locked drawing must survive each of them.
    act(() => hook.result.current.removeDrawing("d1"));
    expect(hook.result.current.drawings).toEqual([locked, d2]);
    // No history entry was pushed for the refused remove: undo undoes the
    // last real op (adding d2), not a phantom remove.
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([locked]);
    // Unlocking restores the normal path.
    act(() => { hook.result.current.addDrawing(d2); hook.result.current.updateDrawing({ ...locked, locked: false }); });
    act(() => hook.result.current.removeDrawing("d1"));
    expect(hook.result.current.drawings).toEqual([d2]);
    await teardown(hook);
  });

  it("A-032: removeDrawings removes only the unlocked ids of a mixed batch", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    const locked = { ...d1, locked: true };
    act(() => {
      hook.result.current.addDrawing(locked);
      hook.result.current.addDrawing(d2);
      hook.result.current.addDrawing(d3);
    });
    act(() => hook.result.current.removeDrawings(["d1", "d2", "d3"]));
    expect(hook.result.current.drawings).toEqual([locked]);
    // One undo step restores exactly the drawings that were removed.
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([locked, d2, d3]);
    await teardown(hook);
  });
  it("clear all drawings preserves last-used tool styles and the account sync snapshot", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    const fib: DrawingLine = {...d1,type:"fibonacci",fibLevels:[0,0.618,1]};
    const edited: DrawingLine = {...fib,color:"#000000",fibLevels:[0,0.91,1],fibLevelOrder:[0,0.91,1,0.82],fibShowBackground:false};
    act(() => {
      hook.result.current.addDrawing(fib);
      rememberDrawingStyle(fib,edited);
      hook.result.current.updateDrawing(edited);
    });
    const defaults = getStyleDefaults().fibonacci;
    const serialized = getChartPreferencesFromStorage().drawingDefaults;
    expect(JSON.parse(serialized).fibonacci.fibLevels).toEqual([0,0.91,1]);
    act(() => hook.result.current.clearDrawings());
    expect(hook.result.current.drawings).toEqual([]);
    expect(getStyleDefaults().fibonacci).toEqual(defaults);
    await teardown(hook);
    const reopened = mountDrawings();
    await act(async () => {});
    expect(reopened.result.current.drawings).toEqual([]);
    expect(getStyleDefaults().fibonacci).toEqual(defaults);
    expect(getChartPreferencesFromStorage().drawingDefaults).toBe(serialized);
    await teardown(reopened);
  });

  it("reflects a same-symbol storage change without reloading or uploading an echo", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    const { workspaceDrawingKey } = await import("../services/workspace-scope.ts");
    const key = workspaceDrawingKey("FX:EURUSD");
    const emit = (old: DrawingLine[], next: DrawingLine[], changedKey = key) => window.dispatchEvent(new StorageEvent("storage", { key: changedKey, oldValue: JSON.stringify(old), newValue: JSON.stringify(next) }));
    act(() => emit([], [d1]));
    expect(hook.result.current.drawings).toEqual([d1]);
    act(() => emit([], [d2], workspaceDrawingKey("FX:GBPUSD")));
    expect(hook.result.current.drawings).toEqual([d1]);
    const edited = { ...d1, color: "#ffffff" };
    act(() => emit([d1], [edited]));
    expect(hook.result.current.drawings).toEqual([edited]);
    act(() => emit([edited], []));
    expect(hook.result.current.drawings).toEqual([]);
    await teardown(hook);
  });
  it("M1: undo history survives a symbol switch (one stack per symbol)", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    act(() => hook.result.current.addDrawing(d1));
    act(() => hook.result.current.updateDrawing({ ...d1, color: "#ff0000" }));
    expect(hook.result.current.drawings).toEqual([{ ...d1, color: "#ff0000" }]);
    hook.rerender({ s: "FX:GBPUSD" });
    await waitFor(() => expect(hook.result.current.drawings).toEqual([]));
    act(() => hook.result.current.addDrawing(d2));
    hook.rerender({ s: "FX:EURUSD" });
    await waitFor(() => expect(hook.result.current.drawings).toEqual([{ ...d1, color: "#ff0000" }]));
    // One undo reverts the EURUSD colour edit (not the GBPUSD add).
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([d1]);
    // A second undo removes the EURUSD add.
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([]);
    // And the GBPUSD stack is intact too.
    hook.rerender({ s: "FX:GBPUSD" });
    await waitFor(() => expect(hook.result.current.drawings).toEqual([d2]));
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([]);
    await teardown(hook);
  });

  it("M3: a no-op update records no history and writes nothing", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    act(() => hook.result.current.addDrawing(d1));
    act(() => hook.result.current.updateDrawing({ ...d1, color: "#ff0000" }));
    // Same content, new object: no history entry, no write.
    act(() => hook.result.current.updateDrawing({ ...d1, color: "#ff0000" }));
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([d1]);
    await teardown(hook);
  });

  it("M4: one batched update costs one undo step", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    act(() => hook.result.current.addDrawing(d1));
    act(() => hook.result.current.addDrawing(d2));
    act(() => hook.result.current.updateDrawings([{ ...d1, color: "#ff0000" }, { ...d2, color: "#ff0000" }]));
    expect(hook.result.current.drawings).toEqual([
      { ...d1, color: "#ff0000" },
      { ...d2, color: "#ff0000" },
    ]);
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([d1, d2]);
    await teardown(hook);
  });

  it("batch delete is one undo step: deleting 5 restores all 5 on one undo", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    act(() => {
      hook.result.current.addDrawing(d1);
      hook.result.current.addDrawing(d2);
      hook.result.current.addDrawing(d3);
      hook.result.current.addDrawing(d4);
      hook.result.current.addDrawing(d5);
    });
    expect(hook.result.current.drawings).toEqual([d1, d2, d3, d4, d5]);
    // One action deletes all five (marquee selection + Delete).
    act(() => hook.result.current.removeDrawings(["d1", "d2", "d3", "d4", "d5"]));
    expect(hook.result.current.drawings).toEqual([]);
    // ONE undo restores all five, with exact prior state and order.
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([d1, d2, d3, d4, d5]);
    // ONE redo re-deletes all five.
    act(() => hook.result.current.redo());
    expect(hook.result.current.drawings).toEqual([]);
    await teardown(hook);
  });

  it("single delete stays one undo step", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    act(() => { hook.result.current.addDrawing(d1); hook.result.current.addDrawing(d2); });
    act(() => hook.result.current.removeDrawing("d1"));
    expect(hook.result.current.drawings).toEqual([d2]);
    act(() => hook.result.current.undo());
    // The restored drawing comes back on top (appended), as undo has
    // always restored single deletes; its state is exact.
    expect(hook.result.current.drawings).toEqual([d2, d1]);
    act(() => hook.result.current.redo());
    expect(hook.result.current.drawings).toEqual([d2]);
    await teardown(hook);
  });

  it("canUndo/canRedo follow the stacks", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.canRedo).toBe(false);
    act(() => hook.result.current.addDrawing(d1));
    expect(hook.result.current.canUndo).toBe(true);
    expect(hook.result.current.canRedo).toBe(false);
    act(() => hook.result.current.undo());
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.canRedo).toBe(true);
    act(() => hook.result.current.redo());
    expect(hook.result.current.canUndo).toBe(true);
    expect(hook.result.current.canRedo).toBe(false);
    // A new action clears the redo stack.
    act(() => hook.result.current.removeDrawing("d1"));
    expect(hook.result.current.canUndo).toBe(true);
    expect(hook.result.current.canRedo).toBe(false);
    await teardown(hook);
  });

  it("mixed sequence restores in the right order: batch delete, single delete, undo, undo", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    act(() => { hook.result.current.addDrawing(d1); hook.result.current.addDrawing(d2); hook.result.current.addDrawing(d3); });
    act(() => hook.result.current.removeDrawings(["d1", "d2"]));
    expect(hook.result.current.drawings).toEqual([d3]);
    act(() => hook.result.current.removeDrawing("d3"));
    expect(hook.result.current.drawings).toEqual([]);
    // First undo restores the single delete.
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([d3]);
    // Second undo restores the whole batch — appended on top, with the
    // batch's own internal order (d1 before d2) preserved.
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([d3, d1, d2]);
    // Redo replays in reverse: the batch first, then the single.
    act(() => hook.result.current.redo());
    expect(hook.result.current.drawings).toEqual([d3]);
    act(() => hook.result.current.redo());
    expect(hook.result.current.drawings).toEqual([]);
    await teardown(hook);
  });

  it("M4: synchronous per-drawing updates in one burst fold into one undo step", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    act(() => hook.result.current.addDrawing(d1));
    act(() => hook.result.current.addDrawing(d2));
    act(() => {
      hook.result.current.updateDrawing({ ...d1, color: "#ff0000" });
      hook.result.current.updateDrawing({ ...d2, color: "#ff0000" });
    });
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([d1, d2]);
    await teardown(hook);
  });

  it("rapid same-drawing updates fold into one undo step", async () => {
    const hook = mountDrawings();
    await act(async () => {});
    act(() => hook.result.current.addDrawing(d1));
    act(() => {
      hook.result.current.updateDrawing({ ...d1, color: "#111111" });
      hook.result.current.updateDrawing({ ...d1, color: "#222222" });
      hook.result.current.updateDrawing({ ...d1, color: "#333333" });
    });
    expect(hook.result.current.drawings).toEqual([{ ...d1, color: "#333333" }]);
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([d1]);
    await teardown(hook);
  });
});

describe("mergeRemoteDrawings baseline (H4)", () => {
  const scope = drawingScope("FX:EURUSD", "d1");
  const cloudBlue = { drawing_id: "d1", drawing: { ...d1, color: "#0000ff" }, revision: 5, deleted_at: null };

  it("no baseline + differing content is a conflict, never a silent overwrite", () => {
    // No baseline (base_uncertain): per-field LWW by HLC, union for
    // one-sided fields. The local edit carries a fresh stamp, so it wins
    // the colour field — exactly what the server's base_uncertain merge
    // will do when the union uploads — and the remote blue is archived
    // ('dead-letter-replay'), never silently dropped.
    const { merged, conflicts, needsUpload } = mergeRemoteDrawings([{ ...d1, color: "#ff0000" }], [cloudBlue], "FX:EURUSD", "1h");
    expect(conflicts).toBe(1);
    expect(merged).toEqual([{ ...d1, color: "#ff0000" }]);
    expect(needsUpload).toEqual([{ ...d1, color: "#ff0000" }]);
    const saved = listPreserved().find((e) => e.table === "drawings" && e.row_key === "drawing:FX:EURUSD:d1");
    expect(saved?.local_content).toEqual({ ...d1, color: "#0000ff" });
    expect(saved?.remote_content).toEqual({ ...d1, color: "#ff0000" });
    expect(saved?.reason).toBe("dead-letter-replay");
    expect(saved?.field_key).toBe("color");
  });

  it("no baseline + identical content is not a conflict", () => {
    const { merged, conflicts } = mergeRemoteDrawings([d1], [{ ...cloudBlue, drawing: d1 }], "FX:EURUSD", "1h");
    expect(conflicts).toBe(0);
    expect(merged).toEqual([d1]);
    expect(listPreserved()).toEqual([]);
  });

  it("keeps a local edit when the cloud still holds the acknowledged revision and content", () => {
    recordWritten(scope, 5, d1);
    const edited = { ...d1, color: "#ff0000" };
    const result = mergeRemoteDrawings([edited], [{ ...cloudBlue, drawing: d1 }], "FX:EURUSD", "1h");
    expect(result.merged).toEqual([edited]);
    expect(result.conflicts).toBe(0);
    expect(listPreserved()).toEqual([]);
  });

  it("written baseline: unchanged local takes the cloud, no conflict", () => {
    recordWritten(scope, 5, d1);
    const { merged, conflicts } = mergeRemoteDrawings([d1], [{ ...cloudBlue, revision: 6 }], "FX:EURUSD", "1h");
    expect(conflicts).toBe(0);
    expect(merged).toEqual([{ ...d1, color: "#0000ff" }]);
  });

  it("ignores JSONB key ordering and optional undefined fields in the written baseline", () => {
    recordWritten(scope,5,Object.fromEntries(Object.entries(d1).reverse()));
    const reordered={...d1,text:undefined};
    const result=mergeRemoteDrawings([reordered],[{...cloudBlue,revision:6}],"FX:EURUSD","1h");
    expect(result.conflicts).toBe(0);
    expect(result.merged).toEqual([cloudBlue.drawing]);
  });
  it("does not replace a locally staged drawing before its batch is queued",()=>{
    const edited={...d1,color:"#ff0000"};
    const result=mergeRemoteDrawings([edited],[cloudBlue],"FX:EURUSD","1h",new Set([d1.id]));
    expect(result.merged).toEqual([edited]);
    expect(result.conflicts).toBe(0);
  });
  it("pending journal op beats written: an unacked local edit is a local change", () => {
    signIn();
    recordWritten(scope, 5, d1);
    // A queued op for the scope: the local edit is unacknowledged.
    const op = buildOp(
      "drawings",
      { user_id: "user-123", symbol: "FX:EURUSD", timeframe: "1h", drawing_id: "d1", drawing: { ...d1, color: "#ff0000" }, deleted_at: null },
      { ...d1, color: "#ff0000" },
      "upsert",
    );
    expect(op).not.toBeNull();
    expect(persistJournalOp("user-123", op!)).toBe(true);
    expect(pendingOpsForScope(scope)).toHaveLength(1);
    // Local edited AGAIN after the pending write: the per-field merge
    // shows the union (the latest local colour, green) — the queued op
    // is NOT archived or counted here; the server archives the loser
    // on drain and mirrors it from the receipt.
    const { merged, conflicts } = mergeRemoteDrawings(
      [{ ...d1, color: "#00ff00" }],
      [{ ...cloudBlue, revision: 7 }],
      "FX:EURUSD",
      "1h",
    );
    expect(conflicts).toBe(0);
    expect(merged).toEqual([{ ...d1, color: "#00ff00" }]);
    expect(listPreserved()).toEqual([]);
    expect(pendingOpsForScope(scope)).toHaveLength(1);
    // A pending write under the cloud revision is stale cloud: keep local.
    const kept = mergeRemoteDrawings(
      [{ ...d1, color: "#ff0000" }],
      [{ ...cloudBlue, revision: 4 }],
      "FX:EURUSD",
      "1h",
    );
    expect(kept.conflicts).toBe(0);
    expect(kept.merged).toEqual([{ ...d1, color: "#ff0000" }]);
  });
});

describe("remote merge vs undo (M2) and conflict resolution refresh (L7)", () => {
  it("receives a remote drawing on an open chart and persists it locally without a cloud echo", async () => {
    installLocksMock();
    signIn();
    let rows: Array<{ drawing_id: string; drawing: DrawingLine; revision: number; deleted_at: string | null }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => ({ ok: true, json: async () => url.includes("/drawings?") && init?.method === "GET" ? rows : [] }));
    vi.stubGlobal("fetch", fetchMock);
    const hook = mountDrawings();
    await act(async () => {});
    rows = [{ drawing_id: d1.id, drawing: d1, revision: 1, deleted_at: null }];
    act(() => window.dispatchEvent(new CustomEvent("nexus-sync-remote", { detail: { table: "drawings" } })));
    await waitFor(() => expect(hook.result.current.drawings).toEqual([d1]));
    await waitFor(async () => expect(await api.chartDrawings.list("FX:EURUSD")).toEqual([d1]));
    const edited = { ...d1, color: "#ffffff" };
    rows = [{ drawing_id: d1.id, drawing: edited, revision: 2, deleted_at: null }];
    act(() => window.dispatchEvent(new CustomEvent("nexus-sync-remote", { detail: { table: "drawings" } })));
    await waitFor(() => expect(hook.result.current.drawings).toEqual([edited]));
    rows = [{ drawing_id: d1.id, drawing: edited, revision: 3, deleted_at: "2026-11-29T00:00:00Z" }];
    act(() => window.dispatchEvent(new CustomEvent("nexus-sync-remote", { detail: { table: "drawings" } })));
    await waitFor(() => expect(hook.result.current.drawings).toEqual([]));
    await waitFor(async () => expect(await api.chartDrawings.list("FX:EURUSD")).toEqual([]));
    // No drawing write may fire while receiving remote rows. The
    // preserved-archive pull is a read (POST to the list RPC), not an
    // echo of the drawing, so it is excluded from this assertion.
    expect(fetchMock.mock.calls.some(([url, init]) => init?.method === "POST" && !String(url).includes("/rpc/axionex_list_preserved"))).toBe(false);
    await teardown(hook);
  });
  it("M2: undo after a remote merge does not resurrect pre-merge local state", async () => {
    installLocksMock();
    signIn();
    const green = { ...d1, color: "#00ff00" };
    // Real server rows always carry an HLC stamp; the green row is the
    // newer cloud version (stamped ahead of the local edit), so the
    // per-field pull-merge adopts it and archives the local red.
    const greenHlc = Date.now() + 60_000;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "GET" && url.includes("/drawings?")) {
        return { ok: true, json: async () => [{ drawing_id: "d1", drawing: green, revision: 7, deleted_at: null, hlc_ms: greenHlc, hlc_counter: 0, hlc_node: "tab-b" }] };
      }
      return { ok: true, json: async () => [] };
    });
    vi.stubGlobal("fetch", fetchMock);
    // Seed the local store with the red version; the load merge has no
    // remote rows yet (first GET returns the green row only after the
    // test re-points it — so seed the cloud as green from the start and
    // let the load merge adopt it, then edit locally).
    await api.chartDrawings.save("FX:EURUSD", "1h", { ...d1, color: "#ff0000" });
    const hook = mountDrawings();
    await waitFor(() => expect(hook.result.current.drawings).toEqual([green]));
    expect(listPreserved()).toHaveLength(1); // H4: local red vs cloud green
    // Edit locally, then a newer cloud version arrives via the poll event.
    const blue = { ...d1, color: "#0000ff" };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "GET" && url.includes("/drawings?")) {
        // Stamped ahead of the local edit queued just above, so the blue
        // version is the newer side and the pull-merge adopts it.
        return { ok: true, json: async () => [{ drawing_id: "d1", drawing: blue, revision: 9, deleted_at: null, hlc_ms: Date.now() + 60_000, hlc_counter: 0, hlc_node: "tab-b" }] };
      }
      return { ok: true, json: async () => [] };
    });
    act(() => hook.result.current.updateDrawing({ ...green, color: "#ff0000" }));
    expect(hook.result.current.drawings).toEqual([{ ...green, color: "#ff0000" }]);
    act(() => {
      window.dispatchEvent(new CustomEvent("nexus-sync-remote", { detail: { table: "drawings" } }));
    });
    await waitFor(() => expect(hook.result.current.drawings).toEqual([blue]));
    // Undo must NOT bring the red version back.
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings).toEqual([blue]);
    await teardown(hook);
  });

  it("L7: 'Restore as copy' brings the preserved local version back as a second drawing", async () => {
    installLocksMock();
    signIn();
    const blue = { ...d1, color: "#0000ff" };
    const red = { ...d1, color: "#ff0000" };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "GET" && url.includes("/drawings?")) {
        // Real server rows always carry an HLC stamp; the blue row is the
        // newer cloud version (stamped ahead of the local edit), so the
        // per-field pull-merge adopts it and archives the local red.
        return { ok: true, json: async () => [{ drawing_id: "d1", drawing: blue, revision: 5, deleted_at: null, hlc_ms: Date.now() + 60_000, hlc_counter: 0, hlc_node: "tab-b" }] };
      }
      return { ok: true, json: async () => [] };
    });
    vi.stubGlobal("fetch", fetchMock);
    await api.chartDrawings.save("FX:EURUSD", "1h", red);
    const hook = mountDrawings();
    await waitFor(() => expect(hook.result.current.drawings).toEqual([blue]));
    const preserved = listPreserved();
    expect(preserved).toHaveLength(1);
    expect(preserved[0]!.local_content).toEqual(red);
    // Restore as copy: the red version returns as a NEW drawing (fresh
    // id) alongside the live blue one — no whole-row either/or choice.
    let restored = false;
    await act(async () => {
      restored = await restorePreservedEntry(preserved[0]!.id);
    });
    expect(restored).toBe(true);
    await waitFor(() => expect(hook.result.current.drawings).toHaveLength(2));
    expect(hook.result.current.drawings.map((d) => d.color).sort()).toEqual(["#0000ff", "#ff0000"]);
    const ids = new Set(hook.result.current.drawings.map((d) => d.id));
    expect(ids.has("d1")).toBe(true);
    expect(ids.size).toBe(2);
    expect(listPreserved()[0]!.status).toBe("restored");
    await teardown(hook);
  });
});

describe("owner-scoped local keys (L9)", () => {
  it("stale callbacks after sign-out cannot write into either workspace", async () => {
    signIn();
    const hook = mountDrawings();
    await act(async () => {});
    act(() => hook.result.current.addDrawing(d1));
    await api.chartDrawings.list("FX:EURUSD");
    localStorage.removeItem(`sb-${REF}-auth-token`);
    act(() => hook.result.current.addDrawing(d2));
    expect(await api.chartDrawings.list("FX:EURUSD")).toEqual([]);
    signIn();
    expect(await api.chartDrawings.list("FX:EURUSD")).toEqual([d1]);
    await teardown(hook);
  });
});


it("does not carry outgoing drawings into a symbol whose local snapshot is still loading", async () => {
  const hook = mountDrawings();
  await act(async () => {});
  act(() => hook.result.current.addDrawing(d1));
  const persisted = { ...d2, id: "existing-gbp" };
  let release!: (rows: DrawingLine[]) => void;
  const gate = new Promise<DrawingLine[]>(resolve => { release = resolve; });
  const original = api.chartDrawings.list;
  const read = vi.spyOn(api.chartDrawings, "list").mockImplementation(symbol => symbol === "FX:GBPUSD" ? gate : original(symbol));
  hook.rerender({ s: "FX:GBPUSD" });
  act(() => hook.result.current.addDrawing(d2));
  expect(hook.result.current.drawings).toEqual([d2]);
  await act(async () => { release([persisted]); await gate; });
  expect(hook.result.current.drawings.map(d => d.id).sort()).toEqual([d2.id, persisted.id].sort());
  read.mockRestore();
  await teardown(hook);
});


it("persists 350 completed drawings and restores them after remount",async()=>{
  const hook=mountDrawings();
  await act(async()=>{});
  const rows=Array.from({length:350},(_,i)=>({...d1,id:"batch-"+i,price:100+i/100}));
  act(()=>{for(const row of rows)hook.result.current.addDrawing(row);});
  await waitFor(async()=>expect(await api.chartDrawings.list("FX:EURUSD")).toHaveLength(350));
  await teardown(hook);
  const next=mountDrawings();
  await waitFor(()=>expect(next.result.current.drawings).toHaveLength(350));
  await teardown(next);
});


it("retains more than 100 undo actions and restores a bulk clear in one step",async()=>{
  const hook=mountDrawings();
  await act(async()=>{});
  const rows=Array.from({length:150},(_,i)=>({...d1,id:"history-"+i}));
  act(()=>{for(const row of rows)hook.result.current.addDrawing(row);});
  act(()=>{for(let i=0;i<120;i++)hook.result.current.undo();});
  expect(hook.result.current.drawings).toHaveLength(30);
  act(()=>{for(let i=0;i<120;i++)hook.result.current.redo();});
  expect(hook.result.current.drawings).toHaveLength(150);
  act(()=>hook.result.current.clearDrawings());
  act(()=>hook.result.current.undo());
  expect(hook.result.current.drawings).toHaveLength(150);
  expect(await api.chartDrawings.list("FX:EURUSD")).toHaveLength(150);
  act(()=>hook.result.current.redo());
  expect(await api.chartDrawings.list("FX:EURUSD")).toHaveLength(0);
  await teardown(hook);
});
