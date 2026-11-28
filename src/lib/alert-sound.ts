// Original synthesized notification motif; no external audio asset.
export interface PriceAlarm { id: string; symbol: string; detail: string }
let audio: AudioContext | null = null;
let alarms: readonly PriceAlarm[] = [];
let timer: ReturnType<typeof setInterval> | null = null;
let audioReady = false;
const listeners = new Set<() => void>();
const voices = new Set<OscillatorNode>();

/** Browser-local record of alarms the user has not stopped (Issue #19, G5). */
const ALARM_PERSIST_KEY = "nexus:price-alarms:unacknowledged:v1";
/** Cross-tab stop signal (G5): BroadcastChannel + a localStorage marker (storage-event fallback). */
const ALARM_STOP_CHANNEL = "nexus-price-alarms";
const ALARM_STOP_KEY = "nexus:price-alarms:stop:v1";

export function getPriceAlarms() { return alarms; }
export function getAlarmAudioReady() { return audioReady; }
export function subscribePriceAlarms(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
function publish() { for (const listener of listeners) listener(); }

/** True when the alarm audio context is actually running (not suspended/blocked). */
export function isAlertAudioRunning(): boolean { return audio?.state === "running"; }

/** Alarms the user has not stopped yet — restored after reload/logout until explicitly stopped (G5). */
export function readPersistedAlarms(): PriceAlarm[] {
  try {
    const raw = typeof window === "undefined" ? null : window.localStorage.getItem(ALARM_PERSIST_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((a): a is PriceAlarm => !!a && typeof a === "object" && typeof (a as PriceAlarm).id === "string" && typeof (a as PriceAlarm).symbol === "string" && typeof (a as PriceAlarm).detail === "string");
  } catch { return []; }
}
function persistAlarms(): void {
  try {
    if (typeof window === "undefined") return;
    if (alarms.length) window.localStorage.setItem(ALARM_PERSIST_KEY, JSON.stringify(alarms));
    else window.localStorage.removeItem(ALARM_PERSIST_KEY);
  } catch {
    // The alarm record is a courtesy — a full store must not break the alarm itself.
  }
}
function clearPersistedAlarms(): void {
  try {
    if (typeof window !== "undefined") window.localStorage.removeItem(ALARM_PERSIST_KEY);
  } catch { /* already gone */ }
}

/** A stable id for this tab (one per page load), for the stop signal. */
const tabId = (() => { try { return globalThis.crypto?.randomUUID?.() ?? "tab-" + Date.now(); } catch { return "tab-" + Date.now(); } })();
let stopChannel: BroadcastChannel | null = null;
function getStopChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try { stopChannel ??= new BroadcastChannel(ALARM_STOP_CHANNEL); return stopChannel; } catch { return null; }
}
function broadcastAlarmStop(): void {
  try { getStopChannel()?.postMessage({ type: "stop-all", tabId, at: Date.now() }); } catch { /* the storage marker below is the fallback */ }
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(ALARM_STOP_KEY, JSON.stringify({ tabId, at: Date.now() }));
  } catch { /* BroadcastChannel already carried the stop */ }
}

/** Stop the sound in this tab only — no broadcast, no persisted-record change. */
function stopSoundLoop() {
  if (timer !== null) { clearInterval(timer); timer = null; }
  for (const voice of voices) { try { voice.stop(); } catch { /* already stopped */ } try { voice.disconnect(); } catch { /* already disconnected */ } }
  voices.clear();
}

export function stopLocalAlarms() {
  stopSoundLoop();
  if (alarms.length) { alarms = []; publish(); }
}

// A stop in any tab stops every tab (G5). These listeners only ever stop
// locally — they never re-broadcast, so there is no echo loop.
if (typeof window !== "undefined") {
  try {
    getStopChannel()?.addEventListener("message", (event: MessageEvent) => {
      const data: unknown = event.data;
      if (data && typeof data === "object" && (data as { type?: unknown }).type === "stop-all") stopLocalAlarms();
    });
  } catch { /* cross-tab stop falls back to the storage marker */ }
  window.addEventListener("storage", (event) => {
    if (event.key === ALARM_STOP_KEY) stopLocalAlarms();
  });
}

/** A polished, layered three-note chime, with soft attacks and releases. */
export function playPriceAlert(): boolean {
  if (!audio || audio.state !== "running") return false;
  try {
    const context = audio;
    for (const [i, frequency] of [523.25, 659.25, 783.99].entries()) {
      const at = context.currentTime + i * .18;
      for (const [harmonic, volume] of [[1, .25], [2, .035]]) {
        const osc = context.createOscillator(), gain = context.createGain();
        osc.type = "sine"; osc.frequency.value = frequency! * harmonic!;
        gain.gain.setValueAtTime(.001, at);
        gain.gain.exponentialRampToValueAtTime(volume!, at + .035);
        gain.gain.exponentialRampToValueAtTime(.001, at + .46);
        osc.connect(gain); gain.connect(context.destination);
        voices.add(osc);
        osc.onended = () => { voices.delete(osc); osc.disconnect(); gain.disconnect(); };
        osc.start(at); osc.stop(at + .48);
      }
    }
    return true;
  } catch { return false; }
}
function setAudioReady(ready: boolean) {
  if (ready === audioReady) return;
  audioReady = ready;
  publish();
}

function startLoop() {
  if (!alarms.length || timer !== null) return;
  const play = () => {
    const ready = playPriceAlert();
    setAudioReady(ready);
    if (!ready) stopSoundLoop();
  };
  play();
  if (audioReady) timer = setInterval(play, 2100);
}

/**
 * Resume the (suspended) audio context on the next user gesture or when
 * the tab becomes visible again (G11). Browsers forbid autoplay without
 * a gesture, so a restored alarm cannot start chiming on its own — but
 * the first click or keypress anywhere resumes it, not just the banner's
 * Enable sound button. Registered once, the first time audio exists.
 */
let resumeArmed = false;
function armAudioResume(): void {
  if (resumeArmed || typeof window === "undefined" || !audio) return;
  resumeArmed = true;
  const resume = () => {
    if (!audio || (!alarms.length && audio.state === "closed")) return;
    if (!ensureAudio()) return;
    const context = audio;
    if (!context) return;
    if (context.state === "suspended" || String(context.state) === "interrupted") {
      void context.resume().then(() => {
        if (audio !== context) return;
        setAudioReady(context.state === "running");
        startLoop();
      }).catch(() => setAudioReady(false));
    } else startLoop();
  };
  window.addEventListener("pointerdown", resume);
  window.addEventListener("keydown", resume);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (!document.hidden) resume(); });
}

function ensureAudio(): boolean {
  if (typeof AudioContext === "undefined") return false;
  try {
    if (!audio || audio.state === "closed") {
      const context = new AudioContext();
      audio = context;
      // Install even when an alarm, rather than Enable sound, created it.
      context.onstatechange = () => {
        if (audio !== context) return;
        const running = context.state === "running";
        setAudioReady(running);
        if (running) startLoop();
        else stopSoundLoop(); // preserve alarm records through interruption
      };
    }
    return true;
  } catch { return false; }
}

/** Call in a real click gesture to comply with browser autoplay rules. */
export async function enableAlertAudio(): Promise<boolean> {
  try {
    if (!ensureAudio()) return false;
    armAudioResume();
    const ctx = audio;
    if (!ctx) return false;
    if (ctx.state === "suspended" || String(ctx.state) === "interrupted") await ctx.resume();
    setAudioReady(ctx.state === "running");
    startLoop();
    publish();
    return audioReady;
  } catch {
    setAudioReady(false);
    return false;
  }
}

export function raisePriceAlarm(alarm: PriceAlarm): boolean {
  if (!alarms.some(item => item.id === alarm.id)) {
    alarms = [...alarms, alarm];
    persistAlarms();
    publish();
  }
  // Create the context now (it starts suspended without a gesture) so
  // the next click/keypress anywhere can resume it via armAudioResume.
  // Sound itself still waits for a gesture — the browser forbids autoplay.
  ensureAudio();
  armAudioResume();
  startLoop();
  return audioReady;
}

/**
 * Stop immediately, including notes that were already scheduled — in
 * every tab (G5), and forget the alarm so it does not resume on reload.
 * This is the user-acknowledged stop (the banner's Stop button). Code
 * that only unmounts (navigation, logout) uses stopLocalAlarms instead,
 * so the alarm survives until it is explicitly stopped.
 */
export function stopAllPriceAlarms() {
  clearPersistedAlarms();
  broadcastAlarmStop();
  stopLocalAlarms();
}
