import { useEffect, useState } from "react";
import { SUPABASE_SYNC_EVENT, type SupabaseSyncState } from "../services/supabase.ts";

export interface SyncStatus {
  state: SupabaseSyncState;
  detail: string;
}

/** Tiny, unobtrusive autosave status for the chart legend area. */
export function useSyncStatus(): SyncStatus {
  const [status, setStatus] = useState<SyncStatus>({ state: "local", detail: "Saved locally" });
  useEffect(() => {
    const onStatus = (event: Event) => {
      const detail = (event as CustomEvent<SyncStatus>).detail;
      if (detail?.state) setStatus(detail);
    };
    window.addEventListener(SUPABASE_SYNC_EVENT, onStatus);
    return () => window.removeEventListener(SUPABASE_SYNC_EVENT, onStatus);
  }, []);
  return status;
}
