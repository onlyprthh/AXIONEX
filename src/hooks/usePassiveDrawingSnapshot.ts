import {useEffect,useState} from "react";
import type {DrawingLine} from "../pages/trading/constants";
import {api} from "../services/api";
import {supabaseDrawings,canSyncToSupabase} from "../services/supabase";
import {workspaceDrawingKey,workspaceScope} from "../services/workspace-scope.ts";
import {drawingsEqual,matchesWrittenContent} from "../lib/drawing-equals.ts";
import { drawingScope, getDrawingWrittenSnapshot, symbolFromDrawingScope, drawingIdFromScope, type WrittenState } from "../services/revisions.ts";
import { getPendingRevisionSnapshot } from "../services/sync/journal.ts";
import { getStoredSupabaseUserId } from "../services/supabase";

const EVENT="axionex-drawing-snapshot";
const EMPTY:DrawingLine[]=[];
type Snapshot={scope:string|null;symbol:string;list:DrawingLine[]};
const snapshots=new Map<string,DrawingLine[]>();
const key=(scope:string|null,symbol:string)=>JSON.stringify([scope,symbol]);
export function getDrawingSnapshot(symbol:string):DrawingLine[]|undefined{return snapshots.get(key(workspaceScope(),symbol));}
/**
 * The current local drawing for a journal scope (`drawing:<symbol>:<id>`),
 * or null when the scope has no local drawing (deleted locally, or a
 * symbol whose snapshot was never published). A deep copy: the caller
 * (the stale-base rebase in services/supabase.ts) mutates nothing, but
 * the snapshot map must never leak a live reference. Symbols contain
 * ":" so the scope is parsed from the right (see revisions.ts).
 */
export function getDrawingContentForScope(rowKey:string):Record<string,unknown>|null{
  const symbol=symbolFromDrawingScope(rowKey);
  const id=drawingIdFromScope(rowKey);
  if(!symbol||!id)return null;
  const drawing=getDrawingSnapshot(symbol)?.find((d)=>d.id===id);
  if(!drawing)return null;
  return JSON.parse(JSON.stringify(drawing)) as Record<string,unknown>;
}
export function publishDrawingSnapshot(symbol:string,list:DrawingLine[]):void{
  const scope=workspaceScope();
  const k=key(scope,symbol);
  snapshots.delete(k);snapshots.set(k,list);
  while(snapshots.size>64)snapshots.delete(snapshots.keys().next().value!);
  window.dispatchEvent(new CustomEvent<Snapshot>(EVENT,{detail:{scope,symbol,list}}));
}
/** Read-only reconciliation. Do not promote a remotely observed revision
 * into the edit ledger of another pane, or overwrite unsynced local edits. */
export function mergePassiveDrawings(
  symbol:string,local:readonly DrawingLine[],
  remote:ReadonlyArray<{drawing_id:string;drawing:DrawingLine;revision:number;deleted_at:string|null}>,
  written:Readonly<Record<string,WrittenState>>,pending:Readonly<Record<string,WrittenState>>,
):DrawingLine[]{
  const map=new Map(local.map(d=>[d.id,d]));
  for(const row of remote){
    const scope=drawingScope(symbol,row.drawing_id);
    const base=written[scope];
    if(pending[scope]||(base&&row.revision<base.revision))continue;
    const existing=map.get(row.drawing_id);
    if(row.deleted_at){
      if(existing&&(drawingsEqual(existing,row.drawing)||matchesWrittenContent(existing,base?.hash)))map.delete(row.drawing_id);
    }else if(!existing||matchesWrittenContent(existing,base?.hash)){
      map.set(row.drawing_id,row.drawing);
    }
  }
  return [...map.values()].sort((a,b)=>(a.zIndex??0)-(b.zIndex??0));
}

/** Passive readers never queue saves, bump revisions, or own undo history. */
export function usePassiveDrawingSnapshot(symbol:string,enabled:boolean):DrawingLine[]{
  const scope=workspaceScope();
  const [snapshot,setSnapshot]=useState<Snapshot>(()=>({scope,symbol,list:snapshots.get(key(scope,symbol))??EMPTY}));
  useEffect(()=>{
    if(!enabled)return;
    let live=true,version=0,refreshing=false,again=false;
    const k=key(scope,symbol);
    const remoteRows=new Map<string,{drawing_id:string;drawing:DrawingLine;revision:number;deleted_at:string|null}>();
    const update=(list:DrawingLine[])=>{if(live&&workspaceScope()===scope)setSnapshot({scope,symbol,list});};
    const refresh=async()=>{
      if(refreshing){again=true;return;}
      refreshing=true;
      const rev=++version;
      try {
        const local=await api.chartDrawings.list(symbol).catch(()=>null);
        if(!live||rev!==version||workspaceScope()!==scope||!local)return;
        // Paint local on the first load only when no snapshot exists.
        // Later refreshes preserve the last displayed remote result.
        if(rev===1&&!snapshots.has(k))update(local);
        if(!canSyncToSupabase()){update(local);return;}
        const remote=await supabaseDrawings.list(symbol).catch(()=>null);
        if(!live||rev!==version||workspaceScope()!==scope)return;
        if(!remote)return;
        for(const row of remote){
          const known=remoteRows.get(row.drawing_id);
          if(!known||row.revision>=known.revision)remoteRows.set(row.drawing_id,row);
        }
        update(mergePassiveDrawings(symbol,local,[...remoteRows.values()],getDrawingWrittenSnapshot(),getStoredSupabaseUserId()?getPendingRevisionSnapshot(getStoredSupabaseUserId()!):{}));
      }finally{
        refreshing=false;
        if(live&&again){again=false;void refresh();}
      }
    };
    const onSnapshot=(e:Event)=>{const d=(e as CustomEvent<Snapshot>).detail;if(d.scope===scope&&d.symbol===symbol){version++;update(d.list);}};
    const onStorage=(e:StorageEvent)=>{
      if(e.key!==workspaceDrawingKey(symbol,scope)||workspaceScope()!==scope)return;
      // Apply only changed local IDs immediately, even when remote reads
      // are unavailable. Never replace unrelated cloud-only geometry.
      version++;
      try {
        const before:unknown=JSON.parse(e.oldValue??"[]");
        const after:unknown=JSON.parse(e.newValue??"[]");
        const valid=(d:unknown):d is DrawingLine=>!!d&&typeof d==="object"&&typeof (d as DrawingLine).id==="string"&&typeof (d as DrawingLine).type==="string";
        if(Array.isArray(before)&&Array.isArray(after)&&before.every(valid)&&after.every(valid)){
          const old=new Map(before.map(d=>[d.id,d]));
          const next=new Map(after.map(d=>[d.id,d]));
          setSnapshot(current=>{
            const map=new Map((current.scope===scope&&current.symbol===symbol?current.list:[]).map(d=>[d.id,d]));
            for(const [id,d] of old){const existing=map.get(id);if(!next.has(id)&&existing&&drawingsEqual(existing,d))map.delete(id);}
            for(const [id,d] of next){const previous=old.get(id);const existing=map.get(id);if((!previous||!drawingsEqual(previous,d))&&(!existing||!previous||drawingsEqual(existing,previous)))map.set(id,d);}
            return {scope,symbol,list:[...map.values()].sort((a,b)=>(a.zIndex??0)-(b.zIndex??0))};
          });
        }
      }catch { /* Ignore malformed cache notifications; refresh below. */ }
      void refresh();
    };
    const onRemote=(e:Event)=>{const d=(e as CustomEvent<{table?:string;poll?:boolean}>).detail;if(d?.table==="drawings"||d?.poll)void refresh();};
    window.addEventListener(EVENT,onSnapshot);window.addEventListener("storage",onStorage);window.addEventListener("nexus-sync-remote",onRemote);
    const cached=snapshots.get(k);
    if(cached)update(cached);
    void refresh();
    return ()=>{live=false;window.removeEventListener(EVENT,onSnapshot);window.removeEventListener("storage",onStorage);window.removeEventListener("nexus-sync-remote",onRemote);};
  },[symbol,scope,enabled]);
  return snapshot.symbol===symbol&&snapshot.scope===scope?snapshot.list:EMPTY;
}
