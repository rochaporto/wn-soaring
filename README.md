# wn-soaring

Interactive Alpine soaring forecast web application built with React, TypeScript, and Vite.

> [!CAUTION]
> **Offline sample data (WF-2 prototype) — v1 thermal-only soaring forecast prototype, not for official flight briefings.** Default builds run 100% offline against bundled synthetic Alpine fixtures (`PFD`, `W*`, `Hcrit`, `XC`) with zero external network requests. Always consult official meteorological, wind, cloud, precipitation, and airspace briefings before flight.

![wn-soaring PFD thermal forecast map and Side Meteogram workbench for LSZS](docs/screenshots/01-hero-pfd.png)
*Primary workspace (`1440×900` Light): Potential Flight Distance (`PFD`) contours over bundled offline Alpine shaded relief (`ICON-CH1` Today, `18m` polar, `p50`), 7 canonical airfields, and dockable Side TopTherm Meteogram for `LSZS` (Samedan).*

## Quick Start

**Prerequisites:** `Node.js >= 22.12.0` (verify with `node -v`; `vitest@5.1.2` requires Node `>= 22.12.0`) and `git`.

```bash
git clone https://github.com/rochaporto/wn-soaring.git && cd wn-soaring
npm ci
npm run dev
```

Open `http://localhost:5173` in your browser. No API keys, cloud credentials, or backend services are required in default offline `sample` mode.

## Guides & References

- **[Installation Guide](docs/installation.md)** — `Node.js >= 22.12.0` setup, complete `package.json` script reference, build-time environment flags, shareable URL deep-link parameters, `DevScenarioHarness` QA states, and offline Playwright instructions.
- **[Deployment Guide](docs/deployment.md)** — Static production builds (`VITE_BASE_PATH`), GitHub Pages workflow, Nginx, static object storage, multi-stage Docker recipes, and live basemap / Google Maps key hygiene.
- **[Typed Contracts (`src/contracts/`)](src/contracts/)** — Source-of-truth TypeScript interfaces for forecast data, environment parsing, basemap providers, inspector views, and runtime validation.

## Visual Feature Tour

Every screenshot below is captured deterministically from the live offline build (`1440×900`) using shareable `urlCodec.ts` query parameters.

### 1. Potential Flight Distance (`PFD`) & Side Meteogram

Shown in the [hero screenshot above](docs/screenshots/01-hero-pfd.png) (`1440×900` Light, `LSZS` Samedan):

- **4-layer thermal rail:** Switch between daily `PFD` (Potential Flight Distance), hourly `W*` (thermal climb rate), hourly `Hcrit` (usable soaring ceiling), and `XC` (cross-country index).
- **Multi-day Alpine cadence & ensemble stats:** `ICON-CH1` (1 km / 11-member `Today`) and `ICON-CH2` (2.1 km / 21-member `+1..+4`), with `p10` / `p50` / `p90` / `Spread` selectors and four glider polars (`Club`, `15m`, `18m`, `Open`).
- **Side point workbench:** Click any of the 7 canonical Alpine airfields (`LSZS`, `LSPU`, `LSZX`, `LSPA`, `LSGN`, `LOWI`, `EDPA`) or any point on the map to inspect the **TopTherm Meteogram**, pin locations locally, or export CSV/JSON point data.

### 2. Thermal Climb Rate (`W*`), Daylight Scrubber & Bottom Split Workbench

![W* thermal climb rate map with daylight scrubber and Bottom Split Meteogram and Skew-T workbench for LOWI](docs/screenshots/02-wstar-split.png)

- **Hourly thermal climb rate (`W*`) + daylight scrubber:** Step through `08:00–19:00` local time via the bottom timeline scrubber or `←` / `→` keyboard shortcuts.
- **Bottom Split dock (`LOWI` Innsbruck):** Dock the Inspector along the bottom to view the **TopTherm Meteogram** and **1000–300 hPa Skew-T Log-P** sounding side by side.

### 3. Thermal Height (`Hcrit`) & `Map layout` Customizer

![Hcrit soaring ceiling zoomed on LSZS with Map layout popover open](docs/screenshots/03-hcrit-layout.png)

- **Zoomed `Hcrit` ceiling (`LSZS` Samedan, `ICON-CH2` `+1`, `15m` polar):** Inspect thermal ceiling contours (`MSL` / `AGL`) over zoomed Alpine valleys (`+` / `-` / `0` zoom controls).
- **`Map layout` popover:** Adjust overlay opacity, toggle airfields/labels/domain boundary, or switch between the default zero-network `offline-relief` basemap and optional build-time live tiles (`ENABLE_LIVE_TILES`, `ENABLE_GMAPS_BASEMAP`).

### 4. Ensemble `Spread` & Dark-Mode Parity

![Ensemble spread map and Skew-T sounding in Dark mode for LSPU](docs/screenshots/04-spread-dark.png)

- **Ensemble uncertainty (`Spread`) & `Club` polar:** Evaluate forecast agreement across ensemble members alongside the dedicated **Skew-T Log-P** view at `LSPU` (Muenster).
- **Dark-mode parity:** Toggle Light and Dark themes (persisted in `localStorage`) with calibrated map relief, contours, charts, and controls.

## Keyboard Shortcuts & Shareable URLs

- `←` / `→` — Step daylight hour (`08:00–19:00` local) when hourly scrubbing is active.
- `+` / `-` / `0` — Zoom in, zoom out, or reset the Alpine map viewport.
- `Esc` — Layered dismiss (`Map layout` → `+ More` → `Inspector`).
- **Share view:** Full workspace state serializes into query parameters (`?layer=&day=&hour=&stat=&polar=&basemap=&view=&dock=&z=&pt=&scenario=`) via `src/state/urlCodec.ts` with zero server rewrite rules required.

## Phased Roadmap

| Phase | Status | Scope |
| :--- | :--- | :--- |
| **Iter 1a** | **Shipped** | Offline WF-2 soaring forecast prototype (`SampleForecastDataClient`), 4 v1 thermal layers (`PFD`, `W*`, `Hcrit`, `XC`), ensemble stats (`p10`/`p50`/`p90`/`spread`), 4 glider polars, Side/Bottom Meteogram + Skew-T + Split workbench, shareable query-param URLs, offline shaded Alpine relief, and opt-in live basemap flags. |
| **Iter 1b** | **Planned (not yet available)** | Live MeteoSwiss Open Government Data (OGD) `ICON-CH1-EPS` / `ICON-CH2-EPS` ingestion and backend API integration behind `VITE_DATA_PROVIDER=http` (`HttpForecastDataClient` is currently an unshipped stub throwing `UnsupportedProviderError`). |
| **Iter 2** | **Planned (not yet available)** | Additional meteorological layers beyond v1 thermals (cloud cover, winds aloft, convergence, and wave indicators). |
| **Iter 3** | **Planned (not yet available)** | Cross-country task/route planning, airspace overlays, and multi-region expansion beyond the Alpine domain. |

## Attribution & Safety Disclaimer

- Sample forecast schemas and parameter conventions are modeled after public **MeteoSwiss Open Government Data (OGD, CC-BY)** `ICON-CH1-EPS` / `ICON-CH2-EPS` specifications.
- **Not for official flight briefings:** Bundled forecasts are synthetic offline sample data covering v1 thermal layers only. Always verify official meteorological and aviation briefings prior to flight.
