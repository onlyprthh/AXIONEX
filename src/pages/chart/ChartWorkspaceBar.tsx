import { ArrowLeft, ArrowRight, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { cn } from "../../lib/utils.ts";
import type { Timeframe } from "../trading/constants.ts";
import { intervalLong, intervalShort } from "./shared.ts";

const NAVIGATION = [
  { action: "panLeft", label: "Pan chart left", Icon: ArrowLeft },
  { action: "panRight", label: "Pan chart right", Icon: ArrowRight },
  { action: "zoomOut", label: "Zoom chart out", Icon: ZoomOut },
  { action: "zoomIn", label: "Zoom chart in", Icon: ZoomIn },
  { action: "reset", label: "Reset chart view", Icon: RotateCcw },
] as const;

export type ChartNavigationAction = (typeof NAVIGATION)[number]["action"];

export function ChartWorkspaceBar({
  timeframe,
  pinned,
  canNavigate,
  onTimeframe,
  onNavigate,
}: {
  timeframe: Timeframe;
  pinned: Timeframe[];
  canNavigate: boolean;
  onTimeframe: (timeframe: Timeframe) => void;
  onNavigate: (action: ChartNavigationAction) => void;
}) {
  return (
    <div className="flex min-h-9 shrink-0 items-center justify-between gap-2 border-b border-border px-2">
      <div role="group" aria-label="Pinned intervals" className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto">
        {pinned.map((interval) => (
          <button
            key={interval}
            type="button"
            aria-label={intervalLong(interval)}
            aria-pressed={timeframe === interval}
            onClick={() => onTimeframe(interval)}
            className={cn(
              "min-w-8 shrink-0 rounded-md px-2 py-1 text-xs tabular-nums",
              timeframe === interval ? "bg-tv-active text-tv-active-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
            )}
          >
            {intervalShort(interval)}
          </button>
        ))}
      </div>
      <div role="group" aria-label="Chart navigation" className="flex shrink-0 items-center gap-0.5">
        {NAVIGATION.map(({ action, label, Icon }) => (
          <button
            key={action}
            type="button"
            aria-label={label}
            title={label}
            disabled={!canNavigate}
            onClick={() => onNavigate(action)}
            className="grid h-7 w-7 place-items-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40"
          >
            <Icon aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
          </button>
        ))}
      </div>
    </div>
  );
}
