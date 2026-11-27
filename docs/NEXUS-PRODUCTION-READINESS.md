# NEXUS Hybrid production readiness

**RELEASE BLOCKED — Full file-level review, production-equivalent account isolation, and deployed Deriv and PostgREST checks are outstanding.**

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
