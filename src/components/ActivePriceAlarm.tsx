import { BellRing, Volume2 } from "lucide-react";
import { useSyncExternalStore } from "react";
import { enableAlertAudio, getAlarmAudioReady, getPriceAlarms, stopAllPriceAlarms, subscribePriceAlarms } from "../lib/alert-sound.ts";

export function ActivePriceAlarm() {
  const alarms = useSyncExternalStore(subscribePriceAlarms, getPriceAlarms, getPriceAlarms);
  const audioReady = useSyncExternalStore(subscribePriceAlarms, getAlarmAudioReady, getAlarmAudioReady);
  if (!alarms.length) return null;
  const detail = alarms.map(alarm => `${alarm.symbol} ${alarm.detail}`).join(" · ");
  return (
    <section role="alert" className="nexus-active-alarm" aria-label="Active price alarms">
      <BellRing size={18} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="font-semibold">Price alert · {alarms.length} active</div>
        <div className="truncate text-xs" title={detail}>{detail}</div>
        {!audioReady && <div className="text-xs">Alarm audio unavailable. Enable sound to retry.</div>}
      </div>
      {!audioReady && <button type="button" onClick={() => { void enableAlertAudio(); }}><Volume2 size={14} aria-hidden="true" /> Enable sound</button>}
      <button type="button" className="nexus-stop-alarm" onClick={stopAllPriceAlarms}>Stop alarm</button>
    </section>
  );
}
