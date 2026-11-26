export interface DepthSnapshot {
  bids: [number,number][];
  asks: [number,number][];
  receivedAt: number;
  updateId: number;
}
/** Public exchange snapshots, never inferred from trades or bid/ask alone. */
export function parseDepth(value: unknown, receivedAt = Date.now()): DepthSnapshot {
  if (!value || typeof value !== "object") throw new Error("Invalid exchange depth");
  const data = value as { bids?: unknown; asks?: unknown; lastUpdateId?: unknown };
  const levels = (raw: unknown, ascending: boolean): [number,number][] => {
    if (!Array.isArray(raw)) throw new Error("Missing depth levels");
    const rows: [number,number][] = raw.map((row) => {
      if (!Array.isArray(row) || row.length < 2) throw new Error("Invalid depth level");
      const price = Number(row[0]), size = Number(row[1]);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(size) || size <= 0) throw new Error("Invalid price or size");
      return [price,size];
    });
    return rows.sort((a,b) => ascending ? a[0]-b[0] : b[0]-a[0]).slice(0,20);
  };
  const bids = levels(data.bids,false), asks = levels(data.asks,true), updateId = Number(data.lastUpdateId);
  if (!Number.isSafeInteger(updateId) || updateId < 0 || !bids.length || !asks.length || bids[0]![0] >= asks[0]![0]) throw new Error("Invalid or crossed exchange depth");
  return { bids, asks, receivedAt, updateId };
}
export async function getBinanceDepth(symbol: string, signal?: AbortSignal): Promise<DepthSnapshot> {
  const pair = /^BINANCE:([A-Z0-9]{2,30})$/.exec(symbol)?.[1];
  if (!pair) throw new Error("Binance spot symbol required");
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort",abort,{once:true});
  const timer = setTimeout(abort,8000);
  try {
    const response = await fetch("https://data-api.binance.vision/api/v3/depth?" + new URLSearchParams({symbol:pair,limit:"20"}), {signal:controller.signal});
    if (!response.ok) throw new Error("Depth unavailable: HTTP " + response.status);
    return parseDepth(await response.json());
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort",abort);
  }
}
