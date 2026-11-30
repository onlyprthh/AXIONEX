import { createCompositeMarketData, type LiveMarketData } from "../market/composite.ts";
import { getConfiguredProviders } from "../market/config.ts";
import { createTvRelayProvider } from "../market/feeds/tvRelayAdapter.ts";
import type { MarketProvider } from "../market/types.ts";
import * as engine from "../services/demo/engine.ts";
import { registerSymbol } from "../services/demo/instruments.ts";
import { createDemoAdapter } from "./demo.ts";
import type { OpenChartsAdapter } from "./types.ts";

/**
 * Live market data for any instrument.
 *
 * Providers come from `VITE_DATA_PROVIDERS` (default `tvrelay`) and
 * are tried in that order per symbol. `tvrelay` is the ONLY live feed:
 * TradingView data through the standalone `tv-relay-server`
 * (`@mathieuc/tradingview` on the server side, plain HTTP + WebSocket to
 * the browser). Deriv was disconnected at Prtha's order on 30 Nov 2026
 * (relay-only): its adapter (`src/market/feeds/deriv.ts`) stays in the
 * tree but is never constructed here. Every other provider from the old
 * feed set is quarantined in `src/market/legacy-providers/` and is not
 * constructed here. Every tick marks the paper engine, and every symbol
 * the trader opens is registered with it, so paper orders work on
 * whatever is on the chart. The bundled demo tick feed is not started.
 */

const FACTORIES: Record<string, () => MarketProvider> = {
  tvrelay: () => createTvRelayProvider(),
};

export function createLiveMarketData(providerIds: readonly string[] = getConfiguredProviders()): LiveMarketData {
  const providers = providerIds.flatMap((id) => (FACTORIES[id] ? [FACTORIES[id]()] : []));
  return createCompositeMarketData(providers, { hybrid: true });
}

export function createLiveAdapter(providerIds?: readonly string[]): OpenChartsAdapter {
  const marketData = createLiveMarketData(providerIds);
  const paper = createDemoAdapter();

  marketData.onResolved((symbol) => registerSymbol(symbol));
  marketData.subscribe((event) => {
    if (event.type !== "tick" || event.timestamp == null) return;
    if (event.priceBasis === "bid-ask") {
      engine.markBidAsk(event.symbol, event.bid, event.ask, event.timestamp);
    } else {
      engine.mark(event.symbol, (event.bid + event.ask) / 2, event.timestamp);
    }
  });

  return {
    name: `live:${(providerIds ?? getConfiguredProviders()).join(",")}`,
    marketData,
    trading: paper.trading,
    storage: paper.storage,
  };
}
