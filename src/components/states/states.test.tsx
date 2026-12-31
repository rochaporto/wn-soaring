/// <reference types="vite/client" />
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Wf2Env } from '../../contracts/env';
import type {
  CycleManifest,
  DemoScenario,
  ForecastDataClient,
  LayerGridRequest,
  PointAnalysisRequest,
  PointAnalysisResponse,
  QuantizedLayerGrid,
  TerrainElevationGrid,
} from '../../contracts/forecast';
import {
  ForecastUnavailableError,
  RbacAccessError,
  SampleForecastDataClient,
} from '../../data/client';
import {
  CANONICAL_AIRFIELDS,
  DAYLIGHT_HOURS,
  DOMAIN_BOUNDS,
  DOMAIN_CENTER,
  DOMAIN_TILE_Z,
  isInsideDomain,
  modelForDay,
} from '../../domain/geo';
import { SAMPLE_ATTRIBUTION, SAMPLE_DISCLAIMER } from '../../domain/units';
import {
  createPreferencesStorage,
  ForecastStoreProvider,
  parseUrlState,
  useForecastStore,
  type ForecastStoreContextValue,
  type StorageLike,
} from '../../state';
import {
  DEMO_SCENARIO_OPTIONS,
  DevScenarioHarness,
  isOutsideDomainState,
  OUTSIDE_DOMAIN_PREVIEW_POINT,
  resolveUiStateVisibility,
  StateOverlays,
  type StateOverlaysPlacement,
} from './index';

const DEFAULT_ENV: Wf2Env = {
  dataProvider: 'sample',
  enableLiveTiles: false,
  enableGmapsBasemap: false,
};

function createMemoryStorageLike(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function makeManifest(opts?: { ch1Stale?: boolean; ch2Stale?: boolean }): CycleManifest {
  return {
    schema_version: 1,
    data_mode: 'sample',
    updated_utc: '2026-12-30T05:18:00Z',
    models: {
      'icon-ch1': {
        init_time: opts?.ch1Stale ? '2026-12-30T00:00:00Z' : '2026-12-30T03:00:00Z',
        resolution_km: 1.0,
        members: 11,
        horizon_hours: 33,
        stale: opts?.ch1Stale ?? false,
      },
      'icon-ch2': {
        init_time: '2026-12-30T00:00:00Z',
        resolution_km: 2.1,
        members: 21,
        horizon_hours: 120,
        stale: opts?.ch2Stale ?? false,
      },
    },
    airfields: CANONICAL_AIRFIELDS,
    title: 'Alpine Soaring Forecast',
    source: SAMPLE_ATTRIBUTION,
    disclaimer: SAMPLE_DISCLAIMER,
  };
}

function makeFakeTerrainGrid(): TerrainElevationGrid {
  return {
    width: 4,
    height: 4,
    bounds: DOMAIN_BOUNDS,
    hsurf_m: new Uint16Array(16).fill(1100),
  };
}

function makeFakeLayerGrid(req: LayerGridRequest): QuantizedLayerGrid {
  const val = req.scenario === 'empty' ? 0 : 80;
  return {
    layer: req.layer,
    stat: req.stat,
    model: modelForDay(req.day),
    day: req.day,
    hour: req.hour,
    polar: req.polar,
    width: 4,
    height: 4,
    bounds: DOMAIN_BOUNDS,
    values: new Uint8Array(16).fill(val),
    hsurf_m: req.layer === 'hcrit' ? new Uint16Array(16).fill(1100) : undefined,
    maxValue: req.scenario === 'empty' ? 0 : 400,
  };
}

function makeFakePointAnalysis(req: PointAnalysisRequest): PointAnalysisResponse {
  const inside = isInsideDomain(req.lat, req.lng);
  const airfield = CANONICAL_AIRFIELDS.find(
    (af) => Math.abs(af.lat - req.lat) < 0.05 && Math.abs(af.lng - req.lng) < 0.05,
  );
  const pfd = req.scenario === 'empty' ? 0 : 420;
  return {
    lat: req.lat,
    lng: req.lng,
    hsurf_m: inside ? (airfield?.elev_m ?? 900) : 0,
    inside_domain: inside,
    model: modelForDay(req.day),
    day: req.day,
    airfield,
    attribution: SAMPLE_ATTRIBUTION,
    disclaimer: SAMPLE_DISCLAIMER,
    hours: DAYLIGHT_HOURS,
    pfd_by_polar: {
      club: { p10: Math.round(pfd * 0.7), p50: Math.round(pfd * 0.8), p90: Math.round(pfd * 0.9) },
      '15m': { p10: Math.round(pfd * 0.8), p50: Math.round(pfd * 0.9), p90: pfd },
      '18m': { p10: Math.round(pfd * 0.85), p50: pfd, p90: Math.round(pfd * 1.15) },
      open: { p10: Math.round(pfd * 0.95), p50: Math.round(pfd * 1.1), p90: Math.round(pfd * 1.25) },
    },
    wstar: DAYLIGHT_HOURS.map(() => (req.scenario === 'empty' ? 0.1 : 2.2)),
    hcrit_msl: DAYLIGHT_HOURS.map(() => (req.scenario === 'empty' ? 1050 : 2800)),
    hcrit_agl: DAYLIGHT_HOURS.map(() => (req.scenario === 'empty' ? 150 : 1900)),
    xc_by_polar: {
      club: DAYLIGHT_HOURS.map(() => (req.scenario === 'empty' ? 0 : 75)),
      '15m': DAYLIGHT_HOURS.map(() => (req.scenario === 'empty' ? 0 : 88)),
      '18m': DAYLIGHT_HOURS.map(() => (req.scenario === 'empty' ? 0 : 102)),
      open: DAYLIGHT_HOURS.map(() => (req.scenario === 'empty' ? 0 : 114)),
    },
    skewt_by_hour: {},
  };
}

function createFakeClient(overrides?: {
  getLatestManifest?: ForecastDataClient['getLatestManifest'];
  getLayerGrid?: ForecastDataClient['getLayerGrid'];
  getPointAnalysis?: ForecastDataClient['getPointAnalysis'];
  ch1Stale?: boolean;
  ch2Stale?: boolean;
}) {
  const getLatestManifest = vi.fn(
    overrides?.getLatestManifest ??
      (async (_scenario?: DemoScenario) =>
        makeManifest({ ch1Stale: overrides?.ch1Stale, ch2Stale: overrides?.ch2Stale })),
  );
  const getTerrainGrid = vi.fn(async () => makeFakeTerrainGrid());
  const getLayerGrid = vi.fn(
    overrides?.getLayerGrid ?? (async (req: LayerGridRequest) => makeFakeLayerGrid(req)),
  );
  const getPointAnalysis = vi.fn(
    overrides?.getPointAnalysis ?? (async (req: PointAnalysisRequest) => makeFakePointAnalysis(req)),
  );

  const client: ForecastDataClient = {
    mode: 'sample',
    getLatestManifest,
    getTerrainGrid,
    getLayerGrid,
    getPointAnalysis,
  };

  return { client, getLatestManifest, getTerrainGrid, getLayerGrid, getPointAnalysis };
}

function StoreBridge({ onChange }: { onChange: (ctx: ForecastStoreContextValue) => void }) {
  const ctx = useForecastStore();
  useEffect(() => {
    onChange(ctx);
  }, [ctx, onChange]);
  return null;
}

function renderWithStore(opts: {
  client?: ForecastDataClient;
  initialSearch?: string;
  syncUrl?: boolean;
  placement?: StateOverlaysPlacement;
  includeHarness?: boolean;
  defaultCollapsed?: boolean;
  extra?: ReactNode;
}) {
  let latestStore: ForecastStoreContextValue | null = null;
  const storage = createPreferencesStorage(createMemoryStorageLike());
  const client = opts.client ?? createFakeClient().client;

  const utils = render(
    <ForecastStoreProvider
      client={client}
      initialSearch={opts.initialSearch ?? ''}
      env={DEFAULT_ENV}
      storage={storage}
      syncUrl={opts.syncUrl ?? false}
    >
      <StoreBridge
        onChange={(ctx) => {
          latestStore = ctx;
        }}
      />
      {opts.includeHarness ? <DevScenarioHarness defaultCollapsed={opts.defaultCollapsed} /> : null}
      <StateOverlays placement={opts.placement} />
      {opts.extra ?? null}
    </ForecastStoreProvider>,
  );

  return {
    ...utils,
    getStore(): ForecastStoreContextValue {
      if (!latestStore) {
        throw new Error('ForecastStore not mounted');
      }
      return latestStore;
    },
  };
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('stateLogic pure visibility and domain boundary rules', () => {
  const baseInput = {
    scenario: 'populated' as DemoScenario,
    stale: false,
    outsideDomain: false,
    centerLat: DOMAIN_CENTER.lat,
    centerLng: DOMAIN_CENTER.lng,
    manifest: makeManifest(),
    layerGrid: makeFakeLayerGrid({
      layer: 'pfd',
      day: 0,
      hour: 14,
      stat: 'p50',
      polar: '18m',
      scenario: 'populated',
    }),
    manifestLoading: false,
    layerLoading: false,
    manifestError: null,
    layerError: null,
    terrainError: null,
  };

  it('detects outside-domain on both selectedPoint flag and viewport center bounds', () => {
    expect(isOutsideDomainState({ outsideDomain: false, centerLat: DOMAIN_CENTER.lat, centerLng: DOMAIN_CENTER.lng })).toBe(false);
    expect(isOutsideDomainState({ outsideDomain: false, centerLat: DOMAIN_BOUNDS.north, centerLng: DOMAIN_BOUNDS.east })).toBe(false);
    expect(isOutsideDomainState({ outsideDomain: false, centerLat: DOMAIN_BOUNDS.south, centerLng: DOMAIN_BOUNDS.west })).toBe(false);
    expect(isOutsideDomainState({ outsideDomain: false, centerLat: DOMAIN_BOUNDS.north + 0.01, centerLng: DOMAIN_CENTER.lng })).toBe(true);
    expect(isOutsideDomainState({ outsideDomain: false, centerLat: DOMAIN_CENTER.lat, centerLng: DOMAIN_BOUNDS.west - 0.01 })).toBe(true);
    expect(isOutsideDomainState({ outsideDomain: true, centerLat: DOMAIN_CENTER.lat, centerLng: DOMAIN_CENTER.lng })).toBe(true);
  });

  it('resolves all 5 DemoScenario modes and orthogonal runtime flags with exact precedence', () => {
    expect(resolveUiStateVisibility(baseInput)).toEqual({
      showRbacOverlay: false,
      showErrorOverlay: false,
      showLoadingOverlay: false,
      showInlineLoading: false,
      showEmptyOverlay: false,
      showStaleBanner: false,
      showOutsideDomainBanner: false,
      errorMessage: null,
    });

    // Initial load (manifest === null or first grid pending) uses blocking loading overlay.
    const initialLoadVis = resolveUiStateVisibility({
      ...baseInput,
      manifest: null,
      layerGrid: null,
      manifestLoading: true,
      layerLoading: true,
      hasLoadedOnce: false,
    });
    expect(initialLoadVis.showLoadingOverlay).toBe(true);
    expect(initialLoadVis.showInlineLoading).toBe(false);

    // Subsequent hour-scrub / layer-switch refetch uses non-blocking inline loading indicator.
    const refetchVis = resolveUiStateVisibility({
      ...baseInput,
      layerGrid: null,
      layerLoading: true,
      hasLoadedOnce: true,
    });
    expect(refetchVis.showLoadingOverlay).toBe(false);
    expect(refetchVis.showInlineLoading).toBe(true);

    // Orthogonal runtime states in populated mode do not trigger blocking overlays.
    const orthogonal = resolveUiStateVisibility({
      ...baseInput,
      stale: true,
      outsideDomain: true,
    });
    expect(orthogonal.showStaleBanner).toBe(true);
    expect(orthogonal.showOutsideDomainBanner).toBe(true);
    expect(orthogonal.showErrorOverlay).toBe(false);
    expect(orthogonal.showLoadingOverlay).toBe(false);
    expect(orthogonal.showEmptyOverlay).toBe(false);
    expect(orthogonal.showRbacOverlay).toBe(false);

    // Empty scenario shows empty overlay even if initial loading flag is momentarily true.
    const emptyVis = resolveUiStateVisibility({
      ...baseInput,
      scenario: 'empty',
      layerLoading: true,
    });
    expect(emptyVis.showEmptyOverlay).toBe(true);
    expect(emptyVis.showLoadingOverlay).toBe(false);

    // Loading scenario stays visible even after async client finishes loading.
    const loadingVis = resolveUiStateVisibility({
      ...baseInput,
      scenario: 'loading',
      manifestLoading: false,
      layerLoading: false,
    });
    expect(loadingVis.showLoadingOverlay).toBe(true);
    expect(loadingVis.showEmptyOverlay).toBe(false);

    // Error scenario suppresses separate stale banner so there is no duplicate alert/button.
    const errorVis = resolveUiStateVisibility({
      ...baseInput,
      scenario: 'error',
      stale: true,
      manifestError: 'Latest 03Z ICON-CH1 forecast cycle unavailable',
    });
    expect(errorVis.showErrorOverlay).toBe(true);
    expect(errorVis.showStaleBanner).toBe(false);
    expect(errorVis.errorMessage).toBe('Latest 03Z ICON-CH1 forecast cycle unavailable');

    // RBAC gate takes highest precedence over errors and orthogonal banners.
    const rbacVis = resolveUiStateVisibility({
      ...baseInput,
      scenario: 'rbac',
      stale: true,
      outsideDomain: true,
      manifestError: 'Trusted Tester access required to load forecast data',
    });
    expect(rbacVis.showRbacOverlay).toBe(true);
    expect(rbacVis.showErrorOverlay).toBe(false);
    expect(rbacVis.showStaleBanner).toBe(false);
    expect(rbacVis.showOutsideDomainBanner).toBe(false);
  });

  it('exposes all 5 canonical DemoScenario options without duplicates', () => {
    expect(DEMO_SCENARIO_OPTIONS.map((o) => o.id)).toEqual([
      'populated',
      'empty',
      'loading',
      'error',
      'rbac',
    ]);
  });
});

describe('StateOverlays', () => {
  it('renders no overlays or banners once populated scenario finishes loading', async () => {
    const fake = createFakeClient();
    const { container } = renderWithStore({ client: fake.client });

    await waitFor(() => {
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(container.querySelector('[data-state-overlay]')).toBeNull();
    expect(container.querySelector('[data-state-banner]')).toBeNull();
  });

  it('renders non-blocking stale 00Z banner and invokes ForecastStore retry recovery on Check again', async () => {
    let manifestCallCount = 0;
    const fake = createFakeClient({
      getLatestManifest: async () => {
        manifestCallCount += 1;
        return makeManifest({ ch1Stale: manifestCallCount === 1 });
      },
    });
    const unrelatedClick = vi.fn();

    const { getStore } = renderWithStore({
      client: fake.client,
      extra: (
        <button type="button" onClick={unrelatedClick}>
          Unrelated map control
        </button>
      ),
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('03Z ICON-CH1 cycle delayed — showing prior 00Z run');
    expect(getStore().state.scenario).toBe('populated');

    // Unrelated control remains interactive while non-blocking stale banner is visible.
    fireEvent.click(screen.getByRole('button', { name: 'Unrelated map control' }));
    expect(unrelatedClick).toHaveBeenCalledTimes(1);

    // Clicking Check again invokes ForecastStore retry and clears stale banner on fresh manifest.
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));

    await waitFor(() => {
      expect(fake.getLatestManifest).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
    });
    expect(getStore().state.stale).toBe(false);
  });

  it('renders non-blocking outsideDomain banner on out-of-domain click or pan and recenters on Alps', async () => {
    const fake = createFakeClient();
    const unrelatedClick = vi.fn();
    const { getStore } = renderWithStore({
      client: fake.client,
      extra: (
        <button type="button" onClick={unrelatedClick}>
          Layer switch control
        </button>
      ),
    });

    await waitFor(() => {
      expect(getStore().state.manifest).not.toBeNull();
    });

    // 1. Clicking coordinates outside ICON-CH Alpine domain triggers outsideDomain banner.
    act(() => {
      getStore().actions.selectCoords(
        OUTSIDE_DOMAIN_PREVIEW_POINT.lat,
        OUTSIDE_DOMAIN_PREVIEW_POINT.lng,
      );
      getStore().actions.setViewport({
        zoom: 9.5,
        centerLat: OUTSIDE_DOMAIN_PREVIEW_POINT.lat,
        centerLng: OUTSIDE_DOMAIN_PREVIEW_POINT.lng,
      });
    });

    const statusBanner = await screen.findByRole('status');
    expect(statusBanner.textContent).toMatch(/outside.*ICON-CH.*domain/i);

    // Unrelated control remains clickable while non-blocking banner is visible.
    fireEvent.click(screen.getByRole('button', { name: 'Layer switch control' }));
    expect(unrelatedClick).toHaveBeenCalledTimes(1);

    // Clicking Recenter on Alps restores viewport to DOMAIN_CENTER & default zoom and clears outsideDomain.
    fireEvent.click(screen.getByRole('button', { name: 'Recenter on Alps' }));

    await waitFor(() => {
      expect(screen.queryByText(/Recenter on Alps/i)).toBeNull();
    });
    expect(getStore().state.outsideDomain).toBe(false);
    expect(getStore().state.centerLat).toBe(DOMAIN_CENTER.lat);
    expect(getStore().state.centerLng).toBe(DOMAIN_CENTER.lng);
    expect(getStore().state.zoom).toBe(DOMAIN_TILE_Z);
    expect(getStore().state.selectedPoint).toEqual({
      kind: 'airfield',
      id: 'LSZS',
      lat: CANONICAL_AIRFIELDS[0]!.lat,
      lng: CANONICAL_AIRFIELDS[0]!.lng,
    });

    // 2. Panning map viewport outside domain (even with an in-domain selected point) shows panned coords with W/S hemispheres.
    act(() => {
      getStore().actions.setViewport({ centerLat: 53.0, centerLng: -2.5 });
    });
    const pannedBanner = await screen.findByRole('status');
    expect(pannedBanner.textContent).toContain('53.00°N, 2.50°W');
    expect(pannedBanner.textContent).not.toContain('46.53°N');

    fireEvent.click(screen.getByRole('button', { name: 'Recenter on Alps' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Recenter on Alps' })).toBeNull();
    });
    expect(getStore().state.centerLat).toBe(DOMAIN_CENTER.lat);
    expect(getStore().state.centerLng).toBe(DOMAIN_CENTER.lng);
  });

  it('preserves in-domain airfield, in-domain coords, and null selection when recentering from an out-of-domain pan', async () => {
    const fake = createFakeClient();
    const { getStore } = renderWithStore({ client: fake.client, syncUrl: true });
    const lowi = CANONICAL_AIRFIELDS.find((af) => af.id === 'LOWI')!;

    await waitFor(() => {
      expect(getStore().state.manifest).not.toBeNull();
    });

    // 1. Pilot selects LOWI, pans map center outside domain, and clicks Recenter on Alps.
    act(() => {
      getStore().actions.selectAirfield('LOWI');
    });
    await waitFor(() => {
      const pt = getStore().state.selectedPoint;
      expect(pt?.kind === 'airfield' ? pt.id : null).toBe('LOWI');
    });
    const pointCallsBeforePan = fake.getPointAnalysis.mock.calls.length;

    act(() => {
      getStore().actions.setViewport({ zoom: 9, centerLat: 53.0, centerLng: 13.0 });
    });
    expect(await screen.findByRole('button', { name: 'Recenter on Alps' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Recenter on Alps' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Recenter on Alps' })).toBeNull();
    });

    expect(getStore().state.centerLat).toBe(DOMAIN_CENTER.lat);
    expect(getStore().state.centerLng).toBe(DOMAIN_CENTER.lng);
    expect(getStore().state.zoom).toBe(DOMAIN_TILE_Z);
    expect(getStore().state.selectedPoint).toEqual({
      kind: 'airfield',
      id: 'LOWI',
      lat: lowi.lat,
      lng: lowi.lng,
    });
    expect(getStore().actions.shareUrl()).toContain('pt=LOWI');
    expect(window.location.search).toContain('pt=LOWI');
    expect(fake.getPointAnalysis.mock.calls.length).toBe(pointCallsBeforePan);

    // 2. Pilot selects in-domain coordinates, pans outside domain, and clicks Recenter on Alps.
    act(() => {
      getStore().actions.selectCoords(47.0, 9.5);
    });
    await waitFor(() => {
      expect(getStore().state.selectedPoint).toEqual({ kind: 'coords', lat: 47.0, lng: 9.5 });
    });

    act(() => {
      getStore().actions.setViewport({ centerLat: 53.5, centerLng: -1.5 });
    });
    expect(await screen.findByRole('button', { name: 'Recenter on Alps' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Recenter on Alps' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Recenter on Alps' })).toBeNull();
    });

    expect(getStore().state.selectedPoint).toEqual({ kind: 'coords', lat: 47.0, lng: 9.5 });
    expect(getStore().actions.shareUrl()).toContain('pt=47,9.5');

    // 3. Pilot has no selected point, pans outside domain, and clicks Recenter on Alps.
    act(() => {
      getStore().actions.clearSelectedPoint();
      getStore().actions.setViewport({ centerLat: 53.5, centerLng: 13.0 });
    });
    expect(await screen.findByRole('button', { name: 'Recenter on Alps' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Recenter on Alps' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Recenter on Alps' })).toBeNull();
    });

    expect(getStore().state.selectedPoint).toBeNull();
    expect(getStore().state.centerLat).toBe(DOMAIN_CENTER.lat);
    expect(getStore().state.centerLng).toBe(DOMAIN_CENTER.lng);
  });

  it('renders stale and outsideDomain banners simultaneously without blocking controls', async () => {
    const fake = createFakeClient({ ch1Stale: true });
    const { getStore } = renderWithStore({ client: fake.client });

    await screen.findByRole('alert');

    act(() => {
      getStore().actions.selectCoords(52.52, 13.4);
    });

    expect(screen.getByRole('alert').textContent).toContain(
      '03Z ICON-CH1 cycle delayed — showing prior 00Z run',
    );
    expect(screen.getByRole('status').textContent).toMatch(/outside.*ICON-CH.*domain/i);
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Recenter on Alps' })).toBeTruthy();
  });

  it('renders empty overlay copy for non-soarable empty scenario', async () => {
    const client = new SampleForecastDataClient({ loadingDelayMs: 0 });
    renderWithStore({ client, initialSearch: '?scenario=empty' });

    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('No soarable thermals forecast');
    expect(status.textContent).toContain('W* < 0.5 m/s');
    expect(status.textContent).toContain('300 m AGL');
  });

  it('renders accessible loading skeleton overlay for loading scenario and in-flight populated loads', async () => {
    // 1. Explicit loading DemoScenario stays visible even with 0ms client delay.
    const sampleClient = new SampleForecastDataClient({ loadingDelayMs: 0 });
    const { unmount } = renderWithStore({ client: sampleClient, initialSearch: '?scenario=loading' });

    const loadingStatus = await screen.findByRole('status');
    expect(loadingStatus.getAttribute('aria-busy')).toBe('true');
    expect(loadingStatus.textContent).toContain('Loading 12 daylight frames (08:00–19:00 local)...');

    unmount();

    // 2. Genuine in-flight fetch in populated scenario shows loading skeleton until resolved.
    let resolveGrid!: (grid: QuantizedLayerGrid) => void;
    const pendingClient = createFakeClient({
      getLayerGrid: () =>
        new Promise<QuantizedLayerGrid>((resolve) => {
          resolveGrid = resolve;
        }),
    });

    renderWithStore({ client: pendingClient.client, initialSearch: '' });

    const pendingStatus = await screen.findByRole('status');
    expect(pendingStatus.textContent).toContain('Loading 12 daylight frames (08:00–19:00 local)...');

    await act(async () => {
      resolveGrid(
        makeFakeLayerGrid({
          layer: 'pfd',
          day: 0,
          hour: 14,
          stat: 'p50',
          polar: '18m',
          scenario: 'populated',
        }),
      );
    });

    await waitFor(() => {
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  it('uses a non-blocking inline loading indicator during hour-scrub and layer-switch refetches after initial load', async () => {
    let callCount = 0;
    let resolveRefetch!: (grid: QuantizedLayerGrid) => void;
    const fake = createFakeClient({
      getLayerGrid: (req) => {
        callCount += 1;
        if (callCount === 1) {
          return Promise.resolve(makeFakeLayerGrid(req));
        }
        return new Promise<QuantizedLayerGrid>((resolve) => {
          resolveRefetch = resolve;
        });
      },
    });
    const mapClick = vi.fn();

    const { container, getStore } = renderWithStore({
      client: fake.client,
      extra: (
        <button type="button" onClick={mapClick}>
          Map scrubber button
        </button>
      ),
    });

    await waitFor(() => {
      expect(getStore().state.manifest).not.toBeNull();
      expect(getStore().state.layerGrid).not.toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
    });

    // Trigger subsequent hour scrub refetch: must NOT flash blocking loading overlay scrim.
    act(() => {
      getStore().actions.setHour(15);
    });

    const inlineIndicator = await screen.findByRole('status');
    expect(inlineIndicator.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('[data-state-indicator="inline-loading"]')).not.toBeNull();
    expect(container.querySelector('[data-state-overlay="loading"]')).toBeNull();

    // Unrelated map control remains unblocked during refetch.
    fireEvent.click(screen.getByRole('button', { name: 'Map scrubber button' }));
    expect(mapClick).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRefetch(
        makeFakeLayerGrid({
          layer: 'pfd',
          day: 0,
          hour: 15,
          stat: 'p50',
          polar: '18m',
          scenario: 'populated',
        }),
      );
    });

    await waitFor(() => {
      expect(container.querySelector('[data-state-indicator="inline-loading"]')).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
    });

    // Subsequent layer switch refetch also uses non-blocking inline indicator (no blocking scrim).
    act(() => {
      getStore().actions.setLayer('wstar');
    });

    expect(await screen.findByRole('status')).toBeTruthy();
    expect(container.querySelector('[data-state-indicator="inline-loading"]')).not.toBeNull();
    expect(container.querySelector('[data-state-overlay="loading"]')).toBeNull();

    await act(async () => {
      resolveRefetch(
        makeFakeLayerGrid({
          layer: 'wstar',
          day: 0,
          hour: 15,
          stat: 'p50',
          polar: '18m',
          scenario: 'populated',
        }),
      );
    });

    await waitFor(() => {
      expect(container.querySelector('[data-state-indicator="inline-loading"]')).toBeNull();
    });
  });

  it('renders error overlay with retry action and fallback guidance, and recovers via ForecastStore.retry()', async () => {
    let shouldFail = true;
    const fake = createFakeClient({
      getLatestManifest: async () => {
        if (shouldFail) {
          throw new ForecastUnavailableError('Latest 03Z ICON-CH1 forecast cycle unavailable');
        }
        return makeManifest();
      },
      getLayerGrid: async (req) => {
        if (shouldFail) {
          throw new ForecastUnavailableError('Latest 03Z ICON-CH1 forecast cycle unavailable');
        }
        return makeFakeLayerGrid(req);
      },
    });

    renderWithStore({ client: fake.client });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Latest 03Z ICON-CH1 forecast cycle unavailable');
    expect(alert.textContent).toMatch(/fallback|retry|populated/i);

    shouldFail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));

    await waitFor(() => {
      expect(fake.getLatestManifest).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('renders error overlay cleanly for scenario=error even with default stale-fallback SampleForecastDataClient', async () => {
    const sampleClient = new SampleForecastDataClient({ loadingDelayMs: 0 });
    const { getStore } = renderWithStore({
      client: sampleClient,
      initialSearch: '?scenario=error',
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/unavailable|delayed|failed/i);
    // Single Check again button (no duplicate alert/button collision with stale banner).
    expect(screen.getAllByRole('button', { name: 'Check again' })).toHaveLength(1);

    // Fallback guidance button returns to populated sample cleanly.
    fireEvent.click(screen.getByRole('button', { name: /return to populated sample/i }));
    await waitFor(() => {
      expect(getStore().state.scenario).toBe('populated');
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('renders Trusted Tester RBAC gate card and allows recovery to populated scenario', async () => {
    const sampleClient = new SampleForecastDataClient({ loadingDelayMs: 0 });
    const { getStore } = renderWithStore({
      client: sampleClient,
      initialSearch: '?scenario=rbac',
    });

    const dialog = await screen.findByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.textContent).toContain('Trusted Tester access required');

    // Request club invite gives inline accessible feedback without leaving gate.
    fireEvent.click(screen.getByRole('button', { name: 'Request club invite' }));
    expect(screen.getByRole('status').textContent).toMatch(/allowlist|invite/i);
    expect(getStore().state.scenario).toBe('rbac');

    // Sign in as Trusted Tester restores populated state.
    fireEvent.click(screen.getByRole('button', { name: 'Sign in as Trusted Tester' }));
    await waitFor(() => {
      expect(getStore().state.scenario).toBe('populated');
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('manages keyboard focus, traps Tab, blocks Escape, and marks background controls inert when RBAC dialog opens and closes', async () => {
    const sampleClient = new SampleForecastDataClient({ loadingDelayMs: 0 });
    const { getStore } = renderWithStore({
      client: sampleClient,
      initialSearch: '',
      extra: (
        <button type="button" data-testid="background-control">
          Background map control
        </button>
      ),
    });

    await waitFor(() => {
      expect(getStore().state.manifest).not.toBeNull();
    });

    const bgButton = screen.getByTestId('background-control');
    bgButton.focus();
    expect(document.activeElement).toBe(bgButton);

    // Open RBAC gate.
    act(() => {
      getStore().actions.setScenario('rbac');
    });

    const dialog = await screen.findByRole('dialog');
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog.hasAttribute('open')).toBe(true);

    const signInBtn = screen.getByRole('button', { name: 'Sign in as Trusted Tester' });
    const requestBtn = screen.getByRole('button', { name: 'Request club invite' });

    // Primary CTA receives focus on open.
    expect(document.activeElement).toBe(signInBtn);

    // Background app control is marked inert so keyboard/AT users cannot reach behind the gate.
    expect(bgButton.hasAttribute('inert')).toBe(true);

    // Shift+Tab from first control wraps to last control inside dialog (never leaves to background).
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(requestBtn);

    // Tab from last control wraps back to first control inside dialog.
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: false });
    expect(document.activeElement).toBe(signInBtn);

    // Pressing Escape does not bypass the RBAC gate.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(getStore().state.scenario).toBe('rbac');

    // Closing RBAC gate removes inert from background control and restores previous focus.
    fireEvent.click(signInBtn);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(bgButton.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(bgButton);
  });

  it('opens RBAC dialog non-modally via show() with scoped inert so DevScenarioHarness remains interactive while app controls are inert', async () => {
    const originalShow = HTMLDialogElement.prototype.show;
    const originalShowModal = HTMLDialogElement.prototype.showModal;
    const originalClose = HTMLDialogElement.prototype.close;
    const showSpy = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const showModalSpy = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const closeSpy = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    });
    HTMLDialogElement.prototype.show = showSpy;
    HTMLDialogElement.prototype.showModal = showModalSpy;
    HTMLDialogElement.prototype.close = closeSpy;

    try {
      const sampleClient = new SampleForecastDataClient({ loadingDelayMs: 0 });
      const { getStore } = renderWithStore({
        client: sampleClient,
        includeHarness: true,
        initialSearch: '?scenario=rbac',
        extra: (
          <button type="button" data-testid="app-control-behind-rbac">
            App control behind RBAC
          </button>
        ),
      });

      const dialog = await screen.findByRole('dialog');
      expect(dialog.tagName).toBe('DIALOG');
      expect(showSpy).toHaveBeenCalledTimes(1);
      expect(showModalSpy).not.toHaveBeenCalled();

      const harness = screen.getByTestId('dev-scenario-harness');
      const appControl = screen.getByTestId('app-control-behind-rbac');
      const signInBtn = screen.getByRole('button', { name: 'Sign in as Trusted Tester' });

      // Background app control is marked inert, while DevScenarioHarness stays interactive.
      expect(appControl.hasAttribute('inert')).toBe(true);
      expect(harness.hasAttribute('inert')).toBe(false);

      // Stray focusin on background app control snaps back into the RBAC dialog.
      fireEvent.focusIn(appControl);
      expect(document.activeElement).toBe(signInBtn);

      // Focusing and clicking theme toggle inside DevScenarioHarness works without losing focus.
      const darkBtn = screen.getByTestId('theme-btn-dark');
      darkBtn.focus();
      fireEvent.focusIn(darkBtn);
      expect(document.activeElement).toBe(darkBtn);
      fireEvent.click(darkBtn);
      expect(getStore().state.theme).toBe('dark');

      // Clicking another scenario in DevScenarioHarness switches out of RBAC and cleans up inert/dialog.
      fireEvent.click(screen.getByTestId('scenario-btn-empty'));
      await waitFor(() => {
        expect(getStore().state.scenario).toBe('empty');
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(appControl.hasAttribute('inert')).toBe(false);
    } finally {
      HTMLDialogElement.prototype.show = originalShow;
      HTMLDialogElement.prototype.showModal = originalShowModal;
      HTMLDialogElement.prototype.close = originalClose;
    }
  });

  it('supports placement filtering for banners-only and overlays-only composition', async () => {
    const fake = createFakeClient({ ch1Stale: true });
    const { rerender } = render(
      <ForecastStoreProvider
        client={fake.client}
        initialSearch="?scenario=empty"
        env={DEFAULT_ENV}
        storage={createPreferencesStorage(createMemoryStorageLike())}
      >
        <StateOverlays placement="banners" />
      </ForecastStoreProvider>,
    );

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('No soarable thermals forecast')).toBeNull();

    rerender(
      <ForecastStoreProvider
        client={fake.client}
        initialSearch="?scenario=empty"
        env={DEFAULT_ENV}
        storage={createPreferencesStorage(createMemoryStorageLike())}
      >
        <StateOverlays placement="overlays" />
      </ForecastStoreProvider>,
    );

    expect(await screen.findByText('No soarable thermals forecast')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('DevScenarioHarness (CUI-3.1)', () => {
  it('collapses and expands cleanly with accessible aria-expanded state', async () => {
    const sampleClient = new SampleForecastDataClient({ loadingDelayMs: 0 });
    renderWithStore({
      client: sampleClient,
      includeHarness: true,
      defaultCollapsed: false,
    });

    const toggleBtn = screen.getByRole('button', { name: /collapse|hide scenario harness/i });
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /empty/i })).toBeTruthy();

    fireEvent.click(toggleBtn);
    const expandBtn = screen.getByRole('button', { name: /expand|show scenario harness/i });
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /empty/i })).toBeNull();

    fireEvent.click(expandBtn);
    expect(screen.getByRole('button', { name: /empty/i })).toBeTruthy();
  });

  it('switches across all 5 DemoScenario values and syncs ?scenario= cleanly in URLs and shareUrl()', async () => {
    const sampleClient = new SampleForecastDataClient({ loadingDelayMs: 0 });
    const { getStore } = renderWithStore({
      client: sampleClient,
      includeHarness: true,
      syncUrl: true,
    });

    await waitFor(() => {
      expect(getStore().state.manifest).not.toBeNull();
    });

    // Default populated omits ?scenario= from shareable URLs.
    expect(getStore().actions.shareUrl()).not.toContain('scenario=');
    expect(window.location.search).not.toContain('scenario=');

    const transitions: Array<{
      id: DemoScenario;
      assertUi: () => Promise<void>;
    }> = [
      {
        id: 'empty',
        assertUi: async () => {
          expect((await screen.findByRole('status')).textContent).toContain(
            'No soarable thermals forecast',
          );
        },
      },
      {
        id: 'loading',
        assertUi: async () => {
          expect((await screen.findByRole('status')).textContent).toContain(
            'Loading 12 daylight frames (08:00–19:00 local)...',
          );
        },
      },
      {
        id: 'error',
        assertUi: async () => {
          expect(await screen.findByRole('alert')).toBeTruthy();
        },
      },
      {
        id: 'rbac',
        assertUi: async () => {
          expect((await screen.findByRole('dialog')).textContent).toContain(
            'Trusted Tester access required',
          );
        },
      },
    ];

    for (const step of transitions) {
      const btn = screen.getByTestId(`scenario-btn-${step.id}`);
      fireEvent.click(btn);

      await step.assertUi();

      expect(getStore().state.scenario).toBe(step.id);
      expect(btn.getAttribute('aria-pressed')).toBe('true');

      const shared = getStore().actions.shareUrl('https://soaring.example.test/app');
      expect(shared).toContain(`scenario=${step.id}`);
      expect(parseUrlState(shared.split('?')[1] ?? '').scenario).toBe(step.id);
      expect(window.location.search).toContain(`scenario=${step.id}`);
    }

    // Returning to populated clears ?scenario= cleanly from shareUrl and window.location.search.
    fireEvent.click(screen.getByTestId('scenario-btn-populated'));
    await waitFor(() => {
      expect(getStore().state.scenario).toBe('populated');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
    });
    expect(getStore().actions.shareUrl()).not.toContain('scenario=');
    expect(window.location.search).not.toContain('scenario=');
  });

  it('toggles orthogonal stale and outsideDomain previews without mutating DemoScenario or ?scenario=', async () => {
    const fake = createFakeClient();
    const { getStore } = renderWithStore({
      client: fake.client,
      includeHarness: true,
      syncUrl: true,
    });

    await waitFor(() => {
      expect(getStore().state.manifest).not.toBeNull();
    });

    // Move to LOWI first so we verify outsideDomain toggle restores the previous in-domain airfield.
    act(() => {
      getStore().actions.selectAirfield('LOWI');
    });
    await waitFor(() => {
      const pt = getStore().state.selectedPoint;
      expect(pt?.kind === 'airfield' ? pt.id : null).toBe('LOWI');
    });

    // Toggle stale preview ON.
    const staleToggle = screen.getByTestId('runtime-toggle-stale');
    expect(staleToggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(staleToggle);

    expect(staleToggle.getAttribute('aria-pressed')).toBe('true');
    expect(getStore().state.stale).toBe(true);
    expect(getStore().state.scenario).toBe('populated');
    expect(getStore().actions.shareUrl()).not.toContain('scenario=');
    expect(screen.getByRole('alert').textContent).toContain(
      '03Z ICON-CH1 cycle delayed — showing prior 00Z run',
    );

    // Toggle stale preview OFF.
    fireEvent.click(staleToggle);
    expect(staleToggle.getAttribute('aria-pressed')).toBe('false');
    expect(getStore().state.stale).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();

    // Toggle outsideDomain preview ON.
    const outsideToggle = screen.getByTestId('runtime-toggle-outside-domain');
    expect(outsideToggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(outsideToggle);

    expect(outsideToggle.getAttribute('aria-pressed')).toBe('true');
    expect(getStore().state.outsideDomain).toBe(true);
    expect(getStore().state.scenario).toBe('populated');
    expect(getStore().actions.shareUrl()).not.toContain('scenario=');
    expect((await screen.findByRole('status')).textContent).toMatch(/outside.*ICON-CH.*domain/i);

    // Toggle outsideDomain preview OFF restores prior in-domain airfield (LOWI).
    fireEvent.click(outsideToggle);
    await waitFor(() => {
      expect(getStore().state.outsideDomain).toBe(false);
      expect(screen.queryByRole('status')).toBeNull();
    });
    expect(outsideToggle.getAttribute('aria-pressed')).toBe('false');
    expect(getStore().state.selectedPoint).toEqual({
      kind: 'airfield',
      id: 'LOWI',
      lat: CANONICAL_AIRFIELDS.find((af) => af.id === 'LOWI')!.lat,
      lng: CANONICAL_AIRFIELDS.find((af) => af.id === 'LOWI')!.lng,
    });
  });

  it('can toggle stale OFF even when the underlying manifest reports stale=true', async () => {
    const fake = createFakeClient({ ch1Stale: true });
    const { getStore } = renderWithStore({
      client: fake.client,
      includeHarness: true,
    });

    await screen.findByRole('alert');
    const staleToggle = screen.getByTestId('runtime-toggle-stale');
    expect(staleToggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(staleToggle);
    expect(staleToggle.getAttribute('aria-pressed')).toBe('false');
    expect(getStore().state.stale).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('switches Light and Dark theme preview via ForecastStore', async () => {
    const fake = createFakeClient();
    const { getStore } = renderWithStore({
      client: fake.client,
      includeHarness: true,
    });

    await waitFor(() => {
      expect(getStore().state.theme).toBe('light');
    });

    fireEvent.click(screen.getByTestId('theme-btn-dark'));
    expect(getStore().state.theme).toBe('dark');
    expect(screen.getByTestId('theme-btn-dark').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('theme-btn-light'));
    expect(getStore().state.theme).toBe('light');
  });

  it('starts collapsed when defaultCollapsed=true and hydrates active scenario from URL ?scenario=', async () => {
    const sampleClient = new SampleForecastDataClient({ loadingDelayMs: 0 });
    renderWithStore({
      client: sampleClient,
      includeHarness: true,
      defaultCollapsed: true,
      initialSearch: '?scenario=rbac',
    });

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByTestId('harness-scenario-query').textContent).toBe('?scenario=rbac');
    expect(screen.queryByTestId('scenario-btn-rbac')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /expand scenario harness/i }));
    expect(screen.getByTestId('scenario-btn-rbac').getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps harness preview toggles synchronized when dismissed via StateOverlays recovery buttons', async () => {
    const fake = createFakeClient();
    renderWithStore({
      client: fake.client,
      includeHarness: true,
    });

    await waitFor(() => {
      expect(fake.getLatestManifest).toHaveBeenCalledTimes(1);
    });

    // Enable both orthogonal previews from DevScenarioHarness.
    fireEvent.click(screen.getByTestId('runtime-toggle-stale'));
    fireEvent.click(screen.getByTestId('runtime-toggle-outside-domain'));

    const staleAlert = await screen.findByRole('alert');
    expect(staleAlert.textContent).toContain('03Z ICON-CH1 cycle delayed — showing prior 00Z run');
    expect(staleAlert.textContent).not.toContain('03Z fallback');
    expect(screen.getByTestId('runtime-toggle-stale').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('runtime-toggle-outside-domain').getAttribute('aria-pressed')).toBe(
      'true',
    );

    // Dismiss via StateOverlays recovery actions and confirm harness toggles flip back cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => {
      expect(screen.getByTestId('runtime-toggle-stale').getAttribute('aria-pressed')).toBe('false');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Recenter on Alps' }));
    await waitFor(() => {
      expect(
        screen.getByTestId('runtime-toggle-outside-domain').getAttribute('aria-pressed'),
      ).toBe('false');
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  it('surfaces RBAC overlay on runtime 403 RbacAccessError in populated mode and recovers on retry', async () => {
    let denied = true;
    const fake = createFakeClient({
      getLatestManifest: async () => {
        if (denied) throw new RbacAccessError();
        return makeManifest();
      },
      getLayerGrid: async (req) => {
        if (denied) throw new RbacAccessError();
        return makeFakeLayerGrid(req);
      },
    });

    renderWithStore({ client: fake.client });
    expect((await screen.findByRole('dialog')).textContent).toContain(
      'Trusted Tester access required',
    );

    denied = false;
    fireEvent.click(screen.getByRole('button', { name: 'Sign in as Trusted Tester' }));

    await waitFor(() => {
      expect(fake.getLatestManifest).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});

interface NodeFsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
}

interface NodePathLike {
  resolve(...segments: string[]): string;
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

function loadRepoFile(relPath: string): string {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  if (!proc || !fs || !path) {
    throw new Error('Expected Node.js runtime with process.getBuiltinModule("node:fs")');
  }
  return fs.readFileSync(path.resolve(proc.cwd(), relPath), 'utf8');
}

describe('states.css design token contract', () => {
  it('references only tokens defined in src/styles/tokens.css and uses zero hardcoded hex colors', () => {
    const tokensCss = loadRepoFile('src/styles/tokens.css');
    const statesCss = loadRepoFile('src/components/states/states.css');

    const definedTokens = new Set(
      Array.from(tokensCss.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]!),
    );
    const referencedTokens = Array.from(statesCss.matchAll(/var\((--[a-z0-9-]+)\)/gi), (m) => m[1]!);

    expect(referencedTokens.length).toBeGreaterThan(10);
    for (const token of referencedTokens) {
      expect(definedTokens.has(token), `Undefined CSS token referenced in states.css: ${token}`).toBe(
        true,
      );
    }

    // Zero hardcoded hex, rgb()/rgba(), or hsl()/hsla() color literals in states.css.
    expect(statesCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(statesCss).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/i);
  });
});
