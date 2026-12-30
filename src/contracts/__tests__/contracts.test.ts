import { describe, expect, it } from 'vitest';
import {
  BootstrapSampleForecastDataClient,
  HttpForecastDataClient,
  NotImplementedClientError,
  createForecastDataClient,
  resolveDataProviderMode,
} from '../clientFactory';
import {
  ContractValidationError,
  DEMO_SCENARIOS,
  SAMPLE_ATTRIBUTION,
  SAMPLE_DISCLAIMER,
  isBasemapBackend,
  isBasemapStyle,
  isDemoScenario,
  isDockPosition,
  isEnsembleStat,
  isGliderPolar,
  isModelId,
  isSoaringLayer,
  isThemeMode,
  isUnitSystem,
  isWorkbenchTab,
  parseCycleManifest,
  type BasemapProvider,
  type CycleManifest,
  type ForecastDataClient,
  type PointAnalysisResponse,
  type WorkbenchViewDescriptor,
} from '../types';

const VALID_MANIFEST_FIXTURE: CycleManifest = {
  schema_version: 1,
  data_mode: 'sample',
  updated_utc: '2026-12-30T05:18:00Z',
  attribution: SAMPLE_ATTRIBUTION,
  disclaimer: SAMPLE_DISCLAIMER,
  models: {
    'icon-ch1': {
      init_time: '2026-12-30T03:00:00Z',
      resolution_km: 1.0,
      members: 11,
      horizon_hours: 33,
      stale: false,
    },
    'icon-ch2': {
      init_time: '2026-12-30T00:00:00Z',
      resolution_km: 2.1,
      members: 21,
      horizon_hours: 120,
      stale: false,
    },
  },
};

describe('createForecastDataClient and VITE_DATA_PROVIDER resolution', () => {
  it('defaults to sample mode when VITE_DATA_PROVIDER is unset or blank', () => {
    expect(resolveDataProviderMode({})).toBe('sample');
    expect(resolveDataProviderMode({ VITE_DATA_PROVIDER: '' })).toBe('sample');
    expect(resolveDataProviderMode({ VITE_DATA_PROVIDER: '   ' })).toBe('sample');

    const client = createForecastDataClient({ env: {} });
    expect(client.mode).toBe('sample');
    expect(client).toBeInstanceOf(BootstrapSampleForecastDataClient);
  });

  it('returns typed HttpForecastDataClient stub when VITE_DATA_PROVIDER=http without throwing at import or instantiation time', async () => {
    expect(resolveDataProviderMode({ VITE_DATA_PROVIDER: 'http' })).toBe('http');

    const client = createForecastDataClient({
      env: { VITE_DATA_PROVIDER: 'http' },
      httpBaseUrl: 'https://api.example.invalid',
    });

    expect(client).toBeInstanceOf(HttpForecastDataClient);
    expect(client.mode).toBe('http');
    expect((client as HttpForecastDataClient).baseUrl).toBe(
      'https://api.example.invalid',
    );

    await expect(client.getLatestManifest()).rejects.toThrow(
      NotImplementedClientError,
    );
    await expect(
      client.getLayerGrid({
        layer: 'pfd',
        model: 'icon-ch1',
        dayOffset: 0,
        hourLocal: 14,
        stat: 'p50',
        polar: '18m',
      }),
    ).rejects.toThrow(NotImplementedClientError);
    await expect(
      client.getPointAnalysis({
        lat: 46.53,
        lng: 9.88,
        model: 'icon-ch1',
        dayOffset: 0,
        polar: '18m',
      }),
    ).rejects.toThrow(NotImplementedClientError);
  });

  it('delegates to injected sampleClientFactory in sample mode', () => {
    const customSampleClient: ForecastDataClient = {
      mode: 'sample',
      getLatestManifest: async () => VALID_MANIFEST_FIXTURE,
      getLayerGrid: async () => {
        throw new Error('unused');
      },
      getPointAnalysis: async () => {
        throw new Error('unused');
      },
    };

    const client = createForecastDataClient({
      env: { VITE_DATA_PROVIDER: 'sample' },
      sampleClientFactory: () => customSampleClient,
    });
    expect(client).toBe(customSampleClient);
  });

  it('rejects unrecognized VITE_DATA_PROVIDER values instead of silently falling back', () => {
    expect(() =>
      resolveDataProviderMode({ VITE_DATA_PROVIDER: 'graphql' }),
    ).toThrow(ContractValidationError);
    expect(() =>
      createForecastDataClient({ env: { VITE_DATA_PROVIDER: 'HTTP' } }),
    ).toThrow(ContractValidationError);
  });
});

describe('CycleManifest strict wire contract decoder', () => {
  it('round-trips a valid EDD §3.2 CycleManifest identically through JSON', async () => {
    const client = createForecastDataClient({ env: { VITE_DATA_PROVIDER: 'sample' } });
    const manifest = await client.getLatestManifest();
    const wire = JSON.parse(JSON.stringify(manifest)) as unknown;
    const parsed = parseCycleManifest(wire);
    expect(parsed).toEqual(manifest);
  });

  it('rejects unknown top-level and nested keys', () => {
    expect(() =>
      parseCycleManifest({
        ...VALID_MANIFEST_FIXTURE,
        unexpected_key: true,
      }),
    ).toThrow(ContractValidationError);

    expect(() =>
      parseCycleManifest({
        ...VALID_MANIFEST_FIXTURE,
        models: {
          ...VALID_MANIFEST_FIXTURE.models,
          'icon-ch1': {
            ...VALID_MANIFEST_FIXTURE.models['icon-ch1'],
            extra_field: 42,
          },
        },
      }),
    ).toThrow(ContractValidationError);
  });

  it('preserves exact snake_case key casing and rejects null/invalid required fields', () => {
    const wrongCase = {
      schemaVersion: 1,
      data_mode: 'sample',
      updated_utc: '2026-12-30T05:18:00Z',
      models: VALID_MANIFEST_FIXTURE.models,
    };
    expect(() => parseCycleManifest(wrongCase)).toThrow(ContractValidationError);

    expect(() =>
      parseCycleManifest({
        ...VALID_MANIFEST_FIXTURE,
        schema_version: 2,
      }),
    ).toThrow(ContractValidationError);

    expect(() =>
      parseCycleManifest({
        ...VALID_MANIFEST_FIXTURE,
        updated_utc: null,
      }),
    ).toThrow(ContractValidationError);

    expect(() =>
      parseCycleManifest({
        ...VALID_MANIFEST_FIXTURE,
        models: {
          'icon-ch1': VALID_MANIFEST_FIXTURE.models['icon-ch1'],
        },
      }),
    ).toThrow(ContractValidationError);
  });
});

describe('narrow contract enums and discriminated runtime states', () => {
  it('keeps DemoScenario strictly to the 5 allowed values (stale and outsideDomain are orthogonal)', () => {
    expect(DEMO_SCENARIOS).toEqual([
      'populated',
      'empty',
      'loading',
      'error',
      'rbac',
    ]);
    for (const s of DEMO_SCENARIOS) {
      expect(isDemoScenario(s)).toBe(true);
    }
    expect(isDemoScenario('stale')).toBe(false);
    expect(isDemoScenario('outsideDomain')).toBe(false);
  });

  it('validates all narrow contract union guards', () => {
    expect(isSoaringLayer('wstar')).toBe(true);
    expect(isSoaringLayer('rain')).toBe(false);
    expect(isEnsembleStat('spread')).toBe(true);
    expect(isEnsembleStat('mean')).toBe(false);
    expect(isGliderPolar('15m')).toBe(true);
    expect(isGliderPolar('20m')).toBe(false);
    expect(isUnitSystem('aviation')).toBe(true);
    expect(isUnitSystem('imperial')).toBe(false);
    expect(isThemeMode('dark')).toBe(true);
    expect(isThemeMode('auto')).toBe(false);
    expect(isBasemapBackend('offline')).toBe(true);
    expect(isBasemapBackend('mapbox')).toBe(false);
    expect(isBasemapStyle('hybrid')).toBe(true);
    expect(isBasemapStyle('vector')).toBe(false);
    expect(isDockPosition('bottom')).toBe(true);
    expect(isDockPosition('left')).toBe(false);
    expect(isWorkbenchTab('skewt')).toBe(true);
    expect(isWorkbenchTab('hodograph')).toBe(false);
    expect(isModelId('icon-ch1')).toBe(true);
    expect(isModelId('gfs')).toBe(false);
  });

  it('models outsideDomain as a discriminated union with orthogonal stale flag', () => {
    const outside: PointAnalysisResponse = {
      outsideDomain: true,
      stale: true,
      model: 'icon-ch1',
      day_offset: 0,
      lat: 51.5,
      lng: -0.12,
      attribution: SAMPLE_ATTRIBUTION,
      disclaimer: SAMPLE_DISCLAIMER,
      message: 'Selected point is outside the Alpine forecast domain.',
    };

    const provider: BasemapProvider = {
      backend: 'offline',
      label: 'Offline Alpine Relief',
      supportedStyles: ['terrain'],
      requiresNetwork: false,
      attribution: 'Bundled relief',
      isAvailable: () => true,
    };

    const view: WorkbenchViewDescriptor = {
      id: 'meteogram',
      label: 'TopTherm Meteogram',
      shortLabel: 'Meteogram',
      description: 'Diurnal thermal climb, height, and XC speed profile',
      available: true,
      order: 1,
    };

    expect(outside.outsideDomain).toBe(true);
    expect(outside.stale).toBe(true);
    expect(provider.requiresNetwork).toBe(false);
    expect(view.id).toBe('meteogram');
  });
});
