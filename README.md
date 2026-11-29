# Axionex

A browser-based React/TypeScript financial workstation, with provider-routed charts, drawings, indicators, replay and simulated trading. The current cloud profile is browser-direct: no paid market-data server is required while the page is active.

## Product overview and terminal

`/overview.html` is a standalone, read-only product site with no market-data or authentication requests. A bare hosted homepage opens it; `/chart/` remains the direct terminal and preserves symbol and interval deep links. The installed app starts directly in the terminal. The roadmap describes intentions, not delivery commitments. The branded public entry is https://axionex-terminal.vercel.app; the authenticated terminal retains its previous origin to protect existing browser sessions, OAuth and local workspace state.

## Run locally (Node.js 20+)

```sh
npm ci
npm run dev
```

For a static cloud build: `npm run build:cloud`, then `npm run preview`. Vercel configuration is checked in. Use the public provider options in `.env.example`; never commit service-role keys or session secrets.

## Architecture

- `src/market`: source selection, feed adapters, bounded history cache, market validation, diagnostics and exchange-depth snapshots.
- `src/pages/trading`: primary chart, drawing controls, indicator workers and optional read-only companion charts.
- `src/replay`: historical simulation; `src/services/demo`: paper trading, not broker execution.
- `src/services/supabase.ts`: optional user-scoped autosave and local recovery journal.
- `server/market-bridge.ts`: development-only bridge. It is not a persistent production gateway.
- `docs/CLOUD_DEPLOYMENT.md`: configuration, restrictions and release verification.

## Verify

```sh
npm run typecheck
npm run lint -- --max-warnings=0
npm test
npm run build
npm run check:size
npm run build:cloud
npm run build:lib
npm run check:package
```

These checks do not certify deployed network access, provider terms, exchange calendars, or live trading. Test the intended deployment and network during market hours. Only public or appropriately authorized market data should be used; never bypass provider access restrictions. FX prices are broker-specific. Paper execution does not represent actual fills.

## Licenses

See LICENSE, NOTICE and src/market/feeds/NOTICE.md. The project incorporates OpenCharts and TradeX-derived components; review the applicable obligations before redistribution or public hosting.

## Outstanding production gates

SDK-based authentication, multi-device synchronization and conflict resolution, exact venue calendars, price-basis separation, continuous alerts and a persistent server deployment are not certified or fully implemented. Do not claim production readiness without live browser, security, performance and recovery validation.
