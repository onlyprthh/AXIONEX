# tv-relay-server

Standalone TradingView relay for the Onlyprthh workstation. It speaks
`@mathieuc/tradingview` (`Mathieu2301/TradingView-API` v4) on one side and
plain HTTP + WebSocket on the other, so the frontend never needs a
websocket `Origin` header and Render can deploy it without building the
frontend.

## Run locally

```bash
npm install
npm run dev        # tsx watch on :8787
```

## Endpoints

| Route | Purpose |
| --- | --- |
| `GET /health` | `{ status: "ok", uptime }` — Render health check (UptimeRobot keep-alive) |
| `GET /symbols?q=BTC&type=crypto` | TradingView symbol search |
| `GET /symbol?symbol=BINANCE:BTCUSDT` | Symbol info (sessions, price scale, type) |
| `GET /quotes?symbols=FX:EURUSD,FX:XAUUSD` | Last price / day stats |
| `GET /history?symbol=…&timeframe=15m&range=500` | OHLCV bars, oldest first, `time` in Unix seconds |
| `WS /stream` | `subscribe` / `unsubscribe` per symbol+timeframe; pushes `{ type: "bar", … }`; 25 s ping/pong heartbeat |

Timeframes accept the app form (`1m`, `15m`, `1h`, `4h`, `1d`, `1w`, `1M`)
and TradingView's bare-minute form (`15`, `60`).

## Environment

| Var | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | Listen port (Render sets this) |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://localhost:4173,https://*.vercel.app` | Comma list; `*` allows all. Wildcards like `https://*.vercel.app` supported |
| `TV_SESSION` | — | Optional TradingView `sessionid` cookie for account entitlements |
| `TV_SIGNATURE` | — | Optional TradingView `sessionid_sign` cookie |
| `TV_RELAY_SECRET` | — | Optional shared secret (B-001). When set, the relay accepts it as the `X-Relay-Secret` header (REST) or an `{"type":"auth"}` message (WS) and rate-limits unauthenticated traffic. Nothing is rejected for lacking it until enforcement is flipped on |
| `TV_RELAY_ENFORCE_AUTH` | — | Set to `1` (with `TV_RELAY_SECRET` set) to reject unauthenticated TV-backed requests and WS subscribes. Separate follow-up step, only after the app is confirmed sending the secret |
| `NODE_ENV` | — | `production` on Render |

Without `TV_SESSION` the server runs in anonymous public mode: it works
out of the box, with delayed / limited intraday history. Never commit
session values; on Render they are `sync: false` env vars in `render.yaml`.

## Deploy

`render.yaml` at the repo root deploys this folder as a free web service in
Singapore with health check path `/health`. The frontend reads its URL from
`VITE_TV_RELAY_URL` (see `.env.example`).

## Design notes

- **One chart session per symbol+timeframe.** Subscriptions are
  ref-counted: many browser tabs subscribing to the same key share one
  `chart.setMarket()` session; `chart.delete()` runs when the last
  subscriber leaves.
- **No data is stored.** Bars are broadcast and forgotten; nothing is
  written to disk, to Supabase, or anywhere else.
- **Volume is never invented.** Bars without volume omit the field instead
  of reporting `0` — the chart shows N/A.
