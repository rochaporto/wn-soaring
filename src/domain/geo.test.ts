import { describe, expect, it } from 'vitest';
import {
  CANONICAL_AIRFIELDS,
  DAYLIGHT_HOURS,
  DOMAIN_BOUNDS,
  DOMAIN_TILE_BOUNDS,
  DOMAIN_TILE_Z,
  formatForecastDate,
  getAirfieldById,
  gridCellToLatLng,
  gridUVToLatLng,
  isInsideDomain,
  latLngToGridCell,
  latLngToGridUV,
  latLngToMercator,
  latToTileY,
  lonToTileX,
  mercatorToLatLng,
  modelForDay,
  tileXToLon,
  tileYToLat,
} from './geo';

describe('canonical airfields and EPSG:3857 z=7 domain', () => {
  it('defines the 7 canonical airfields strictly inside domain bounds', () => {
    expect(CANONICAL_AIRFIELDS.map((af) => af.id)).toEqual([
      'LSZS',
      'LSPU',
      'LSZX',
      'LSPA',
      'LSGN',
      'LOWI',
      'EDPA',
    ]);
    for (const af of CANONICAL_AIRFIELDS) {
      expect(isInsideDomain(af.lat, af.lng)).toBe(true);
      expect(getAirfieldById(af.id)).toEqual(af);
    }
    expect(getAirfieldById('UNKNOWN')).toBeUndefined();
  });

  it('computes exact z=7 inclusive tile bounds 65..69 x 43..46 (outer edges 65..70 x 43..47) and round-trips projections', () => {
    expect(DOMAIN_TILE_Z).toBe(7);
    expect(DOMAIN_TILE_BOUNDS).toEqual({ minX: 65, maxX: 69, minY: 43, maxY: 46 });
    expect(lonToTileX(DOMAIN_BOUNDS.west, 7)).toBeCloseTo(65, 10);
    expect(lonToTileX(DOMAIN_BOUNDS.east, 7)).toBeCloseTo(70, 10);
    expect(latToTileY(DOMAIN_BOUNDS.north, 7)).toBeCloseTo(43, 10);
    expect(latToTileY(DOMAIN_BOUNDS.south, 7)).toBeCloseTo(47, 10);

    expect(tileXToLon(lonToTileX(9.88, 7), 7)).toBeCloseTo(9.88, 10);
    expect(tileYToLat(latToTileY(46.53, 7), 7)).toBeCloseTo(46.53, 10);

    const m = latLngToMercator(46.53, 9.88);
    const back = mercatorToLatLng(m.x, m.y);
    expect(back.lat).toBeCloseTo(46.53, 8);
    expect(back.lng).toBeCloseTo(9.88, 8);
  });

  it('includes points inside boundary tiles x=69 and y=46 in domain and grid mapping', () => {
    // Tile x=69 spans 14.0625..16.8750°E; tile y=46 spans 43.0689..45.0890°N
    expect(isInsideDomain(44.0, 15.5)).toBe(true);
    expect(latLngToGridCell(44.0, 15.5, 128, 96)).not.toBeNull();
    expect(isInsideDomain(44.0, 10.0)).toBe(true);
    expect(isInsideDomain(47.0, 15.5)).toBe(true);
    // Just outside tile x=69 (east of edge 70 = 16.875°E) or south of y=46 (south of edge 47 = 43.0689°N)
    expect(isInsideDomain(44.0, 17.0)).toBe(false);
    expect(isInsideDomain(43.0, 10.0)).toBe(false);
  });

  it('checks domain inclusion at boundaries and rejects out-of-domain or NaN coords', () => {
    expect(isInsideDomain(DOMAIN_BOUNDS.south, DOMAIN_BOUNDS.west)).toBe(true);
    expect(isInsideDomain(DOMAIN_BOUNDS.north, DOMAIN_BOUNDS.east)).toBe(true);
    expect(isInsideDomain(DOMAIN_BOUNDS.south - 0.001, DOMAIN_BOUNDS.west)).toBe(false);
    expect(isInsideDomain(DOMAIN_BOUNDS.north + 0.001, DOMAIN_BOUNDS.east)).toBe(false);
    expect(isInsideDomain(47.0, DOMAIN_BOUNDS.west - 0.001)).toBe(false);
    expect(isInsideDomain(47.0, DOMAIN_BOUNDS.east + 0.001)).toBe(false);
    expect(isInsideDomain(Number.NaN, 9.88)).toBe(false);
    expect(isInsideDomain(46.53, Number.POSITIVE_INFINITY)).toBe(false);
  });

  it('round-trips UV and grid cells cleanly and returns null outside domain', () => {
    const uv = latLngToGridUV(46.53, 9.88);
    expect(uv.u).toBeGreaterThan(0);
    expect(uv.u).toBeLessThan(1);
    expect(uv.v).toBeGreaterThan(0);
    expect(uv.v).toBeLessThan(1);
    const back = gridUVToLatLng(uv.u, uv.v);
    expect(back.lat).toBeCloseTo(46.53, 8);
    expect(back.lng).toBeCloseTo(9.88, 8);

    const cell = latLngToGridCell(46.53, 9.88, 128, 96);
    expect(cell).not.toBeNull();
    if (cell) {
      const center = gridCellToLatLng(cell.col, cell.row, 128, 96);
      const cellAgain = latLngToGridCell(center.lat, center.lng, 128, 96);
      expect(cellAgain).toEqual(cell);
    }

    expect(latLngToGridCell(40.0, 9.88, 128, 96)).toBeNull();
    expect(() => latLngToGridCell(46.53, 9.88, 0, 96)).toThrow(RangeError);
    expect(() => gridCellToLatLng(128, 0, 128, 96)).toThrow(RangeError);
    expect(() => gridCellToLatLng(-1, 0, 128, 96)).toThrow(RangeError);
  });
});

describe('formatForecastDate, modelForDay, and DAYLIGHT_HOURS', () => {
  it('formats DD MON YYYY across month and year rollovers in UTC', () => {
    expect(formatForecastDate('2026-12-30T03:00:00Z', 0)).toBe('30 DEC 2026');
    expect(formatForecastDate('2026-12-30T03:00:00Z', 1)).toBe('31 DEC 2026');
    expect(formatForecastDate('2026-12-30T03:00:00Z', 2)).toBe('01 JAN 2027');
    expect(formatForecastDate('2028-02-28T00:00:00Z', 1)).toBe('29 FEB 2028');
    expect(() => formatForecastDate('bad-date', 0)).toThrow(RangeError);
    expect(() => formatForecastDate('2026-12-30T03:00:00Z', 1.5)).toThrow(RangeError);
  });

  it('maps day 0 to icon-ch1 and days 1..4 to icon-ch2', () => {
    expect(modelForDay(0)).toBe('icon-ch1');
    expect(modelForDay(1)).toBe('icon-ch2');
    expect(modelForDay(2)).toBe('icon-ch2');
    expect(modelForDay(3)).toBe('icon-ch2');
    expect(modelForDay(4)).toBe('icon-ch2');
    expect(() => modelForDay(-1)).toThrow(RangeError);
    expect(() => modelForDay(5)).toThrow(RangeError);
    expect(() => modelForDay(1.5)).toThrow(RangeError);
  });

  it('exports daylight hours 8..19', () => {
    expect(DAYLIGHT_HOURS).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  });
});
