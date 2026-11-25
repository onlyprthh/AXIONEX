import type { Dispatch, SetStateAction } from "react";

/**
 * Coalesce high-frequency state updates (live ticks, crosshair moves) into
 * one React render per animation frame.
 *
 * Before: every tick and every mousemove called the legend setter directly,
 * so the whole chart component re-rendered once per tick *and* once per
 * crosshair event — often several renders per frame. After: the imperative
 * chart series is still updated synchronously (the candles stay live), but
 * the React state flush is deferred to the next animation frame and only
 * the latest pending value is applied. Callers that pass a functional
 * updater keep working: the last updater runs against the last committed
 * state at flush time.
 *
 * Falls back to a direct call when requestAnimationFrame is unavailable
 * (SSR / old jsdom), so behaviour never silently drops an update.
 */
export function createRafCoalescedSetter<T>(
  setState: Dispatch<SetStateAction<T>>,
): Dispatch<SetStateAction<T>> {
  let pending: SetStateAction<T> | null = null;
  let hasPending = false;
  let rafId = 0;

  const flush = () => {
    rafId = 0;
    if (!hasPending) return;
    hasPending = false;
    const action = pending as SetStateAction<T>;
    pending = null;
    setState(action);
  };

  return (action: SetStateAction<T>) => {
    pending = action;
    hasPending = true;
    if (rafId) return;
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(flush);
    } else {
      flush();
    }
  };
}
