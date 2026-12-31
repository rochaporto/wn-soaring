import type { ViewportState } from '../../contracts/basemap';
import {
  DOMAIN_TILE_BOUNDS,
  DOMAIN_TILE_Z,
  latToTileY,
  lonToTileX,
  tileXToLon,
  tileYToLat,
} from '../../domain/geo';

const MAX_MERCATOR_LAT = 85.05112877980659;
const BASE_TILE_PX = 256;

const DOMAIN_MIN_TILE_X = DOMAIN_TILE_BOUNDS.minX;
const DOMAIN_MAX_TILE_X_EDGE = DOMAIN_TILE_BOUNDS.maxX + 1;
const DOMAIN_MIN_TILE_Y = DOMAIN_TILE_BOUNDS.minY;
const DOMAIN_MAX_TILE_Y_EDGE = DOMAIN_TILE_BOUNDS.maxY + 1;
const DOMAIN_TILE_COLS = DOMAIN_MAX_TILE_X_EDGE - DOMAIN_MIN_TILE_X;
const DOMAIN_TILE_ROWS = DOMAIN_MAX_TILE_Y_EDGE - DOMAIN_MIN_TILE_Y;

export interface ViewportMetrics {
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
  readonly tilePx: number;
  readonly centerTileX: number;
  readonly centerTileY: number;
  readonly clampedCenterLat: number;
  readonly clampedCenterLng: number;
  readonly domainLeft: number;
  readonly domainTop: number;
  readonly domainWidth: number;
  readonly domainHeight: number;
}

export function validateViewportState(viewport: ViewportState): void {
  if (
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    throw new RangeError(
      `Invalid viewport dimensions: expected positive finite width/height, got ${String(viewport.width)}x${String(viewport.height)}`,
    );
  }
  if (!Number.isFinite(viewport.zoom) || viewport.zoom <= 0) {
    throw new RangeError(`Invalid viewport zoom: expected positive finite number, got ${String(viewport.zoom)}`);
  }
  if (
    !Number.isFinite(viewport.centerLat) ||
    viewport.centerLat < -MAX_MERCATOR_LAT ||
    viewport.centerLat > MAX_MERCATOR_LAT
  ) {
    throw new RangeError(`Invalid viewport centerLat: got ${String(viewport.centerLat)}`);
  }
  if (!Number.isFinite(viewport.centerLng) || viewport.centerLng < -180 || viewport.centerLng > 180) {
    throw new RangeError(`Invalid viewport centerLng: got ${String(viewport.centerLng)}`);
  }
}

/**
 * Computes edge-clamped EPSG:3857 Web Mercator viewport metrics anchored to z=7 tiles 65..69 x 43..46
 * (outer edges 65..70 x 43..47). Guarantees minimum cover scaling with zero blank viewport voids.
 */
export function computeViewportMetrics(viewport: ViewportState): ViewportMetrics {
  validateViewportState(viewport);

  const { width, height, zoom } = viewport;
  const minCoverTilePx = Math.max(width / DOMAIN_TILE_COLS, height / DOMAIN_TILE_ROWS);
  const requestedTilePx = BASE_TILE_PX * 2 ** (zoom - DOMAIN_TILE_Z);
  const tilePx = Math.max(minCoverTilePx, requestedTilePx);

  const halfTileW = (width * 0.5) / tilePx;
  const halfTileH = (height * 0.5) / tilePx;

  let centerTileX = lonToTileX(viewport.centerLng, DOMAIN_TILE_Z);
  let centerTileY = latToTileY(viewport.centerLat, DOMAIN_TILE_Z);

  const minCx = DOMAIN_MIN_TILE_X + halfTileW;
  const maxCx = DOMAIN_MAX_TILE_X_EDGE - halfTileW;
  const minCy = DOMAIN_MIN_TILE_Y + halfTileH;
  const maxCy = DOMAIN_MAX_TILE_Y_EDGE - halfTileH;

  centerTileX =
    minCx >= maxCx
      ? (DOMAIN_MIN_TILE_X + DOMAIN_MAX_TILE_X_EDGE) * 0.5
      : Math.max(minCx, Math.min(maxCx, centerTileX));
  centerTileY =
    minCy >= maxCy
      ? (DOMAIN_MIN_TILE_Y + DOMAIN_MAX_TILE_Y_EDGE) * 0.5
      : Math.max(minCy, Math.min(maxCy, centerTileY));

  const domainLeft = width * 0.5 + (DOMAIN_MIN_TILE_X - centerTileX) * tilePx;
  const domainTop = height * 0.5 + (DOMAIN_MIN_TILE_Y - centerTileY) * tilePx;
  const domainWidth = DOMAIN_TILE_COLS * tilePx;
  const domainHeight = DOMAIN_TILE_ROWS * tilePx;

  return {
    width,
    height,
    zoom,
    tilePx,
    centerTileX,
    centerTileY,
    clampedCenterLat: tileYToLat(centerTileY, DOMAIN_TILE_Z),
    clampedCenterLng: tileXToLon(centerTileX, DOMAIN_TILE_Z),
    domainLeft,
    domainTop,
    domainWidth,
    domainHeight,
  };
}

/** Projects a WGS84 coordinate into viewport canvas pixel coordinates. */
export function latLngToViewportPx(lat: number, lng: number, metrics: ViewportMetrics): { x: number; y: number } {
  const tx = lonToTileX(lng, DOMAIN_TILE_Z);
  const ty = latToTileY(lat, DOMAIN_TILE_Z);
  return {
    x: metrics.width * 0.5 + (tx - metrics.centerTileX) * metrics.tilePx,
    y: metrics.height * 0.5 + (ty - metrics.centerTileY) * metrics.tilePx,
  };
}

/** Inverse-projects viewport canvas pixel coordinates back into WGS84 (lat, lng). */
export function viewportPxToLatLng(x: number, y: number, metrics: ViewportMetrics): { lat: number; lng: number } {
  const tx = metrics.centerTileX + (x - metrics.width * 0.5) / metrics.tilePx;
  const ty = metrics.centerTileY + (y - metrics.height * 0.5) / metrics.tilePx;
  return {
    lat: tileYToLat(ty, DOMAIN_TILE_Z),
    lng: tileXToLon(tx, DOMAIN_TILE_Z),
  };
}
