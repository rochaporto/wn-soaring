import { describe, expect, it } from 'vitest';
import { readWf2Env } from './env';
import type { CycleManifest } from './forecast';
import { ManifestValidationError, validateCycleManifest } from './validation';
import { CANONICAL_AIRFIELDS } from '../domain/geo';
import { SAMPLE_ATTRIBUTION, SAMPLE_DISCLAIMER } from '../domain/units';

function makeValidManifest(): CycleManifest {
  return {
    schema_version: 1,
    data_mode: 'sample',
    updated_utc: '2026-12-30T05:18:00Z',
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
    airfields: CANONICAL_AIRFIELDS,
    title: 'Alpine Soaring Forecast',
    source: SAMPLE_ATTRIBUTION,
    disclaimer: SAMPLE_DISCLAIMER,
  };
}

describe('readWf2Env', () => {
  it('returns offline-safe defaults when no flags are set', () => {
    expect(readWf2Env({})).toEqual({
      dataProvider: 'sample',
      enableLiveTiles: false,
      enableGmapsBasemap: false,
    });
    expect(readWf2Env()).toEqual({
      dataProvider: 'sample',
      enableLiveTiles: false,
      enableGmapsBasemap: false,
    });
  });

  it('parses valid provider and boolean flags while ignoring unrelated Vite keys', () => {
    expect(
      readWf2Env({
        MODE: 'production',
        BASE_URL: '/',
        VITE_DATA_PROVIDER: 'http',
        ENABLE_LIVE_TILES: 'true',
        ENABLE_GMAPS_BASEMAP: '1',
      }),
    ).toEqual({
      dataProvider: 'http',
      enableLiveTiles: true,
      enableGmapsBasemap: true,
    });

    expect(
      readWf2Env({
        VITE_DATA_PROVIDER: 'sample',
        ENABLE_LIVE_TILES: 'false',
        ENABLE_GMAPS_BASEMAP: '0',
      }),
    ).toEqual({
      dataProvider: 'sample',
      enableLiveTiles: false,
      enableGmapsBasemap: false,
    });

    expect(
      readWf2Env({
        ENABLE_LIVE_TILES: true,
        ENABLE_GMAPS_BASEMAP: false,
      }),
    ).toEqual({
      dataProvider: 'sample',
      enableLiveTiles: true,
      enableGmapsBasemap: false,
    });
  });

  it('rejects invalid VITE_DATA_PROVIDER and invalid boolean flags', () => {
    expect(() => readWf2Env({ VITE_DATA_PROVIDER: 'graphql' })).toThrow(/VITE_DATA_PROVIDER/);
    expect(() => readWf2Env({ ENABLE_LIVE_TILES: 'yes' })).toThrow(/ENABLE_LIVE_TILES/);
    expect(() => readWf2Env({ ENABLE_GMAPS_BASEMAP: 'ture' })).toThrow(/ENABLE_GMAPS_BASEMAP/);
  });
});

describe('validateCycleManifest', () => {
  it('accepts a valid numeric schema_version: 1 manifest', () => {
    const valid = makeValidManifest();
    expect(validateCycleManifest(valid)).toEqual(valid);
  });

  it.each([
    ['string "1"', '1'],
    ['schema_version 2', 2],
    ['schema_version 0', 0],
    ['fractional 1.5', 1.5],
    ['null', null],
    ['undefined', undefined],
    ['NaN', Number.NaN],
  ])('rejects invalid schema_version (%s)', (_label, badVersion) => {
    const raw = { ...makeValidManifest(), schema_version: badVersion };
    expect(() => validateCycleManifest(raw)).toThrow(ManifestValidationError);
    expect(() => validateCycleManifest(raw)).toThrow(/schema_version/);
  });

  it('rejects non-object and array roots', () => {
    expect(() => validateCycleManifest(null)).toThrow(ManifestValidationError);
    expect(() => validateCycleManifest([])).toThrow(ManifestValidationError);
    expect(() => validateCycleManifest('manifest')).toThrow(ManifestValidationError);
  });

  it('rejects unknown keys at top level, models, and airfields', () => {
    expect(() => validateCycleManifest({ ...makeValidManifest(), extra: true })).toThrow(/unknown key "extra"/);
    const valid = makeValidManifest();
    expect(() =>
      validateCycleManifest({
        ...valid,
        models: { ...valid.models, 'icon-d2': valid.models['icon-ch1'] },
      }),
    ).toThrow(/unknown key "icon-d2"/);
    expect(() =>
      validateCycleManifest({
        ...valid,
        airfields: [{ ...valid.airfields[0], extra_field: 1 }],
      }),
    ).toThrow(/unknown key "extra_field"/);
  });

  it.each([
    ['null updated_utc', (m: Record<string, unknown>) => ({ ...m, updated_utc: null })],
    ['invalid updated_utc', (m: Record<string, unknown>) => ({ ...m, updated_utc: 'not-a-date' })],
    ['invalid data_mode', (m: Record<string, unknown>) => ({ ...m, data_mode: 'live' })],
    ['null title', (m: Record<string, unknown>) => ({ ...m, title: null })],
    ['blank disclaimer', (m: Record<string, unknown>) => ({ ...m, disclaimer: '   ' })],
    ['empty airfields', (m: Record<string, unknown>) => ({ ...m, airfields: [] })],
    ['missing icon-ch2', (m: Record<string, unknown>) => ({ ...m, models: { 'icon-ch1': (m.models as Record<string, unknown>)['icon-ch1'] } })],
  ])('rejects invalid required field: %s', (_label, mutate) => {
    const raw = mutate(makeValidManifest() as unknown as Record<string, unknown>);
    expect(() => validateCycleManifest(raw)).toThrow(ManifestValidationError);
  });

  it('rejects invalid model entries and duplicate/out-of-range airfields', () => {
    const valid = makeValidManifest();
    expect(() =>
      validateCycleManifest({
        ...valid,
        models: {
          ...valid.models,
          'icon-ch1': { ...valid.models['icon-ch1'], resolution_km: 0 },
        },
      }),
    ).toThrow(/resolution_km/);

    expect(() =>
      validateCycleManifest({
        ...valid,
        models: {
          ...valid.models,
          'icon-ch2': { ...valid.models['icon-ch2'], members: 10.5 },
        },
      }),
    ).toThrow(/members/);

    expect(() =>
      validateCycleManifest({
        ...valid,
        airfields: [valid.airfields[0], valid.airfields[0]],
      }),
    ).toThrow(/duplicate/);

    expect(() =>
      validateCycleManifest({
        ...valid,
        airfields: [{ ...valid.airfields[0], lat: 91 }],
      }),
    ).toThrow(/lat/);
  });
});
