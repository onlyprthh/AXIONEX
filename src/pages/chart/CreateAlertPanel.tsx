import { useEffect,useMemo,useState } from "react";
import { Modal } from "./ui.tsx";
import { alertsCollection,withAlertWriteLock,SYNC_REMOTE_EVENT,type AlertRow } from "../../services/persistence.ts";
import { useSymbols } from "../../services/queries.ts";
import { useTradingStore } from "../../services/store.tsx";
import { uid } from "../../lib/uid.ts";
import { priceDigitsFor } from "../../lib/price-digits.ts";
import { fmtPrice } from "./detailFormat.ts";
import { alreadyPastLevel, findDuplicateAlert, quoteIsFresh, PRICE_ALERT_TYPES,PRICE_ALERT_NAMES,type PriceAlertType } from "../../lib/price-alerts.ts";
import { enableAlertAudio,playPriceAlert } from "../../lib/alert-sound.ts";
import { displayTicker } from "../../market/symbols.ts";
import { ALERTS_CHANGED,readPriceAlerts } from "../../hooks/usePriceAlerts.ts";
export function CreateAlertPanel({open,onClose,symbol,price,digits}:{open:boolean;onClose:()=>void;symbol:string;price?:number;digits:number}) {
  const [kind,setKind]=useState<PriceAlertType>("cross");
  const [level,setLevel]=useState(()=>price!=null?price.toFixed(digits):"");
  const [rows,setRows]=useState<AlertRow[]>(()=>readPriceAlerts());
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  // Live ticks, so an armed alert whose level is already past can say so (G6).
  const ticks=useTradingStore((s)=>s.ticks);
  // Tick sizes for the saved rows (one cached query, never a resolve per
  // row): each row formats at its own symbol's digit precision.
  const { data: knownSymbols = [] } = useSymbols();
  const tickSizeByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of knownSymbols) {
      if (s.id) map.set(s.id, s.tickSize);
      if (s.name) map.set(s.name, s.tickSize);
    }
    return map;
  }, [knownSymbols]);
  // The stored price stays raw (full float32 value); only the rendering is
  // rounded, at the row symbol's own digit precision — a tainted value like
  // 1.083050012588501 must never leak into the UI.
  const fmtAlertPrice = (rowSymbol: string, price: number) =>
    fmtPrice(price, priceDigitsFor({ tickSize: tickSizeByKey.get(rowSymbol), symbol: rowSymbol }, price));
  const refresh=()=>setRows(readPriceAlerts());
  useEffect(()=>{
    const read=()=>setRows(readPriceAlerts());
    window.addEventListener(ALERTS_CHANGED,read);window.addEventListener(SYNC_REMOTE_EVENT,read);
    return()=>{window.removeEventListener(ALERTS_CHANGED,read);window.removeEventListener(SYNC_REMOTE_EVENT,read);};
  },[]);
  async function create(){
    const n=Number(level);if(!Number.isFinite(n)||n<=0||busy)return;
    // G8: an identical armed alert already exists — refuse the duplicate
    // instead of silently stacking two alerts that fire together.
    if(findDuplicateAlert(readPriceAlerts(),symbol,kind,n)){setMessage(`An identical armed alert already exists — ${displayTicker(symbol)} · ${PRICE_ALERT_NAMES[kind]} ${fmtPrice(n, digits)}.`);return;}
    setBusy(true);setMessage("");
    const audio=await enableAlertAudio();
    const at=new Date().toISOString();
    try {
      // Re-read INSIDE the lock: another tab may have created the
      // identical alert after this panel rendered its rows. The lock is
      // held only for the check + local cache write + outbox enqueue,
      // not for the network ack (save returns its promise un-awaited).
      const pending=await withAlertWriteLock(async () => {
        if(findDuplicateAlert(readPriceAlerts(),symbol,kind,n)) return null;
        const p=alertsCollection.save({id:uid(),user_id:"",symbol,drawing_id:null,condition:{kind,price:n},message:null,enabled:true,trigger_count:0,last_triggered_at:null,created_at:at,updated_at:at,revision:1,deleted_at:null});
        refresh();window.dispatchEvent(new Event(ALERTS_CHANGED));
        return p;
      });
      if(!pending){setMessage(`An identical armed alert already exists — ${displayTicker(symbol)} · ${PRICE_ALERT_NAMES[kind]} ${fmtPrice(n, digits)}.`);return;}
      const ok=await pending;
      // G6: say so at creation when the price is already past the level —
      // the alert waits for a round trip instead of firing immediately.
      const liveTick=useTradingStore.getState().ticks[symbol];
      const past=!!liveTick&&quoteIsFresh(liveTick)&&alreadyPastLevel(kind,n,liveTick);
      setMessage((ok?"Saved to cloud.":"Saved locally; cloud acknowledgement pending. See the sync panel for set-aside writes.")+(audio?" Sound enabled.":" Enable sound to hear the alert.")+(past?" Price is already past this level — the alert waits for a round trip.":""));
    }catch{setMessage("Cloud save failed. Check sync status.");}finally{setBusy(false);}
  }
  async function remove(row:AlertRow){const p=alertsCollection.remove(row.id);refresh();window.dispatchEvent(new Event(ALERTS_CHANGED));await p.catch(()=>false);}
  async function rearm(row:AlertRow){await enableAlertAudio();const p=alertsCollection.save({...row,enabled:true});refresh();window.dispatchEvent(new Event(ALERTS_CHANGED));await p.catch(()=>false);}
  return <Modal open={open} title="Price alerts" onClose={onClose} width={440} modeless ignoreOutsideSelector="[data-alert-toggle]">
    <div className="nexus-alert-form overflow-y-auto px-5 pb-5 text-sm">
      <p className="mb-3 text-muted-foreground">{displayTicker(symbol)} · Live price notification, not an order</p>
      <form className="space-y-3" onSubmit={e=>{e.preventDefault();void create();}}>
        <label className="block">Condition<select className="mt-1 block h-10 w-full rounded-md border border-border bg-background px-2" value={kind} onChange={e=>setKind(e.target.value as PriceAlertType)}>{PRICE_ALERT_TYPES.map(k=><option key={k} value={k}>{PRICE_ALERT_NAMES[k]}</option>)}</select></label>
        <label className="block">Target price<input className="mt-1 block h-10 w-full rounded-md border border-border bg-background px-3" inputMode="decimal" type="number" min="0" step="any" required value={level} onChange={e=>setLevel(e.target.value)} /></label>
        <button type="button" className="h-9 rounded-md border border-border px-3 hover:bg-secondary" onClick={()=>{void enableAlertAudio().then(ok=>setMessage(ok&&playPriceAlert()?"Sound enabled.":"Browser blocked audio."));}}>Test sound (one chime)</button>
        <button type="submit" disabled={busy||!(Number(level)>0)} className="block h-10 w-full rounded-md bg-tv-active text-tv-active-foreground disabled:opacity-50">{busy?"Saving…":"Create alert"}</button>
      </form>
      <p className="my-3 text-xs text-muted-foreground">Alerts trigger once on a live price crossing. The alarm repeats until you manually stop it in the workspace. Closing this dialog does not silence it. Order-style alerts use genuine bid/ask when available, otherwise the displayed indicative/last price. They do not place orders. Browser and system volume control actual loudness. Alerts only run while this site is open in a browser tab — they are not server-side monitoring and cannot trigger while the site is closed.</p>
      {message&&<p role="status" className="my-2 text-xs">{message}</p>}
      <div className="border-t border-border pt-3 font-semibold">Saved alerts ({rows.length})</div>
      {rows.length===0&&<p className="py-3 text-xs text-muted-foreground">No price alerts yet.</p>}
      {rows.map(row=>{const q=ticks[row.symbol];const past=row.enabled&&!!q&&quoteIsFresh(q)&&alreadyPastLevel(row.condition.kind as PriceAlertType,Number(row.condition.price),q);return <div key={row.id} className="flex items-center gap-2 border-b border-border py-3"><div className="min-w-0 flex-1"><div className="truncate">{displayTicker(row.symbol)} · {PRICE_ALERT_NAMES[row.condition.kind as PriceAlertType]} {fmtAlertPrice(row.symbol, Number(row.condition.price))}</div><div className="text-xs text-muted-foreground">{past?"Already past level — waits for a round trip":row.enabled?"Armed":"Triggered"}</div></div>{!row.enabled&&<button type="button" onClick={()=>{void rearm(row);}} className="rounded px-2 py-1 hover:bg-secondary">Rearm</button>}<button type="button" onClick={()=>{void remove(row);}} className="rounded px-2 py-1 hover:bg-secondary">Remove</button></div>;})}
    </div>
  </Modal>;
}
