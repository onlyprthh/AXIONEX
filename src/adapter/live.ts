import { createCompositeMarketData, type LiveMarketData } from "../market/composite.ts";
import { getConfiguredProviders } from "../market/config.ts";
import { createDerivProvider } from "../market/feeds/deriv.ts";
import { createTvRelayProvider } from "../market/feeds/tvRelayAdapter.ts";
import { isBackupEnabled } from "../market/backupFailover.ts";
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
 * the browser).
 *
 * Backup servers (30 Nov 2026): Deriv is constructed here too, but it
 * only serves while the Backup servers switch is ON — the switch
 * chooses the feed outright (see `src/market/backupFailover.ts`):
 * OFF → TV relay, ON → Deriv. The composite gates routing, search,
 * interest and health on the active feed, so the inactive feed never
 * opens a socket and never reports Online. There is no automatic
 * failover: if the chosen feed goes down it shows as down and the user
 * flips the switch. The moment the user switches back to the relay,
 * Deriv disconnects all at once and the relay takes over.
 * Every other provider from the old feed set is quarantined in
 * `src/market/legacy-providers/` and is not constructed here. Every tick
 * marks the paper engine, and every symbol the trader opens is
 * registered with it, so paper orders work on whatever is on the chart.
 * The bundled demo tick feed is not started.
 */

const FACTORIES: Record<string, () => MarketProvider> = {
  tvrelay: () => createTvRelayProvider(),
  deriv: () => {
    const deriv = createDerivProvider();
    // Health probe gate: with Backup servers off, Deriv reports Offline
    // without ever touching the network — honest, and no socket opens.
    // (Routing/search/interest are gated separately, in the composite.)
    const { selftest } = deriv;
    return {
      ...deriv,
      selftest: selftest
        ? async () => (isBackupEnabled() ? selftest.call(deriv) : { ok: false, msg: "backup servers off" })
        : undefined,
    };
  },
};

export function createLiveMarketData(providerIds: readonly string[] = getConfiguredProviders()): LiveMarketData {
  const providers = providerIds.flatMap((id) => (FACTORIES[id] ? [FACTORIES[id]()] : []));
  // The backup provider rides along (constructed, gated): it only serves
  // while Backup servers are on and the relay is down. Demo mode has no
  // live feed at all, so nothing is added there.
  const backupProviders: string[] = [];
  if (providerIds.includes("tvrelay") && !providerIds.includes("deriv")) {
    providers.push(FACTORIES.deriv!());
    backupProviders.push("deriv");
  } else if (providerIds.includes("deriv")) {
    backupProviders.push("deriv");
  }
  return createCompositeMarketData(providers, { hybrid: true, backupProviders });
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
