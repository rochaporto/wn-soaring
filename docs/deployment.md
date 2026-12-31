# Deployment Guide

> [!CAUTION]
> **Offline Prototype & Aviation Safety Notice:** `wn-soaring` (WF-2 prototype) runs on **offline sample data**, covers **v1 thermal-only layers** (`PFD`, `W*`, `Hcrit`, `XC`), and is **not for official flight briefings**. Always consult official meteorological, wind, cloud, precipitation, and airspace briefings before flight.

`wn-soaring` compiles to a self-contained static bundle (`dist/`) with **zero backend requirements**. By default (`offline-relief` basemap + `VITE_DATA_PROVIDER=sample`), the built site requires **zero API keys** and makes **zero outbound network requests**.

**Prerequisites:** Node.js `>= 22.12.0` (`node -v`) and npm.

---

## Build-Time vs. Runtime Configuration

Vite (`vite.config.ts`) configures `envPrefix: ['VITE_', 'ENABLE_']` and **statically inlines** every `VITE_*` and `ENABLE_*` variable into the compiled JavaScript bundle during `vite build` (`npm run build`).

> [!IMPORTANT]
> Passing `VITE_*` or `ENABLE_*` variables at Nginx, CDN, or container **runtime** (for example, `docker run -e ENABLE_LIVE_TILES=true ...`) has **no effect** on an already-built `dist/` bundle. Always pass these flags at **build time** (shell environment, `.env.local`, CI `env:`, or Docker `ARG` / `ENV` before `npm run build`).

### Environment Flag Reference

All flags below are verified against `vite.config.ts`, `src/contracts/env.ts`, and `src/map/basemap/providers.ts`:

| Variable | Source | Values | Default | Build-Time Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `VITE_BASE_PATH` | `vite.config.ts` | Path string (e.g. `/`, `/wn-soaring/`, `./`) | `/` | Sets Vite `base` URL for subpath deployments. Normalized to include leading and trailing slashes (relative `./` is preserved). Shell env takes precedence over `.env*` files. |
| `VITE_DATA_PROVIDER` | `src/contracts/env.ts` | `sample` \| `http` | `sample` | Selects `SampleForecastDataClient` (bundled deterministic offline Alpine fixtures). `http` maps to `HttpForecastDataClient` (`src/data/client/httpClient.ts`), an **unshipped Iteration 1b stub** that performs zero network calls and rejects every request with `UnsupportedProviderError`. |
| `ENABLE_LIVE_TILES` | `src/contracts/env.ts`, `src/map/basemap/providers.ts` | `false` \| `true` (`0` \| `1`) | `false` | Opts in to OpenStreetMap (`osm`) live tiles (`Terrain` via OpenTopoMap and `Roads` via OpenStreetMap) in the **Map layout** customizer. Also required alongside `ENABLE_GMAPS_BASEMAP=true` to unlock Google Maps in the UI. |
| `ENABLE_GMAPS_BASEMAP` | `src/contracts/env.ts`, `src/map/basemap/providers.ts` | `false` \| `true` (`0` \| `1`) | `false` | Combined with `ENABLE_LIVE_TILES=true`, unlocks the Google Maps (`gmaps`) Map Tiles API backend (`Terrain`, `Hybrid`, `Satellite`). No API key or session-token env var is built into `src/contracts/env.ts`; see [Live Basemap & Google Maps Key Hygiene](#live-basemap--google-maps-key-hygiene). |

- **Fail-closed validation:** `readWf2Env` (`src/contracts/env.ts`) throws an error on unrecognized `VITE_DATA_PROVIDER` values or non-boolean strings for `ENABLE_LIVE_TILES` / `ENABLE_GMAPS_BASEMAP`.
- **Zero-egress default:** Leaving all flags unset produces a 100% offline build (`offline-relief` shaded Alpine terrain + bundled sample forecast grids) with zero API keys and zero external tile or script requests.

---

## Local Subpath Build & Preview Verification

Before publishing to a subpath host such as GitHub Pages (`/wn-soaring/`), verify the production bundle locally using `VITE_BASE_PATH` and the `preview` script in `package.json` (typical build time is well under 30 s):

```bash
npm ci
VITE_BASE_PATH=/wn-soaring/ npm run build
VITE_BASE_PATH=/wn-soaring/ npm run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

Verify the following in your browser before deploying:

1. **Subpath asset URLs:** Open `http://127.0.0.1:4173/wn-soaring/` and confirm in DevTools → Network that every JS and CSS asset loads from `/wn-soaring/assets/...` with **zero 404 errors**.
2. **Deep-link reload without server rewrites:** Click **Share view** (or open a query-parameter URL such as `http://127.0.0.1:4173/wn-soaring/?layer=wstar&day=0&hour=13&pt=LSZS`) and reload the page. Because `src/state/urlCodec.ts` stores all shareable view state in query parameters (`?layer=&day=&hour=&stat=&polar=&basemap=&view=&dock=&z=&pt=&scenario=`), deep links reload cleanly with **zero server rewrite rules**.

---

## Static Hosting Recipes

### 1. GitHub Pages (Subpath `/wn-soaring/`)

This repository ships a least-privilege GitHub Actions workflow at `.github/workflows/pages.yml`.

1. In your GitHub repository, open **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. Push to `main` (or trigger **Actions → Deploy GitHub Pages → Run workflow** via `workflow_dispatch`).

What `.github/workflows/pages.yml` does:

- Runs with job-scoped least-privilege permissions (top-level `contents: read`; read-only `build` job with `contents: read`, `pages: read`, and `persist-credentials: false`; `pages: write` and `id-token: write` scoped strictly to the `deploy` job) and `concurrency: { group: pages, cancel-in-progress: false }`.
- Installs dependencies cleanly with `actions/setup-node@v4` (`node-version: '22'`, `cache: 'npm'`) and `npm ci`.
- Injects `VITE_BASE_PATH="/${{ github.event.repository.name }}/"` (producing `/wn-soaring/` for `rochaporto/wn-soaring`) during `npm run build` so all asset URLs resolve under the project Pages subpath.
- Uploads `dist` via `actions/upload-pages-artifact@v3` and deploys via `actions/deploy-pages@v4`.

> [!TIP]
> If you attach a **custom root domain** (served at `/` instead of `/wn-soaring/`), set `VITE_BASE_PATH: "/"` (or use `${{ steps.pages.outputs.base_path }}`, which `vite.config.ts` normalizes to `"/"` when empty).

---

### 2. Static CDN / Nginx & Generic Static Object Storage

#### Nginx (`nginx.conf`)

Build for root hosting (`VITE_BASE_PATH=/`) or a subpath (`VITE_BASE_PATH=/wn-soaring/`), copy `dist/` to `/usr/share/nginx/html`, and serve it with immutable caching for hashed Vite assets:

```nginx
server {
  listen 80;
  server_name _;
  root /usr/share/nginx/html;
  index index.html;

  # Content-hashed Vite bundles can be cached indefinitely.
  location /assets/ {
    add_header Cache-Control "public, max-age=31536000, immutable";
    try_files $uri =404;
  }

  # Keep index.html uncached so new deployments take effect immediately.
  location = /index.html {
    add_header Cache-Control "no-cache";
  }

  # Query-param deep links (src/state/urlCodec.ts) require zero SPA path rewrites.
  location / {
    try_files $uri $uri/ =404;
  }
}
```

> [!NOTE]
> Because `src/state/urlCodec.ts` encodes view state in URL query parameters (`?layer=...&pt=...`) rather than client-side history paths, `try_files $uri $uri/ =404;` works out of the box with **zero SPA rewrite rules**. For subpath hosting under Nginx (e.g. `VITE_BASE_PATH=/wn-soaring/`), mount `dist/` at `/usr/share/nginx/html/wn-soaring/` (or use `alias`) and apply the immutable header to `location /wn-soaring/assets/`.

#### Generic Static Object Storage

You can host `dist/` from any user-owned static object bucket behind an HTTPS CDN (such as an S3-compatible bucket, Cloudflare R2, or a user-owned cloud storage bucket):

1. Build with the `VITE_BASE_PATH` matching your bucket/CDN mount point (`/` at the bucket root or `/<prefix>/` under a subpath):

   ```bash
   VITE_BASE_PATH=/ npm run build
   ```

2. Upload hashed assets with immutable caching and `index.html` with `no-cache`, replacing `<your-bucket-name>` with your own public/CDN-backed bucket:

   ```bash
   # Example: S3-compatible static bucket
   aws s3 sync dist/assets/ s3://<your-bucket-name>/assets/ \
     --delete --cache-control "public, max-age=31536000, immutable"
   aws s3 cp dist/index.html s3://<your-bucket-name>/index.html \
     --cache-control "no-cache"

   # Example: generic GCS static bucket (user-owned)
   gcloud storage rsync --recursive --delete-unmatched-destination-objects \
     --cache-control="public, max-age=31536000, immutable" \
     dist/assets gs://<your-bucket-name>/assets
   gcloud storage cp --cache-control="no-cache" \
     dist/index.html gs://<your-bucket-name>/index.html
   ```

3. Set `index.html` as the static website index document on `<your-bucket-name>` and serve over HTTPS through your CDN or load balancer. No SPA rewrite rules are required for `Share view` query-parameter links.

---

### 3. Multi-Stage Static Docker Image

Save the `nginx.conf` above alongside the following multi-stage `Dockerfile`. Every Vite flag is declared as a build-time `ARG` and exported via `ENV` before `npm run build`:

```dockerfile
# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ARG VITE_BASE_PATH=/
ARG VITE_DATA_PROVIDER=sample
ARG ENABLE_LIVE_TILES=false
ARG ENABLE_GMAPS_BASEMAP=false

ENV VITE_BASE_PATH=${VITE_BASE_PATH} \
    VITE_DATA_PROVIDER=${VITE_DATA_PROVIDER} \
    ENABLE_LIVE_TILES=${ENABLE_LIVE_TILES} \
    ENABLE_GMAPS_BASEMAP=${ENABLE_GMAPS_BASEMAP}

RUN npm run build

FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
```

Build and run locally (remember to pass flags via `--build-arg`, not `docker run -e`):

```bash
docker build \
  --build-arg VITE_BASE_PATH=/ \
  --build-arg ENABLE_LIVE_TILES=false \
  --build-arg ENABLE_GMAPS_BASEMAP=false \
  -t wn-soaring:static .

docker run --rm -p 8080:80 wn-soaring:static
```

Open `http://127.0.0.1:8080` to verify the container serves the static bundle cleanly.

---

## Live Basemap & Google Maps Key Hygiene

Default builds render the bundled `offline-relief` Alpine shaded relief with **zero API keys**, **zero external tile requests**, and **zero third-party `<script>` tags**. Live basemap providers are strictly opt-in:

### OpenStreetMap (`ENABLE_LIVE_TILES=true`)

- `OsmBasemapProvider` (`src/map/basemap/providers.ts`) requests pure HTTPS raster tiles from:
  - `https://tile.opentopomap.org/{z}/{x}/{y}.png` (`terrain` style)
  - `https://tile.openstreetmap.org/{z}/{x}/{y}.png` (`roads` style)
- `satellite` is not provided by OpenStreetMap and falls back to `terrain` with an in-app notice.
- **Usage policy & attribution:** Follow the OpenStreetMap Tile Usage Policy and OpenTopoMap fair-use guidelines, preserve `© OpenStreetMap contributors` / `© OpenTopoMap` attribution, and avoid high-volume uncached traffic against community tile servers (use a dedicated or self-hosted tile server for busy public deployments).

### Google Maps Map Tiles API (`ENABLE_LIVE_TILES=true` + `ENABLE_GMAPS_BASEMAP=true`)

- **UI gating:** Unlocking Google Maps in **Map layout** (`MapLayoutPopover` / `selectEffectiveBasemapBackend`) requires **both** `ENABLE_LIVE_TILES=true` and `ENABLE_GMAPS_BASEMAP=true` at build time.
- **Session token & fallback behavior (`src/map/basemap/providers.ts`):** `GoogleMapsBasemapProvider` uses pure HTTPS 2D tile URLs (`https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=<token>&key=<key>`) without injecting third-party `<script>` tags. It requires both `gmapsApiKey` and `gmapsSessionToken` in `BasemapProviderConfig` (where the short-lived session token is obtained from the Map Tiles API `createSession` endpoint for the active map type: `terrain`, `roadmap`, or `satellite`). If either credential is omitted, the app safely renders the bundled `offline-relief` fallback and displays a notice asking for a referrer-restricted Map Tiles API key and session token.
- **Key hygiene & billing safety:**
  1. **Never commit secrets or API keys** to git or public repositories.
  2. **Use gitignored local env files:** `.gitignore` ignores `.env`, `.env.local`, and `.env*.local` so local build overrides stay untracked.
  3. **Enforce strict HTTP referrer restrictions:** Restrict browser-facing keys to your exact deployed origin(s) (for example, `https://<your-org>.github.io/*` or `https://<your-domain>/*`).
  4. **Scope keys to Map Tiles API only:** Restrict the API key solely to **Map Tiles API** so it cannot be abused against unrelated APIs.
  5. **Protect quotas & session minting:** Configure daily quota limits and budget alerts on your project. Because anything inlined into a static frontend bundle is readable by browsers, treat client-side keys as public-with-referrer-restriction and use a lightweight server-side token broker for short-lived `gmapsSessionToken` creation if you graduate beyond static prototyping.

---

## Scope Boundary & Related Guides

- **Out of scope for WF-2 static hosting:** Live forecast backends, operational weather-model ingestion/ETL pipelines, and authenticated API servers are **deferred to Iteration 1b**. Keep `VITE_DATA_PROVIDER=sample` for all WF-2 deployments.
- **Navigation:**
  - [Project Overview & Quick Start](../README.md)
  - [Local Installation & Development Guide](installation.md)
