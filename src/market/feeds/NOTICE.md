# Third-party notices — TradeX feed logic

The feed providers under `src/market/feeds/` adapt the market-data logic of
TradeX ("TradeX (The Open Source TradingView)", https://github.com/saifullahshafin/open-source-tradingview),
cloned 26 Nov 2026 at `bba86b9`:

- `hub/feeds/base.py` — `resample()` (ported to `bars.ts`), the poll-stream
  pattern (REST-only sources poll history every 2 s), the plugin contract
  (`MANIFEST`, `symbols()`, `history()`, `selftest()`, optional `stream()`).
- `hub/feeds/coinbase.py`, `kraken.py`, `okx.py` — the public REST endpoints,
  candle shapes, timeframe maps and symbol lists.
- `hub/server.py` — the Binance / Bybit / Deriv history + streaming logic
  (REST klines, websocket trade/tick streams, Deriv `ticks_history` /
  `active_symbols` / `ticks` calls, Bybit `instruments-info` symbol loading).
- `hub/symbol_search.js` — Symbol Search behaviour (60/page, paging on
  scroll, 70 ms debounce, sequence numbers dropping stale answers, recent
  symbols, per-source badges, footer hints).

TradeX is licensed **AGPL-3.0-only** — the full text is in this repo at
`licenses/AGPL-3.0-only.txt` (identical to TradeX's `LICENSE`). This
project is private / personal use and is not distributed; the adaptation is
recorded here rather than silently copied, and no TradeX licence or notice
has been stripped. The chart engine itself (lightweight-charts) and the rest
of this repository keep their own licences — see the repo root `NOTICE` and
`LICENSE`.
