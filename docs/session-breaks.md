# Session Breaks

TradingView-style vertical separators at the start of every trading session,
with weekday labels centred below each day's candles — the owner's reference
image (`~/workspace/user/media_library/image/image-29e820fc.png`): dashed
slate-grey lines spanning the full pane height at each day boundary, weekday
name (Monday, Tuesday, Wednesday) centred below each day's candles.

## What was built

- `src/lib/chart-plugins/session-breaks/session-calendar.ts` — pure UTC
  session math: `ruleForSymbol`, `sessionKey`, `sessionStartUtc`,
  `nextSessionStartUtc`, `weekStartUtc`, `weekdayName`.
- `src/lib/chart-plugins/session-breaks/session-breaks.ts` — the
  `SessionBreaks` series primitive (rewritten): one primitive manages ALL
  separators (batched canvas rendering), plus a labels view.
- Prefs in `src/hooks/useChartPreferences.ts`: `sessionBreaks` (default
  **true** — daily ON), `sessionBreaksWeekly` (default false),
  `sessionBreaksFuture` (default true), `sessionBreaksOpacity` (default
  "50", 0–100), daily/weekly colour + width + style.
- Wiring in `src/pages/trading/ChartPanel.tsx` (`buildSessionBreaks` +
  plugin effect) and `src/terminal/context.tsx` (the TopToolbar
  "Session breaks" menu item is synthesised from the pref, not from
  `activePlugins`).
- Chart Settings gets a dedicated **Session breaks** section
  (`src/pages/trading/ChartSettingsDialog.tsx`): Separators toggles
  (Daily / Weekly / Show future), Daily + Weekly line pickers (colour,
  thickness 1–4, solid/dashed/dotted), Opacity slider. Changes apply
  immediately (preview) and persist on Ok via Supabase cloud settings only
  — no localStorage. The section is included in settings templates.
- Tests: `src/__tests__/session-calendar.test.ts` (14),
  `src/__tests__/session-breaks.test.ts` (8, incl. the chart-time
  regression test under a forced Asia/Kolkata chart zone).

## Rules (TradingView behaviour)

- **Forex / metals** (EURUSD, GBPUSD, USDJPY, XAUUSD): the trading day
  starts 00:00 UTC; the week starts Monday 00:00 UTC. Weekends are
  skipped when projecting future sessions. The Sunday 22:00 UTC week-open
  bars belong to Sunday's stub session (the app's own aggregation anchors
  buckets at each UTC day's first bar); the next break is Monday 00:00 UTC.
- **US equities / ETFs / indices**: the regular session opens 09:30
  America/New_York, DST-aware via Intl. Bars before the open belong to the
  previous session; a Monday pre-open bar belongs to Friday's session, not
  a Sunday session that never trades.
- **Crypto**: 00:00 UTC every calendar day, weekends included.
- **Daily separators auto-hide on daily+ timeframes** — `buildSessionBreaks`
  returns null when the interval is ≥ 1 day (every bar is already a full
  session). All intraday timeframes the app has (1m–12h + custom) are
  supported; the app has no seconds unit (`TimeframeUnit` is m/h/d/w/M),
  so "including seconds" in the original ask is not satisfiable.
- **Identical boundaries across timeframes**: breaks are computed from the
  session calendar in real UTC, not from the visible bars, so the same
  session start is the break on every timeframe.
- **Future separators** are projected from the scheduled calendar (up to 60
  sessions ahead) and placed by fractional logical index — no fake candles
  are created. They move as the last bar advances.
- **Weekly + daily coincidence**: when a Monday session start is also a
  week start, only the weekly line is drawn (the daily one is dropped).
- **Labels**: the weekday name of each day's session, drawn at the bottom
  of the pane centred on that day's bars, only when the day's span is ≥
  56px. Future days have no bars and get no label.
- **Holidays / missing candles**: a holiday simply has no bars, so no
  break is detected from data; future projection follows the scheduled
  weekly pattern. There is no local holiday calendar.
- **Line mode / other chart types**: the candle series is the data
  backbone — it renders transparent but stays attached in Line/Area/Bars/
  Baseline/Heikin Ashi modes, so the primitive renders identically there.
  Breaks are not user drawings: they never touch selection, magnet,
  crosshair, undo/redo, or the Object Tree. Multi-chart works per pane
  (`ParallelChartPane` reuses `ChartPanel`).

## The chart-time bug this fixes

Series bar times are "chart time": intraday bars are shifted by the
viewer's UTC offset (`src/lib/chart-time.ts` `toChartTime`). The old
primitive keyed bars by their raw bar time, so its "utc-midnight" rule
actually landed at **chart-timezone midnight** — for the owner
(Asia/Kolkata) that is 18:30 UTC, not 00:00 UTC. All session math now runs
in real UTC: bar times are converted back with
`chartClockFor(series).from()` before any session math, and break times are
converted forward with `.to()` for the time scale. The regression test
forces the Asia/Kolkata chart zone and asserts breaks at exactly 00:00 UTC.

## Research inspected (and what was adopted)

- **TradingView Pine `time()` / calendar docs** (fetched): exchange
  timezone vs chart timezone are distinct; calendar functions use the
  exchange timezone; the chart timezone only changes display. Adopted as
  the governing rule for the UTC math above.
- **lightweight-charts official plugins** (`@tradingview/lwc-plugin-
  vertical-line` v1.0.1, `@tradingview/lwc-plugin-session-highlighting`
  v1.0.0): both require lightweight-charts **^5.0.0** and are Apache-2.0.
  The app is on lightweight-charts **^4.2.0**, so they cannot be installed.
  Adopted their *architecture* only: one primitive managing many lines,
  batched canvas rendering, visible-range filtering via
  `timeToCoordinate`/`logicalToCoordinate` — reimplemented against the
  in-repo primitive base.
- **GitHub issue #1931** (community vertical-separator plugin detecting day
  changes from series data): the local-midnight approach — considered and
  rejected; it is the flawed approach the spec warns against.
- **Day Separator with Day Labels script (JonJevsTRD)**: default GMT; daily
  line at 5pm NY per the author (MT4 broker rollover convention, NOT TV's
  native session definition) — considered and rejected for the default;
  the weekday-label presentation (name centred below the day's candles)
  matches the owner's reference image and was adopted.
- **klinecharts data-aggregator, TV weekly/daily separator scripts, FXN
  week/day, daily structure map, charting-library overrides**: surveyed
  from the research list; no logic adopted — the session rules above are
  implemented directly from the Pine calendar semantics and the app's own
  aggregation (`sessionOpenOffset` anchors buckets at each UTC day's first
  bar, which the utc-midnight rule matches).

## Defaults (what the owner sees on first load)

Daily separators ON, weekly OFF, future ON, thin (1px) subtle grey dashed
daily line at 50% opacity, solid weekly line at the same hue, weekday
labels on. Turning daily off also hides the labels; the weekly line is
visually stronger (higher alpha) so it reads as a week boundary.

## Acceptance status

- Unit: 22 new tests pass (calendar: FX/crypto/equity rules, weekend skip,
  DST EST→EDT, Monday pre-open → Friday's session; primitive: 00:00 UTC
  breaks under Asia/Kolkata, labels, future projection without fake
  candles, weekly dedupe, logical-index placement, incremental live
  updates, opacity helper).
- Full suite / typecheck / lint / build: see the branch's gate runs.
- Live browser verification (owner's order): parent's job after merge —
  hard refresh production, session breaks visible (dashed lines + weekday
  labels), daily ON / weekly OFF by default, settings section works and
  persists, chart ticking, 31 drawings intact.
