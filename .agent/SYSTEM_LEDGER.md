# Axionex System Ledger
Baseline: 387f23b9c58415e1a6021986cbfcde1a311a75f6 | 2026-11-30 | branch autonomous/hardening-20261130
Status: initial audit, NOT production-hardened. Existing ledger and .lastest updated.md returned 404 on baseline.

## System Map
- Private GitHub onlyprthh/TradingView; main baseline; recursive tree 604 entries. React 19, Vite 6, TS, Zustand, React Query, Lightweight Charts 4.2, Zod. Node 22. Entry points src/main.tsx, Root.tsx, Workstation.tsx, pages/TradingPage.tsx.
- Market feeds src/market/{feeds,providers}, server/market-bridge.ts, API api/market-tv.ts (owner auth, GET, action allowlist, timeouts). Vercel VITE_TV_NATIVE_BRIDGE=1 npm run build:cloud; dist; chart rewrites. Vercel axionex project latest deployment READY production; current commit Vercel status success.
- Chart panels ChartPanel/ParallelChartPane, drawing hooks/manager/renderers/settings schema; workspace-layout, warm-panels, series-sync, chart prefs. Persistence services supabase, realtime, revisions, persistence, syncRecovery, paperSync; inspect all flows next.
- Supabase TradingView project sgnnvnvejarygpzydaqk, ap-northeast-1, ACTIVE_HEALTHY, Postgres 17. Public tables alerts, chart_preferences, chart_templates, drawings, indicator_settings, journal_entries, paper_accounts, paper_history, paper_orders, paper_positions, replay_configs, replay_profiles, watchlist_favorites, watchlists, workspaces. Catalog confirms RLS enabled for 15/15, no anon/public policies, restrictive authenticated owner-only ALL policy on 15/15. Policy metadata is not a behavioral test; RPC, storage, grants, realtime and service-role scope still to audit. 7 migration files in repo. No production SQL writes.
- CI .github/workflows/ci.yml: install, typecheck, lint, Vitest, builds, size, browser, disposable Postgres, library/package. Last 5 main runs failed. Baseline run 46304782485: npm ci/typecheck/lint pass; 29 failed, 1429 passed, 2 skipped of 1460; 9 failed files; later gates skipped. Vercel succeeded separately.

## Active Backlog (Prioritized P0 -> P3)
- P0-01 Release verification not enforced: production READY while baseline CI fails, main protected=false, rulesets endpoint 403 plan restriction. Confirm deployment checks; block merge/release until full gates green.
- P1-01 Candidate committed 9e710f9, verification pending. Chunk recovery regression: two existing tests fail because stub window lacks dispatchEvent after new pre-reload flush behavior. Repair harness and assert flush-before-reload without suppressing the event or changing production recovery.
- P1-02 Drawing width normalization truncates user-selected widths globally to 1px except highlighter. Many CI failures from changed defaults and clamping; distinguish intentional thin defaults from destructive loss of existing explicit styles. Review product contract and all render/persistence layers before changing.
- P1-03 Drawing settings coordinate edits failing: trendline, curve, rectangle anchor update expectations. Trace shared schema/dialog/manager; separate changed behavior from bugs.
- P1-04 Drawing settings accessibility/controls: range/position/rectangle tests cannot find labels; inspect actual controls before restoring contracts.
- P1-05 Biquote health contract drift: tests expect stale/closed false and allowStale=false; provider returns reachable cached status using allowStale=true. Distinguish reachability from freshness; do not label stale quotes live.
- P1-06 Fibonacci interaction/rendering mismatches (stroke defaults, label y positions); review intended visuals, don't simply weaken expectations.
- P1-07 Template collision: saveTemplate replaces matching name+tool without matching long/short side, while getTemplatesFor filters by side. Verify delete/apply callers and test side-specific names.
- P1-08 Multi-chart isolation, drawing sync, undo, durable persistence (owner-reported; reproduce, not yet confirmed at baseline).
- P2-01 Supabase performance advisor reports 3 unused indexes (workspaces_user_updated_idx, replay_configs_user_updated_idx, chart_preferences_user_deleted_idx). Observe actual workload before removal; no destructive migrations.
- P2-02 CI action refs are mutable v4 tags in both workflows; pin reviewed SHAs, disable persisted credentials if no write needed, align production cloud build flag.
- P2-03 Audit API request budgets, cache boundaries, provider lifetimes, DB grants/RPC/storage, preview environment isolation, runtime secret handling.
- P3-01 Supabase advisor leaked-password protection disabled; determine auth provider exposure and plan availability before changing.
- P3-02 Full system coverage audit still incomplete; identify architectural bottlenecks with profiling.

## Completed & Verified Log
| ID | Issue | Root Cause | Files Changed | Verification Command + Result | Commit Hash |
| --- | --- | --- | --- | --- | --- |
| AUDIT-00 | Baseline mapping | Missing persistent ledger | .agent/SYSTEM_LEDGER.md | GitHub tree/CI logs and read-only Supabase catalog/advisors; baseline CI failed | Ledger initialization commit (see git history) |

## Deferred / Owner-Gate Queue
- Production migration, destructive SQL, main merge, release/promotion, secrets/DNS/billing changes.
- GitHub private rulesets endpoint returned 403 (plan constraint); do not make repository public or upgrade plan autonomously.
- Local container cannot resolve github.com and has no repo checkout or GitHub CLI. Remote GitHub connector can read/write branch; full verification requires GitHub Actions PR CI. Do not mark candidate fixes verified until checks complete. No production deployment requested.
- P1-01 candidate 9e710f9a8e8cb38d41f6bb4d12ab641abee6e81b changes src/__tests__/chunk-recovery.test.ts only: stub dispatchEvent, assert correct event name, order before reload, no duplicate/blocked dispatch. Await full CI; not verified or closed.
- Next: P0-01 verification discipline; run PR CI and investigate remaining failures. Do not treat Vercel READY as CI pass.
