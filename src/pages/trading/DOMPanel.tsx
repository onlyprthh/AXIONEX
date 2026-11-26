import { formatNumber } from "../../lib/utils.ts";

/** Top-of-book quotes are not market depth. Never invent liquidity. */
export function DOMPanel({ symbol, tick }: {
  symbol: string;
  tick?: { bid: number; ask: number };
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-border bg-secondary px-3 py-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Depth of Market</h3>
        <span className="text-xs font-semibold">{symbol}</span>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
        <span className="text-sm font-medium">Order book unavailable</span>
        <p className="text-xs text-muted-foreground">This feed does not expose verified market-depth sizes. No simulated liquidity is shown.</p>
        {tick && <div className="grid w-full grid-cols-2 gap-2 text-xs">
          <div>Bid quote <span className="block font-mono text-buy">{formatNumber(tick.bid, 5)}</span></div>
          <div>Ask quote <span className="block font-mono text-sell">{formatNumber(tick.ask, 5)}</span></div>
        </div>}
      </div>
    </div>
  );
}
