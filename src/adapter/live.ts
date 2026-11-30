import { createCompositeMarketData, type LiveMarketData } from "../market/composite.ts";
import { getConfiguredProviders } from "../market/config.ts";
import { createDerivProvider } from "../market/feeds/deriv.ts";
import { createTvRelayProvider } from "../market/feeds/tvRelayAdapter.ts";
import type { MarketProvider } from "../market/types.ts";
import * as engine from "../services/demo/engine.ts";
import { registerSymbol } from "../services/demo/instruments.ts";
import { createDemoAdapter } from "./demo.ts";
import type { OpenChartsAdapter } from "./types.ts";

/**
 * Live market data for any instrument.
 *
 * Providers come from `VITE_DATA_PROVIDERS` (default `tvrelay,deriv`) and
 * are tried in that order per symbol. `tvrelay` is the primary feed:
 * TradingView data through the standalone `tv-relay-server`
 * (`@mathieuc/tradingview` on the server side, plain HTTP + WebSocket to
 * the browser). Deriv stays as the FX failover — its tick history also
 * powers volume profiles. Every other provider from the old feed set is
 * quarantined in `src/market/legacy-providers/` and is not constructed
 * here. Every tick marks the paper engine, and every symbol the trader
 * opens is registered with it, so paper orders work on whatever is on the
 * chart. The bundled demo tick feed is not started.
 */

const FACTORIES: Record<string, () => MarketProvider> = {
  tvrelay: () => createTvRelayProvider(),
  deriv: () => createDerivProvider(),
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
