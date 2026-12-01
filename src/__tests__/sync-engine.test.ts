import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKOFF_MAX_MS,
  backoffDelayMs,
  discardQueuedWrite,
  getRetryState,
  listOutboxRepairs,
  notifyDrainResult,
  pendingOpsForScope,
  pendingSupabaseWrites,
  resetRetryState,
  retrySupabaseWrites,
} from "../services/supabase.ts";
import {
  getSyncLedger,
  getTableAck,
  tableSyncState,
} from "../services/syncDiagnostics.ts";
import {
  downloadQuarantine,
  getOutboxHealth,
  listQuarantines,
  quarantineOutbox,
} from "../services/syncRecovery.ts";
import {
  favoritesCollection,
  journalCollection,
  journalEntryToRow,
  paperAccountsCollection,
  paperHistoryCollection,
  reloadCollection,
  templatesCollection,
  type FavoriteRow,
} from "../services/persistence.ts";
import { supabaseRows } from "../services/supabase.ts";
import { listPreserved } from "../services/sync/preserved.ts";
import { getSyncDiagnostics } from "../services/syncDiagnostics.ts";
import {
  defaultCatalog,
  loadCatalogFromCloud,
  syncCatalogToCloud,
} from "../pages/chart/watchlistCatalog.ts";
import { FakeSyncServer } from "./sync-v2-fake-server.ts";

const REF = "sgnnvnvejarygpzydaqk";

function fakeJwt(sub: string, remainingSeconds = 3600): string {
  const payload = btoa(JSON.stringify({ sub, app_metadata: { nexus_owner: true }, exp: Math.floor(Date.now() / 1000) + remainingSeconds }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${payload}.signature`;
}

function signIn(sub = "user-123", remainingSeconds = 3600): void {
  vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
  localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ access_token: fakeJwt(sub, remainingSeconds) }));
}

function outboxKey(): string {
  return `nexus-sync-v1:${encodeURIComponent(`https://${REF}.supabase.co`)}:${encodeURIComponent("user-123")}`;
}

function favRow(symbol: string, sortOrder = 0): FavoriteRow {
  return {
    id: symbol,
    user_id: "user-123",
    symbol,
    sort_order: sortOrder,
    revision: 1,
    deleted_at: null,
    created_at: "2026-11-27T00:00:00.000Z",
    updated_at: "2026-11-27T00:00:00.000Z",
  };
}

/** The fake server's op for the most recent RPC call to a table. */
function lastRpcOp(server: FakeSyncServer, table: string) {
  const bodies = server.rpcBodies.filter((b) => b.p_operations.some((op) => op.table === table));
  return bodies[bodies.length - 1]!.p_operations.find((op) => op.table === table)!;
}

afterEach(() => {
  vi.unstubAllEnvs();
  localStorage.clear();
  vi.restoreAllMocks();
  resetRetryState();
  vi.useRealTimers();
});

describe("exponential backoff", () => {
  it("grows (1s, 2s, 4s…) with ±25% jitter and caps at 5 minutes", () => {
    const fixed = () => 0.5; // no jitter: delay == the exponential value
    expect(backoffDelayMs(0, fixed)).toBe(1_000);
    expect(backoffDelayMs(1, fixed)).toBe(2_000);
    expect(backoffDelayMs(2, fixed)).toBe(4_000);
    expect(backoffDelayMs(10, fixed)).toBe(1_024_000 > BACKOFF_MAX_MS ? BACKOFF_MAX_MS : 1_024_000);
    expect(backoffDelayMs(30, fixed)).toBe(BACKOFF_MAX_MS);
    // Jitter stays within ±25% of the exponential value.
    for (let attempt = 0; attempt < 6; attempt++) {
      const base = Math.min(BACKOFF_MAX_MS, 1_000 * 2 ** attempt);
      for (let i = 0; i < 20; i++) {
        const delay = backoffDelayMs(attempt);
        expect(delay).toBeGreaterThanOrEqual(Math.round(base * 0.75));
        expect(delay).toBeLessThanOrEqual(Math.round(base * 1.25));
      }
    }
  });

  it("never gets stuck: attempts are unbounded and there is no stuck state", () => {
    resetRetryState();
    for (let i = 0; i < 15; i++) notifyDrainResult(false, "boom");
    expect(getRetryState().attempts).toBe(15);
    expect("stuck" in getRetryState()).toBe(false);
    notifyDrainResult(true);
    expect(getRetryState().attempts).toBe(0);
    expect(getRetryState().lastError).toBeNull();
  });

  it("advances exponential backoff when the automatic timer retries a failed write", async () => {
    vi.useFakeTimers();
    signIn();
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(false);
    expect(getRetryState().attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(getRetryState().nextRetryAtMs - Date.now());
    expect(getRetryState().attempts).toBe(2);
    expect(server.rpcBodies).toHaveLength(2);
  });
});

describe("preserved archive (server-side merge, no blocking conflict)", () => {
  it("archives the local loser when the cloud edit is newer, keeps the cloud version visible, and never blocks", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    // 1. Save a favorite (acked) — synced baseline revision 1.
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    expect(getTableAck("watchlist_favorites").lastAckAt).not.toBeNull();

    // 2. Edit it locally while the next write fails (offline) — local
    //    edit queued, baseline stays 1.
    server.fail(503);
    expect(await favoritesCollection.save({ ...favRow("EURUSD"), sort_order: 5 })).toBe(false);
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(5);
    server.heal();

    // 3. Another device changed the same row (revision 2, newer HLC).
    server.seed("watchlist_favorites", { ...favRow("EURUSD", 9), revision: 2, updated_at: "2026-11-27T01:00:00.000Z" }, 2, { ms: Date.now() + 60_000, counter: 0, node: "other" });
    await favoritesCollection.load();
    // The cloud version is what the app shows; the queued local op is
    // still in the journal, so nothing is archived locally yet.
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(9);
    expect(listPreserved()).toHaveLength(0);

    // 4. The drain sends the stale op; the server merges (cloud is
    //    newer) and the receipt mirrors the archived loser.
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    const preserved = listPreserved();
    expect(preserved).toHaveLength(1);
    expect(preserved[0]!.table).toBe("watchlist_favorites");
    expect(preserved[0]!.reason).toBe("same-row-both-edited");
    expect((preserved[0]!.local_content as FavoriteRow).sort_order).toBe(5);
    expect((preserved[0]!.remote_content as FavoriteRow).sort_order).toBe(9);
    // The cloud version stays live, and the table is "synced" — the
    // preserved loser is non-blocking review, not a conflict state.
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(9);
    expect(getSyncDiagnostics().tables.find((t) => t.table === "watchlist_favorites")?.state).toBe("synced");
    expect(getSyncDiagnostics().preserved).toHaveLength(1);
  });

  it("archives the cloud loser when the local edit is newer", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    expect(await favoritesCollection.save(favRow("GBPUSD"))).toBe(true);
    server.fail(503);
    expect(await favoritesCollection.save({ ...favRow("GBPUSD"), sort_order: 7 })).toBe(false);
    server.heal();
    // The cloud edit carries an OLDER HLC than the local op.
    server.seed("watchlist_favorites", { ...favRow("GBPUSD", 3), revision: 2 }, 2, { ms: 1000, counter: 0, node: "other" });
    await favoritesCollection.load();
    expect(favoritesCollection.get("GBPUSD")?.sort_order).toBe(3);
    expect(await retrySupabaseWrites()).toBe(true);
    // The server merged: local wins live, cloud loser archived.
    expect(server.getRow("watchlist_favorites", "watchlist_favorites:GBPUSD")!.row.sort_order).toBe(7);
    const preserved = listPreserved();
    expect(preserved).toHaveLength(1);
    expect((preserved[0]!.local_content as FavoriteRow).sort_order).toBe(3);
    // A fresh load shows the merged (local-winning) row.
    await favoritesCollection.load();
    expect(favoritesCollection.get("GBPUSD")?.sort_order).toBe(7);
  });

  it("does not archive anything when only one side changed", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    expect(await favoritesCollection.save(favRow("XAUUSD"))).toBe(true);
    // Only the cloud changed (revision 2, different content).
    server.seed("watchlist_favorites", { ...favRow("XAUUSD", 6), revision: 2 }, 2, { ms: Date.now() + 60_000, counter: 0, node: "other" });
    await favoritesCollection.load();
    expect(listPreserved()).toHaveLength(0);
    expect(favoritesCollection.get("XAUUSD")?.sort_order).toBe(6);
  });
});

describe("tombstone propagation", () => {
  it("drops a local row when the cloud tombstones it", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    expect(favoritesCollection.get("EURUSD")).not.toBeNull();

    // Deleted on another device (tombstone, revision 2).
    server.seed("watchlist_favorites", { ...favRow("EURUSD"), revision: 2, deleted_at: "2026-11-27T01:00:00.000Z" }, 2, { ms: Date.now() + 60_000, counter: 0, node: "other" });
    await favoritesCollection.load();
    expect(favoritesCollection.get("EURUSD")).toBeNull();
    expect(favoritesCollection.getAll()).toHaveLength(0);
  });

  it("retains a confirmed tombstone base for an explicit re-add", async()=>{
    signIn();
    const server = new FakeSyncServer();
    server.seed("watchlist_favorites", {...favRow("EURUSD"), revision: 9, deleted_at: "2026-11-27T01:00:00.000Z"}, 9, { ms: 1000, counter: 0, node: "other" });
    vi.stubGlobal("fetch", server.handle);
    await favoritesCollection.load();
    expect(favoritesCollection.get("EURUSD")).toBeNull();
    expect(favoritesCollection.deletedKeys()).toContain("EURUSD");
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    // The re-add is an upsert against the tombstone's revision 9 —
    // the server assigns the new revision; the client never stamps one.
    const op = lastRpcOp(server, "watchlist_favorites");
    expect(op.base_revision).toBe(9);
    expect(op.kind).toBe("upsert");
    expect(op.row.deleted_at).toBeNull();
    expect(op.row.revision).toBeUndefined();
  });

  it("accepts a newer explicit remote resurrection but not a stale live row",async()=>{
    signIn();
    const server = new FakeSyncServer();
    server.seed("watchlist_favorites", {...favRow("EURUSD"), revision: 9, deleted_at: "2026-11-27T01:00:00.000Z"}, 9, { ms: 1000, counter: 0, node: "other" });
    vi.stubGlobal("fetch", server.handle);
    await favoritesCollection.load();
    server.seed("watchlist_favorites", {...favRow("EURUSD"), revision: 8, deleted_at: null}, 8, { ms: 2000, counter: 0, node: "other" });
    await favoritesCollection.load();
    expect(favoritesCollection.get("EURUSD")).toBeNull();
    server.seed("watchlist_favorites", {...favRow("EURUSD"), revision: 10, deleted_at: null}, 10, { ms: 3000, counter: 0, node: "other" });
    await favoritesCollection.load();
    expect(favoritesCollection.get("EURUSD")?.revision).toBe(10);
  });

  it("a local edit against a cloud tombstone is archived (edit-vs-delete), never resurrected", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    // Local edit while the write fails (unsynced).
    server.fail(503);
    expect(await favoritesCollection.save({ ...favRow("EURUSD"), sort_order: 11 })).toBe(false);
    server.heal();

    // The cloud tombstoned the row — the tombstone wins.
    server.seed("watchlist_favorites", { ...favRow("EURUSD"), revision: 2, deleted_at: "2026-11-27T01:00:00.000Z" }, 2, { ms: Date.now() + 60_000, counter: 0, node: "other" });
    await favoritesCollection.load();
    expect(favoritesCollection.get("EURUSD")).toBeNull();
    // The drain sends the stale edit; the server archives it instead
    // of resurrecting the row.
    expect(await retrySupabaseWrites()).toBe(true);
    expect(server.getRow("watchlist_favorites", "watchlist_favorites:EURUSD")!.row.deleted_at).toBeTruthy();
    const preserved = listPreserved();
    expect(preserved).toHaveLength(1);
    expect(preserved[0]!.reason).toBe("edit-vs-delete");
    expect((preserved[0]!.local_content as FavoriteRow).sort_order).toBe(11);
  });

  it("a local delete is a tombstone upsert, not a hard delete", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    server.rpcBodies.length = 0;
    expect(await favoritesCollection.remove("EURUSD")).toBe(true);
    expect(server.rpcBodies).toHaveLength(1);
    const op = server.rpcBodies[0]!.p_operations[0]!;
    expect(op.table).toBe("watchlist_favorites");
    expect(op.kind).toBe("tombstone");
    expect(op.row.deleted_at).toBeTruthy();
    expect(op.row.revision).toBeUndefined();
  });
});

describe("outbox recovery", () => {
  it("promotes exact generic collection receipts after a later drain",async()=>{
    signIn();
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    expect(await favoritesCollection.save(favRow("EURUSD",4))).toBe(false);
    expect(favoritesCollection.get("EURUSD")?.syncedRevision??0).toBe(0);
    server.heal();
    expect(await retrySupabaseWrites()).toBe(true);
    const row=favoritesCollection.get("EURUSD");
    expect(row?.syncedRevision).toBe(row?.revision);
    expect(pendingSupabaseWrites()).toBe(0);
  });
  it("preserves a local account edit and queues it while the access token is expired", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    signIn("user-123", -1);
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(0);
    expect(await favoritesCollection.save(favRow("EURUSD", 4))).toBe(false);
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(4);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(server.rpcBodies).toHaveLength(1);
    signIn("other-owner");
    expect(favoritesCollection.get("EURUSD")).toBeNull();
    expect(pendingSupabaseWrites()).toBe(0);
    signIn();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(server.rpcBodies).toHaveLength(2);
    expect(pendingSupabaseWrites()).toBe(0);
  });

  it("keeps the live bytes when localStorage rejects the quarantine backup", () => {
    signIn();
    localStorage.setItem(outboxKey(), "invalid queue");
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    expect(quarantineOutbox().quarantined).toBe(false);
    expect(localStorage.getItem(outboxKey())).toBe("invalid queue");
  });

  it("does not acknowledge an operation whose queue write failed", async () => {
    signIn();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("drains the v2 journal in enqueue order", async () => {
    signIn();
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(false);
    expect(await favoritesCollection.save(favRow("GBPUSD"))).toBe(false);
    expect(pendingSupabaseWrites()).toBe(2);
    server.rpcBodies.length = 0; // drop the two failed attempts
    server.heal();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(server.rpcBodies).toHaveLength(2);
    expect(server.rpcBodies.map((b) => (b.p_operations[0]!.row as { symbol: string }).symbol)).toEqual(["EURUSD", "GBPUSD"]);
  });

  it("reports a failed journal retirement after the cloud responds", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const removeItem = localStorage.removeItem;
    vi.spyOn(localStorage, "removeItem").mockImplementation(function (this: Storage, key) {
      if (key.startsWith(outboxKey() + ":entry:")) throw new DOMException("Storage blocked", "SecurityError");
      removeItem.call(this, key);
    });
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    // The server DID ack (the ack was recorded before the local
    // retirement failed), so the op stays queued and re-drains as a
    // duplicate — it is never dropped.
    expect(getTableAck("watchlist_favorites").acks).toBe(1);
  });

  it("detects a corrupt outbox and quarantines it (keeping a backup)", () => {
    signIn();
    localStorage.setItem(outboxKey(), "this is not json");
    const health = getOutboxHealth();
    expect(health.status).toBe("corrupt");
    expect(health.reason).toBeTruthy();
    const result = quarantineOutbox();
    expect(result.quarantined).toBe(true);
    expect(result.quarantineKey).toBeTruthy();
    // The live queue is cleared so sync can resume.
    expect(localStorage.getItem(outboxKey())).toBeNull();
    expect(getOutboxHealth().status).toBe("empty");
    // The quarantined queue is preserved and listed.
    const quarantines = listQuarantines();
    expect(quarantines).toHaveLength(1);
    expect(quarantines[0]!.key).toBe(result.quarantineKey);
    expect(quarantines[0]!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(localStorage.getItem(result.quarantineKey!)!).toBe("this is not json");
    signIn("another-owner");
    expect(listQuarantines()).toEqual([]);
    expect(downloadQuarantine(result.quarantineKey!)).toBe(false);
    signIn();
    expect(listQuarantines().map((item) => item.key)).toEqual([result.quarantineKey]);
  });

  it("keeps valid large legacy queues readable and never quarantines them for size", () => {
    signIn();
    const rows = Array.from({ length: 300 }, (_, i) => ({
      id: `w${i}`, path: "/watchlists?on_conflict=user_id,name", method: "POST",
      body: JSON.stringify({ name: "x".repeat(6000) }),
    }));
    const raw = JSON.stringify(rows);
    localStorage.setItem(outboxKey(), raw);
    const health = getOutboxHealth();
    expect(health.status).toBe("ok");
    expect(health.count).toBe(300);
    expect(health.bytes).toBeGreaterThan(1_500_000);
    // Legacy v1 entries are not drained by the v2 journal — the cutover
    // migrates them. They are readable and never quarantined for size.
    expect(pendingSupabaseWrites()).toBe(0);
    expect(quarantineOutbox().quarantined).toBe(false);
    expect(localStorage.getItem(outboxKey())).toBe(raw);
  });

  it("does not quarantine a healthy outbox", () => {
    signIn();
    const result = quarantineOutbox();
    expect(result.quarantined).toBe(false);
    expect(result.reason).toBe("outbox is empty");
  });

  it("allows recovery of a legacy queue whose JSON list contains an invalid operation", () => {
    signIn();
    const raw = JSON.stringify([{ id: "invalid", path: "/journal_entries?on_conflict=id", method: "PATCH" }]);
    localStorage.setItem(outboxKey(), raw);
    expect(getOutboxHealth().status).toBe("corrupt");
    const result = quarantineOutbox();
    expect(result.quarantined).toBe(true);
    expect(localStorage.getItem(outboxKey())).toBeNull();
    expect(localStorage.getItem(result.quarantineKey!)).toBe(raw);
  });
});

describe("diagnostics honesty", () => {
  it("never labels a table 'Synced' without an acknowledged write", () => {
    signIn();
    // No writes yet: every table is local-only, never synced.
    expect(tableSyncState("watchlists", { pending: 0, attention: 0, retryAttempts: 0 })).toBe("local");
    expect(tableSyncState("drawings", { pending: 0, attention: 0, retryAttempts: 0 })).toBe("local");
    const diag = getSyncDiagnostics();
    expect(diag.tables.find((t) => t.table === "watchlists")?.state).toBe("local");
    expect(diag.tables.find((t) => t.table === "watchlists")?.lastAckAt).toBeNull();
  });

  it("labels a table 'Synced' only after an acknowledged write", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    const ack = getTableAck("watchlist_favorites");
    expect(ack.lastAckAt).not.toBeNull();
    expect(ack.acks).toBeGreaterThan(0);
    const diag = getSyncDiagnostics();
    const row = diag.tables.find((t) => t.table === "watchlist_favorites")!;
    expect(row.state).toBe("synced");
    expect(row.lastAckAt).toBe(ack.lastAckAt);
    expect(row.pending).toBe(0);
    signIn("another-owner");
    expect(getTableAck("watchlist_favorites").lastAckAt).toBeNull();
    signIn();
    expect(getTableAck("watchlist_favorites").lastAckAt).toBe(ack.lastAckAt);
  });

  it("reports 'saving' while writes are pending and 'retrying' while the backoff runs", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    // A pending write (queued but not yet drained) is "saving", not "synced".
    expect(tableSyncState("watchlists", { pending: 2, attention: 0, retryAttempts: 0 })).toBe("saving");
    // After consecutive failures the retry keeps running — never "stuck".
    for (let i = 0; i < 10; i++) notifyDrainResult(false, "down");
    expect(tableSyncState("watchlists", { pending: 2, attention: 0, retryAttempts: getRetryState().attempts })).toBe("retrying");
    expect(getSyncDiagnostics().retry.attempts).toBe(10);
    expect("stuck" in getSyncDiagnostics().retry).toBe(false);
  });

  it("reloadCollection re-merges a table and is safe to call for any table", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    await reloadCollection("watchlist_favorites");
    expect(getSyncLedger().tables["watchlist_favorites"]).toBeUndefined();
  });
});

describe("non-UUID ids are never sent", () => {
  it("omits the local list ids (red/tradingview) from the watchlists upsert", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    expect(await syncCatalogToCloud(defaultCatalog())).toBe(true);
    const ops = server.rpcBodies.flatMap((b) => b.p_operations).filter((op) => op.table === "watchlists");
    expect(ops).toHaveLength(2); // Red list + My watchlist; hotlists never upload
    expect(ops.map((op) => op.row.name as string).sort()).toEqual(["My watchlist", "Red list"]);
    for (const op of ops) expect(op.row.id).toBeUndefined();
  });

  it("splits mixed server UUID and new local watchlists into separate RPC ops", async () => {
    signIn();
    const server = new FakeSyncServer();
    const redId = "11111111-1111-4111-8111-111111111111";
    const at = "2026-11-27T00:00:00.000Z";
    server.seed("watchlists", { id: redId, user_id: "user-123", name: "Red list", symbols: ["NASDAQ:MSFT"], groups: [], is_default: false, revision: 2, deleted_at: null, created_at: at, updated_at: at }, 2, { ms: 1000, counter: 0, node: "other" });
    vi.stubGlobal("fetch", server.handle);
    const merged = await loadCatalogFromCloud(defaultCatalog());
    expect(await syncCatalogToCloud(merged)).toBe(true);
    const ops = server.rpcBodies.flatMap((b) => b.p_operations).filter((op) => op.table === "watchlists");
    expect(ops).toHaveLength(2);
    expect(ops.find((op) => op.row.name === "Red list")?.row.id).toBe(redId);
    expect(ops.find((op) => op.row.name === "forex")?.row.id).toBeUndefined();
  });

  it("merges cloud rows by name while preserving local editor identities", async () => {
    signIn();
    const server = new FakeSyncServer();
    const redId = "11111111-1111-4111-8111-111111111111";
    const forexId = "22222222-2222-4222-8222-222222222222";
    server.seed("watchlists", { id: redId, user_id: "user-123", name: "Red list", symbols: ["NASDAQ:MSFT"], groups: [], is_default: false, revision: 2, deleted_at: null, created_at: "2026-11-27T00:00:00.000Z", updated_at: "2026-11-27T01:00:00.000Z" }, 2, { ms: 1000, counter: 0, node: "other" });
    server.seed("watchlists", { id: forexId, user_id: "user-123", name: "TradingView", symbols: ["FX:GBPUSD"], groups: [], is_default: true, revision: 2, deleted_at: null, created_at: "2026-11-27T00:00:00.000Z", updated_at: "2026-11-27T01:00:00.000Z" }, 2, { ms: 1000, counter: 0, node: "other" });
    vi.stubGlobal("fetch", server.handle);
    const merged = await loadCatalogFromCloud(defaultCatalog());
    const red = merged.lists.find((l) => l.name === "Red list")!;
    expect(red.id).toBe("red");
    expect(red.kind).toBe("flagged");
    expect(red.sections[0]!.symbols).toEqual(["NASDAQ:MSFT"]);
    expect(merged.activeId).toBe("tradingview");
    expect(merged.lists.filter((l) => l.kind === "hotlist")).toHaveLength(9);
  });

  it("omits non-UUID ids for name-keyed rows but keeps the id for id-keyed rows", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const stamp = "2026-11-27T00:00:00.000Z";
    await templatesCollection.save({ id: "legacy-template-1", user_id: "user-123", name: "T", layout_type: "SINGLE", content: [], is_default: false, revision: 1, deleted_at: null, created_at: stamp, updated_at: stamp });
    expect(lastRpcOp(server, "chart_templates").row.id).toBeUndefined();
    await paperAccountsCollection.save({ id: "demo", user_id: "user-123", label: "Demo Account", balance: 10000, equity: 10000, margin: 0, free_margin: 10000, starting_balance: 10000, leverage: 100, status: "ACTIVE", phase: "LIVE", revision: 1, deleted_at: null, created_at: stamp, updated_at: stamp });
    expect(lastRpcOp(server, "paper_accounts").row.id).toBeUndefined();
    const entryId = "33333333-3333-4333-8333-333333333333";
    await journalCollection.save(journalEntryToRow({ id: entryId, accountId: "a", tags: [], notes: "", createdAt: stamp }));
    expect(lastRpcOp(server, "journal_entries").row.id).toBe(entryId);
  });
});

describe("paper_history load ordering", () => {
  it("orders by created_at, not updated_at (the table has no updated_at)", async () => {
    signIn();
    const urls: string[] = [];
    const fetchMock = vi.fn((url: string) => {
      urls.push(url);
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    await paperHistoryCollection.load();
    const historyUrl = urls.find((u) => u.includes("/paper_history?"));
    expect(historyUrl).toBeTruthy();
    expect(historyUrl).not.toContain("order=updated_at");
    expect(historyUrl).toContain("order=created_at.asc");
    await favoritesCollection.load();
    expect(urls.find((u) => u.includes("/watchlist_favorites?"))).toContain("order=updated_at.asc");
  });
});

describe("attention, never dead letters", () => {
  it("marks a 400ing op as attention, keeps it queued, and lets the queue advance past it", async () => {
    signIn();
    const server = new FakeSyncServer();
    let poisoned = true;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (poisoned && url.includes("/rpc/axionex_commit_mutations_v2")) {
        // Only the first RPC call (the poisoned journal entry) fails.
        poisoned = false;
        return { ok: false, status: 400, json: async () => ({ message: "bad request" }) };
      }
      return server.handle(url, init);
    });
    // A poisoned journal entry (malformed as written).
    const entryId = "44444444-4444-4444-8444-444444444444";
    await journalCollection.save(journalEntryToRow({ id: entryId, accountId: "a", tags: [], notes: "poison", createdAt: "2026-11-27T00:00:00.000Z" }));
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getSyncDiagnostics().attentionTotal).toBe(1);
    // Retry: the attention op is skipped for ordering, so the queue
    // advances and a later good write drains. (The drain overall
    // returns false while the attention op remains — the favorite's
    // own ack is what matters here.)
    await favoritesCollection.save(favRow("EURUSD"));
    expect(getTableAck("watchlist_favorites").acks).toBeGreaterThan(0);
    expect(server.getRow("watchlist_favorites", "watchlist_favorites:EURUSD")!.row.sort_order).toBe(0);
    // The poisoned op is still queued (never dead-lettered, never dropped).
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getSyncDiagnostics().attentionTotal).toBe(1);
    expect(Object.keys(localStorage).some((k) => k.includes("dead-letter"))).toBe(false);
  });

  it("does not dead-letter retryable failures (503) — the op stays queued and retrying", async () => {
    signIn();
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(false);
    for (let i = 0; i < 5; i++) {
      expect(await retrySupabaseWrites()).toBe(false);
    }
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getSyncDiagnostics().attentionTotal).toBe(0);
    expect(getSyncDiagnostics().tables.find((t) => t.table === "watchlist_favorites")?.state).toBe("retrying");
    expect(Object.keys(localStorage).some((k) => k.includes("dead-letter"))).toBe(false);
  });

  it("discards a queued write on demand only when an acked cloud copy exists", async () => {
    signIn();
    const server = new FakeSyncServer();
    server.fail(503);
    vi.stubGlobal("fetch", server.handle);
    // No acked cloud copy yet: discarding would lose the only upload.
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(false);
    const opId = pendingOpsForScope("watchlist_favorites:EURUSD")[0]!.id;
    expect(await discardQueuedWrite(opId)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    // After the ack, the queued edit may be discarded — local data stays local.
    server.heal();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(await favoritesCollection.save({ ...favRow("EURUSD"), sort_order: 9 })).toBe(true);
    server.fail(503);
    expect(await favoritesCollection.save({ ...favRow("EURUSD"), sort_order: 10 })).toBe(false);
    const editOpId = pendingOpsForScope("watchlist_favorites:EURUSD")[0]!.id;
    expect(await discardQueuedWrite(editOpId)).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(10);
  });

  it("repairs are still recorded when enqueue strips a non-UUID id", async () => {
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    // A direct upsert bypasses the collections' rowOutNamed stripping,
    // so the enqueue-time sanitize is what removes the non-UUID id.
    expect(await supabaseRows.upsert("chart_templates", [{ id: "legacy-template-1", user_id: "user-123", name: "T", layout_type: "SINGLE", content: [], is_default: false, revision: 1, deleted_at: null, created_at: "2026-11-27T00:00:00.000Z", updated_at: "2026-11-27T00:00:00.000Z" }], "user_id,name")).toBe(true);
    expect(lastRpcOp(server, "chart_templates").row.id).toBeUndefined();
    expect(listOutboxRepairs()).toHaveLength(1);
    expect(listOutboxRepairs()[0]!.reason).toContain("legacy-template-1");
  });
});
