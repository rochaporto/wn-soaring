import type { ViewportState } from '../../contracts/basemap';
import type { GeoBounds } from '../../contracts/forecast';
import {
  DOMAIN_BOUNDS,
  DOMAIN_TILE_Z,
  latToTileY,
  lonToTileX,
  tileXToLon,
  tileYToLat,
} from '../../domain/geo';

export const MIN_MAP_ZOOM = 7.0;
export const MAX_MAP_ZOOM = 11.0;
export const DEFAULT_MAP_ZOOM = DOMAIN_TILE_Z;
export const ZOOM_BUTTON_STEP = 0.5;

const BASE_TILE_PX = 256;
const COVER_EPSILON = 1 + 1e-4;
const CLAMP_EPSILON = 1e-9;

export interface ViewportMetrics {
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
  readonly minZoom: number;
  readonly zoomScale: number;
  readonly tilePx: number;
  readonly minCoverTilePx: number;
  readonly cx: number;
  readonly cy: number;
  readonly centerLat: number;
  readonly centerLng: number;
  readonly bounds: GeoBounds;
  readonly mosaicMinX: number;
  readonly mosaicMaxX: number;
  readonly mosaicMinY: number;
  readonly mosaicMaxY: number;
  readonly mosaicLeft: number;
  readonly mosaicTop: number;
  readonly mosaicWidth: number;
  readonly mosaicHeight: number;
}

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export interface GeoPoint {
  readonly lat: number;
  readonly lng: number;
}

export interface VisibleTile {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
  readonly size: number;
}

function assertFinite(name: string, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`Expected finite number for ${name}, got ${String(value)}`);
  }
}

function assertValidBounds(bounds: GeoBounds): void {
  assertFinite('bounds.west', bounds.west);
  assertFinite('bounds.east', bounds.east);
  assertFinite('bounds.south', bounds.south);
  assertFinite('bounds.north', bounds.north);
  if (bounds.east <= bounds.west || bounds.north <= bounds.south) {
    throw new RangeError(
      `Invalid GeoBounds: west=${bounds.west}, east=${bounds.east}, south=${bounds.south}, north=${bounds.north}`,
    );
  }
}

export function clampZoom(zoom: number): number {
  assertFinite('zoom', zoom);
  return Math.min(MAX_MAP_ZOOM, Math.max(MIN_MAP_ZOOM, zoom));
}

export function computeViewportMetrics(
  viewport: ViewportState,
  bounds: GeoBounds = DOMAIN_BOUNDS,
): ViewportMetrics {
  assertFinite('viewport.width', viewport.width);
  assertFinite('viewport.height', viewport.height);
  assertFinite('viewport.centerLat', viewport.centerLat);
  assertFinite('viewport.centerLng', viewport.centerLng);
  assertValidBounds(bounds);

  if (viewport.width <= 0 || viewport.height <= 0) {
    throw new RangeError(
      `Viewport dimensions must be positive: got ${viewport.width}x${viewport.height}`,
    );
  }

  const mosaicMinX = lonToTileX(bounds.west, DOMAIN_TILE_Z);
  const mosaicMaxX = lonToTileX(bounds.east, DOMAIN_TILE_Z);
  const mosaicMinY = latToTileY(bounds.north, DOMAIN_TILE_Z);
  const mosaicMaxY = latToTileY(bounds.south, DOMAIN_TILE_Z);

  const mosaicTilesX = mosaicMaxX - mosaicMinX;
  const mosaicTilesY = mosaicMaxY - mosaicMinY;

  // Standard 256px Web Mercator tile scale with minimum cover-scale clamping (zero blank voids).
  // Elevate effective minZoom & zoom to the cover scale so the first zoom-in step scales immediately.
  const minCoverTilePx = Math.max(viewport.width / mosaicTilesX, viewport.height / mosaicTilesY) * COVER_EPSILON;
  const coverZoom = DOMAIN_TILE_Z + Math.log2(minCoverTilePx / BASE_TILE_PX);
  const minZoom = Math.min(MAX_MAP_ZOOM, Math.max(MIN_MAP_ZOOM, coverZoom));
  const zoom = Math.min(MAX_MAP_ZOOM, Math.max(minZoom, clampZoom(viewport.zoom)));
  const requestedTilePx = BASE_TILE_PX * 2 ** (zoom - DOMAIN_TILE_Z);
  const tilePx = Math.max(minCoverTilePx, requestedTilePx);
  const zoomScale = tilePx / BASE_TILE_PX;

  const halfTileW = (viewport.width * 0.5) / tilePx;
  const halfTileH = (viewport.height * 0.5) / tilePx;

  const rawCx = lonToTileX(viewport.centerLng, DOMAIN_TILE_Z);
  const rawCy = latToTileY(viewport.centerLat, DOMAIN_TILE_Z);

  const minCx = mosaicMinX + halfTileW + CLAMP_EPSILON;
  const maxCx = mosaicMaxX - halfTileW - CLAMP_EPSILON;
  const minCy = mosaicMinY + halfTileH + CLAMP_EPSILON;
  const maxCy = mosaicMaxY - halfTileH - CLAMP_EPSILON;

  const cx = minCx >= maxCx ? (mosaicMinX + mosaicMaxX) * 0.5 : Math.max(minCx, Math.min(maxCx, rawCx));
  const cy = minCy >= maxCy ? (mosaicMinY + mosaicMaxY) * 0.5 : Math.max(minCy, Math.min(maxCy, rawCy));

  const mosaicLeft = viewport.width * 0.5 + (mosaicMinX - cx) * tilePx;
  const mosaicTop = viewport.height * 0.5 + (mosaicMinY - cy) * tilePx;
  const mosaicWidth = mosaicTilesX * tilePx;
  const mosaicHeight = mosaicTilesY * tilePx;

  return {
    width: viewport.width,
    height: viewport.height,
    zoom,
    minZoom,
    zoomScale,
    tilePx,
    minCoverTilePx,
    cx,
    cy,
    centerLat: tileYToLat(cy, DOMAIN_TILE_Z),
    centerLng: tileXToLon(cx, DOMAIN_TILE_Z),
    bounds,
    mosaicMinX,
    mosaicMaxX,
    mosaicMinY,
    mosaicMaxY,
    mosaicLeft,
    mosaicTop,
    mosaicWidth,
    mosaicHeight,
  };
}

export function latLngToScreen(lat: number, lng: number, metrics: ViewportMetrics): ScreenPoint {
  assertFinite('lat', lat);
  assertFinite('lng', lng);
  const tx = lonToTileX(lng, DOMAIN_TILE_Z);
  const ty = latToTileY(lat, DOMAIN_TILE_Z);
  return {
    x: metrics.width * 0.5 + (tx - metrics.cx) * metrics.tilePx,
    y: metrics.height * 0.5 + (ty - metrics.cy) * metrics.tilePx,
  };
}

export function screenToLatLng(x: number, y: number, metrics: ViewportMetrics): GeoPoint {
  assertFinite('x', x);
  assertFinite('y', y);
  const tx = metrics.cx + (x - metrics.width * 0.5) / metrics.tilePx;
  const ty = metrics.cy + (y - metrics.height * 0.5) / metrics.tilePx;
  return {
    lat: tileYToLat(ty, DOMAIN_TILE_Z),
    lng: tileXToLon(tx, DOMAIN_TILE_Z),
  };
}

export function zoomViewportAtCursor(
  viewport: ViewportState,
  nextZoom: number,
  cursorX: number,
  cursorY: number,
  bounds: GeoBounds = DOMAIN_BOUNDS,
): ViewportMetrics {
  assertFinite('cursorX', cursorX);
  assertFinite('cursorY', cursorY);
  const clampedNextZoom = clampZoom(nextZoom);

  const before = computeViewportMetrics(viewport, bounds);
  const anchor = screenToLatLng(cursorX, cursorY, before);
  const nextScale = computeViewportMetrics(
    {
      ...viewport,
      centerLat: before.centerLat,
      centerLng: before.centerLng,
      zoom: clampedNextZoom,
    },
    bounds,
  );

  const anchorTx = lonToTileX(anchor.lng, DOMAIN_TILE_Z);
  const anchorTy = latToTileY(anchor.lat, DOMAIN_TILE_Z);

  const targetCx = anchorTx - (cursorX - before.width * 0.5) / nextScale.tilePx;
  const targetCy = anchorTy - (cursorY - before.height * 0.5) / nextScale.tilePx;

  return computeViewportMetrics(
    {
      width: before.width,
      height: before.height,
      zoom: clampedNextZoom,
      centerLat: tileYToLat(targetCy, DOMAIN_TILE_Z),
      centerLng: tileXToLon(targetCx, DOMAIN_TILE_Z),
    },
    bounds,
  );
}

export function panViewportByPixels(
  viewport: ViewportState,
  deltaX: number,
  deltaY: number,
  bounds: GeoBounds = DOMAIN_BOUNDS,
): ViewportMetrics {
  assertFinite('deltaX', deltaX);
  assertFinite('deltaY', deltaY);

  const before = computeViewportMetrics(viewport, bounds);
  const nextCx = before.cx - deltaX / before.tilePx;
  const nextCy = before.cy - deltaY / before.tilePx;

  return computeViewportMetrics(
    {
      width: before.width,
      height: before.height,
      zoom: before.zoom,
      centerLat: tileYToLat(nextCy, DOMAIN_TILE_Z),
      centerLng: tileXToLon(nextCx, DOMAIN_TILE_Z),
    },
    bounds,
  );
}

export function computeVisibleTiles(metrics: ViewportMetrics): readonly VisibleTile[] {
  const tileZ = Math.min(Math.floor(MAX_MAP_ZOOM), Math.max(Math.floor(MIN_MAP_ZOOM), Math.floor(metrics.zoom)));
  const zFactor = 2 ** (tileZ - DOMAIN_TILE_Z);
  const maxIndex = 2 ** tileZ - 1;
  const size = metrics.tilePx / zFactor;

  const halfW = (metrics.width * 0.5) / metrics.tilePx;
  const halfH = (metrics.height * 0.5) / metrics.tilePx;

  const minX = Math.max(0, Math.floor((metrics.cx - halfW) * zFactor));
  const maxX = Math.min(maxIndex, Math.floor((metrics.cx + halfW) * zFactor));
  const minY = Math.max(0, Math.floor((metrics.cy - halfH) * zFactor));
  const maxY = Math.min(maxIndex, Math.floor((metrics.cy + halfH) * zFactor));

  const tiles: VisibleTile[] = [];
  for (let y = minY; y <= maxY; y += 1) {
    const top = metrics.height * 0.5 + (y / zFactor - metrics.cy) * metrics.tilePx;
    for (let x = minX; x <= maxX; x += 1) {
      const left = metrics.width * 0.5 + (x / zFactor - metrics.cx) * metrics.tilePx;
      tiles.push({ z: tileZ, x, y, left, top, size });
    }
  }
  return tiles;
}

export function toViewportState(metrics: ViewportMetrics): ViewportState {
  return {
    centerLat: metrics.centerLat,
    centerLng: metrics.centerLng,
    zoom: metrics.zoom,
    width: metrics.width,
    height: metrics.height,
  };
}
