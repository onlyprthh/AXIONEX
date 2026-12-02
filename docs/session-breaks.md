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
- **Listed indicator**: session breaks appears in the chart legend as a
  `ChartIndicatorRow` ("Session breaks", eye / settings / remove — the
  gear opens Chart Settings at the Session breaks section, the eye hides
  it per pane without touching the pref, remove turns the
  `sessionBreaks` pref off) and in the Object Tree's indicator list
  (remove). It is on the chart exactly when the `sessionBreaks` pref is
  on, so the Settings section, the TopToolbar menu, the legend row and
  the Object Tree all drive the same indicator.
- Chart Settings gets a dedicated **Session breaks** section
  (`src/pages/trading/ChartSettingsDialog.tsx`): Separators toggles
  (Daily / Weekly / Show future), Daily + Weekly line pickers (colour,
  thickness 1–4, solid/dashed/dotted), Opacity slider. Changes apply
  immediately (preview) and persist on Ok via Supabase cloud settings only
  — no localStorage. The section is included in settings templates.
- Tests: `src/__tests__/session-calendar.test.ts` (36),
  `src/__tests__/session-breaks.test.ts` (13, incl. the chart-time
  regression test under a forced Asia/Kolkata chart zone),
  `src/__tests__/session-breaks-listing.test.ts` (3, legend row actions
  + Object Tree row + remove).

## Rules (TradingView behaviour)

The rule for a symbol comes from **its own session spec** — the relay's
`/symbol` record carries TradingView's session string + timezone for that
symbol (`ruleForSessionSpec`), and the category string is only the fallback
for providers with no spec (Deriv, Biquote). See "The wiring fix" below
for why the category must never be the primary source.

- **Forex / spot metals** (EURUSD, GBPUSD, USDJPY, XAUUSD): the
  overnight session **17:00–17:00 America/New_York**
  (`"1700-1700"`). The Monday session starts Sunday 17:00 NY
  and ends Monday 17:00 NY — the Sunday-evening bars belong to
  Monday's session, and the weekday label under them reads Monday.
  DST-aware via Intl: the daily break is **22:00 UTC in winter (EST)**
  and **21:00 UTC in summer (EDT)**; the weekly break is the Sunday
  17:00 NY open of the Monday session. Weekends are skipped when
  projecting future sessions. See "The accuracy fix" below for why
  the earlier 00:00 UTC rule was wrong.
  **Exception: FX:XAUUSD's own spec opens 18:00 NY** (`"1800-1700"`),
  so its breaks fall at **23:00 UTC in winter / 22:00 UTC in summer**
  (`tz-open` rule); OANDA:XAUUSD reports `"1700-1700"` and breaks at
  22:00/21:00 UTC like the FX pairs. The open always comes from the
  spec — never assume one open for all metals.
- **US equities / ETFs / indices**: the regular session opens 09:30
  America/New_York, DST-aware via Intl. Bars before the open belong to the
  previous session; a Monday pre-open bar belongs to Friday's session, not
  a Sunday session that never trades.
- **Crypto**: 00:00 UTC every calendar day, weekends included.
- **Anything else (futures, unknown categories)**: 00:00 UTC fallback,
  no weekend sessions. Futures sessions (e.g. COMEX/NYMEX opens at
  18:00 ET) are NOT covered by the FX rule — they keep the fallback
  until verified against live TradingView.
- **Daily separators auto-hide on daily+ timeframes** — `buildSessionBreaks`
  returns null when the interval is ≥ 1 day (every bar is already a full
  session). All intraday timeframes the app has (1m–12h + custom) are
  supported; the app has no seconds unit (`TimeframeUnit` is m/h/d/w/M),
  so "including seconds" in the original ask is not satisfiable.
- **Identical boundaries across timeframes**: breaks are computed from the
  session calendar in real UTC, not from the visible bars, and each
  break carries a fractional logical index — time-proportional between
  its two adjacent bars — so the line sits at the true session start on
  every timeframe. On intervals whose bars align with the session start
  (1m–1h) the fraction is 1 and the line sits exactly on the first bar
  of the new session; on coarser intraday intervals (2h+) the line sits
  inside the straddling bar (e.g. a 4h chart puts the Monday-session
  break halfway through the Sunday 20:00 UTC bar). Missing bars at a
  boundary clamp the fraction to the bar span, falling back to the
  first bar of the new session.
- **Future separators** are projected from the scheduled calendar (up to 60
  sessions ahead) and placed by fractional logical index — no fake candles
  are created. They move as the last bar advances.
- **Weekly + daily coincidence**: when a Monday session start is also a
  week start, only the weekly line is drawn (the daily one is dropped).
- **Labels**: the weekday name of each day's session, drawn at the bottom
  of the pane centred on that day's bars, only when the day's span is ≥
  56px. Future days have no bars and get no label. The label is the
  session's name-day: the Sunday-evening bars read "Monday".
- **Holidays / missing candles**: a holiday simply has no bars, so no
  break is detected from data; future projection follows the scheduled
  weekly pattern. There is no local holiday calendar.
- **Line mode / other chart types**: the candle series is the data
  backbone — it renders transparent but stays attached in Line/Area/Bars/
  Baseline/Heikin Ashi modes, so the primitive renders identically there.
  Breaks are not user drawings: they never touch selection, magnet,
  crosshair, undo/redo, or the Object Tree's drawings. They do appear in
  the Object Tree as a listed indicator row (remove only), like Vol.
  Multi-chart works per pane (`ParallelChartPane` reuses `ChartPanel`).

## The chart-time bug this fixes

Series bar times are "chart time": intraday bars are shifted by the
viewer's UTC offset (`src/lib/chart-time.ts` `toChartTime`). The old
primitive keyed bars by their raw bar time, so its "utc-midnight" rule
actually landed at **chart-timezone midnight** — for the owner
(Asia/Kolkata) that is 18:30 UTC, not 00:00 UTC. All session math now runs
in real UTC: bar times are converted back with
`chartClockFor(series).from()` before any session math, and break times are
converted forward with `.to()` for the time scale. The regression test
forces the Asia/Kolkata chart zone and asserts breaks at exactly the
session start (22:00 UTC in winter), never at chart-timezone midnight
(18:30 UTC).

## The accuracy fix (2 Dec 2026 — owner: "session breaks are NOT accurate" on GBPUSD)

The first implementation used 00:00 UTC as the FX trading-day start.
That was wrong, and the owner saw it on live production. TradingView's
own Pine documentation states the FX session directly:

- Concepts / Time: "the 'Monday' session for 'EURUSD' starts on Sunday
  at 17:00 and ends on Monday at 17:00 in the exchange time zone. The
  time_tradingday values of *all* intraday bars within the session
  represent Monday at 00:00 UTC."
- Concepts / Sessions: `"1700-1700:23456"` — "An *overnight session*.
  The Monday session starts Sunday at 17:00 and ends Monday at 17:00.
  It applies Monday through Friday."

So the FX rule is the 17:00–17:00 America/New_York overnight session,
not UTC midnight — the 17:00 NY rollover is TradingView's own session
definition for EURUSD, not an MT4 broker convention (the earlier doc
rejected it on that mistaken ground). The 00:00 UTC rule was wrong in
four visible ways, all fixed here:

1. Every daily break was 2h late in winter (00:00 UTC vs 22:00 UTC)
   and 3h late in summer (00:00 UTC vs 21:00 UTC).
2. The weekly break was 2–3h late (Monday 00:00 UTC vs Sunday
   17:00 NY).
3. The Sunday-evening bars were labelled "Sunday" as a stub session;
   on TradingView they are Monday's session and read "Monday".
4. Monday's label was centred on bars from Monday 00:00 instead of
   from the Sunday 22:00/21:00 UTC open.

A second, smaller inaccuracy was fixed at the same time: historical
breaks were placed on the first bar of the new session, so on coarse
intraday intervals (2h+) the line sat up to one interval late — the
Monday-session break on a 4h chart sat on the Monday 00:00 bar, 2–3h
after the true start. Breaks now carry a fractional logical index
(time-proportional between the adjacent bars), so the line sits at the
true session start on every timeframe. This is pinned by a 4h test
(Monday break at logical 0.5, mid-bar).

What was checked and NOT changed: the chart-time conversion (all
session math already runs in real UTC — the earlier fix holds; the
regression test still forces Asia/Kolkata), the NY pre-open fix
(Monday pre-open → Friday's session, unchanged), future projection
(now skips the Friday 17:00 NY non-session), and the equity 09:30 NY
and crypto 00:00 UTC rules (unchanged). The app's own 1d aggregation
still anchors daily buckets at each UTC day's first bar
(`sessionOpenOffset`) — that is a separate daily-candle question, not
a session-break question, and was not changed here.

## The wiring fix (2 Dec 2026 — the rule was right, the chart showed 00:00 UTC anyway)

The ny-1700 rule above was proved correct — the relay's `/symbol`
records for FX:GBPUSD and FX:EURUSD both return `"session":
"1700-1700"`, `"timezone": "America/New_York"`, `"type": "forex"`,
and the served production bundle contains the rule code — yet live
production still drew 00:00 UTC lines on GBPUSD. The rule code was
correct in isolation; the failure was wiring: the rule reached the
primitive through the *category string* (`symbolInfo?.category` →
`ruleForSymbol`), and the category is delivered asynchronously
(resolve → `resolved` map → `onSymbolsChange` → `useSymbols`
refetch), so any link dropping the value leaves the plugin on the
silent UTC-midnight fallback — which is exactly the observed symptom
(reproduced in a test: fallback breaks at 00:00 UTC with a Sunday
label; FX rule breaks at 22:00 UTC with Monday/Tuesday/Wednesday).

The fix stops trusting the category string: the rule now derives from
the symbol's own session spec (`ruleForSessionSpec`), threaded
relay `/symbol` → `Symbol.session` / `Symbol.sessionTimezone` →
`ChartPanel` → `buildSessionBreaks`. The spec travels on the symbol
record itself, so it cannot go missing the way the category did, and
it carries per-symbol truth the category cannot express — FX:XAUUSD
opens 18:00 NY while OANDA:XAUUSD opens 17:00 NY. The category rule
(`ruleForSymbol`) survives ONLY as the fallback for providers with no
session spec (Deriv, Biquote). A spec that is missing, malformed, or
unusable (e.g. a non-midnight UTC open) also falls back to the
category rather than guessing.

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
  line at 5pm NY per the author — first rejected as an MT4 broker rollover
  convention, then ADOPTED once TradingView's own Pine docs confirmed the
  17:00 NY session is TV's native FX definition (see "The accuracy fix");
  the weekday-label presentation (name centred below the day's candles)
  matches the owner's reference image and was adopted.
- **klinecharts data-aggregator, TV weekly/daily separator scripts, FXN
  week/day, daily structure map, charting-library overrides**: surveyed
  from the research list; no logic adopted — the session rules above are
  implemented directly from the Pine calendar semantics.

## Defaults (what the owner sees on first load)

Daily separators ON, weekly OFF, future ON, thin (1px) subtle grey solid
daily line at 50% opacity, solid weekly line at the same hue, weekday
labels on. Turning daily off also hides the labels; the weekly line is
visually stronger (higher alpha) so it reads as a week boundary.
(The daily line was dashed before 2 Dec 2026; the decisive live-TV check
that day showed TradingView renders it solid, so the default is solid.)

## Acceptance status

- Unit: 36 tests pass (calendar: FX 17:00 NY rule, weekend skip,
  DST EST→EDT, Monday pre-open → Friday's session, Sunday-evening bars
  read Monday; primitive: 22:00 UTC breaks under Asia/Kolkata, labels,
  future projection without fake candles, weekly dedupe, fractional
  logical-index placement incl. the 4h mid-bar case, incremental live
  updates, hide-all, opacity helper; listing: legend row actions +
  Object Tree row + remove).
- Full suite / typecheck / lint / build: see the branch's gate runs.
- Live browser verification (owner's order): parent's job after merge —
  hard refresh production, session breaks visible (solid lines + weekday
  labels), daily ON / weekly OFF by default, settings section works and
  persists, chart ticking, 31 drawings intact.
