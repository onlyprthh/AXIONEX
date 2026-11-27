import { BellRing, Volume2 } from "lucide-react";
import { useState,useSyncExternalStore } from "react";
import { enableAlertAudio,getPriceAlarms,stopAllPriceAlarms,subscribePriceAlarms } from "../lib/alert-sound.ts";

export function ActivePriceAlarm(){
 const alarms=useSyncExternalStore(subscribePriceAlarms,getPriceAlarms,getPriceAlarms);
 const [audioError,setAudioError]=useState(false);
 if(!alarms.length)return null;
 return <section role="alert" className="nexus-active-alarm" aria-label="Active price alarms">
   <BellRing size={18} aria-hidden="true"/>
   <div className="min-w-0 flex-1"><div className="font-semibold">Price alert · {alarms.length} active</div><div className="truncate text-xs" title={alarms.map(a=>a.symbol+" "+a.detail).join(" · ")}>{alarms.map(a=>a.symbol+" "+a.detail).join(" · ")}</div>{audioError&&<div className="text-xs">Audio blocked by browser. Check sound permission.</div>}</div>
   <button type="button" onClick={()=>{void enableAlertAudio().then(ok=>setAudioError(!ok));}} title="Enable alarm audio"><Volume2 size={14}/> Enable sound</button>
   <button type="button" className="nexus-stop-alarm" onClick={()=>{stopAllPriceAlarms();setAudioError(false);}}>Stop alarm</button>
 </section>;
}
