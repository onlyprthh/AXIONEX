import { useSyncExternalStore } from "react";
import { THEME_CHANGE_EVENT } from "../lib/theme-tokens.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefWithLegacy,
  writeSyncedPref,
} from "../lib/syncedPrefs.ts";

/**
 * Light / dark theme, TradingView-style: switched from the main menu and
 * remembered.
 *
 * Feel Pass (4 Dec 2026): there is ONE permanent Axionex, and it is dark.
 * A first visit no longer follows the operating system — an unsaved theme
 * is dark, always. The saved choice (local + cloud-synced) still wins.
 *
 * Applied as a `light` / `dark` class on <html>, which is what the scoped
 * stylesheet's theme selectors key off (see postcss.config.js).
 */

export type Theme = "light" | "dark";

const KEY = "tv_theme";
const listeners = new Set<() => void>();

function readTheme(): Theme {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  const saved = readSyncedPrefWithLegacy("theme", KEY);
  // No saved theme: dark. Axionex is dark-first, permanently — the OS
  // preference no longer picks the first-visit theme.
  return saved === "dark" || saved === "light" ? saved : "dark";
}

let current: Theme = readTheme();

function apply(theme: Theme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark");
  root.classList.toggle("light", theme === "light");
  // Feel Pass: the token file keys off [data-theme], and the canvas token
  // resolver invalidates its cache on this attribute (and this event).
  root.setAttribute("data-theme", theme);
  root.style.colorScheme = theme;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

apply(current);

// A cloud restore on a fresh browser (or another tab) lands after this
// module first read the theme — re-apply it when the prefs blob changes.
if (typeof window !== "undefined") {
  const refresh = () => {
    const next = readTheme();
    if (next === current) return;
    current = next;
    apply(next);
    for (const l of listeners) l();
  };
  window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
  window.addEventListener("storage", refresh);
}

export function getTheme(): Theme {
  return current;
}

export function setTheme(theme: Theme): void {
  current = theme;
  safeStorage.setItem(KEY, theme);
  writeSyncedPref("theme", theme);
  apply(theme);
  for (const l of listeners) l();
}

export function toggleTheme(): void {
  setTheme(current === "dark" ? "light" : "dark");
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, getTheme, getTheme);
}
