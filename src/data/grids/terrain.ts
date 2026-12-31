import type { TerrainElevationGrid } from '../../contracts/forecast';
import { DAYLIGHT_HOURS, DOMAIN_BOUNDS, gridCellToLatLng } from '../../domain/geo';
import {
  clamp,
  diurnalFactor,
  fbm,
  lakeCutoutEllipse,
  lakeCutoutSegment,
  ridgeSegment,
} from './noise';

/** Canonical 5:4 grid dimensions (32x32 cells per z=7 tile across 65..69 x 43..46). */
export const GRID_WIDTH = 160;
export const GRID_HEIGHT = 128;

export interface StaticGeographyCache {
  readonly width: number;
  readonly height: number;
  readonly cellCount: number;
  readonly lat: Float32Array;
  readonly lng: Float32Array;
  readonly hsurf_m: Uint16Array;
  readonly ridge: Float32Array;
  readonly crest: Float32Array;
  readonly water: Float32Array;
  /** Precomputed diurnal factors per column x 12 daylight hours (col * 12 + hourIdx). */
  readonly colDiurnal: Float32Array;
  readonly colDiurnalPow: Float32Array;
  readonly colBlScale: Float32Array;
  readonly terrainGrid: TerrainElevationGrid;
}

let cachedGeography: StaticGeographyCache | null = null;

function buildStaticGeographyCache(): StaticGeographyCache {
  const width = GRID_WIDTH;
  const height = GRID_HEIGHT;
  const cellCount = width * height;

  const latArr = new Float32Array(cellCount);
  const lngArr = new Float32Array(cellCount);
  const hsurfArr = new Uint16Array(cellCount);
  const ridgeArr = new Float32Array(cellCount);
  const crestArr = new Float32Array(cellCount);
  const waterArr = new Float32Array(cellCount);

  const hourCount = DAYLIGHT_HOURS.length;
  const colDiurnal = new Float32Array(width * hourCount);
  const colDiurnalPow = new Float32Array(width * hourCount);
  const colBlScale = new Float32Array(width * hourCount);

  for (let col = 0; col < width; col++) {
    const { lng } = gridCellToLatLng(col, 0, width, height, DOMAIN_BOUNDS);
    const slopeBias = (9.5 - lng) * 0.16;
    const base = col * hourCount;
    for (let h = 0; h < hourCount; h++) {
      const df = diurnalFactor(DAYLIGHT_HOURS[h], slopeBias);
      const s = Math.sqrt(df);
      colDiurnal[base + h] = df;
      colDiurnalPow[base + h] = s * Math.sqrt(Math.sqrt(s));
      colBlScale[base + h] = 0.28 + 0.72 * df;
    }
  }

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const idx = row * width + col;
      const { lat, lng } = gridCellToLatLng(col, row, width, height, DOMAIN_BOUNDS);

      latArr[idx] = lat;
      lngArr[idx] = lng;

      // 1. Canonical Alpine & Mittelgebirge ridges anchored to WGS84 / EPSG:3857 z=7 domain
      const alpineMain = ridgeSegment(lat, lng, 46.1, 6.8, 47.15, 13.2, 0.42);
      const engadin = ridgeSegment(lat, lng, 46.4, 9.4, 46.85, 10.65, 0.24);
      const valais = ridgeSegment(lat, lng, 46.15, 7.15, 46.58, 8.45, 0.22);
      const karwendel = ridgeSegment(lat, lng, 47.15, 10.65, 47.5, 12.15, 0.22);
      const dolomites = ridgeSegment(lat, lng, 46.35, 11.2, 46.65, 12.35, 0.24);
      const jura = ridgeSegment(lat, lng, 46.42, 6.08, 47.42, 7.45, 0.14);
      const blackForest = ridgeSegment(lat, lng, 47.72, 7.98, 48.68, 8.28, 0.16);
      const swabianAlb = ridgeSegment(lat, lng, 48.12, 8.75, 48.92, 10.42, 0.18);
      const vosges = ridgeSegment(lat, lng, 47.82, 6.95, 48.55, 7.25, 0.15);

      const alpineRelief = Math.max(alpineMain, engadin, valais, karwendel, dolomites);
      const mittelgebirge = Math.max(jura, blackForest, swabianAlb, vosges);
      const ridgeBoost =
        0.55 * engadin +
        0.5 * valais +
        0.54 * karwendel +
        0.44 * dolomites +
        0.48 * swabianAlb +
        0.45 * blackForest +
        0.44 * jura +
        0.34 * vosges;

      ridgeArr[idx] = ridgeBoost;
      crestArr[idx] = alpineRelief;

      // 2. Sharp lake, Rhine Graben & Po Valley thermal suppression cutouts
      const lakeConstance = lakeCutoutEllipse(lat, lng, 47.62, 9.42, 0.12, 0.28);
      const lakeGeneva = lakeCutoutEllipse(lat, lng, 46.43, 6.52, 0.11, 0.3);
      const lakeNeuchatel = lakeCutoutEllipse(lat, lng, 46.9, 6.89, 0.055, 0.095);
      const lakeZurich = lakeCutoutEllipse(lat, lng, 47.25, 8.68, 0.065, 0.11);
      const lakeMaggiore = lakeCutoutSegment(lat, lng, 45.74, 8.58, 46.16, 8.78, 0.065);
      const lakeComo = lakeCutoutSegment(lat, lng, 45.82, 9.27, 46.16, 9.38, 0.065);
      const lakeGarda = lakeCutoutSegment(lat, lng, 45.46, 10.63, 45.88, 10.84, 0.085);
      const rhineGraben = ridgeSegment(lat, lng, 47.65, 7.6, 49.35, 8.2, 0.16);
      const poInversion = lat < 45.85 ? clamp((45.85 - lat) / 0.55, 0, 1) : 0;

      const swissLakes = Math.max(lakeConstance, lakeGeneva, lakeNeuchatel, lakeZurich);
      const italianLakes = Math.max(lakeMaggiore, lakeComo, lakeGarda);

      const waterSuppression = clamp(
        0.95 * lakeConstance +
          0.95 * lakeGeneva +
          0.94 * lakeNeuchatel +
          0.93 * lakeZurich +
          0.94 * lakeMaggiore +
          0.94 * lakeComo +
          0.94 * lakeGarda +
          0.36 * rhineGraben +
          0.68 * poInversion,
        0,
        0.96,
      );
      waterArr[idx] = waterSuppression;

      // 3. Realistic hsurf_m elevation with carved lake & basin floors
      const elevNoise = fbm(lng * 3.1, lat * 4.2);
      let elev =
        340 +
        1650 * alpineRelief * (0.65 + 0.55 * elevNoise) +
        420 * mittelgebirge * (0.75 + 0.35 * elevNoise);

      // Depress terrain cleanly over lakes, Po Valley, and Rhine Graben
      const swissBlend = 0.88 * swissLakes;
      elev = elev * (1 - swissBlend) + 390 * swissBlend;

      const italianBlend = 0.85 * italianLakes;
      elev = elev * (1 - italianBlend) + 175 * italianBlend;

      const poBlend = 0.72 * poInversion;
      elev = elev * (1 - poBlend) + 140 * poBlend;

      const rhineBlend = 0.45 * rhineGraben;
      elev = elev * (1 - rhineBlend) + 210 * rhineBlend;

      hsurfArr[idx] = Math.round(clamp(elev, 80, 4200));
    }
  }

  const terrainGrid: TerrainElevationGrid = Object.freeze({
    width,
    height,
    bounds: DOMAIN_BOUNDS,
    hsurf_m: hsurfArr,
  });

  return {
    width,
    height,
    cellCount,
    lat: latArr,
    lng: lngArr,
    hsurf_m: hsurfArr,
    ridge: ridgeArr,
    crest: crestArr,
    water: waterArr,
    colDiurnal,
    colDiurnalPow,
    colBlScale,
    terrainGrid,
  };
}

export function getStaticGeographyCache(): StaticGeographyCache {
  if (cachedGeography === null) {
    cachedGeography = buildStaticGeographyCache();
  }
  return cachedGeography;
}

/**
 * Returns the cached deterministic Alpine terrain elevation grid (`Uint16Array` hsurf_m)
 * covering EPSG:3857 z=7 tiles 65..69 x 43..46.
 */
export function getStaticTerrainGrid(): TerrainElevationGrid {
  return getStaticGeographyCache().terrainGrid;
}
