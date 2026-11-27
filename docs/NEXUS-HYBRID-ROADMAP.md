# NEXUS Hybrid Workstation — Architecture and Release Plan

## Product direction
Retain the production left drawing dock, center chart, right watchlist and existing lower trading panels. A private analysis terminal should not trade chart space for decoration. NEXUS II is discontinued; all new work goes to main. Production domain: https://nexus-trading-workstation.vercel.app.

## Hybrid architecture
- Presentation: compact graphite shell, consistent settings, keyboard command center and restrained chrome-only motion.
- Workspace orchestration: Analysis, Focus and FX Overview, with bounded, persisted panel sizes. No remount of the main chart on mode changes.
- Market data: retain the configured live providers, existing fallback, cache and provider status hub. Label recent, aging, delayed, cached, disconnected and replay data separately; provider reachability alone does not prove instrument freshness.
- Chart/drawing engine: retain the existing chart renderer, drawing history, templates and pointer interaction system. Live settings preview remains separate from committed preferences.
- Persistence: local workspace layout, existing account-scoped cloud synchronization, durable outbox, acknowledgement/retry/recovery. Do not reset drawings, positions, session or local recovery queues as a side effect of styling.
- Identity: production owner authorization remains enforced. Persistent origin-scoped session with PKCE. Scrub consumed callback codes only after successful restoration.
- Reliability: a single startup overlay, root error boundary, guarded chunk reload per build and manual recovery. No continuous refresh, no cross-origin token transfer.
- Release: main → existing Vercel production Git integration → automatic domain assignment. Confirm deployed SHA and alias. Existing CI includes typecheck, lint, tests, bundle budget and cloud/library builds.

## Release A — implemented in source
- Searchable command palette (Ctrl/Cmd+K), existing actions only; no direct order execution from the palette.
- Three workspace modes using existing chart and overview paths.
- Validated layout migration, viewport clamps, pointer cancellation/cleanup, keyboard resizing, reset and persisted dimensions.
- Active quote-health indicator derived from actual timestamps and provider state; a 60-second age threshold is a heuristic, not a market-session model.
- Retain latest sync status for late-mounting consumers.
- Persistent storage check before sign-in, callback code removal after session restoration.
- Chunk recovery once per build/tab, disabled offline or when the guard cannot be persisted; root recovery screen.
- Pure layout and quote-health regression tests.

## Release B — verification before expanding
1. Validate latest Vercel build and permanent alias, then run the full existing CI pipeline.
2. Browser smoke: sign in and reopen same origin, keyboard and mouse command selection, reload saved layouts, resize/cancel, focus/overview, replay, chart settings live preview and cancel, drawing undo/redo, favorites reorder.
3. Test provider disconnect/reconnect, stale and delayed quotes, weekends and market closures, multiple tabs, cloud queue/retry and offline behavior. Verify no invented volume or prices.
4. Measure first-load gzip budget, chart update latency, startup time, crosshair frame time and memory after repeated symbol/timeframe switches. Record baseline before setting targets.
5. Audit position and volume-profile tools, independently compare calculated values against verified reference data.
6. Add deterministic browser tests and verify owner/RLS boundaries without using private production credentials in CI.

## Release C — substantial follow-on work
- Design token consolidation across legacy surfaces, custom accessible icon family, modular docking and optional saved layouts.
- Feed-level retry/failover improvements only after measuring existing behavior; no unlicensed feed integration.
- Data-quality checks for gaps, out-of-order ticks, symbol mapping and stale quotes, plus measured connection diagnostics.
- Safe workspace export/import limited to non-secret preferences and layouts, then explicit opt-in account-scoped cloud layout sync.
- Expand drawing-tool numerical and interaction tests and alert/replay lifecycle tests.
- Add release-gate policy based on passing tests and explicit recovery criteria, not just a Vercel READY status.

## Non-goals
No replacement of the production chart engine, no automatic trading, no auth bypass, no new production URL, no new branch, no disabling user storage or clearing data. No claim of live browser verification until actually performed. Branch deletion requires GitHub UI or git push --delete if the connector does not expose delete-ref.


## Codex handoff — sustainable implementation protocol

### P0: Establish the actual baseline
- Work in a local checkout of main; inspect git status and existing instructions first. Preserve unrelated edits. Read the latest source, not just this roadmap or a prior chat report.
- Build and run locally before modifying anything. Record the baseline typecheck, lint, unit/integration tests, browser tests, bundle size and observed UI behavior. Distinguish existing failures from regressions.
- The last known deployment attempt for liquid-glass commit 47d8adfda010f244d5cf29858c9402918e906fd2 was rejected with Vercel 402, api-deployments-free-per-day (100/day). At that check the permanent domain served f36c1275a4bed96fd87cd15ed2f645425eff1a96. Recheck current main HEAD and production alias; these are historical observations, not permanent state. Do not mistake missing deployment for a CSS defect.
- Keep main as the sole active development branch, without merging main2. If cleaning obsolete refs, verify their identities and check for unique work first; the owner explicitly requested deletion of main2 and fix/drawing-tool-settings, not unrelated branches or tags.

### P1: Complete the hybrid foundation before feature expansion
- Exercise all command-palette actions and modes; verify accurate keyboard focus, Escape, shortcuts, chart viewport preservation, saved preferences, and no accidental order placement. Keep the actual chart renderer responsive behind modeless settings.
- Consolidate overlapping hosted CSS rules into a small semantic token system. The desired look is dark neutral liquid glass, not blue-tinted dashboards, excessive blur or neon. Preserve user-selected chart colors and light mode. Verify computed styles, contrast, panel sizing, portal inheritance and screenshots at several viewport sizes. Avoid animating chart geometry or filtering the chart canvas.
- Audit repeated render/subscription paths using React Profiler and browser performance traces. Batch high-frequency updates only where safe; preserve every necessary tick/candle for calculations. Measure before and after. Avoid new dependencies unless justified.
- Check local session renewal, canonical hostname, offline recovery and account-scoped Supabase sync. Never bypass owner authorization, weaken RLS, expose tokens, or clear user data to fix a session issue. Test with isolated test accounts and fixtures.

### P2: Correctness and trading integrity
- Prioritize the known incomplete fixed-range and anchored volume-profile tools. Audit geometry, price binning, volume conservation, range endpoints, interval changes, missing data, rendering and persistence. FX tick volume is not centralized exchange volume; if volume is unavailable, clearly mark unsupported rather than fabricate it. Use deterministic fixtures and reference calculations. Respect upstream licenses.
- Validate live/cached/delayed/replay status against actual active-symbol timestamps and trading sessions; distinguish closed markets from connection failures. Test gaps, duplicate/out-of-order ticks, provider switches and reconnection. No invented data or unlicensed sources.
- Regression-test chart settings live preview, Cancel/Apply, active crosshair outside modeless settings, all eight resize handles, double-click object movement, favorite toolbar rearrangement/persistence, multi-add search, delete-button hover and alert dismissal. Verify alert audio continues until manually dismissed where browser policy permits; expose blocked audio state instead of falsely claiming sound is playing.
- Preserve paper-trading isolation. Test risk/position math, replay isolation, alerts and order confirmation with fixtures. Never execute real trades as part of development or testing.

### P3: Release discipline and definition of done
- Accumulate coherent changes locally. Use a single reviewed release commit or one batched push to main after checks, rather than one remote commit per file. Do not trigger duplicate deployments, bypass daily quotas or change billing settings. If quota remains exhausted, leave the tested release ready locally/committed and report the blocker.
- Run npm ci, npm run typecheck, npm run lint -- --max-warnings=0, npm run test, npm run build:cloud, npm run check:size, npm run build:lib, npm run check:package, and configured Playwright tests against the correct build. Preserve existing CI; do not relax thresholds or disable tests merely to turn the build green.
- Record baseline and final metrics for startup, p95 interaction/frame latency, symbol/timeframe switching, memory growth and compressed initial payload. Report measured numbers and methodology; never claim a performance improvement without evidence.
- Review the complete diff and data migration implications. Make changes reversible; document a known-good commit and safe rollback path. Do not force-push main or delete production deployments.
- Verify a READY deployment of the exact intended commit, the short production domain alias, and its served build marker. Confirm actual authenticated browser behavior separately. If any check is unavailable, say which and why. A successful compilation alone is not a successful product release.
- Deliver a concise report: implemented systems, changed files, test commands/results, screenshots where possible, measured performance, unresolved bugs, release SHA and domain status. Keep this roadmap updated with completed vs remaining work, and distinguish planned features from implemented ones.
