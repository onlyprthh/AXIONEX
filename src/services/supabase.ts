/**
 * Supabase client for chart autosave (drawings + chart preferences).
 *
 * Plain fetch against PostgREST — no @supabase/supabase-js dependency.
 * Tables (created 25 Nov 2026 in the "TradingView" project
 * sgnnvnvejarygpzydaqk, see supabase/migrations/20261125_drawings_preferences.sql):
 *   public.drawings          (user_id, symbol, timeframe, drawing_id, drawing jsonb)
 *   public.chart_preferences (user_id, symbol, prefs jsonb)
 *
 * Auth: this repo signs users in through its own backend (/api/auth/google),
 * not Supabase Auth, so there is no Supabase session by default. Sync
 * activates automatically when a Supabase Auth session exists in the browser
 * (localStorage key `sb-<project-ref>-auth-token`, e.g. after the Google
 * provider is enabled for this project in the Supabase dashboard and the
 * user signs in there). Until then every call is a safe no-op and the
 * local store stays the store of record — nothing is lost, nothing is
 * faked as synced. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
 * (never commit the key) to enable the client at all.
 *
 * Never log secrets. The anon key is sent only to the configured Supabase
 * host, as PostgREST requires.
 */

import type { DrawingLine } from "../pages/trading/constants.ts";

export type SupabaseSyncState = "supabase" | "local" | "saving" | "offline";

export const SUPABASE_SYNC_EVENT = "supabase-sync-status";

export function dispatchSyncStatus(state: SupabaseSyncState, detail = ""): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(SUPABASE_SYNC_EVENT, { detail: { state, detail } }));
}

function supabaseUrl(): string {
  return (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";
}

function supabaseAnonKey(): string {
  return (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? "";
}

export function isSupabaseConfigured(): boolean {
  return supabaseUrl() !== "" && supabaseAnonKey() !== "";
}

function projectRef(): string {
  try {
    return new URL(supabaseUrl()).hostname.split(".")[0] ?? "";
  } catch {
    return "";
  }
}

/** The Supabase Auth access token, if a session exists in this browser. */
export function getSupabaseAccessToken(): string | null {
  if (typeof window === "undefined" || typeof localStorage === "undefined") return null;
  const ref = projectRef();
  if (!ref) return null;
  try {
    const raw = localStorage.getItem(`sb-${ref}-auth-token`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { access_token?: string };
    return typeof parsed.access_token === "string" ? parsed.access_token : null;
  } catch {
    return null;
  }
}

/** True only when the browser can actually sync (configured + signed in). */
export function canSyncToSupabase(): boolean {
  return isSupabaseConfigured() && getSupabaseUserId() !== null;
}

/** The Supabase Auth user id (the JWT `sub`), or null when not signed in. */
export function getSupabaseUserId(): string | null {
  const token = getSupabaseAccessToken();
  if (!token) return null;
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const parsed = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown; exp?: unknown };
    if (typeof parsed.exp === "number" && parsed.exp * 1000 <= Date.now()) return null;
    return typeof parsed.sub === "string" && parsed.sub ? parsed.sub : null;
  } catch {
    return null;
  }
}

/**
 * The user_id rows are synced under: the Supabase Auth user id. This is
 * what the RLS policies check (`auth.uid() = user_id`), so the app's own
 * user id and any device id are deliberately NOT used here — sending them
 * would fail RLS. Null when there is no Supabase session: callers then
 * stay on the local store and sync after sign-in.
 */
export function syncUserId(): string | null {
  return getSupabaseUserId();
}

type PostgrestResult<T> = { ok: true; data: T } | { ok: false; status: number };

async function postgrest<T>(path: string, init: RequestInit): Promise<PostgrestResult<T>> {
  const url = supabaseUrl();
  const anonKey = supabaseAnonKey();
  const token = getSupabaseAccessToken();
  if (!url || !anonKey || !token) return { ok: false, status: 0 };
  let response: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    response = await fetch(`${url}/rest/v1${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(init.headers ?? {}),
      },
    });
  } catch {
    return { ok: false, status: 0 };
  } finally { clearTimeout(timer); }
  if (!response.ok) return { ok: false, status: response.status };
  const data = (await response.json().catch(() => null)) as T;
  return { ok: true, data };
}

// A bounded browser-local recovery journal. No access tokens are persisted
// here. Operations belong to one project and one account; they replay in
// order, so a later delete cannot be overtaken by a retried save.
interface PendingWrite { id: string; path: string; method: "POST" | "DELETE"; body?: string; prefer?: string }
const writeTails = new Map<string, Promise<unknown>>();
const MAX_WRITES = 256;
const MAX_OUTBOX_BYTES = 1_500_000;
let operationSequence = 0;
function outboxKey(userId: string): string {
  return "nexus-sync-v1:" + encodeURIComponent(supabaseUrl()) + ":" + encodeURIComponent(userId);
}
function readOutbox(key: string): PendingWrite[] | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows) || rows.length > MAX_WRITES) return null;
    if (!rows.every((row) => row && typeof row.id === "string" && typeof row.path === "string"
      && /^\/(drawings|chart_preferences)\?/.test(row.path) && (row.method === "POST" || row.method === "DELETE")
      && (row.body === undefined || typeof row.body === "string") && (row.prefer === undefined || typeof row.prefer === "string"))) return null;
    return rows as PendingWrite[];
  } catch { return null; }
}
function persistOutbox(key: string, rows: PendingWrite[]): boolean {
  try {
    const serialized = JSON.stringify(rows);
    if (rows.length > MAX_WRITES || serialized.length > MAX_OUTBOX_BYTES) return false;
    if (rows.length) localStorage.setItem(key, serialized);
    else localStorage.removeItem(key);
    return true;
  } catch { return false; }
}
async function withOutboxLock(name: string, work: () => boolean | Promise<boolean>): Promise<boolean> {
  return navigator.locks ? navigator.locks.request(name, work) : work();
}

function scheduleWrite(userId: string): Promise<boolean> {
  const key = outboxKey(userId);
  const previous = writeTails.get(key) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(() =>
    withOutboxLock(key + ":drain", () => drainOutbox(userId)),
  ).catch(() => false);
  writeTails.set(key, result);
  void result.finally(() => { if (writeTails.get(key) === result) writeTails.delete(key); });
  return result;
}
async function drainOutbox(userId: string): Promise<boolean> {
  const key = outboxKey(userId);
  while (syncUserId() === userId) {
    const rows = readOutbox(key);
    if (!rows) return false;
    const op = rows[0];
    if (!op) return true;
    const result = await postgrest<unknown>(op.path, {
      method: op.method, body: op.body,
      headers: op.prefer ? { Prefer: op.prefer } : undefined,
    });
    if (!result.ok) return false;
    const removed = await withOutboxLock(key, () => {
      const latest = readOutbox(key);
      return latest != null && persistOutbox(key, latest.filter((row) => row.id !== op.id));
    });
    if (!removed) return false;
  }
  return false;
}
async function queueWrite(userId: string, path: string, init: { method: "POST" | "DELETE"; body?: string; headers?: { Prefer: string } }): Promise<boolean> {
  const key = outboxKey(userId);
  const id = globalThis.crypto?.randomUUID?.() ?? Date.now() + "-" + (++operationSequence);
  try {
    const queued = await withOutboxLock(key, () => {
      if (syncUserId() !== userId) return false;
      const rows = readOutbox(key);
      return rows != null && persistOutbox(key, [...rows, { id, path, method: init.method, body: init.body, prefer: init.headers?.Prefer }]);
    });
    return queued ? scheduleWrite(userId) : false;
  } catch {
    return false;
  }
}
export function pendingSupabaseWrites(): number {
  const owner = syncUserId();
  return owner ? readOutbox(outboxKey(owner))?.length ?? 0 : 0;
}
export function retrySupabaseWrites(): Promise<boolean> {
  const owner = syncUserId();
  if (!owner || !isSupabaseConfigured()) return Promise.resolve(false);
  return scheduleWrite(owner);
}
function hasPending(userId: string): boolean {
  const rows = readOutbox(outboxKey(userId));
  return !rows || rows.length > 0;
}

export interface SupabaseDrawingRow {
  id: string;
  user_id: string;
  symbol: string;
  timeframe: string;
  drawing_id: string;
  drawing: DrawingLine;
  updated_at: string;
}

async function saveDrawings(symbol: string, timeframe: string, drawings: DrawingLine[]): Promise<boolean> {
  const userId = syncUserId();
  if (!userId) return false;
  if (!drawings.length) return true;
  const updatedAt = new Date().toISOString();
  return queueWrite(userId, "/drawings?on_conflict=user_id,symbol,drawing_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(drawings.map((drawing) => ({
      user_id: userId,
      symbol,
      timeframe,
      drawing_id: drawing.id,
      drawing,
      updated_at: updatedAt,
    }))),
  });
}

export const supabaseDrawings = {
  /** Load all drawings for a symbol, or null when sync is unavailable. */
  async list(symbol: string): Promise<DrawingLine[] | null> {
    const userId = syncUserId();
    if (!userId || hasPending(userId)) return null;
    const result = await postgrest<SupabaseDrawingRow[]>(
      `/drawings?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}&select=drawing&order=updated_at.asc`,
      { method: "GET" },
    );
    if (!result.ok || syncUserId() !== userId || hasPending(userId)) return null;
    const drawings = (result.data ?? []).map((row) => row.drawing).filter(Boolean);
    return drawings;
  },

  /** Upsert one drawing (insert or overwrite by user+symbol+drawing_id). */
  upsert(symbol: string, timeframe: string, drawing: DrawingLine): Promise<boolean> {
    return saveDrawings(symbol, timeframe, [drawing]);
  },

  /** Commit a batch of debounced edits in one database statement. */
  upsertMany: saveDrawings,

  /** Delete one drawing by id (symbol-scoped when known). */
  async remove(symbol: string | null, drawingId: string): Promise<boolean> {
    const userId = syncUserId();
    if (!userId) return false;
    const scope = symbol ? `&symbol=eq.${encodeURIComponent(symbol)}` : "";
    return queueWrite(userId,
      `/drawings?user_id=eq.${encodeURIComponent(userId)}&drawing_id=eq.${encodeURIComponent(drawingId)}${scope}`,
      { method: "DELETE" },
    );
  },

  /** Delete every drawing for a symbol. */
  async clear(symbol: string): Promise<boolean> {
    const userId = syncUserId();
    if (!userId) return false;
    return queueWrite(userId,
      `/drawings?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}`,
      { method: "DELETE" },
    );
  },
};

export const supabasePrefs = {
  /** Load saved chart preferences for a symbol, or null when unavailable. */
  async load(symbol: string): Promise<Record<string, unknown> | null> {
    const userId = syncUserId();
    if (!userId || hasPending(userId)) return null;
    const result = await postgrest<{ prefs: Record<string, unknown> }[]>(
      `/chart_preferences?user_id=eq.${encodeURIComponent(userId)}&symbol=eq.${encodeURIComponent(symbol)}&select=prefs`,
      { method: "GET" },
    );
    if (!result.ok || syncUserId() !== userId || hasPending(userId) || !result.data?.length) return null;
    return result.data[0]?.prefs ?? null;
  },

  /** Save chart preferences for a symbol (upsert by user+symbol). */
  async save(symbol: string, prefs: Record<string, unknown>): Promise<boolean> {
    const userId = syncUserId();
    if (!userId) return false;
    return queueWrite(userId,
      "/chart_preferences?on_conflict=user_id,symbol",
      {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({
          user_id: userId,
          symbol,
          prefs,
          updated_at: new Date().toISOString(),
        }),
      },
    );
  },
};
