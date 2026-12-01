import { afterEach, describe, expect, it, vi } from "vitest";
import { safeStorage } from "../lib/safe-storage.ts";
import {
  favoritesCollection,
  getFavoriteSymbols,
  isOwnerSession,
  isPersistenceActive,
  journalCollection,
  journalEntryToRow,
  journalRowToEntry,
  loadPaperSnapshot,
  ownerId,
  paperPositionsCollection,
  savePaperSnapshot,
  setFavorite,
  templatesCollection,
  type JournalEntryShape,
} from "../services/persistence.ts";
import { dismissPreserved, listPreserved, recordPreserved } from "../services/sync/preserved.ts";
import { FakeSyncServer } from "./sync-v2-fake-server.ts";
import { getCurrentSyncStatus, getSupabaseUserId, pendingSupabaseWrites } from "../services/supabase.ts";
import { installLocksMock } from "./locks-mock.ts";

const REF = "sgnnvnvejarygpzydaqk";

function fakeJwt(sub: string, nexusOwner?: boolean): string {
  const payload = btoa(
    JSON.stringify({
      sub,
      app_metadata: nexusOwner === undefined ? {} : { nexus_owner: nexusOwner },
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${payload}.signature`;
}

function signIn(sub = "user-123", nexusOwner = true): void {
  localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ access_token: fakeJwt(sub, nexusOwner) }));
}

afterEach(() => {
  vi.unstubAllEnvs();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("persistence identity (canonical: Supabase user id)", () => {
  it("is inactive and owner-less with no session", () => {
    expect(ownerId()).toBeNull();
    expect(getSupabaseUserId()).toBeNull();
    expect(isPersistenceActive()).toBe(false);
    expect(isOwnerSession()).toBe(false);
  });

  it("uses the Supabase user id (not the local auth store) once signed in", () => {
    vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    signIn("owner-1", true);
    expect(ownerId()).toBe("owner-1");
    expect(isPersistenceActive()).toBe(true);
    expect(isOwnerSession()).toBe(true);
  });

  it("is not an owner session without the nexus_owner claim", () => {
    vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    signIn("user-2", false);
    expect(ownerId()).toBe("user-2");
    expect(isOwnerSession()).toBe(false);
  });
});

describe("SyncedCollection local cache (offline-first)", () => {
  it("saves to the local cache immediately even with no session", async () => {
    const entry: JournalEntryShape = {
      id: "j1",
      accountId: "acc-1",
      tags: ["test"],
      notes: "hello",
      createdAt: "2026-11-27T00:00:00.000Z",
    };
    expect(await journalCollection.save(journalEntryToRow(entry))).toBe(false); // no session
    const cached = journalCollection.getAll();
    expect(cached).toHaveLength(1);
    expect(cached[0]!.id).toBe("j1");
    expect(cached[0]!.notes).toBe("hello");
    expect(cached[0]!.revision).toBe(1);
  });

  it("tombstones on remove so a stale save cannot resurrect the row", async () => {
    const entry: JournalEntryShape = {
      id: "j2",
      accountId: "acc-1",
      tags: [],
      notes: "bye",
      createdAt: "2026-11-27T00:00:00.000Z",
    };
    await journalCollection.save(journalEntryToRow(entry));
    expect(journalCollection.getAll()).toHaveLength(1);
    await journalCollection.remove("j2");
    expect(journalCollection.getAll()).toHaveLength(0);
    // The tombstone is still in the cache state (it syncs as a delete).
    const raw = JSON.parse(localStorage.getItem("nexus:journal:v1:scope:local") ?? "{}") as {
      tombstones?: Record<string, string>;
    };
    expect(raw.tombstones?.["j2"]).toBeTruthy();
  });

  it("imports legacy localStorage data once (old oc_journal_entries key)", async () => {
    // The legacy import runs once per module load, so isolate it with a
    // fresh module (the earlier tests already touched the collection).
    localStorage.setItem(
      "oc_journal_entries",
      JSON.stringify([
        { id: "legacy-1", accountId: "acc-1", tags: [], notes: "old", createdAt: "2026-11-01T00:00:00.000Z" },
      ]),
    );
    vi.resetModules();
    const fresh = await import("../services/persistence.ts");
    const rows = fresh.journalCollection.getAll();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("legacy-1");
    expect(rows[0]!.revision).toBe(1);
  });

  it("imports legacy favorites once (old watchlist_favorites key)", () => {
    localStorage.setItem("watchlist_favorites", JSON.stringify(["EURUSD", "XAUUSD"]));
    expect(getFavoriteSymbols()).toEqual(new Set(["EURUSD", "XAUUSD"]));
  });

  it("toggles favorites through the central layer", async () => {
    await setFavorite("GBPUSD", true);
    expect(getFavoriteSymbols().has("GBPUSD")).toBe(true);
    await setFavorite("GBPUSD", false);
    expect(getFavoriteSymbols().has("GBPUSD")).toBe(false);
    expect(favoritesCollection.getAll()).toHaveLength(0);
  });

  it("journal rows round-trip through the app shape", () => {
    const entry: JournalEntryShape = {
      id: "j3",
      accountId: "acc-9",
      positionId: "p1",
      symbolName: "EURUSD",
      side: "BUY",
      entryPrice: 1.1,
      exitPrice: 1.12,
      pnl: 20,
      emotion: "calm",
      setupType: "breakout",
      rating: 5,
      tags: ["a"],
      notes: "n",
      createdAt: "2026-11-27T00:00:00.000Z",
    };
    const roundTripped = journalRowToEntry(journalEntryToRow(entry));
    expect(roundTripped).toEqual(entry);
  });
});

describe("preserved archive durability",()=>{
  const entry = {
    id: "x1", table: "drawings", row_key: "drawing:FX:EURUSD:d1", field_key: null,
    local_content: { price: 1 }, remote_content: { price: 2 }, base_content: null,
    local_revision: 1, remote_revision: 2, reason: "same-row-both-edited",
    created_at: new Date().toISOString(),
  };
  it("never replaces a corrupt preserved archive with a new entry",()=>{
    const key="nexus:sync:preserved:v1";
    localStorage.setItem(key,"{");
    expect(recordPreserved(entry)).toBe(false);
    expect(dismissPreserved("x1")).toBe(false);
    expect(localStorage.getItem(key)).toBe("{");
  });
  it("does not report a preserved entry when storage refused the operation",()=>{
    vi.stubEnv("VITE_SUPABASE_URL",`https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY","fixture");
    signIn();
    const checkpoint=vi.spyOn(safeStorage,"setJSON").mockReturnValue(false);
    expect(recordPreserved(entry)).toBe(false);
    expect(listPreserved()).toHaveLength(0);
    checkpoint.mockRestore();
    expect(recordPreserved(entry)).toBe(true);
    vi.spyOn(safeStorage,"setJSON").mockReturnValue(false);
    expect(dismissPreserved("x1")).toBe(false);
    expect(listPreserved()).toHaveLength(1);
  });
});

describe("collection checkpoint failures", () => {
  it.each(["{","null","{\"rows\":[null]}","{\"rows\":[],\"tombstones\":42}"])("preserves unreadable collection bytes %s",async(raw)=>{
    vi.stubEnv("VITE_SUPABASE_URL","");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY","");
    const key="nexus:journal:v1:scope:local";
    localStorage.setItem(key,raw);
    const row=journalEntryToRow({id:"new",accountId:"demo",tags:[],notes:"new",createdAt:"2026-11-30T00:00:00Z"});
    expect(await journalCollection.save(row)).toBe(false);
    expect(journalCollection.saveLocal([row])).toBe(false);
    expect(localStorage.getItem(key)).toBe(raw);
  });
  it("never sends mutations when the local checkpoint was rejected",async()=>{
    vi.stubEnv("VITE_SUPABASE_URL",`https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY","fixture");
    signIn();
    const row=journalEntryToRow({id:"quota-entry",accountId:"demo",tags:[],notes:"before",createdAt:"2026-11-30T00:00:00Z"});
    expect(journalCollection.saveLocal([row])).toBe(true);
    const original=safeStorage.setJSON.bind(safeStorage);
    const checkpoint=vi.spyOn(safeStorage,"setJSON").mockImplementation((key,value)=>{
      if(key.startsWith("nexus:journal:v1:scope:"))return false;
      return original(key,value);
    });
    const fetcher=vi.fn();
    vi.stubGlobal("fetch",fetcher);
    try{
      const current=journalCollection.get("quota-entry")!;
      expect(await journalCollection.save({...current,notes:"after"})).toBe(false);
      expect(await journalCollection.saveMany([{...current,notes:"batch"}])).toBe(false);
      expect(await journalCollection.remove(current.id)).toBe(false);
      checkpoint.mockClear();
      expect(journalCollection.saveLocal([{...current,notes:"local"}])).toBe(false);
      expect(checkpoint).toHaveBeenCalledWith(expect.stringMatching(/^nexus:journal:v1:scope:/),expect.any(Object));
      expect(journalCollection.get(current.id)?.notes).toBe("before");
      expect(pendingSupabaseWrites()).toBe(0);
      expect(fetcher).not.toHaveBeenCalled();
      expect(getCurrentSyncStatus().detail).toContain("checkpoint");
    }finally{vi.unstubAllGlobals();}
  });
});

describe("collection account storage", () => {
  it("retains tagged legacy rows and keeps anonymous and other account data outside the active cache", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "fixture-key");
    const source = [
      { ...journalEntryToRow({ id: "owner-a-entry", accountId: "local", tags: [], notes: "Owner A", createdAt: "2026-11-27T00:00:00Z" }), user_id: "owner-a" },
      { ...journalEntryToRow({ id: "owner-b-entry", accountId: "local", tags: [], notes: "Owner B", createdAt: "2026-11-27T00:00:00Z" }), user_id: "owner-b" },
      journalEntryToRow({ id: "local-entry", accountId: "local", tags: [], notes: "Local", createdAt: "2026-11-27T00:00:00Z" }),
    ];
    const legacy = JSON.stringify({ rows: source, tombstones: {} });
    localStorage.setItem("nexus:journal:v1", legacy);
    expect(journalCollection.getAll().map((row) => row.notes)).toEqual(["Local"]);
    signIn("owner-a", true);
    expect(journalCollection.getAll().map((row) => row.notes)).toEqual(["Owner A"]);
    journalCollection.saveLocal([{ ...source[0]!, notes: "Owner A updated" }]);
    signIn("owner-b", true);
    expect(journalCollection.getAll().map((row) => row.notes)).toEqual(["Owner B"]);
    expect(await journalCollection.save(source[0]!)).toBe(false);
    signIn("owner-a", true);
    expect(journalCollection.getAll().map((row) => row.notes)).toEqual(["Owner A updated"]);
    expect(localStorage.getItem("nexus:journal:v1")).toBe(legacy);
  });
});

describe("templates collection (upsert by name)", () => {
  it("reuses the same row id when saving a template with an existing name", async () => {
    await templatesCollection.save({
      id: "t-1",
      user_id: "",
      name: "My layout",
      layout_type: "SINGLE",
      content: [],
      is_default: false,
      revision: 1,
      deleted_at: null,
      created_at: "2026-11-27T00:00:00.000Z",
      updated_at: "2026-11-27T00:00:00.000Z",
    });
    await templatesCollection.save({
      id: "t-2",
      user_id: "",
      name: "My layout",
      layout_type: "SINGLE",
      content: [{ version: 1 }],
      is_default: false,
      revision: 1,
      deleted_at: null,
      created_at: "2026-11-27T00:00:00.000Z",
      updated_at: "2026-11-27T00:00:00.000Z",
    });
    const rows = templatesCollection.getAll();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("t-1"); // same row, not a duplicate
    expect(rows[0]!.revision).toBe(2);
  });
});

describe("paper snapshot (local cache)", () => {
  it("records related writes in order without waiting for the older snapshot's network acknowledgement", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    signIn();
    const server = new FakeSyncServer();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let held = true;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      // Hold the first RPC call so the second snapshot queues behind it.
      if (held && url.includes("/rpc/axionex_commit_mutations_v2")) {
        held = false;
        await pending;
      }
      return server.handle(url, init);
    });
    const now = "2026-11-27T00:00:00Z";
    const base = { user_id: "user-123", revision: 1, deleted_at: null, created_at: now, updated_at: now };
    const account = {
      ...base, id: "11111111-1111-4111-8111-111111111111", label: "Demo Account",
      balance: 1000, equity: 1000, margin: 1, free_margin: 999, starting_balance: 1000,
      leverage: 100, status: "ACTIVE", phase: "LIVE",
    };
    const position = {
      ...base, id: "22222222-2222-4222-8222-222222222222", account_id: account.id,
      symbol: "EURUSD", side: "BUY", quantity: 1, entry_price: 1, current_price: 1,
      unrealized_pnl: 0, margin: 1, take_profit: null, stop_loss: null,
      opened_at: now, idempotency_key: null,
    };
    const opened = savePaperSnapshot({ account, positions: [position], orders: [], history: [] });
    expect(paperPositionsCollection.get(position.id)).not.toBeNull();
    const closed = savePaperSnapshot({ account: { ...account, margin: 0 }, positions: [], orders: [], history: [] });
    expect(paperPositionsCollection.get(position.id)).toBeNull();
    expect(pendingSupabaseWrites()).toBe(4);
    release();
    await expect(Promise.all([opened, closed])).resolves.toEqual([true, true]);
    expect(paperPositionsCollection.get(position.id)).toBeNull();
  });

  it("saves and loads a snapshot from the local cache with no session", async () => {
    const ok = await savePaperSnapshot({
      account: {
        id: "pa-1",
        user_id: "",
        label: "Demo Account",
        balance: 100000,
        equity: 100000,
        margin: 0,
        free_margin: 100000,
        starting_balance: 100000,
        leverage: 100,
        status: "ACTIVE",
        phase: "LIVE",
        revision: 1,
        deleted_at: null,
        created_at: "2026-11-27T00:00:00.000Z",
        updated_at: "2026-11-27T00:00:00.000Z",
      },
      positions: [],
      orders: [],
      history: [],
    });
    expect(ok).toBe(false); // no session, so nothing reached Supabase
    const snap = await loadPaperSnapshot();
    expect(snap.account?.id).toBe("pa-1");
    expect(snap.account?.label).toBe("Demo Account");
    expect(snap.account?.balance).toBe(100000);
  });
});

describe("outbox accepts the Phase 2 tables", () => {
  it("queues a journal write to the v2 RPC when signed in", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    signIn("owner-1", true);
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const entry: JournalEntryShape = {
      id: "j9",
      accountId: "acc-1",
      tags: [],
      notes: "sync me",
      createdAt: "2026-11-27T00:00:00.000Z",
    };
    expect(await journalCollection.save(journalEntryToRow(entry))).toBe(true);
    const ops = server.rpcBodies.flatMap((b) => b.p_operations);
    expect(ops).toHaveLength(1);
    expect(ops[0]!.table).toBe("journal_entries");
    expect(ops[0]!.kind).toBe("upsert");
  });
});

describe("alert write lock (Issue #19, dedup)", () => {
  it("creating the same price alert twice across the write lock creates one row", async () => {
    installLocksMock();
    try {
      const { alertsCollection, withAlertWriteLock } = await import("../services/persistence.ts");
      const { findDuplicateAlert } = await import("../lib/price-alerts.ts");
      const at = new Date().toISOString();
      const create = () =>
        withAlertWriteLock(async () => {
          if (findDuplicateAlert(alertsCollection.getAll(), "EURUSD", "above", 1.5)) return false;
          await alertsCollection.save({
            id: `new-${Math.random()}`,
            user_id: "",
            symbol: "EURUSD",
            drawing_id: null,
            condition: { kind: "above", price: 1.5 },
            message: null,
            enabled: true,
            trigger_count: 0,
            last_triggered_at: null,
            created_at: at,
            updated_at: at,
            revision: 1,
            deleted_at: null,
          });
          return true;
        });
      const [a, b] = await Promise.all([create(), create()]);
      expect([a, b].sort()).toEqual([false, true]);
      const armed = alertsCollection
        .getAll()
        .filter((r) => r.symbol === "EURUSD" && r.enabled && Number(r.condition.price) === 1.5);
      expect(armed).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("recordAlertFired bumps one row per drawing, never creates a second row", async () => {
    installLocksMock();
    try {
      const { alertsCollection, recordAlertFired, withAlertWriteLock } = await import("../services/persistence.ts");
      recordAlertFired("drawing-1", "EURUSD", 1.5, 1_700_000_000);
      recordAlertFired("drawing-1", "EURUSD", 1.5, 1_700_000_100);
      // Flush behind the same lock so both recordings have landed.
      await withAlertWriteLock(() => undefined);
      const rows = alertsCollection.getAll().filter((r) => r.drawing_id === "drawing-1");
      expect(rows).toHaveLength(1);
      expect(rows[0]!.trigger_count).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
