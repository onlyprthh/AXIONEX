import { getOwnerAccessToken } from "../owner/session-token.ts";

export const WORKSPACE_FLUSH_EVENT = "nexus-workspace-flush";

// The Supabase project URL the sync keys are namespaced under. Kept local
// (not imported from ./supabase.ts): this module is imported by the
// cloud-synced leaf store (src/lib/syncedPrefs.ts), which market-feed
// modules also import — pulling the whole Supabase client module in here
// would drag the sync internals (and the shared lib/uid + lib/drawing-
// equals helpers, which Rollup places in the chart-plugins chunk) into
// the market-feeds chunk and create a circular chart-plugins ↔
// market-feeds chunk in the cloud build.
function supabaseUrl(): string {
  return (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";
}

/** The Supabase Auth user id (the JWT `sub`) from the stored session, or null. */
export function getStoredSupabaseUserId(): string | null {
  const token = getOwnerAccessToken();
  if (!token) return null;
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown };
    return typeof claims?.sub === "string" && claims.sub ? claims.sub : null;
  } catch {
    return null;
  }
}

/**
 * The outbox storage key prefix for a user. It is the same string the
 * legacy single-key outbox used; after the per-entry change it is a
 * *prefix*, not a key holding the queue — each entry lives under
 * `prefix + "entry:" + seq + ":" + id`.
 */
export function outboxKeyFor(userId: string): string {
  return "nexus-sync-v1:" + encodeURIComponent(supabaseUrl()) + ":" + encodeURIComponent(userId);
}

export function workspaceScope(owner = getStoredSupabaseUserId()): string | null {
  return owner ? outboxKeyFor(owner) : null;
}

export function workspaceKey(key: string, scope = workspaceScope()): string {
  return scope ? `nexus:workspace:${encodeURIComponent(scope)}:${key}` : key;
}

export const DRAWINGS_PREFIX = "oc_drawings_";
export const LEGACY_OWNER_DRAWINGS_PREFIX = DRAWINGS_PREFIX + "user_";

export function workspaceDrawingKey(symbol: string, scope = workspaceScope()): string {
  return workspaceKey(DRAWINGS_PREFIX + symbol, scope);
}
