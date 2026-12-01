import { useEffect, useState } from "react";
import { getCurrentSyncStatus, SUPABASE_SYNC_EVENT, pendingSupabaseWrites, getRetryState, type SupabaseSyncState } from "../services/supabase.ts";
import { SYNC_REMOTE_EVENT } from "../services/persistence.ts";
import { SYNC_PRESERVED_EVENT } from "../services/sync/preserved.ts";
import { getOutboxHealth } from "../services/syncRecovery.ts";
import { hasFailedDrawingWrite } from "../services/drawing-sync-staging.ts";

export interface SyncStatus {state:SupabaseSyncState;detail:string;}
export function deriveSyncStatus(raw:SyncStatus):SyncStatus{
  const health=getOutboxHealth();
  const queued=pendingSupabaseWrites();
  if(hasFailedDrawingWrite())return {state:"offline",detail:"One or more drawing changes could not be saved to browser storage"};
  if(health.status==="corrupt")return {state:"attention",detail:"Sync journal is corrupt — quarantine it from the sync panel"};
  if(raw.state==="attention")return raw;
  if(queued){
    const retry=getRetryState();
    if(retry.attempts>0)return {state:"retrying",detail:`${queued} queued write(s) — retry ${retry.attempts}${retry.nextRetryAtMs ? `, next retry ${new Date(retry.nextRetryAtMs).toLocaleTimeString()}` : ""}`};
    return {state:raw.state==="offline"?"offline":"saving",detail:queued+" queued writes waiting for database acknowledgement"};
  }
  return raw;
}
export function useSyncStatus():SyncStatus{
  const [status,setStatus]=useState(()=>deriveSyncStatus(getCurrentSyncStatus()));
  useEffect(()=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    const refresh=()=>{const next=deriveSyncStatus(getCurrentSyncStatus());setStatus(prev=>prev.state===next.state&&prev.detail===next.detail?prev:next);};
    const schedule=()=>{if(timer)return;timer=setTimeout(()=>{timer=undefined;refresh();},100);};
    const events=[SUPABASE_SYNC_EVENT,SYNC_PRESERVED_EVENT,SYNC_REMOTE_EVENT,"nexus-sync-ledger","storage","focus"];
    events.forEach(e=>window.addEventListener(e,schedule));
    const poll=setInterval(refresh,2000);
    refresh();
    return ()=>{events.forEach(e=>window.removeEventListener(e,schedule));clearInterval(poll);if(timer)clearTimeout(timer);};
  },[]);
  return status;
}
