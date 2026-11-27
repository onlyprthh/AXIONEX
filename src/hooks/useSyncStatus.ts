import { useSyncExternalStore } from "react";
import { getCurrentSyncStatus, SUPABASE_SYNC_EVENT, type SupabaseSyncState } from "../services/supabase.ts";

export interface SyncStatus {
  state: SupabaseSyncState;
  detail: string;
}

function subscribe(onChange: () => void) {
  window.addEventListener(SUPABASE_SYNC_EVENT, onChange);
  return () => window.removeEventListener(SUPABASE_SYNC_EVENT, onChange);
}

/** Include changes between render and subscription, including late mounts. */
export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribe, getCurrentSyncStatus, getCurrentSyncStatus);
}
