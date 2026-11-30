import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKOFF_MAX_MS,
  backoffDelayMs,
  deadLetterKeyFor,
  discardDeadLetter,
  getRetryState,
  listDeadLetters,
  listOutboxRepairs,
  notifyDrainResult,
  pendingSupabaseWrites,
  resetRetryState,
  retryDeadLetter,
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
  getConflicts,
  journalCollection,
  journalEntryToRow,
  paperAccountsCollection,
  paperHistoryCollection,
  recordConflict,
  reloadCollection,
  resolveConflict,
  templatesCollection,
  type FavoriteRow,
} from "../services/persistence.ts";
import { getSyncDiagnostics } from "../services/syncDiagnostics.ts";
import {
  defaultCatalog,
  loadCatalogFromCloud,
  syncCatalogToCloud,
} from "../pages/chart/watchlistCatalog.ts";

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

  it("reports stuck after 10 consecutive failures and resets on success", () => {
    resetRetryState();
    for (let i = 0; i < 9; i++) notifyDrainResult(false, "boom");
    expect(getRetryState().stuck).toBe(false);
    expect(getRetryState().attempts).toBe(9);
    notifyDrainResult(false, "boom");
    expect(getRetryState().stuck).toBe(true);
    expect(getRetryState().attempts).toBe(10);
    notifyDrainResult(true);
    expect(getRetryState().stuck).toBe(false);
    expect(getRetryState().attempts).toBe(0);
    expect(getRetryState().lastError).toBeNull();
  });

  it("advances exponential backoff when the automatic timer retries a failed write", async () => {
    vi.useFakeTimers();
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    vi.stubGlobal("fetch", fetchMock);
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(false);
    expect(getRetryState().attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(getRetryState().nextRetryAtMs - Date.now());
    expect(getRetryState().attempts).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("conflict detection and resolution", () => {
  it("records a conflict when both sides change the same row, keeps the cloud version visible, and preserves the local version", async () => {
    signIn();
    let cloudRows: Record<string, unknown>[] = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "GET" && url.includes("/watchlist_favorites?")) {
        return Promise.resolve({ ok: true, json: async () => cloudRows });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    // 1. Save a favorite (acked) — synced baseline revision 1.
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    expect(getTableAck("watchlist_favorites").lastAckAt).not.toBeNull();

    // 2. Edit it locally while the next write fails (offline) — local
    //    revision 2, still unsynced (baseline stays 1).
    fetchMock.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 503, json: async () => [] }));
    expect(await favoritesCollection.save({ ...favRow("EURUSD"), sort_order: 5 })).toBe(false); // offline: cached, not acked
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(5);

    // 3. Another device changed the same row (revision 2, different content).
    cloudRows = [{ ...favRow("EURUSD", 9), revision: 2, updated_at: "2026-11-27T01:00:00.000Z" }];
    await favoritesCollection.load();

    const conflicts = getConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.table).toBe("watchlist_favorites");
    expect(conflicts[0]!.key).toBe("EURUSD");
    expect((conflicts[0]!.local as FavoriteRow).sort_order).toBe(5);
    expect((conflicts[0]!.remote as FavoriteRow).sort_order).toBe(9);
    // The cloud version is what the app shows.
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(9);
    // The diagnostics surface reports the conflict, not "synced".
    expect(getSyncDiagnostics().tables.find((t) => t.table === "watchlist_favorites")?.state).toBe("conflict");
  });

  it("resolves 'Keep mine' by re-saving the preserved local version", async () => {
    signIn();
    let cloudRows: Record<string, unknown>[] = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/watchlist_favorites?")) {
        return Promise.resolve({ ok: true, json: async () => cloudRows });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await favoritesCollection.save(favRow("GBPUSD"))).toBe(true);
    fetchMock.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 503, json: async () => [] }));
    expect(await favoritesCollection.save({ ...favRow("GBPUSD"), sort_order: 7 })).toBe(false); // offline: cached, not acked
    cloudRows = [{ ...favRow("GBPUSD", 3), revision: 2 }];
    await favoritesCollection.load();
    expect(getConflicts()).toHaveLength(1);

    expect(await resolveConflict("watchlist_favorites", "GBPUSD", "mine")).toBe(true);
    expect(getConflicts()).toHaveLength(0);
    // The local version is back and was re-saved with a higher revision.
    expect(favoritesCollection.get("GBPUSD")?.sort_order).toBe(7);
    expect(favoritesCollection.get("GBPUSD")!.revision).toBeGreaterThan(2);
  });

  it("preserves the recovery copy when the cloud rejects 'Keep mine'", async () => {
    signIn();
    const local = favRow("EURUSD", 7);
    recordConflict("watchlist_favorites", "EURUSD", local, favRow("EURUSD", 3), 2, 3);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 409 }));
    expect(await resolveConflict("watchlist_favorites", "EURUSD", "mine")).toBe(false);
    expect(getConflicts()).toEqual([expect.objectContaining({ key: "EURUSD", local })]);
  });

  it("resolves 'Keep cloud' by keeping the cloud version and clearing the conflict", async () => {
    signIn();
    let cloudRows: Record<string, unknown>[] = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/watchlist_favorites?")) {
        return Promise.resolve({ ok: true, json: async () => cloudRows });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await favoritesCollection.save(favRow("USDJPY"))).toBe(true);
    fetchMock.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 503, json: async () => [] }));
    expect(await favoritesCollection.save({ ...favRow("USDJPY"), sort_order: 4 })).toBe(false); // offline: cached, not acked
    cloudRows = [{ ...favRow("USDJPY", 8), revision: 2 }];
    await favoritesCollection.load();
    expect(getConflicts()).toHaveLength(1);

    expect(await resolveConflict("watchlist_favorites", "USDJPY", "cloud")).toBe(true);
    expect(getConflicts()).toHaveLength(0);
    expect(favoritesCollection.get("USDJPY")?.sort_order).toBe(8);
  });

  it("does not report a conflict when only one side changed", async () => {
    signIn();
    let cloudRows: Record<string, unknown>[] = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/watchlist_favorites?")) {
        return Promise.resolve({ ok: true, json: async () => cloudRows });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await favoritesCollection.save(favRow("XAUUSD"))).toBe(true);
    // Only the cloud changed (revision 2, different content).
    cloudRows = [{ ...favRow("XAUUSD", 6), revision: 2 }];
    await favoritesCollection.load();
    expect(getConflicts()).toHaveLength(0);
    expect(favoritesCollection.get("XAUUSD")?.sort_order).toBe(6);
  });
});

describe("tombstone propagation", () => {
  it("drops a local row when the cloud tombstones it", async () => {
    signIn();
    let cloudRows: Record<string, unknown>[] = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/watchlist_favorites?")) {
        return Promise.resolve({ ok: true, json: async () => cloudRows });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    expect(favoritesCollection.get("EURUSD")).not.toBeNull();

    // Deleted on another device (tombstone, revision 2).
    cloudRows = [{ ...favRow("EURUSD"), revision: 2, deleted_at: "2026-11-27T01:00:00.000Z" }];
    await favoritesCollection.load();
    expect(favoritesCollection.get("EURUSD")).toBeNull();
    expect(favoritesCollection.getAll()).toHaveLength(0);
  });

  it("retains a confirmed tombstone base for an explicit re-add", async()=>{
    signIn();
    const remote={...favRow("EURUSD"),revision:9,deleted_at:"2026-11-27T01:00:00.000Z"};
    const fetchMock=vi.fn(async(_url:string,init?:RequestInit)=>({ok:true,json:async()=>init?.method==="POST"?[]:[remote]}));
    vi.stubGlobal("fetch",fetchMock);
    await favoritesCollection.load();
    expect(favoritesCollection.get("EURUSD")).toBeNull();
    expect(favoritesCollection.deletedKeys()).toContain("EURUSD");
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    const post=fetchMock.mock.calls.find(([,init])=>init?.method==="POST");
    expect(JSON.parse(String(post?.[1]?.body))[0]).toMatchObject({revision:10,deleted_at:null});
  });

  it("accepts a newer explicit remote resurrection but not a stale live row",async()=>{
    signIn();
    let cloudRows:Record<string,unknown>[]=[{...favRow("EURUSD"),revision:9,deleted_at:"2026-11-27T01:00:00.000Z"}];
    vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>cloudRows})));
    await favoritesCollection.load();
    cloudRows=[{...favRow("EURUSD"),revision:8,deleted_at:null}];
    await favoritesCollection.load();
    expect(favoritesCollection.get("EURUSD")).toBeNull();
    cloudRows=[{...favRow("EURUSD"),revision:10,deleted_at:null}];
    await favoritesCollection.load();
    expect(favoritesCollection.get("EURUSD")?.revision).toBe(10);
  });

  it("keeps a local edit made after the delete (it resurrects on the next save)", async () => {
    signIn();
    let cloudRows: Record<string, unknown>[] = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/watchlist_favorites?")) {
        return Promise.resolve({ ok: true, json: async () => cloudRows });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    // Local edit while the write fails (revision 2, unsynced).
    fetchMock.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 503, json: async () => [] }));
    expect(await favoritesCollection.save({ ...favRow("EURUSD"), sort_order: 11 })).toBe(false); // offline: cached, not acked

    // The cloud tombstoned the row at revision 1 — before the local edit.
    cloudRows = [{ ...favRow("EURUSD"), revision: 1, deleted_at: "2026-11-27T01:00:00.000Z" }];
    await favoritesCollection.load();
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(11);
  });

  it("a local delete is a tombstone upsert, not a hard delete", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    fetchMock.mockClear();
    expect(await favoritesCollection.remove("EURUSD")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("POST");
    expect(url).toContain("/watchlist_favorites?");
    const body = JSON.parse(init.body as string) as Array<Record<string, unknown>>;
    expect(body[0]!.deleted_at).toBeTruthy();
    expect(body[0]!.revision).toBeGreaterThan(1);
  });
});

describe("outbox recovery", () => {
  it("promotes exact generic collection receipts after a later drain",async()=>{
    signIn();
    let available=false;
    vi.stubGlobal("fetch",vi.fn(async()=>({ok:available,status:available?200:503,json:async()=>[]})));
    expect(await favoritesCollection.save(favRow("EURUSD",4))).toBe(false);
    expect(favoritesCollection.get("EURUSD")?.syncedRevision??0).toBe(0);
    available=true;
    expect(await retrySupabaseWrites()).toBe(true);
    const row=favoritesCollection.get("EURUSD");
    expect(row?.syncedRevision).toBe(row?.revision);
    expect(pendingSupabaseWrites()).toBe(0);
  });
  it("preserves a local account edit and queues it while the access token is expired", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    signIn("user-123", -1);
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(0);
    expect(await favoritesCollection.save(favRow("EURUSD", 4))).toBe(false);
    expect(favoritesCollection.get("EURUSD")?.sort_order).toBe(4);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    signIn("other-owner");
    expect(favoritesCollection.get("EURUSD")).toBeNull();
    expect(pendingSupabaseWrites()).toBe(0);
    signIn();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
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

  it("resumes a partially copied legacy queue in original order", async () => {
    signIn();
    const raw = JSON.stringify(["first", "second"].map((id) => ({
      id, path: "/journal_entries?on_conflict=id", method: "POST", body: id,
    })));
    localStorage.setItem(outboxKey(), raw);
    const setItem = localStorage.setItem;
    const storageFault = vi.spyOn(localStorage, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key.endsWith(":second")) throw new DOMException("Storage full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<unknown>>()
      .mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    expect(await retrySupabaseWrites()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem(outboxKey())).toBe(raw);
    expect(pendingSupabaseWrites()).toBe(2);
    storageFault.mockRestore();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(fetchMock.mock.calls.map(([, init]) => init.body)).toEqual(["first", "second"]);
    expect(localStorage.getItem(outboxKey())).toBeNull();
    expect(Object.keys(localStorage).some(key=>key.startsWith("nexus:collection-receipt:v1:"))).toBe(false);
  });

  it("reports a failed outbox retirement after the cloud responds", async () => {
    signIn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    const removeItem = localStorage.removeItem;
    vi.spyOn(localStorage, "removeItem").mockImplementation(function (this: Storage, key) {
      if (key.startsWith(outboxKey() + ":entry:")) throw new DOMException("Storage blocked", "SecurityError");
      removeItem.call(this, key);
    });
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    expect(getTableAck("watchlist_favorites").acks).toBe(0);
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
    expect(pendingSupabaseWrites()).toBe(300);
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
    expect(tableSyncState("watchlists", { pending: 0, hasConflict: false, stuck: false })).toBe("local");
    expect(tableSyncState("drawings", { pending: 0, hasConflict: false, stuck: false })).toBe("local");
    const diag = getSyncDiagnostics();
    expect(diag.tables.find((t) => t.table === "watchlists")?.state).toBe("local");
    expect(diag.tables.find((t) => t.table === "watchlists")?.lastAckAt).toBeNull();
  });

  it("labels a table 'Synced' only after an acknowledged write", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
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

  it("reports 'saving' while writes are pending and 'stuck' when the retry gives up", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    // A pending write (queued but not yet drained) is "saving", not "synced".
    expect(tableSyncState("watchlists", { pending: 2, hasConflict: false, stuck: false })).toBe("saving");
    // After 10 consecutive failures the retry is stuck.
    for (let i = 0; i < 10; i++) notifyDrainResult(false, "down");
    expect(tableSyncState("watchlists", { pending: 0, hasConflict: false, stuck: true })).toBe("stuck");
    expect(getSyncDiagnostics().retry.stuck).toBe(true);
  });

  it("reloadCollection re-merges a table and is safe to call for any table", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    await reloadCollection("watchlist_favorites");
    expect(getSyncLedger().tables["watchlist_favorites"]).toBeUndefined();
  });
});

describe("non-UUID ids are never sent", () => {
  it("omits the local list ids (red/tradingview) from the watchlists upsert", async () => {
    signIn();
    const bodies: Array<Record<string, unknown>[]> = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST" && url.includes("/watchlists?")) {
        bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>[]);
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await syncCatalogToCloud(defaultCatalog())).toBe(true);
    expect(bodies).toHaveLength(1);
    const rows = bodies[0]!;
    expect(rows).toHaveLength(2); // Red list + My watchlist; hotlists never upload
    expect(rows.map((r) => r.name).sort()).toEqual(["My watchlist", "Red list"]);
    for (const row of rows) expect(row.id).toBeUndefined();
  });

  it("splits mixed server UUID and new local watchlists into homogeneous PostgREST batches", async () => {
    signIn();
    const redId = "11111111-1111-4111-8111-111111111111";
    const at = "2026-11-27T00:00:00.000Z";
    const cloud = [{ id: redId, user_id: "user-123", name: "Red list", symbols: ["NASDAQ:MSFT"], groups: [], is_default: false, revision: 2, deleted_at: null, created_at: at, updated_at: at }];
    const bodies: Array<Record<string, unknown>[]> = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/watchlists?")) return Promise.resolve({ ok: true, json: async () => cloud });
      if (init?.method === "POST" && url.includes("/watchlists?")) {
        const rows = JSON.parse(init.body as string) as Record<string, unknown>[];
        bodies.push(rows);
        const shapes = new Set(rows.map(row => JSON.stringify(Object.keys(row).sort())));
        if (shapes.size > 1) return Promise.resolve({ ok: false, status: 400, json: async () => ({ message: "All object keys must match" }) });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    }));
    const merged = await loadCatalogFromCloud(defaultCatalog());
    expect(await syncCatalogToCloud(merged)).toBe(true);
    expect(bodies).toHaveLength(2);
    expect(bodies.flat().find(row => row.name === "Red list")?.id).toBe(redId);
    expect(bodies.flat().find(row => row.name === "forex")?.id).toBeUndefined();
  });

  it("merges cloud rows by name while preserving local editor identities", async () => {
    signIn();
    const redId = "11111111-1111-4111-8111-111111111111";
    const forexId = "22222222-2222-4222-8222-222222222222";
    const cloudRows = [
      { id: redId, user_id: "user-123", name: "Red list", symbols: ["NASDAQ:MSFT"], groups: [], is_default: false, revision: 2, deleted_at: null, created_at: "2026-11-27T00:00:00.000Z", updated_at: "2026-11-27T01:00:00.000Z" },
      { id: forexId, user_id: "user-123", name: "TradingView", symbols: ["FX:GBPUSD"], groups: [], is_default: true, revision: 2, deleted_at: null, created_at: "2026-11-27T00:00:00.000Z", updated_at: "2026-11-27T01:00:00.000Z" },
    ];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/watchlists?")) {
        return Promise.resolve({ ok: true, json: async () => cloudRows });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);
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
    const bodies: Record<string, Array<Record<string, unknown>>> = {};
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      const m = /\/rest\/v1\/([^?]+)\?/.exec(url);
      if ((init?.method ?? "GET") === "POST" && m) bodies[m[1]!] = JSON.parse(init?.body as string) as Array<Record<string, unknown>>;
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const stamp = "2026-11-27T00:00:00.000Z";
    await templatesCollection.save({ id: "legacy-template-1", user_id: "user-123", name: "T", layout_type: "SINGLE", content: [], is_default: false, revision: 1, deleted_at: null, created_at: stamp, updated_at: stamp });
    expect(bodies["chart_templates"]![0]!.id).toBeUndefined();
    await paperAccountsCollection.save({ id: "demo", user_id: "user-123", label: "Demo Account", balance: 10000, equity: 10000, margin: 0, free_margin: 10000, starting_balance: 10000, leverage: 100, status: "ACTIVE", phase: "LIVE", revision: 1, deleted_at: null, created_at: stamp, updated_at: stamp });
    expect(bodies["paper_accounts"]![0]!.id).toBeUndefined();
    const entryId = "33333333-3333-4333-8333-333333333333";
    await journalCollection.save(journalEntryToRow({ id: entryId, accountId: "a", tags: [], notes: "", createdAt: stamp }));
    expect(bodies["journal_entries"]![0]!.id).toBe(entryId);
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

describe("dead letters", () => {
  function seedPoisonedJournalEntry(): void {
    localStorage.setItem(outboxKey(), JSON.stringify([
      { id: "op-poison", path: "/journal_entries?on_conflict=id", method: "POST", body: JSON.stringify([{ id: "44444444-4444-4444-8444-444444444444", user_id: "user-123", revision: 1, deleted_at: null, updated_at: "2026-11-27T00:00:00.000Z", account_id: "a", notes: "poison" }]), prefer: "resolution=merge-duplicates,return=minimal" },
    ]));
  }

  it("keeps a rejected operation pending when the recovery store is full", async () => {
    signIn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => [] }));
    seedPoisonedJournalEntry();
    const setItem = localStorage.setItem;
    vi.spyOn(localStorage, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key.startsWith(deadLetterKeyFor("user-123"))) {
        throw new DOMException("Storage full", "QuotaExceededError");
      }
      setItem.call(this, key, value);
    });
    for (let i = 0; i < 5; i++) expect(await retrySupabaseWrites()).toBe(false);
    expect(listDeadLetters()).toHaveLength(0);
    expect(pendingSupabaseWrites()).toBe(1);
  });

  it("dead-letters a permanently-400ing entry after 5 attempts and lets the queue advance", async () => {
    signIn();
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST" && url.includes("/journal_entries?")) {
        return Promise.resolve({ ok: false, status: 400, json: async () => [] });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    seedPoisonedJournalEntry();
    for (let i = 0; i < 5; i++) {
      await retrySupabaseWrites();
    }
    const dead = listDeadLetters();
    expect(dead).toHaveLength(1);
    expect(dead[0]!.status).toBe(400);
    expect(dead[0]!.attempts).toBe(5);
    expect(dead[0]!.table).toBe("journal_entries");
    expect(pendingSupabaseWrites()).toBe(0);
    // The queue moved on: a later good write drains.
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    expect(getTableAck("watchlist_favorites").acks).toBeGreaterThan(0);
    // The dead letter is visible in diagnostics.
    expect(getSyncDiagnostics().deadLetters).toHaveLength(1);
  });

  it("does not dead-letter retryable failures (503)", async () => {
    signIn();
    const fetchMock = vi.fn(() => Promise.resolve({ ok: false, status: 503, json: async () => [] }));
    vi.stubGlobal("fetch", fetchMock);
    seedPoisonedJournalEntry();
    for (let i = 0; i < 5; i++) {
      await retrySupabaseWrites();
    }
    expect(listDeadLetters()).toHaveLength(0);
    expect(pendingSupabaseWrites()).toBe(1);
  });

  it("retries a dead letter (re-queues and drains it) and discards one on demand", async () => {
    signIn();
    const entry = { id: "op-poison", table: "journal_entries", path: "/journal_entries?on_conflict=id", method: "POST", body: "[]", status: 400, error: "sync failed (HTTP 400)", attempts: 5, quarantinedAt: "2026-11-27T02:00:00.000Z" };
    // Per-entry dead-letter keys (Issue #19): one key per entry.
    localStorage.setItem(deadLetterKeyFor("user-123") + "op-poison", JSON.stringify(entry));
    expect(listDeadLetters()).toHaveLength(1);
    // Discard removes it.
    expect(discardDeadLetter("op-poison")).toBe(true);
    expect(listDeadLetters()).toHaveLength(0);
    expect(discardDeadLetter("op-poison")).toBe(false);
    // Retry re-queues and drains it (fetch now OK).
    localStorage.setItem(deadLetterKeyFor("user-123") + "op-poison", JSON.stringify(entry));
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    expect(await retryDeadLetter("op-poison")).toBe(true);
    expect(listDeadLetters()).toHaveLength(0);
    expect(pendingSupabaseWrites()).toBe(0);
  });
});

describe("outbox healing", () => {
  it("repairs an already-queued watchlists write with a non-UUID id and records the repair", async () => {
    signIn();
    const sentBodies: Array<Record<string, unknown>[]> = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST" && url.includes("/watchlists?")) {
        const body = JSON.parse(init?.body as string) as Record<string, unknown>[];
        sentBodies.push(body);
        // The old payload 400s; the healed one (no id) succeeds.
        if (body.some((r) => r.id === "red")) {
          return Promise.resolve({ ok: false, status: 400, json: async () => [] });
        }
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    localStorage.setItem(outboxKey(), JSON.stringify([
      { id: "op-old", path: "/watchlists?on_conflict=user_id,name", method: "POST", body: JSON.stringify([{ id: "red", user_id: "user-123", name: "Red list", symbols: ["NASDAQ:AAPL"], groups: [], is_default: false, created_at: "2026-11-27T00:00:00.000Z", revision: 1, deleted_at: null, updated_at: "2026-11-27T00:00:00.000Z" }]), prefer: "resolution=merge-duplicates,return=minimal" },
    ]));
    expect(await retrySupabaseWrites()).toBe(true);
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]![0]!.id).toBeUndefined();
    expect(sentBodies[0]![0]!.name).toBe("Red list");
    expect(pendingSupabaseWrites()).toBe(0);
    const repairs = listOutboxRepairs();
    expect(repairs).toHaveLength(1);
    expect(repairs[0]!.reason).toContain('"red"');
    expect(getSyncDiagnostics().repairs).toHaveLength(1);
  });

  it("does not rewrite id-keyed entries (the id is the merge identity there)", async () => {
    signIn();
    const sentBodies: Array<Record<string, unknown>[]> = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST" && url.includes("/journal_entries?")) {
        sentBodies.push(JSON.parse(init?.body as string) as Record<string, unknown>[]);
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    localStorage.setItem(outboxKey(), JSON.stringify([
      { id: "op-j", path: "/journal_entries?on_conflict=id", method: "POST", body: JSON.stringify([{ id: "55555555-5555-4555-8555-555555555555", user_id: "user-123", revision: 1, deleted_at: null, updated_at: "2026-11-27T00:00:00.000Z", account_id: "a", notes: "x" }]), prefer: "resolution=merge-duplicates,return=minimal" },
    ]));
    expect(await retrySupabaseWrites()).toBe(true);
    expect(sentBodies[0]![0]!.id).toBe("55555555-5555-4555-8555-555555555555");
    expect(listOutboxRepairs()).toHaveLength(0);
  });
});

describe("diagnostics with a poisoned outbox", () => {
  it("returns a snapshot (pending counted, no hang) while a bad entry sits in the queue", () => {
    signIn();
    localStorage.setItem(outboxKey(), JSON.stringify([
      { id: "op-poison", path: "/watchlists?on_conflict=id", method: "POST", body: "[]", prefer: "resolution=merge-duplicates,return=minimal" },
    ]));
    const diag = getSyncDiagnostics();
    expect(diag.pendingTotal).toBe(1);
    expect(diag.tables.find((t) => t.table === "watchlists")?.pending).toBe(1);
    expect(diag.outbox.status).toBe("ok");
  });
});

describe("ack latency (Issue #19, GAP-ACK)", () => {
  it("lastAckDurationMs is recorded and is >= 0", async () => {
    signIn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    expect(await favoritesCollection.save(favRow("EURUSD"))).toBe(true);
    const ack = getTableAck("watchlist_favorites");
    expect(typeof ack.lastAckDurationMs).toBe("number");
    expect(ack.lastAckDurationMs!).toBeGreaterThanOrEqual(0);
  });
});
