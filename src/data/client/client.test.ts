import { afterEach, describe, expect, it, vi } from 'vitest';
import { readWf2Env, type Wf2Env } from '../../contracts/env';
import type {
  DemoScenario,
  EnsembleStat,
  ForecastDataClient,
  GliderPolar,
  LayerGridRequest,
  SoaringLayer,
} from '../../contracts/forecast';
import { validateCycleManifest } from '../../contracts/validation';
import {
  CANONICAL_AIRFIELDS,
  DAYLIGHT_HOURS,
  DOMAIN_BOUNDS,
  latLngToGridCell,
} from '../../domain/geo';
import {
  computeAglM,
  decodeLayerValue,
  isByteBelowCutoff,
  isHighSpread,
  SOARING_LAYERS,
} from '../../domain/layers';
import { SAMPLE_ATTRIBUTION, SAMPLE_DISCLAIMER } from '../../domain/units';
import { getStaticTerrainGrid, GRID_HEIGHT, GRID_WIDTH } from '../grids';
import { generateDiurnalSounding, PRESSURE_LEVELS_HPA } from '../sounding';
import {
  createForecastDataClient,
  ForecastUnavailableError,
  HttpForecastDataClient,
  RbacAccessError,
  SAMPLE_UPDATED_UTC,
  SampleForecastDataClient,
  UnsupportedProviderError,
} from './index';

const ALL_POLARS: readonly GliderPolar[] = ['club', '15m', '18m', 'open'];
const ALL_STATS: readonly EnsembleStat[] = ['p10', 'p50', 'p90', 'spread'];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SampleForecastDataClient manifest and terrain contracts', () => {
  it('returns a schema-validated CycleManifest with numeric schema_version 1, sample notices, and 7 airfields', async () => {
    const client = new SampleForecastDataClient();
    expect(client.mode).toBe('sample');

    const manifest = await client.getLatestManifest();
    const validated = validateCycleManifest(manifest);

    expect(validated).toEqual(manifest);
    expect(manifest.schema_version).toBe(1);
    expect(typeof manifest.schema_version).toBe('number');
    expect(manifest.data_mode).toBe('sample');
    expect(manifest.updated_utc).toBe('2026-12-30T05:18:00Z');
    expect(manifest.updated_utc).toBe(SAMPLE_UPDATED_UTC);

    expect(manifest.models['icon-ch1']).toEqual({
      init_time: '2026-12-30T03:00:00Z',
      resolution_km: 1.0,
      members: 11,
      horizon_hours: 33,
      stale: false,
    });
    expect(manifest.models['icon-ch2']).toEqual({
      init_time: '2026-12-30T00:00:00Z',
      resolution_km: 2.1,
      members: 21,
      horizon_hours: 120,
      stale: false,
    });

    expect(manifest.airfields).toHaveLength(7);
    expect(manifest.airfields.map((a) => a.id)).toEqual([
      'LSZS',
      'LSPU',
      'LSZX',
      'LSPA',
      'LSGN',
      'LOWI',
      'EDPA',
    ]);
    expect(manifest.source).toBe(SAMPLE_ATTRIBUTION);
    expect(manifest.source).toContain('Sample forecast data (offline prototype)');
    expect(manifest.disclaimer).toBe(SAMPLE_DISCLAIMER);
    expect(manifest.disclaimer).toContain('Sample forecast data (offline prototype)');
    expect(manifest.disclaimer).toContain('v1 thermal layers only');
    expect(manifest.title.length).toBeGreaterThan(0);

    // Defensive isolation: mutating a returned manifest must not leak into subsequent calls
    (manifest.airfields as unknown as Array<unknown>).pop();
    const second = await client.getLatestManifest();
    expect(second.airfields).toHaveLength(7);
  });

  it('returns the cached TerrainElevationGrid from src/data/grids/', async () => {
    const client = new SampleForecastDataClient();
    const terrain = await client.getTerrainGrid();
    const expected = getStaticTerrainGrid();

    expect(terrain).toBe(expected);
    expect(terrain.width).toBe(GRID_WIDTH);
    expect(terrain.height).toBe(GRID_HEIGHT);
    expect(terrain.bounds).toEqual(DOMAIN_BOUNDS);
    expect(terrain.hsurf_m).toBeInstanceOf(Uint16Array);
    expect(terrain.hsurf_m.length).toBe(GRID_WIDTH * GRID_HEIGHT);
  });
});

describe('SampleForecastDataClient DemoScenario simulation (all 5 modes)', () => {
  it('populated: returns fresh 03Z cycle and soarable grids with hsurf_m paired for hcrit', async () => {
    const client = new SampleForecastDataClient();
    const manifest = await client.getLatestManifest('populated');
    expect(manifest.models['icon-ch1'].stale).toBe(false);

    const hcritGrid = await client.getLayerGrid({
      layer: 'hcrit',
      day: 0,
      hour: 14,
      stat: 'p50',
      polar: '18m',
      scenario: 'populated',
    });

    expect(hcritGrid.layer).toBe('hcrit');
    expect(hcritGrid.model).toBe('icon-ch1');
    expect(hcritGrid.hsurf_m).toBeInstanceOf(Uint16Array);
    expect(hcritGrid.hsurf_m?.length).toBe(GRID_WIDTH * GRID_HEIGHT);
    expect(hcritGrid.maxValue).toBeGreaterThan(1500);

    const peaks = await client.getDomainPeaks({
      day: 2,
      hour: 14,
      stat: 'p50',
      polar: '18m',
      scenario: 'populated',
    });
    expect(peaks.peaks.pfd).toBeGreaterThan(80);
    expect(peaks.peaks.wstar).toBeGreaterThan(0.5);
    expect(peaks.peaks.hcrit).toBeGreaterThan(1500);
    expect(peaks.peaks.xc).toBeGreaterThan(40);
    expect(peaks.highSpread).toBe(isHighSpread(peaks.pfdSpreadMaxKm, peaks.hcritSpreadMaxM));
    expect(peaks.pfdSpreadMaxKm).toBeGreaterThan(150);
  });

  it('empty: returns below-cutoff non-soarable grids, point metrics, and peaks', async () => {
    const client = new SampleForecastDataClient();
    const layers: readonly SoaringLayer[] = SOARING_LAYERS;

    for (const layer of layers) {
      const grid = await client.getLayerGrid({
        layer,
        day: 0,
        hour: 14,
        stat: 'p50',
        polar: '18m',
        scenario: 'empty',
      });
      for (let i = 0; i < grid.values.length; i++) {
        expect(
          isByteBelowCutoff(layer, grid.values[i], {
            stat: 'p50',
            hsurfM: grid.hsurf_m?.[i] ?? 0,
          }),
        ).toBe(true);
      }
    }

    const samedan = CANONICAL_AIRFIELDS[0];
    const point = await client.getPointAnalysis({
      lat: samedan.lat,
      lng: samedan.lng,
      day: 0,
      scenario: 'empty',
    });
    expect(point.pfd_by_polar['18m'].p50).toBe(0);
    expect(Math.max(...point.wstar)).toBeLessThan(0.5);
    expect(Math.max(...point.hcrit_agl)).toBeLessThan(300);
    expect(Math.max(...point.xc_by_polar['18m'])).toBe(0);
    expect(point.skewt_by_hour[14].p_hpa).toEqual(PRESSURE_LEVELS_HPA);
    for (let i = 0; i < 25; i++) {
      expect(point.skewt_by_hour[14].td_c[i]).toBeLessThanOrEqual(point.skewt_by_hour[14].t_c[i]);
    }

    const peaks = await client.getDomainPeaks({
      day: 0,
      hour: 14,
      stat: 'p50',
      polar: '18m',
      scenario: 'empty',
    });
    expect(peaks.highSpread).toBe(false);
    expect(peaks.peaks.pfd).toBe(0);
    expect(peaks.peaks.xc).toBe(0);
  });

  it('loading: honors configurable loadingDelayMs deterministically across client methods', async () => {
    vi.useFakeTimers();
    const client = new SampleForecastDataClient({ loadingDelayMs: 250 });

    let manifestResolved = false;
    const manifestPromise = client.getLatestManifest('loading').then((m) => {
      manifestResolved = true;
      return m;
    });

    let gridResolved = false;
    const gridPromise = client
      .getLayerGrid({
        layer: 'wstar',
        day: 0,
        hour: 14,
        stat: 'p50',
        polar: '18m',
        scenario: 'loading',
      })
      .then((g) => {
        gridResolved = true;
        return g;
      });

    let pointResolved = false;
    const pointPromise = client
      .getPointAnalysis({
        lat: CANONICAL_AIRFIELDS[0].lat,
        lng: CANONICAL_AIRFIELDS[0].lng,
        day: 0,
        scenario: 'loading',
      })
      .then((p) => {
        pointResolved = true;
        return p;
      });

    await vi.advanceTimersByTimeAsync(249);
    expect(manifestResolved).toBe(false);
    expect(gridResolved).toBe(false);
    expect(pointResolved).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const [manifest, grid, point] = await Promise.all([
      manifestPromise,
      gridPromise,
      pointPromise,
    ]);
    expect(manifestResolved).toBe(true);
    expect(gridResolved).toBe(true);
    expect(pointResolved).toBe(true);
    expect(validateCycleManifest(manifest).models['icon-ch1'].stale).toBe(false);
    expect(grid.values.length).toBe(GRID_WIDTH * GRID_HEIGHT);
    expect(point.inside_domain).toBe(true);

    // Zero-delay configuration resolves without timer lag
    const zeroDelayClient = new SampleForecastDataClient({ loadingDelayMs: 0 });
    const immediate = await zeroDelayClient.getLatestManifest('loading');
    expect(immediate.schema_version).toBe(1);
  });

  it('error: returns valid stale 00Z fallback by default and throws ForecastUnavailableError when errorMode is "throw"', async () => {
    const fallbackClient = new SampleForecastDataClient();
    const freshManifest = await fallbackClient.getLatestManifest('populated');
    const staleManifest = await fallbackClient.getLatestManifest('error');

    expect(validateCycleManifest(staleManifest)).toEqual(staleManifest);
    expect(staleManifest.models['icon-ch1'].stale).toBe(true);
    expect(staleManifest.models['icon-ch1'].init_time).toBe('2026-12-30T00:00:00Z');
    expect(staleManifest.models['icon-ch1'].init_time).not.toBe(
      freshManifest.models['icon-ch1'].init_time,
    );
    expect(staleManifest.models['icon-ch2'].stale).toBe(true);

    const freshGrid = await fallbackClient.getLayerGrid({
      layer: 'wstar',
      day: 0,
      hour: 14,
      stat: 'p50',
      polar: '18m',
      scenario: 'populated',
    });
    const staleGrid = await fallbackClient.getLayerGrid({
      layer: 'wstar',
      day: 0,
      hour: 14,
      stat: 'p50',
      polar: '18m',
      scenario: 'error',
    });
    let diffCount = 0;
    for (let i = 0; i < freshGrid.values.length; i++) {
      if (freshGrid.values[i] !== staleGrid.values[i]) diffCount++;
    }
    expect(diffCount).toBeGreaterThan(100);

    const samedan = CANONICAL_AIRFIELDS[0];
    const freshPoint = await fallbackClient.getPointAnalysis({
      lat: samedan.lat,
      lng: samedan.lng,
      day: 0,
      scenario: 'populated',
    });
    const stalePoint = await fallbackClient.getPointAnalysis({
      lat: samedan.lat,
      lng: samedan.lng,
      day: 0,
      scenario: 'error',
    });
    const cell = latLngToGridCell(samedan.lat, samedan.lng, GRID_WIDTH, GRID_HEIGHT, DOMAIN_BOUNDS)!;
    const h14Idx = DAYLIGHT_HOURS.indexOf(14);
    expect(stalePoint.wstar[h14Idx]).toBe(
      decodeLayerValue('wstar', staleGrid.values[cell.index], 'p50'),
    );
    expect(stalePoint.skewt_by_hour[14]).toEqual(
      generateDiurnalSounding({
        lat: stalePoint.lat,
        lng: stalePoint.lng,
        hsurf_m: stalePoint.hsurf_m,
        day: 0,
        hour: 14,
        wstar_ms: stalePoint.wstar[h14Idx],
        hcrit_msl_m: stalePoint.hcrit_msl[h14Idx],
        stale: true,
      }),
    );
    expect(stalePoint.skewt_by_hour[14].t_c).not.toEqual(freshPoint.skewt_by_hour[14].t_c);

    const throwingClient = new SampleForecastDataClient({ errorMode: 'throw' });
    await expect(throwingClient.getLatestManifest('error')).rejects.toThrow(
      ForecastUnavailableError,
    );
    await expect(
      throwingClient.getLayerGrid({
        layer: 'pfd',
        day: 0,
        hour: 14,
        stat: 'p50',
        polar: '18m',
        scenario: 'error',
      }),
    ).rejects.toThrow(ForecastUnavailableError);
    await expect(
      throwingClient.getPointAnalysis({
        lat: samedan.lat,
        lng: samedan.lng,
        day: 0,
        scenario: 'error',
      }),
    ).rejects.toThrow(ForecastUnavailableError);
    await expect(
      throwingClient.getDomainPeaks({
        day: 0,
        hour: 14,
        stat: 'p50',
        polar: '18m',
        scenario: 'error',
      }),
    ).rejects.toThrow(ForecastUnavailableError);
  });

  it('rbac: throws typed RbacAccessError (HTTP 403) across manifest, grid, point, and peaks calls', async () => {
    const client = new SampleForecastDataClient();
    const samedan = CANONICAL_AIRFIELDS[0];

    await expect(client.getLatestManifest('rbac')).rejects.toThrow(RbacAccessError);
    try {
      await client.getLayerGrid({
        layer: 'pfd',
        day: 0,
        hour: 14,
        stat: 'p50',
        polar: '18m',
        scenario: 'rbac',
      });
      expect.unreachable('Expected RbacAccessError');
    } catch (err) {
      expect(err).toBeInstanceOf(RbacAccessError);
      const rbacErr = err as RbacAccessError;
      expect(rbacErr.code).toBe('RBAC_ACCESS_DENIED');
      expect(rbacErr.status).toBe(403);
    }

    await expect(
      client.getPointAnalysis({
        lat: samedan.lat,
        lng: samedan.lng,
        day: 0,
        scenario: 'rbac',
      }),
    ).rejects.toThrow(RbacAccessError);

    await expect(
      client.getDomainPeaks({
        day: 0,
        hour: 14,
        stat: 'p50',
        polar: '18m',
        scenario: 'rbac',
      }),
    ).rejects.toThrow(RbacAccessError);
  });
});

describe('SampleForecastDataClient grid-vs-point exact value parity and <= 50 ms latency', () => {
  it('returns identical decoded wstar, pfd, hcrit_msl, hcrit_agl, hsurf_m, and xc across all 7 canonical airfields with <= 50 ms latency', async () => {
    const client = new SampleForecastDataClient();
    const terrain = await client.getTerrainGrid();

    for (const day of [0, 2] as const) {
      // Pre-fetch grids once per (day, layer, hour, polar, stat) so we verify exact cell parity
      const pfdGrids = new Map<string, Awaited<ReturnType<SampleForecastDataClient['getLayerGrid']>>>();
      for (const polar of ALL_POLARS) {
        for (const stat of ['p10', 'p50', 'p90'] as const) {
          pfdGrids.set(
            `${polar}|${stat}`,
            await client.getLayerGrid({ layer: 'pfd', day, hour: 14, stat, polar }),
          );
        }
      }

      const wstar14P50 = await client.getLayerGrid({
        layer: 'wstar',
        day,
        hour: 14,
        stat: 'p50',
        polar: '18m',
      });
      const wstar14P10 = await client.getLayerGrid({
        layer: 'wstar',
        day,
        hour: 14,
        stat: 'p10',
        polar: '18m',
      });
      const wstar14P90 = await client.getLayerGrid({
        layer: 'wstar',
        day,
        hour: 14,
        stat: 'p90',
        polar: '18m',
      });
      const hcrit14P50 = await client.getLayerGrid({
        layer: 'hcrit',
        day,
        hour: 14,
        stat: 'p50',
        polar: '18m',
      });
      const hcrit14P10 = await client.getLayerGrid({
        layer: 'hcrit',
        day,
        hour: 14,
        stat: 'p10',
        polar: '18m',
      });
      const hcrit14P90 = await client.getLayerGrid({
        layer: 'hcrit',
        day,
        hour: 14,
        stat: 'p90',
        polar: '18m',
      });

      const xc14ByPolar = new Map<
        GliderPolar,
        Awaited<ReturnType<SampleForecastDataClient['getLayerGrid']>>
      >();
      for (const polar of ALL_POLARS) {
        xc14ByPolar.set(
          polar,
          await client.getLayerGrid({ layer: 'xc', day, hour: 14, stat: 'p50', polar }),
        );
      }

      const h14Idx = DAYLIGHT_HOURS.indexOf(14);

      for (const af of CANONICAL_AIRFIELDS) {
        const cell = latLngToGridCell(af.lat, af.lng, GRID_WIDTH, GRID_HEIGHT, DOMAIN_BOUNDS);
        expect(cell).not.toBeNull();
        const idx = cell!.index;

        const t0 = performance.now();
        const point = await client.getPointAnalysis({ lat: af.lat, lng: af.lng, day });
        const elapsedMs = performance.now() - t0;

        expect(elapsedMs).toBeLessThanOrEqual(50);
        expect(point.inside_domain).toBe(true);
        expect(point.day).toBe(day);
        expect(point.model).toBe(day === 0 ? 'icon-ch1' : 'icon-ch2');
        expect(point.airfield).toEqual(af);
        expect(point.attribution).toBe(SAMPLE_ATTRIBUTION);
        expect(point.disclaimer).toBe(SAMPLE_DISCLAIMER);
        expect(point.hours).toEqual(DAYLIGHT_HOURS);

        // Exact hsurf_m parity with TerrainElevationGrid and hcrit grid
        expect(point.hsurf_m).toBe(terrain.hsurf_m[idx]);
        expect(point.hsurf_m).toBe(hcrit14P50.hsurf_m![idx]);

        // Exact PFD parity across all 4 polars and p10/p50/p90
        for (const polar of ALL_POLARS) {
          for (const stat of ['p10', 'p50', 'p90'] as const) {
            const expectedPfd = decodeLayerValue(
              'pfd',
              pfdGrids.get(`${polar}|${stat}`)!.values[idx],
              stat,
            );
            expect(point.pfd_by_polar[polar][stat]).toBe(expectedPfd);
          }
        }

        // Exact W* parity (p10, p50, p90)
        expect(point.wstar[h14Idx]).toBe(decodeLayerValue('wstar', wstar14P50.values[idx], 'p50'));
        expect(point.wstar_p10?.[h14Idx]).toBe(
          decodeLayerValue('wstar', wstar14P10.values[idx], 'p10'),
        );
        expect(point.wstar_p90?.[h14Idx]).toBe(
          decodeLayerValue('wstar', wstar14P90.values[idx], 'p90'),
        );

        // Exact Hcrit MSL + AGL parity (p10, p50, p90)
        const expectedHcritMsl = decodeLayerValue('hcrit', hcrit14P50.values[idx], 'p50');
        expect(point.hcrit_msl[h14Idx]).toBe(expectedHcritMsl);
        expect(point.hcrit_agl[h14Idx]).toBe(computeAglM(expectedHcritMsl, point.hsurf_m));
        expect(point.hcrit_p10_msl?.[h14Idx]).toBe(
          decodeLayerValue('hcrit', hcrit14P10.values[idx], 'p10'),
        );
        expect(point.hcrit_p90_msl?.[h14Idx]).toBe(
          decodeLayerValue('hcrit', hcrit14P90.values[idx], 'p90'),
        );

        // Exact XC speed parity across all 4 polars
        for (const polar of ALL_POLARS) {
          const expectedXc = decodeLayerValue('xc', xc14ByPolar.get(polar)!.values[idx], 'p50');
          expect(point.xc_by_polar[polar][h14Idx]).toBe(expectedXc);
        }

        // Attached 25-level Skew-T soundings for all 12 daylight hours
        for (let hi = 0; hi < DAYLIGHT_HOURS.length; hi++) {
          const hour = DAYLIGHT_HOURS[hi];
          const skewt = point.skewt_by_hour[hour];
          expect(skewt).toBeDefined();
          expect(skewt.hour).toBe(hour);
          expect(skewt.p_hpa).toEqual(PRESSURE_LEVELS_HPA);
          expect(skewt.p_hpa).toHaveLength(25);
          expect(skewt.alt_m).toHaveLength(25);
          expect(skewt.t_c).toHaveLength(25);
          expect(skewt.td_c).toHaveLength(25);
          expect(skewt.u_ms).toHaveLength(25);
          expect(skewt.v_ms).toHaveLength(25);
          for (let li = 0; li < 25; li++) {
            expect(skewt.td_c[li]).toBeLessThanOrEqual(skewt.t_c[li]);
          }
          expect(skewt).toEqual(
            generateDiurnalSounding({
              lat: point.lat,
              lng: point.lng,
              hsurf_m: point.hsurf_m,
              day,
              hour,
              wstar_ms: point.wstar[hi],
              hcrit_msl_m: point.hcrit_msl[hi],
              stale: false,
            }),
          );
        }
      }
    }
  });

  it('aligns getPointAnalysis active series with requested stat (p10/p50/p90) across all hours', async () => {
    const client = new SampleForecastDataClient();
    const samedan = CANONICAL_AIRFIELDS[0];
    const cell = latLngToGridCell(samedan.lat, samedan.lng, GRID_WIDTH, GRID_HEIGHT, DOMAIN_BOUNDS)!;

    for (const stat of ['p10', 'p50', 'p90'] as const) {
      const point = await client.getPointAnalysis({
        lat: samedan.lat,
        lng: samedan.lng,
        day: 1,
        stat,
      });

      for (let hi = 0; hi < DAYLIGHT_HOURS.length; hi++) {
        const hour = DAYLIGHT_HOURS[hi];
        const wstarGrid = await client.getLayerGrid({
          layer: 'wstar',
          day: 1,
          hour,
          stat,
          polar: '18m',
        });
        const hcritGrid = await client.getLayerGrid({
          layer: 'hcrit',
          day: 1,
          hour,
          stat,
          polar: '18m',
        });
        const xcGrid = await client.getLayerGrid({
          layer: 'xc',
          day: 1,
          hour,
          stat,
          polar: 'open',
        });

        expect(point.wstar[hi]).toBe(decodeLayerValue('wstar', wstarGrid.values[cell.index], stat));
        const expectedHcrit = decodeLayerValue('hcrit', hcritGrid.values[cell.index], stat);
        expect(point.hcrit_msl[hi]).toBe(expectedHcrit);
        expect(point.hcrit_agl[hi]).toBe(computeAglM(expectedHcrit, point.hsurf_m));
        expect(point.xc_by_polar.open[hi]).toBe(
          decodeLayerValue('xc', xcGrid.values[cell.index], stat),
        );
      }
    }
  });

  it('completes cold-day getPointAnalysis in <= 50 ms and handles stat: "spread" and non-airfield points', async () => {
    const client = new SampleForecastDataClient();
    const innsbruck = CANONICAL_AIRFIELDS.find((a) => a.id === 'LOWI')!;

    // Day 4 has not been pre-fetched in earlier tests (cold synoptic cache)
    const t0 = performance.now();
    const coldPoint = await client.getPointAnalysis({
      lat: innsbruck.lat,
      lng: innsbruck.lng,
      day: 4,
      stat: 'spread',
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThanOrEqual(50);
    expect(coldPoint.inside_domain).toBe(true);
    expect(coldPoint.model).toBe('icon-ch2');
    expect(coldPoint.airfield).toEqual(innsbruck);
    expect(coldPoint.skewt_by_hour[14].p_hpa).toEqual(PRESSURE_LEVELS_HPA);

    // Non-airfield point inside domain (Lake Constance): inside_domain true, airfield omitted
    const lakePoint = await client.getPointAnalysis({ lat: 47.62, lng: 9.42, day: 0 });
    expect(lakePoint.inside_domain).toBe(true);
    expect(lakePoint.airfield).toBeUndefined();
    expect(Math.max(...lakePoint.wstar)).toBeLessThan(0.5);
  });

  it('handles out-of-domain coordinates cleanly with inside_domain: false and empty skewt_by_hour', async () => {
    const client = new SampleForecastDataClient();
    const out = await client.getPointAnalysis({ lat: 52.52, lng: 13.4, day: 0 });

    expect(out.inside_domain).toBe(false);
    expect(out.airfield).toBeUndefined();
    expect(out.hsurf_m).toBe(0);
    expect(out.pfd_by_polar['18m']).toEqual({ p10: 0, p50: 0, p90: 0 });
    expect(out.wstar.every((v) => v === 0)).toBe(true);
    expect(out.hcrit_msl.every((v) => v === 0)).toBe(true);
    expect(out.hcrit_agl.every((v) => v === 0)).toBe(true);
    expect(Object.keys(out.skewt_by_hour)).toHaveLength(0);
  });
});

describe('SampleForecastDataClient boundary and negative input validation', () => {
  it('accepts boundary loadingDelayMs (0 and 30000) and rejects invalid constructor options with RangeError', () => {
    expect(() => new SampleForecastDataClient({ loadingDelayMs: 0 })).not.toThrow();
    expect(() => new SampleForecastDataClient({ loadingDelayMs: 30_000 })).not.toThrow();
    expect(() => new SampleForecastDataClient({ loadingDelayMs: -1 })).toThrow(RangeError);
    expect(() => new SampleForecastDataClient({ loadingDelayMs: Number.NaN })).toThrow(RangeError);
    expect(() => new SampleForecastDataClient({ loadingDelayMs: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );
    expect(() => new SampleForecastDataClient({ loadingDelayMs: 30_001 })).toThrow(RangeError);
    expect(
      () => new SampleForecastDataClient({ errorMode: 'retry' as unknown as 'throw' }),
    ).toThrow(RangeError);
    expect(
      () =>
        new SampleForecastDataClient({
          unknownOption: true,
        } as unknown as Record<string, unknown>),
    ).toThrow(/Unknown SampleForecastDataClientOptions key/);
    expect(
      () =>
        new HttpForecastDataClient({
          unknownOption: true,
        } as unknown as Record<string, unknown>),
    ).toThrow(/Unknown HttpForecastDataClientOptions key/);
  });

  it('rejects invalid scenario, coordinates, day, stat, and polar inputs', async () => {
    const client = new SampleForecastDataClient();

    await expect(
      client.getLatestManifest('unknown' as unknown as DemoScenario),
    ).rejects.toThrow(RangeError);

    await expect(
      client.getPointAnalysis({ lat: 91, lng: 9.88, day: 0 }),
    ).rejects.toThrow(RangeError);
    await expect(
      client.getPointAnalysis({ lat: 46.53, lng: -181, day: 0 }),
    ).rejects.toThrow(RangeError);
    await expect(
      client.getPointAnalysis({ lat: Number.NaN, lng: 9.88, day: 0 }),
    ).rejects.toThrow(RangeError);
    await expect(
      client.getPointAnalysis({ lat: 46.53, lng: 9.88, day: 5 }),
    ).rejects.toThrow(RangeError);
    await expect(
      client.getPointAnalysis({
        lat: 46.53,
        lng: 9.88,
        day: 0,
        stat: 'mean' as unknown as EnsembleStat,
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      client.getPointAnalysis({
        lat: 46.53,
        lng: 9.88,
        day: 0,
        polar: '20m' as unknown as GliderPolar,
      }),
    ).rejects.toThrow(RangeError);
  });
});

describe('HttpForecastDataClient parity stub and createForecastDataClient factory', () => {
  it('switches cleanly on env.dataProvider without making any network calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const sampleEnv = readWf2Env({});
    const sampleClient: ForecastDataClient = createForecastDataClient(sampleEnv);
    expect(sampleClient).toBeInstanceOf(SampleForecastDataClient);
    expect(sampleClient.mode).toBe('sample');

    const httpEnv = readWf2Env({ VITE_DATA_PROVIDER: 'http' });
    const httpClient: ForecastDataClient = createForecastDataClient(httpEnv);
    expect(httpClient).toBeInstanceOf(HttpForecastDataClient);
    expect(httpClient.mode).toBe('http');

    // Compile-time & runtime interface parity across all ForecastDataClient methods
    const stub = new HttpForecastDataClient({ baseUrl: 'https://example.invalid' }) satisfies ForecastDataClient;
    expect(stub.mode).toBe('http');

    const expectedMsg = /HttpForecastDataClient is scheduled for Iteration 1b/;

    await expect(httpClient.getLatestManifest()).rejects.toThrow(UnsupportedProviderError);
    await expect(httpClient.getLatestManifest()).rejects.toThrow(expectedMsg);
    await expect(httpClient.getTerrainGrid()).rejects.toThrow(UnsupportedProviderError);
    await expect(
      httpClient.getLayerGrid({
        layer: 'pfd',
        day: 0,
        hour: 14,
        stat: 'p50',
        polar: '18m',
      } satisfies LayerGridRequest),
    ).rejects.toThrow(UnsupportedProviderError);
    await expect(
      httpClient.getPointAnalysis({
        lat: CANONICAL_AIRFIELDS[0].lat,
        lng: CANONICAL_AIRFIELDS[0].lng,
        day: 0,
      }),
    ).rejects.toThrow(UnsupportedProviderError);
    expect(httpClient.getDomainPeaks).toBeDefined();
    await expect(
      httpClient.getDomainPeaks!({
        day: 0,
        hour: 14,
        stat: 'p50',
        polar: '18m',
      }),
    ).rejects.toThrow(UnsupportedProviderError);

    // Strictly zero network requests
    expect(fetchSpy).not.toHaveBeenCalled();

    // Ensure every EnsembleStat is valid in type-checked usage
    expect(ALL_STATS).toHaveLength(4);
  });

  it('rejects unknown dataProvider values passed directly to createForecastDataClient', () => {
    const badEnv = {
      dataProvider: 'graphql',
      enableLiveTiles: false,
      enableGmapsBasemap: false,
    } as unknown as Wf2Env;

    expect(() => createForecastDataClient(badEnv)).toThrow(RangeError);
  });
});
