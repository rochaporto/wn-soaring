import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnsembleStat, GliderPolar, LayerGridRequest, SoaringLayer } from '../../contracts/forecast';
import {
  CANONICAL_AIRFIELDS,
  DAYLIGHT_HOURS,
  DOMAIN_BOUNDS,
  gridCellToLatLng,
  latLngToGridCell,
} from '../../domain/geo';
import {
  computeAglM,
  decodeLayerValue,
  isBelowCutoff,
  isByteBelowCutoff,
  isHighPfdSpread,
  SOARING_LAYERS,
} from '../../domain/layers';
import {
  generateLayerGrid,
  getStaticTerrainGrid,
  GRID_HEIGHT,
  GRID_WIDTH,
  samplePointMetrics,
} from './index';

const POLARS: readonly GliderPolar[] = ['club', '15m', '18m', 'open'];
const STATS: readonly EnsembleStat[] = ['p10', 'p50', 'p90', 'spread'];

function uint8Equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getStaticTerrainGrid', () => {
  it('returns cached deterministic Alpine terrain matching z=7 domain bounds', () => {
    const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must never be called');
    });

    const first = getStaticTerrainGrid();
    const second = getStaticTerrainGrid();

    expect(first).toBe(second);
    expect(first.width).toBe(GRID_WIDTH);
    expect(first.height).toBe(GRID_HEIGHT);
    expect(first.bounds).toEqual(DOMAIN_BOUNDS);
    expect(first.hsurf_m).toBeInstanceOf(Uint16Array);
    expect(first.hsurf_m.length).toBe(GRID_WIDTH * GRID_HEIGHT);
    expect(randomSpy).not.toHaveBeenCalled();
  });

  it('models realistic elevation contrast between Alpine ridges, Mittelgebirge, and lakes/basins', () => {
    const terrain = getStaticTerrainGrid();
    const elevAt = (lat: number, lng: number): number => {
      const cell = latLngToGridCell(lat, lng, terrain.width, terrain.height, terrain.bounds);
      expect(cell).not.toBeNull();
      return terrain.hsurf_m[cell!.index];
    };

    const engadin = elevAt(46.53, 9.88);
    const valais = elevAt(46.48, 8.26);
    const karwendel = elevAt(47.35, 11.4);
    const dolomites = elevAt(46.5, 11.8);
    const blackForest = elevAt(48.15, 8.15);
    const swabianAlb = elevAt(48.55, 9.6);
    const jura = elevAt(47.0, 6.85);
    const vosges = elevAt(48.1, 7.1);

    const lakeGeneva = elevAt(46.43, 6.52);
    const lakeConstance = elevAt(47.62, 9.42);
    const rhineGraben = elevAt(48.4, 7.85);
    const poValley = elevAt(45.15, 10.2);

    expect(engadin).toBeGreaterThan(1400);
    expect(valais).toBeGreaterThan(1300);
    expect(karwendel).toBeGreaterThan(1100);
    expect(dolomites).toBeGreaterThan(1200);

    expect(blackForest).toBeGreaterThan(rhineGraben + 180);
    expect(swabianAlb).toBeGreaterThan(rhineGraben + 150);
    expect(jura).toBeGreaterThan(lakeGeneva + 150);
    expect(vosges).toBeGreaterThan(rhineGraben + 120);

    expect(lakeGeneva).toBeLessThan(600);
    expect(lakeConstance).toBeLessThan(600);
    expect(poValley).toBeLessThan(350);
  });
});

describe('generateLayerGrid determinism, isolation, and OD-1 cadence', () => {
  it('produces byte-identical Uint8Array payloads across repeated calls with zero Math.random usage', () => {
    const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must never be called');
    });

    const requests: LayerGridRequest[] = [
      { layer: 'pfd', day: 0, hour: 14, stat: 'p50', polar: '18m' },
      { layer: 'wstar', day: 0, hour: 14, stat: 'p50', polar: '18m' },
      { layer: 'hcrit', day: 2, hour: 13, stat: 'p90', polar: '15m' },
      { layer: 'xc', day: 3, hour: 15, stat: 'spread', polar: 'open' },
      { layer: 'pfd', day: 4, hour: 12, stat: 'p10', polar: 'club' },
    ];

    for (const req of requests) {
      const a = generateLayerGrid(req);
      const b = generateLayerGrid(req);
      expect(a.values).toBeInstanceOf(Uint8Array);
      expect(a.values.length).toBe(GRID_WIDTH * GRID_HEIGHT);
      expect(uint8Equal(a.values, b.values)).toBe(true);
      expect(a.maxValue).toBe(b.maxValue);
      expect(a.bounds).toEqual(DOMAIN_BOUNDS);
    }

    // Mutating returned values must not poison internal cache
    const first = generateLayerGrid(requests[0]);
    const originalByte = first.values[100];
    first.values[100] = originalByte === 255 ? 0 : 255;
    const fresh = generateLayerGrid(requests[0]);
    expect(fresh.values[100]).toBe(originalByte);

    expect(randomSpy).not.toHaveBeenCalled();
  });

  it('assigns icon-ch1 to day 0 and icon-ch2 to days 1..4, and keeps daily PFD invariant across hours', () => {
    expect(generateLayerGrid({ layer: 'pfd', day: 0, hour: 14, stat: 'p50', polar: '18m' }).model).toBe('icon-ch1');
    for (const day of [1, 2, 3, 4]) {
      expect(generateLayerGrid({ layer: 'pfd', day, hour: 14, stat: 'p50', polar: '18m' }).model).toBe('icon-ch2');
    }

    const pfdMorning = generateLayerGrid({ layer: 'pfd', day: 1, hour: 9, stat: 'p50', polar: '18m' });
    const pfdMidday = generateLayerGrid({ layer: 'pfd', day: 1, hour: 14, stat: 'p50', polar: '18m' });
    expect(uint8Equal(pfdMorning.values, pfdMidday.values)).toBe(true);

    const wstarMorning = generateLayerGrid({ layer: 'wstar', day: 0, hour: 8, stat: 'p50', polar: '18m' });
    const wstarMidday = generateLayerGrid({ layer: 'wstar', day: 0, hour: 14, stat: 'p50', polar: '18m' });
    const wstarEvening = generateLayerGrid({ layer: 'wstar', day: 0, hour: 19, stat: 'p50', polar: '18m' });
    expect(wstarMidday.maxValue).toBeGreaterThan(wstarMorning.maxValue + 1.0);
    expect(wstarMidday.maxValue).toBeGreaterThan(wstarEvening.maxValue + 1.0);
  });
});

describe('OD-2 ensemble percentile ordering, spread identity, and polar differentiation', () => {
  it.each<[SoaringLayer, number]>([
    ['pfd', 0],
    ['pfd', 2],
    ['xc', 0],
    ['xc', 2],
    ['wstar', 1],
    ['hcrit', 3],
  ])('enforces p10 <= p50 <= p90 and spread == p90 - p10 across all cells for %s day +%i', (layer, day) => {
    const p10 = generateLayerGrid({ layer, day, hour: 14, stat: 'p10', polar: '18m' });
    const p50 = generateLayerGrid({ layer, day, hour: 14, stat: 'p50', polar: '18m' });
    const p90 = generateLayerGrid({ layer, day, hour: 14, stat: 'p90', polar: '18m' });
    const spread = generateLayerGrid({ layer, day, hour: 14, stat: 'spread', polar: '18m' });

    let violations = 0;
    for (let i = 0; i < p50.values.length; i++) {
      if (
        p10.values[i] > p50.values[i] ||
        p50.values[i] > p90.values[i] ||
        spread.values[i] !== p90.values[i] - p10.values[i]
      ) {
        violations++;
      }
    }
    expect(violations).toBe(0);
  });

  it('orders PFD and XC monotonically across club < 15m < 18m < open with genuine nonlinear ensemble spread', () => {
    const pfdByPolar = Object.fromEntries(
      POLARS.map((polar) => [polar, generateLayerGrid({ layer: 'pfd', day: 0, hour: 14, stat: 'p50', polar })]),
    ) as Record<GliderPolar, ReturnType<typeof generateLayerGrid>>;

    const xcByPolar = Object.fromEntries(
      POLARS.map((polar) => [polar, generateLayerGrid({ layer: 'xc', day: 0, hour: 14, stat: 'p50', polar })]),
    ) as Record<GliderPolar, ReturnType<typeof generateLayerGrid>>;

    let polarViolations = 0;
    for (let i = 0; i < pfdByPolar.club.values.length; i++) {
      if (
        pfdByPolar.club.values[i] > pfdByPolar['15m'].values[i] ||
        pfdByPolar['15m'].values[i] > pfdByPolar['18m'].values[i] ||
        pfdByPolar['18m'].values[i] > pfdByPolar.open.values[i] ||
        xcByPolar.club.values[i] > xcByPolar['15m'].values[i] ||
        xcByPolar['15m'].values[i] > xcByPolar['18m'].values[i] ||
        xcByPolar['18m'].values[i] > xcByPolar.open.values[i]
      ) {
        polarViolations++;
      }
    }
    expect(polarViolations).toBe(0);

    // Strict ordering at Engadin (LSZS)
    const lszs = latLngToGridCell(46.53, 9.88, GRID_WIDTH, GRID_HEIGHT, DOMAIN_BOUNDS)!;
    expect(pfdByPolar.club.values[lszs.index]).toBeLessThan(pfdByPolar['15m'].values[lszs.index]);
    expect(pfdByPolar['15m'].values[lszs.index]).toBeLessThan(pfdByPolar['18m'].values[lszs.index]);
    expect(pfdByPolar['18m'].values[lszs.index]).toBeLessThan(pfdByPolar.open.values[lszs.index]);

    expect(xcByPolar.club.values[lszs.index]).toBeLessThan(xcByPolar['15m'].values[lszs.index]);
    expect(xcByPolar['15m'].values[lszs.index]).toBeLessThan(xcByPolar['18m'].values[lszs.index]);
    expect(xcByPolar['18m'].values[lszs.index]).toBeLessThan(xcByPolar.open.values[lszs.index]);

    // Verify genuine nonlinear per-member evaluation (ratio p10/p50 varies spatially, not a fixed scalar)
    const p10Pfd = generateLayerGrid({ layer: 'pfd', day: 2, hour: 14, stat: 'p10', polar: '18m' });
    const p50Pfd = generateLayerGrid({ layer: 'pfd', day: 2, hour: 14, stat: 'p50', polar: '18m' });
    let minRatio = Number.POSITIVE_INFINITY;
    let maxRatio = 0;
    for (let i = 0; i < p50Pfd.values.length; i++) {
      if (p50Pfd.values[i] >= 30) {
        const r = p10Pfd.values[i] / p50Pfd.values[i];
        if (r < minRatio) minRatio = r;
        if (r > maxRatio) maxRatio = r;
      }
    }
    expect(maxRatio - minRatio).toBeGreaterThan(0.15);
  });

  it('produces high-spread regions (> 150 km PFD) on multi-day forecasts (+1..+4) with tighter day 0 confidence', () => {
    const day0Spread = generateLayerGrid({ layer: 'pfd', day: 0, hour: 14, stat: 'spread', polar: '18m' });
    for (const day of [1, 2, 3, 4]) {
      const spreadGrid = generateLayerGrid({ layer: 'pfd', day, hour: 14, stat: 'spread', polar: '18m' });
      let highSpreadCells = 0;
      for (let i = 0; i < spreadGrid.values.length; i++) {
        if (isHighPfdSpread(decodeLayerValue('pfd', spreadGrid.values[i], 'spread'))) {
          highSpreadCells++;
        }
      }
      expect(spreadGrid.maxValue).toBeGreaterThan(150);
      expect(spreadGrid.maxValue).toBeGreaterThan(day0Spread.maxValue);
      expect(highSpreadCells).toBeGreaterThan(50);
    }
  });
});

describe('OD-4 lake suppression vs. Alpine ridges and empty scenario', () => {
  it('suppresses thermals below < 0.5 m/s over Lake Geneva and Lake Constance while keeping Engadin/Valais soarable', () => {
    const lakePoints = [
      { name: 'Lake Geneva', lat: 46.43, lng: 6.52 },
      { name: 'Lake Constance', lat: 47.62, lng: 9.42 },
      { name: 'Lake Neuchatel', lat: 46.9, lng: 6.86 },
      { name: 'Lake Zurich', lat: 47.25, lng: 8.68 },
      { name: 'Lake Maggiore', lat: 45.95, lng: 8.66 },
      { name: 'Lake Como', lat: 46.0, lng: 9.32 },
      { name: 'Lake Garda', lat: 45.65, lng: 10.72 },
    ];
    const ridgePoints = [
      { name: 'Engadin (LSZS)', lat: 46.53, lng: 9.88 },
      { name: 'Valais (LSPU)', lat: 46.48, lng: 8.26 },
      { name: 'Karwendel', lat: 47.35, lng: 11.4 },
      { name: 'Dolomites', lat: 46.5, lng: 11.8 },
    ];

    const middayIdx = DAYLIGHT_HOURS.indexOf(14);
    for (const lake of lakePoints) {
      const s = samplePointMetrics(lake.lat, lake.lng, 0);
      expect(s.inside_domain).toBe(true);
      expect(isBelowCutoff('wstar', s.wstar[middayIdx])).toBe(true);
      expect(s.wstar[middayIdx]).toBeLessThan(0.5);
    }

    for (const ridge of ridgePoints) {
      const s = samplePointMetrics(ridge.lat, ridge.lng, 0);
      expect(s.inside_domain).toBe(true);
      expect(s.hsurf_m).toBeGreaterThan(1000);
      expect(s.wstar[middayIdx]).toBeGreaterThanOrEqual(1.2);
      expect(s.hcrit_agl[middayIdx]).toBeGreaterThanOrEqual(800);
      expect(s.hcrit_msl[middayIdx]).toBe(s.hsurf_m + s.hcrit_agl[middayIdx]);
    }
  });

  it('produces all cells below soarable cutoffs when empty: true or scenario: "empty"', () => {
    const terrain = getStaticTerrainGrid();

    for (const layer of SOARING_LAYERS) {
      for (const stat of STATS) {
        const byOpt = generateLayerGrid(
          { layer, day: 0, hour: 14, stat, polar: '18m' },
          { empty: true },
        );
        const byScenario = generateLayerGrid({
          layer,
          day: 0,
          hour: 14,
          stat,
          polar: '18m',
          scenario: 'empty',
        });

        expect(uint8Equal(byOpt.values, byScenario.values)).toBe(true);

        let aboveCutoff = 0;
        for (let i = 0; i < byOpt.values.length; i++) {
          if (!isByteBelowCutoff(layer, byOpt.values[i], { stat, hsurfM: terrain.hsurf_m[i] })) {
            aboveCutoff++;
          }
        }
        expect(aboveCutoff).toBe(0);
      }

      // Preserve quantile invariants even in empty mode
      const p10 = generateLayerGrid({ layer, day: 0, hour: 14, stat: 'p10', polar: '18m' }, { empty: true });
      const p50 = generateLayerGrid({ layer, day: 0, hour: 14, stat: 'p50', polar: '18m' }, { empty: true });
      const p90 = generateLayerGrid({ layer, day: 0, hour: 14, stat: 'p90', polar: '18m' }, { empty: true });
      const sp = generateLayerGrid({ layer, day: 0, hour: 14, stat: 'spread', polar: '18m' }, { empty: true });
      let emptyViolations = 0;
      for (let i = 0; i < p50.values.length; i++) {
        if (
          p10.values[i] > p50.values[i] ||
          p50.values[i] > p90.values[i] ||
          sp.values[i] !== p90.values[i] - p10.values[i]
        ) {
          emptyViolations++;
        }
      }
      expect(emptyViolations).toBe(0);
    }

    const emptySample = samplePointMetrics(46.53, 9.88, 0, { empty: true });
    expect(emptySample.inside_domain).toBe(true);
    for (let h = 0; h < DAYLIGHT_HOURS.length; h++) {
      expect(emptySample.wstar[h]).toBeLessThan(0.5);
      expect(emptySample.hcrit_agl[h]).toBeLessThan(300);
      for (const polar of POLARS) {
        expect(emptySample.xc_by_polar[polar][h]).toBeLessThan(40);
      }
    }
    for (const polar of POLARS) {
      expect(emptySample.pfd_by_polar[polar].p90).toBeLessThan(80);
    }
  });
});

describe('samplePointMetrics zero-drift parity and boundary validation', () => {
  it.each([0, 2])(
    'shares exact quantized values with generateLayerGrid across airfields and boundary tiles on day +%i',
    (day) => {
      const terrain = getStaticTerrainGrid();
      const testPoints = [
        ...CANONICAL_AIRFIELDS.map((af) => ({ lat: af.lat, lng: af.lng })),
        { lat: 46.43, lng: 6.52 },
        { lat: 47.62, lng: 9.42 },
        { lat: 44.0, lng: 15.5 }, // boundary tiles x=69, y=46
      ];

      const pfdGrids = Object.fromEntries(
        POLARS.map((polar) => [
          polar,
          {
            p10: generateLayerGrid({ layer: 'pfd', day, hour: 14, stat: 'p10', polar }),
            p50: generateLayerGrid({ layer: 'pfd', day, hour: 14, stat: 'p50', polar }),
            p90: generateLayerGrid({ layer: 'pfd', day, hour: 14, stat: 'p90', polar }),
          },
        ]),
      ) as Record<GliderPolar, Record<'p10' | 'p50' | 'p90', ReturnType<typeof generateLayerGrid>>>;

      const wstarP50ByHr = DAYLIGHT_HOURS.map((hour) =>
        generateLayerGrid({ layer: 'wstar', day, hour, stat: 'p50', polar: '18m' }),
      );
      const wstarP10ByHr = DAYLIGHT_HOURS.map((hour) =>
        generateLayerGrid({ layer: 'wstar', day, hour, stat: 'p10', polar: '18m' }),
      );
      const wstarP90ByHr = DAYLIGHT_HOURS.map((hour) =>
        generateLayerGrid({ layer: 'wstar', day, hour, stat: 'p90', polar: '18m' }),
      );
      const hcritP50ByHr = DAYLIGHT_HOURS.map((hour) =>
        generateLayerGrid({ layer: 'hcrit', day, hour, stat: 'p50', polar: '18m' }),
      );
      const xc18mByHr = DAYLIGHT_HOURS.map((hour) =>
        generateLayerGrid({ layer: 'xc', day, hour, stat: 'p50', polar: '18m' }),
      );
      const xcClubByHr = DAYLIGHT_HOURS.map((hour) =>
        generateLayerGrid({ layer: 'xc', day, hour, stat: 'p50', polar: 'club' }),
      );

      for (const hcritGrid of hcritP50ByHr) {
        expect(hcritGrid.hsurf_m).toBe(terrain.hsurf_m);
      }

      for (const pt of testPoints) {
        const expectedCell = latLngToGridCell(pt.lat, pt.lng, GRID_WIDTH, GRID_HEIGHT, DOMAIN_BOUNDS)!;
        const snapped = gridCellToLatLng(expectedCell.col, expectedCell.row, GRID_WIDTH, GRID_HEIGHT, DOMAIN_BOUNDS);
        const sample = samplePointMetrics(pt.lat, pt.lng, day);

        expect(sample.inside_domain).toBe(true);
        expect(sample.cell).toEqual(expectedCell);
        expect(sample.lat).toBe(snapped.lat);
        expect(sample.lng).toBe(snapped.lng);
        expect(sample.hsurf_m).toBe(terrain.hsurf_m[expectedCell.index]);
        expect(sample.hours).toEqual(DAYLIGHT_HOURS);

        for (const polar of POLARS) {
          expect(sample.pfd_by_polar[polar].p10).toBe(
            decodeLayerValue('pfd', pfdGrids[polar].p10.values[expectedCell.index], 'p10'),
          );
          expect(sample.pfd_by_polar[polar].p50).toBe(
            decodeLayerValue('pfd', pfdGrids[polar].p50.values[expectedCell.index], 'p50'),
          );
          expect(sample.pfd_by_polar[polar].p90).toBe(
            decodeLayerValue('pfd', pfdGrids[polar].p90.values[expectedCell.index], 'p90'),
          );
        }

        for (let h = 0; h < DAYLIGHT_HOURS.length; h++) {
          expect(sample.wstar[h]).toBe(
            decodeLayerValue('wstar', wstarP50ByHr[h].values[expectedCell.index], 'p50'),
          );
          expect(sample.wstar_p10[h]).toBe(
            decodeLayerValue('wstar', wstarP10ByHr[h].values[expectedCell.index], 'p10'),
          );
          expect(sample.wstar_p90[h]).toBe(
            decodeLayerValue('wstar', wstarP90ByHr[h].values[expectedCell.index], 'p90'),
          );
          expect(sample.hcrit_msl[h]).toBe(
            decodeLayerValue('hcrit', hcritP50ByHr[h].values[expectedCell.index], 'p50'),
          );
          expect(sample.hcrit_agl[h]).toBe(computeAglM(sample.hcrit_msl[h], sample.hsurf_m));
          expect(sample.xc_by_polar['18m'][h]).toBe(
            decodeLayerValue('xc', xc18mByHr[h].values[expectedCell.index], 'p50'),
          );
          expect(sample.xc_by_polar.club[h]).toBe(
            decodeLayerValue('xc', xcClubByHr[h].values[expectedCell.index], 'p50'),
          );
          expect(sample.bl_wind_ms[h]).toBeGreaterThanOrEqual(1.5);
          expect(sample.bl_wind_ms[h]).toBeLessThanOrEqual(22);
          expect(sample.lcl_agl_m[h]).toBeGreaterThanOrEqual(375);
          expect(sample.lcl_agl_m[h]).toBeLessThanOrEqual(2750);
        }
      }
    },
  );

  it('supports stale option deterministically with zero drift', () => {
    const gridA = generateLayerGrid(
      { layer: 'pfd', day: 1, hour: 14, stat: 'p50', polar: '18m' },
      { stale: true },
    );
    const gridB = generateLayerGrid(
      { layer: 'pfd', day: 1, hour: 14, stat: 'p50', polar: '18m' },
      { stale: true },
    );
    expect(uint8Equal(gridA.values, gridB.values)).toBe(true);

    const sample = samplePointMetrics(46.53, 9.88, 1, { stale: true });
    expect(sample.pfd_by_polar['18m'].p50).toBe(
      decodeLayerValue('pfd', gridA.values[sample.cell!.index], 'p50'),
    );
  });

  it('handles out-of-domain finite coords cleanly and rejects invalid inputs with RangeError', () => {
    const outside = samplePointMetrics(40.0, 9.88, 0);
    expect(outside.inside_domain).toBe(false);
    expect(outside.cell).toBeNull();
    expect(outside.hsurf_m).toBe(0);
    expect(outside.wstar).toHaveLength(DAYLIGHT_HOURS.length);
    expect(outside.wstar.every((v) => v === 0)).toBe(true);
    expect(outside.pfd_by_polar['18m']).toEqual({ p10: 0, p50: 0, p90: 0 });

    expect(() => samplePointMetrics(Number.NaN, 9.88, 0)).toThrow(RangeError);
    expect(() => samplePointMetrics(46.53, Number.POSITIVE_INFINITY, 0)).toThrow(RangeError);
    expect(() => samplePointMetrics(46.53, 9.88, -1)).toThrow(RangeError);
    expect(() => samplePointMetrics(46.53, 9.88, 5)).toThrow(RangeError);

    expect(() =>
      generateLayerGrid({ layer: 'pfd', day: -1, hour: 14, stat: 'p50', polar: '18m' }),
    ).toThrow(RangeError);
    expect(() =>
      generateLayerGrid({ layer: 'pfd', day: 5, hour: 14, stat: 'p50', polar: '18m' }),
    ).toThrow(RangeError);
    expect(() =>
      generateLayerGrid({ layer: 'wstar', day: 0, hour: 7, stat: 'p50', polar: '18m' }),
    ).toThrow(RangeError);
    expect(() =>
      generateLayerGrid({ layer: 'wstar', day: 0, hour: 20, stat: 'p50', polar: '18m' }),
    ).toThrow(RangeError);
    expect(() =>
      generateLayerGrid({ layer: 'wstar', day: 0, hour: 12.5, stat: 'p50', polar: '18m' }),
    ).toThrow(RangeError);
    expect(() =>
      generateLayerGrid({
        layer: 'bogus' as SoaringLayer,
        day: 0,
        hour: 14,
        stat: 'p50',
        polar: '18m',
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateLayerGrid({
        layer: 'pfd',
        day: 0,
        hour: 14,
        stat: 'mean' as EnsembleStat,
        polar: '18m',
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateLayerGrid({
        layer: 'pfd',
        day: 0,
        hour: 14,
        stat: 'p50',
        polar: 'jet' as GliderPolar,
      }),
    ).toThrow(RangeError);
  });
});
