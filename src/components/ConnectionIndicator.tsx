/* eslint-disable react-refresh/only-export-components */
import { useSyncExternalStore } from "react";
import { wsClient, type ConnectionState } from "@/services/ws";
import { cn } from "@/lib/utils";
import { WifiOff } from "lucide-react";

// ── React Hook ──────────────────────────────────────────
function subscribeToWsState(callback: () => void) {
  return wsClient.onStateChange(() => callback());
}

function getWsSnapshot() {
  return wsClient.state;
}

export function useConnectionState(): ConnectionState {
  return useSyncExternalStore(subscribeToWsState, getWsSnapshot);
}

/**
 * True only when the feed is fully connected and streaming data.
 *
 * This reads the adapter bridge's state, which the composite drives from
 * the real feed status (the `feedStatus` hub) plus live ticks — so it is
 * the same "connected" the FeedStatusStrip shows, not a separate source
 * of truth. Used by the trading UI to gate orders when the feed is down.
 */
export function useIsFeedConnected(): boolean {
  const state = useConnectionState();
  return state === "connected";
}

// ── Disconnected Trading Banner (inline for order panel / bottom panel) ──
export function DisconnectedTradingBanner({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "bg-destructive/10 border border-destructive/30 rounded px-3 py-2 text-center",
        className,
      )}
    >
      <div className="flex items-center justify-center gap-1.5 text-destructive text-xs font-semibold">
        <WifiOff className="h-3.5 w-3.5" />
        Data Feed Disconnected
      </div>
      <p className="text-[10px] text-muted-foreground mt-0.5">
        Trading is disabled until the connection is restored
      </p>
    </div>
  );
}
