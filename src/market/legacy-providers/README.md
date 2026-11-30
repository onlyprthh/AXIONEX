# Legacy providers — quarantined, not deleted

These market-data providers were the pre-relay feed set. They are archived
here, intact, so nothing is lost — but **nothing in the live app imports
them**. The live path is `src/market/feeds/tvRelayAdapter.ts` (primary,
`@mathieuc/tradingview` via the standalone `tv-relay-server`) with Deriv
(`src/market/feeds/deriv.ts`) kept as the FX failover.

| File | Why it was quarantined |
| --- | --- |
| `biquote.ts` | SignalR bridge feed; noisy failover chatter, MT5-broker indicative prices |
| `bybit.ts` | Poll/websocket crypto feed; blocked from many cloud IPs, warning-heavy |
| `binance.ts` | Crypto-only spot feed; jurisdiction-blocked in places, redundant with the relay |
| `coinbase.ts` | 2 s REST polling, crypto-only |
| `kraken.ts` | 2 s REST polling, crypto-only, 720-candle cap |
| `okx.ts` | 2 s REST polling, crypto-only |
| `yahoo.ts` | Unofficial API, frequent HTTP 429 rate-limits, 15-min delayed on some venues |
| `tradingview.ts` | Superseded by the relay: same `@mathieuc/tradingview` library, but routed through the Vite dev middleware / Vercel serverless bridge instead of the standalone relay server |

## Rules

- **Disabled by default.** `src/adapter/live.ts` only constructs
  `tvrelay` and `deriv`. `src/market/config.ts` no longer lists these ids
  in `KNOWN_PROVIDERS`, so a stale `VITE_DATA_PROVIDERS` value naming one
  of them logs an explicit warning and is ignored.
- **Backup servers.** These providers are the failover pool for the
  "Backup servers" switch in the Market Monitor (`src/market/
  backupFailover.ts`): when the TV relay is down and the switch is on,
  the composite falls back to Deriv first (`src/market/feeds/deriv.ts`,
  same TradingView ids as the relay). The providers in THIS folder are
  NOT wired into that switch yet — they are the reserve for a later
  agent: to add one as a backup, move it out of this folder
  deliberately, re-register it in `src/adapter/live.ts` and
  `src/market/config.ts`, and restore its manifest entry in
  `src/market/feeds/manifest.ts` (as a `BACKUP_MANIFESTS` entry, never
  in the live list).
- **Tests still cover them.** The unit tests in `src/__tests__/` import
  these files from this folder, so the archive stays compiling and its
  behaviour stays verified.
- **No live price ticks go to Supabase, ever** — that rule applies to the
  relay adapter as well; Supabase remains auth / drawings / templates /
  journal autosave only.
