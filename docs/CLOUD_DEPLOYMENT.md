# Zero-paid-backend cloud deployment

The static cloud build uses the existing browser-native Deriv, Bybit, Binance, Coinbase, Kraken and OKX adapters. Vercel serves the compiled UI; the browser opens HTTPS/WSS connections directly with providers. Supabase is optional for authentication and user persistence, not the market stream. No running laptop or paid backend is required while a user has the page open.

- Vercel: Vite preset, npm ci, npm run build:cloud, output dist. The checked-in vercel.json supplies the build and chart deep-link rewrite.
- Local development: npm run dev. Local Yahoo/TradingView bridge behavior is preserved. Cloud mode excludes local-only endpoints by default; an explicitly selected TradingView adapter can use an authorized hosted bridge.
- Optional VITE_DATA_PROVIDERS selects a subset of supported direct providers. VITE_DERIV_APP_ID should be an appropriately registered public application ID. Do not put secrets in VITE_* values.
- VITE_SUPABASE_URL and the public anon/publishable key can be configured on Vercel for the existing optional sync. Configure the exact deployed OAuth redirect URL in Supabase; do not use a service-role key.
- A free plan has quotas and is not an SLA. Respect each provider's regional availability, terms, request limits and data-storage/redistribution restrictions. Do not proxy around blocked access.
- Live market prices may vary by source. Deriv forex/metals are source-specific quotes, not a universal FX exchange price. Stock/futures coverage that depended on Yahoo/TradingView is unavailable in this cloud profile.
- Browser-direct connections run only while the page is active; background tabs can be throttled. Continuous alerts with the browser closed require separately provisioned infrastructure. No paid infrastructure is enabled here.

## Release checks
1. Run npm ci, npm run typecheck, npm run lint, npm test, npm run build:cloud.
2. Open a Vercel preview at /chart/?symbol=FX%3AEURUSD&interval=5, reload the deep link.
3. Test live history and ticks for EURUSD, GBPUSD, USDJPY and XAUUSD from the intended browser/network during market hours.
4. Switch symbols repeatedly, change timeframes, remove a watched symbol, disconnect/reconnect and check timestamps and provider health.
5. Confirm no request to /api/market/* is made by cloud-selected providers; test unsupported symbols gracefully.
6. Test Supabase login and drawings separately, without exposing server secrets.
7. Require the full GitHub CI job `Typecheck, lint, test, build` and database acceptance before production promotion. Verify the production-configuration candidate; a successful build does not guarantee live provider connectivity. See [Vercel Deployment Checks](https://vercel.com/docs/deployment-checks#github-checks).

### Deriv transport compatibility
The default is the existing legacy public market-data socket. The official newer unauthenticated endpoint can be exercised in preview builds with `VITE_DERIV_TRANSPORT=public`. Both active-symbol response shapes are accepted. Do not change the production default until candle history and tick subscriptions are verified on the actual deployed origin. No API token or paid subscription is required by that public endpoint.

## Axionex browser gateway
The live adapter now enables the hybrid market engine. A provider-scoped, bounded in-memory history cache (50,000 bars / 64 request entries) coalesces identical in-flight requests. Latest requests expire after 1.5 seconds; older windows expire after 60 seconds. Each caller can cancel independently; upstream cancellation occurs when no consumer remains. Errors are never cached and expired data is not silently returned. Source-pinned history and stats prevent mixed-venue charts. No market data is written to Supabase or persistent storage. No always-on cloud collector is provisioned. The local bridge remains optional in local development only; cloud session metadata does not call the missing bridge. Multi-chart rendering UI, source-specific price semantics, persistent cloud authentication, real-time workers and deployed network validation remain future release gates.

## Rendering and workspace
The optional FX overview shows one editable primary chart and three read-only live companion charts, sharing the selected interval and primary visible UTC window. It is disabled in replay and remains off unless selected. Large indicator calculations run in a Web Worker with bounded fallback; series updates preserve existing chart handles and only replace complete history if historical corrections require it. Supabase client writes serialize per user and stale remote loads cannot overwrite newer local edits. Local-only drawings are no longer bulk uploaded on sign-in; user-scoped local storage, explicit import, durable offline retry, multi-device conflict resolution and SDK-based authentication remain release gates. No database schema or production auth configuration is changed by this commit.

## Durable account recovery
The browser queues Supabase drawing/preference mutations in account- and project-scoped localStorage before sending. An offline or rejected request remains queued in original order; a later delete cannot overtake it. While the workstation is open, the active account's queue retries on network recovery and every 30 seconds. Queue acceptance is governed by actual browser storage capacity; storage refusal must be reported without discarding previously durable entries. Reads defer to local data while writes remain pending. Signed-in drawing caches use account-specific keys rather than the anonymous drawing cache. The durable outbox alone does not guarantee multi-device conflict resolution. Test synchronization and revision conflicts separately. See the [historical V4 engineering record](./AXIONEX_V4_ENGINEERING.md).

## Owner-only access

The private production deployment uses Vercel and Supabase Auth with a publishable key. The canonical production origin is `https://axionex-terminal.vercel.app`.

Google OAuth uses PKCE and persistent origin-scoped sessions. The application accepts only the existing authorized owner identity and server-managed `nexus_owner` claim. The owner-account migration adds a signup guard and restricts workspace access by account ID, email and signed owner claim. Do not weaken these restrictions to resolve login errors.

Set Supabase Site URL to `https://axionex-terminal.vercel.app` and allow the exact production callback `https://axionex-terminal.vercel.app/chart`. Keep loopback callbacks only as needed for local testing. Remove obsolete production callbacks. Keep `VITE_NEXUS_OWNER_ACCESS=1` in the hosted build; its legacy variable name is retained for compatibility. All 15 workspace tables have restrictive owner policies in addition to per-row ownership rules.

Run `npm run build:cloud` and `npm run test:browser` for the local Chromium smoke test. For a hosted build set `NEXUS_BROWSER_URL` to its origin and use an authenticated browser session or authorized short-lived access. The smoke test verifies the chart route, reload, icon picker and absence of Vite-only bridge requests. Live provider verification is a separate run during trading hours.

The opt-in Chromium soak test keeps one chart open for 72 hours, checks for page exceptions and chart visibility, and samples JavaScript heap usage every five minutes. Run it with `NEXUS_BROWSER_SOAK=1 npm run test:browser -- --grep "configured soak"`. Set `NEXUS_BROWSER_SOAK_HOURS` for a shorter harness check.


## Optional hosted TradingView-compatible bridge

The existing adapter uses the same @mathieuc/tradingview library and Node bridge contract as the upstream clone. TradingView restricts automated access to undocumented feeds; do not deploy or use the library against TradingView without express permission. An authorized compatible data service may expose the same API contract.

Add tradingview to VITE_DATA_PROVIDERS and set VITE_TV_BRIDGE_URL to the authorized HTTPS base ending in /api/market (no credentials, query strings or fragments). This is a public build-time URL. The service must permit the intended Axionex origin and enforce its own authorization, quotas and access controls. It must implement tv/search, tv/symbol, tv/candles, tv/quotes and SSE tv/stream with provider timestamps. The static Vercel build does not run Vite middleware. A missing or invalid bridge leaves TradingView disabled in cloud mode. A successful quote probe proves reachability, not live traffic. No hosted service or credentials are provisioned by this change.


## Bundled Vercel TradingView transport

The Vercel build enables the existing TradingView adapter as an additional fallback while preserving Deriv and other feeds. The root api/market-tv.ts function reuses server/market-bridge.ts and @mathieuc/tradingview for search, metadata, candles, quotes and SSE. The function verifies the existing owner access token with Supabase Auth before upstream access. Bearer tokens are sent only to the same-origin API and not to an external hosted bridge. SSE connections are bounded to 45 seconds, reconnect with backoff and stop when chart interest changes. No new service or paid subscription is provisioned; Vercel usage limits and provider access rights apply. The upstream library is unofficial and may return delayed data, limited history or access errors. A third party's license does not establish this workspace's own entitlements. Use only within your own authorized access. No access-control bypass or borrowed credentials are configured. An external authorized bridge can still be selected with VITE_TV_BRIDGE_URL.
