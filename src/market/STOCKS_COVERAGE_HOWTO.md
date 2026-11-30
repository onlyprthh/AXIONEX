# Stocks / indices / DXY coverage — HOWTO (future work, NOT wired in)

> Status: NOT implemented, on purpose. The owner is a forex + crypto +
> XAUUSD trader and does not need stocks. Do NOT wire any of this in
> unless the owner explicitly asks for it. This note exists so that when
> he does ask, any agent scanning the codebase finds the whole process
> written down here, next to the provider code.

## Why they are blank in Backup mode

The backup feed has 7 providers, in failover order:
deriv, biquote, binance, bybit, coinbase, kraken, okx.

- deriv — forex pairs + metals (XAUUSD) + crypto
- biquote — forex pairs + metals (XAUUSD)
- binance, bybit, coinbase, kraken, okx — crypto only (BTC/ETH/SOL ...)

None of the 7 carries stocks (AAPL, MSFT, NVDA), indices (SPX, NDX)
or DXY. Those only exist in TradingView's own data, served through
the relay (tvRelayAdapter). So in Backup mode there is simply no
source for them, and the app leaves them honestly blank instead of
inventing prices. In Backup mode 10 of 16 watchlist rows price
(7 FX/metals + BTC/ETH/SOL); the 6 blank ones are AAPL, MSFT, NVDA,
SPX, NDX, DXY.

Dukascopy, Tiingo, Twelve Data, Finnhub and TrueFX never existed as
in-app providers — there is nothing to restore there. (Finnhub's free
key has no forex entitlement anyway — verified 403 on forex, 25 Nov
2026 — and OANDA is blocked for India, so never re-add OANDA.)

## Route A — Yahoo bridge (preferred, no login needed)

Yahoo Finance has free quote/history data for all six: AAPL, MSFT,
NVDA, ^GSPC (SPX), ^NDX (NDX), DX-Y.NYB (DXY).

1. The app already has a Yahoo route at `/api/market/yahoo/chart`,
   but it has NO Vercel rewrite, so it 404s. Add the rewrite (or a
   serverless function) that proxies `/api/market/yahoo/*` to
   Yahoo's chart API.
2. Add a Yahoo provider to the backup provider list, AFTER the
   crypto providers in failover order, serving only the six symbols
   above. Map the symbols: AAPL -> AAPL, MSFT -> MSFT, NVDA -> NVDA,
   SPX -> ^GSPC, NDX -> ^NDX, DXY -> DX-Y.NYB.
3. Keep providers independent: each provider's variant is its own
   row with its own label, exactly like the search-variants fix
   (fix/provider-independent-search, main ab01d0d). Never collapse
   variants, never force a symbol into one provider.
4. TV and backup stay MUTUALLY EXCLUSIVE — never both online at the
   same time. The Backup servers toggle alone chooses the feed.
5. Verify live on a Preview first: all six rows price and tick in
   Backup mode, and the TV side is untouched. Never fabricate a
   price. Merge only on the owner's explicit order.

## Route B — TV bridge (needs the owner's TradingView session)

The native TradingView bridge code is quarantined in
`src/market/legacy-providers/` (tradingview.ts). It serves stocks,
indices and DXY from TradingView itself.

1. Set `VITE_TV_NATIVE_BRIDGE=1` and provide the owner's logged-in
   TradingView session (`TV_SESSION` / `TV_SIGNATURE` — currently
   intentionally EMPTY in the Render config, public unauthenticated
   mode). The session is the owner's: only he signs in, never sign
   up or use credentials on his behalf.
2. Un-quarantine the bridge and wire it as a backup provider for
   the six symbols only — it must NOT become the main feed and must
   NOT bypass auth, subscriptions or entitlements.
3. Same rules as Route A: independent variants, mutually exclusive
   feeds, live Preview verification, merge only on his order.

## Standing rules that apply to this work

- Never fabricate market data (no invented prices, no zero volume
  presented as real — unavailable volume is N/A, never 0).
- Never touch Supabase data (`public.drawings`,
  `public.chart_preferences`) — his drawings and drawing settings
  must never be lost.
- Ask "how does TradingView work?" whenever uncertain — go to live
  TradingView and check; do not guess.
- `.env.local` must NEVER be committed.
- Push a branch only; merge into main only on the owner's explicit
  say-so.
