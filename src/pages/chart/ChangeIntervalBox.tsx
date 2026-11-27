import { useEffect, useState } from "react";
import { getAdapter, hasAdapter } from "../../adapter/registry.ts";
import { CustomIntervalDialog } from "./CustomIntervalDialog.tsx";
import { useCustomIntervals } from "./shared.ts";
import { TIMEFRAMES, type Timeframe } from "../trading/constants.ts";
import { CHANGE_INTERVAL_EVENT, FOCUS_CHART_EVENT } from "../trading/ChartPanel.tsx";

/**
 * The keyboard "Change interval" dialog (TradingView: type a number with the
 * chart focused and the box opens prefilled). TradingPage dispatches
 * CHANGE_INTERVAL_EVENT on a bare digit; this box listens for it.
 *
 * It lives outside TopToolbar on purpose — the toolbar is the owner's design
 * surface, this is keyboard behaviour. The dialog itself is the shared
 * CustomIntervalDialog, also used by the toolbar's interval menu; a custom
 * interval confirmed here joins the same custom-intervals list.
 */
export function ChangeIntervalBox({
  symbol,
  onTimeframe,
}: {
  symbol: string;
  onTimeframe: (tf: Timeframe) => void;
}) {
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState("");
  const [customIntervals, setCustomIntervals] = useCustomIntervals();

  useEffect(() => {
    const onChangeInterval = (e: Event) => {
      const initialValue = (e as CustomEvent<{ initialValue?: string }>).detail?.initialValue ?? "";
      setInitial(initialValue);
      setOpen(true);
    };
    window.addEventListener(CHANGE_INTERVAL_EVENT, onChangeInterval);
    return () => window.removeEventListener(CHANGE_INTERVAL_EVENT, onChangeInterval);
  }, []);

  // Whether the data layer can build an interval for this symbol (natively,
  // or by merging finer bars); without the live composite, assume it can.
  const canServe = hasAdapter() ? getAdapter().marketData.canServeTimeframe : undefined;
  const canServeInterval = canServe ? (tf: Timeframe) => canServe(symbol, tf) : undefined;

  return (
    <CustomIntervalDialog
      open={open}
      initialValue={initial}
      symbol={symbol}
      canServe={canServeInterval}
      onClose={() => {
        setOpen(false);
        setInitial("");
      }}
      onAdd={(tf) => {
        setOpen(false);
        setInitial("");
        if (!TIMEFRAMES.includes(tf as (typeof TIMEFRAMES)[number]) && !customIntervals.includes(tf)) {
          setCustomIntervals([...customIntervals, tf]);
        }
        onTimeframe(tf);
        // Hand keyboard focus back to the chart so the next keystroke
        // (another interval, a shortcut) works without clicking first.
        window.dispatchEvent(new Event(FOCUS_CHART_EVENT));
      }}
    />
  );
}
