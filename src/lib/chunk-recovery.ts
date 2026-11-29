import { safeSession } from "./safe-storage.ts";

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Failed to fetch dynamically imported module") ||
    message.includes("Importing a module script failed") ||
    /error loading dynamically imported module/i.test(message) ||
    message.includes("Unable to preload CSS for ") ||
    message.includes("ChunkLoadError") || /Failed to fetch.*\.(js|css)/.test(message);
}

/** Attempt recovery once per build in this tab, without clearing user data. */
export function attemptChunkRecovery(error: unknown): boolean {
  if (!isChunkLoadError(error) || typeof window === "undefined" || !navigator.onLine) return false;
  const build = document.querySelector<HTMLMetaElement>('meta[name="workstation-build"]')?.content ?? "local";
  const key = "nexus_chunk_recovery:" + build;
  if (safeSession.getItem(key) || !safeSession.setItem(key, "1")) return false;
  window.dispatchEvent(new Event("nexus-workspace-flush"));
  window.location.reload();
  return true;
}

/** Vite emits the original import/preload error even if the caller catches it.
 * Leave the event uncancelled so an unsuccessful reload still reaches the
 * existing error boundary instead of silently resolving a failed import. */
export function handleVitePreloadError(event: Event): void {
  attemptChunkRecovery((event as Event & { payload?: unknown }).payload);
}
