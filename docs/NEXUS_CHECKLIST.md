# Project Nexus implementation checklist

## Baseline and release

- [x] Confirm the remote main branch and reproduce the CI payload failure at `ea767204`.
- [x] Move the drawing icon picker and paper order dialogs out of startup. Keep the 1,250 KB raw and 380 KB gzip limits. The standard build moved from 1,261.0 KB raw and 373.4 KB gzip to 1,227.5 KB raw and 362.8 KB gzip.
- [x] Identify the skipped test. The Binance conformance suite remains opt-in because it depends on external market access. An opt-in run timed out on four history checks and the streaming check in this environment.
- [x] Complete typecheck, zero-warning lint, unit tests, standard and cloud payload checks, library declarations, and package shape in GitHub Actions for `a5ca4ed` (run 45874736110).
- [x] Link the Vite project `nexus-trading-workstation` to `onlyprthh/TradingView`, branch `main`. Configure public Supabase client values and keep automatic production deployment on hold.
- [ ] Verify a protected Vercel preview from its actual origin before establishing a production entry point. The first built preview served the root page but returned 404 on the chart deep link.
- [ ] Verify history, live ticks, symbol switches, CORS, disconnection and recovery on EURUSD, GBPUSD, USDJPY and XAUUSD from the deployed origin.
- [ ] Check the app against target hardware and run a 72-hour soak test.

## Market data and analytics

- [x] Guard venue-pinned metadata, statistics, precision and timeframe capabilities against results from other venues. Gate order submission on freshness for the selected instrument.
- [x] Probe both Deriv transports directly. The newer public socket returned history and live quotes for EURUSD, GBPUSD and USDJPY. XAUUSD reported a closed session and returned history with an explicit past end. The legacy socket failed to open from the test network.
- [ ] Reverify MD-01 through MD-15 against each provider. Include cross-venue pinning, timeouts, aborts, ordering, duplicate trades, reconnect recovery, history gaps, price basis, and active instrument freshness.
- [ ] Complete source-specific calendars, metadata invalidation, order-book sequencing, and real diagnostics for request, cache, subscription, and rendering activity.
- [ ] Reverify ADV-01 through ADV-12, including authentic volume, VWAP session boundaries, replay cutoffs, custom intervals, precision invalidation, and drawing ownership.
- [ ] Add analytics with reference tests, including volatility, correlation, risk and conversion. Enable venue-specific order-flow tools only where the feed supplies the required data.
- [x] Use genuine bid/ask market, limit, and stop execution where provided. Identify last-price and indicative simulations in the ticket. Regression tests cover spread, pending execution and atomic order modifications.
- [ ] Verify paper fills, contract and margin rules, account-currency conversion, stale quotes, commissions, slippage and deterministic replay.

## Workspace and persistence

- [x] Inspect the live RLS policies and the `ensure_rls` event trigger. Revoke direct API-role execution of its SECURITY DEFINER function. Verify the trigger with a rolled-back table creation and rerun Supabase security advisors.
- [x] Implement persistent one-owner magic-link authorization and enforce the Supabase owner claim alongside per-user RLS. Verify read/write isolation with transaction-scoped role probes and run security advisors.
- [ ] Provision the live Supabase owner account, disable project-level public signups, and verify the hosted callback and refresh on an authorized browser. Leave the deployment gate in place until this passes.
- [ ] Extend account-scoped persistence across workstation settings, watchlists, indicators, layouts, alerts, journal, paper records and replay. Verify on two authorized devices.
- [x] Batch debounced drawing edits in one database statement and serialize local outbox writes and replay across tabs that support Web Locks.
- [ ] Complete mutation ordering, revision checks, tombstones, multi-tab coordination, offline recovery, sync status, and backup/export.
- [ ] Build independently configurable panes with active-pane actions, pane-owned drawings, synchronization controls, and restoration.
- [ ] Audit drawing geometry, editing, snapping, keyboard shortcuts, favorites, undo and redo.
- [ ] Test the interface in Chromium and complete long-session rendering and memory benchmarks.

## Infrastructure and dependencies

- [ ] Verify owner-only production access and publish the tested deployment on the free Vercel project linked to main.
- [x] Update Vite, Vitest, Zod and affected transitive dependencies. Verify zero audit findings with the updated lockfile.
- [ ] Review browser security headers, request limits, cleanup, and all cloud calls that could depend on Vite middleware.
- [ ] Review reference projects and their licenses. Benchmark candidate changes before adopting code or dependencies.


## Reference source review

- Lightweight Charts (Apache-2.0) maintains logical and time-visible ranges separately in `src/model/time-scale.ts`. Keep the existing engine and attribution while chart panes are benchmarked.
- KLineChart (Apache-2.0) exposes a data loader in `src/Store.ts`. This is a reference for separating chart rendering from paged data requests.
- Cryptofeed's Binance adapter tracks source sequence numbers and normalizes exchange timestamps in `cryptofeed/exchanges/binance.py`. Review its license before using code. No logic from it was imported.
- The repository's existing OpenCharts and TradeX attribution lives in `NOTICE` and `src/market/feeds/NOTICE.md`. TradeX source adaptations are subject to AGPL-3.0-only.
