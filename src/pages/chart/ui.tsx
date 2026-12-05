import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDragOffset } from "../../hooks/useDragOffset.ts";
import { createPortal } from "react-dom";
import { useDismiss } from "./shared.ts";
import { cn } from "../../lib/utils.ts";
import { Star } from "lucide-react";
import { tvLogoUrls } from "../../market/symbolLogos.ts";

/**
 * Small building blocks shared by the TradingView-style chart page: toolbar
 * buttons, separators, popover menus and a modal shell. Sizes follow the
 * measurements of tradingview.com/chart (38px toolbar rows, 52x38 left-toolbar
 * cells, 44px right-rail cells, 14px text).
 */


export function ToolbarSeparator({ vertical = true }: { vertical?: boolean }) {
  return vertical ? (
    <span aria-hidden="true" className="mx-1 h-[22px] w-px shrink-0 bg-border" />
  ) : (
    <span aria-hidden="true" className="my-1 h-px w-[34px] shrink-0 self-center bg-border" />
  );
}

export function FavoriteButton({ label, favorite, onToggle }: {
  label: string;
  favorite: boolean;
  onToggle: () => void;
}) {
  const actionLabel = `${favorite ? "Unstar" : "Star"} ${label}`;
  return (
    <button
      type="button"
      title={actionLabel}
      aria-label={actionLabel}
      aria-pressed={favorite}
      onClick={onToggle}
      className={cn("menu-favorite-btn grid h-7 w-7 shrink-0 place-items-center rounded hover:bg-secondary", favorite ? "text-foreground" : "text-muted-foreground")}
    >
      <Star aria-hidden="true" size={14} strokeWidth={1.6} className={cn("menu-favorite-icon", favorite && "fill-current")} />
    </button>
  );
}

export function HeaderButton({
  title,
  onClick,
  active,
  pressed,
  disabled,
  children,
  className,
  innerClassName,
  id,
}: {
  title: string;
  onClick?: () => void;
  /** Highlighted like a selected item. */
  active?: boolean;
  /** Solid, like TradingView's Replay button while replay is on. */
  pressed?: boolean;
  disabled?: boolean;
  children: ReactNode;
  className?: string;
  /** Extra classes for the inner 32px pill (e.g. to shrink a chevron-only trigger). */
  innerClassName?: string;
  id?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={pressed || active || undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        // TradingView's header cells: 38px tall, icon-only cells 38px wide.
        "flex h-[38px] min-w-[38px] shrink-0 items-center justify-center px-[3px] text-[14px] text-foreground",
        "disabled:cursor-default disabled:opacity-40",
        className,
      )}
    >
      <span
        className={cn(
          "flex h-[32px] w-full min-w-[32px] items-center justify-center gap-[6px] rounded px-[3px] transition-colors",
          pressed
            ? "bg-tv-active text-tv-active-foreground"
            : active
              ? "bg-secondary"
              : "hover:bg-secondary",
          innerClassName,
        )}
      >
        {children}
      </span>
    </button>
  );
}

/**
 * A popup menu anchored to its trigger. Like TradingView's, it is laid out in
 * a fixed layer so a scrolling toolbar can never clip it, opens below (or
 * above / beside), stays inside the window, and scrolls when taller than the
 * room it has. Closes on an outside click or Esc.
 */
export function Popover({
  open,
  onClose,
  trigger,
  children,
  align = "left",
  side = "bottom",
  className,
}: {
  open: boolean;
  onClose: () => void;
  trigger: ReactNode;
  children: ReactNode;
  align?: "left" | "right" | "center";
  side?: "bottom" | "right" | "top";
  className?: string;
}) {
  const ref = useDismiss<HTMLDivElement>(open, onClose);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    // A closed menu is not rendered, so its last position never shows; it is
    // measured afresh (before paint) every time it opens.
    if (!open) return;
    const place = () => {
      const anchor = ref.current?.getBoundingClientRect();
      const menu = menuRef.current;
      if (!anchor || !menu) return;
      const w = menu.offsetWidth;
      const h = menu.scrollHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 8;
      let left: number;
      let top: number;
      if (side === "right") {
        left = anchor.right + 4;
        top = anchor.top;
      } else {
        left = align === "right" ? anchor.right - w : align === "center" ? anchor.left + anchor.width / 2 - w / 2 : anchor.left;
        top = side === "top" ? anchor.top - 4 - Math.min(h, anchor.top - margin) : anchor.bottom + 2;
      }
      left = Math.max(margin, Math.min(left, vw - w - margin));
      if (side === "right") top = Math.max(margin, Math.min(top, vh - Math.min(h, vh - 2 * margin) - margin));
      const maxHeight = side === "top" ? anchor.top - 4 - margin : vh - top - margin;
      setPos({ left, top: Math.max(margin, top), maxHeight: Math.max(120, maxHeight) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, side, align, ref]);

  // The menu is portalled to document.body (same pattern as Modal): it
  // must not stay a DOM descendant of its trigger. Toolbar/rail rules
  // such as `.nexus-shell .nexus-workspace-rail button { width: 36px }`
  // match every descendant button, so a menu rendered inside the rail had
  // its items squashed to 36px wide and their text spilling off-screen
  // (MainMenu: "Chart settings" painted at left -22, "Keyboard
  // shortcuts" at -90). The portal also keeps `fixed` viewport-relative
  // under a transformed ancestor. The wrapper carries the `.opencharts`
  // scope and the current theme, exactly like Modal's portal.
  // Mousedown inside the menu is stopped so useDismiss's document
  // listener (whose ref is the trigger wrapper) does not close the menu
  // when an item is clicked; clicks outside still close it.
  return (
    <div ref={ref} className="relative flex shrink-0">
      {trigger}
      {open && createPortal(
        <div className="opencharts" data-theme={document.documentElement.classList.contains("light") ? "light" : "dark"}>
          <div
            ref={menuRef}
            role="menu"
            onMouseDown={(e) => e.stopPropagation()}
            style={
              pos
                ? { left: pos.left, top: pos.top, maxHeight: pos.maxHeight }
                : { left: -9999, top: 0 }
            }
            className={cn(
              // TradingView's menu: no border, 6px radius, 0 2px 4px shadow, 6px 0 padding.
              // The shell is the Settings plate token — only the colour and
              // transparency, never the layout or content.
              "tv-plate tv-scroll fixed z-[60] min-w-[180px] rounded-[6px] py-[6px] text-[14px] text-foreground shadow-[var(--shadow-popover)]",
              !pos && "invisible",
              className,
            )}
          >
            {children}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

export function MenuTitle({ children }: { children: ReactNode }) {
  return (
    <div className="px-3 pb-1 pt-1.5 text-[11px] font-normal uppercase tracking-[0.4px] text-muted-foreground">
      {children}
    </div>
  );
}

export function MenuItem({
  onClick,
  selected,
  icon,
  hint,
  disabled,
  children,
}: {
  onClick?: () => void;
  selected?: boolean;
  icon?: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        // TradingView's menu item: 32px rows (28px + 2px padding), 8px / 10px
        // inline padding, full-width hover fill, dark fill when selected.
        "flex h-8 w-full items-center whitespace-nowrap pl-2 pr-[10px] text-left text-[14px] disabled:opacity-50",
        selected ? "bg-tv-active text-tv-active-foreground" : "hover:bg-secondary",
      )}
    >
      {icon && <span className="mr-[6px] flex max-h-[28px] w-[28px] shrink-0 justify-center">{icon}</span>}
      <span className="flex-1 pl-1">{children}</span>
      {hint && (
        <span className={cn("ml-[58px] mr-[5px] text-[12px]", selected ? "opacity-70" : "text-muted-foreground")}>{hint}</span>
      )}
    </button>
  );
}

export function MenuDivider() {
  return <div className="my-[6px] h-px bg-border" />;
}

/** TradingView's modal shell: centred card, title row with a close button. */
export function Modal({
  open,
  title,
  onClose,
  width = 720,
  height,
  manageFocus = false,
  modeless = false,
  ignoreOutsideSelector,
  children,
}: {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  width?: number;
  height?: number | string;
  manageFocus?: boolean;
  modeless?: boolean;
  ignoreOutsideSelector?: string;
  children: ReactNode;
}) {
  const ref = useDismiss<HTMLDivElement>(open, onClose, ignoreOutsideSelector);
  const { reset, style, onPointerDown } = useDragOffset();
  useEffect(() => { if (!open) reset(); }, [open, reset]);
  useLayoutEffect(() => {
    if (!open || !manageFocus || !ref.current) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => queueMicrotask(() => {
      if (previous?.isConnected && (document.activeElement === document.body || dialog.contains(document.activeElement))) previous.focus();
    });
  }, [open, manageFocus, ref]);
  const trapTab = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!manageFocus || event.key !== "Tab") return;
    const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)"))
      .filter(element => element.tabIndex >= 0);
    const first = stops[0];
    const last = stops[stops.length - 1];
    const next = event.shiftKey && document.activeElement === first ? last
      : !event.shiftKey && document.activeElement === last ? first : null;
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };
  if (!open) return null;
  // Portalled to document.body (same `.opencharts` pattern as the Settings
  // dialog): `fixed inset-0` must be viewport-relative, not relative to a
  // transformed ancestor inside the chart panel — otherwise the dialog can
  // land off-centre instead of in the middle of the screen.
  return createPortal(
    <div className="opencharts nexus-settings-portal" data-theme={document.documentElement.classList.contains("light") ? "light" : "dark"}>
      {/* Centred in the middle, like Settings — not near the top. The shell
          is the Settings plate token: only the colour and transparency,
          never the layout or content. */}
      <div className={cn("fixed inset-0 z-[100] flex items-center justify-center px-4", modeless && !manageFocus && "pointer-events-none")}>
        <div
          ref={ref}
          role="dialog"
          aria-modal={manageFocus || undefined}
          onKeyDown={trapTab}
          aria-label={typeof title === "string" ? title : undefined}
          className={cn("tv-plate nexus-shared-dialog flex max-h-[calc(100vh-110px)] w-full flex-col overflow-hidden rounded-[var(--settings-radius)] text-foreground shadow-[var(--shadow-popover)]", modeless && !manageFocus && "pointer-events-auto")}
          style={{ maxWidth: width, height, ...style }}
        >
          <div onPointerDown={onPointerDown} onDoubleClick={(e) => { if (!(e.target as Element).closest("button")) reset(); }} title="Drag to move; double-click to center" className="nexus-dialog-grip nexus-settings-header flex h-[66px] shrink-0 items-center justify-between pl-5 pr-4">
            <h2 className="text-[20px] font-semibold">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-8 w-8 items-center justify-center rounded hover:bg-secondary"
            >
              <svg viewBox="0 0 18 18" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="M4 4l10 10M14 4L4 14" />
              </svg>
            </button>
          </div>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Real TradingView logos, hotlinked from TradingView's own logo CDN —
 * never drawn locally. A forex pair shows TradingView's two overlapping
 * country flags (base in front, quote behind); anything else shows its
 * single TradingView logo. A symbol with no verified TradingView logo
 * renders nothing at all: no letter coin, no hand-drawn flag, no blank
 * disc. If a logo image fails to load it disappears instead of showing a
 * broken image.
 */
export function SymbolFlags({ symbol, size = 18 }: { symbol: string; size?: number }) {
  const urls = tvLogoUrls(symbol);
  // Remember WHICH symbol failed, so switching symbols retries its logo.
  const [failedFor, setFailedFor] = useState<string | null>(null);
  if (!urls || failedFor === symbol) return null;
  if (urls.length === 1) {
    return (
      <span aria-hidden="true" className="shrink-0 overflow-hidden rounded-full ring-1 ring-border" style={{ width: size, height: size }}>
        <img src={urls[0]} alt="" draggable={false} onError={() => setFailedFor(symbol)} className="h-full w-full object-cover" />
      </span>
    );
  }
  const [base, quote] = urls;
  return (
    <span aria-hidden="true" className="relative shrink-0" style={{ width: Math.round(size * 1.55), height: size }}>
      <span className="absolute top-0 right-0 overflow-hidden rounded-full ring-1 ring-border" style={{ width: size, height: size }}>
        <img src={quote} alt="" draggable={false} onError={() => setFailedFor(symbol)} className="h-full w-full object-cover" />
      </span>
      <span className="absolute top-0 left-0 overflow-hidden rounded-full ring-1 ring-border" style={{ width: size, height: size }}>
        <img src={base} alt="" draggable={false} onError={() => setFailedFor(symbol)} className="h-full w-full object-cover" />
      </span>
    </span>
  );
}

/** Controlled toggle like TradingView's menu switches. */
export function Switch({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={cn(
        "relative h-[18px] w-[34px] shrink-0 rounded-full transition-colors",
        checked ? "bg-tv-active" : "bg-muted-foreground/40",
      )}
    >
      <span
        className={cn(
          "absolute top-[2px] h-[14px] w-[14px] rounded-full bg-card transition-[left]",
          checked ? "left-[18px]" : "left-[2px]",
        )}
      />
    </button>
  );
}
