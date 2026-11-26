import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKOFF_MAX_MS,
  backoffDelayMs,
  getRetryState,
  notifyDrainResult,
  resetRetryState,
} from "../services/supabase.ts";
import {
  getSyncLedger,
  getTableAck,
  tableSyncState,
} from "../services/syncDiagnostics.ts";
import {
  getOutboxHealth,
  listQuarantines,
  quarantineOutbox,
} from "../services/syncRecovery.ts";
import {
  favoritesCollection,
  getConflicts,
  reloadCollection,
  resolveConflict,
  type FavoriteRow,
} from "../services/persistence.ts";
import { getSyncDiagnostics } from "../services/syncDiagnostics.ts";

const REF = "sgnnvnvejarygpzydaqk";

function fakeJwt(sub: string): string {
  const payload = btoa(JSON.stringify({ sub, app_metadata: { nexus_owner: true }, exp: Math.floor(Date.now() / 1000) + 3600 }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${payload}.signature`;
}

function signIn(sub = "user-123"): void {
  vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
  localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ access_token: fakeJwt(sub) }));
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
    expect(localStorage.getItem(result.quarantineKey!)!).toBe("this is not json");
  });

  it("detects an oversized outbox", () => {
    signIn();
    const rows = Array.from({ length: 300 }, (_, i) => ({ id: `w${i}`, path: "/watchlists?on_conflict=user_id,name", method: "POST", body: "{}" }));
    localStorage.setItem(outboxKey(), JSON.stringify(rows));
    const health = getOutboxHealth();
    expect(health.status).toBe("oversized");
    expect(health.count).toBe(300);
    const result = quarantineOutbox();
    expect(result.quarantined).toBe(true);
    expect(result.count).toBe(300);
  });

  it("does not quarantine a healthy outbox", () => {
    signIn();
    const result = quarantineOutbox();
    expect(result.quarantined).toBe(false);
    expect(result.reason).toBe("outbox is empty");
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
