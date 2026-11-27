// Original synthesized notification motif; no external audio asset.
export interface PriceAlarm { id:string; symbol:string; detail:string }
let audio:AudioContext|null=null;
let alarms:readonly PriceAlarm[]=[];
let timer:ReturnType<typeof setInterval>|null=null;
let audioReady = false;
const listeners=new Set<()=>void>();
const voices=new Set<OscillatorNode>();

export function getPriceAlarms(){return alarms;}
export function getAlarmAudioReady(){return audioReady;}
export function subscribePriceAlarms(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};}
function publish(){for(const listener of listeners)listener();}

/** A polished, layered three-note chime, with soft attacks and releases. */
export function playPriceAlert():boolean {
  if (!audio || audio.state!=="running") return false;
  try {
    const context=audio;
    for(const [i,frequency] of [523.25,659.25,783.99].entries()){
      const at=context.currentTime+i*.18;
      for(const [harmonic,volume] of [[1,.25],[2,.035]]){
        const osc=context.createOscillator(), gain=context.createGain();
        osc.type="sine";osc.frequency.value=frequency!*harmonic!;
        gain.gain.setValueAtTime(.001,at);
        gain.gain.exponentialRampToValueAtTime(volume!,at+.035);
        gain.gain.exponentialRampToValueAtTime(.001,at+.46);
        osc.connect(gain);gain.connect(context.destination);
        voices.add(osc);
        osc.onended=()=>{voices.delete(osc);osc.disconnect();gain.disconnect();};
        osc.start(at);osc.stop(at+.48);
      }
    }
    return true;
  }catch{return false;}
}
function setAudioReady(ready: boolean) {
  if (ready === audioReady) return;
  audioReady = ready;
  publish();
}

function startLoop() {
  if (!alarms.length || timer !== null) return;
  const play = () => setAudioReady(playPriceAlert());
  play();
  if (audioReady) timer = setInterval(play, 2100);
}

/** Call in a real click gesture to comply with browser autoplay rules. */
export async function enableAlertAudio(): Promise<boolean> {
  try {
    if (typeof AudioContext === "undefined") return false;
    if (!audio) {
      audio = new AudioContext();
      audio.onstatechange = () => {
        setAudioReady(audio?.state === "running");
        if (audioReady) startLoop();
      };
    }
    if (audio.state === "suspended" || String(audio.state) === "interrupted") await audio.resume();
    setAudioReady(audio.state === "running");
    startLoop();
    return audioReady;
  } catch {
    setAudioReady(false);
    return false;
  }
}

export function raisePriceAlarm(alarm: PriceAlarm): boolean {
  if (!alarms.some(item => item.id === alarm.id)) {
    alarms = [...alarms, alarm];
    publish();
  }
  startLoop();
  return audioReady;
}

/** Stop immediately, including notes that were already scheduled. */
export function stopAllPriceAlarms(){
  if(timer!==null){clearInterval(timer);timer=null;}
  for(const voice of voices){try{voice.stop();}catch{/* already stopped */}try{voice.disconnect();}catch{/* already disconnected */}}
  voices.clear();
  if(alarms.length){alarms=[];publish();}
}
