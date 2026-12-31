/// <reference types="vite/client" />
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BasemapBackend } from '../contracts/basemap';
import type { Wf2Env } from '../contracts/env';
import type {
  CycleManifest,
  DomainPeaksRequest,
  DomainPeaksSummary,
  ForecastDataClient,
  LayerGridRequest,
  PointAnalysisRequest,
  PointAnalysisResponse,
  QuantizedLayerGrid,
  SoaringLayer,
  TerrainElevationGrid,
} from '../contracts/forecast';
import type { InspectorViewId } from '../contracts/inspector';
import {
  CANONICAL_AIRFIELDS,
  DAYLIGHT_HOURS,
  DOMAIN_BOUNDS,
  isInsideDomain,
  modelForDay,
} from '../domain/geo';
import { encodeLayerValue } from '../domain/layers';
import { SAMPLE_ATTRIBUTION, SAMPLE_DISCLAIMER } from '../domain/units';
import { contrastRatio, hexToRgb } from '../styles/palettes';
import {
  ForecastStoreProvider,
  selectActiveModel,
  selectEffectiveBasemapBackend,
  selectEffectivePaneLayout,
  selectForecastDate,
  selectIsHighSpread,
  selectIsScrubberDisabled,
  selectUrlState,
  useForecastActions,
  useForecastSelector,
  useForecastState,
  useForecastStore,
} from './forecastStore';
import {
  BOTTOM_DOCK_MAX_RATIO,
  BOTTOM_DOCK_MIN_PX,
  BOTTOM_DOCK_PERSIST_MAX_PX,
  computeEffectivePaneLayout,
  getDefaultBottomDockHeight,
  getDefaultRailWidth,
  getDefaultSideDockWidth,
  MAP_MIN_HEIGHT_PX,
  MAP_MIN_WIDTH_PX,
  MOBILE_BREAKPOINT_PX,
  NARROW_DESKTOP_AUTO_COLLAPSE_THRESHOLD_PX,
  RAIL_EXPAND_PILL_BOX,
  RAIL_MAX_PX,
  RAIL_MIN_PX,
  SIDE_DOCK_MAX_RATIO,
  SIDE_DOCK_MIN_PX,
  SIDE_DOCK_PERSIST_MAX_PX,
} from './paneLayout';
import {
  clampOverlayOpacity,
  createPreferencesStorage,
  DEFAULT_BASEMAP_PREFS,
  DEFAULT_OVERLAY_OPACITY,
  DEFAULT_PREFERENCES,
  OVERLAY_OPACITY_MAX,
  OVERLAY_OPACITY_MIN,
  sanitizePreferences,
  STORAGE_KEY,
  type StorageLike,
  type StoredPreferences,
} from './storage';
import {
  DEFAULT_URL_POINT,
  DEFAULT_URL_STATE,
  parseUrlState,
  parseUrlStateDetailed,
  serializeUrlState,
  type UrlState,
} from './urlCodec';

const DEFAULT_ENV: Wf2Env = {
  dataProvider: 'sample',
  enableLiveTiles: false,
  enableGmapsBasemap: false,
};

function makeManifest(overrides?: {
  ch1Stale?: boolean;
  ch2Stale?: boolean;
  rawOverride?: Record<string, unknown>;
}): CycleManifest {
  const base: CycleManifest = {
    schema_version: 1,
    data_mode: 'sample',
    updated_utc: '2026-12-30T05:18:00Z',
    models: {
      'icon-ch1': {
        init_time: '2026-12-30T03:00:00Z',
        resolution_km: 1.0,
        members: 11,
        horizon_hours: 33,
        stale: overrides?.ch1Stale ?? false,
      },
      'icon-ch2': {
        init_time: '2026-12-30T00:00:00Z',
        resolution_km: 2.1,
        members: 21,
        horizon_hours: 120,
        stale: overrides?.ch2Stale ?? false,
      },
    },
    airfields: CANONICAL_AIRFIELDS,
    title: 'Alpine Soaring Forecast',
    source: SAMPLE_ATTRIBUTION,
    disclaimer: SAMPLE_DISCLAIMER,
  };
  if (overrides?.rawOverride) {
    return { ...base, ...overrides.rawOverride } as unknown as CycleManifest;
  }
  return base;
}

function makeFakeTerrainGrid(): TerrainElevationGrid {
  const width = 4;
  const height = 4;
  const hsurf_m = new Uint16Array(width * height).fill(1200);
  return {
    width,
    height,
    bounds: DOMAIN_BOUNDS,
    hsurf_m,
  };
}

function makeFakeLayerGrid(req: LayerGridRequest): QuantizedLayerGrid {
  const width = 4;
  const height = 4;
  const rawVal =
    req.scenario === 'empty'
      ? 0
      : req.layer === 'pfd'
        ? req.stat === 'p90'
          ? 700
          : req.stat === 'p10'
            ? 420
            : 580
        : req.layer === 'wstar'
          ? 2.8
          : req.layer === 'hcrit'
            ? 2800
            : 105;
  const byte = encodeLayerValue(req.layer, rawVal, req.stat);
  const values = new Uint8Array(width * height).fill(byte);
  return {
    layer: req.layer,
    stat: req.stat,
    model: modelForDay(req.day),
    day: req.day,
    hour: req.hour,
    polar: req.polar,
    width,
    height,
    bounds: DOMAIN_BOUNDS,
    values,
    hsurf_m: new Uint16Array(width * height).fill(1200),
    maxValue: rawVal,
  };
}

function makeFakePointAnalysis(
  req: PointAnalysisRequest,
  options?: { pfdSpread?: number; hcritSpread?: number },
): PointAnalysisResponse {
  const inside = isInsideDomain(req.lat, req.lng, DOMAIN_BOUNDS);
  const pfdSpread = options?.pfdSpread ?? 120;
  const hcritSpread = options?.hcritSpread ?? 300;
  const airfield = CANONICAL_AIRFIELDS.find(
    (af) => Math.abs(af.lat - req.lat) < 0.01 && Math.abs(af.lng - req.lng) < 0.01,
  );
  const p50 = req.scenario === 'empty' ? 0 : 520;
  const p10 = Math.max(0, p50 - Math.round(pfdSpread / 2));
  const p90 = p10 + (req.scenario === 'empty' ? 0 : pfdSpread);

  return {
    lat: req.lat,
    lng: req.lng,
    hsurf_m: airfield?.elev_m ?? 1200,
    inside_domain: inside,
    model: modelForDay(req.day),
    day: req.day,
    ...(airfield ? { airfield } : {}),
    attribution: SAMPLE_ATTRIBUTION,
    disclaimer: SAMPLE_DISCLAIMER,
    hours: [...DAYLIGHT_HOURS],
    pfd_by_polar: {
      club: { p10: Math.round(p10 * 0.8), p50: Math.round(p50 * 0.8), p90: Math.round(p90 * 0.8) },
      '15m': { p10: Math.round(p10 * 0.92), p50: Math.round(p50 * 0.92), p90: Math.round(p90 * 0.92) },
      '18m': { p10, p50, p90 },
      open: { p10: Math.round(p10 * 1.13), p50: Math.round(p50 * 1.13), p90: Math.round(p90 * 1.13) },
    },
    wstar: DAYLIGHT_HOURS.map(() => (req.scenario === 'empty' ? 0 : 2.5)),
    hcrit_msl: DAYLIGHT_HOURS.map(() => (req.scenario === 'empty' ? 1200 : 2800)),
    hcrit_agl: DAYLIGHT_HOURS.map(() => (req.scenario === 'empty' ? 0 : 1600)),
    hcrit_p10_msl: DAYLIGHT_HOURS.map(() => 2600),
    hcrit_p90_msl: DAYLIGHT_HOURS.map(() => 2600 + hcritSpread),
    xc_by_polar: {
      club: DAYLIGHT_HOURS.map(() => 80),
      '15m': DAYLIGHT_HOURS.map(() => 92),
      '18m': DAYLIGHT_HOURS.map(() => 100),
      open: DAYLIGHT_HOURS.map(() => 113),
    },
    skewt_by_hour: {},
  };
}

interface FakeClientOptions {
  manifest?: CycleManifest;
  pfdSpreadMaxKm?: number;
  hcritSpreadMaxM?: number;
  pointPfdSpread?: number;
  pointHcritSpread?: number;
  onGetLayerGrid?: (req: LayerGridRequest) => Promise<QuantizedLayerGrid>;
  onGetPointAnalysis?: (req: PointAnalysisRequest) => Promise<PointAnalysisResponse>;
}

function createFakeClient(opts: FakeClientOptions = {}): ForecastDataClient & {
  layerRequests: LayerGridRequest[];
  pointRequests: PointAnalysisRequest[];
} {
  const layerRequests: LayerGridRequest[] = [];
  const pointRequests: PointAnalysisRequest[] = [];

  return {
    mode: 'sample',
    layerRequests,
    pointRequests,
    async getLatestManifest(): Promise<CycleManifest> {
      return opts.manifest ?? makeManifest();
    },
    async getTerrainGrid(): Promise<TerrainElevationGrid> {
      return makeFakeTerrainGrid();
    },
    async getLayerGrid(req: LayerGridRequest): Promise<QuantizedLayerGrid> {
      layerRequests.push(req);
      if (opts.onGetLayerGrid) return opts.onGetLayerGrid(req);
      return makeFakeLayerGrid(req);
    },
    async getPointAnalysis(req: PointAnalysisRequest): Promise<PointAnalysisResponse> {
      pointRequests.push(req);
      if (opts.onGetPointAnalysis) return opts.onGetPointAnalysis(req);
      return makeFakePointAnalysis(req, {
        pfdSpread: opts.pointPfdSpread,
        hcritSpread: opts.pointHcritSpread,
      });
    },
    async getDomainPeaks(req: DomainPeaksRequest): Promise<DomainPeaksSummary> {
      const pfdSpreadMaxKm = req.scenario === 'empty' ? 0 : (opts.pfdSpreadMaxKm ?? 110);
      const hcritSpreadMaxM = req.scenario === 'empty' ? 0 : (opts.hcritSpreadMaxM ?? 350);
      return {
        day: req.day,
        hour: req.hour,
        stat: req.stat,
        polar: req.polar,
        peaks: { pfd: 640, wstar: 3.1, hcrit: 3400, xc: 112 },
        pfdSpreadMaxKm,
        hcritSpreadMaxM,
        highSpread: pfdSpreadMaxKm > 150 || hcritSpreadMaxM > 600,
      };
    },
  };
}

function createMemoryStorageLike(initial?: Record<string, string>): StorageLike {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe('urlCodec (CUI-2.3 + CUI-3.1)', () => {
  it('round-trips all 10 CUI-2.3 params plus scenario with exact fidelity', () => {
    const cases: UrlState[] = [
      DEFAULT_URL_STATE,
      { layer: 'wstar', day: 0, hour: 8, stat: 'p10', polar: 'club', basemap: 'osm', view: 'skewt', dock: 'bottom', z: 5, pt: { kind: 'airfield', id: 'LOWI', lat: 47.26, lng: 11.34 }, scenario: 'empty' },
      { layer: 'hcrit', day: 4, hour: 19, stat: 'p90', polar: 'open', basemap: 'gmaps', view: 'split', dock: 'side', z: 12, pt: { kind: 'coords', lat: 46.5312, lng: 9.8845 }, scenario: 'loading' },
      { layer: 'xc', day: 2, hour: 13, stat: 'spread', polar: '15m', basemap: 'offline-relief', view: 'meteogram', dock: 'bottom', z: 8.6, pt: { kind: 'coords', lat: -90, lng: -180 }, scenario: 'error' },
      { layer: 'pfd', day: 3, hour: 15, stat: 'p50', polar: '18m', basemap: 'osm', view: 'skewt', dock: 'side', z: 9.25, pt: { kind: 'coords', lat: 90, lng: 180 }, scenario: 'rbac' },
    ];

    for (const input of cases) {
      const serialized = serializeUrlState(input);
      const parsed = parseUrlState(serialized);
      expect(parsed).toEqual(input);
    }
  });

  it('tracks presentKeys even when URL explicitly specifies default values', () => {
    const detailed = parseUrlStateDetailed('?polar=18m&basemap=offline-relief&foo=bar');
    expect(detailed.presentKeys.has('polar')).toBe(true);
    expect(detailed.presentKeys.has('basemap')).toBe(true);
    expect(detailed.presentKeys.has('layer')).toBe(false);
    expect(detailed.rejectedKeys).toEqual(['foo']);
  });

  it('rejects unknown keys, case mismatches, invalid enums, null/NaN, and out-of-range zoom/coords without throwing', () => {
    const corruptQuery =
      '?unknown=1&LAYER=wstar&__proto__=polluted&constructor=x' +
      '&layer=wind&day=5&hour=20&stat=mean&polar=null&basemap=bing' +
      '&view=hodograph&dock=right&z=NaN&pt=95.5,10.0&scenario=stale';

    const result = parseUrlStateDetailed(corruptQuery);
    expect(result.state).toEqual(DEFAULT_URL_STATE);
    expect(result.presentKeys.size).toBe(0);
    expect(result.rejectedKeys).toEqual(
      expect.arrayContaining([
        'unknown', 'LAYER', '__proto__', 'constructor', 'layer', 'day', 'hour', 'stat',
        'polar', 'basemap', 'view', 'dock', 'z', 'pt', 'scenario',
      ]),
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects boundary-violating day, hour, zoom, and coordinate strings', () => {
    const invalidCases: Array<[string, keyof UrlState]> = [
      ['?day=-1', 'day'], ['?day=5', 'day'], ['?day=1.5', 'day'], ['?day=2abc', 'day'], ['?day=NaN', 'day'],
      ['?hour=7', 'hour'], ['?hour=20', 'hour'], ['?hour=12.5', 'hour'], ['?hour=null', 'hour'],
      ['?z=4.99', 'z'], ['?z=12.01', 'z'], ['?z=0', 'z'], ['?z=-7', 'z'], ['?z=Infinity', 'z'], ['?z=1e1', 'z'],
      ['?pt=90.01,9.88', 'pt'], ['?pt=-90.01,9.88', 'pt'], ['?pt=46.53,180.01', 'pt'], ['?pt=46.53,-180.01', 'pt'],
      ['?pt=NaN,9.88', 'pt'], ['?pt=46.53,null', 'pt'], ['?pt=46.53', 'pt'], ['?pt=46.53,9.88,100', 'pt'],
      ['?pt=UNKNOWN', 'pt'], ['?pt=lszs', 'pt'],
    ];

    for (const [qs, field] of invalidCases) {
      const detailed = parseUrlStateDetailed(qs);
      expect(detailed.state[field]).toEqual(DEFAULT_URL_STATE[field]);
      expect(detailed.rejectedKeys).toContain(field);
    }
  });

  it('never throws on malformed percent-encoding or non-string runtime inputs', () => {
    expect(() => parseUrlState('?layer=%E0%A4%A&pt=%ZZ')).not.toThrow();
    expect(parseUrlState('?layer=%E0%A4%A&pt=%ZZ')).toEqual(DEFAULT_URL_STATE);
    expect(() => parseUrlState(null as unknown as string)).not.toThrow();
    expect(parseUrlState(undefined as unknown as string)).toEqual(DEFAULT_URL_STATE);
  });
});

describe('storage (try/catch localStorage with in-memory fallback)', () => {
  it('persists and restores polar, units, theme, basemapLayout, and localPins', () => {
    const backing = createMemoryStorageLike();
    const s1 = createPreferencesStorage(backing);

    s1.update({
      polar: 'open',
      units: 'aviation',
      theme: 'dark',
      basemapLayout: {
        backend: 'osm',
        style: 'satellite',
        showAirfields: false,
        showLabels: true,
        showBoundary: true,
        overlayOpacity: 88,
        cvdSafe: true,
      },
    });
    const pin = s1.addLocalPin({
      id: 'pin-samedan',
      label: 'Samedan Launch',
      lat: 46.53,
      lng: 9.88,
      airfieldId: 'LSZS',
    });

    expect(s1.isPersistentAvailable()).toBe(true);
    expect(s1.listLocalPins()).toEqual([pin]);

    // Fresh storage instance reading from the same backing verifies real persistence.
    const s2 = createPreferencesStorage(backing);
    const restored = s2.read();
    expect(restored.polar).toBe('open');
    expect(restored.units).toBe('aviation');
    expect(restored.theme).toBe('dark');
    expect(restored.basemapLayout).toEqual({
      backend: 'osm',
      style: 'satellite',
      showAirfields: false,
      showLabels: true,
      showBoundary: true,
      overlayOpacity: 88,
      cvdSafe: true,
    });
    expect(restored.localPins).toEqual([pin]);

    expect(s2.removeLocalPin('pin-samedan')).toBe(true);
    expect(s2.removeLocalPin('pin-samedan')).toBe(false);
    expect(s2.listLocalPins()).toEqual([]);
  });

  it('clamps overlayOpacity strictly to [30, 95] and defaults non-finite values', () => {
    expect(clampOverlayOpacity(OVERLAY_OPACITY_MIN - 1)).toBe(OVERLAY_OPACITY_MIN);
    expect(clampOverlayOpacity(OVERLAY_OPACITY_MIN)).toBe(OVERLAY_OPACITY_MIN);
    expect(clampOverlayOpacity(OVERLAY_OPACITY_MAX)).toBe(OVERLAY_OPACITY_MAX);
    expect(clampOverlayOpacity(OVERLAY_OPACITY_MAX + 1)).toBe(OVERLAY_OPACITY_MAX);
    expect(clampOverlayOpacity(-50)).toBe(OVERLAY_OPACITY_MIN);
    expect(clampOverlayOpacity(200)).toBe(OVERLAY_OPACITY_MAX);
    expect(clampOverlayOpacity(Number.NaN)).toBe(DEFAULT_OVERLAY_OPACITY);
    expect(clampOverlayOpacity(Number.POSITIVE_INFINITY)).toBe(DEFAULT_OVERLAY_OPACITY);

    const backing = createMemoryStorageLike({
      [STORAGE_KEY]: JSON.stringify({
        basemapLayout: { overlayOpacity: 12, cvdSafe: true },
      }),
    });
    const storage = createPreferencesStorage(backing);
    expect(storage.read().basemapLayout.overlayOpacity).toBe(30);
    expect(storage.update({ basemapLayout: { overlayOpacity: 150 } }).basemapLayout.overlayOpacity).toBe(
      95,
    );
  });

  it('catches SecurityError and QuotaExceededError and keeps all preferences and pins functional in memory', () => {
    const securityStorage: StorageLike = {
      getItem() {
        throw new DOMException('Blocked by sandbox', 'SecurityError');
      },
      setItem() {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    };

    const storage = createPreferencesStorage(securityStorage);
    expect(() => storage.read()).not.toThrow();
    expect(storage.read()).toEqual(DEFAULT_PREFERENCES);
    expect(storage.isPersistentAvailable()).toBe(false);

    expect(() =>
      storage.update({
        theme: 'dark',
        polar: 'club',
        units: 'aviation',
        basemapLayout: { overlayOpacity: 45, cvdSafe: true, showLabels: true },
      }),
    ).not.toThrow();

    const added = storage.addLocalPin({
      id: 'mem-pin-1',
      label: 'Ridge Turnpoint',
      lat: 47.12,
      lng: 9.45,
    });

    const state = storage.read();
    expect(state.theme).toBe('dark');
    expect(state.polar).toBe('club');
    expect(state.units).toBe('aviation');
    expect(state.basemapLayout.overlayOpacity).toBe(45);
    expect(state.basemapLayout.cvdSafe).toBe(true);
    expect(state.basemapLayout.showLabels).toBe(true);
    expect(state.localPins).toEqual([added]);
    expect(storage.removeLocalPin('mem-pin-1')).toBe(true);
    expect(storage.listLocalPins()).toEqual([]);
  });

  it('preserves in-memory updates when getItem returns stale data after setItem throws QuotaExceededError', () => {
    const stalePayload = JSON.stringify({
      ...DEFAULT_PREFERENCES,
      theme: 'light',
      polar: '18m',
    });
    const quotaOnlyStorage: StorageLike = {
      getItem: () => stalePayload,
      setItem() {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    };

    const storage = createPreferencesStorage(quotaOnlyStorage);
    expect(storage.read().theme).toBe('light');

    storage.update({ theme: 'dark', polar: 'open', units: 'aviation' });
    storage.addLocalPin({ id: 'quota-pin', label: 'Aletsch', lat: 46.44, lng: 8.07 });

    // Reading back must NOT revert to stale localStorage payload.
    const afterQuota = storage.read();
    expect(afterQuota.theme).toBe('dark');
    expect(afterQuota.polar).toBe('open');
    expect(afterQuota.units).toBe('aviation');
    expect(afterQuota.localPins).toHaveLength(1);
    expect(afterQuota.localPins[0]?.id).toBe('quota-pin');
  });

  it('handles throwing window.localStorage getter safely without throwing', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Access denied', 'SecurityError');
      },
    });
    try {
      const storage = createPreferencesStorage();
      expect(storage.read()).toEqual(DEFAULT_PREFERENCES);
      expect(storage.isPersistentAvailable()).toBe(false);
      storage.update({ theme: 'dark' });
      expect(storage.read().theme).toBe('dark');
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
      }
    }
  });

  it('sanitizes corrupt JSON, unknown keys, and invalid localPin entries safely', () => {
    const corrupt = createMemoryStorageLike({ [STORAGE_KEY]: '{not-valid-json' });
    expect(createPreferencesStorage(corrupt).read()).toEqual(DEFAULT_PREFERENCES);

    const polluted = createMemoryStorageLike({
      [STORAGE_KEY]: JSON.stringify({
        polar: '15m',
        units: 'invalid',
        theme: null,
        extraKey: 'should-be-dropped',
        basemapLayout: {
          ...DEFAULT_BASEMAP_PREFS,
          backend: 'unknown',
          overlayOpacity: 'bad',
          injected: true,
        },
        localPins: [
          { id: 'ok-1', label: 'Valid Pin', lat: 46.5, lng: 9.8 },
          { id: 'ok-1', label: 'Duplicate ID', lat: 46.6, lng: 9.9 },
          { id: 'bad-coord', label: 'Bad', lat: 99, lng: 9.8 },
          { id: 'bad-extra', label: 'Extra', lat: 46.5, lng: 9.8, rogue: 1 },
          { id: '', label: 'Empty ID', lat: 46.5, lng: 9.8 },
        ],
      }),
    });

    const sanitized = createPreferencesStorage(polluted).read();
    expect(sanitized.polar).toBe('15m');
    expect(sanitized.units).toBe('metric');
    expect(sanitized.theme).toBe('light');
    expect(sanitized.basemapLayout.backend).toBe('offline-relief');
    expect(sanitized.basemapLayout.overlayOpacity).toBe(DEFAULT_OVERLAY_OPACITY);
    expect('extraKey' in sanitized).toBe(false);
    expect('injected' in sanitized.basemapLayout).toBe(false);
    expect(sanitized.localPins).toEqual([{ id: 'ok-1', label: 'Valid Pin', lat: 46.5, lng: 9.8 }]);
  });
});

describe('pure selectors', () => {
  it('selectIsScrubberDisabled disables ONLY for PFD when Inspector is closed or Meteogram-only', () => {
    const layers: SoaringLayer[] = ['pfd', 'wstar', 'hcrit', 'xc'];
    const views: InspectorViewId[] = ['meteogram', 'skewt', 'split'];
    const opens = [false, true];

    for (const layer of layers) {
      for (const inspectorOpen of opens) {
        for (const inspectorView of views) {
          const expected = layer === 'pfd' && (!inspectorOpen || inspectorView === 'meteogram');
          expect(
            selectIsScrubberDisabled({ layer, inspectorOpen, inspectorView }),
            `layer=${layer}, open=${String(inspectorOpen)}, view=${inspectorView}`,
          ).toBe(expected);
        }
      }
    }
  });

  it('selectIsHighSpread enforces strict > 150 km PFD and > 600 m Hcrit thresholds', () => {
    const basePeaks: DomainPeaksSummary = {
      day: 0,
      hour: 14,
      stat: 'p50',
      polar: '18m',
      peaks: { pfd: 600, wstar: 3.0, hcrit: 3200, xc: 110 },
      pfdSpreadMaxKm: 150,
      hcritSpreadMaxM: 600,
      highSpread: false,
    };
    const baseInput = {
      scenario: 'populated' as const,
      polar: '18m' as const,
      hour: 14,
      domainPeaks: basePeaks,
      selectedAnalysis: null,
      layerGrid: null,
    };

    // Exact boundary values must be false (> not >=).
    expect(selectIsHighSpread(baseInput)).toBe(false);
    // PFD spread 151 km -> true.
    expect(selectIsHighSpread({ ...baseInput, domainPeaks: { ...basePeaks, pfdSpreadMaxKm: 151 } })).toBe(true);
    // Hcrit spread 601 m -> true.
    expect(selectIsHighSpread({ ...baseInput, domainPeaks: { ...basePeaks, hcritSpreadMaxM: 601 } })).toBe(true);
    // Empty scenario suppresses high spread.
    expect(
      selectIsHighSpread({
        ...baseInput,
        scenario: 'empty',
        domainPeaks: { ...basePeaks, pfdSpreadMaxKm: 240, highSpread: true },
      }),
    ).toBe(false);

    // Fallback to selectedAnalysis when domainPeaks is null.
    const highSpreadPoint = makeFakePointAnalysis(
      { lat: 46.53, lng: 9.88, day: 0 },
      { pfdSpread: 165, hcritSpread: 200 },
    );
    expect(selectIsHighSpread({ ...baseInput, domainPeaks: null, selectedAnalysis: highSpreadPoint })).toBe(true);
  });

  it('selectActiveModel, selectForecastDate, and selectEffectiveBasemapBackend enforce domain & CSP rules', () => {
    expect(selectActiveModel({ day: 0 })).toBe('icon-ch1');
    expect(selectActiveModel({ day: 1 })).toBe('icon-ch2');

    const manifest = makeManifest();
    expect(selectForecastDate({ day: 0, manifest })).toBe('30 DEC 2026');
    expect(selectForecastDate({ day: 2, manifest })).toBe('01 JAN 2027');
    expect(selectForecastDate({ day: 0, manifest: null })).toBeNull();

    const backends: BasemapBackend[] = ['offline-relief', 'osm', 'gmaps'];
    for (const backend of backends) {
      expect(
        selectEffectiveBasemapBackend({
          basemapLayout: { backend },
          env: { enableLiveTiles: false, enableGmapsBasemap: false },
        }),
      ).toBe('offline-relief');
    }
    expect(
      selectEffectiveBasemapBackend({ basemapLayout: { backend: 'osm' }, env: { enableLiveTiles: true, enableGmapsBasemap: false } }),
    ).toBe('osm');
    expect(
      selectEffectiveBasemapBackend({ basemapLayout: { backend: 'gmaps' }, env: { enableLiveTiles: true, enableGmapsBasemap: false } }),
    ).toBe('offline-relief');
    expect(
      selectEffectiveBasemapBackend({ basemapLayout: { backend: 'gmaps' }, env: { enableLiveTiles: true, enableGmapsBasemap: true } }),
    ).toBe('gmaps');
  });
});

describe('ForecastStoreProvider (DI store, orthogonal states, perf marks, zero src/data imports)', () => {
  beforeEach(() => {
    performance.clearMarks();
    performance.clearMeasures();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeWrapper(opts: {
    client: ForecastDataClient;
    initialSearch?: string;
    env?: Wf2Env;
    storage?: ReturnType<typeof createPreferencesStorage>;
  }) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return createElement(ForecastStoreProvider, {
        client: opts.client,
        initialSearch: opts.initialSearch,
        env: opts.env ?? DEFAULT_ENV,
        storage: opts.storage,
        children,
      });
    };
  }

  it('hydrates from URL with URL > storage > default precedence and loads manifest, terrain, grid, and point analysis', async () => {
    const storage = createPreferencesStorage(createMemoryStorageLike());
    storage.update({ polar: 'club', units: 'aviation', theme: 'dark' });

    const client = createFakeClient();
    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({
        client,
        initialSearch: '?layer=wstar&day=2&hour=15&stat=p90&view=skewt&dock=bottom&z=8.6&pt=LOWI',
        storage,
      }),
    });

    // URL omitted polar so storage polar ('club') applies; URL params override defaults.
    expect(result.current.state.layer).toBe('wstar');
    expect(result.current.state.day).toBe(2);
    expect(result.current.state.hour).toBe(15);
    expect(result.current.state.stat).toBe('p90');
    expect(result.current.state.polar).toBe('club');
    expect(result.current.state.units).toBe('aviation');
    expect(result.current.state.theme).toBe('dark');
    expect(result.current.state.inspectorView).toBe('skewt');
    expect(result.current.state.inspectorDock).toBe('bottom');
    expect(result.current.state.zoom).toBe(8.6);
    expect(result.current.state.selectedPoint).toEqual({
      kind: 'airfield',
      id: 'LOWI',
      lat: 47.26,
      lng: 11.34,
    });

    await waitFor(() => {
      expect(result.current.state.manifest).not.toBeNull();
      expect(result.current.state.terrainGrid).not.toBeNull();
      expect(result.current.state.layerGrid).not.toBeNull();
      expect(result.current.state.selectedAnalysis).not.toBeNull();
      expect(result.current.state.layerLoading).toBe(false);
      expect(result.current.state.pointLoading).toBe(false);
    });

    expect(result.current.state.selectedAnalysis?.airfield?.id).toBe('LOWI');
    expect(result.current.state.outsideDomain).toBe(false);
    expect(result.current.state.stale).toBe(false);
  });

  it('keeps stale and outsideDomain strictly orthogonal from the 5-value DemoScenario', async () => {
    const client = createFakeClient({
      manifest: makeManifest({ ch1Stale: true, ch2Stale: false }),
    });
    const storage = createPreferencesStorage(createMemoryStorageLike());

    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({ client, initialSearch: '', storage }),
    });

    await waitFor(() => {
      expect(result.current.state.manifest).not.toBeNull();
    });

    // Day 0 (icon-ch1) is stale while DemoScenario remains 'populated'.
    expect(result.current.state.scenario).toBe('populated');
    expect(result.current.state.stale).toBe(true);
    expect(result.current.state.outsideDomain).toBe(false);

    // Day 1 (icon-ch2) is not stale.
    act(() => {
      result.current.actions.setDay(1);
    });
    expect(result.current.state.stale).toBe(false);
    expect(result.current.state.scenario).toBe('populated');

    // Selecting coordinates outside the Alpine domain sets outsideDomain without changing scenario.
    act(() => {
      result.current.actions.selectCoords(52.52, 13.4);
    });
    expect(result.current.state.outsideDomain).toBe(true);
    expect(result.current.state.scenario).toBe('populated');

    await waitFor(() => {
      expect(result.current.state.selectedAnalysis?.inside_domain).toBe(false);
    });
    expect(result.current.state.outsideDomain).toBe(true);

    // Returning to an in-domain airfield clears outsideDomain immediately.
    act(() => {
      result.current.actions.selectAirfield('LSZS');
    });
    expect(result.current.state.outsideDomain).toBe(false);

    // Orthogonal stale override works independently of scenario.
    act(() => {
      result.current.actions.setStaleOverride(true);
    });
    expect(result.current.state.stale).toBe(true);
    expect(result.current.state.scenario).toBe('populated');
  });

  it('emits wf2:stat-swap-* and wf2:point-query-* performance.mark entries on stat swap and point analysis', async () => {
    const client = createFakeClient();
    const storage = createPreferencesStorage(createMemoryStorageLike());

    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({ client, initialSearch: '', storage }),
    });

    await waitFor(() => {
      expect(result.current.state.layerLoading).toBe(false);
      expect(result.current.state.pointLoading).toBe(false);
    });

    performance.clearMarks();
    performance.clearMeasures();

    act(() => {
      result.current.actions.setStat('p90');
    });

    await waitFor(() => {
      expect(result.current.state.layerGrid?.stat).toBe('p90');
      expect(result.current.state.layerLoading).toBe(false);
    });

    const statMarks = performance
      .getEntriesByType('mark')
      .map((entry) => entry.name)
      .filter((name) => name.startsWith('wf2:stat-swap-'));
    expect(statMarks.some((n) => n.startsWith('wf2:stat-swap-start-'))).toBe(true);
    expect(statMarks.some((n) => n.startsWith('wf2:stat-swap-end-'))).toBe(true);

    performance.clearMarks();

    act(() => {
      result.current.actions.selectAirfield('EDPA');
    });

    await waitFor(() => {
      expect(result.current.state.selectedAnalysis?.airfield?.id).toBe('EDPA');
      expect(result.current.state.pointLoading).toBe(false);
    });

    const pointMarks = performance
      .getEntriesByType('mark')
      .map((entry) => entry.name)
      .filter((name) => name.startsWith('wf2:point-query-'));
    expect(pointMarks.some((n) => n.startsWith('wf2:point-query-start-'))).toBe(true);
    expect(pointMarks.some((n) => n.startsWith('wf2:point-query-end-'))).toBe(true);
  });

  it('supports shareUrl round-trip, local pin add/remove under failing storage, and hover grid decoding', async () => {
    const failingStorage = createPreferencesStorage({
      getItem() {
        throw new DOMException('SecurityError', 'SecurityError');
      },
      setItem() {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError');
      },
    });
    const client = createFakeClient();

    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({ client, initialSearch: '', storage: failingStorage }),
    });

    await waitFor(() => {
      expect(result.current.state.layerGrid).not.toBeNull();
    });

    act(() => {
      result.current.actions.setLayer('hcrit');
      result.current.actions.setDay(3);
      result.current.actions.setHour(16);
      result.current.actions.setStat('spread');
      result.current.actions.setPolar('open');
      result.current.actions.setBasemapLayout({ backend: 'osm', overlayOpacity: 120, cvdSafe: true });
      result.current.actions.setInspectorView('split');
      result.current.actions.setInspectorDock('bottom');
      result.current.actions.setViewport({ zoom: 9.5 });
      result.current.actions.selectCoords(46.75, 9.12);
      result.current.actions.setScenario('rbac');
      result.current.actions.addLocalPin({
        id: 'pin-alpine',
        label: 'Gotthard Pass',
        lat: 46.55,
        lng: 8.56,
      });
    });

    // Opacity clamped to 95 and pin stored in memory despite QuotaExceededError.
    expect(result.current.state.basemapLayout.overlayOpacity).toBe(95);
    expect(result.current.state.basemapLayout.cvdSafe).toBe(true);
    expect(result.current.state.localPins).toHaveLength(1);
    expect(result.current.state.storageAvailable).toBe(false);

    const shared = result.current.actions.shareUrl();
    expect(parseUrlState(shared)).toEqual({
      layer: 'hcrit',
      day: 3,
      hour: 16,
      stat: 'spread',
      polar: 'open',
      basemap: 'osm',
      view: 'split',
      dock: 'bottom',
      z: 9.5,
      pt: { kind: 'coords', lat: 46.75, lng: 9.12 },
      scenario: 'rbac',
    });

    // Hover readout inside vs outside domain.
    await waitFor(() => {
      expect(result.current.state.layerGrid?.layer).toBe('hcrit');
    });
    act(() => {
      result.current.actions.setHoveredCoords(46.53, 9.88);
    });
    expect(result.current.state.hoveredPoint?.insideDomain).toBe(true);
    expect(result.current.state.hoveredPoint?.hsurfM).toBe(1200);
    expect(result.current.state.hoveredPoint?.airfieldId).toBe('LSZS');

    act(() => {
      result.current.actions.setHoveredCoords(55.0, 10.0);
    });
    expect(result.current.state.hoveredPoint?.insideDomain).toBe(false);
    expect(result.current.state.hoveredPoint?.value).toBeNull();

    act(() => {
      result.current.actions.removeLocalPin('pin-alpine');
    });
    expect(result.current.state.localPins).toHaveLength(0);
  });

  it('rejects invalid manifest payloads via validateCycleManifest without crashing', async () => {
    const invalidManifest = makeManifest({ rawOverride: { schema_version: '1' } });
    const client = createFakeClient({ manifest: invalidManifest });
    const storage = createPreferencesStorage(createMemoryStorageLike());

    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({ client, initialSearch: '', storage }),
    });

    await waitFor(() => {
      expect(result.current.state.manifestLoading).toBe(false);
    });
    expect(result.current.state.manifest).toBeNull();
    expect(result.current.state.manifestError).toMatch(/schema_version/);
  });

  it('discards out-of-order stale async layer responses', async () => {
    let resolveFirst: ((grid: QuantizedLayerGrid) => void) | null = null;
    let callCount = 0;

    const client = createFakeClient({
      onGetLayerGrid(req) {
        callCount += 1;
        if (callCount === 1) {
          return new Promise<QuantizedLayerGrid>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve(makeFakeLayerGrid(req));
      },
    });
    const storage = createPreferencesStorage(createMemoryStorageLike());

    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({ client, initialSearch: '', storage }),
    });

    // Trigger a second request before the first resolves.
    act(() => {
      result.current.actions.setStat('p10');
    });

    await waitFor(() => {
      expect(result.current.state.layerGrid?.stat).toBe('p10');
    });

    // Now resolve the stale first request (stat: 'p50') — must NOT overwrite 'p10'.
    await act(async () => {
      resolveFirst?.(
        makeFakeLayerGrid({ layer: 'pfd', day: 0, hour: 14, stat: 'p50', polar: '18m' }),
      );
      await Promise.resolve();
    });

    expect(result.current.state.layerGrid?.stat).toBe('p10');
  });

  it('throws when useForecastStore is invoked outside ForecastStoreProvider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useForecastStore())).toThrow(/ForecastStoreProvider/);
    spy.mockRestore();
  });

  it('maintains zero imports from src/data/ across all src/state/ files', () => {
    const modules = import.meta.glob<string>('./*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const sourceEntries = Object.entries(modules).filter(
      ([filePath]) => !filePath.endsWith('.test.ts') && !filePath.endsWith('.test.tsx'),
    );
    expect(sourceEntries.length).toBeGreaterThanOrEqual(4);

    const forbiddenImportRe = /(?:from|import)\s+['"][^'"]*\/data(?:\/[^'"]*)?['"]/;
    for (const [filePath, content] of sourceEntries) {
      expect(content, `${filePath} must not import from src/data/`).not.toMatch(forbiddenImportRe);
    }
  });

  it('verifies scrubber selector integrates cleanly with store layer and inspector state', async () => {
    const client = createFakeClient();
    const storage = createPreferencesStorage(createMemoryStorageLike());

    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({
        client,
        initialSearch: '?layer=pfd&view=meteogram',
        storage,
      }),
    });

    // Default: PFD + inspectorOpen=true + view=meteogram -> disabled.
    expect(selectIsScrubberDisabled(result.current.state)).toBe(true);

    // Switching to skewt enables scrubber on PFD.
    act(() => {
      result.current.actions.setInspectorView('skewt');
    });
    expect(selectIsScrubberDisabled(result.current.state)).toBe(false);

    // Switching to split keeps scrubber enabled on PFD.
    act(() => {
      result.current.actions.setInspectorView('split');
    });
    expect(selectIsScrubberDisabled(result.current.state)).toBe(false);

    // Closing Inspector disables scrubber on PFD even when view was split.
    act(() => {
      result.current.actions.setInspectorOpen(false);
    });
    expect(selectIsScrubberDisabled(result.current.state)).toBe(true);

    // Switching to hourly layer (wstar) enables scrubber even while Inspector is closed.
    act(() => {
      result.current.actions.setLayer('wstar');
    });
    expect(selectIsScrubberDisabled(result.current.state)).toBe(false);

    // Ensure DEFAULT_URL_POINT matches Samedan (LSZS).
    expect(DEFAULT_URL_POINT).toEqual({
      kind: 'airfield',
      id: 'LSZS',
      lat: 46.53,
      lng: 9.88,
    });
  });

  it('supports stepHour bounds, clearSelectedPoint, clearHover, retry recovery, full shareUrl, and typed hooks', async () => {
    let failFirstLayer = true;
    const client = createFakeClient({
      onGetLayerGrid(req) {
        if (failFirstLayer) {
          failFirstLayer = false;
          return Promise.reject(new Error('Simulated transient layer failure'));
        }
        return Promise.resolve(makeFakeLayerGrid(req));
      },
    });
    const storage = createPreferencesStorage(createMemoryStorageLike());

    const { result } = renderHook(
      () => ({
        state: useForecastState(),
        actions: useForecastActions(),
        scrubberDisabled: useForecastSelector(selectIsScrubberDisabled),
      }),
      {
        wrapper: makeWrapper({ client, initialSearch: '?hour=8', storage }),
      },
    );

    await waitFor(() => {
      expect(result.current.state.layerError).toBe('Simulated transient layer failure');
    });

    // Retry recovers cleanly.
    act(() => {
      result.current.actions.retry();
    });
    await waitFor(() => {
      expect(result.current.state.layerError).toBeNull();
      expect(result.current.state.layerGrid).not.toBeNull();
    });

    // stepHour clamps at lower (8) and upper (19) daylight bounds.
    expect(result.current.state.hour).toBe(8);
    act(() => {
      result.current.actions.stepHour(-1);
    });
    expect(result.current.state.hour).toBe(8);

    act(() => {
      result.current.actions.setHour(19);
      result.current.actions.stepHour(1);
    });
    expect(result.current.state.hour).toBe(19);

    // clearHover and clearSelectedPoint reset state cleanly.
    act(() => {
      result.current.actions.setHoveredCoords(46.53, 9.88);
    });
    expect(result.current.state.hoveredPoint).not.toBeNull();
    act(() => {
      result.current.actions.clearHover();
      result.current.actions.clearSelectedPoint();
    });
    expect(result.current.state.hoveredPoint).toBeNull();
    expect(result.current.state.selectedPoint).toBeNull();
    expect(result.current.state.outsideDomain).toBe(false);

    // shareUrl with baseUrl strips prior query string cleanly.
    const fullUrl = result.current.actions.shareUrl('https://soaring.example/app?old=1');
    expect(fullUrl.startsWith('https://soaring.example/app?')).toBe(true);
    expect(fullUrl).not.toContain('old=1');
    expect(result.current.scrubberDisabled).toBe(true);
  });

  it('preserves URL-hydrated basemap backend when updating opacity or cvdSafe', async () => {
    const storage = createPreferencesStorage(createMemoryStorageLike());
    storage.update({ basemapLayout: { backend: 'offline-relief', overlayOpacity: 70, cvdSafe: false } });
    const client = createFakeClient();

    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({ client, initialSearch: '?basemap=osm', storage }),
    });

    expect(result.current.state.basemapLayout.backend).toBe('osm');
    act(() => {
      result.current.actions.setBasemapLayout({ overlayOpacity: 85 });
      result.current.actions.setBasemapLayout({ cvdSafe: true });
    });

    expect(result.current.state.basemapLayout.backend).toBe('osm');
    expect(result.current.state.basemapLayout.overlayOpacity).toBe(85);
    expect(result.current.state.basemapLayout.cvdSafe).toBe(true);
    expect(parseUrlState(result.current.actions.shareUrl()).basemap).toBe('osm');

    // Explicit backend switch still updates and persists.
    act(() => {
      result.current.actions.setBasemapLayout({ backend: 'gmaps' });
    });
    expect(result.current.state.basemapLayout.backend).toBe('gmaps');
    expect(storage.read().basemapLayout.backend).toBe('gmaps');
  });

  it('clears stale selectedAnalysis and layerGrid/domainPeaks when subsequent fetches reject', async () => {
    const client = createFakeClient({
      pfdSpreadMaxKm: 100,
      onGetPointAnalysis(req) {
        if (Math.abs(req.lat - 47.26) < 0.01 && Math.abs(req.lng - 11.34) < 0.01) {
          return Promise.reject(new Error('LOWI point analysis failed'));
        }
        return Promise.resolve(makeFakePointAnalysis(req, { pfdSpread: 200 }));
      },
      onGetLayerGrid(req) {
        if (req.layer === 'wstar') {
          return Promise.reject(new Error('wstar grid failed'));
        }
        return Promise.resolve(makeFakeLayerGrid(req));
      },
    });
    const storage = createPreferencesStorage(createMemoryStorageLike());

    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({ client, initialSearch: '?pt=LSZS', storage }),
    });

    await waitFor(() => {
      expect(result.current.state.selectedAnalysis?.airfield?.id).toBe('LSZS');
      expect(result.current.state.layerGrid?.layer).toBe('pfd');
    });
    expect(selectIsHighSpread(result.current.state)).toBe(true);

    // Selecting LOWI whose point query rejects must clear LSZS's stale analysis & high spread.
    act(() => {
      result.current.actions.selectAirfield('LOWI');
    });
    await waitFor(() => {
      expect(result.current.state.pointError).toBe('LOWI point analysis failed');
      expect(result.current.state.pointLoading).toBe(false);
    });
    expect(result.current.state.selectedAnalysis).toBeNull();
    expect(selectIsHighSpread(result.current.state)).toBe(false);
    expect(result.current.state.outsideDomain).toBe(false);

    // Switching to wstar whose layer query rejects must clear stale layerGrid and domainPeaks.
    act(() => {
      result.current.actions.setLayer('wstar');
    });
    await waitFor(() => {
      expect(result.current.state.layerError).toBe('wstar grid failed');
      expect(result.current.state.layerLoading).toBe(false);
    });
    expect(result.current.state.layerGrid).toBeNull();
    expect(result.current.state.domainPeaks).toBeNull();
  });

  it('persists pane layout actions, clears only targeted pane on resetPaneSize, and keeps shareUrl hardware-independent (OD-4, AC-5)', async () => {
    const backing = createMemoryStorageLike();
    const storage = createPreferencesStorage(backing);
    const client = createFakeClient();

    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({ client, initialSearch: '?dock=side&view=skewt', storage }),
    });

    await waitFor(() => {
      expect(result.current.state.manifest).not.toBeNull();
    });

    expect(result.current.state.railWidthPx).toBeUndefined();
    expect(result.current.state.sideDockWidthPx).toBeUndefined();
    expect(result.current.state.bottomDockHeightPx).toBeUndefined();
    expect(result.current.state.railCollapsed).toBe(false);

    act(() => {
      result.current.actions.setRailWidthPx(300.4);
      result.current.actions.setSideDockWidthPx(820);
      result.current.actions.setBottomDockHeightPx(410);
      result.current.actions.setRailCollapsed(true);
    });

    expect(result.current.state.railWidthPx).toBe(300);
    expect(result.current.state.sideDockWidthPx).toBe(820);
    expect(result.current.state.bottomDockHeightPx).toBe(410);
    expect(result.current.state.railCollapsed).toBe(true);

    // Invalid setter inputs must be ignored without overwriting valid persisted values.
    act(() => {
      result.current.actions.setRailWidthPx(Number.NaN);
      result.current.actions.setRailWidthPx(RAIL_MIN_PX - 1);
      result.current.actions.setRailWidthPx(RAIL_MAX_PX + 1);
      result.current.actions.setSideDockWidthPx(Number.POSITIVE_INFINITY);
      result.current.actions.setSideDockWidthPx(SIDE_DOCK_MIN_PX - 1);
      result.current.actions.setSideDockWidthPx(SIDE_DOCK_PERSIST_MAX_PX + 1);
      result.current.actions.setBottomDockHeightPx(-10);
      result.current.actions.setBottomDockHeightPx(BOTTOM_DOCK_PERSIST_MAX_PX + 1);
    });

    expect(result.current.state.railWidthPx).toBe(300);
    expect(result.current.state.sideDockWidthPx).toBe(820);
    expect(result.current.state.bottomDockHeightPx).toBe(410);

    // Verify real persistence across a fresh storage reader.
    const persisted = createPreferencesStorage(backing).read();
    expect(persisted.railWidthPx).toBe(300);
    expect(persisted.sideDockWidthPx).toBe(820);
    expect(persisted.bottomDockHeightPx).toBe(410);
    expect(persisted.railCollapsed).toBe(true);

    // OD-4 / AC-5: Share URLs must omit all pane pixel fields and railCollapsed.
    const urlFromSelector = serializeUrlState(selectUrlState(result.current.state));
    const shared = result.current.actions.shareUrl('https://soaring.example/app');
    for (const encoded of [urlFromSelector, shared]) {
      expect(encoded).not.toContain('railWidthPx');
      expect(encoded).not.toContain('sideDockWidthPx');
      expect(encoded).not.toContain('bottomDockHeightPx');
      expect(encoded).not.toContain('railCollapsed');
      expect(encoded).toContain('dock=side');
      expect(encoded).toContain('view=skewt');
    }

    // URL decoder rejects pane pixel params if manually injected into a link.
    const rejectedPaneUrl = parseUrlStateDetailed(
      '?dock=side&railWidthPx=300&sideDockWidthPx=820&bottomDockHeightPx=410&railCollapsed=true',
    );
    expect(rejectedPaneUrl.rejectedKeys).toEqual(
      expect.arrayContaining(['railWidthPx', 'sideDockWidthPx', 'bottomDockHeightPx', 'railCollapsed']),
    );

    // Un-collapse rail and verify selectEffectivePaneLayout clamps non-destructively across viewports.
    act(() => {
      result.current.actions.setRailCollapsed(false);
    });
    const narrowLayout = selectEffectivePaneLayout(result.current.state, {
      viewportWidth: 800,
      viewportHeight: 800,
      workspaceWidth: 800,
      workspaceHeight: 752,
    });
    expect(narrowLayout.railAutoCollapsed).toBe(true);
    expect(narrowLayout.effectiveRailCollapsed).toBe(true);
    expect(narrowLayout.mapWidthPx).toBeGreaterThanOrEqual(MAP_MIN_WIDTH_PX);
    // Persisted store state must remain untouched after narrow-viewport clamping.
    expect(result.current.state.railWidthPx).toBe(300);
    expect(result.current.state.sideDockWidthPx).toBe(820);
    expect(result.current.state.railCollapsed).toBe(false);

    // resetPaneSize clears ONLY the requested pane in state and storage.
    act(() => {
      result.current.actions.resetPaneSize('sideDock');
    });
    expect(result.current.state.sideDockWidthPx).toBeUndefined();
    expect(result.current.state.railWidthPx).toBe(300);
    expect(result.current.state.bottomDockHeightPx).toBe(410);
    const afterSideReset = createPreferencesStorage(backing).read();
    expect(afterSideReset.sideDockWidthPx).toBeUndefined();
    expect(afterSideReset.railWidthPx).toBe(300);
    expect(afterSideReset.bottomDockHeightPx).toBe(410);

    act(() => {
      result.current.actions.resetPaneSize('rail');
    });
    expect(result.current.state.railWidthPx).toBeUndefined();
    expect(result.current.state.bottomDockHeightPx).toBe(410);
    expect(createPreferencesStorage(backing).read().bottomDockHeightPx).toBe(410);

    act(() => {
      result.current.actions.resetPaneSize('bottomDock');
    });
    expect(result.current.state.bottomDockHeightPx).toBeUndefined();
    expect(createPreferencesStorage(backing).read().bottomDockHeightPx).toBeUndefined();
  });

  it('hydrates persisted pane layout preferences on mount and survives blocked storage', async () => {
    const backing = createMemoryStorageLike({
      [STORAGE_KEY]: JSON.stringify({
        ...DEFAULT_PREFERENCES,
        railWidthPx: 290,
        sideDockWidthPx: 760,
        bottomDockHeightPx: 380,
        railCollapsed: true,
      }),
    });
    const client = createFakeClient();

    const { result } = renderHook(() => useForecastStore(), {
      wrapper: makeWrapper({ client, initialSearch: '', storage: createPreferencesStorage(backing) }),
    });

    expect(result.current.state.railWidthPx).toBe(290);
    expect(result.current.state.sideDockWidthPx).toBe(760);
    expect(result.current.state.bottomDockHeightPx).toBe(380);
    expect(result.current.state.railCollapsed).toBe(true);
  });
});

describe('paneLayout (WF-4 clamping contract, breakpoint defaults, live bounds)', () => {
  it('exposes exact WF-4 geometry constants and RAIL_EXPAND_PILL_BOX', () => {
    expect(MOBILE_BREAKPOINT_PX).toBe(720);
    expect(RAIL_MIN_PX).toBe(180);
    expect(RAIL_MAX_PX).toBe(340);
    expect(MAP_MIN_WIDTH_PX).toBe(400);
    expect(MAP_MIN_HEIGHT_PX).toBe(260);
    expect(SIDE_DOCK_MIN_PX).toBe(320);
    expect(SIDE_DOCK_MAX_RATIO).toBe(0.65);
    expect(BOTTOM_DOCK_MIN_PX).toBe(220);
    expect(BOTTOM_DOCK_MAX_RATIO).toBe(0.60);
    expect(NARROW_DESKTOP_AUTO_COLLAPSE_THRESHOLD_PX).toBe(900);
    expect(RAIL_EXPAND_PILL_BOX).toEqual({
      left: 12,
      top: 12,
      width: 108,
      height: 32,
      gapBelowPx: 10,
    });
  });

  it('matches exact verified desktop breakpoints from live src/styles/tokens.css', () => {
    // <= 1024px breakpoint
    expect(getDefaultRailWidth(1024)).toBe(206);
    expect(getDefaultSideDockWidth(1024)).toBe(340);
    expect(getDefaultBottomDockHeight(1024, 900)).toBe(280);
    expect(getDefaultBottomDockHeight(1024, 700)).toBe(280);

    // 1025..1599px baseline vs compact-height (<= 820px)
    expect(getDefaultRailWidth(1025)).toBe(244);
    expect(getDefaultRailWidth(1280)).toBe(244);
    expect(getDefaultRailWidth(1599)).toBe(244);
    expect(getDefaultSideDockWidth(1025)).toBe(392);
    expect(getDefaultSideDockWidth(1280)).toBe(392);
    expect(getDefaultSideDockWidth(1599)).toBe(392);
    expect(getDefaultBottomDockHeight(1280)).toBe(320);
    expect(getDefaultBottomDockHeight(1280, 821)).toBe(320);
    expect(getDefaultBottomDockHeight(1280, 820)).toBe(300);
    expect(getDefaultBottomDockHeight(1025, 800)).toBe(300);

    // >= 1600px wide desktop (overrides compact-height rule per CSS cascade)
    expect(getDefaultRailWidth(1600)).toBe(264);
    expect(getDefaultRailWidth(2560)).toBe(264);
    expect(getDefaultSideDockWidth(1600)).toBe(440);
    expect(getDefaultBottomDockHeight(1600, 800)).toBe(360);
    expect(getDefaultBottomDockHeight(2560, 1440)).toBe(360);

    // Non-finite fallback returns 1280 baseline defaults safely.
    expect(getDefaultRailWidth(Number.NaN)).toBe(244);
    expect(getDefaultSideDockWidth(Number.POSITIVE_INFINITY)).toBe(392);
    expect(getDefaultBottomDockHeight(Number.NaN)).toBe(320);
  });

  it('enforces non-destructive clamping and deterministic shrink priority across 2560 -> 1280 -> 960 -> 800 -> 721 -> 2560', () => {
    const saved: { railWidthPx: number; sideDockWidthPx: number; railCollapsed: boolean } = {
      railWidthPx: 300,
      sideDockWidthPx: 820,
      railCollapsed: false,
    };

    const runAt = (width: number, height = 900) =>
      computeEffectivePaneLayout({
        viewportWidth: width,
        viewportHeight: height,
        workspaceWidth: width,
        workspaceHeight: height - 48,
        inspectorOpen: true,
        inspectorDock: 'side',
        railWidthPx: saved.railWidthPx,
        sideDockWidthPx: saved.sideDockWidthPx,
        railCollapsed: saved.railCollapsed,
      });

    // 1. 2560px: full preferred sizes fit with room to spare.
    const l2560 = runAt(2560, 1440);
    expect(l2560.isMobile).toBe(false);
    expect(l2560.effectiveRailCollapsed).toBe(false);
    expect(l2560.railAutoCollapsed).toBe(false);
    expect(l2560.railWidthPx).toBe(300);
    expect(l2560.sideDockWidthPx).toBe(820);
    expect(l2560.mapWidthPx).toBe(1440);
    expect(l2560.isClamped).toBe(false);
    expect(l2560.railBounds).toEqual({ min: 180, max: 340 });
    expect(l2560.sideDockBounds).toEqual({ min: 320, max: Math.floor(2560 * 0.65) });

    // 2. 1280px: shrink InspectorDock first down to 580px; keep LayerRail at 300px; map at 400px floor.
    const l1280 = runAt(1280, 800);
    expect(l1280.effectiveRailCollapsed).toBe(false);
    expect(l1280.railAutoCollapsed).toBe(false);
    expect(l1280.railWidthPx).toBe(300);
    expect(l1280.sideDockWidthPx).toBe(580);
    expect(l1280.mapWidthPx).toBe(400);
    expect(l1280.isClamped).toBe(true);
    expect(l1280.railBounds).toEqual({ min: 180, max: 300 });
    expect(l1280.sideDockBounds).toEqual({ min: 320, max: 580 });

    // 3. 960px: dock shrinks to 320px floor first, then rail shrinks to 240px; map stays 400px.
    const l960 = runAt(960, 800);
    expect(l960.effectiveRailCollapsed).toBe(false);
    expect(l960.railAutoCollapsed).toBe(false);
    expect(l960.sideDockWidthPx).toBe(320);
    expect(l960.railWidthPx).toBe(240);
    expect(l960.mapWidthPx).toBe(400);
    expect(l960.isClamped).toBe(true);
    expect(l960.railBounds).toEqual({ min: 180, max: 240 });
    expect(l960.sideDockBounds).toEqual({ min: 320, max: 320 });

    // 4. 800px (< 900px): auto-collapse LayerRail without mutating saved.railCollapsed.
    const l800 = runAt(800, 800);
    expect(l800.effectiveRailCollapsed).toBe(true);
    expect(l800.railAutoCollapsed).toBe(true);
    expect(l800.railWidthPx).toBe(0);
    expect(l800.sideDockWidthPx).toBe(400);
    expect(l800.mapWidthPx).toBe(400);
    expect(l800.isClamped).toBe(true);
    expect(l800.sideDockBounds).toEqual({ min: 320, max: 400 });

    // 5. 721px (narrowest desktop): auto-collapse LayerRail; 400 + 321 = 721.
    const l721 = runAt(721, 800);
    expect(l721.isMobile).toBe(false);
    expect(l721.effectiveRailCollapsed).toBe(true);
    expect(l721.railAutoCollapsed).toBe(true);
    expect(l721.railWidthPx).toBe(0);
    expect(l721.sideDockWidthPx).toBe(321);
    expect(l721.mapWidthPx).toBe(400);
    expect(l721.isClamped).toBe(true);
    expect(l721.sideDockBounds).toEqual({ min: 320, max: 321 });

    // Saved preferences remain completely untouched and restore cleanly at 2560px.
    expect(saved).toEqual({ railWidthPx: 300, sideDockWidthPx: 820, railCollapsed: false });
    const lRestored = runAt(2560, 1440);
    expect(lRestored.railWidthPx).toBe(300);
    expect(lRestored.sideDockWidthPx).toBe(820);
    expect(lRestored.mapWidthPx).toBe(1440);
    expect(lRestored.effectiveRailCollapsed).toBe(false);
    expect(lRestored.railAutoCollapsed).toBe(false);
    expect(lRestored.isClamped).toBe(false);
  });

  it('verifies exact 899/900 auto-collapse boundary, 65% ratio cap, user-collapsed rail, and closed inspector', () => {
    // At 900px: 180 + 320 + 400 = 900 fits without auto-collapse.
    const at900 = computeEffectivePaneLayout({
      viewportWidth: 900,
      workspaceWidth: 900,
      workspaceHeight: 750,
      inspectorOpen: true,
      inspectorDock: 'side',
      railWidthPx: 300,
      sideDockWidthPx: 500,
    });
    expect(at900.railAutoCollapsed).toBe(false);
    expect(at900.effectiveRailCollapsed).toBe(false);
    expect(at900.railWidthPx).toBe(180);
    expect(at900.sideDockWidthPx).toBe(320);
    expect(at900.mapWidthPx).toBe(400);

    // At 899px: auto-collapse activates.
    const at899 = computeEffectivePaneLayout({
      viewportWidth: 899,
      workspaceWidth: 899,
      workspaceHeight: 750,
      inspectorOpen: true,
      inspectorDock: 'side',
      railWidthPx: 300,
      sideDockWidthPx: 500,
    });
    expect(at899.railAutoCollapsed).toBe(true);
    expect(at899.effectiveRailCollapsed).toBe(true);
    expect(at899.railWidthPx).toBe(0);
    expect(at899.sideDockWidthPx).toBe(499);
    expect(at899.mapWidthPx).toBe(400);

    // Explicit user collapse at 800px does not set railAutoCollapsed=true.
    const userCollapsedAt800 = computeEffectivePaneLayout({
      viewportWidth: 800,
      workspaceWidth: 800,
      workspaceHeight: 750,
      inspectorOpen: true,
      inspectorDock: 'side',
      sideDockWidthPx: 360,
      railCollapsed: true,
    });
    expect(userCollapsedAt800.effectiveRailCollapsed).toBe(true);
    expect(userCollapsedAt800.railAutoCollapsed).toBe(false);
    expect(userCollapsedAt800.sideDockWidthPx).toBe(360);
    expect(userCollapsedAt800.mapWidthPx).toBe(440);
    expect(userCollapsedAt800.isClamped).toBe(false);

    // 65% side dock ratio cap enforced on 2560px display.
    const ratioCap = computeEffectivePaneLayout({
      viewportWidth: 2560,
      workspaceWidth: 2560,
      workspaceHeight: 1388,
      inspectorOpen: true,
      inspectorDock: 'side',
      railWidthPx: 264,
      sideDockWidthPx: 2200,
    });
    expect(ratioCap.sideDockWidthPx).toBe(Math.floor(2560 * 0.65));
    expect(ratioCap.sideDockBounds.max).toBe(Math.floor(2560 * 0.65));
    expect(ratioCap.isClamped).toBe(true);

    // Closed inspector at 721px does NOT auto-collapse LayerRail.
    const closedAt721 = computeEffectivePaneLayout({
      viewportWidth: 721,
      workspaceWidth: 721,
      workspaceHeight: 750,
      inspectorOpen: false,
      inspectorDock: 'side',
      railWidthPx: 340,
    });
    expect(closedAt721.railAutoCollapsed).toBe(false);
    expect(closedAt721.effectiveRailCollapsed).toBe(false);
    expect(closedAt721.railWidthPx).toBe(321);
    expect(closedAt721.mapWidthPx).toBe(400);
    expect(closedAt721.railBounds).toEqual({ min: 180, max: 321 });
  });

  it('handles Bottom dock clamping (including workspaceHeight < 480 map floor) and Mobile bypass (<= 720px)', () => {
    // Bottom dock at 721px: NO auto-collapse of rail (180 + 400 = 580 <= 721).
    const bottomNarrow = computeEffectivePaneLayout({
      viewportWidth: 721,
      viewportHeight: 800,
      workspaceWidth: 721,
      workspaceHeight: 752,
      inspectorOpen: true,
      inspectorDock: 'bottom',
      railWidthPx: 260,
      bottomDockHeightPx: 600,
    });
    expect(bottomNarrow.isMobile).toBe(false);
    expect(bottomNarrow.railAutoCollapsed).toBe(false);
    expect(bottomNarrow.effectiveRailCollapsed).toBe(false);
    expect(bottomNarrow.railWidthPx).toBe(260);
    expect(bottomNarrow.mapWidthPx).toBe(461);
    expect(bottomNarrow.bottomDockBounds).toEqual({ min: 220, max: Math.floor(752 * 0.6) });
    expect(bottomNarrow.bottomDockHeightPx).toBe(Math.floor(752 * 0.6));
    expect(bottomNarrow.mapHeightPx).toBe(752 - Math.floor(752 * 0.6));
    expect(bottomNarrow.isClamped).toBe(true);

    // Exact 480px workspaceHeight: 220 + 260 = 480.
    const bottomAt480 = computeEffectivePaneLayout({
      viewportWidth: 1280,
      workspaceWidth: 1280,
      workspaceHeight: 480,
      inspectorOpen: true,
      inspectorDock: 'bottom',
      bottomDockHeightPx: 300,
    });
    expect(bottomAt480.bottomDockBounds).toEqual({ min: 220, max: 220 });
    expect(bottomAt480.bottomDockHeightPx).toBe(220);
    expect(bottomAt480.mapHeightPx).toBe(260);

    // workspaceHeight < 480 prioritizes MAP_MIN_HEIGHT_PX = 260 gracefully.
    const bottomAt420 = computeEffectivePaneLayout({
      viewportWidth: 1280,
      workspaceWidth: 1280,
      workspaceHeight: 420,
      inspectorOpen: true,
      inspectorDock: 'bottom',
      bottomDockHeightPx: 300,
    });
    expect(bottomAt420.bottomDockBounds).toEqual({ min: 160, max: 160 });
    expect(bottomAt420.bottomDockHeightPx).toBe(160);
    expect(bottomAt420.mapHeightPx).toBe(260);
    expect(bottomAt420.isClamped).toBe(true);

    // Mobile <= 720px bypasses desktop clamps for stacked touch scroll.
    const mobile720 = computeEffectivePaneLayout({
      viewportWidth: 720,
      workspaceWidth: 720,
      workspaceHeight: 844,
      inspectorOpen: true,
      inspectorDock: 'side',
      railWidthPx: 300,
      sideDockWidthPx: 820,
      railCollapsed: true,
    });
    expect(mobile720.isMobile).toBe(true);
    expect(mobile720.effectiveRailCollapsed).toBe(false);
    expect(mobile720.railAutoCollapsed).toBe(false);
    expect(mobile720.isClamped).toBe(false);
  });
});

describe('WF-4 storage sanitization (StoredPreferences sanity bounds & corruption safety)', () => {
  it('accepts exact integer sanity boundaries without viewport clamping and discards invalid types/values', () => {
    const validMin: StoredPreferences = sanitizePreferences({
      ...DEFAULT_PREFERENCES,
      railWidthPx: 180,
      sideDockWidthPx: 320,
      bottomDockHeightPx: 220,
      railCollapsed: false,
    });
    expect(validMin.railWidthPx).toBe(180);
    expect(validMin.sideDockWidthPx).toBe(320);
    expect(validMin.bottomDockHeightPx).toBe(220);
    expect(validMin.railCollapsed).toBe(false);

    const validMax: StoredPreferences = sanitizePreferences({
      ...DEFAULT_PREFERENCES,
      railWidthPx: 340,
      sideDockWidthPx: 4096,
      bottomDockHeightPx: 2400,
      railCollapsed: true,
    });
    expect(validMax.railWidthPx).toBe(340);
    expect(validMax.sideDockWidthPx).toBe(4096);
    expect(validMax.bottomDockHeightPx).toBe(2400);
    expect(validMax.railCollapsed).toBe(true);

    const invalidCases: ReadonlyArray<Record<string, unknown>> = [
      { railWidthPx: 179, sideDockWidthPx: 319, bottomDockHeightPx: 219, railCollapsed: 'true' },
      { railWidthPx: 341, sideDockWidthPx: 4097, bottomDockHeightPx: 2401, railCollapsed: 1 },
      { railWidthPx: 240.5, sideDockWidthPx: 400.1, bottomDockHeightPx: 300.9, railCollapsed: 0 },
      { railWidthPx: Number.NaN, sideDockWidthPx: Number.POSITIVE_INFINITY, bottomDockHeightPx: Number.NEGATIVE_INFINITY, railCollapsed: null },
      { railWidthPx: 0, sideDockWidthPx: -50, bottomDockHeightPx: -1, railCollapsed: {} },
      { railWidthPx: '300', sideDockWidthPx: true, bottomDockHeightPx: [], railCollapsed: undefined },
    ];

    for (const raw of invalidCases) {
      const sanitized = sanitizePreferences({ ...DEFAULT_PREFERENCES, ...raw });
      expect(sanitized.railWidthPx).toBeUndefined();
      expect(sanitized.sideDockWidthPx).toBeUndefined();
      expect(sanitized.bottomDockHeightPx).toBeUndefined();
      expect(sanitized.railCollapsed).toBeUndefined();
      expect('railWidthPx' in sanitized).toBe(false);
      expect('sideDockWidthPx' in sanitized).toBe(false);
      expect('bottomDockHeightPx' in sanitized).toBe(false);
      expect('railCollapsed' in sanitized).toBe(false);
    }

    // Throwing property getters or non-object inputs never throw.
    const throwingPayload = Object.defineProperty({}, 'railWidthPx', {
      enumerable: true,
      get() {
        throw new Error('corrupted accessor');
      },
    });
    expect(() => sanitizePreferences(throwingPayload)).not.toThrow();
    expect(sanitizePreferences(throwingPayload)).toEqual(DEFAULT_PREFERENCES);
    expect(sanitizePreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(sanitizePreferences('corrupt')).toEqual(DEFAULT_PREFERENCES);
  });

  it('keeps in-memory pane preferences and single-pane reset working when localStorage is blocked', () => {
    const blocked: StorageLike = {
      getItem() {
        throw new DOMException('Blocked', 'SecurityError');
      },
      setItem() {
        throw new DOMException('Blocked', 'SecurityError');
      },
    };
    const storage = createPreferencesStorage(blocked);
    expect(storage.read().railWidthPx).toBeUndefined();
    expect(storage.read().sideDockWidthPx).toBeUndefined();
    expect(storage.read().bottomDockHeightPx).toBeUndefined();
    expect(storage.read().railCollapsed).toBeUndefined();

    storage.update({ railWidthPx: 280, sideDockWidthPx: 900, bottomDockHeightPx: 420, railCollapsed: true });
    expect(storage.read().railWidthPx).toBe(280);
    expect(storage.read().sideDockWidthPx).toBe(900);
    expect(storage.read().bottomDockHeightPx).toBe(420);
    expect(storage.read().railCollapsed).toBe(true);

    // Clearing only railWidthPx leaves other pane overrides intact.
    storage.update({ railWidthPx: undefined });
    expect(storage.read().railWidthPx).toBeUndefined();
    expect(storage.read().sideDockWidthPx).toBe(900);
    expect(storage.read().bottomDockHeightPx).toBe(420);
    expect(storage.read().railCollapsed).toBe(true);
  });
});

describe('WF-4 CSS tokens & workspace layout guarantees (tokens.css)', () => {
  function loadTokensCss(): string {
    const proc = (
      globalThis as {
        process?: {
          cwd(): string;
          getBuiltinModule(id: string): unknown;
        };
      }
    ).process;
    const fs = proc?.getBuiltinModule('node:fs') as
      | { readFileSync(path: string, encoding: 'utf8'): string }
      | undefined;
    const path = proc?.getBuiltinModule('node:path') as
      | { resolve(...segments: string[]): string }
      | undefined;
    if (!proc || !fs || !path) {
      throw new Error('Expected Node.js runtime with process.getBuiltinModule("node:fs")');
    }
    return fs.readFileSync(path.resolve(proc.cwd(), 'src/styles/tokens.css'), 'utf8');
  }

  const tokensCssRaw = loadTokensCss();

  function extractBlockVars(css: string, selectorRe: RegExp): Record<string, string> {
    const match = css.match(selectorRe);
    if (!match || !match[1]) {
      throw new Error(`Missing CSS block matching ${selectorRe.source}`);
    }
    const vars: Record<string, string> = {};
    const declRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
    let m: RegExpExecArray | null = declRe.exec(match[1]);
    while (m !== null) {
      vars[m[1]!] = m[2]!.trim();
      m = declRe.exec(match[1]);
    }
    return vars;
  }

  it('defines Light and Dark --wf4-splitter-* tokens meeting WCAG SC 1.4.11 (>= 3:1) and focus (>= 4.5:1) contrast', () => {
    const rootVars = extractBlockVars(tokensCssRaw, /:root\s*\{([^}]+)\}/);
    const lightVars = extractBlockVars(tokensCssRaw, /:root,\s*\n?\[data-theme="light"\]\s*\{([^}]+)\}/);
    const darkVars = extractBlockVars(tokensCssRaw, /\[data-theme="dark"\]\s*\{([^}]+)\}/);

    // Splitter z-index sits between rail and inspector, strictly below popover.
    expect(Number(rootVars['--z-splitter'])).toBeGreaterThan(Number(rootVars['--z-rail']));
    expect(Number(rootVars['--z-splitter'])).toBeLessThan(Number(rootVars['--z-inspector']));
    expect(Number(rootVars['--z-splitter'])).toBeLessThan(Number(rootVars['--z-popover']));

    for (const [themeName, vars] of [
      ['light', lightVars],
      ['dark', darkVars],
    ] as const) {
      const backdrops = [
        '--surface-card',
        '--bg-canvas',
        '--surface-subtle',
        '--bg-map',
        '--surface-hover',
      ] as const;

      for (const token of ['--wf4-splitter-line', '--wf4-splitter-grip', '--wf4-splitter-active'] as const) {
        const fgHex = vars[token];
        expect(fgHex, `Missing ${token} in ${themeName}`).toBeDefined();
        for (const bgKey of backdrops) {
          const ratio = contrastRatio(hexToRgb(fgHex!), hexToRgb(vars[bgKey]!));
          expect(ratio, `${themeName} ${token} on ${bgKey} (${ratio.toFixed(2)}:1) < 3:1`).toBeGreaterThanOrEqual(3);
        }
      }

      const focusHex = vars['--wf4-splitter-focus-ring'];
      expect(focusHex, `Missing --wf4-splitter-focus-ring in ${themeName}`).toBeDefined();
      for (const bgKey of backdrops) {
        const ratio = contrastRatio(hexToRgb(focusHex!), hexToRgb(vars[bgKey]!));
        expect(
          ratio,
          `${themeName} --wf4-splitter-focus-ring on ${bgKey} (${ratio.toFixed(2)}:1) < 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('declares .wf2-workspace collapsed-rail, drag-lock, border-box, and .wf2-map-pane flex guarantees', () => {
    expect(tokensCssRaw).toMatch(/box-sizing:\s*border-box;/);
    expect(tokensCssRaw).toMatch(/\.wf2-workspace\[data-rail-collapsed="true"\]\s*\{[^}]*--rail-width:\s*0px;/);
    expect(tokensCssRaw).toMatch(/\.wf2-workspace\[data-resizing="col"\][\s\S]*?user-select:\s*none;/);
    expect(tokensCssRaw).toMatch(/\.wf2-workspace\[data-resizing="col"\][\s\S]*?cursor:\s*col-resize;/);
    expect(tokensCssRaw).toMatch(/\.wf2-workspace\[data-resizing="row"\][\s\S]*?cursor:\s*row-resize;/);
    expect(tokensCssRaw).toMatch(
      /\.wf2-map-pane\s*\{[^}]*position:\s*relative;[^}]*min-width:\s*0;[^}]*min-height:\s*0;/,
    );
  });
});
