import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyLegacyKey,
  createBackup,
  discoverLegacyData,
  drawingsEqual,
  downloadMigrationBackup,
  getLastMigrationSummary,
  hasCompletedMigration,
  listBackups,
  mergeDrawingLists,
  readBackup,
  restoreBackup,
  runDataMigration,
} from "../services/migration.ts";
import { contentForTableRow } from "../services/revisions.ts";
import { workspaceDrawingKey, workspaceKey } from "../services/workspace-scope.ts";
import { readTraderPrefs } from "../hooks/useTraderPreferences.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

const REF = "sgnnvnvejarygpzydaqk";
const OWNER = "owner-1";

function fakeJwt(sub: string, nexusOwner = true): string {
  const payload = btoa(
    JSON.stringify({
      sub,
      app_metadata: { nexus_owner: nexusOwner },
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${payload}.signature`;
}

function signIn(sub = OWNER): void {
  localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ access_token: fakeJwt(sub) }));
}

function stubSupabaseEnv(): void {
  vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
}

function drawing(id: string, overrides: Partial<DrawingLine> = {}): DrawingLine {
  return { id, type: "trendline", price: 1.1, color: "#2962ff", ...overrides } as DrawingLine;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.restoreAllMocks();
});

// ── Pure merge logic ──────────────────────────────────────────────────────

describe("drawingsEqual", () => {
  it("is key-order independent", () => {
    const a = drawing("d1", { price: 1.2, color: "#ff0000" });
    const b = { color: "#ff0000", price: 1.2, type: "trendline", id: "d1" } as DrawingLine;
    expect(drawingsEqual(a, b)).toBe(true);
  });

  it("detects a changed price", () => {
    expect(drawingsEqual(drawing("d1", { price: 1.2 }), drawing("d1", { price: 1.3 }))).toBe(false);
  });
});

describe("mergeDrawingLists", () => {
  it("uploads local-only drawings (anonymous + signed-in)", () => {
    const anon = [drawing("a1"), drawing("a2")];
    const signedIn = [drawing("s1")];
    const { merged, toUpload, deduped, conflicts } = mergeDrawingLists(anon, signedIn, []);
    expect(toUpload.map((d) => d.id).sort()).toEqual(["a1", "a2", "s1"]);
    expect(merged).toHaveLength(3);
    expect(deduped).toHaveLength(0);
    expect(conflicts).toHaveLength(0);
  });

  it("dedupes drawings already identical in the cloud", () => {
    const local = drawing("d1", { price: 1.2 });
    const cloud = drawing("d1", { price: 1.2 });
    const { merged, toUpload, deduped, conflicts } = mergeDrawingLists([local], [], [cloud]);
    expect(toUpload).toHaveLength(0);
    expect(deduped).toHaveLength(1);
    expect(conflicts).toHaveLength(0);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual(cloud);
  });

  it("keeps the cloud copy on a content conflict and reports it", () => {
    const local = drawing("d1", { price: 1.2, color: "#ff0000" });
    const cloud = drawing("d1", { price: 1.2, color: "#00ff00" });
    const { merged, toUpload, deduped, conflicts } = mergeDrawingLists([local], [], [cloud]);
    expect(toUpload).toHaveLength(0);
    expect(deduped).toHaveLength(0);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.id).toBe("d1");
    expect(merged).toHaveLength(1);
    expect(merged[0]!.color).toBe("#00ff00"); // cloud kept
  });

  it("dedupes a local duplicate (same id in anon and signed-in), preferring signed-in", () => {
    const anon = drawing("d1", { price: 1.1 });
    const signedIn = drawing("d1", { price: 1.25 });
    const { merged, toUpload } = mergeDrawingLists([anon], [signedIn], []);
    expect(toUpload).toHaveLength(1);
    expect(toUpload[0]!.price).toBe(1.25);
    expect(merged).toHaveLength(1);
  });

  it("sorts the merged set by zIndex", () => {
    const { merged } = mergeDrawingLists(
      [drawing("b", { zIndex: 2 }), drawing("a", { zIndex: 0 })],
      [],
      [drawing("c", { zIndex: 1 })],
    );
    expect(merged.map((d) => d.id)).toEqual(["a", "c", "b"]);
  });

  it("handles empty inputs", () => {
    const r = mergeDrawingLists([], [], []);
    expect(r).toEqual({ merged: [], toUpload: [], deduped: [], conflicts: [] });
  });
});

// ── Key classification + discovery ────────────────────────────────────────

describe("classifyLegacyKey", () => {
  it("classifies the drawing keys (anon and signed-in)", () => {
    expect(classifyLegacyKey("oc_drawings_EURUSD")).toEqual({ kind: "drawings-anon", symbol: "EURUSD" });
    expect(classifyLegacyKey(`oc_drawings_user_${encodeURIComponent(OWNER)}_GBPUSD`)).toEqual({
      kind: "drawings-signed-in",
      symbol: "GBPUSD",
    });
  });

  it("classifies prefs, phase-2, catalog, presets, intervals, device, auth, outbox and cache keys", () => {
    expect(classifyLegacyKey("trader_prefs").kind).toBe("prefs");
    expect(classifyLegacyKey("trader_prefs:demo-user").kind).toBe("prefs");
    expect(classifyLegacyKey("watchlist_favorites").kind).toBe("phase2-imported");
    expect(classifyLegacyKey("oc_chart_templates").kind).toBe("phase2-imported");
    expect(classifyLegacyKey("oc_journal_entries").kind).toBe("phase2-imported");
    expect(classifyLegacyKey("replay_profiles_v1").kind).toBe("phase2-imported");
    expect(classifyLegacyKey("tv_watchlists_v2").kind).toBe("catalog");
    expect(classifyLegacyKey("opencharts_chart_templates").kind).toBe("dialog-presets");
    expect(classifyLegacyKey("tv_custom_intervals").kind).toBe("intervals");
    expect(classifyLegacyKey("tf_EURUSD")).toEqual({ kind: "timeframe", symbol: "EURUSD" });
    expect(classifyLegacyKey("tv_theme").kind).toBe("device");
    expect(classifyLegacyKey(`sb-${REF}-auth-token`).kind).toBe("auth");
    expect(classifyLegacyKey("nexus-sync-v1:https%3A%2F%2Fx:owner").kind).toBe("outbox");
    expect(classifyLegacyKey("nexus:journal:v1").kind).toBe("cache");
    expect(classifyLegacyKey("something-unknown").kind).toBe("other");
  });
});

describe("discoverLegacyData", () => {
  it("finds anonymous + signed-in drawings and counts them", () => {
    localStorage.setItem("oc_drawings_EURUSD", JSON.stringify([drawing("a1"), drawing("a2")]));
    localStorage.setItem(
      `oc_drawings_user_${encodeURIComponent(OWNER)}_EURUSD`,
      JSON.stringify([drawing("s1")]),
    );
    localStorage.setItem("oc_drawings_GBPUSD", JSON.stringify([drawing("g1")]));
    localStorage.setItem("tv_theme", "dark");
    const found = discoverLegacyData();
    expect(found.drawingSymbols.sort()).toEqual(["EURUSD", "GBPUSD"]);
    expect(found.totalLocalDrawings).toBe(4);
    expect(found.anonDrawingKeys).toHaveLength(2);
    expect(found.signedInDrawingKeys).toHaveLength(1);
    expect(found.keys.find((k) => k.key === "tv_theme")?.kind).toBe("device");
  });

  it("reports a corrupt key instead of crashing", () => {
    localStorage.setItem("oc_drawings_EURUSD", "{not json");
    const found = discoverLegacyData();
    expect(found.anonDrawingKeys[0]!.corrupt).toBe(true);
    expect(found.anonDrawingKeys[0]!.count).toBe(0);
  });

  it("finds nothing in an empty store", () => {
    const found = discoverLegacyData();
    expect(found.keys).toHaveLength(0);
    expect(found.totalLocalDrawings).toBe(0);
  });
});

// ── Backup ────────────────────────────────────────────────────────────────

describe("backup", () => {
  it("snapshots legacy keys, excludes auth tokens and the outbox, and never overwrites identical content", () => {
    localStorage.setItem("oc_drawings_EURUSD", JSON.stringify([drawing("a1")]));
    localStorage.setItem("tv_theme", "dark");
    localStorage.setItem(`sb-${REF}-auth-token`, "secret-token");
    localStorage.setItem(`sb-${REF}-auth-token-code-verifier`, "legacy-verifier");
    localStorage.setItem(`sb-${REF}-auth-token-flow-abc-code-verifier`, "flow-verifier");
    localStorage.setItem(`sb-${REF}-auth-token-flows-code-verifier`, "flow-index");
    localStorage.setItem("nexus-sync-v1:https%3A%2F%2Fx:owner", "[]");
    const first = createBackup(OWNER);
    expect(first.created).toBe(true);
    expect(first.snapshot).not.toBeNull();
    expect(Object.keys(first.snapshot!.keys).sort()).toEqual(["oc_drawings_EURUSD", "tv_theme"]);
    expect(first.snapshot!.keys["oc_drawings_EURUSD"]).toContain("a1");
    // Identical content adds no new snapshot.
    const second = createBackup(OWNER);
    expect(second.created).toBe(false);
    expect(listBackups()).toHaveLength(1);
    // New data appends a snapshot; the old one is kept.
    localStorage.setItem("oc_drawings_GBPUSD", JSON.stringify([drawing("g1")]));
    const third = createBackup(OWNER);
    expect(third.created).toBe(true);
    expect(listBackups()).toHaveLength(2);
    expect(readBackup()!.keys["oc_drawings_GBPUSD"]).toContain("g1");
  });

  it("restores a snapshot without deleting the backup", () => {
    localStorage.setItem("oc_drawings_EURUSD", JSON.stringify([drawing("a1")]));
    const { snapshot } = createBackup(OWNER);
    expect(snapshot).not.toBeNull();
    localStorage.removeItem("oc_drawings_EURUSD");
    const { restored, failed } = restoreBackup(snapshot!);
    expect(restored).toBe(1);
    expect(failed).toBe(0);
    expect(localStorage.getItem("oc_drawings_EURUSD")).toContain("a1");
    expect(listBackups()).toHaveLength(1); // backup still there
  });

  it("download returns false with no backup", () => {
    expect(downloadMigrationBackup()).toBe(false);
  });
});

// ── Orchestrator (mocked PostgREST) ───────────────────────────────────────

/**
 * Minimal in-memory PostgREST stand-in: GET filters rows by the `eq.` params
 * in the query string, POST upserts by the `on_conflict` columns, DELETE
 * removes matching rows. It stores the `drawing` jsonb rows under the
 * `drawings` table and generic rows elsewhere.
 */
function installPostgrestMock() {
  type Row = Record<string, unknown>;
  const tables = new Map<string, Row[]>();
  const receipts = new Map<string, unknown>();
  const keyOf = (table: string, row: Row): string => {
    if (table === "drawings") return `${row.user_id}|${row.symbol}|${row.drawing_id}`;
    if (table === "chart_preferences") return `${row.user_id}|${row.symbol}`;
    if (table === "watchlist_favorites") return `${row.user_id}|${row.symbol}`;
    if (table === "indicator_settings") return `${row.user_id}|${row.symbol}|${row.indicator_id}`;
    return `${row.user_id}|${row.id ?? row.name}`;
  };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    // Sync v2 RPC: apply each op to the in-memory tables (server-assigned
    // revision = previous + 1) and return one receipt per op. A replay of
    // the same operation id returns the stored receipt as a duplicate.
    if (u.pathname.includes("/rpc/axionex_commit_mutations_v2") && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { p_operation_id: string; p_operations: Array<Record<string, unknown>> };
      const stored = receipts.get(body.p_operation_id);
      if (stored) return { ok: true, json: async () => stored };
      const results: Array<Record<string, unknown>> = [];
      for (const op of body.p_operations) {
        const table = op.table as string;
        const row = op.row as Row;
        const rows = tables.get(table) ?? [];
        const k = keyOf(table, row);
        const idx = rows.findIndex((r) => keyOf(table, r) === k);
        const prev = idx >= 0 ? rows[idx]! : null;
        const revision = (typeof prev?.revision === "number" ? prev.revision : 0) + 1;
        const next: Row = { ...(prev ?? {}), ...row, revision, updated_at: new Date().toISOString() };
        if (op.kind === "tombstone") next.deleted_at = new Date().toISOString();
        else next.deleted_at = null;
        const out = [...rows];
        if (idx >= 0) out[idx] = next;
        else out.push(next);
        tables.set(table, out);
        results.push({ table, revision, hlc_ms: op.hlc_ms, hlc_counter: op.hlc_counter, result: "applied", content: contentForTableRow(table, next) });
      }
      receipts.set(body.p_operation_id, results.map((r) => ({ ...r, result: "duplicate" })));
      return { ok: true, json: async () => results };
    }
    const [, table] = u.pathname.split("/rest/v1/");
    const params = new URLSearchParams(u.search);
    const rows = tables.get(table ?? "") ?? [];
    if (method === "GET") {
      let out = [...rows];
      for (const [name, value] of params.entries()) {
        if (value.startsWith("eq.")) {
          const want = decodeURIComponent(value.slice(3));
          out = out.filter((r) => String(r[name] ?? "") === want);
        }
        if (value === "is.null" && name === "deleted_at") out = out.filter((r) => r.deleted_at == null);
      }
      if (params.get("select") === "drawing") out = out.map((r) => ({ drawing: r.drawing }));
      if (params.get("select") === "prefs") out = out.map((r) => ({ prefs: r.prefs }));
      return { ok: true, json: async () => out };
    }
    if (method === "POST") {
      const body: unknown = JSON.parse(String(init?.body ?? "[]"));
      const incoming = Array.isArray(body) ? body : [body];
      const next = [...rows];
      for (const row of incoming as Row[]) {
        const k = keyOf(table ?? "", row);
        const idx = next.findIndex((r) => keyOf(table ?? "", r) === k);
        if (idx >= 0) next[idx] = { ...next[idx], ...row };
        else next.push({ ...row });
      }
      tables.set(table ?? "", next);
      return { ok: true, json: async () => incoming };
    }
    if (method === "DELETE") {
      let out = [...rows];
      for (const [name, value] of params.entries()) {
        if (value.startsWith("eq.")) {
          const want = decodeURIComponent(value.slice(3));
          out = out.filter((r) => String(r[name] ?? "") !== want);
        }
      }
      tables.set(table ?? "", out);
      return { ok: true, json: async () => [] };
    }
    return { ok: false, json: async () => null };
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, tables };
}

describe("runDataMigration", () => {
  it("leaves local data alone and stays retryable when its backup fails", async () => {
    stubSupabaseEnv();
    signIn();
    const { fetchMock } = installPostgrestMock();
    const raw = JSON.stringify([drawing("keep")]);
    localStorage.setItem("oc_drawings_EURUSD", raw);
    const setItem = localStorage.setItem;
    const fault = vi.spyOn(localStorage, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === workspaceKey("nexus:migration:backup:v1")) throw new DOMException("Storage full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    expect((await runDataMigration()).status).toBe("partial");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(hasCompletedMigration(OWNER)).toBe(false);
    expect(localStorage.getItem("oc_drawings_EURUSD")).toBe(raw);
    fault.mockRestore();
    expect((await runDataMigration()).status).toBe("completed");
  });

  it("does not write a snapshot when the drawing and preferences lookups fail", async () => {
    stubSupabaseEnv();
    signIn();
    localStorage.setItem("oc_drawings_EURUSD", JSON.stringify([drawing("keep")]));
    localStorage.setItem("trader_prefs", JSON.stringify({ showGrid: "true" }));
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => Promise.resolve(
      /\/(drawings|chart_preferences)\?/.test(url)
        ? { ok: false, status: 503 }
        : { ok: true, json: async () => [] },
    ));
    vi.stubGlobal("fetch", fetchMock);
    expect((await runDataMigration()).status).toBe("partial");
    expect(fetchMock.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    expect(hasCompletedMigration(OWNER)).toBe(false);
  });

  it("does not copy drawings after the browser changes accounts during a lookup", async () => {
    stubSupabaseEnv();
    signIn();
    localStorage.setItem("oc_drawings_EURUSD", JSON.stringify([drawing("keep")]));
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => {
      signIn("owner-2");
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    expect((await runDataMigration()).status).toBe("partial");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("oc_drawings_user_owner-2_EURUSD")).toBeNull();
  });

  it("does not re-import already claimed anonymous drawings for a second owner", async () => {
    stubSupabaseEnv();
    signIn();
    const { tables } = installPostgrestMock();
    localStorage.setItem("oc_drawings_EURUSD", JSON.stringify([drawing("guest-drawing")]));
    localStorage.setItem("trader_prefs", JSON.stringify({ showGrid: "false" }));
    expect((await runDataMigration()).drawings.migrated).toBe(1);
    signIn("owner-2");
    expect(readBackup()).toBeNull();
    expect((await runDataMigration()).drawings.migrated).toBe(0);
    expect(readTraderPrefs()).toEqual({});
    expect(readBackup()?.keys.trader_prefs).toBeUndefined();
    expect(tables.get("drawings")?.map((row) => row.user_id)).toEqual([OWNER]);
    expect(tables.get("chart_preferences")?.map((row) => row.user_id)).toEqual([OWNER]);
  });

  it("is deferred when not signed in and writes nothing", async () => {
    stubSupabaseEnv();
    localStorage.setItem("oc_drawings_EURUSD", JSON.stringify([drawing("a1")]));
    const { fetchMock } = installPostgrestMock();
    const summary = await runDataMigration();
    expect(summary.status).toBe("deferred");
    expect(summary.drawings.migrated).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(listBackups()).toHaveLength(0);
  });

  it("migrates anonymous drawings to Supabase, verifies them, and writes the merged signed-in copy", async () => {
    stubSupabaseEnv();
    signIn();
    const { tables } = installPostgrestMock();
    localStorage.setItem("oc_drawings_EURUSD", JSON.stringify([drawing("a1"), drawing("a2")]));
    localStorage.setItem("oc_drawings_GBPUSD", JSON.stringify([drawing("g1")]));
    // The legacy adapter stored preferences under its fixed local user ID.
    localStorage.setItem("trader_prefs:local-user", JSON.stringify({ showGrid: "true" }));

    const summary = await runDataMigration();
    expect(summary.status).toBe("completed");
    expect(summary.drawings.found).toBe(3);
    expect(summary.drawings.migrated).toBe(3);
    expect(summary.drawings.verified).toBe(3);
    expect(summary.drawings.deduped).toBe(0);
    expect(summary.drawings.conflicts).toBe(0);
    expect(summary.backup.keys).toBeGreaterThan(0);
    expect(summary.prefs.uploaded).toBe(true);
    expect(readBackup()?.keys["trader_prefs:local-user"]).toBe(JSON.stringify({ showGrid: "true" }));
    expect(readTraderPrefs().showGrid).toBe("true");
    expect(getLastMigrationSummary()?.status).toBe("completed");
    expect(hasCompletedMigration(OWNER)).toBe(true);

    // The cloud now holds the drawings, under the owner id.
    const cloudDrawings = tables.get("drawings") ?? [];
    expect(cloudDrawings).toHaveLength(3);
    expect(cloudDrawings.every((r) => r.user_id === OWNER)).toBe(true);
    // The signed-in local key now holds the merged set (app reads it, not the anon key).
    const signedIn = JSON.parse(
      localStorage.getItem(workspaceDrawingKey("EURUSD")) ?? "[]",
    ) as DrawingLine[];
    expect(signedIn.map((d) => d.id).sort()).toEqual(["a1", "a2"]);
    // The anonymous key is left in place as a safety net.
    expect(localStorage.getItem("oc_drawings_EURUSD")).toContain("a1");
  });

  it("is idempotent: a second run migrates nothing new", async () => {
    stubSupabaseEnv();
    signIn();
    installPostgrestMock();
    localStorage.setItem("oc_drawings_EURUSD", JSON.stringify([drawing("a1")]));
    const first = await runDataMigration();
    expect(first.drawings.migrated).toBe(1);
    const second = await runDataMigration();
    expect(second.drawings.migrated).toBe(0);
    expect(second.drawings.deduped).toBe(1);
    expect(second.drawings.conflicts).toBe(0);
    expect(second.status).toBe("completed");
  });

  it("keeps the cloud copy on a conflict and preserves the local copy in the backup", async () => {
    stubSupabaseEnv();
    signIn();
    const { tables } = installPostgrestMock();
    // Cloud already has d1 (green); local anon copy is red.
    tables.set("drawings", [
      {
        user_id: OWNER,
        symbol: "EURUSD",
        timeframe: "15m",
        drawing_id: "d1",
        drawing: drawing("d1", { color: "#00ff00" }),
        updated_at: "2026-11-27T00:00:00.000Z",
      },
    ]);
    localStorage.setItem("oc_drawings_EURUSD", JSON.stringify([drawing("d1", { color: "#ff0000" }), drawing("a9")]));
    const summary = await runDataMigration();
    expect(summary.drawings.migrated).toBe(1); // only a9
    expect(summary.drawings.conflicts).toBe(1);
    expect(summary.drawings.deduped).toBe(0);
    // The cloud row for d1 is untouched (still green).
    const cloud = (tables.get("drawings") ?? []).find((r) => r.drawing_id === "d1");
    expect((cloud?.drawing as DrawingLine).color).toBe("#00ff00");
    // The red local copy survives in the backup.
    expect(readBackup()!.keys["oc_drawings_EURUSD"]).toContain("#ff0000");
    expect(summary.status).toBe("completed");
  });

  it("reports nothing to migrate honestly when localStorage holds no legacy data", async () => {
    stubSupabaseEnv();
    signIn();
    installPostgrestMock();
    const summary = await runDataMigration();
    expect(summary.status).toBe("completed");
    expect(summary.drawings.found).toBe(0);
    expect(summary.drawings.migrated).toBe(0);
    expect(summary.discovered.localDrawings).toBe(0);
    // The only key present is the auth token itself (session state, not data).
    expect(summary.discovered.keys).toBe(1);
  });

  it("flushes Phase 2 legacy imports (favorites) to Supabase", async () => {
    stubSupabaseEnv();
    signIn();
    const { tables } = installPostgrestMock();
    localStorage.setItem("watchlist_favorites", JSON.stringify(["EURUSD", "XAUUSD"]));
    // The legacy import runs once per module load, so isolate it with a
    // fresh module (earlier tests already touched the collection).
    vi.resetModules();
    const { setAdapter } = await import("../adapter/registry.ts");
    const { createTestAdapter } = await import("./test-adapter.ts");
    setAdapter(createTestAdapter());
    const { runDataMigration: freshRun } = await import("../services/migration.ts");
    const summary = await freshRun();
    const favs = summary.collections.find((c) => c.name === "favorites");
    expect(favs?.imported).toBe(2);
    expect(favs?.uploaded).toBe(true);
    expect(readBackup()?.keys.watchlist_favorites).toBe(JSON.stringify(["EURUSD", "XAUUSD"]));
    expect((tables.get("watchlist_favorites") ?? []).map((r) => r.symbol).sort()).toEqual(["EURUSD", "XAUUSD"]);
  });
});
