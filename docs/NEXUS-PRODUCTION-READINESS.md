# NEXUS Hybrid production readiness

**Integration decision — Publish to `test_main` for review. Hold the production merge until stale-write rejection is enforced in the hosted release path and the hosted Auth and two-account regression can run.**

## Final engineering and integration pass

The baseline for this pass is `20b74bdd833ff380ee9c316171145c708066b1e7`. The production source rollback point is `ff5a062357ac0aa2099a86b9e26815ed0e2922a6`, and the last ready production deployment was built from `f36c1275a4bed96fd87cd15ed2f645425eff1a96`. The remote production source is in the candidate ancestry. Vercel reports the latest deployment for that source as `BLOCKED` and links to account configuration. The baseline `test_main` deployment is `READY` as a preview. Git source, preview readiness and the production domain are separate observations. [Production workstation](https://nexus-trading-workstation.vercel.app/) · [Blocked production deployment](https://vercel.com/onlyprthhs-projects/nexus-trading-workstation/7Ls7ECoeYo5sRN9UUCV2V3kKd1Kb) · [Vercel account configuration](https://vercel.com/docs/deployments/troubleshoot-project-collaboration#account-configuration)

```mermaid
flowchart LR
    Assets["Vercel entry and fingerprinted static assets"] --> Gate["Load owner access, restore verified session"]
    Gate --> Owner["Mount the authorized account workspace"]
    Owner --> Chart["Progressive chart history and frame-coalesced chart"]
    Owner --> Trading["Paper execution and replay with account-scoped ownership"]
    Chart <--> Market["Source-pinned history, fresh quotes, direct provider recovery"]
    Chart --> Browser["Project and owner-scoped browser state"]
    Trading --> Browser
    Browser <--> Cloud["Supabase Auth, owner RLS and revisioned outbox"]
    Cloud --> Events["Account-scoped Realtime invalidation"]
```

### Corrected defects

| Area | Correction and evidence |
| --- | --- |
| Authenticated startup | The two lazy route reveals were serialized behind React's fallback reveal delay. The existing startup overlay now spans explicit loading and the workstation is still mounted after owner authorization. A browser check verifies that denied sessions do not request the workstation chunk. |
| Chart data window | Opening the inspector could show no data until the first mouse movement. It now receives the current bar immediately, follows the crosshair, and unsubscribes when the panel is hidden. Identical values reuse the prior state. |
| Paper order confirmation | A global device setting could enable immediate orders in another owner's session. The preference now requires that owner's explicit opt-in. The regression reproduced missing confirmation on the prior behavior and checks that cancellation leaves orders and positions unchanged. |
| Replay fills and persistence | A target already crossed at the candle open takes precedence over a stop reached later in the bar. Ambiguous intrabar fills retain conservative stop-first ordering. Replay rejects nonfinite trade inputs, computes USD-base FX P&L in USD, and preserves existing cloud profiles during hydration. Failed paper orders retain their rejection state. |
| Replay and tick-volume isolation | A browser-owner Web Lock prevents same-browser tabs from simultaneously trading the same replay workspace. The successor reloads the prior profile before starting. A two-tab Chromium test verified that only one settled trade carried over. Volume profiles exclude anchors beyond the replay cutoff and derive price bins from the surviving observed ticks. |
| Sync and recovery | Retained expired sessions preserve owner storage scope and buffer writes through renewal. Owner diagnostics and recovery data are scoped, retry delays advance, initial migration can resume after interrupted startup, and Realtime keeps account-scoped subscriptions, refreshes the JWT and ignores obsolete socket callbacks. |
| Durable paper snapshots | Snapshot rows enter the browser cache and outbox together before awaiting network acknowledgement. The sign-out path flushes paper, drawing and preference changes. A failed cloud restore no longer seeds a new hosted account over possible existing data. Conflict recovery retains the local copy until the chosen write is acknowledged. |
| Biquote | REST polling resumes during SignalR recovery. Recovery attempts continue even if REST works. The adapter diffs symbol interests, retires obsolete work, retains same-timestamp spread updates, and starts Biquote-only mode on an instrument the feed supports. |
| Exchange quote provenance | Coinbase and Kraken had emitted a candle close as a live event stamped with its opening time. Coinbase, Kraken and OKX now poll exchange-stamped trades, reject invalid or older updates, and report `Cached`. History endpoints continue to serve candles. |

### Read-only production and isolated database verification

The production catalog has the expected `uuid` owner, `bigint` revision and timestamp tombstone columns on all 15 synchronized tables, along with restrictive authenticated policies checking the signed owner claim and Realtime publication. It has zero active revision guards. The ledger still has four rows, with the two timestamp discrepancies and the unapplied guard described below. The Supabase connector reports only the default hosted branch, whose migration status is `MIGRATIONS_FAILED`. The security advisor reports one warning for disabled leaked-password protection. [Supabase password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) · [Supabase Realtime protocol](https://supabase.com/docs/guides/realtime/protocol)

The six migrations were reapplied on isolated PostgreSQL 17.12 with PostgREST 16.6. Two concurrent, authenticated, divergent writes at the same revision returned HTTP 200 and 409. Ascending revisions retained the newer value, exact retry succeeded, a tombstone survived a stale write, and separate identities saw only permitted rows. The rollback removed all 15 guards and preserved the fixture data and restrictive policies. Production access was read-only. Browser Web Locks coordinate tabs within one browser profile. Concurrent writes from separate devices depend on the server guard. Before production integration, confirm hosted Auth behavior and demonstrate equivalent concurrent-write rejection using the release schema. The rollback SQL remains in the prior stabilization section.

### Market verification

Genuine Chromium probes initiated from the production origin reached the Deriv public endpoint. Discovery, ten recent one-minute candles and thirty historical ticks worked for EURUSD, GBPUSD, USDJPY and XAUUSD. Both sampled public sessions reported the market closed for all four instruments. The legacy endpoint timed out. The prior open-session loopback stream, reconnect and alias verification covered the three FX pairs. Public transport remains opt-in pending a deployed-origin open-session check including gold.

From the production origin, Biquote REST returned fresh quotes for the three FX pairs, and SignalR negotiated, subscribed and confirmed differential unsubscription. USDJPY and BTCUSD delivered multiple stream updates. XAUUSD returned a stale closed-market snapshot and was excluded from live freshness. No rollout changes quote data rights. Alpaca Basic is limited to IEX real time and 30 streaming symbols, Twelve Data's business Basic tier excludes external display, and Databento data and venues have separate licensing and account terms. Equivalent authorized production equity, index and futures coverage remains open. [Alpaca market data](https://docs.alpaca.markets/us/v1.1/docs/about-market-data-api) · [Twelve Data business plans](https://twelvedata.com/pricing-business) · [Databento documentation](https://databento.com/docs/quickstart)

Coinbase's product ticker and Kraken's recent-trades endpoint both responded HTTP 200 to production-origin Chromium. At observation, the trades were 480 ms and 640 ms old respectively. OKX timed out from that origin. Fixture tests cover its documented response shape and timestamp rules. These are point-in-time provider observations. [Coinbase Exchange ticker](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-ticker) · [Kraken recent trades](https://docs.kraken.com/api-reference/market-data/get-recent-trades) · [OKX recent trades](https://www.okx.com/docs-v5/en/#rest-api-market-data-get-trades)

The dependency review traced unreachable candidates from the application and package entry points. The old bottom panel, mobile trading panel, journal and calculator UI, TradingView widgets, and account-management request wrappers have no active import path. The drawing volume-profile cycle consists of two type-only imports. Drawing groups, pane moves, session selection, dividend adjustment and some export and paper-account controls explicitly open the unavailable dialog. These items remain documented for review and are outside the active startup path.

### Matched local performance comparison

Five fresh headless Edge contexts per build alternated order at 1440 × 900. Both builds used the same local Supabase Auth and Bybit routes, the same chart and the same browser. Cold startup was measured until the chart canvas existed outside the inert overlay, then it was measured again after reload. Switches timed selection and two animation frames. The environment's timing varies across runs, so use the paired baseline in this table when assessing this pass. Deployed network latency and full exchange history hydration remain unmeasured.

| Metric, median unless noted | `20b74bd` baseline | Candidate |
| --- | ---: | ---: |
| Cold authenticated startup | 978 ms | 496 ms |
| Warm authenticated startup | 863 ms | 370 ms |
| First symbol switch | 156 ms | 151 ms |
| Repeat symbol switch | 133 ms | 134 ms |
| First interval switch | 156 ms | 169 ms |
| Repeat interval switch | 116 ms | 117 ms |
| Pointer-frame p95 on the hosted chart | 16.8 ms | 17.0 ms |
| Cold-start tasks over 50 ms, total | 117 ms | 118 ms |
| Initial HTML-linked payload, gzip | 153.6 KiB | 153.9 KiB |
| Hosted assets transferred before startup marker | 453 KiB | 455 KiB |
| History requests across the scenario | 7 | 7 |
| Post-collection JavaScript heap | 14,473,624 bytes | 14,457,776 bytes |

A separate cold Chromium CPU and resource trace showed a roughly 300 ms reveal gap after the owner module downloaded and a second comparable gap during the workstation reveal. The startup change removed these waits. Chart rendering and JavaScript execution remain visible in the trace, consistent with the similar long-task and frame measurements. The local subsecond startup and 150 ms repeat-symbol targets were both met. The first interval switch was slower and the frame p95 stayed close to the 60 Hz budget.

An eight-minute cloud preview soak passed with no uncaught page errors. Nine samples switched between five- and fifteen-minute charts and moved the pointer before measuring. Collected heap rose from 8.37 MB to 13.57 MB as the views warmed. Uncollected heap peaked at 44.01 MB. The last two collected samples differed by 11.7 kB. Long-session memory behavior and the production-duration soak remain open.

### Regression and audit evidence

- Typecheck, strict lint, the regular and cloud builds, the first-load size and hashed-asset checks, the library build and package exports passed. The owner-enabled build passed all 19 Chromium browser scenarios. These exercise the chart inspector, drawing and profile interactions, settings, browser account switches, replay, two-tab alerts and replay, offline recovery, storage faults and paper confirmation. A separate Chromium probe opened six drawing-tool flyouts and activated all 85 entries. Individual drawing geometry and editing cases, cross-browser coverage, hosted OAuth and a live two-account staging backend remain open.
- The instrumented deterministic suite passed 866 tests across 62 files with one opt-in live test skipped. It reports 46.21% line, 39.28% branch and 43.40% function coverage. The separate opt-in Binance run passed 13 cases and failed the live WebSocket case after 15 seconds without a market event. A direct HTTPS time request returned 200, while both the raw and combined WebSocket forms failed to open from this runner. The stream is unverified on this network. [Binance WebSocket protocol](https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams)
- The refreshed manifest inventories all 470 repository files. It records 28 audited, 59 audited and remediated, 79 verified through testing and 304 still awaiting direct file-level evidence. The graph records 364 static modules and 477 locked package entries, with no unresolved static imports or syntax diagnostics. npm found zero dependency advisories, and the tracked-source credential-marker check returned zero matches. Daybreak denied workspace eligibility, so the security assessment used manual code review, dependency checks and defensive regression tests.

### Production integration and rollback

The release candidate is intended for the isolated `test_main` branch. The complete comparison covers eight candidate commits and 121 changed paths relative to the current production source. The active production build marker remains `f36c1275`, and its entry asset returned `public, max-age=0, must-revalidate` with a Vercel cache hit. Validating the candidate's immutable asset policy requires a deployed candidate response. The production merge remains held because the live schema permits unguarded cross-device revision races and no isolated hosted branch is available for the two-account release test.

Use `ff5a062357ac0aa2099a86b9e26815ed0e2922a6` as the pre-integration source reference and `f36c1275a4bed96fd87cd15ed2f645425eff1a96` as the last ready production build observed in this pass. If a separately approved future release needs rollback, revert its Git changes with a forward commit and confirm the deployment marker and core owner flow. If the revision guard was applied, use the forward rollback SQL below to remove its triggers and function, and verify owner RLS, current rows, tombstones and retry behavior afterward.

## Performance, infrastructure and isolation pass

This pass builds on `fa7b650849c2aa3c6bd98d11097d64f452bc4252` and GitHub issues #17–#20. Earlier findings and evidence below are retained as history. Production was observed serving `f36c1275`; the candidate does not claim to be deployed there.

```mermaid
flowchart LR
    Edge["Vercel HTML and hashed static assets"] --> Boot["Owner gate and workstation startup"]
    Boot --> Chart["Canvas rendering, indicator workers, frame-aligned display"]
    Boot --> Paper["Paper trading, replay and alert evaluation"]
    Chart --> Cache["L1 bounded history, query cache and shared in-flight loads"]
    Cache --> Venue["Source-aware broker and exchange orchestration"]
    Venue --> Direct["Direct Deriv, Biquote and crypto APIs"]
    Paper --> Browser["Account-scoped browser storage and durable outbox"]
    Chart --> Browser
    Browser --> Cloud["Supabase Auth, PostgREST, RLS and revision guards"]
```

The workstation no longer holds the chart for two fixed startup timers. It mounts under the preparation overlay and becomes interactive on the first frame after history is available, with the existing failure deadline as fallback. The overlay can finish fading without blocking input. Symbol and paper-account bootstrap can proceed together. Paper-state initialization loads with the workstation after owner access instead of pulling the chart and paper dependencies into the entry bundle. The production asset response was a CDN hit but required browser revalidation. The candidate gives fingerprinted assets immutable browser caching and verifies their names at build time. HTML stays revalidated through the existing routes.

The market layer keeps a provider, symbol, interval and range-aware in-memory LRU and cached window metadata. Concurrent requests share an upstream operation with independent caller cancellation. Visual ticks remain frame-coalesced, while alerts and financial processing keep their event path. Deriv interest changes retain current subscriptions and remove only dropped symbols. Source routing uses cooldowns and protects foreground history from speculative work. Bounded browser market-history persistence, an edge relay and a new worker pool were deferred. There is no measured benefit yet that justifies persisting third-party price history across sessions or adding server infrastructure.

Preferences, drawing storage, revisions, last-written details, migration backups and paper-state lifecycle use project and user scope. Account changes remount the protected workspace and invalidate old asynchronous restores, pending callbacks and paper saves. Legacy data remains available for recovery and is adopted through its project/account claim and backup. Drawing-cache failures and cloud sync failures are reported independently. Collection caches and cloud outboxes retain the existing scope model.

TradingView's datafeed API documents the importance of routing subscription events to the correct dataset. Meta's cache-consistency write-up identifies races between cache fills and invalidation. ByteDance's Monolith describes using recent interest to guide serving decisions. Google's YouTube case study describes adapting delivery to conditions. Here the corresponding mechanisms are dataset-scoped subscriptions, coherent cache keys, bounded UI-intent prefetch and separation of incoming events from display cadence. [TradingView subscriptions](https://www.tradingview.com/charting-library-docs/latest/connecting_data/datafeed-api/datafeed-subscriptions/) · [Meta cache consistency](https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/) · [ByteDance Monolith](https://github.com/bytedance/monolith) · [Google YouTube case study](https://developers.google.com/media/pdf/Youtube-HTML5-VP9-Case-Study.pdf)

### Provider capability and verification

| Provider | Coverage and history | Live, freshness and browser delivery | Limits, licensing and evidence |
| --- | --- | --- | --- |
| Deriv public | FX, metals, selected crypto and indices. Candles and historical quote ticks. Candle history carries no traded volume. | Direct public WebSocket. Three principal FX pairs streamed and reconnected in Chromium. XAUUSD history worked and its stream returned market closed. | Requests over 60 days share a tighter 30/minute bucket. All four symbols were discovered and returned finite bounded OHLC and tick samples. Alias subscriptions shared one upstream feed, and dropping a symbol left retained subscriptions intact. [History](https://developers.deriv.com/docs/data/ticks-history/) · [Limits](https://developers.deriv.com/docs/limits/) |
| Deriv legacy | Same NEXUS instrument mapping. Public transport configuration is selectable. | The legacy handshake failed from this environment. The newer endpoint remains opt-in until the gold open-session and deployed-origin checks are complete. | Deriv terms and application conditions apply. A successful loopback-origin connection does not verify the deployed client. [Deriv comparison](https://developers.deriv.com/comparison/data/) |
| Biquote | Indicative MT5 FX, metals and selected crypto. Rolling candles with provider-specific history caps. | Browser REST and SignalR. One batched quote request returned open, non-stale EURUSD, GBPUSD, USDJPY and XAUUSD. Live SignalR cadence was not measured in this pass. | Docs specify 15,000 REST requests per minute per IP. Terms allow product display and cache within upstream rights, with redistribution restrictions. NEXUS pins existing series to their source. [API](https://biquote.io/docs/) · [Terms](https://biquote.io/terms.html) |
| Bybit | Spot, linear and inverse crypto, plus supported contracts. REST candle history. | Public browser REST and WebSocket where reachable. Fixtures verify quotes, socket interruption and recovery. Geographic or IP restrictions can prevent access. | Published default IP cap is 600 REST requests per five seconds and 500 new WebSocket connections per five minutes. [Limits](https://bybit-exchange.github.io/docs/v5/rate-limit) |
| Binance | Venue-specific crypto spot history. | Browser REST and WebSocket where legally offered. Current run exercised deterministic adapter tests. | Weighted REST budgets and WebSocket channel/message limits apply. No geo-restriction bypass. [API](https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams) |
| Coinbase Exchange | Spot USD pairs and candle history. | Browser REST and WebSocket for supported markets. Current run exercised fixture and adapter paths. | Public REST limits are per IP, with separate subscription limits. [API](https://docs.cdp.coinbase.com/exchange/) |
| Kraken | Spot USD pairs. The current OHLC endpoint exposes the newest 720 entries. | Browser REST and WebSocket. Adapter routes were exercised with fixtures. | Public OHLC and trades limits are scoped by IP and pair. [OHLC](https://docs.kraken.com/api/docs/rest-api/get-ohlc-data/) · [Limits](https://support.kraken.com/articles/206548367-what-are-the-api-rate-limits-) |
| OKX | Spot USDT pairs, plus supported derivatives in the provider API. | Browser REST and WebSocket where offered. Current pass did not establish deployed network availability. | Endpoint-specific history limits and per-connection WebSocket limits apply. [API](https://www.okx.com/docs-v5/en/) |
| Yahoo Finance | Existing unofficial local historical and polling adapter. | Static cloud builds have no bridge. Freshness varies by venue. | Disabled by default. No authorized supported browser or server endpoint was verified. [Yahoo Finance](https://finance.yahoo.com/) |
| TradingView | Existing unofficial local chart adapter. | Static cloud builds have no bridge. | Disabled by default. TradingView restricts automated access to undocumented endpoints unless explicitly authorized. No such authorization was verified. [TradingView terms](https://www.tradingview.com/policies/) |
| Alpaca, evaluated only | US stocks and ETFs. Basic plan includes single-venue IEX real-time data and limited historical access. | Supported account-authenticated APIs. A server integration would be needed to keep credentials private. | Basic docs specify 30 streaming symbols and 200 historical calls/min. IEX does not replicate a consolidated or Yahoo/TradingView feed. [Market data plans](https://docs.alpaca.markets/us/v1.1/docs/about-market-data-api) |
| Licensed equities, indices and futures, evaluated only | Feed subscriptions from licensed vendors such as Databento provide venue-specific products and historical access. | No zero-cost licensed equivalent was verified for the missing production asset classes. | Exchange rights, credentials, charges and historical coverage require a separate decision. [Databento pricing](https://databento.com/pricing) |

Vercel's newer WebSocket support is a public beta for Node.js on Fluid compute. A connection is tied to one Function instance, connections can be duration-capped, and separate instances still need shared state for global multiplexing. Published function pricing meters active CPU, provisioned memory and requests by plan and region. Neither the authenticated team entitlement nor an actual relay's regional path latency was established. Existing browser-direct feeds avoid a second hop, a separate usage commitment and any impression that a relay grants data rights. [Vercel WebSocket beta](https://vercel.com/changelog/websocket-support-is-now-in-public-beta) · [Duration](https://vercel.com/changelog/vercel-functions-can-now-run-up-to-30-minutes) · [Pricing](https://vercel.com/docs/functions/usage-and-pricing)

### Isolated migration and production history diagnosis

All six repository migrations ran on native PostgreSQL 17.12 with PostgREST 16.6 bound to loopback in a disposable environment. Two concurrent authenticated clients writing a divergent equal revision produced HTTP 200 and 409, and concurrent ascending revisions retained the higher revision. Exact retries succeeded. An existing tombstone survived a stale write, and an alternate authenticated account and anonymous client could not read that fixture row. The rollback below removed all 15 candidate triggers while retaining the 15 restrictive policies and fixture data. This exercised genuine PostgreSQL concurrency and PostgREST response semantics with test identities. Hosted Supabase Auth and network configuration were outside the local fixture.

The production migration ledger lists four entries. Two security migration timestamps differ from their repository filenames, and the phase-4 migration and candidate guard are absent from the ledger. A separate read-only catalog query found the revision and tombstone columns and Realtime publication entries on all 15 tables, with zero revision guards installed. Treat this as migration-history drift. Before any separately approved production rollout, snapshot the database, compare checked-in SQL and actual policies, columns and publications, and reconcile equivalent migration records only after review. Apply and verify the guard in isolated hosted staging first. The production ledger and schema were left untouched.

The observed production client revision includes revision-aware writes. Clients issuing changed writes without advancing the revision are intentionally rejected by the guard. Verify all actively used clients and offline retry paths against the hosted staging guard before rollout. The migration preserves the old browser preference keys and draws from the former `local-user` key when that legacy device scope is claimed. If a cloud preference row already exists, the backed-up local values remain available for explicit recovery.

### Controlled performance comparison

The comparison used production-mode builds of the published baseline and the candidate with headless Microsoft Edge at 1440 × 900. Five fresh browser contexts per build alternated order. The public probe opened a direct chart link with external traffic blocked and measured navigation to the visible canvas and chart tool. The hosted-workspace probe used deterministic Auth, data and WebSocket fixtures. It measured first interactive chart and, in the same context, reloaded for warm startup. The symbol and interval probes timed the active UI state plus two animation frames. These times measure interface responsiveness while network hydration may continue. Pointer input ran for 90 animation frames. Heap readings followed forced collection.

| Metric, median unless noted | Published baseline | Candidate | Target and outcome |
| --- | ---: | ---: | --- |
| Public chart startup | 582 ms | 584 ms | Under 600 ms in this run |
| Hosted cold chart startup | 2,111 ms | 1,089 ms | Above 600 ms |
| Hosted warm chart startup | 1,948 ms | 903 ms | Above 600 ms |
| Pointer-frame p95, public / hosted | 17.0 / 16.8 ms | 17.0 / 16.8 ms | Near the 16.7 ms frame budget |
| First interval switch | 128 ms | 178 ms | First switch slowed in the fixture |
| Repeat interval switch | 150 ms | 133 ms | Under 200 ms |
| First symbol switch | 218 ms | 188 ms | First switch improved |
| Repeat symbol switch | 152 ms | 162 ms | Above the 150 ms target |
| Initial HTML-linked JavaScript and CSS, gzip | 279.3 KiB | 153.6 KiB | Under 260 KiB |
| Hosted assets transferred through startup | 449 KiB | 452 KiB | The workstation still fetches its deferred assets at startup |
| Hosted cold-start long tasks | 282 ms | 190 ms | Total duration of tasks over 50 ms |
| Hosted history requests across the scenario | 8 | 7 | Deriv alias sharing and differential subscriptions verified separately |
| Hosted post-collection JavaScript heap | 14,509,588 bytes | 14,487,148 bytes | Similar over the measured scenario |

The remaining hosted startup includes owner-gated route and chart initialization plus deferred asset loading. The fixture shows a reduction in long-task time but does not break down all remaining startup or switch latency. It excludes real provider networks and Vercel routing, so deployed network and edge latency remain open. A six-minute cloud preview soak with six samples completed without uncaught page errors. It began at 8,010,844 bytes of uncollected heap and peaked at 41,751,320 bytes. Those samples and the short post-collection comparison leave long-session memory stability open.

### Verification and outstanding release gates

- Typecheck, strict lint, the cloud and library builds, the hashed-asset and bundle-size gate, and package exports passed. The instrumented suite passed 837 tests with one opt-in live test skipped. Coverage reached 45.35% of lines, 38.29% of branches and 42.68% of functions. It exercised replay cutoffs, volume profile calculations, historical pagination and uncertainty, paper trading, storage fault injection, and outbox and tab coordination with fixtures.
- All 16 hosted-workspace Playwright fixture scenarios passed, along with the cloud deep-link and soak tests. The isolated database verified migration and rollback with real PostgreSQL and concurrent PostgREST requests under test identities. The last legacy preference fallback change also passed 33 focused tests and fresh cloud and library builds.
- The dependency audit returned zero advisories and a targeted tracked-source credential-marker scan returned zero matches. Daybreak eligibility was unavailable. The refreshed manifest has 467 paths with 7 audited, 61 audited and remediated, 60 verified through testing, and 339 awaiting direct file-level evidence. The dependency graph resolves the static source imports it scanned. Full file review, account and browser verification using hosted staging, and a longer memory soak remain open.
- Production integration still needs a two-account hosted Supabase verification, guard compatibility with active clients, reconciliation of the production migration history under separate authorization, deployed-origin live provider and cache-header verification, and open-session gold. Gaps also remain in licensed equity, index and futures coverage. Continue to show unavailable or partial market coverage explicitly and keep the unverified provider modes optional.

## 28 November 2026 stabilization pass

Continued from `9d09ae5` and report revision `8f36c1b`. This pass's code commit is `9fb16296198c4a2dc8a3ba5a846323c584b5f983`. Latest fetched `main` is `ff5a0623` and remote `test_main` is `8928bbc9`. The release candidate remains local because the completion gates are open. The prior pass's evidence below is retained for comparison.

| Finding | Priority | Correction and verification |
| --- | --- | --- |
| NEX-11 | P0 | Migration continued when the browser rejected the backup. It now stops before cloud requests and leaves the completion guard clear. A quota-fault test verifies that removing the fault lets the same source migrate. |
| NEX-12 | P0 | Failed lookups could be interpreted as absent rows, and an account switch during a read could redirect a later write. Migration distinguishes failed from empty responses, rechecks the captured identity at asynchronous boundaries and uses insert-if-missing for drawings and preferences. A second owner does not re-import already claimed anonymous drawings. |
| NEX-13 | P0 | Drawing storage reported successful saves after adapter failures, and a migration result could replace a drawing edited while the cloud request was in flight. The adapter propagates local write failures, the drawing facade returns actual success, and migration checks the expected local list within its write queue and compares cloud content on readback. |
| NEX-14 | P1 | Chart settings could broadcast an update after a failed local save, prompting sync to read stale settings. Storage success now gates the update notification and a failed write leaves the old values in place. Late trader-preference loads also recheck the active account. |

Defensive source review covered migration ownership, stale upsert races, drawing persistence, preferences and the live data boundaries. Daybreak again denied eligibility. The local dependency audit returned zero advisories and the targeted tracked-source credential-marker scan returned zero matches. A clean package audit does not establish authorization or runtime safety.

Biquote's batched live REST call returned EURUSD, GBPUSD, USDJPY and XAUUSD from MetaTrader 5 (Broker 1), reporting an open market and non-stale results for each. The configured legacy Deriv WebSocket failed to connect from this host. Deriv's newer official public endpoint returned 10 finite historical quote ticks and 10 finite one-minute candles for each requested symbol within the bounded probe window. The sample verifies endpoint reachability and response shape. It leaves history completeness, streaming under load and production-origin behavior open. The configured transport default remains the existing one. [Deriv tick history](https://developers.deriv.com/docs/data/ticks-history/) · [Biquote API](https://biquote.io/docs/)

The final hosted Playwright fixture passed all 16 scenarios. The cloud deep-link smoke passed. A six-minute cloud preview soak on the prior candidate build also passed, with six samples and no uncaught page errors. Uncollected heap started at 8.66 MB and peaked at 41.97 MB. The soak used the deterministic local preview and was shorter than the configured 72-hour production observation window.

The final instrumented Vitest run passed **826 tests**, with one opt-in live test skipped. Coverage was 44.82% of lines and 37.78% of branches. Typecheck, strict lint, cloud and library builds, package shape and the compressed bundle budget passed.

| Controlled local comparison | Original `test_main` baseline | Current build |
| --- | ---: | ---: |
| First-load size, raw / gzip | 938.7 / 278.5 KB | 941.0 / 279.3 KB |
| Median startup to canvas and tool | 769 ms | 728 ms |
| Median pointer-frame p95 | 16.8 ms | 16.9 ms |
| Median post-collection heap | 7,572,092 bytes | 7,578,936 bytes |

The performance probe used five headless Edge contexts per build at 1440×900, alternating order and blocking external requests. These samples do not establish a production performance gain.

Disposable PostgreSQL 17.5 again applied all six migrations and passed the existing owner isolation and stale-write assertions. The expected migration is `supabase/migrations/20261127182828_protect_sync_revisions.sql`. First apply the unchanged repository migration chain and the candidate migration to an isolated staging database. Use the CI SQL assertions to confirm 15 RLS-enabled tables, 15 restrictive owner policies and 15 revision guards. Then send simultaneous authenticated PostgREST updates to a synthetic row using both the same revision and ascending revisions, and verify HTTP conflict handling, final row state and the client's recovery state. Repeat with two distinct authorized test accounts and a tombstone. The disposable runner used here exercises PostgreSQL SQL semantics and does not establish concurrent hosted PostgREST behavior.

If rollback is needed after an authorized deployment, create a new forward rollback migration containing the following SQL. It drops the candidate guard only. The existing RLS, table schema, contents and publications remain intact. Revert the candidate application commit and validate retry behavior on staging. Review and authorize any production application of either migration separately.

```sql
BEGIN;
DO $rollback$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'drawings', 'chart_preferences', 'watchlists', 'watchlist_favorites',
    'chart_templates', 'journal_entries', 'paper_accounts', 'paper_positions',
    'paper_orders', 'paper_history', 'alerts', 'workspaces',
    'indicator_settings', 'replay_configs', 'replay_profiles'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS nexus_guard_sync_revision ON public.%I', target);
  END LOOP;
END;
$rollback$;
DROP FUNCTION IF EXISTS public.nexus_guard_sync_revision();
COMMIT;
```

The rollback SQL was executed in the disposable database. It left zero candidate triggers, all 15 restrictive owner policies and both synthetic drawing rows in place.

The manifest includes one entry for each of 464 tracked paths. It records 10 audited, 32 audited and remediated, 62 verified through testing and 360 blocked on full file-level evidence. This pass verified the 48 shipped OHLCV files and their manifest for coverage of the declared symbol/interval grid, chronological order, finite values, OHLC ranges and nonnegative volume. The production integration gate also requires hosted account-switch and storage recovery tests, live Deriv verification on an authorized deployed origin and the final review of outstanding paths.

Two concrete identity boundaries require additional work before release. Trader preferences retain a fallback to the old browser-global key when a scoped key is empty. Revision and last-written metadata also retain browser-global keys. Account-scoped outboxes and collection caches cover different storage paths. Verify legacy preference adoption and revision state between two actual owner sessions before promoting the staged guard.

The audit targets `onlyprthh/TradingView` on `test_main`. The remote baseline was `8928bbc9ce4db162ac6432d5875d99ac09d846a5`, two commits and 77 changed paths ahead of production-source `main` at `ff5a062357ac0aa2099a86b9e26815ed0e2922a6`. The intermediate revision `d6f6b33f027b5cf784bf6b57dc28b2e226eea702` is in that ancestry. The local candidate code commit is `9d09ae537186b6e68a3ac7074e95f37848ac8402`. It changes 23 paths relative to the audit baseline and 83 relative to `main`. The production domain returned HTTP 200 with build marker `f36c1275`, confirmed as `f36c1275a4bed96fd87cd15ed2f645425eff1a96` on GitHub. Source `main` is six commits ahead of that deployed marker. [Production workstation](https://nexus-trading-workstation.vercel.app/)

The screenshots supplied the intended architecture and minimum coverage. The pasted protocol supplied repository references, operating boundaries and anticipated problem areas. Their coverage labels were treated as planned scope. This report records observed coverage.

## Architecture and inventory

```mermaid
flowchart LR
    Main["main.tsx, Root, routing"] --> Auth["OwnerAccess and PKCE session"]
    Auth --> Shell["Workstation and TerminalProvider"]
    Shell --> Chart["ChartPanel, drawings, indicators"]
    Shell --> Orders["Orders, journal, risk and alerts"]
    Shell --> Replay["useReplay and ReplayEngine"]
    Replay --> Paper["PaperAccount and profile store"]
    Replay --> Chart
    Chart --> Adapter["Adapter registry and market hooks"]
    Orders --> Adapter
    Adapter --> Composite["Composite provider and venue pin"]
    Composite --> Deriv["Deriv quotes, candles and tick history"]
    Composite --> Biquote["Biquote first-load fallback"]
    Composite --> Crypto["Configured crypto venues"]
    Chart --> Profiles["Tick-cache and range profile"]
    Profiles --> Deriv
    Chart --> Persistence["Drawing, preference and collection persistence"]
    Orders --> Persistence
    Paper --> Persistence
    Persistence --> Local["Scoped cache and local outbox"]
    Local --> PostgREST["PostgREST, RLS and revision guards"]
```

The [coverage manifest](./NEXUS-COVERAGE-MANIFEST.json) records every tracked path, including assets, test suites, CI workflows, database migrations, deployment files and examples. The [dependency graph](./NEXUS-DEPENDENCY-GRAPH.json) records source and package edges, lockfile packages, unresolved imports and import cycles. Its reachability analysis includes literal worker URLs, imports, re-exports and dynamic imports. It does not model provider registration, event dispatch, template bindings, all worker behavior or every build entry. The lists of potentially unreachable modules and cycles are investigative leads.

| Subsystem | Status | Execution paths and evidence |
| --- | --- | --- |
| Bootstrap, routing and owner auth | PARTIALLY VERIFIED | Deep links, owner renewal, same-origin restoration and denied non-owner fixture. Real Google OAuth and production alias identity are outstanding. |
| Workspace shell and Dark Liquid Glass | PARTIALLY VERIFIED | Mode transitions, viewport preservation, modeless settings, workspace import, focus and palette actions exercised in hosted Chromium. All visual/accessibility settings and browsers remain open. |
| Chart, drawings and indicators | PARTIALLY VERIFIED | Drawing creation, profile tools, undo, reload and settings. All eight resize handles, worker failure behavior and large collections need separate verification. |
| Replay and paper trading | PARTIALLY VERIFIED | Automated tests cover coarse rebase, overlapping candles, corrections, stops, targets and calendar edges. Runtime smoke covers replay/live isolation. Cross-timeframe reference data and continued account-soak coverage remain open. |
| Market data and WebSockets | PARTIALLY VERIFIED | Composite routing, provider mocks, reconnect and live-quote isolation exercised. One Biquote health and quote request passed. Live Deriv and Biquote streaming, all named instruments and rate-limit behavior were not independently exercised. |
| Historical tick volume | PARTIALLY VERIFIED | Deterministic range, count, binning, rewind and pagination tests. A full page may omit same-second ticks at the cursor boundary. Completeness remains unverified. |
| Alerts and audio | PARTIALLY VERIFIED | One synthetic multi-tab crossing, reconnect rearming, audio-blocked state, manual dismissal and restoration passed. Cross-device delivery and unsupported Web Locks browsers remain open. |
| Collection cache, outbox and recovery | PARTIALLY VERIFIED | Storage rejection, incomplete migration, failed retirement, dead letters and account-tagged cache recovery tested. End-to-end browser quota validation covers drawing enqueue. Complete preferences and drawing autosave failure matrices remain open. |
| Supabase schema and RLS | PARTIALLY VERIFIED | Disposable PostgreSQL assertions cover 15 RLS policies and 15 revision guards. A read-only metadata check on live PostgreSQL 17.12 found all 15 expected tables with RLS, the restrictive owner policy and a required bigint revision column. Hosted PostgREST behavior and the migration rollout remain to verify in staging. |
| Security, dependencies and supply chain | BLOCKED | Dependency and selected source checks completed. Daybreak workspace eligibility denied the scan, and full security coverage is outstanding. |
| Build and packaging | VERIFIED | Lockfile install, local checks, cloud and library builds, first-load budget and package shape. GitHub-hosted CI and release review remain separate gates. |
| Production performance and reliability | PARTIALLY VERIFIED | Local fixture timing, compressed payload and short browser soak. Sustained live-session behavior and peak-load profiles remain open. |
| Production deployment and independent review | BLOCKED | Exact deployed revision, an authorized staging setup and independent review are required before promotion. |

### Source and API boundaries

- Both workstation entry points use the terminal context. Replay receives a merged history series and sends a cursor-bounded slice back to the chart. The chart's live scrollback is independent of that slice.
- The development-only market bridge serves `GET /api/market/health`, Yahoo `/search` and `/chart`, and TradingView `/search`, `/symbol`, `/candles`, `/quotes` and `/stream` under `/api/market/tv`. It is absent from the cloud build. Browser-direct feeds, the configured API client, and Supabase REST and Realtime are separate routes.
- Hosted FX uses Deriv first with Biquote initial fallback. Once a source owns a symbol, the existing venue pin prevents spliced histories. Biquote's EURUSD response identified MetaTrader 5 (Broker 1) and reported a fresh quote when checked. The provider describes product display and caching as permitted subject to its terms and upstream rights. Redistribution and presenting its data as exchange-licensed or guaranteed tradable are restricted. Its terms supply no SLA. [Biquote API](https://biquote.io/docs/) · [Terms of Use](https://biquote.io/terms.html)
- Deriv history uses an explicit tick count and epoch time bounds. Deriv identifies historical ticks as market data and applies a tighter WebSocket bucket to requests older than 60 days. The profile counts observed quote ticks. [Deriv tick history](https://developers.deriv.com/docs/data/ticks-history/) · [Deriv rate limits](https://developers.deriv.com/docs/limits/)
- The chart's indicator worker is reachable through a URL-based worker construction. The older `BottomPanel` / `TradingViewWidgets` path and standalone mobile trading panel surfaced as reachability candidates. `livePnl` has unit tests and an import from the older bottom panel. Verify public or optional embedding paths before removing any of these modules.
- Static graph review found a type-level cycle between drawing types and volume-profile code. It is a maintenance finding. Several one-off scripts refer to external screenshot directories and need their original fixture setup for reuse.

## Findings and disposition

| ID | Priority | Finding and outcome |
| --- | --- | --- |
| NEX-01 | P0 | The outbox ignored `safeStorage` return values. Quota and delete failures could look successful. Browser storage fault injection and focused tests now verify a failed enqueue never reaches PostgREST, and a failed retirement keeps the entry and withholds the ack. |
| NEX-02 | P0 | Legacy migration generated tab-dependent ordering and cleaned up before all writes were confirmed. Migration now serializes with delivery under Web Locks, assigns deterministic legacy keys, preserves the original on partial write, resumes in original order and leaves malformed queues available for recovery. |
| NEX-03 | P0 | Moving rejected writes and quarantining damaged queues could delete the live copy before a backup was durable. Recovery now confirms copies first and checks deletions. Retry retains existing durable copies on failure. Browser Web Storage and HTTP acknowledgements have separate failure domains. Exactly-once remote delivery is unverified. |
| NEX-04 | P0 | A stale upsert could overwrite a newer row or tombstone. A staged migration rejects lower revisions and divergent equal revisions in the database, allows idempotent retries and keeps the old row on conflict. Disposable PostgreSQL passed. Production and hosted staging rollout are outstanding. The client recognizes HTTP 409 through its existing permanent-error path. [PostgREST errors](https://docs.postgrest.org/en/stable/references/errors.html) |
| NEX-05 | P0 | Collection cache keys lacked per-account isolation and slow cloud reads could replace a cache edited during the request. Collection storage now scopes writes by project and user, separates guest data, rejects a row explicitly owned by another identity and preserves unmapped legacy bytes. The existing owner migration can claim legacy Phase 2 keys once. A cloud read rechecks identity and merges against the latest cache. Drawing and preference stores are separate and require additional account-transition testing. |
| NEX-06 | P1 | On a coarse timeframe the overlapping candle's open/high/low could trigger new fills from prices already observed. Replay advances that candle at its known close. Automatic stop/target evaluation resumes at the first wholly new bar. Orders, settlement and metrics use the latest known mark. The chart uses the sliced replay history directly. |
| NEX-07 | P1 | Volume profiles could hold future-containing snapshots during rewind, expand intrabar cutoffs or include later high/low values in price bins. Stale snapshots are invalidated before paint, pending results honor cancellation and cutoff, and binning excludes OHLC extremes from partially observed bars. Full-page boundary uncertainty and observed-bar counts are displayed explicitly. |
| NEX-08 | P1 | Production-equivalent same-origin identity changes, all local drawing and preference persistence failure paths, and automatic recovery when the browser denies every storage write remain unverified. Preserve local and remote recovery artifacts until these cases have a validated migration and recovery path. |
| NEX-09 | P1 | Daybreak returned denied access and marked this workspace ineligible. No initial or final Daybreak scan ID exists. Source and dependency checks cannot substitute for the requested independent assessment. |
| NEX-10 | P2 | The development market bridge accepts provider input and retains long-lived SSE connections. Upstream error handling, buffer backpressure and load bounds require a dedicated exercise if the bridge is exposed outside local development. The default hosted build excludes it. |

## Verification

The baseline default Vitest run passed **812 tests** with one opt-in live test skipped. Baseline owner-enabled Chromium passed **15 scenarios**. Its hosted fixture used synthetic auth records, intercepted Supabase HTTP and deterministic market data. The cloud build smoke used a local preview. Package verification and dependency audit passed on the baseline.

The local Docker wrapper is unavailable on this computer. Its SQL was exercised against disposable PostgreSQL 17.5 via PGlite without hosted credentials. Both the baseline and candidate passed the RLS assertions. The candidate also passed all new revision assertions across the 15 guarded tables. The live project reports PostgreSQL 17.12 with all 15 required revision columns and zero candidate revision guards installed. The metadata check read catalog definitions only. A registered branch or private repository permission alone does not indicate Daybreak eligibility.

| Verification | Candidate result |
| --- | --- |
| `npm ci --no-audit --no-fund` | Passed from the existing lockfile. npm audit was run separately. |
| `npm run typecheck` and `npm run lint -- --max-warnings=0` | Both passed. |
| `npm run test -- --maxWorkers=2 --coverage` | 821 passed, 1 opt-in live test skipped. An earlier run had import-related timeouts. Terminal composition tests now load their fixture modules during test collection; the assertions and time limits remain in place. |
| Instrumented unit and integration coverage | 44.65% of lines, 37.53% of branches and 42.17% of functions. 162 files had observed line execution. Browser tests are separate from these figures. |
| Coverage manifest | 464 paths inventoried. 13 audited, 22 audited and remediated, 12 verified through testing and 417 still blocked at file level. Static import resolution reported zero unresolved module imports or syntax diagnostics. The npm graph contains 477 lock entries. |
| Cloud build and first-load budget | Passed. 940.7 KB raw and 279.2 KB gzip, within 1,300 KB and 380 KB respectively. |
| Cloud Playwright | Deep-link smoke and 90-second soak passed with six samples and no uncaught page errors. |
| Owner-enabled Playwright | 16 scenarios passed on the final candidate using an isolated owner fixture. |
| `npm run build:lib` and `npm run check:package` | Passed. All five exports, dependency externalization, package shape and scoped library CSS checked. |
| Dependency and secret indicators | Baseline and candidate npm audit both reported zero advisories. Targeted tracked-source scan found no matches for its private-key, GitHub and AWS token markers. Coverage is limited to those patterns and the advisories available at scan time. |

The final fixture exercises core chart behavior, synthetic owner sign-in, a browser quota error at the drawing outbox, an interrupted autosave, a two-tab alert crossing and replay isolation.

| Local comparison | Baseline | Candidate measurement |
| --- | ---: | ---: |
| First-load raw size | 938.7 KB | 940.7 KB |
| First-load gzip | 278.5 KB | 279.2 KB |
| Median time until canvas and tool are visible | 623 ms | 621 ms |
| Median pointer-frame p95 | 17.0 ms | 17.0 ms |
| Median collected heap at end of pointer sample | 7,572,032 bytes | 7,580,108 bytes |

Five fresh 1440×900 headless Edge contexts per build, alternating order, with other audit jobs idle and external requests blocked. The pointer sample uses 90 frame callbacks and pointer events. Differences this small do not establish a performance improvement. The browser soak ran for 90 seconds with six canvas visibility, page error and heap samples. The observed baseline heap started at 8.50 MB and peaked at 56.49 MB. The candidate started at 7.88 MB and peaked at 59.10 MB. These were uncollected heap observations. Live provider timing and long-duration memory growth remain outstanding.

## Release and rollback

Keep `main` at the approved source baseline until the independent audit is complete. The candidate and report commits are local and the remote branch heads were rechecked. Verify the exact candidate against PostgREST and PostgreSQL 17 in an isolated staging environment, including old browser caches and two distinct accounts. The production database received no migration or writes during this work. Daybreak requires an eligible workspace with repository access.

Before promotion, preserve owner browser recovery data and check the queue at rollout. The revision migration is additive and changes update acceptance. A request containing mixed valid and conflicting rows is atomic and can require review of its full batch in recovery. If staged rollback is required, revert the code commit and remove the 15 `nexus_guard_sync_revision` triggers through an approved forward rollback migration before dropping their function. Maintain the existing RLS policies and all business rows. Review staged backups and compatibility with old cached clients before promoting either application or database changes.

The candidate changes add no runtime dependencies. The Git diff is the authoritative changed-file list. The graph lists the complete resolved npm dependency tree and the manifest carries each file's evidence.
