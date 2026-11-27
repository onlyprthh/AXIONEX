# Workstation visual and volume-profile refinement

## Design direction
- Professional graphite surfaces, quiet silver typography, muted teal active accents and rose negative data. Keep chart data at the center.
- Use one coherent surface hierarchy: compact command bar, independent chart controls, restrained drawing dock, aligned inspector and translucent menus. No blur across the chart canvas.
- Change the crosshair date/price labels to deep desaturated teal in dark mode and slate in light mode, preserving high contrast.
- Retain the user's saved colors, layout choices and cloud data; neutral branding until a permanent name is selected.

## Volume profile
Reference: TradingView's official Apache-licensed Lightweight Charts example (https://tradingview.github.io/lightweight-charts/plugin-examples/plugins/volume-profile/example/) demonstrates a primitive, using generated example data. Its rendering pattern is useful; generated data is not. The community MIT library https://github.com/deepentropy/lightweight-charts-drawing likewise requires volume-bearing bars. TradingView documentation: https://www.tradingview.com/support/solutions/43000707985-fixed-range-volume-profile-drawing-tool/ and https://www.tradingview.com/support/solutions/43000707989-anchored-volume-profile-drawing-tool/.

Keep the existing drawing manager, use real available OHLCV with an explicitly approximate price distribution, track coverage, show missing-data diagnostics and avoid fabricated volume. Anchored profiles stay at the right edge. Genuine FX historical tick-volume backfill needs its own bounded, provenance-aware adapter and browser validation. No new dependency or copied upstream source in this pass.

## Acceptance
CI, production build, real-volume symbol test, no-volume FX state, zoom/pan and range handles, replay without future bars, save/restore, accessible contrast, compact responsive navigation. Live authenticated browser testing is required before claiming full parity.
