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
