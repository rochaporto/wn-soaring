import type { GeoBounds } from '../../contracts/forecast';
import {
  clamp,
  fbm,
  lakeCutoutEllipse,
  lakeCutoutSegment,
  ridgeSegment,
  valNoise,
} from '../../data/grids/noise';
import { DOMAIN_BOUNDS, DOMAIN_TILE_BOUNDS, DOMAIN_TILE_Z } from '../../domain/geo';

export interface ReliefTileExtent {
  readonly z: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly cols: number;
  readonly rows: number;
}

export interface AlpineRangeSpec {
  readonly id: string;
  readonly name: string;
  readonly category: 'alpine' | 'mittelgebirge';
  readonly lat1: number;
  readonly lng1: number;
  readonly lat2: number;
  readonly lng2: number;
  readonly halfWidth: number;
}

export interface EllipticalLakeSpec {
  readonly kind: 'ellipse';
  readonly id: string;
  readonly name: string;
  readonly group: 'swiss' | 'italian';
  readonly centerLat: number;
  readonly centerLng: number;
  readonly radiusLat: number;
  readonly radiusLng: number;
}

export interface SegmentLakeSpec {
  readonly kind: 'segment';
  readonly id: string;
  readonly name: string;
  readonly group: 'swiss' | 'italian';
  readonly lat1: number;
  readonly lng1: number;
  readonly lat2: number;
  readonly lng2: number;
  readonly halfWidth: number;
}

export type AlpineLakeSpec = EllipticalLakeSpec | SegmentLakeSpec;

export interface ValleySpec {
  readonly id: string;
  readonly name: string;
  readonly lat1: number;
  readonly lng1: number;
  readonly lat2: number;
  readonly lng2: number;
  readonly halfWidth: number;
}

export interface BorderPolyline {
  readonly id: string;
  readonly name: string;
  readonly points: readonly (readonly [lat: number, lng: number])[];
}

export interface CityLabel {
  readonly name: string;
  readonly lat: number;
  readonly lng: number;
}

export interface AlpineSurfaceSample {
  readonly elevationM: number;
  readonly alpineRelief: number;
  readonly mittelgebirge: number;
  readonly lakeMask: number;
  readonly valleyMask: number;
}

/** Exact EPSG:3857 z=7 tile extent (inclusive 65..69 x 43..46 -> 5x4 tiles, outer edges 65..70 x 43..47). */
export const RELIEF_TILE_EXTENT: ReliefTileExtent = Object.freeze({
  z: DOMAIN_TILE_Z,
  minX: DOMAIN_TILE_BOUNDS.minX,
  maxX: DOMAIN_TILE_BOUNDS.maxX,
  minY: DOMAIN_TILE_BOUNDS.minY,
  maxY: DOMAIN_TILE_BOUNDS.maxY,
  cols: DOMAIN_TILE_BOUNDS.maxX - DOMAIN_TILE_BOUNDS.minX + 1,
  rows: DOMAIN_TILE_BOUNDS.maxY - DOMAIN_TILE_BOUNDS.minY + 1,
});

/** Canonical WGS84 geographic bounds of the bundled offline Alpine relief asset. */
export const RELIEF_DOMAIN_BOUNDS: GeoBounds = DOMAIN_BOUNDS;

/** MeteoSwiss ICON-CH operational forecast domain outline (-0.82..17.71E, 42.03..50.50N). */
export const ICON_CH_OUTLINE_BOUNDS: GeoBounds = Object.freeze({
  west: -0.82,
  east: 17.71,
  south: 42.03,
  north: 50.5,
});

/**
 * Major Alpine and Mittelgebirge mountain ranges anchored to canonical WGS84 coordinates,
 * aligned identically with the forecast terrain grid so <300 m AGL cutouts match the relief.
 */
export const ALPINE_RANGES: readonly AlpineRangeSpec[] = Object.freeze([
  { id: 'alpine-main', name: 'Alpine Main Crest', category: 'alpine', lat1: 46.1, lng1: 6.8, lat2: 47.15, lng2: 13.2, halfWidth: 0.42 },
  { id: 'engadin', name: 'Engadin Alps', category: 'alpine', lat1: 46.4, lng1: 9.4, lat2: 46.85, lng2: 10.65, halfWidth: 0.24 },
  { id: 'valais', name: 'Valais Alps', category: 'alpine', lat1: 46.15, lng1: 7.15, lat2: 46.58, lng2: 8.45, halfWidth: 0.22 },
  { id: 'karwendel', name: 'Karwendel', category: 'alpine', lat1: 47.15, lng1: 10.65, lat2: 47.5, lng2: 12.15, halfWidth: 0.22 },
  { id: 'dolomites', name: 'Dolomites', category: 'alpine', lat1: 46.35, lng1: 11.2, lat2: 46.65, lng2: 12.35, halfWidth: 0.24 },
  { id: 'jura', name: 'Jura Mountains', category: 'mittelgebirge', lat1: 46.42, lng1: 6.08, lat2: 47.42, lng2: 7.45, halfWidth: 0.14 },
  { id: 'black-forest', name: 'Black Forest', category: 'mittelgebirge', lat1: 47.72, lng1: 7.98, lat2: 48.68, lng2: 8.28, halfWidth: 0.16 },
  { id: 'swabian-alb', name: 'Swabian Alb', category: 'mittelgebirge', lat1: 48.12, lng1: 8.75, lat2: 48.92, lng2: 10.42, halfWidth: 0.18 },
  { id: 'vosges', name: 'Vosges', category: 'mittelgebirge', lat1: 47.82, lng1: 6.95, lat2: 48.55, lng2: 7.25, halfWidth: 0.15 },
]);

/**
 * Major Alpine and Prealpine lakes anchored identically to forecast thermal suppression cutouts
 * so transparent cutouts align cleanly over the relief basemap under multiply blend.
 */
export const ALPINE_LAKES: readonly AlpineLakeSpec[] = Object.freeze([
  { kind: 'ellipse', id: 'constance', name: 'Lake Constance', group: 'swiss', centerLat: 47.62, centerLng: 9.42, radiusLat: 0.12, radiusLng: 0.28 },
  { kind: 'ellipse', id: 'geneva', name: 'Lake Geneva', group: 'swiss', centerLat: 46.43, centerLng: 6.52, radiusLat: 0.11, radiusLng: 0.3 },
  { kind: 'ellipse', id: 'neuchatel', name: 'Lake Neuchatel', group: 'swiss', centerLat: 46.9, centerLng: 6.89, radiusLat: 0.055, radiusLng: 0.095 },
  { kind: 'ellipse', id: 'zurich', name: 'Lake Zurich', group: 'swiss', centerLat: 47.25, centerLng: 8.68, radiusLat: 0.065, radiusLng: 0.11 },
  { kind: 'segment', id: 'maggiore', name: 'Lake Maggiore', group: 'italian', lat1: 45.74, lng1: 8.58, lat2: 46.16, lng2: 8.78, halfWidth: 0.065 },
  { kind: 'segment', id: 'como', name: 'Lake Como', group: 'italian', lat1: 45.82, lng1: 9.27, lat2: 46.16, lng2: 9.38, halfWidth: 0.065 },
  { kind: 'segment', id: 'garda', name: 'Lake Garda', group: 'italian', lat1: 45.46, lng1: 10.63, lat2: 45.88, lng2: 10.84, halfWidth: 0.085 },
]);

/** Major Alpine & flanking valleys/grabens for subtle cartographic relief carving. */
export const ALPINE_VALLEYS: readonly ValleySpec[] = Object.freeze([
  { id: 'rhine-graben', name: 'Upper Rhine Graben', lat1: 47.65, lng1: 7.6, lat2: 49.35, lng2: 8.2, halfWidth: 0.16 },
  { id: 'rhone-valley', name: 'Rhone Valley', lat1: 46.12, lng1: 7.05, lat2: 46.5, lng2: 8.32, halfWidth: 0.07 },
  { id: 'inn-valley', name: 'Inn Valley', lat1: 46.52, lng1: 9.85, lat2: 47.42, lng2: 12.1, halfWidth: 0.08 },
]);

/** Clean national/regional border polylines anchored to WGS84 (from WF-2 UI mock). */
export const ALPINE_BORDERS: readonly BorderPolyline[] = Object.freeze([
  {
    id: 'ch',
    name: 'Switzerland',
    points: [
      [47.56, 7.59],
      [47.62, 8.22],
      [47.8, 8.58],
      [47.66, 9.18],
      [47.49, 9.6],
      [47.06, 9.55],
      [46.92, 10.48],
      [46.53, 10.46],
      [46.23, 10.05],
      [45.82, 9.02],
      [46.15, 8.42],
      [45.92, 7.7],
      [45.9, 7.05],
      [46.2, 6.12],
      [46.5, 6.08],
      [47.05, 6.65],
      [47.42, 7.02],
      [47.56, 7.59],
    ],
  },
  {
    id: 'de-south',
    name: 'Southern Germany',
    points: [
      [47.56, 7.59],
      [48.98, 8.22],
      [49.65, 9.0],
      [49.55, 11.1],
      [48.85, 13.6],
      [47.72, 12.95],
      [47.42, 11.15],
      [47.55, 9.68],
    ],
  },
  {
    id: 'at-west',
    name: 'Western Austria',
    points: [
      [47.42, 11.15],
      [47.72, 12.95],
      [47.5, 14.8],
      [46.6, 14.6],
      [46.65, 12.2],
      [46.85, 10.5],
      [47.06, 9.55],
    ],
  },
]);

/** Canonical reference cities for optional map label overlay (from WF-2 UI mock). */
export const ALPINE_CITIES: readonly CityLabel[] = Object.freeze([
  { name: 'Zurich', lat: 47.37, lng: 8.54 },
  { name: 'Bern', lat: 46.95, lng: 7.45 },
  { name: 'Geneva', lat: 46.2, lng: 6.14 },
  { name: 'Basel', lat: 47.56, lng: 7.59 },
  { name: 'Munich', lat: 48.14, lng: 11.58 },
  { name: 'Stuttgart', lat: 48.78, lng: 9.18 },
  { name: 'Innsbruck', lat: 47.26, lng: 11.4 },
  { name: 'Milan', lat: 45.46, lng: 9.19 },
  { name: 'Bolzano', lat: 46.5, lng: 11.35 },
  { name: 'Salzburg', lat: 47.8, lng: 13.05 },
]);

function lakeField(lat: number, lng: number, lake: AlpineLakeSpec): number {
  if (lake.kind === 'ellipse') {
    return lakeCutoutEllipse(lat, lng, lake.centerLat, lake.centerLng, lake.radiusLat, lake.radiusLng);
  }
  return lakeCutoutSegment(lat, lng, lake.lat1, lake.lng1, lake.lat2, lake.lng2, lake.halfWidth);
}

/**
 * Evaluates the deterministic Alpine elevation, mountain ridge envelopes, lake mask, and valley mask
 * at a WGS84 coordinate using identical geographic parameters to the forecast grid terrain model.
 */
export function sampleAlpineSurface(lat: number, lng: number): AlpineSurfaceSample {
  let alpineRelief = 0;
  let mittelgebirge = 0;
  for (let i = 0; i < ALPINE_RANGES.length; i++) {
    const r = ALPINE_RANGES[i];
    const v = ridgeSegment(lat, lng, r.lat1, r.lng1, r.lat2, r.lng2, r.halfWidth);
    if (r.category === 'alpine') {
      if (v > alpineRelief) alpineRelief = v;
    } else if (v > mittelgebirge) {
      mittelgebirge = v;
    }
  }

  let swissLakes = 0;
  let italianLakes = 0;
  for (let i = 0; i < ALPINE_LAKES.length; i++) {
    const lake = ALPINE_LAKES[i];
    const v = lakeField(lat, lng, lake);
    if (lake.group === 'swiss') {
      if (v > swissLakes) swissLakes = v;
    } else if (v > italianLakes) {
      italianLakes = v;
    }
  }
  const lakeMask = Math.max(swissLakes, italianLakes);

  const rhineGraben = ridgeSegment(
    lat,
    lng,
    ALPINE_VALLEYS[0].lat1,
    ALPINE_VALLEYS[0].lng1,
    ALPINE_VALLEYS[0].lat2,
    ALPINE_VALLEYS[0].lng2,
    ALPINE_VALLEYS[0].halfWidth,
  );
  const rhoneValley = ridgeSegment(
    lat,
    lng,
    ALPINE_VALLEYS[1].lat1,
    ALPINE_VALLEYS[1].lng1,
    ALPINE_VALLEYS[1].lat2,
    ALPINE_VALLEYS[1].lng2,
    ALPINE_VALLEYS[1].halfWidth,
  );
  const innValley = ridgeSegment(
    lat,
    lng,
    ALPINE_VALLEYS[2].lat1,
    ALPINE_VALLEYS[2].lng1,
    ALPINE_VALLEYS[2].lat2,
    ALPINE_VALLEYS[2].lng2,
    ALPINE_VALLEYS[2].halfWidth,
  );
  const poInversion = lat < 45.85 ? clamp((45.85 - lat) / 0.55, 0, 1) : 0;

  const elevNoise = fbm(lng * 3.1, lat * 4.2);
  // Subtle higher-frequency micro-ridge texture for crisp hillshade facets
  const microDetail = (valNoise(lng * 14.5 + 3.7, lat * 18.2 + 5.1) - 0.5) * 180 * alpineRelief;

  let elev =
    340 +
    1650 * alpineRelief * (0.65 + 0.55 * elevNoise) +
    420 * mittelgebirge * (0.75 + 0.35 * elevNoise) +
    microDetail;

  // Subtle carved alpine valleys (Rhone / Inn) without distorting ridge alignment
  const alpineValleyCarve = Math.max(rhoneValley, innValley) * 0.22;
  elev = elev * (1 - alpineValleyCarve) + 620 * alpineValleyCarve;

  const swissBlend = 0.88 * swissLakes;
  elev = elev * (1 - swissBlend) + 390 * swissBlend;

  const italianBlend = 0.85 * italianLakes;
  elev = elev * (1 - italianBlend) + 175 * italianBlend;

  const poBlend = 0.72 * poInversion;
  elev = elev * (1 - poBlend) + 140 * poBlend;

  const rhineBlend = 0.45 * rhineGraben;
  elev = elev * (1 - rhineBlend) + 210 * rhineBlend;

  const valleyMask = clamp(Math.max(rhineGraben, poInversion * 0.85, rhoneValley * 0.7, innValley * 0.7), 0, 1);

  return {
    elevationM: clamp(elev, 80, 4200),
    alpineRelief,
    mittelgebirge,
    lakeMask,
    valleyMask,
  };
}
