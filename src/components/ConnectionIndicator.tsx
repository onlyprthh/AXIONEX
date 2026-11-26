/* eslint-disable react-refresh/only-export-components */
import { useCallback, useSyncExternalStore } from "react";
import { getAdapter, hasAdapter } from "../adapter/registry.ts";
import type { LiveMarketData } from "../market/composite.ts";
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
function activeMarket() {
  return hasAdapter() ? getAdapter().marketData as Partial<LiveMarketData> : undefined;
}

export function useIsFeedConnected(symbol?: string): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const unsubscribe = subscribeToWsState(onChange);
    if (!symbol || !activeMarket()?.hasFreshQuote) return unsubscribe;
    const timer = setInterval(onChange, 1000);
    return () => {
      clearInterval(timer);
      unsubscribe();
    };
  }, [symbol]);

  const read = useCallback(() => {
    if (getWsSnapshot() !== "connected") return false;
    return !symbol || (activeMarket()?.hasFreshQuote?.(symbol) ?? true);
  }, [symbol]);

  return useSyncExternalStore(subscribe, read, read);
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
