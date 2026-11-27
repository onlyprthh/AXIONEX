import { memo } from "react";
import { Clock } from "lucide-react";
import { useMarketClosure } from "../../hooks/useMarketClosure.ts";

export const MarketClosedBanner = memo(function MarketClosedBanner({ symbol, provider, category, timestamp }: {
  symbol: string; provider: string | null; category?: string; timestamp?: number;
}) {
  const { closure, online } = useMarketClosure(symbol, provider, category, timestamp);
  if (!closure || !online) return null;
  return (
    <div role="status" className="flex items-center justify-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
      <Clock className="h-3 w-3 shrink-0" />
      <span>Market closed · {closure}</span>
    </div>
  );
});
