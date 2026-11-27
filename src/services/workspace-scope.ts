import { getStoredSupabaseUserId, outboxKeyFor } from "./supabase.ts";

export const WORKSPACE_FLUSH_EVENT = "nexus-workspace-flush";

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
