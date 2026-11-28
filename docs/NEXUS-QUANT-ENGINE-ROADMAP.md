# NEXUS V3 — Quantitative Research and Analytics Roadmap

**Origin:** ChatGPT conversation titled **V2**, 28 November 2026 (IST).
**Status:** Proposed / not implemented. This is a durable research and engineering handoff, not a release announcement.
**Predecessor:** NEXUS Market Data Engine V2, [draft PR #22](https://github.com/onlyprthh/TradingView/pull/22), last inspected at `8755202ebbaa9d7e5286d1dc1c65801354b8cf1f`. Recheck current repository, CI and deployed state before implementation.
**Related:** [Hybrid roadmap](NEXUS-HYBRID-ROADMAP.md), [Market-data limits](market-data-limits.md), [Production readiness](NEXUS-PRODUCTION-READINESS.md).

## Product direction

Evolve the existing private charting workstation into a mathematically grounded quantitative research and market-analysis platform. Preserve the current chart engine, drawing tools, hybrid browser-compatible architecture, user preferences, persistence and paper trading. Do not replace the renderer or introduce paid infrastructure without owner approval. Initial instruments: EURUSD, GBPUSD, USDJPY and XAUUSD. Retain free, authorized data sources and explicit provider identity.

The V2 conversation established the distinction between implementation references (repositories and documented SDKs) and quantitative knowledge (books, papers, mathematical models). Use both: understand the algorithm, then independently implement and test it. This roadmap does not authorize real trades, copying restricted code, or bypassing data subscriptions.

## Research library

Owner-provided starting point: https://quantbooks.beacon.host/#path

The catalogue could not be inspected in the originating conversation. The following is a recommended reading list, **not a confirmed inventory of that site**. Obtain books and papers through lawful access; do not ingest the entire collection indiscriminately or redistribute copyrighted text.

| Reference | Research application |
| --- | --- |
| Larry Harris, Trading and Exchanges | Market microstructure, spreads, liquidity and order mechanics |
| Álvaro Cartea, Sebastian Jaimungal and José Penalva, Algorithmic and High-Frequency Trading | Execution, market impact and order-flow models |
| James F. Dalton, Eric T. Jones and Robert B. Dalton, Mind Over Markets | TPO, market profiles and auction-market concepts |
| Ruey S. Tsay, Analysis of Financial Time Series | Returns, volatility, statistical models and time series |
| Ernest P. Chan, Algorithmic Trading | Strategy research, validation and backtesting |
| Marcos López de Prado, Advances in Financial Machine Learning | Event-based bars, leakage prevention and financial ML validation |
| Martin Kleppmann, Designing Data-Intensive Applications | Stream processing, concurrency, caching and consistency |

For each research item, record title, edition, chapter/page, model assumptions, formula, data dependencies, applicable licenses, implementation decision, independent test cases and measured results. Separate source claims from engineering choices.

## Proposed architecture

```mermaid
flowchart TD
    A[Existing NEXUS workstation] --> B[V2 market data gateway]
    B --> C[Validated provider-scoped history and live events]
    C --> D[Quantitative analytics engine]
    D --> E[Auction and market structure]
    D --> F[Statistical analysis]
    D --> G[Strategy research and replay]
    D --> H[Risk and exposure]
    E --> I[Chart overlays and analysis panels]
    F --> I
    G --> I
    H --> I
    J[Optional authorized exchange trade and depth feed] --> C
```

Prefer small typed, testable computational modules, isolated from rendering. Run heavier analytics in workers where benchmarks justify it. Use deterministic inputs, bounded memory, cancellation, provider-scoped caches and explicit timestamps/session calendars. Preserve existing data contracts and owner-scoped persistence.

## Implementation priorities and acceptance gates

### P0 — Finish and certify V2 before expanding
- [ ] Verify latest PR, CI, actual deployed commit, browser and active-session live quote continuity.
- [ ] Resolve daily-history shortfall (reported 260 of 2,000 bars); investigate provider retention, request boundaries, pagination, aggregation and budgets. Never hide unresolved shortfalls.
- [ ] Finish nine priority drawing tools (Trendline, Fibonacci Retracement, Long Position, Short Position, Date and Price Range, FRVP, AVP, Rectangle, Curve), each with appropriate settings, interactions, persistence and before/after browser evidence.
- [ ] Remove large market-closed row only as a presentation change; preserve compact status and stale-data safeguards.
- [ ] Validate volume-profile coverage and the pending production synchronization/migration gates. No production schema or authorization changes as part of this documentation update.

### P1 — High-value analytics using existing price history
- [ ] Regression trend: fitted slope, residual dispersion, channels, valid sample counts and zero-variance handling.
- [ ] Volatility: realized volatility and rolling measures with explicit frequency, session gaps, annualization assumptions and missing data handling.
- [ ] Cross-pair correlation: aligned returns, common timestamp windows, sample counts, rolling correlation and no forward-fill of missing observations as if traded.
- [ ] TPO / Market Profile: time-at-price bins, session boundaries, POC and value area with configurable tick size and subinterval granularity. If only OHLC ranges are available, disclose approximation and validate against finer observations.
- [ ] Market regimes: transparent, testable statistical classification; avoid look-ahead and claims of predictive certainty.
- [ ] Trend-based Fibonacci extension, Pitchfork and Bars Pattern where useful; verify anchor geometry and distinguish historical pattern projection from prediction.

### P2 — Volume-based and auction analytics
- [ ] Fixed Range and Anchored Volume Profile: accurate binning, volume conservation, POC/VAH/VAL, range selection, coverage and replay cutoff.
- [ ] Session Volume Profile: session-aware independent profiles and clear source semantics.
- [ ] Anchored VWAP: actual traded-volume weighting only when available; otherwise explicitly label quote-tick-weighted average or disable unsupported mode.
- [ ] Tick/event bars where sufficient genuine tick history is available. Volume and dollar bars require appropriate executed trade data.

### P3 — Strategy research and risk
- [ ] Deterministic event-driven backtesting, chronological walk-forward evaluation, out-of-sample validation, fees, spread, latency and slippage assumptions.
- [ ] Prevent look-ahead, survivorship bias and leakage; document ambiguous intrabar fills and replay limitations.
- [ ] Position sizing with instrument units, tick/contract size and account currency conversion; drawdown, exposure, correlation-aware risk and scenario analysis.
- [ ] Monte Carlo trade simulations with explicit assumptions and reproducible random seeds.
- [ ] Financial ML only after a reliable baseline, sufficient training data and rigorous validation. No profit guarantees or automatic broker execution.

### P4 — Optional market-microstructure engine (data gated)
Study official documentation and lawful reference implementations for Bookmap (liquidity), ATAS (footprints/order flow), Quantower (provider architecture), DeepChart (visualization), NinjaTrader (strategy research) and MotiveWave (analytics).

- [ ] Evaluate authorized, affordable/free exchange trade and depth feeds with clear rights, retention and market coverage before implementing.
- [ ] Footprint and CVD require executed trade volume and suitable aggressor-side information or a clearly labeled inference method.
- [ ] Liquidity heatmaps and DOM require actual book snapshots/deltas and sequence-gap recovery.
- [ ] Absorption, iceberg and stop-execution analysis require appropriate execution/order-level events; distinguish observed facts from inferred signals.
- [ ] MBO-level tracking requires suitable order-level feed. No fabricated depth, hidden-order visibility or consolidated spot-FX order book.

Current Deriv quote ticks are not consolidated executed volume or order-book data. CME futures (6E, 6B, 6J, GC) may be evaluated as separate supplementary instruments only if authorized data is available. Do not label futures flow as the corresponding spot market, or silently stitch histories across venues.

## Engineering protocol and definition of done

1. Inspect latest source, existing feature coverage and open defects; reuse existing components rather than duplicate them.
2. Study relevant chapters and primary documentation; specify equations, units, assumptions, provenance and missing-data policy.
3. Independently implement the smallest useful module with deterministic fixtures, boundary cases, error recovery and cancellation.
4. Cross-check mathematical outputs against hand-calculated or independently verified reference results; benchmark with genuine provider data where permitted.
5. Browser-test actual controls and rendering, replay isolation, timeframe/symbol switches and persistence; measure startup, interaction latency and memory before/after.
6. Consolidate related changes; let CI complete. Preserve user data, auth, provider limits and production release gates. Do not weaken tests to pass CI.
7. Record commit, test results, actual data coverage, screenshots, performance measurements and remaining limitations in this roadmap or linked design notes.

Apply the Deep Execution Protocol from conversation V2: continue from the latest verified state; investigate root causes, implement, test, reassess, and advance meaningful work within available execution limits. Never claim unperformed work or simulated results as real-provider verification.

## Initial milestone

Finish P0, then design a minimal quantitative analytics engine with Regression Trend, volatility, rolling correlation and TPO as the first research-backed candidates. Audit the repository for existing implementations before adding new code. Prioritize accurate information over indicator count. No feature is considered complete until verified against its actual input data and documented assumptions.

**Resume instruction for future agents:** Read this file and the hybrid roadmap first. Search ChatGPT conversation **V2** for the origin and design discussion if conversation access is available. The GitHub document is the durable handoff even when the chat cannot be retrieved.
