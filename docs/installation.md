# Installation & Developer Guide

[← Back to README](../README.md) · [Deployment Guide →](deployment.md)

> [!NOTE]
> Default local builds run **100% offline** against bundled synthetic Alpine sample data (`ICON-CH1` / `ICON-CH2` fixtures) covering **v1 thermal soaring layers only** (`PFD`, `W*`, `Hcrit`, `XC`). Zero cloud credentials or backend services are required — and sample data is **not for official flight briefings**.

## Prerequisites

- **Node.js >= 22.12.0** (includes `npm`)
- **Git**

Verify your Node.js version before installing dependencies:

```bash
node -v
```

> [!WARNING]
> **Why Node.js >= 22.12.0 (and not Node 20)?**
> `vite@8.4.6` accepts `^20.19.0 || >=22.12.0`, so `npm run dev` and `npm run build` may appear to work on Node 20. However, `vitest@5.1.2` requires `^22.12.0 || ^24.0.0 || >=26.0.0` and fails when running `npm test` on Node 20. Switch to Node 22 LTS (or newer) upfront.

Switch Node versions with `nvm` or `fnm`:

```bash
# Using nvm
nvm install 22
nvm use 22
node -v

# Or using fnm
fnm install 22
fnm use 22
node -v
```

## Clean-Slate Local Setup

Target clean-slate setup time is **<= 3 minutes**, with the Vite dev server ready in **<= 5 seconds** after `npm ci`. No cloud credentials, API keys, or backend processes are required in default offline `sample` mode.

```bash
git clone https://github.com/rochaporto/wn-soaring.git
cd wn-soaring
npm ci
npm run dev
```

Open `http://localhost:5173` in your browser.

To test a production static bundle locally (served from `dist/` on `http://localhost:4173`):

```bash
npm run build
npm run preview
```

## npm Scripts Reference

Every command below is verified against [`package.json`](../package.json) and the repository's documentation tooling contract:

| Command | Underlying Tool | Purpose & Notes |
| :--- | :--- | :--- |
| `npm run dev` | `vite` | Launches the local hot-reloading dev server at `http://localhost:5173`. |
| `npm run build` | `vite build` | Emits the static production bundle into `dist/` (respects build-time `VITE_*` / `ENABLE_*` flags). |
| `npm run preview` | `vite preview` | Serves the compiled `dist/` directory locally at `http://localhost:4173` (honors `VITE_BASE_PATH`). |
| `npm run typecheck` | `tsc --noEmit` | Runs strict TypeScript checks across `src/`, `tests/`, `vite.config.ts`, and `vitest.config.ts`. |
| `npm test` | `vitest run` | Runs the fast offline unit and contract test suite in `jsdom`. **Unit-only: does NOT require Playwright browsers** (`tests/e2e/` is excluded in [`vitest.config.ts`](../vitest.config.ts)). |
| `npm run test:e2e` | `playwright test` | Runs the headless Chromium E2E suite against local `vite preview` (`http://127.0.0.1:4173`). Run `npm run build` first so `dist/` is up to date. |
| `npm run docs:screenshots` | `node scripts/capture-docs.mjs` | Regenerates deterministic `1440×900` PNGs in `docs/screenshots/` from fixed `urlCodec.ts` states via Playwright. |
| `npm run docs:check` | `node scripts/check-docs.mjs` | Validates public-repo boundaries, safety disclaimers, env flag parity, script parity, relative links, screenshot byte budgets, and the GitHub Pages workflow. |

Run a full offline verification pass before opening a pull request:

```bash
npm run typecheck
npm test
npm run build
```

## Offline Mode & Environment Flags Reference

Vite inlines environment variables matching `envPrefix: ['VITE_', 'ENABLE_']` (configured in [`vite.config.ts`](../vite.config.ts)) **at dev/build time**, not at static runtime.

- **Precedence:** Shell environment variables take precedence over `.env`, `.env.local`, and `.env*.local`.
- **Key hygiene:** `.env`, `.env.local`, and `.env*.local` are listed in [`.gitignore`](../.gitignore). Never commit credentials or personal `.env` files.
- **Strict validation:** [`readWf2Env`](../src/contracts/env.ts) validates flag values eagerly at startup and throws an explicit error on unknown provider names or invalid boolean strings (such as `yes`).

| Variable | Values | Default | Source | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `VITE_DATA_PROVIDER` | `sample` \| `http` | `sample` | [`src/contracts/env.ts`](../src/contracts/env.ts) | Selects the `ForecastDataClient` backend. `sample` uses bundled deterministic Alpine fixtures (`SampleForecastDataClient`). `http` selects `HttpForecastDataClient` (**reserved Iteration 1b stub** — see notice below). |
| `ENABLE_LIVE_TILES` | `true`/`1` \| `false`/`0` | `false` | [`src/contracts/env.ts`](../src/contracts/env.ts), [`src/map/basemap/providers.ts`](../src/map/basemap/providers.ts) | Opts into live OpenStreetMap HTTPS tiles (`osm` backend: `tile.opentopomap.org` for `terrain`, `tile.openstreetmap.org` for `roads`) in **Map layout**. Default `false` keeps all builds zero-network on bundled Alpine relief. |
| `ENABLE_GMAPS_BASEMAP` | `true`/`1` \| `false`/`0` | `false` | [`src/contracts/env.ts`](../src/contracts/env.ts), [`src/map/basemap/providers.ts`](../src/map/basemap/providers.ts) | Paired with `ENABLE_LIVE_TILES=true`, unlocks the Google Maps (`gmaps`) Map Tiles API backend (`terrain`, `roads`/`Hybrid`, `satellite`) in **Map layout**. |
| `VITE_BASE_PATH` | URL path string | `/` | [`vite.config.ts`](../vite.config.ts) | Sets Vite's `base` URL for subpath hosting (for example `VITE_BASE_PATH=/wn-soaring/` for GitHub Pages project sites). Normalized with leading/trailing slashes; relative `./` paths are preserved. |

> [!WARNING]
> **`VITE_DATA_PROVIDER=http` is a reserved Iteration 1b stub.**
> Setting `VITE_DATA_PROVIDER=http` does **not** connect to a live forecast API in WF-2. [`HttpForecastDataClient`](../src/data/client/httpClient.ts) performs zero network requests and rejects every `ForecastDataClient` method with `UnsupportedProviderError` (`"HttpForecastDataClient is scheduled for Iteration 1b"`). Keep `VITE_DATA_PROVIDER=sample` (the default) for local development and static hosting.

### Basemap Credentials Note

In WF-2, Google Maps tile credentials (`gmapsApiKey` and `gmapsSessionToken`) are programmatic `BasemapProviderConfig` options in [`src/map/basemap/providers.ts`](../src/map/basemap/providers.ts), not `VITE_*` environment variables. Enabling `ENABLE_GMAPS_BASEMAP=true` (with `ENABLE_LIVE_TILES=true`) without supplying credentials safely renders the bundled offline relief fallback with an inline notice. For hosted subpath builds, Docker build-time `ARG` wiring, and Google Maps HTTP referrer restrictions, see the [Deployment Guide](deployment.md).

## Shareable URL Deep-Link Parameters

The workspace synchronizes view state with query parameters parsed and serialized by [`src/state/urlCodec.ts`](../src/state/urlCodec.ts). Unknown or invalid parameters are ignored and fall back to defaults without breaking navigation.

| Parameter | Valid Values | Default | Notes |
| :--- | :--- | :--- | :--- |
| `layer` | `pfd` \| `wstar` \| `hcrit` \| `xc` | `pfd` | Active thermal forecast layer (`PFD`, `W*`, `Hcrit`, `XC`). |
| `day` | Integer `0`..`4` | `0` | Forecast day offset (`0` = `ICON-CH1` Today; `1`..`4` = `ICON-CH2` `+1`..`+4`). |
| `hour` | Integer `8`..`19` | `14` | Local daylight hour (`08:00`–`19:00`). |
| `stat` | `p10` \| `p50` \| `p90` \| `spread` | `p50` | Ensemble percentile or spread statistic. |
| `polar` | `club` \| `15m` \| `18m` \| `open` | `18m` | Glider polar class used for `PFD` and `XC` calculations. |
| `basemap` | `offline-relief` \| `osm` \| `gmaps` | `offline-relief` | Requested basemap backend (falls back to `offline-relief` unless opted in via env flags). |
| `view` | `meteogram` \| `skewt` \| `split` | `meteogram` | Active point-analysis Inspector tab. |
| `dock` | `side` \| `bottom` | `side` | Inspector dock placement (`side` rail or `bottom` workbench). |
| `z` | Decimal `5`..`12` | `7` | Map zoom level (rounded to 2 decimal places on serialize). |
| `pt` | Airfield ICAO or `lat,lng` | `LSZS` | Selected point target: one of the 7 canonical airfields or decimal coordinates (for example `46.53,9.88`). |
| `scenario` | `populated` \| `empty` \| `loading` \| `error` \| `rbac` | `populated` | Offline UI preview scenario (omitted from serialized URLs when `populated`). |

**Canonical Airfield IDs (`pt`):** `LSZS` (Samedan), `LSPU` (Muenster), `LSZX` (Schaenis), `LSPA` (Amlikon), `LSGN` (St. Aubin), `LOWI` (Innsbruck), `EDPA` (Aalen).

**Browser Preferences (Not URL Params):** Theme (`light` | `dark`) and unit system (`metric` | `aviation`) are stored in `localStorage` under `wf2_soaring_prefs_v1` ([`src/state/storage.ts`](../src/state/storage.ts)) and toggled from the top header or `DevScenarioHarness`.

### Local Deep-Link Examples

With `npm run dev` running on `http://localhost:5173`, paste any of these URLs directly into your browser:

```text
# Samedan (LSZS) — PFD overview with Side Meteogram (default hero state)
http://localhost:5173/?layer=pfd&day=0&hour=14&stat=p50&polar=18m&view=meteogram&dock=side&pt=LSZS&z=7

# Innsbruck (LOWI) — Hourly W* thermals with Bottom Split dock (Meteogram + Skew-T)
http://localhost:5173/?layer=wstar&day=0&hour=14&stat=p50&polar=18m&view=split&dock=bottom&pt=LOWI&z=7.6

# Samedan (LSZS) — Day +1 ICON-CH2 zoomed Hcrit (15m polar)
http://localhost:5173/?layer=hcrit&day=1&hour=13&stat=p50&polar=15m&view=meteogram&dock=side&pt=LSZS&z=8.6

# Muenster (LSPU) — Ensemble Spread + Club polar + Skew-T (toggle Dark mode in header or harness)
http://localhost:5173/?layer=pfd&day=2&hour=14&stat=spread&polar=club&view=skewt&dock=side&pt=LSPU&z=7

# Custom coordinate selection (Engadin valley)
http://localhost:5173/?layer=wstar&day=0&hour=13&pt=46.55,9.88&view=split&dock=bottom
```

### Typed Contracts Reference

Rather than maintaining a separate generated API documentation site, all forecast, environment, basemap, inspector, and validation schemas live directly in [`src/contracts/`](../src/contracts/):

- [`src/contracts/env.ts`](../src/contracts/env.ts) — `Wf2Env` and strict `readWf2Env` parser
- [`src/contracts/forecast.ts`](../src/contracts/forecast.ts) — `ForecastDataClient`, `CycleManifest`, `QuantizedLayerGrid`, `PointAnalysisResponse`, `SkewTProfile`
- [`src/contracts/basemap.ts`](../src/contracts/basemap.ts) — `BasemapBackend`, `BasemapStyle`, `BasemapLayoutConfig`, `BasemapProvider`
- [`src/contracts/inspector.ts`](../src/contracts/inspector.ts) — `InspectorViewId`, `InspectorDockMode`, `InspectorViewRegistry`
- [`src/contracts/validation.ts`](../src/contracts/validation.ts) — runtime contract validators

## `DevScenarioHarness` States & Visual Guide

[`DevScenarioHarness`](../src/components/states/DevScenarioHarness.tsx) renders as an interactive bar at the top of the workspace (`data-testid="dev-scenario-harness"`) so contributors and QA can exercise every UI state offline without mocking network responses.

![DevScenarioHarness states](screenshots/05-harness-states.png)

### Activating, Switching, and Hiding the Harness

- **Collapse / Expand:** Click **Collapse** (or **Expand**) on the right side of the harness header to hide or reveal the scenario, runtime, and theme buttons.
- **URL deep-link:** Append `?scenario=<id>` (for example `http://localhost:5173/?scenario=error`) to boot directly into any scenario.
- **Theme preview:** Use the harness **Light** / **Dark** pills (or the top header theme toggle) to verify light and dark mode parity.

### Available Scenarios & Runtime Toggles

Defined in [`src/components/states/stateLogic.ts`](../src/components/states/stateLogic.ts):

| Control Group | State / Toggle | Query / Behavior |
| :--- | :--- | :--- |
| **Scenario** | `populated` — **Populated (03Z CH1)** | Default active state (`?scenario=populated` omitted from serialized URLs). Renders full Alpine sample grids and point soundings. |
| **Scenario** | `empty` — **Empty (Non-soarable)** | `?scenario=empty` — Shows the non-soarable empty-day overlay when no thermal lift meets cutoff thresholds. |
| **Scenario** | `loading` — **Loading frames** | `?scenario=loading` — Shows the blocking initial loading overlay scrim. |
| **Scenario** | `error` — **Error / fallback** | `?scenario=error` — Shows the fatal data-error fallback overlay with retry controls. |
| **Scenario** | `rbac` — **Trusted Tester (RBAC)** | `?scenario=rbac` — Shows the full-screen Trusted Tester access gate (also blocks keyboard shortcuts while active). |
| **Runtime** | **Stale 00Z** | Orthogonal non-blocking stale-cycle warning banner with a check-again action (yields to blocking `error` / `rbac` overlays). |
| **Runtime** | **Outside domain** | Selects a preview point outside the ICON-CH Alpine domain (`52.52°N, 13.40°E`) and displays the outside-domain banner with recenter-on-Alps recovery. |
| **Theme** | **Light** / **Dark** | Switches `data-theme` on `document.documentElement` and persists the preference in `localStorage`. |

## Playwright, Docs Tooling & Offline Troubleshooting

### Online Developer Machines

Install Playwright's Chromium binary once, then build and run the E2E suite:

```bash
npx playwright install chromium
npm run build
npm run test:e2e
```

### Offline & Pre-Cached Sandboxes

[`playwright.config.ts`](../playwright.config.ts) serves `dist/` locally via `vite preview` (`http://127.0.0.1:4173`) and resolves a pre-installed Chromium binary in strict priority order without attempting runtime downloads:

1. `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` — explicit path to a Chromium executable
2. `PLAYWRIGHT_BROWSERS_PATH` — Playwright browser cache directory (falls back automatically to `/var/cache/playwright`, then `~/.cache/ms-playwright`)
3. System binaries on `PATH` (`chromium`, `chromium-browser`, `google-chrome`, `google-chrome-stable`)

If no executable is found, Playwright fails fast with an actionable error instead of silently skipping tests. Point to a pre-cached browser directory when running offline:

```bash
PLAYWRIGHT_BROWSERS_PATH=/var/cache/playwright npm run test:e2e
```

### Regenerating Screenshots & Validating Docs

After UI changes, rebuild `dist/`, recapture the deterministic `1440×900` screenshots, and run the documentation validator:

```bash
npm run build
npm run docs:screenshots   # runs: node scripts/capture-docs.mjs
npm run docs:check         # runs: node scripts/check-docs.mjs
```

In an offline sandbox with pre-cached Chromium, prefix `PLAYWRIGHT_BROWSERS_PATH`:

```bash
PLAYWRIGHT_BROWSERS_PATH=/var/cache/playwright npm run docs:screenshots
```

### Common Troubleshooting

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| `npm test` fails with syntax/engine error on Node 20 | `vitest@5.1.2` requires `Node.js >= 22.12.0` | Switch to Node 22+ (`nvm use 22` or `fnm use 22`) and verify `node -v`. |
| `UnsupportedProviderError: HttpForecastDataClient is scheduled for Iteration 1b` | `VITE_DATA_PROVIDER=http` was set in shell or `.env` | Unset `VITE_DATA_PROVIDER` or set `VITE_DATA_PROVIDER=sample`. |
| `Offline Chromium binary not found` on `npm run test:e2e` | No local Chromium binary in cache or `PATH` | Run `npx playwright install chromium` (online) or set `PLAYWRIGHT_BROWSERS_PATH` / `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` (offline). Note: `npm test` does not need Chromium. |
| `npm run test:e2e` tests stale UI or fails to serve assets | `dist/` is missing or outdated | Run `npm run build` before `npm run test:e2e`. |
| Dev or preview server reports port `5173` / `4173` in use | Another Vite process is listening on the port | Stop the existing server or pass a custom port (e.g., `npm run dev -- --port 5174`). |

## Related Guides

- [README](../README.md) — Visual overview, feature tour, quickstart, and roadmap
- [Deployment Guide](deployment.md) — GitHub Pages subpath workflow, Nginx/Docker/static hosting, and build-time flags
