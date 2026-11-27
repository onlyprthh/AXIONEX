import { Info } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { parseIntervalInput } from "../../market/intervalInput.ts";
import type { Timeframe } from "../trading/constants.ts";
import { useDismiss } from "./shared.ts";

/**
 * "Change interval", TradingView's way: one text box, the resolved interval
 * live underneath it. Type minutes (45), or 2h, 1D, 2w, 1M — in this box
 * `m` means months, never minutes, and a plain number is minutes, so 60
 * becomes 1 hour and 120 becomes 2 hours. Enter switches the chart at
 * once, Escape closes. An interval no provider can build gets the honest
 * message instead of a blank chart — it is never faked.
 */
export function CustomIntervalDialog({
  open,
  initialValue = "",
  symbol,
  canServe,
  onClose,
  onAdd,
}: {
  open: boolean;
  /** Prefilled text (typing while the interval menu is open starts here). */
  initialValue?: string;
  /** Shown in the not-available message. */
  symbol?: string;
  /** Whether the data layer can build an interval; omitted means it can. */
  canServe?: (tf: Timeframe) => boolean;
  onClose: () => void;
  onAdd: (tf: Timeframe) => void;
}) {
  if (!open) return null;
  return <DialogBody initialValue={initialValue} symbol={symbol} canServe={canServe} onClose={onClose} onAdd={onAdd} />;
}

function DialogBody({
  initialValue,
  symbol,
  canServe,
  onClose,
  onAdd,
}: {
  initialValue: string;
  symbol?: string;
  canServe?: (tf: Timeframe) => boolean;
  onClose: () => void;
  onAdd: (tf: Timeframe) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const ref = useDismiss<HTMLDivElement>(true, onClose);
  const parsed = parseIntervalInput(value);
  const servable = parsed ? (canServe?.(parsed.tf) ?? true) : true;
  const submit = () => {
    if (parsed && servable) onAdd(parsed.tf);
  };

  // Portalled to document.body (same `.opencharts` pattern as the Settings
  // dialog): `fixed inset-0` must be viewport-relative, not relative to a
  // transformed ancestor — otherwise the dialog can land off-centre instead
  // of in the middle of the screen. Centred, like Settings; the shell is
  // the Settings plate (rgba(39,39,42,0.82)) — only the colour and
  // transparency, never the layout or content.
  return createPortal(
    <div className="opencharts">
      <div className="fixed inset-0 z-[100] flex items-center justify-center px-4">
        <div
          ref={ref}
          role="dialog"
          aria-label="Change interval"
          data-name="change-interval-dialog"
          className="tv-plate w-[300px] max-w-[calc(100vw-32px)] rounded-[12px] text-foreground shadow-[0_2px_24px_rgba(0,0,0,0.18)]"
        >
          <form
            className="flex flex-col items-center px-5 pb-5 pt-5"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <h2 className="flex items-center gap-2 text-[17px] font-semibold">
              Change interval
              <span title="Type the interval number for minute charts (i.e. 5 if it's going to be a five minute chart). Or number of days, weeks, months, years if it's going to be a daily, weekly, monthly or yearly chart." className="flex">
                <Info aria-hidden="true" className="h-[16px] w-[16px] text-muted-foreground" />
              </span>
            </h2>
            <input
              autoFocus
              aria-label="Change interval"
              value={value}
              maxLength={6}
              spellCheck={false}
              onChange={(e) => setValue(e.target.value)}
              className="mt-4 h-[44px] w-[240px] max-w-full rounded-[8px] border border-border bg-transparent px-3 text-center text-[17px] outline-none focus:border-[#2962ff]"
            />
            <p
              aria-live="polite"
              className={
                value.trim() === ""
                  ? "mt-3 min-h-[18px] text-center text-[13px] text-muted-foreground"
                  : parsed && servable
                    ? "mt-3 min-h-[18px] text-center text-[13px] text-muted-foreground"
                    : "mt-3 min-h-[18px] text-center text-[13px] text-[#f23645]"
              }
            >
              {value.trim() === ""
                ? ""
                : parsed
                  ? servable
                    ? parsed.label
                    : `${parsed.label} isn't available for ${symbol ?? "this symbol"}`
                  : "Not an interval — try 45, 2h, 1D, 2w or 1M"}
            </p>
          </form>
        </div>
      </div>
    </div>,
    document.body,
  );
}
