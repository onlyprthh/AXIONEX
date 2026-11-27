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

- Every Biquote quote comes from a **single unnamed MT5 broker CFD
  feed** ("MetaTrader 5 (Broker 1)"). It is NOT exchange data, NOT
  aggregated data, NOT exchange-licensed data, and NOT tradable here.
  The strip tooltip and the feed manifest say so.
- **OHLC history is partly bootstrapped from Yahoo Finance** (Biquote's
  own docs say so). Bars are mid-price; `volume` is always 0 for FX and
  is shown as N/A, never 0.
- History is a **rolling window, not an archive**: newest 300 M1, 288
  M5, 192 M15/M30, 168 H1, 180 H4, 500 D1 bars. Deep scrollback returns
  fewer bars; the chart shows what exists, never padded or fabricated
  bars.
- Free use is allowed by Biquote's Terms of Use
  (https://biquote.io/terms.html, updated 30 Sep 2026): display and
  caching in your own product are fine; reselling/redistributing the raw
  feed, or presenting it as exchange-licensed data, is not. No key, no
  signup, no SLA. 15,000 req/min per IP; the SignalR stream is
  unmetered.
- A closed market returns its last price with `marketState: "closed"`.
  That renders as "market closed — last price", never as live. A quote
  older than 5 minutes is stale, never live.
- Status honesty: the provider reports **Online only on live SignalR
  ticks**; while it serves via the REST poll fallback it reports
  **Cached**. One caveat: the shared health runner
  (`src/market/feeds/health.ts`) reports any feed whose selftest probe
  answers as Online, so a reachable Biquote can read Online on the
  strip from its REST probe even while its hub is down — the same rule
  applies to every other selftest feed (Coinbase, Kraken, OKX). The
  strip tooltip shows the probe message, so the two are
  distinguishable; the provider itself never claims Online without a
  live hub connection.
- Only ~280 of ~1,700 catalogue instruments quote at any moment, so
  Biquote is never used to build symbol pickers. Its symbol universe
  here is Deriv's FX/metals/crypto list; 13 of Deriv's 20 crypto pairs
  were not quoting on Biquote at the last live check (27 Nov 2026) —
  those fail over cleanly with a 404 instead of returning junk.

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
