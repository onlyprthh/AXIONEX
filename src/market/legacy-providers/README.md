# Legacy providers — quarantined, not deleted

These market-data providers were the pre-relay feed set. They are archived
here, intact, so nothing is lost — but **nothing in the live app imports
them**. The live path is `src/market/feeds/tvRelayAdapter.ts` (primary,
`@mathieuc/tradingview` via the standalone `tv-relay-server`) with Deriv
(`src/market/feeds/deriv.ts`) kept as the FX failover.

Restored 1 Dec 2026 (Prtha's order, "other providers are missing from
backup"): Biquote, Binance, Bybit, Coinbase, Kraken and OKX moved back
to `src/market/feeds/` as BACKUP-only providers — they serve only while
Backup servers are the active feed, never alongside the relay. What
remains here are the two that cannot serve in the cloud as configured:

| File | Why it stays quarantined |
| --- | --- |
| `yahoo.ts` | Unofficial API, frequent HTTP 429 rate-limits, 15-min delayed on some venues — and its bridge route (`/api/market/yahoo/chart`) has no Vercel rewrite, so the client gets a 404 |
| `tradingview.ts` | Superseded by the relay: same `@mathieuc/tradingview` library, but routed through the Vite dev middleware / Vercel serverless bridge instead of the standalone relay server — and the bridge needs an owner session plus `VITE_TV_NATIVE_BRIDGE=1`, neither set on the deployment |

## Rules

- **Disabled by default.** `src/adapter/live.ts` only constructs
  `tvrelay` plus the backup providers (Deriv, Biquote, Binance, Bybit,
  Coinbase, Kraken, OKX — gated, never live). `src/market/config.ts`
  no longer lists any of these ids in `KNOWN_PROVIDERS`, so a stale
  `VITE_DATA_PROVIDERS` value naming one of them logs an explicit
  warning and is ignored.
- **Backup servers.** These providers are the failover pool for the
  "Backup servers" switch in the Market Monitor (`src/market/
  backupFailover.ts`): when the TV relay is down and the switch is on,
  the composite falls back to Deriv first (`src/market/feeds/deriv.ts`,
  same TradingView ids as the relay), then Biquote for FX/metals/crypto
  and the crypto venues for their ids. The providers in THIS folder are
  NOT wired into that switch — they are the reserve for a later
  agent: to add one as a backup, move it out of this folder
  deliberately, re-register it in `src/adapter/live.ts` and
  `src/market/config.ts`, and restore its manifest entry in
  `src/market/feeds/manifest.ts` (as a `BACKUP_MANIFESTS` entry, never
  in the live list). Restoring one also needs its bridge route (Yahoo)
  or its auth/flag (TradingView bridge) — see the table above.
- **Tests still cover them.** The unit tests in `src/__tests__/` import
  these files from this folder, so the archive stays compiling and its
  behaviour stays verified.
- **No live price ticks go to Supabase, ever** — that rule applies to the
  relay adapter as well; Supabase remains auth / drawings / templates /
  journal autosave only.
