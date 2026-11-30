import { useEffect, useState } from "react";
import { getCurrentSyncStatus, SUPABASE_SYNC_EVENT, SYNC_DEAD_LETTER_EVENT, pendingSupabaseWrites, listDeadLetters, getRetryState, type SupabaseSyncState } from "../services/supabase.ts";
import { getConflicts, SYNC_CONFLICT_EVENT, SYNC_REMOTE_EVENT } from "../services/persistence.ts";
import { getOutboxHealth } from "../services/syncRecovery.ts";
import { hasFailedDrawingWrite } from "../services/drawing-sync-staging.ts";

export interface SyncStatus {state:SupabaseSyncState;detail:string;}
export function deriveSyncStatus(raw:SyncStatus):SyncStatus{
  const conflicts=getConflicts().length;
  const dead=listDeadLetters().length;
  const health=getOutboxHealth();
  const queued=pendingSupabaseWrites();
  if(hasFailedDrawingWrite())return {state:"offline",detail:"One or more drawing changes could not be saved to browser storage"};
  if(conflicts)return {state:"conflict",detail:conflicts+" unresolved sync conflicts"};
  if(dead||health.status==="corrupt"||getRetryState().stuck)return {state:"stuck",detail:"Sync needs recovery; open diagnostics"};
  if(queued)return {state:raw.state==="offline"?"offline":"saving",detail:queued+" queued writes waiting for database acknowledgement"};
  // The registry, not a historical event, is authoritative for conflicts.
  if(raw.state==="conflict")return {state:"local",detail:"No unresolved conflict records; verify cloud contents in diagnostics"};
  return raw;
}
export function useSyncStatus():SyncStatus{
  const [status,setStatus]=useState(()=>deriveSyncStatus(getCurrentSyncStatus()));
  useEffect(()=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    const refresh=()=>{const next=deriveSyncStatus(getCurrentSyncStatus());setStatus(prev=>prev.state===next.state&&prev.detail===next.detail?prev:next);};
    const schedule=()=>{if(timer)return;timer=setTimeout(()=>{timer=undefined;refresh();},100);};
    const events=[SUPABASE_SYNC_EVENT,SYNC_CONFLICT_EVENT,SYNC_REMOTE_EVENT,SYNC_DEAD_LETTER_EVENT,"nexus-sync-ledger","storage","focus"];
    events.forEach(e=>window.addEventListener(e,schedule));
    const poll=setInterval(refresh,2000);
    refresh();
    return ()=>{events.forEach(e=>window.removeEventListener(e,schedule));clearInterval(poll);if(timer)clearTimeout(timer);};
  },[]);
  return status;
}
