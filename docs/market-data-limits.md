# Market-data limits on the hosted build

What the cloud (Vercel) build can show and where verification is still open.
Local dev and preview retain a Vite bridge for explicitly configured legacy
providers. The default configuration uses direct providers. Yahoo and
TradingView require independently authorized use of their data.

## What is live on the hosted build

| Instruments | Source |
| --- | --- |
| EURUSD, GBPUSD, USDJPY + other FX pairs, XAUUSD/XAGUSD and other metals, BTCUSD/ETHUSD and other crypto | **Deriv** (primary, browser WebSocket) with **Biquote** as failover |
| Crypto spot (BTCUSDT, ETHUSDT, …) | Bybit and Binance (browser REST and streams), Coinbase Exchange, Kraken and OKX (browser REST with exchange-timestamped recent trade polling) |

With the default provider order, FX, metals and supported crypto try
Deriv first. Biquote can serve an initial request when Deriv throws or
answers empty. The explicit Biquote-only configuration opens EURUSD and
seeds the four principal FX and metals pairs.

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
- During SignalR recovery, Biquote polls in batches while continuing
  to retry the hub. The adapter keeps retained symbols subscribed and
  releases dropped symbols.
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

## What has no authorized free browser path on the hosted build

**US stocks, indices and futures have no authorized free browser path
on the hosted build.** The local Yahoo and TradingView bridge adapters
remain opt-in for independently authorized users. On the hosted build the
watchlist shows no INDICES / STOCKS / FUTURES sections, and that gap is
deliberate — not a bug to paper over.

Why each candidate failed (verified, not assumed):

- **Yahoo Finance** — needs a cookie + crumb the browser cannot get
  (CORS-blocked); only reachable through the local Vite bridge, which
  does not exist on Vercel. Stays excluded in cloud mode.
- **TradingView** — the unofficial client needs a websocket `Origin`
  header a browser cannot set; only reachable through the local Vite
  bridge. TradingView restricts automated access to its undocumented
  endpoints without written authorization. Stays excluded in cloud mode.

The previous open-session Chromium test streamed the three FX
instruments and recovered after a forced reconnect from loopback.
A new production-origin probe verified discovery and historical candles
and ticks for EURUSD, GBPUSD, USDJPY and XAUUSD. Both connections reported
closed markets. Keep `VITE_DERIV_TRANSPORT=public` an explicit choice
until live streaming from the deployed origin is verified during an
open session, including gold.

Coinbase Exchange, Kraken and OKX mark recent-trade REST polling as
**Cached** and use the exchange's actual event time. Candles are used
for chart history. Stale and out-of-order trades never enter the quote
path. The Coinbase Exchange and Kraken endpoints responded from the
production origin. OKX reachability is open after a timeout.
[Coinbase Exchange ticker](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-ticker) · [Kraken recent trades](https://docs.kraken.com/api-reference/market-data/get-recent-trades) · [OKX recent trades](https://www.okx.com/docs-v5/en/#rest-api-market-data-get-trades)

Other reviewed sources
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
