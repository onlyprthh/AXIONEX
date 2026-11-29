import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDragOffset } from "../../hooks/useDragOffset.ts";
import { createPortal } from "react-dom";
import { useDismiss } from "./shared.ts";
import { cn } from "../../lib/utils.ts";
import { Star } from "lucide-react";
import { displayTicker } from "../../market/symbols.ts";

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

  return (
    <div ref={ref} className="relative flex shrink-0">
      {trigger}
      {open && (
        <div
          ref={menuRef}
          role="menu"
          style={
            pos
              ? { left: pos.left, top: pos.top, maxHeight: pos.maxHeight }
              : { left: -9999, top: 0 }
          }
          className={cn(
            // TradingView's menu: no border, 6px radius, 0 2px 4px shadow, 6px 0 padding.
            // The shell is the Settings plate (rgba(39,39,42,0.82)) — only the
            // colour and transparency, never the layout or content.
            "tv-plate tv-scroll fixed z-[60] min-w-[180px] rounded-[6px] py-[6px] text-[14px] text-foreground shadow-[0_2px_4px_rgba(0,0,0,0.2)] dark:shadow-[0_2px_4px_rgba(0,0,0,0.4)]",
            !pos && "invisible",
            className,
          )}
        >
          {children}
        </div>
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
          is the Settings plate (rgba(39,39,42,0.82)): only the colour and
          transparency, never the layout or content. */}
      <div className={cn("fixed inset-0 z-[100] flex items-center justify-center px-4", modeless && !manageFocus && "pointer-events-none")}>
        <div
          ref={ref}
          role="dialog"
          aria-modal={manageFocus || undefined}
          onKeyDown={trapTab}
          aria-label={typeof title === "string" ? title : undefined}
          className={cn("tv-plate nexus-shared-dialog flex max-h-[calc(100vh-110px)] w-full flex-col overflow-hidden rounded-[16px] text-foreground shadow-[0_2px_24px_rgba(0,0,0,0.18)]", modeless && !manageFocus && "pointer-events-auto")}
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

/** Simplified inline-SVG flag art, one per currency, drawn in a 24x24 box. */
function FlagArt({ code }: { code: string }) {
  switch (code) {
    case "EUR":
      return (
        <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
          <rect width="24" height="24" fill="#003399" />
          <g fill="#FFCC00">
            <circle cx="12" cy="4.5" r="1.1" />
            <circle cx="17.3" cy="6.7" r="1.1" />
            <circle cx="19.5" cy="12" r="1.1" />
            <circle cx="17.3" cy="17.3" r="1.1" />
            <circle cx="12" cy="19.5" r="1.1" />
            <circle cx="6.7" cy="17.3" r="1.1" />
            <circle cx="4.5" cy="12" r="1.1" />
            <circle cx="6.7" cy="6.7" r="1.1" />
          </g>
        </svg>
      );
    case "USD":
      return (
        <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <rect key={i} x="0" y={i * (24 / 7)} width="24" height={24 / 7 + 0.5} fill={i % 2 === 0 ? "#B22234" : "#FFFFFF"} />
          ))}
          <rect width="10" height="9" fill="#3C3B6E" />
          <g fill="#FFFFFF">
            <circle cx="2.5" cy="2.2" r="0.7" />
            <circle cx="5" cy="2.2" r="0.7" />
            <circle cx="7.5" cy="2.2" r="0.7" />
            <circle cx="2.5" cy="4.5" r="0.7" />
            <circle cx="5" cy="4.5" r="0.7" />
            <circle cx="7.5" cy="4.5" r="0.7" />
            <circle cx="2.5" cy="6.8" r="0.7" />
            <circle cx="5" cy="6.8" r="0.7" />
            <circle cx="7.5" cy="6.8" r="0.7" />
          </g>
        </svg>
      );
    case "GBP":
      return (
        <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
          <rect width="24" height="24" fill="#012169" />
          <path d="M0 0L24 24M24 0L0 24" stroke="#FFFFFF" strokeWidth="4" />
          <path d="M0 0L24 24M24 0L0 24" stroke="#C8102E" strokeWidth="1.6" />
          <path d="M12 0V24M0 12H24" stroke="#FFFFFF" strokeWidth="5" />
          <path d="M12 0V24M0 12H24" stroke="#C8102E" strokeWidth="2.6" />
        </svg>
      );
    case "JPY":
      return (
        <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
          <rect width="24" height="24" fill="#FFFFFF" />
          <circle cx="12" cy="12" r="5.5" fill="#BC002D" />
        </svg>
      );
    case "AUD":
      return (
        <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
          <rect width="24" height="24" fill="#00247D" />
          <path d="M0 0L11 10M11 0L0 10" stroke="#FFFFFF" strokeWidth="1.6" />
          <path d="M5.5 0V10M0 5H11" stroke="#FFFFFF" strokeWidth="2" />
          <path d="M5.5 0V10M0 5H11" stroke="#C8102E" strokeWidth="1" />
          <g fill="#FFFFFF">
            <circle cx="17" cy="6" r="1.2" />
            <circle cx="20" cy="10" r="1" />
            <circle cx="15" cy="13" r="1" />
            <circle cx="19" cy="17" r="1.2" />
            <circle cx="14" cy="19" r="0.9" />
          </g>
        </svg>
      );
    case "CAD":
      return (
        <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
          <rect width="24" height="24" fill="#FFFFFF" />
          <rect width="5" height="24" fill="#FF0000" />
          <rect x="19" width="5" height="24" fill="#FF0000" />
          <path
            d="M12 5 L13.5 8.5 L17 7.5 L15 11 L18 12.5 L13.5 13 L14.5 17 L12 15 L9.5 17 L10.5 13 L6 12.5 L9 11 L7 7.5 L10.5 8.5 Z"
            fill="#FF0000"
          />
        </svg>
      );
    case "CHF":
      return (
        <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
          <rect width="24" height="24" fill="#DA291C" />
          <rect x="10" y="5" width="4" height="14" fill="#FFFFFF" />
          <rect x="5" y="10" width="14" height="4" fill="#FFFFFF" />
        </svg>
      );
    case "NZD":
      return (
        <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
          <rect width="24" height="24" fill="#00247D" />
          <path d="M0 0L11 10M11 0L0 10" stroke="#FFFFFF" strokeWidth="1.6" />
          <path d="M5.5 0V10M0 5H11" stroke="#FFFFFF" strokeWidth="2" />
          <path d="M5.5 0V10M0 5H11" stroke="#C8102E" strokeWidth="1" />
          <g fill="#C8102E" stroke="#FFFFFF" strokeWidth="0.4">
            <circle cx="17" cy="7" r="1.1" />
            <circle cx="20" cy="11" r="1.1" />
            <circle cx="16" cy="13" r="1.1" />
            <circle cx="19" cy="17" r="1.1" />
          </g>
        </svg>
      );
    case "CNY":
      return (
        <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
          <rect width="24" height="24" fill="#DE2910" />
          <polygon points="6,3.3 6.8,5.5 9,5.5 7.2,6.9 7.9,9.1 6,7.8 4.1,9.1 4.8,6.9 3,5.5 5.2,5.5" fill="#FFDE00" />
          <g fill="#FFDE00">
            <circle cx="13" cy="5" r="0.8" />
            <circle cx="15.5" cy="7" r="0.8" />
            <circle cx="15" cy="10" r="0.8" />
            <circle cx="12" cy="11" r="0.8" />
          </g>
        </svg>
      );
    default:
      return null;
  }
}

const FLAG_CODES = new Set(["EUR", "USD", "GBP", "JPY", "AUD", "CAD", "CHF", "NZD", "CNY"]);

/** Split a symbol into a forex pair (base, quote) when both halves are known
 * fiat currencies; otherwise null (gold, crypto, stocks, indices). */
function splitPair(symbol: string): [string, string] | null {
  const raw = symbol.includes(":") ? symbol.slice(symbol.indexOf(":") + 1) : symbol;
  // Deriv forex symbols carry an "frx" prefix ("frxEURUSD"); strip it so
  // the pair resolves to its two currency flags instead of a grey disc.
  // Phase 4 issue 2: every Deriv forex row in Symbol Search showed no icon
  // because "frxAUDCAD" is 9 letters, not 6.
  const stripped = raw.replace(/^frx/i, "");
  const code = stripped.replace(/[^A-Za-z]/g, "").toUpperCase();
  if (code.length !== 6) return null;
  const base = code.slice(0, 3);
  const quote = code.slice(3);
  if (!FLAG_CODES.has(base) || !FLAG_CODES.has(quote)) return null;
  return [base, quote];
}

/**
 * TradeX's logo mechanism (hub/symbol_search.js): logos are drawn locally as
 * coloured "coins" — a circle with a letter/symbol, no outside images.
 * Phase 6 issue 1: only forex showed logos; everything else got a grey disc.
 * Forex pairs keep their overlapping flag circles; every other category now
 * gets a TradeX-style coin so no instrument shows a blank disc.
 */
const METAL_COINS: Record<string, [string, string]> = {
  XAU: ["Au", "#b8902c"],
  XAG: ["Ag", "#8c9196"],
  XPT: ["Pt", "#7d8a92"],
  XPD: ["Pd", "#8a8378"],
  XCU: ["Cu", "#b06a3b"],
  XAL: ["Al", "#86909a"],
  XNI: ["Ni", "#7f8a7a"],
  XPB: ["Pb", "#6f7480"],
  XZN: ["Zn", "#80868c"],
};

function coinHue(s: string): number {
  let h = 0;
  for (const c of s) h += c.charCodeAt(0);
  return (h * 47) % 360;
}

/** Letter-code of a symbol with provider/pair noise stripped. */
function baseCode(symbol: string): string {
  return displayTicker(symbol).replace(/[^A-Za-z]/g, "").toUpperCase();
}

interface CoinSpec {
  text: string;
  bg: string;
  square?: boolean;
}

/** Pick a TradeX-style coin for a non-forex symbol. Returns null for forex. */
function coinFor(symbol: string, category?: string): CoinSpec | null {
  if (splitPair(symbol)) return null;
  const code = baseCode(symbol);
  const cat = (category ?? "").toLowerCase();

  // Metals (commodity): Au/Ag/Pt/… with TradeX's colours. "GOLD"/"SILVER"
  // are the same instruments under their plain names.
  for (const [metal, [text, bg]] of Object.entries(METAL_COINS)) {
    if (code.startsWith(metal)) return { text, bg };
  }
  if (code === "GOLD" || code.startsWith("GOLD")) return { text: "Au", bg: "#b8902c" };
  if (code === "SILVER" || code.startsWith("SILVER")) return { text: "Ag", bg: "#8c9196" };
  // Energy: TradeX draws the word on a dark coin.
  if (/WTI|BRENT|OIL/.test(code)) return { text: "Oil", bg: "#5b5146" };
  if (/NGAS|NATGAS/.test(code) || code === "GAS") return { text: "Gas", bg: "#5b5146" };

  if (cat === "crypto" || code.startsWith("BTC") || code.startsWith("ETH")) {
    if (code.startsWith("BTC")) return { text: "₿", bg: "#d98516" };
    if (code.startsWith("ETH")) return { text: "Ξ", bg: "#5a6bb0" };
    // Crypto base is the part before the quote (USDT/USDC/BTC/ETH/USD).
    const base = code.replace(/(USDT|USDC|BTC|ETH|USD|EUR)$/, "") || code;
    return { text: base.slice(0, 1), bg: `hsl(${coinHue(base)} 55% 42%)` };
  }
  if (cat === "index") {
    return { text: code.slice(0, 2) || "•", bg: "#4b5563" };
  }
  if (cat === "fund") {
    return { text: code.slice(0, 1) || "•", bg: `hsl(${coinHue(code)} 55% 42%)`, square: true };
  }
  // Stock / commodity / anything else: first letter on a hue-based coin.
  // A letter coin is always better than a blank grey disc.
  return { text: code.slice(0, 1) || "•", bg: `hsl(${coinHue(code)} 55% 42%)` };
}

/**
 * Overlapping circular currency flags for a forex pair, as on TradingView's
 * watchlist rows (base flag in front, quote flag behind). Anything that is
 * not a known forex pair gets a TradeX-style coin (metal/crypto/index/letter)
 * — never a blank grey disc. Pass the instrument's category (from Symbol
 * Search's row `type`) so the coin matches the category; when it is not
 * known the coin is inferred from the symbol string.
 */
export function SymbolFlags({
  symbol,
  size = 18,
  category,
}: {
  symbol: string;
  size?: number;
  category?: string;
}) {
  const pair = splitPair(symbol);
  if (!pair) {
    const coin = coinFor(symbol, category);
    if (!coin) {
      return (
        <span aria-hidden="true" className="shrink-0 rounded-full bg-[#3a3f4b]" style={{ width: size, height: size }} />
      );
    }
    const fontSize = Math.max(7, Math.round(size * (coin.text.length > 2 ? 0.3 : 0.42)));
    return (
      <span
        aria-hidden="true"
        className="flex shrink-0 items-center justify-center overflow-hidden text-white"
        style={{
          width: size,
          height: size,
          borderRadius: coin.square ? Math.round(size * 0.18) : "50%",
          backgroundColor: coin.bg,
          fontSize,
          fontWeight: 700,
          lineHeight: 1,
        }}
      >
        {coin.text}
      </span>
    );
  }
  const [base, quote] = pair;
  return (
    <span aria-hidden="true" className="relative shrink-0" style={{ width: Math.round(size * 1.55), height: size }}>
      <span
        className="absolute top-0 right-0 overflow-hidden rounded-full ring-1 ring-black/40"
        style={{ width: size, height: size }}
      >
        <FlagArt code={quote} />
      </span>
      <span
        className="absolute top-0 left-0 overflow-hidden rounded-full ring-1 ring-black/40"
        style={{ width: size, height: size }}
      >
        <FlagArt code={base} />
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
