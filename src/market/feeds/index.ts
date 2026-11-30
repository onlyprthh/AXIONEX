/**
 * The live feed set as browser-side TypeScript providers.
 *
 * The only live feed is the TV relay (`tvRelayAdapter.ts` — TradingView
 * data through the standalone `tv-relay-server`). Deriv (`deriv.ts`) was
 * disconnected at Prtha's order on 30 Nov 2026 (relay-only): its code
 * stays in the tree but is never assembled here. The old TradeX feed set
 * (Biquote, Bybit, Binance, Coinbase, Kraken, OKX) and the Yahoo /
 * TradingView bridge providers are quarantined in
 * `../legacy-providers/` and are not assembled here. The feed providers
 * are assembled into the app by the `FACTORIES` map in
 * `../../adapter/live.ts`, which is the single construction point.
 */
export { FEED_MANIFESTS, feedManifest, feedShort, FEED_ORDER } from "./manifest.ts";
export type { FeedManifest, FeedSymbol } from "./manifest.ts";
export { feedStatus, reportFeedStatus, FEED_STATE_LABEL } from "./status.ts";
export type { FeedState, FeedStatus } from "./status.ts";
export { resampleBars, TF_SEC } from "./bars.ts";
export {
  groupSearchResults,
  filterBySource,
  filterByCategory,
  rankGroups,
  pickIdForGroup,
  instrumentKeyOf,
} from "./instrumentSearch.ts";
export type { InstrumentGroup, InstrumentSource } from "./instrumentSearch.ts";
export { loadRecentSymbols, saveRecentSymbol, RECENT_KEY } from "./recentSymbols.ts";
export type { RecentSymbol } from "./recentSymbols.ts";
