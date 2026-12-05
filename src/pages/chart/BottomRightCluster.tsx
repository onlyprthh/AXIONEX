import { useEffect, useState } from "react";
import { Wifi } from "lucide-react";
import { useFeedLatency } from "../../hooks/useFeedLatency.ts";
import { useUtcClock } from "./ChartControlsBar.tsx";

/**
 * The bottom-right corner pill — the ONLY thing that stays at the bottom
 * after the full-width status bar was removed (owner order, 6 Dec 2026).
 * A small floating cluster pinned to the chart area's bottom-right,
 * clear of the price scale: the live UTC clock and the live feed
 * round-trip with a wifi icon beside it ("UTC 21:04:28 · [wifi] 48ms").
 *
 * - The clock ticks every second (useUtcClock, real UTC).
 * - The ms is the serving feed's real round-trip from the health
 *   runner's probes (useFeedLatency) — never fabricated or random.
 *   "—" until the first probe lands.
 * - pointer-events-none: it floats over the chart and must never block
 *   a click, a drag, or the crosshair beneath it.
 */
export function BottomRightCluster({ provider }: { provider: string | null }) {
  const clock = useUtcClock();
  const latency = useFeedLatency(provider);
  // The ticking "now" for the latency age — state, not Date.now() in
  // render (the purity rule forbids impure calls there).
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const latencyAgo = latency.at != null ? Math.max(0, Math.floor((nowMs - latency.at) / 1000)) : null;
  return (
    <div
      data-testid="corner-clock-latency"
      aria-label="UTC clock and feed latency"
      className="pointer-events-none absolute bottom-2 right-[92px] z-20 flex items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1 text-[12px] tabular-nums text-[var(--text-muted)] shadow-[var(--shadow-popover)]"
    >
      <span className="font-semibold text-[var(--text-primary)]">{clock}</span>
      <span
        className="flex items-center gap-1"
        title={
          latency.ms == null
            ? "Feed round-trip — awaiting the first health check"
            : latency.ok === false
              ? `Last feed health check failed${latencyAgo != null ? ` (${latencyAgo}s ago)` : ""}`
              : `Feed round-trip ${latency.ms} ms · last health check${latencyAgo != null ? ` ${latencyAgo}s ago` : ""}`
        }
      >
        <Wifi size={13} aria-hidden />
        {latency.ms != null ? `${latency.ms} ms` : "—"}
      </span>
    </div>
  );
}
