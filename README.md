# wn-soaring

Interactive static web application for Alpine & Southern Central Europe soaring forecasts (`ICON-CH1` / `ICON-CH2` schema), built with Vite, React, TypeScript, and Vitest.

## Overview & Scope

`wn-soaring` delivers a frontend-first soaring forecast interface inspired by TopTherm and SkySight behind a strict asynchronous `ForecastDataClient` contract so the UI runs 100% offline against deterministic sample fixtures today and swaps cleanly to a live HTTP backend later with zero UI refactor.

### In Scope (v1)

- **Core 4 soaring layers:**
  - **Predicted thermals (`wstar`)**: quantized `uint8` (`byte * 0.05 m/s`), transparent below `0.5 m/s` (`byte < 10`)
  - **Potential flight distance (`pfd`)**: quantized `uint8` (`byte * 5 km`), transparent below `80 km` (`byte < 16`)
  - **Thermal height (`hcrit`)**: quantized `uint8` (`byte * 25 m MSL`), transparent when `hcrit_msl - hsurf < 300 m AGL`
  - **XC speed (`xc`)**: quantized `uint8` (`byte * 1 km/h`), transparent below `40 km/h` (`byte < 40`)
- **Ensemble statistics & polars:** `p10` / `p50` / `p90` / `spread` across 4 glider polars (`club`, `15m`, `18m`, `open`) and 5 forecast days (`D+0..D+4`).
- **Spatial domain:** EPSG:3857 `z=7` tiles `65..69 × 43..46` covering the Alps and Southern Central Europe with 7 reference airfields (`LSZS`, `LSPU`, `LSZX`, `LSPA`, `LSGN`, `LOWI`, `EDPA`).
- **Accessibility & themes:** Sunlit Light (default) and Dark WCAG AA (`>= 4.5:1`) CSS tokens, system font stack (zero external CDN requests), and opt-in CVD-safe palette.

### Non-Goals (Deferred)

- Live MeteoSwiss STAC ingestion, GRIB2/ecCodes ETL, or cloud infrastructure deployment
- Cloudbase, cloud cover, precipitation, or multi-level wind map overlays (deferred to later iterations)
- User authentication servers, route/airspace task editors, or official aviation flight briefings

## Offline Setup & Verification Commands

All dependencies are pinned in `package.json` and `package-lock.json` and run completely offline once installed:

```bash
npm ci
npm run typecheck   # tsc --noEmit (strict + noUncheckedIndexedAccess)
npm test            # vitest run
npm run build       # vite build -> dist/
npm run preview     # preview static dist/ bundle locally
```

### Data Provider Flag

The data client factory honors `VITE_DATA_PROVIDER`:

- `VITE_DATA_PROVIDER=sample` (default): offline deterministic sample client boundary
- `VITE_DATA_PROVIDER=http`: typed `HttpForecastDataClient` boundary stub (deferred to live backend integration)

## Contract & Module Layout

```text
├── index.html                           # Static entry (system fonts only, zero CDN links)
├── package.json / package-lock.json     # Exact pinned offline-resolvable toolchain
├── tsconfig.json                        # strict + noUncheckedIndexedAccess
├── vite.config.ts / vitest.config.ts    # Build & test configs
└── src/
    ├── main.tsx                         # App entry loading theme tokens
    ├── App.tsx                          # Minimal runnable bootstrap shell
    ├── contracts/
    │   ├── types.ts                     # Immutable domain & wire types + strict manifest decoder
    │   ├── clientFactory.ts             # createForecastDataClient + HttpForecastDataClient stub
    │   └── __tests__/contracts.test.ts  # Factory, strict decoder & union guard tests
    ├── domain/
    │   ├── soaring.ts                   # uint8 decoders, cutoffs, AGL, units, polars, dates, Mercator
    │   ├── palettes.ts                  # SkySight discrete bands, RGB stops & CVD-safe palette
    │   └── __tests__/soaring.test.ts    # BVA quantization, units, Mercator & palette tests
    └── theme/
        └── tokens.css                   # Light Sunlit & Dark WCAG AA CSS custom properties
```

## Disclaimer

Sample forecast data (offline prototype) · v1 thermal layers only — not for official flight briefings.
