import { useCallback, useEffect, useRef, useState } from "react";
import { safeStorage } from "../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefWithLegacy,
  writeSyncedPref,
} from "../lib/syncedPrefs.ts";

const STORAGE_KEY = "tradeSoundMuted";

function readMuted(): boolean {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  return readSyncedPrefWithLegacy("tradeSoundMuted", STORAGE_KEY) === "true";
}

/**
 * Hook that manages a trade execution sound effect with mute/unmute toggle.
 * Mute preference is persisted in localStorage.
 *
 * The sound is generated programmatically using the Web Audio API —
 * a short, satisfying "cha-ching" tone (no external audio file needed).
 */
export function useTradeSound() {
  const [muted, setMuted] = useState(() => readMuted());
  const ctxRef = useRef<AudioContext | null>(null);
  const mutedRef = useRef(muted);
  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);
  // A cloud restore on a fresh browser lands after this hook first read
  // the mute flag — pick it up when the prefs blob changes.
  useEffect(() => {
    const refresh = () => {
      const next = readMuted();
      if (next !== mutedRef.current) {
        mutedRef.current = next;
        setMuted(next);
      }
    };
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  useEffect(() => () => {
    const context = ctxRef.current;
    ctxRef.current = null;
    if (context && context.state !== "closed") {
      void context.close().catch(() => undefined);
    }
  }, []);

  const getCtx = useCallback(() => {
    if (!ctxRef.current || ctxRef.current.state === "closed") {
      ctxRef.current = new AudioContext();
    }
    return ctxRef.current;
  }, []);

  /** Play the trade execution sound (unless muted). */
  const playTradeSound = useCallback(() => {
    if (muted) return;
    try {
      const ctx = getCtx();
      const chime = () => {
        if (ctxRef.current !== ctx || mutedRef.current || ctx.state !== "running") return;
        const now = ctx.currentTime;

        // --- Tone 1: short high blip ---
        const osc1 = ctx.createOscillator();
        const gain1 = ctx.createGain();
        osc1.type = "sine";
        osc1.frequency.setValueAtTime(880, now);
        osc1.frequency.exponentialRampToValueAtTime(1320, now + 0.06);
        gain1.gain.setValueAtTime(0.18, now);
        gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
        osc1.connect(gain1).connect(ctx.destination);
        osc1.start(now);
        osc1.stop(now + 0.12);

        // --- Tone 2: confirmation chime ---
        const osc2 = ctx.createOscillator();
        const gain2 = ctx.createGain();
        osc2.type = "sine";
        osc2.frequency.setValueAtTime(1175, now + 0.08);
        gain2.gain.setValueAtTime(0.14, now + 0.08);
        gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
        osc2.connect(gain2).connect(ctx.destination);
        osc2.start(now + 0.08);
        osc2.stop(now + 0.25);
      };
      if (ctx.state === "running") chime();
      else if (ctx.state !== "closed") void ctx.resume().then(chime).catch(() => undefined);
    } catch {
      // Web Audio may not be available in all environments — fail silently
    }
  }, [muted, getCtx]);

  /** Toggle mute on/off and persist to localStorage. */
  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      safeStorage.setItem(STORAGE_KEY, String(next));
      writeSyncedPref("tradeSoundMuted", String(next));
      return next;
    });
  }, []);

  return { muted, toggleMute, playTradeSound } as const;
}
