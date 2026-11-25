import { ArrowUpRight, ChevronRight, MoveDiagonal, Send, Square, TrendingDown } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useDismiss } from "./shared.ts";
import { cn } from "../../lib/utils.ts";

/**
 * TradingView's floating "Create alert" panel, opened from the top toolbar's
 * Alert button. Panel UI only: it creates no alert, saves nothing, and draws
 * no alert line — the rows and the textbox are inert by design.
 */
export function CreateAlertPanel({ open, onClose, symbol }: { open: boolean; onClose: () => void; symbol: string }) {
  const ref = useDismiss<HTMLDivElement>(open, onClose);
  const [query, setQuery] = useState("");
  if (!open) return null;
  const rows = [
    { label: "Alert on Trendline", icon: MoveDiagonal },
    { label: "Alert on Rectangle", icon: Square },
    { label: "Alert on Short position", icon: TrendingDown },
  ];
  return createPortal(
    // The app scopes every Tailwind utility under `.opencharts` (Tailwind
    // `important: ".opencharts"`), so a portal straight to document.body would
    // lose all utilities — same wrapper as the Settings dialog's popups.
    <div className="opencharts">
      <div
        ref={ref}
        role="dialog"
        aria-label="Create alert"
        className="fixed left-1/2 top-[52px] z-[70] w-[360px] -translate-x-1/2 rounded-[8px] bg-popover text-[14px] text-foreground shadow-[0_4px_16px_rgba(0,0,0,0.4)]"
      >
      <div className="flex items-center gap-2 px-4 pb-1 pt-3">
        <span className="font-semibold">AI alerts</span>
        <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          BETA
        </span>
      </div>
      <button
        type="button"
        className="flex w-full items-center justify-between px-4 py-2 text-left hover:bg-secondary"
      >
        <span>Create manually</span>
        <ChevronRight className="h-4 w-4 text-muted-foreground" />
      </button>
      <div className="my-1 h-px bg-border" />
      {rows.map((r) => (
        <button
          key={r.label}
          type="button"
          className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-secondary"
        >
          <r.icon className="h-[18px] w-[18px] text-muted-foreground" strokeWidth={1.25} />
          {r.label}
        </button>
      ))}
      <div className="my-1 h-px bg-border" />
      <div className="flex items-center gap-2 px-3 py-3">
        <ArrowUpRight className="h-[18px] w-[18px] shrink-0 text-muted-foreground" strokeWidth={1.25} />
        <input
          aria-label="Alert me when"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Alert me when ${symbol.split(":").pop() ?? symbol}…`}
          className={cn(
            "h-9 min-w-0 flex-1 rounded border border-border bg-background px-3 text-[14px] outline-none",
            "placeholder:text-muted-foreground focus:border-foreground",
          )}
        />
        <button
          type="button"
          title="Send"
          aria-label="Send alert"
          disabled
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded hover:bg-secondary disabled:cursor-default disabled:opacity-40"
        >
          <Send className="h-[18px] w-[18px]" strokeWidth={1.25} />
        </button>
      </div>
      </div>
    </div>,
    document.body,
  );
}
