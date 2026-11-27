let audio: AudioContext | null = null;
/** Unlock audio inside an explicit user gesture. Browsers may suspend it again. */
export async function enableAlertAudio(): Promise<boolean> {
  try {
    if (typeof AudioContext==="undefined") return false;
    audio ??= new AudioContext();
    if (audio.state==="suspended") await audio.resume();
    return audio.state==="running";
  } catch { return false; }
}
export function playPriceAlert(): boolean {
  if (!audio || audio.state!=="running") return false;
  try {
    for (let i=0;i<3;i++) {
      const at=audio.currentTime+i*.32;
      const osc=audio.createOscillator(), gain=audio.createGain();
      osc.type="sine";osc.frequency.value=i%2===0?740:1040;
      gain.gain.setValueAtTime(0.001,at);
      gain.gain.exponentialRampToValueAtTime(.30,at+.025);
      gain.gain.exponentialRampToValueAtTime(.001,at+.24);
      osc.connect(gain);gain.connect(audio.destination);
      osc.start(at);osc.stop(at+.25);
      osc.onended=()=>{osc.disconnect();gain.disconnect();};
    }
    return true;
  } catch {return false;}
}
