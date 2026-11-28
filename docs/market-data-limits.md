# Market-data limits on the hosted build

What the cloud (Vercel) build can and cannot show, and why. The local
dev/preview build is different: it has the Vite market bridge, so the
Yahoo and TradingView fallbacks work there.

## What is live on the hosted build

| Instruments | Source |
| --- | --- |
| EURUSD, GBPUSD, USDJPY + other FX pairs, XAUUSD/XAGUSD and other metals, BTCUSD/ETHUSD and other crypto | **Deriv** (primary, browser WebSocket) with **Biquote** as failover |
| Crypto spot (BTCUSDT, ETHUSDT, …) | Bybit / Binance / Coinbase / Kraken / OKX (browser REST + streams) |

Biquote is a Deriv **failover, never the primary**: Deriv is tried first
for every FX/metals/crypto symbol, and the composite only reaches
Biquote when Deriv throws or answers empty.

## Biquote provenance — read before trusting a price

- Every Biquote quote **served here** (FX, metals, crypto) comes from a
  single MT5 broker CFD feed ("MetaTrader 5 (Broker 1)"). It is NOT
  exchange data, NOT exchange-licensed data, and NOT tradable here.
  Biquote as a service **aggregates** third-party sources (broker feeds,
  crypto/derivatives venues, public dealer rates — see its Terms of Use),
  so other Biquote instruments may come from other sources. Prices are
  **indicative**: they may be delayed, interrupted, incomplete or wrong,
  and use may also be subject to the original sources' terms. There is
  no SLA. The strip tooltip and the feed manifest say so.
- **OHLC history is partly bootstrapped from Yahoo Finance** (Biquote's
  own docs say so). Bars are mid-price; `volume` is always 0 for FX and
  is shown as N/A, never 0.
- History is a **rolling window, not an archive**: newest 300 M1, 288
  M5, 192 M15/M30, 168 H1, 180 H4, 500 D1 bars. Deep scrollback returns
  fewer bars; the chart shows what exists, never padded or fabricated
  bars.
- Live the server returns one bar over the documented window when
  over-asked (301 M1 / 289 M5 / 193 M15 / 169 H1 for `limit=500`,
  observed 27 Nov 2026) — the prepended open bar. The `/api/active`
  catalogue returned 701 rows on the same day vs the documented "~280
  quote at any moment"; the app does not use that endpoint for pickers,
  so the number does not affect the chart.
- Free use is allowed by Biquote's Terms of Use
  (https://biquote.io/terms.html, updated 30 Sep 2026): display and
  caching in your own product are fine; reselling/redistributing the raw
  feed, or presenting it as exchange-licensed data, is not. No key, no
  signup, no SLA. 15,000 req/min per IP; the SignalR stream is
  unmetered.
- A closed market returns its last price with `marketState: "closed"`.
  That renders as "market closed — last price", never as live. A quote
  older than 5 minutes is stale, never live.
- Status honesty: **Online means a live stream** (live SignalR ticks
  for Biquote, a live WebSocket for Deriv). A feed that is merely
  reachable by a REST probe reads **Cached** — it is answering, but no
  live stream is behind the price. The health runner never overwrites
  a stream-owned state (see `src/market/feeds/health.ts`).
- Failover is **first-load-only**: once Deriv has served a symbol,
  the composite pins that venue so histories are never spliced across
  venues. If Deriv drops mid-session the chart keeps Deriv's last
  candles, ticks stop, and the chip reads "Reconnecting" / "No recent
  quote" — Biquote does not silently take over mid-session. (An
  unpin-on-proven-death path was not implemented in this cycle; it
  needs owner approval.)
- Only ~280 of ~1,700 catalogue instruments quote at any moment, so
  Biquote is never used to build symbol pickers. Its symbol universe
  here is Deriv's FX/metals/crypto list; 13 of Deriv's 20 crypto pairs
  were not quoting on Biquote at the last live check (27 Nov 2026) —
  those fail over cleanly with a 404 instead of returning junk.

## Deriv daily-history depth — under investigation (28 Nov 2026)

A 1d load of 2,000 requested bars has been observed returning only 260
bars. The history walker used to stop at the first short page, so a 260
could have been an internal defect; the walker now continues past short
pages, uses parallel exact windows for deep loads, and records a stop
reason per walk (`ended-empty-page` = the provider returned no older
bars). Whether Deriv itself retains only ~260 daily bars (~1 year of
trading days) for FX underlyings is **not yet proven live** — Deriv
documents that a "license limit" can truncate history but publishes no
number, and Deriv is unreachable from the test VM. The opt-in live probe
(`src/__tests__/deriv-live.test.ts`, `NEXUS_DERIV_LIVE=1`, Prtha's
machine) records count / oldest / newest / elapsed per instrument; until
it runs, treat 260 as "observed, cause under investigation", not as a
confirmed Deriv limit. Biquote cannot rescue a 1d shortfall: its 1d
rolling window is 500 bars and failover is first-load-only with venue
pinning, so a Deriv 260 stays a 260 — never splice venues to fill it.

### DerivHistoryPool — not adopted in this cycle

Branch `fix/market-history-recovery` adds a `DerivHistoryPool` (3
independent history sockets) plus a resume cache. It was **not** adopted
here: the branch is unmerged, and the pool depends on that branch's
socket-layer and catalogue-staleness changes, which are not in this
tree. Deep history instead runs as 3 concurrent RPCs on the existing
multiplexed socket (main's design), with per-page deadlines so a slow
history page cannot stall live ticks — covered by a unit test in
`src/__tests__/deriv-history-short-page.test.ts`. Adopting the pool
needs its own merge review.

## What has no authorized free browser path on the hosted build

**US stocks, indices and futures have no authorized free browser path
on the hosted build.** They only work in local dev/preview via the Vite
bridge (Yahoo / TradingView fallbacks). On the hosted build the
watchlist shows no INDICES / STOCKS / FUTURES sections, and that gap is
deliberate — not a bug to paper over.

Why each candidate failed (verified, not assumed):

- **Yahoo Finance** — needs a cookie + crumb the browser cannot get
  (CORS-blocked); only reachable through the local Vite bridge, which
  does not exist on Vercel. Stays excluded in cloud mode.
- **TradingView** — the unofficial client needs a websocket `Origin`
  header a browser cannot set; only reachable through the local Vite
  bridge. Stays excluded in cloud mode.
- **Twelve Data** — free tier is "internal non-display usage" only,
  800 credits/day, websocket is paid. Cannot be displayed.
- **Tiingo** — no CORS; needs a server.
- **Finnhub** — verified dead for FX on 25 Nov 2026: the free key
  returns 403 on every forex endpoint. No FX access at all on free.
- **TrueFX** — live feed is $4,950/month; the free tier is
  history-only.
- **Dukascopy** — no live API; history-only.
- **Stooq** — no CORS, bot-gated.
- **Alpha Vantage** — 25 requests/day; unusable as a feed.

## Rules this documents

- Never silently switch providers: an explicit provider prefix is a
  broker pick, and the composite never substitutes another venue's
  price under it.
- Never present a price as exchange-licensed, official or tradable
  unless its source actually is.
- Never fabricate market data: no invented prices, no padded history,
  no stale price presented as live, no zero volume presented as real.
- Never bypass auth, subscriptions or entitlements to reach a feed.
