import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";

/** Shared header dragging. Dialogs stay within their available panel or viewport. */
export function useDragOffset(): {
  style: CSSProperties;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  reset: () => void;
} {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const offsetRef = useRef(offset);
  const cleanup = useRef<(() => void) | null>(null);
  const update = useCallback((next: { x: number; y: number }) => {
    offsetRef.current = next;
    setOffset(next);
  }, []);
  useEffect(() => () => cleanup.current?.(), []);

  const onPointerDown = useCallback((e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("button, input, select, textarea, a, [contenteditable=true]")) return;
    cleanup.current?.();
    e.preventDefault();
    const pointerId = e.pointerId;
    const startX = e.clientX, startY = e.clientY;
    const base = offsetRef.current;
    const dialog = e.currentTarget.closest<HTMLElement>('[role="dialog"]');
    const rect = dialog?.getBoundingClientRect();
    const parentRect = dialog?.parentElement?.getBoundingClientRect();
    const left = Math.max(0, parentRect?.left ?? 0), top = Math.max(0, parentRect?.top ?? 0);
    const right = Math.min(window.innerWidth, parentRect?.right ?? window.innerWidth);
    const bottom = Math.min(window.innerHeight, parentRect?.bottom ?? window.innerHeight);
    const onMove = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      let dx = ev.clientX - startX, dy = ev.clientY - startY;
      if (rect) {
        const minX = left + 8 - rect.left, maxX = right - 8 - rect.right;
        const minY = top + 8 - rect.top, maxY = bottom - 8 - rect.bottom;
        dx = minX <= maxX ? Math.max(minX, Math.min(maxX, dx)) : 0;
        dy = minY <= maxY ? Math.max(minY, Math.min(maxY, dy)) : 0;
      }
      update({ x: base.x + dx, y: base.y + dy });
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      window.removeEventListener("blur", finish);
      cleanup.current = null;
    };
    const onEnd = (ev: globalThis.PointerEvent) => { if (ev.pointerId === pointerId) finish(); };
    cleanup.current = finish;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    window.addEventListener("blur", finish);
  }, [update]);

  const reset = useCallback(() => { cleanup.current?.(); update({ x: 0, y: 0 }); }, [update]);
  return {
    style: offset.x || offset.y ? { transform: `translate(${offset.x}px, ${offset.y}px)` } : {},
    onPointerDown,
    reset,
  };
}
