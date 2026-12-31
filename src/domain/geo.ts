import type { Airfield, GeoBounds, ModelId } from '../contracts/forecast';

const EARTH_RADIUS_M = 6378137;
const MAX_MERCATOR_LAT = 85.05112877980659;
const MONTHS_UP = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;

export const DOMAIN_TILE_Z = 7;
export const DOMAIN_TILE_BOUNDS = { minX: 65, maxX: 69, minY: 43, maxY: 46 } as const;
export const DOMAIN_CENTER = { lat: 47.35, lng: 9.65 } as const;
export const DAYLIGHT_HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19] as const;

export const CANONICAL_AIRFIELDS: readonly Airfield[] = [
  { id: 'LSZS', name: 'Samedan (LSZS)', region: 'Engadin Alps', lat: 46.53, lng: 9.88, elev_m: 1707 },
  { id: 'LSPU', name: 'Muenster (LSPU)', region: 'Upper Valais', lat: 46.48, lng: 8.26, elev_m: 1341 },
  { id: 'LSZX', name: 'Schaenis (LSZX)', region: 'Linth Valley', lat: 47.17, lng: 9.04, elev_m: 415 },
  { id: 'LSPA', name: 'Amlikon (LSPA)', region: 'Thurgau Flatlands', lat: 47.57, lng: 9.05, elev_m: 417 },
  { id: 'LSGN', name: 'St. Aubin (LSGN)', region: 'Jura Ridge', lat: 46.89, lng: 6.78, elev_m: 435 },
  { id: 'LOWI', name: 'Innsbruck (LOWI)', region: 'Inn Valley', lat: 47.26, lng: 11.34, elev_m: 579 },
  { id: 'EDPA', name: 'Aalen (EDPA)', region: 'Swabian Jura', lat: 48.78, lng: 10.26, elev_m: 584 },
];

export function getAirfieldById(id: string): Airfield | undefined {
  return CANONICAL_AIRFIELDS.find((af) => af.id === id);
}

export function lonToTileX(lng: number, z = DOMAIN_TILE_Z): number {
  return ((lng + 180) / 360) * 2 ** z;
}

export function latToTileY(lat: number, z = DOMAIN_TILE_Z): number {
  const rad = (Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** z;
}

export function tileXToLon(x: number, z = DOMAIN_TILE_Z): number {
  return (x / 2 ** z) * 360 - 180;
}

export function tileYToLat(y: number, z = DOMAIN_TILE_Z): number {
  return (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - (2 * Math.PI * y) / 2 ** z));
}

export const DOMAIN_BOUNDS: GeoBounds = {
  west: tileXToLon(DOMAIN_TILE_BOUNDS.minX, DOMAIN_TILE_Z),
  east: tileXToLon(DOMAIN_TILE_BOUNDS.maxX + 1, DOMAIN_TILE_Z),
  north: tileYToLat(DOMAIN_TILE_BOUNDS.minY, DOMAIN_TILE_Z),
  south: tileYToLat(DOMAIN_TILE_BOUNDS.maxY + 1, DOMAIN_TILE_Z),
};

export function latLngToMercator(lat: number, lng: number): { x: number; y: number } {
  const rad = (Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat)) * Math.PI) / 180;
  return {
    x: (lng * Math.PI * EARTH_RADIUS_M) / 180,
    y: EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + rad / 2)),
  };
}

export function mercatorToLatLng(x: number, y: number): { lat: number; lng: number } {
  return {
    lat: (2 * Math.atan(Math.exp(y / EARTH_RADIUS_M)) - Math.PI / 2) * (180 / Math.PI),
    lng: (x / EARTH_RADIUS_M) * (180 / Math.PI),
  };
}

export function isInsideDomain(lat: number, lng: number, bounds: GeoBounds = DOMAIN_BOUNDS): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= bounds.south &&
    lat <= bounds.north &&
    lng >= bounds.west &&
    lng <= bounds.east
  );
}

export function latLngToGridUV(lat: number, lng: number, bounds: GeoBounds = DOMAIN_BOUNDS): { u: number; v: number } {
  const minX = lonToTileX(bounds.west, DOMAIN_TILE_Z);
  const maxX = lonToTileX(bounds.east, DOMAIN_TILE_Z);
  const minY = latToTileY(bounds.north, DOMAIN_TILE_Z);
  const maxY = latToTileY(bounds.south, DOMAIN_TILE_Z);
  return {
    u: (lonToTileX(lng, DOMAIN_TILE_Z) - minX) / (maxX - minX),
    v: (latToTileY(lat, DOMAIN_TILE_Z) - minY) / (maxY - minY),
  };
}

export function gridUVToLatLng(u: number, v: number, bounds: GeoBounds = DOMAIN_BOUNDS): { lat: number; lng: number } {
  const minX = lonToTileX(bounds.west, DOMAIN_TILE_Z);
  const maxX = lonToTileX(bounds.east, DOMAIN_TILE_Z);
  const minY = latToTileY(bounds.north, DOMAIN_TILE_Z);
  const maxY = latToTileY(bounds.south, DOMAIN_TILE_Z);
  return {
    lat: tileYToLat(minY + v * (maxY - minY), DOMAIN_TILE_Z),
    lng: tileXToLon(minX + u * (maxX - minX), DOMAIN_TILE_Z),
  };
}

export function latLngToGridCell(
  lat: number,
  lng: number,
  width: number,
  height: number,
  bounds: GeoBounds = DOMAIN_BOUNDS,
): { col: number; row: number; index: number } | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`Invalid grid dimensions: ${String(width)}x${String(height)}`);
  }
  if (!isInsideDomain(lat, lng, bounds)) return null;
  const { u, v } = latLngToGridUV(lat, lng, bounds);
  const col = Math.min(width - 1, Math.max(0, Math.floor(u * width)));
  const row = Math.min(height - 1, Math.max(0, Math.floor(v * height)));
  return { col, row, index: row * width + col };
}

export function gridCellToLatLng(
  col: number,
  row: number,
  width: number,
  height: number,
  bounds: GeoBounds = DOMAIN_BOUNDS,
): { lat: number; lng: number } {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`Invalid grid dimensions: ${String(width)}x${String(height)}`);
  }
  if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || col >= width || row < 0 || row >= height) {
    throw new RangeError(`Grid cell out of bounds: (${String(col)}, ${String(row)}) for ${width}x${height}`);
  }
  return gridUVToLatLng((col + 0.5) / width, (row + 0.5) / height, bounds);
}

export function formatForecastDate(initIso: string, dayOffset: number): string {
  if (!Number.isInteger(dayOffset)) throw new RangeError(`Invalid dayOffset: ${String(dayOffset)}`);
  const parsedMs = Date.parse(initIso);
  if (Number.isNaN(parsedMs)) throw new RangeError(`Invalid initIso timestamp: "${initIso}"`);
  const base = new Date(parsedMs);
  const target = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + dayOffset));
  return `${String(target.getUTCDate()).padStart(2, '0')} ${MONTHS_UP[target.getUTCMonth()]} ${target.getUTCFullYear()}`;
}

export function modelForDay(dayOffset: number): ModelId {
  if (!Number.isInteger(dayOffset) || dayOffset < 0 || dayOffset > 4) {
    throw new RangeError(`Invalid dayOffset: expected integer 0..4, got ${String(dayOffset)}`);
  }
  return dayOffset === 0 ? 'icon-ch1' : 'icon-ch2';
}
