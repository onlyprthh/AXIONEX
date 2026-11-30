/**
 * Recent symbols for Symbol Search (TradeX keeps them in localStorage
 * `tradexRecentSymbols`; ours live under our own key). A recent entry is the
 * instrument key plus the id it was last opened at, so reopening it works
 * even if the provider order changes.
 */
import { safeStorage } from "../../lib/safe-storage.ts";
import { readSyncedPrefJson, writeSyncedPref } from "../../lib/syncedPrefs.ts";

export const RECENT_KEY = "tvRecentSymbols";
const MAX_RECENT = 8;

export interface RecentSymbol {
  key: string;
  id: string;
}

export function loadRecentSymbols(): RecentSymbol[] {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  const raw: unknown = readSyncedPrefJson("recentSymbols", RECENT_KEY, [] as unknown[]);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is RecentSymbol => typeof x === "object" && x !== null && typeof (x as RecentSymbol).key === "string" && typeof (x as RecentSymbol).id === "string")
    .slice(0, MAX_RECENT);
}

export function saveRecentSymbol(key: string, id: string): RecentSymbol[] {
  const next = [{ key, id }, ...loadRecentSymbols().filter((r) => r.key !== key)].slice(0, MAX_RECENT);
  safeStorage.setJSON(RECENT_KEY, next);
  writeSyncedPref("recentSymbols", JSON.stringify(next));
  return next;
}
