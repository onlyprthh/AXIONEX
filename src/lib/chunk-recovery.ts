import { safeSession } from "./safe-storage.ts";
import { flushWorkspace } from "./workspace-flush.ts";

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Failed to fetch dynamically imported module") ||
    message.includes("Importing a module script failed") ||
    /error loading dynamically imported module/i.test(message) ||
    message.includes("Unable to preload CSS for ") ||
    message.includes("ChunkLoadError") || /Failed to fetch.*\.(js|css)/.test(message);
}

let reloadInFlight: Promise<boolean> | undefined;

export function reloadWorkspace(mayReload: () => boolean = () => true): Promise<boolean> {
  if (reloadInFlight) return reloadInFlight;
  reloadInFlight = flushWorkspace().then((saved) => {
    if (!saved || !mayReload()) return false;
    window.location.reload();
    return true;
  }).catch(() => false).finally(() => { reloadInFlight = undefined; });
  return reloadInFlight;
}

/** Attempt automatic recovery once per build for an uncaught chunk failure. */
export function attemptChunkRecovery(error: unknown): Promise<boolean> {
  if (!isChunkLoadError(error) || typeof window === "undefined" || !navigator.onLine) return Promise.resolve(false);
  const build = document.querySelector<HTMLMetaElement>('meta[name="workstation-build"]')?.content ?? "local";
  const key = "nexus_chunk_recovery:" + build;
  if (safeSession.getItem(key)) return Promise.resolve(false);
  return reloadWorkspace(() => navigator.onLine && !safeSession.getItem(key) && safeSession.setItem(key, "1"));
}

/** Keep the original error event uncancelled. Optional caught panel errors
 * must not be wired to this handler globally. */
export function handleVitePreloadError(event: Event): Promise<boolean> {
  return attemptChunkRecovery((event as Event & {payload?:unknown}).payload);
}
