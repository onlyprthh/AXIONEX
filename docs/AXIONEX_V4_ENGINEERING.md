# AXIONEX V4 engineering record

> Historical Cycle 1 snapshot recovered from PR #25. The findings, drawing controls, architecture and release status below describe that earlier candidate, not the current V4 or production configuration. Later owner-approved settings and current release evidence take precedence.

## Cycle 1 · 29 November 2026

Baseline `69a6b99188f24681f0273282f2fc8fe833218f76` was GitHub's `main` and the commit serving the Vercel production alias when inspected. The latest GitHub Actions run failed in Vitest with 1,395 passing, 23 failing and 2 skipped tests. A clean Node 22 reproduction matched those results. Later CI stages had been skipped. [GitHub Actions run](https://github.com/onlyprthh/TradingView/actions/runs/46248903995) · [Production chart](https://axionex-terminal.vercel.app/chart)

## Current dependencies and data flow

```mermaid
flowchart TD
  Main[main.tsx and Root.tsx] --> Owner[OwnerAccess and Supabase Auth]
  Owner --> Workstation[Workstation and OpenChartsProvider]
  Workstation --> Terminal[TerminalProvider and TradingPage]
  Terminal --> Chart[ChartPanel and Lightweight Charts]
  Workstation --> Adapter[Adapter registry]
  Adapter --> Market[Provider routing, history cache and tick streams]
  Market --> Queries[Market queries and provider health]
  Queries --> Chart
  Market --> Execution[Paper engine, alert evaluation and replay]
  Chart --> Drawing[Drawing manager, geometry and drawing hook]
  Drawing --> Browser[Scoped browser drawing storage]
  Drawing --> Staging[Scoped staging]
  Browser --> Staging
  Staging --> Outbox[Supabase outbox]
  Terminal --> Settings[Preferences, watchlists and templates]
  Execution --> Collections[Scoped collection caches]
  Settings --> Collections
  Collections --> Outbox
  Outbox --> DB[Supabase with owner RLS and revision guards]
  DB --> Realtime[Realtime notifications and polling]
  Realtime --> Terminal
  Browser --> Verification[Drawing integrity readback]
  DB --> Verification
  Owner --> Barrier[Workspace flush before sign-out]
  Staging --> Barrier
  Settings --> Barrier
  Collections --> Barrier
  Barrier --> Recovery[Workspace reload]
```

The owner-enabled entry point restores the origin-scoped session and mounts the workstation for the approved identity. The workstation installs the adapter and restores paper state. The chart receives provider-routed history and ticks, then releases the startup overlay. Symbol changes switch the drawing view and the active market subscription. The drawing cache and staged operations retain the workspace and symbol chosen when the gesture completed. Page exit or intentional reload flushes durable work. A verified owner can reopen the chart and resume the scoped outbox.

| Domain | Current responsibility and source of truth |
| --- | --- |
| Orchestration | `Root.tsx`, `Workstation.tsx`, `terminal/context.tsx` and `TradingPage.tsx` coordinate auth, adapter setup, chart state and panels. |
| Market and history | `market/composite.ts` selects providers and normalizes live quotes. `historyCache.ts` coalesces provider-specific requests in memory. Tick coverage follows its own source. |
| Chart and drawings | `ChartPanel.tsx` owns chart lifecycle. The drawing manager handles gestures and delegates geometry, hit tests and paint to drawing plug-ins. The chart hook keeps undo and redo per symbol. |
| Analytics | Indicator and profile code consumes provider-scoped data. Existing workers handle eligible indicators. Replay and volume profiles have separate data windows. |
| Local persistence | Adapter storage contains drawing snapshots. `persistence.ts` contains scoped collection caches. Revisions and the outbox still use separate Web Storage keys. |
| Replication | `supabase.ts` appends operation records and drains them under the browser lock where available. Realtime and polling trigger refreshes. PostgreSQL is authoritative for acknowledged rows. |
| Paper execution and risk | `services/paper/engine.ts` owns simulated orders, positions and account state. `paperSync.ts` projects snapshots into four collections. |
| Alerts and replay | Browser ticks drive alerts and alarm state. Replay profiles and their order simulation have a separate lifecycle, which the owner browser fixtures exercise. |
| Interface, recovery and telemetry | Panel boundaries isolate lazy failures. The shared flush waits for drawing, preference and paper durability signals. The diagnostics panel presents per-table sync state and verifies the active drawing collection. |

## Findings and changes

| Finding | Evidence and implemented change |
| --- | --- |
| Failed browser reads could overwrite the drawing collection | Fault injection reproduced a write after an unsuccessful read. The adapter now preserves storage errors, and the drawing service distinguishes absence, corruption, unavailable storage, permission denial and quota errors. The original bytes survive failed reads. |
| Recovery could reload while a drawing write was still committing | The old custom event signalled only that listeners had been invoked. Recovery and sign-out now await domain receipts with a deadline. A failed receipt keeps the current tab open. Optional panels retain isolated errors. |
| Drawing staging could lose the context of a failed batch | In-memory stages are keyed by workspace and symbol, then grouped by timeframe for cloud delivery. Local receipts precede enqueue for gestures, undo, redo and tombstones. The queue retains a separately recoverable copy once enqueue succeeds. |
| Valid offline queues were capped and treated as corrupt | Removed limits of 256 requests, 1.5 million diagnostic characters and 256,000 characters per stored request. Actual browser storage capacity controls acceptance. A rejected oversized drawing batch is split for delivery. Temporary server or network failures continue retrying with capped backoff. |
| A confirmed remote write could be removed before its local revision baseline was written | Drawing and preference acknowledgement metadata is stored before queue removal. A storage fault retains the operation for retry. The current metadata writes and removal still span Web Storage keys. |
| Drawing verification compared the in-memory chart to cloud rows | It now reads stored drawings and the database, checks identities and contents, checks known cloud revisions, reports remote tombstones and unsaved chart differences, and invalidates results after relevant changes. |
| Rectangle compact text layout accidentally removed two configured controls | Restored text background and border. Prior compact position and combined-range popovers keep their existing workflows. The precision options are 0.5, 0.75 and 1 px, with separate highlighter widths. |
| Dense charts repeatedly constructed locale price formatters | Chromium profiling identified price formatting during Fibonacci and axis rendering. The main and alternate series now share a formatter per current precision while retaining their existing tick-size and label behavior. |
| SQL verification script stopped on invalid dollar quoting | Corrected the disposable fixture. Its 15 RLS tables, 15 restrictive owner policies and 15 revision guards now execute. Live metadata independently showed all 15 guards enabled and the signup restriction installed. |
| A failing GitHub commit was serving production | The live build and latest GitHub run shared the same commit. GitHub returned a plan restriction for private-repository rulesets. Production releases still require the existing full CI job to be configured as a required Vercel Deployment Check. |

### Original unit failures

| Cases | Classification |
| --- | --- |
| 2 chunk tests | The old mock missed the flush event method. Tests now exercise the actual asynchronous durability contract and the once-per-build guard. |
| 1 rectangle text dialog | Product regression. The compact layout predicate hid the configured controls. |
| 1 combined-range dialog and 2 range statistics cases | The controls had moved into the Stats popover in `2ed497d`. Assertions now open the popover, exercise the selected field and preserve other values. |
| 5 schema cases | Expected widths and rectangle field inventory predated the approved precision changes in `2131085`, `735563e` and the middle-line control in `e615d21`. Assertions still verify the full requested defaults and fields. |
| 1 highlighter case | The outdated assertion was for brush and trendline widths. Highlighter 20 px preservation and its 30 px ceiling remain covered. |
| 3 Fibonacci interaction cases | A shared setup assertion used the previous 1 px connector default. The updated 0.75 px assertion exposes the gesture, anchor and level checks again. |
| 2 Fibonacci rendering cases | Expected text separation used a thicker legacy stroke. Standard and high DPI placement, unoutlined labels and the original x positions remain asserted. |
| 3 position appearance cases | `e00f124` moved controls into the line, stop and target palettes. Tests still verify default line styling, the available widths and independent opacity changes. |
| 3 template and settings cases | Width normalization changed for legacy templates. Tests still check field preservation and invalid-value rejection. |

### Verification and sample timings

TypeScript, zero-warning lint, standard and cloud builds, bundle budgets, library build and package-shape checks passed in Node 22. Chromium passed the 27 owner-enabled cases and the cloud smoke test. The long-duration soak was skipped. The hosted suite used isolated provider and Supabase fixtures. Its owner-switch, pending write, quota refusal, alert claim and acknowledgement tests use the same single-owner identity as the production contract.

The controlled sample used headless Chromium 156, a 1,440 × 900 viewport and on-host provider fixtures. It alternated baseline and candidate builds after an excluded warm-up. Chart readiness means the startup overlay cleared and the candle canvas was visible. Local commit measures a horizontal-line gesture from pointer entry to scoped Web Storage success. The acknowledgement clock starts when the outbox entry is stored. These fixtures do not estimate provider or Tokyo/Mumbai network performance.

| Metric | Samples per build | Baseline p50 / p95 | Candidate p50 / p95 |
| --- | ---: | ---: | ---: |
| Chart readiness | 12 | 2,247 / 3,109 ms | 2,192 / 2,667 ms |
| Drawing gesture to local commit | 36 | 36.9 / 117.2 ms | 40.3 / 92.0 ms |
| Queue entry to fixture acknowledgement | 36 | 10 / 55 ms | 9 / 41 ms |

The sample is too small to establish p99 or attribute differences to individual changes. Large mixed drawing sets, cached symbol switches, independent devices and live provider latency still need profiling.

With 1,200 mixed drawings, the Chromium fixture preserved all 1,200 original IDs through creation, undo, redo and reload. A source-mapped gesture profile attributed 1,501 of 3,442 samples to the chart's inline price formatter. Reusing one `Intl.NumberFormat` for each chart precision reduced an instrumented run of that workload from 11.54 s to 4.66 s for chart readiness and from 4.04 s to 0.88 s from tool selection through the observed local commit. Those are single-run stress measurements. Geometry and timezone conversion are still visible in the profile.

### Release and recovery

The cycle changes are application code and test fixes. It includes no database migration. Preserve the existing production deployment and browser keys while reviewing this candidate. Before release, require the complete GitHub CI job `Typecheck, lint, test, build` in Vercel Deployment Checks, verify a production-configuration candidate, and retain the previous Vercel deployment as a rollback target. This cycle leaves the previous build able to read the same data format and outbox keys.

The active project reports `ap-northeast-1` (Tokyo). A regional comparison needs authenticated acknowledgement and Realtime samples from the owner's network in Malda to an equivalent approved Mumbai fixture. No such fixture or end-to-end comparative sample was available in this cycle.

### Remaining engineering work

1. Replace drawing snapshots and staged operations with one IndexedDB transaction, including journal entries and a durable sequence. Validate legacy source bytes, retain an exportable recovery copy and handle old tabs during cutover.
2. Add server-side expected-base compare-and-swap and stable operation receipts under the owner policy. A disposable PostgreSQL probe confirmed that the existing trigger accepted a proposed revision 9 over a revision 3 tombstone from a writer assumed to have loaded revision 1. The legacy request carries no expected base. A commit-ordered change feed is also needed for incremental replication.
3. Continue profiling render and hit-test costs with large mixed collections, including unbounded drawing geometry and object-tree virtualization. Measure cached symbol switches and provider round trips using the same workload on each build.
4. Design the paper ledger and execution ownership together. The current four collections can commit separately, and local browser locks cannot coordinate independent devices. Apply the same distinction to cross-device alert claims and replay execution.
5. Complete integrity readback for the remaining domains, including persisted tombstones and stale results. Follow with provider lifecycle and persistent history work, then the shared Graphite Glass settings and panel primitives.
