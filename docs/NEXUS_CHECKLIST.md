# Project Nexus implementation checklist

## Baseline and release

- [x] Confirm the remote main branch and reproduce the CI payload failure at `ea767204`.
- [x] Move the drawing icon picker and paper order dialogs out of startup. Keep the 1,250 KB raw and 380 KB gzip limits. The standard build moved from 1,261.0 KB raw and 373.4 KB gzip to 1,227.5 KB raw and 362.8 KB gzip.
- [x] Identify the skipped test. The Binance conformance suite remains opt-in because it depends on external market access. An opt-in run timed out on four history checks and the streaming check in this environment.
- [ ] Verify a Vercel deployment from its actual origin before making it the production entry point.
- [ ] Verify history, live ticks, symbol switches, CORS, disconnection and recovery on EURUSD, GBPUSD, USDJPY and XAUUSD from the deployed origin.
- [ ] Check the app against target hardware and run a 72-hour soak test.

## Market data and analytics

- [ ] Reverify MD-01 through MD-15 against each provider. Include cross-venue pinning, timeouts, aborts, ordering, duplicate trades, reconnect recovery, history gaps, price basis, and active instrument freshness.
- [ ] Complete source-specific calendars, metadata invalidation, order-book sequencing, and real diagnostics for request, cache, subscription, and rendering activity.
- [ ] Reverify ADV-01 through ADV-12, including authentic volume, VWAP session boundaries, replay cutoffs, custom intervals, precision invalidation, and drawing ownership.
- [ ] Add analytics with reference tests, including volatility, correlation, risk and conversion. Enable venue-specific order-flow tools only where the feed supplies the required data.
- [ ] Verify paper fills, contract and margin rules, account-currency conversion, stale quotes, commissions, slippage and deterministic replay.

## Workspace and persistence

- [x] Inspect the live RLS policies and the `ensure_rls` event trigger. Revoke direct API-role execution of its SECURITY DEFINER function. Verify the trigger with a rolled-back table creation and rerun Supabase security advisors.
- [ ] Provision and verify persistent single-owner authorization with safe session recovery.
- [ ] Extend account-scoped persistence across workstation settings, watchlists, indicators, layouts, alerts, journal, paper records and replay. Verify on two authorized devices.
- [ ] Complete mutation ordering, revision checks, tombstones, multi-tab coordination, offline recovery, sync status, and backup/export.
- [ ] Build independently configurable panes with active-pane actions, pane-owned drawings, synchronization controls, and restoration.
- [ ] Audit drawing geometry, editing, snapping, keyboard shortcuts, favorites, undo and redo.
- [ ] Test the interface in Chromium and complete long-session rendering and memory benchmarks.

## Infrastructure and dependencies

- [ ] Verify owner-only production access and publish the tested deployment on the free Vercel project linked to main.
- [ ] Review dependency advisories, browser security headers, request limits, cleanup, and cloud calls that depend on Vite middleware.
- [ ] Review reference projects and their licenses. Benchmark candidate changes before adopting code or dependencies.
