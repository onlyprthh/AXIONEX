import { createCompositeMarketData, type LiveMarketData } from "../market/composite.ts";
import { getConfiguredProviders } from "../market/config.ts";
import { createBiquoteProvider } from "../market/feeds/biquote.ts";
import { createBinanceProvider } from "../market/feeds/binance.ts";
import { createBybitProvider } from "../market/feeds/bybit.ts";
import { createCoinbaseProvider } from "../market/feeds/coinbase.ts";
import { createDerivProvider } from "../market/feeds/deriv.ts";
import { createKrakenProvider } from "../market/feeds/kraken.ts";
import { createOkxProvider } from "../market/feeds/okx.ts";
import { createTvRelayProvider } from "../market/feeds/tvRelayAdapter.ts";
import { BACKUP_PROVIDER_IDS, isBackupEnabled } from "../market/backupFailover.ts";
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
 * Backup servers (30 Nov 2026, restored 1 Dec 2026): the backup
 * providers are constructed here too, but they only serve while the
 * Backup servers switch is ON — the switch chooses the feed outright
 * (see `src/market/backupFailover.ts`): OFF → TV relay, ON → backup
 * providers. The composite gates routing, search, interest and health
 * on the active feed, so the inactive feed never opens a socket and
 * never reports Online. There is no automatic failover: if the chosen
 * feed goes down it shows as down and the user flips the switch. The
 * moment the user switches back to the relay, the backup providers
 * disconnect all at once and the relay takes over. Deriv serves forex /
 * metals / crypto; Biquote (the Deriv failover for FX/metals/crypto)
 * and the crypto venues (Binance, Bybit, Coinbase, Kraken, OKX),
 * restored on 1 Dec 2026 at Prtha's order ("other providers are
 * missing from backup"), cover the crypto rows Deriv alone leaves
 * blank. The Yahoo / TradingView bridge providers stay quarantined in
 * `src/market/legacy-providers/` and are not constructed here. Every
 * tick marks the paper engine, and every symbol the trader opens is
 * registered with it, so paper orders work on whatever is on the chart.
 * The bundled demo tick feed is not started.
 */

/**
 * A backup provider's health probe must answer "backup servers off"
 * (without touching the network) while the toggle is off. Every backup
 * provider has its own selftest (Deriv's opens the shared socket, the
 * crypto venues' fetch a candle or a ticker, Biquote's fetches a quote)
 * — each is a live network request the moment it is called, so none of
 * them can be probed while the app is running on the relay. The gate
 * below is the only thing between the health prober and those calls.
 */
function backupFactory(create: () => MarketProvider): () => MarketProvider {
  return () => {
    const p = create();
    const { selftest } = p;
    return {
      ...p,
      selftest: selftest
        ? async () => (isBackupEnabled() ? selftest.call(p) : { ok: false, msg: "backup servers off" })
        : undefined,
    };
  };
}

const FACTORIES: Record<string, () => MarketProvider> = {
  tvrelay: () => createTvRelayProvider(),
  deriv: backupFactory(() => createDerivProvider()),
  biquote: backupFactory(() => createBiquoteProvider()),
  binance: backupFactory(() => createBinanceProvider()),
  bybit: backupFactory(() => createBybitProvider()),
  coinbase: backupFactory(() => createCoinbaseProvider()),
  kraken: backupFactory(() => createKrakenProvider()),
  okx: backupFactory(() => createOkxProvider()),
};

export function createLiveMarketData(providerIds: readonly string[] = getConfiguredProviders()): LiveMarketData {
  const providers = providerIds.flatMap((id) => (FACTORIES[id] ? [FACTORIES[id]()] : []));
  // The backup providers ride along (constructed, gated): they only serve
  // while Backup servers are on and the relay is down. Demo mode has no
  // live feed at all, so nothing is added there.
  const backupProviders: string[] = [];
  if (providerIds.includes("tvrelay")) {
    for (const id of BACKUP_PROVIDER_IDS) {
      if (providerIds.includes(id)) {
        backupProviders.push(id);
        continue;
      }
      providers.push(FACTORIES[id]!());
      backupProviders.push(id);
    }
  } else {
    for (const id of BACKUP_PROVIDER_IDS) if (providerIds.includes(id)) backupProviders.push(id);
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
