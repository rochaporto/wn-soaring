# wn-soaring

Interactive Alpine soaring forecast web application built with React, TypeScript, and Vite.

Ships with a deterministic offline sample-data client (`SampleForecastDataClient`) emulating multi-day Alpine soaring forecasts (`ICON-CH1` 1 km / 11-member `Today` and `ICON-CH2` 2.1 km / 21-member `+1..+4`) across four core thermal layers, ensemble percentiles (`p10` / `p50` / `p90` / `spread`), four glider polars (`Club`, `15m`, `18m`, `Open`), and a dockable **Side / Bottom** point analysis workbench (**TopTherm Meteogram**, **1000–300 hPa Skew-T Log-P**, **Split** view, local pins, and CSV/JSON export).

> **Offline Prototype Notice:** Default builds run completely offline against bundled synthetic Alpine sample data with zero external network requests. Displays `"Sample forecast data (offline prototype) · v1 thermal layers only — not for official flight briefings"`.

## Quick Start

Requirements: Node.js 20+ and npm.

```bash
npm ci
npm run dev
```

Open `http://localhost:5173` in a browser.

## Offline Build & Verification

Every verification command runs 100% offline with zero external fetches:

```bash
# 1. Typecheck
npx tsc --noEmit

# 2. Unit & contract test suite (Vitest)
npm run test

# 3. Production static bundle
npx vite build

# 4. Offline browser E2E, visual, performance & responsive layout suite (Playwright)
npx playwright test
```

### Offline Chromium Discovery for Playwright

`playwright.config.ts` serves the compiled `dist/` bundle via local `vite preview` (`http://127.0.0.1:4173`) and discovers a pre-installed Chromium binary without downloading browsers at runtime:

1. `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` (explicit binary override)
2. `PLAYWRIGHT_BROWSERS_PATH` (defaults to `/var/cache/playwright` if present, then `~/.cache/ms-playwright`)
3. System binaries on `PATH` (`chromium`, `chromium-browser`, `google-chrome`, `google-chrome-stable`)

If no local Chromium executable is found, `playwright.config.ts` fails fast with an actionable error instead of silently skipping tests.

## Architecture & Backend Swap (`VITE_DATA_PROVIDER`)

All forecast reads flow through the typed `ForecastDataClient` interface (`src/contracts/forecast.ts`), injected at the composition root (`src/App.tsx`) via `createForecastDataClient(readWf2Env(import.meta.env))`:

| Variable | Values | Default | Behavior |
| :--- | :--- | :--- | :--- |
| `VITE_DATA_PROVIDER` | `sample` \| `http` | `sample` | Selects `SampleForecastDataClient` (bundled deterministic offline fixtures) or `HttpForecastDataClient` (contract-parity stub reserved for live backend integration). |

### Swapping to a Live Backend

1. Implement the `ForecastDataClient` methods (`getLatestManifest`, `getTerrainGrid`, `getLayerGrid`, `getPointAnalysis`, `getDomainPeaks`) in `src/data/client/httpClient.ts` against your forecast API matching the `schema_version: 1` contracts in `src/contracts/forecast.ts`.
2. Build or run with `VITE_DATA_PROVIDER=http` — zero UI or state store changes are required.
3. **Instant rollback kill-switch:** Set `VITE_DATA_PROVIDER=sample` to fall back immediately to the offline sample client if a live API degrades.

## Optional Live Basemap Flags

By default, the map renders a bundled zero-network Alpine shaded-relief basemap (`offline-relief`) so default builds make zero external tile requests and load zero third-party `<script>` tags. Live tile providers are strictly opt-in:

| Variable | Default | Behavior |
| :--- | :--- | :--- |
| `ENABLE_LIVE_TILES` | `false` | Enables the OpenStreetMap (`osm`) live tile backend (`Terrain` and `Roads` styles) in the **Map layout** customizer. |
| `ENABLE_GMAPS_BASEMAP` | `false` | Combined with `ENABLE_LIVE_TILES=true`, unlocks the Google Maps (`gmaps`) Map Tiles API backend (`Terrain`, `Hybrid`, `Satellite`). Supply referrer-restricted credentials via configuration; never commit API keys to this repository. |

## Keyboard Shortcuts & Demo Scenarios

- `←` / `→`: Step daylight hour (`08:00–19:00` local) when hourly scrubbing is enabled (disabled on daily `PFD` when the Inspector is closed or showing `Meteogram` only; re-enabled on `Skew-T`, `Split`, or hourly layers).
- `+` / `-` / `0`: Zoom map in, zoom out, or reset view to the Alpine domain.
- `Esc`: Layered dismiss — closes **Map layout** first (keeping Inspector open), then **+ More** popover, then **Inspector**. Blocked while the RBAC preview gate is active.

URL query parameters sync full shareable view state (`?layer=&day=&hour=&stat=&polar=&basemap=&view=&dock=&z=&pt=&scenario=`), including built-in preview scenarios (`populated`, `empty`, `loading`, `error`, `rbac`) accessible via the top offline scenario bar.

## Attribution & Disclaimer

- Sample forecast schemas and parameter conventions are modeled after public **MeteoSwiss Open Government Data (OGD, CC-BY)** `ICON-CH1-EPS` / `ICON-CH2-EPS` specifications.
- **Aviation safety disclaimer:** Bundled data is synthetic sample data for interface prototyping and covers v1 thermal soaring layers only (`PFD`, `W*`, `Hcrit`, `XC`). Always consult official meteorological, wind, cloud, precipitation, and airspace briefings before flight.
