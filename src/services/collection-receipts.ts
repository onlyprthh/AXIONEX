import { safeStorage, strictLocalStorage } from "../lib/safe-storage.ts";
import { jsonContentEqual } from "../lib/drawing-equals.ts";
import type { SyncTable } from "./supabase.ts";

const IDENTITIES: Partial<Record<SyncTable,readonly string[]>>={
  watchlists:["name"],watchlist_favorites:["symbol"],chart_templates:["name"],journal_entries:["id"],
  alerts:["id"],workspaces:["name"],indicator_settings:["symbol","indicator_id"],
  replay_configs:["name"],replay_profiles:["name"],paper_accounts:["label"],
  paper_positions:["id"],paper_orders:["id"],paper_history:["id"],
};
export const COLLECTION_RECEIPT_PREFIX="nexus:collection-receipt:v1:";
function keyFor(scope:string,table:SyncTable,row:Readonly<Record<string,unknown>>):string|null {
  const fields=IDENTITIES[table];
  if(!fields||!fields.every(key=>typeof row[key]==="string"&&row[key]!==""))return null;
  return COLLECTION_RECEIPT_PREFIX+encodeURIComponent(scope)+":"+table+":"+encodeURIComponent(JSON.stringify(fields.map(key=>row[key])));
}
function content(table:SyncTable,row:Readonly<Record<string,unknown>>):Record<string,unknown>{
  const value={...row};
  // Named/composite identities can receive a server-generated physical ID.
  if(IDENTITIES[table]&&!IDENTITIES[table]!.includes("id"))delete value.id;
  return value;
}
function validRevision(value:unknown):value is number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>0;
}
interface Receipt {revision:number;row:Record<string,unknown>}
function read(key:string):Receipt|null{
  const raw=strictLocalStorage.getItem(key);
  if(raw===null)return null;
  const parsed:unknown=JSON.parse(raw);
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("Invalid receipt");
  const value=parsed as Partial<Receipt>;
  if(!validRevision(value.revision)||!value.row||typeof value.row!=="object"||Array.isArray(value.row))throw new Error("Invalid receipt");
  return {revision:value.revision,row:value.row};
}
/** Store exact row evidence BEFORE retiring a durable queue entry. */
export function recordCollectionReceipt(scope:string,table:SyncTable,row:Readonly<Record<string,unknown>>):boolean {
  const key=keyFor(scope,table,row);
  if(!key||!validRevision(row.revision))return false;
  try{
    const prior=read(key);
    if(prior&&prior.revision>row.revision)return true;
    const next:Receipt={revision:row.revision,row:content(table,row)};
    if(prior&&prior.revision===next.revision&&jsonContentEqual(prior.row,next.row))return true;
    return safeStorage.setJSON(key,next);
  }catch{return false;}
}
/** A receipt from another same-revision writer is not an acknowledgement. */
export function acknowledgedCollectionRevision(scope:string,table:SyncTable,row:Readonly<Record<string,unknown>>):number|null{
  const key=keyFor(scope,table,row);
  if(!key||!validRevision(row.revision))return null;
  try{
    const receipt=read(key);
    return receipt&&receipt.revision===row.revision&&jsonContentEqual(receipt.row,content(table,row))?receipt.revision:null;
  }catch{return null;}
}
