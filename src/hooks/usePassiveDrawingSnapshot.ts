import {useEffect,useState} from "react";
import type {DrawingLine} from "../pages/trading/constants";
import {api} from "../services/api";
import {supabaseDrawings,canSyncToSupabase} from "../services/supabase";
import {workspaceDrawingKey,workspaceScope} from "../services/workspace-scope.ts";
import {drawingsEqual} from "../lib/drawing-equals.ts";

const EVENT="axionex-drawing-snapshot";
const EMPTY:DrawingLine[]=[];
type Snapshot={scope:string|null;symbol:string;list:DrawingLine[]};
const snapshots=new Map<string,DrawingLine[]>();
const key=(scope:string|null,symbol:string)=>JSON.stringify([scope,symbol]);
export function getDrawingSnapshot(symbol:string):DrawingLine[]|undefined{return snapshots.get(key(workspaceScope(),symbol));}
export function publishDrawingSnapshot(symbol:string,list:DrawingLine[]):void{
  const scope=workspaceScope();
  const k=key(scope,symbol);
  snapshots.delete(k);snapshots.set(k,list);
  while(snapshots.size>64)snapshots.delete(snapshots.keys().next().value!);
  window.dispatchEvent(new CustomEvent<Snapshot>(EVENT,{detail:{scope,symbol,list}}));
}
/** Passive readers never queue saves, bump revisions, or own undo history. */
export function usePassiveDrawingSnapshot(symbol:string,enabled:boolean):DrawingLine[]{
  const scope=workspaceScope();
  const [snapshot,setSnapshot]=useState<Snapshot>(()=>({scope,symbol,list:snapshots.get(key(scope,symbol))??EMPTY}));
  useEffect(()=>{
    if(!enabled)return;
    let live=true,version=0;
    const k=key(scope,symbol);
    const update=(list:DrawingLine[])=>{if(live&&workspaceScope()===scope)setSnapshot({scope,symbol,list});};
    const refresh=async()=>{
      const rev=++version;
      const local=await api.chartDrawings.list(symbol).catch(()=>EMPTY);
      if(!live||rev!==version||workspaceScope()!==scope)return;
      update(local);
      if(!canSyncToSupabase())return;
      const remote=await supabaseDrawings.list(symbol).catch(()=>null);
      if(!live||rev!==version||workspaceScope()!==scope||!remote)return;
      const map=new Map(local.map(d=>[d.id,d]));
      for(const row of remote){
        const existing=map.get(row.drawing_id);
        if(row.deleted_at){if(existing&&drawingsEqual(existing,row.drawing))map.delete(row.drawing_id);}
        else if(!existing)map.set(row.drawing_id,row.drawing);
      }
      update([...map.values()]);
    };
    const onSnapshot=(e:Event)=>{const d=(e as CustomEvent<Snapshot>).detail;if(d.scope===scope&&d.symbol===symbol){version++;update(d.list);}};
    const onStorage=(e:StorageEvent)=>{if(e.key===workspaceDrawingKey(symbol,scope))void refresh();};
    const onRemote=(e:Event)=>{const d=(e as CustomEvent<{table?:string;poll?:boolean}>).detail;if(d?.table==="drawings"||d?.poll)void refresh();};
    window.addEventListener(EVENT,onSnapshot);window.addEventListener("storage",onStorage);window.addEventListener("nexus-sync-remote",onRemote);
    const cached=snapshots.get(k);
    if(cached)update(cached);else void refresh();
    return ()=>{live=false;window.removeEventListener(EVENT,onSnapshot);window.removeEventListener("storage",onStorage);window.removeEventListener("nexus-sync-remote",onRemote);};
  },[symbol,scope,enabled]);
  return snapshot.symbol===symbol&&snapshot.scope===scope?snapshot.list:EMPTY;
}
