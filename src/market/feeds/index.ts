/**
 * The TradeX feed set as browser-side TypeScript providers.
 *
 * Architecture decision (recorded for Prtha, 26 Nov 2026): TradeX's hub is a
 * LOCAL server (binds 127.0.0.1), so running it would break the cloud deploy
 * and contradicts the standing cloud-only rule — option (a) is excluded.
 * This is options (b)+(c): the feed logic is ported into our stack as
 * browser-side providers, keeping the cloud deploy, with Deriv kept as the
 * primary feed and Bybit / Binance / Coinbase / Kraken / OKX added alongside
 * it with broker-switch behaviour (the instrument stays, the source changes
 * — the composite's active-provider tracking does that). MT5 is skipped
 * (same cloud-only rule). No Python hub is wired in as the app's backend.
 *
 * The feed providers live here (one module each) plus Binance in
 * `../providers/binance.ts`; Biquote is the Deriv failover, not a TradeX
 * feed. They are assembled into the app by the
 * `FACTORIES` map in `../../adapter/live.ts`, which is the single
 * construction point (it also applies the `VITE_DATA_PROVIDERS` order and
 * adds the Yahoo / TradingView fallbacks). There is no second assembly
 * here — `createFeedProviders` was removed in Phase 3 as dead code.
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
