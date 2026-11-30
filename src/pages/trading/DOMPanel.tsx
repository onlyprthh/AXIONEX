import { formatNumber } from "../../lib/utils.ts";
import { useQuery } from "@tanstack/react-query";
import { useActiveProvider } from "../../market/hooks.ts";
import { getBinanceDepth } from "../../market/orderBook.ts";

/** Top-of-book quotes are not market depth. Never invent liquidity. */
export function DOMPanel({ symbol, tick }: {
  symbol: string;
  tick?: { bid: number; ask: number };
}) {
  const provider = useActiveProvider(symbol);
  // Depth comes from Binance's own public REST snapshot, not from the
  // chart feed — it is shown for BINANCE: symbols served by the relay.
  const enabled = provider === "tvrelay" && /^BINANCE:[A-Z0-9]{2,30}$/.test(symbol);
  const depth = useQuery({
    queryKey: ["market", "depth", symbol],
    queryFn: ({ signal }) => getBinanceDepth(symbol, signal),
    enabled,
    refetchInterval: enabled ? 5000 : false,
    retry: false,
    staleTime: 4000,
  });
  const book = enabled && !depth.isError ? depth.data : undefined;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-border bg-secondary px-3 py-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Depth of Market</h3>
        <span className="text-xs font-semibold">{symbol}</span>
      </div>
      {book ? <div className="flex min-h-0 flex-1 flex-col overflow-auto p-3 text-xs">
        <p className="mb-3 text-muted-foreground">Binance spot · Exchange depth snapshot · refreshes every 5 seconds · received {new Date(book.receivedAt).toLocaleTimeString()}</p>
        <div className="grid grid-cols-3 border-b border-border py-1 font-medium"><span>Side</span><span className="text-right">Price</span><span className="text-right">Base quantity</span></div>
        {[...book.asks].reverse().map(([price,size]) => <div className="grid grid-cols-3 py-1 font-mono text-sell" key={"a"+price}><span>Ask</span><span className="text-right">{price}</span><span className="text-right">{size}</span></div>)}
        <div className="border-y border-border py-1 text-center text-muted-foreground">Best spread: {book.asks[0] && book.bids[0] ? (book.asks[0][0]-book.bids[0][0]).toPrecision(6) : "—"}</div>
        {book.bids.map(([price,size]) => <div className="grid grid-cols-3 py-1 font-mono text-buy" key={"b"+price}><span>Bid</span><span className="text-right">{price}</span><span className="text-right">{size}</span></div>)}
      </div> : <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
        <span className="text-sm font-medium">{enabled && depth.isLoading ? "Loading exchange depth…" : "Order book unavailable"}</span>
        <p className="text-xs text-muted-foreground">This feed does not expose verified market-depth sizes. No simulated liquidity is shown.</p>
        {tick && <div className="grid w-full grid-cols-2 gap-2 text-xs">
          <div>Bid quote <span className="block font-mono text-buy">{formatNumber(tick.bid, 5)}</span></div>
          <div>Ask quote <span className="block font-mono text-sell">{formatNumber(tick.ask, 5)}</span></div>
        </div>}
      </div>}
    </div>
  );
}
