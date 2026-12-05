import { AlarmClockPlus, ChevronDown, ChevronUp, RotateCcw, Settings, SquarePlus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

// ── Chart context menu (TradingView-style right-click menu) ──────────────────
// Rendered by ChartPanel at the cursor position when the user right-clicks
// empty chart space (right-clicks on a drawing open the drawing menu instead).

export interface ChartContextMenuProps {
  x: number;
  y: number;
  /** Price under the cursor (null when the click landed off the price scale). */
  price: number | null;
  pipDigits: number;
  symbol: string;
  tick?: { bid: number; ask: number };
  drawingsCount: number;
  lockedDrawingsCount?: number;
  indicatorsCount: number;
  /** Whether the drawing clipboard holds a copy (Paste is disabled without one). */
  canPaste?: boolean;
  /** Paste the drawing clipboard (same action as Ctrl+V). */
  onPaste?: () => void;
  onClose: () => void;
  /** Reset the chart view (also Alt + R). */
  onResetView?: () => void;
  onCopyPrice: (price: number) => void;
  onAddAlert?: (price: number) => void;
  onQuickOrder?: (side: "BUY" | "SELL", type: "LIMIT" | "STOP", price: number) => void;
  onRemoveAllDrawings?: (includeLocked?: boolean) => void;
  onClearIndicators?: () => void;
  onOpenSettings: () => void;
}

function MenuItem({
  icon,
  label,
  hint,
  disabled = false,
  onClick,
}: {
  icon?: ReactNode;
  label: string;
  hint?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex min-h-8 h-auto w-full items-center py-1.5 pl-2 pr-[10px] text-left text-[14px] text-foreground enabled:hover:bg-secondary disabled:cursor-default disabled:opacity-40"
    >
      <span className="mr-[6px] flex w-[28px] shrink-0 items-center justify-center">{icon}</span>
      <span className="min-w-0 flex-1 whitespace-normal break-words leading-snug line-clamp-2">{label}</span>
      {hint && <span className="ml-[58px] mr-[5px] shrink-0 text-[12px] text-muted-foreground">{hint}</span>}
    </button>
  );
}

function Separator() {
  return <div className="my-[6px] border-t border-border" />;
}

/** A resting order below the ask buys cheaper (limit); above it is a breakout stop. */
function buyOrderType(price: number, ask: number): "LIMIT" | "STOP" {
  return price <= ask ? "LIMIT" : "STOP";
}

/** A resting order above the bid sells dearer (limit); below it is a breakdown stop. */
function sellOrderType(price: number, bid: number): "LIMIT" | "STOP" {
  return price >= bid ? "LIMIT" : "STOP";
}

function TradeSection({
  price,
  pipDigits,
  symbol,
  tick,
  onQuickOrder,
  onAddAlert,
  onClose,
}: Pick<
  ChartContextMenuProps,
  "pipDigits" | "symbol" | "tick" | "onQuickOrder" | "onAddAlert" | "onClose"
> & { price: number }) {
  const p = price.toFixed(pipDigits);
  const ticker = symbol.slice(symbol.indexOf(":") + 1);
  const ico = "h-[18px] w-[18px]";
  return (
    <>
      {onAddAlert && (
        <MenuItem
          icon={<AlarmClockPlus className={ico} strokeWidth={1.25} />}
          label={`Add alert on ${ticker} at ${p}…`}
          hint="Alt + A"
          onClick={() => {
            onAddAlert(price);
            onClose();
          }}
        />
      )}
      {onQuickOrder && tick && (
        <>
          <MenuItem
            icon={<ChevronUp className={ico} strokeWidth={1.5} />}
            label={`Buy 1 ${ticker} @ ${p} ${buyOrderType(price, tick.ask).toLowerCase()}`}
            hint="Alt + Shift + B"
            onClick={() => {
              onQuickOrder("BUY", buyOrderType(price, tick.ask), price);
              onClose();
            }}
          />
          <MenuItem
            icon={<ChevronDown className={ico} strokeWidth={1.5} />}
            label={`Sell 1 ${ticker} @ ${p} ${sellOrderType(price, tick.bid).toLowerCase()}`}
            onClick={() => {
              onQuickOrder("SELL", sellOrderType(price, tick.bid), price);
              onClose();
            }}
          />
          <MenuItem
            icon={<SquarePlus className={ico} strokeWidth={1.25} />}
            label={`Add order on ${ticker} at ${p}…`}
            hint="Shift + T"
            onClick={() => {
              onQuickOrder("BUY", buyOrderType(price, tick.ask), price);
              onClose();
            }}
          />
        </>
      )}
    </>
  );
}

export function ChartContextMenu(props: ChartContextMenuProps) {
  const {
    x,
    y,
    price,
    pipDigits,
    drawingsCount,
    lockedDrawingsCount = 0,
    indicatorsCount,
    canPaste = true,
    onClose,
    onResetView,
    onCopyPrice,
    onRemoveAllDrawings,
    onClearIndicators,
    onOpenSettings,
  } = props;

  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [includeLocked, setIncludeLocked] = useState(false);
  const removable = includeLocked ? drawingsCount : Math.max(0, drawingsCount - lockedDrawingsCount);
  const plural = (n:number, noun:string) => `${n} ${noun}${n===1 ? "" : "s"}`;
  // Zero-count remove rows are noise, not actions: hide them instead of
  // showing a disabled "Remove 0 drawings". The combined row only makes
  // sense when both kinds exist. The locked checkbox stays visible while
  // there are locked drawings even when nothing is removable yet —
  // checking it makes the drawings row appear.
  const showDrawingsRow = !!onRemoveAllDrawings && removable > 0;
  const showIndicatorsRow = !!onClearIndicators && indicatorsCount > 0;
  const showBothRow = showDrawingsRow && showIndicatorsRow;
  const showRemoveSection = showDrawingsRow || showIndicatorsRow || (!!onRemoveAllDrawings && lockedDrawingsCount > 0);

  // Clamp into the viewport once the real menu size is known — and keep it
  // clamped: the width can grow after mount (webfont arrival, wrapped
  // labels settling), which would otherwise push the right edge flush with
  // — or past — the viewport edge on narrow screens.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const clamp = () => {
      const rect = el.getBoundingClientRect();
      setPos((prev) => ({
        x: Math.max(8, Math.min(prev.x, window.innerWidth - rect.width - 8)),
        y: Math.max(8, Math.min(prev.y, window.innerHeight - rect.height - 8)),
      }));
    };
    // Start from the click point on every open, then clamp.
    setPos({ x, y });
    clamp();
    // jsdom has no ResizeObserver; the one-shot clamp above still runs.
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(clamp);
    ro.observe(el);
    return () => ro.disconnect();
  }, [x, y, lockedDrawingsCount]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      {/* click-away backdrop (also swallows the next right-click) */}
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={menuRef}
        style={{ left: pos.x, top: pos.y }}
        role="menu" aria-label="Chart actions"
        className="tv-scroll nexus-chart-context-menu fixed z-50 min-w-[312px] max-w-[min(420px,calc(100vw-16px))] max-h-[calc(100vh-16px)] overflow-y-auto rounded-[6px] py-[6px] shadow-[var(--shadow-subtle)]"
      >
        {onResetView && (
          <MenuItem
            icon={<RotateCcw className="h-[18px] w-[18px]" strokeWidth={1.25} />}
            label="Reset chart view"
            hint="Alt + R"
            onClick={() => {
              onResetView();
              onClose();
            }}
          />
        )}
        {price != null && (
          <MenuItem
            label={`Copy price ${price.toFixed(pipDigits)}`}
            onClick={() => {
              onCopyPrice(price);
              onClose();
            }}
          />
        )}
        <MenuItem
          label="Paste"
          hint="Ctrl + V"
          disabled={!canPaste}
          onClick={() => {
            // Prefer the direct paste: a synthetic Ctrl+V dispatched while
            // this menu is still mounted is swallowed by the drawing
            // layer's guard (it ignores shortcuts while any menu is open).
            // The synthetic event stays only as a fallback for standalone
            // renders that do not pass onPaste.
            if (props.onPaste) props.onPaste();
            else window.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true }));
            onClose();
          }}
        />
        {price != null && (props.onAddAlert || (props.onQuickOrder && props.tick)) && (
          <>
            <Separator />
            <TradeSection {...props} price={price} />
          </>
        )}
        {showRemoveSection && <>
          <Separator />
          {lockedDrawingsCount > 0 && onRemoveAllDrawings && <label className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={includeLocked} onChange={e=>setIncludeLocked(e.target.checked)} />
            Include locked drawings
          </label>}
          {showDrawingsRow && <MenuItem label={`Remove ${plural(removable,"drawing")}`}
            onClick={()=>{onRemoveAllDrawings?.(includeLocked);onClose();}} />}
          {showIndicatorsRow && <MenuItem label={`Remove ${plural(indicatorsCount,"indicator")}`}
            onClick={()=>{onClearIndicators?.();onClose();}} />}
          {showBothRow && <MenuItem label={`Remove ${plural(removable,"drawing")} & ${plural(indicatorsCount,"indicator")}`}
            onClick={()=>{if(removable)onRemoveAllDrawings?.(includeLocked);if(indicatorsCount)onClearIndicators?.();onClose();}} />}
        </>}
        <Separator />
        <MenuItem
          icon={<Settings className="h-[18px] w-[18px]" strokeWidth={1.25} />}
          label="Settings…"
          onClick={() => {
            onOpenSettings();
            onClose();
          }}
        />
      </div>
    </>
  );
}
