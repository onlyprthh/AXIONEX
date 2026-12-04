import { useEffect, useState, type RefObject } from "react";

/**
 * Whether a horizontal scroll container has more content to the right
 * (`scrollLeft + clientWidth` still short of `scrollWidth`). Used for the
 * trailing fade that signals off-screen content without showing a
 * scrollbar — the timeframe pills on mobile (N2) and the paper-trading
 * metrics strip when panels crowd it (F4).
 *
 * Updates on scroll, on window resize, on the element's own resize, and
 * whenever `watch` changes (content swaps that alter `scrollWidth`
 * without resizing the element itself).
 */
export function useCanScrollRight<T extends HTMLElement>(
  ref: RefObject<T | null>,
  watch?: unknown,
): boolean {
  const [canScroll, setCanScroll] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      setCanScroll(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    // jsdom has no ResizeObserver; scroll + resize still cover it there.
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(update);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      ro?.disconnect();
    };
  }, [ref, watch]);
  return canScroll;
}

/** The trailing-fade mask for a container that `useCanScrollRight` says can scroll right. */
export const SCROLL_FADE_MASK: { maskImage: string; WebkitMaskImage: string } = {
  maskImage: "linear-gradient(to right, black calc(100% - 28px), transparent 100%)",
  WebkitMaskImage: "linear-gradient(to right, black calc(100% - 28px), transparent 100%)",
};
