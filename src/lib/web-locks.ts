/**
 * Minimal Web Locks declaration (Issue #19).
 *
 * The project's TS lib DOM does not include the Web Locks API, so this
 * one shared declaration is imported wherever a lock is taken instead of
 * widening `tsconfig` lib for the whole repo. `navigator.locks` is
 * supported in Chrome 69+, Firefox 96+, Safari 15.4+; where it is
 * absent, callers fall back to their own best-effort path.
 */
export interface LockManager {
  request<T>(
    name: string,
    options: { mode: "exclusive"; ifAvailable?: boolean },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T>;
  request<T>(name: string, callback: () => Promise<T> | T): Promise<T>;
}

/** The tab's Web Locks manager, or undefined where the API is absent. */
export function getLockManager(): LockManager | undefined {
  try {
    return (globalThis.navigator as Navigator & { locks?: LockManager } | undefined)?.locks;
  } catch {
    return undefined;
  }
}
