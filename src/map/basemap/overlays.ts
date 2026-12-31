import {
  ALPINE_BORDERS,
  ALPINE_CITIES,
  RELIEF_DOMAIN_BOUNDS,
  type BorderPolyline,
  type CityLabel,
} from '../../assets/alpine-relief';
import type { BasemapBackend, BasemapLayoutConfig, BasemapStyle, ViewportState } from '../../contracts/basemap';
import type { Airfield, GeoBounds, ThemeMode } from '../../contracts/forecast';
import { CANONICAL_AIRFIELDS } from '../../domain/geo';
import { computeViewportMetrics, latLngToViewportPx, type ViewportMetrics } from './viewport';

export interface ReliefVisualAdaptation {
  readonly cssFilter: string;
  readonly canvasBackground: string;
  readonly useMultiplyBlend: boolean;
  readonly onDarkSurface: boolean;
}

export interface BordersOverlayOptions {
  readonly theme: ThemeMode;
  readonly style?: BasemapStyle;
  readonly borders?: readonly BorderPolyline[];
  readonly cities?: readonly CityLabel[];
}

export interface DomainOutlineOptions {
  readonly theme: ThemeMode;
  readonly bounds?: GeoBounds;
}

export interface AirfieldOverlayOptions {
  readonly theme: ThemeMode;
  readonly airfields?: readonly Airfield[];
  readonly selectedAirfieldId?: string | null;
}

export interface MapFeatureOverlayOptions {
  readonly showBorders: boolean;
  readonly showDomainOutline: boolean;
  readonly showAirfields?: boolean;
  readonly selectedAirfieldId?: string | null;
  readonly theme: ThemeMode;
  readonly style?: BasemapStyle;
  readonly domainOutlineBounds?: GeoBounds;
}

export const DEFAULT_MAP_FEATURE_OVERLAY_OPTIONS: MapFeatureOverlayOptions = Object.freeze({
  showBorders: false,
  showDomainOutline: false,
  showAirfields: false,
  selectedAirfieldId: null,
  theme: 'light',
  style: 'terrain',
});

/**
 * Maps BasemapLayoutConfig toggles (showLabels, showBoundary, showAirfields)
 * to independent MapFeatureOverlayOptions.
 */
export function overlayOptionsFromLayoutConfig(
  config: BasemapLayoutConfig,
  theme: ThemeMode,
  selectedAirfieldId: string | null = null,
): MapFeatureOverlayOptions {
  return {
    showBorders: config.showLabels,
    showDomainOutline: config.showBoundary,
    showAirfields: config.showAirfields,
    selectedAirfieldId,
    theme,
    style: config.style,
  };
}

/**
 * Computes light/dark visual adaptation parameters for clean terrain relief and optional live basemaps.
 * Enables multiply-blend compatibility for crisp soaring contours on light terrain/roads surfaces.
 */
export function getReliefVisualAdaptation(
  backend: BasemapBackend,
  style: BasemapStyle,
  theme: ThemeMode,
): ReliefVisualAdaptation {
  const isDark = theme === 'dark';
  const isSatellite = style === 'satellite';
  const onDarkSurface = isDark || isSatellite;
  const useMultiplyBlend = !isDark && !isSatellite;
  const canvasBackground = isDark ? '#111827' : isSatellite ? '#1f2937' : '#e5e7eb';

  if (backend === 'offline-relief') {
    const cssFilter = isSatellite
      ? isDark
        ? 'brightness(0.84) contrast(1.06)'
        : 'none'
      : isDark
        ? 'none'
        : style === 'terrain'
          ? 'saturate(0.92) contrast(1.05)'
          : 'none';
    return { cssFilter, canvasBackground, useMultiplyBlend, onDarkSurface };
  }

  if (backend === 'gmaps') {
    if (isSatellite) {
      return {
        cssFilter: isDark ? 'brightness(0.78) contrast(1.06)' : 'none',
        canvasBackground,
        useMultiplyBlend,
        onDarkSurface,
      };
    }
    if (style === 'terrain') {
      return {
        cssFilter: isDark
          ? 'invert(0.90) hue-rotate(155deg) saturate(0.85) brightness(0.88) contrast(0.98)'
          : 'sepia(0.22) hue-rotate(52deg) saturate(1.30) brightness(1.01) contrast(1.03)',
        canvasBackground,
        useMultiplyBlend,
        onDarkSurface,
      };
    }
    return {
      cssFilter: isDark
        ? 'invert(0.90) hue-rotate(180deg) saturate(0.75) brightness(0.88) contrast(0.96)'
        : 'none',
      canvasBackground,
      useMultiplyBlend,
      onDarkSurface,
    };
  }

  // OpenStreetMap live tiles
  if (isSatellite) {
    return {
      cssFilter: isDark ? 'brightness(0.78) contrast(1.06)' : 'none',
      canvasBackground,
      useMultiplyBlend,
      onDarkSurface,
    };
  }
  return {
    cssFilter: isDark
      ? 'invert(0.90) hue-rotate(180deg) saturate(0.75) brightness(0.88) contrast(0.96)'
      : style === 'terrain'
        ? 'saturate(0.92) contrast(1.05)'
        : 'none',
    canvasBackground,
    useMultiplyBlend,
    onDarkSurface,
  };
}

/**
 * Applies clean terrain relief light/dark background fill and optional canvas filter.
 */
export function applyReliefThemeFilter(
  ctx: CanvasRenderingContext2D,
  viewport: Pick<ViewportState, 'width' | 'height'>,
  backend: BasemapBackend,
  style: BasemapStyle,
  theme: ThemeMode,
): ReliefVisualAdaptation {
  const adaptation = getReliefVisualAdaptation(backend, style, theme);
  ctx.fillStyle = adaptation.canvasBackground;
  ctx.fillRect(0, 0, viewport.width, viewport.height);
  if ('filter' in ctx) {
    ctx.filter = adaptation.cssFilter;
  }
  return adaptation;
}

function resolveMetrics(viewport: ViewportState | ViewportMetrics): ViewportMetrics {
  return 'centerTileX' in viewport ? viewport : computeViewportMetrics(viewport);
}

/**
 * Draws optional dashed country borders and reference city labels projected onto the viewport.
 */
export function drawBordersAndCityLabels(
  ctx: CanvasRenderingContext2D,
  viewport: ViewportState | ViewportMetrics,
  options: BordersOverlayOptions,
): void {
  const metrics = resolveMetrics(viewport);
  const style = options.style ?? 'terrain';
  const onDarkSurface = options.theme === 'dark' || style === 'satellite';
  const borders = options.borders ?? ALPINE_BORDERS;
  const cities = options.cities ?? ALPINE_CITIES;

  ctx.save();
  try {
    ctx.strokeStyle = onDarkSurface ? 'rgba(241,245,249,0.48)' : 'rgba(51,65,85,0.45)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 3]);

    for (let i = 0; i < borders.length; i++) {
      const pts = borders[i].points;
      if (pts.length < 2) continue;
      ctx.beginPath();
      for (let j = 0; j < pts.length; j++) {
        const pt = latLngToViewportPx(pts[j][0], pts[j][1], metrics);
        if (j === 0) {
          ctx.moveTo(pt.x, pt.y);
        } else {
          ctx.lineTo(pt.x, pt.y);
        }
      }
      ctx.stroke();
    }

    ctx.setLineDash([]);
    ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = onDarkSurface ? 'rgba(255,255,255,0.85)' : 'rgba(15,23,42,0.78)';

    for (let i = 0; i < cities.length; i++) {
      const city = cities[i];
      const pt = latLngToViewportPx(city.lat, city.lng, metrics);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillText(city.name, pt.x + 5, pt.y + 3);
    }
  } finally {
    ctx.restore();
  }
}

const DOMAIN_OUTLINE_LINE_WIDTH = 1.5;

function intersectGeoBounds(a: GeoBounds, b: GeoBounds): GeoBounds | null {
  const west = Math.max(a.west, b.west);
  const east = Math.min(a.east, b.east);
  const south = Math.max(a.south, b.south);
  const north = Math.min(a.north, b.north);
  if (west >= east || south >= north) {
    return null;
  }
  return { west, east, south, north };
}

/**
 * Draws the optional dashed forecast domain outline clipped to the covered EPSG:3857 z=7 domain
 * (`RELIEF_DOMAIN_BOUNDS`) and inset by half the stroke width so domain boundaries remain visible
 * inside the edge-clamped viewport rather than clipped off-canvas.
 */
export function drawDomainOutline(
  ctx: CanvasRenderingContext2D,
  viewport: ViewportState | ViewportMetrics,
  options: DomainOutlineOptions,
): void {
  const metrics = resolveMetrics(viewport);
  const requestedBounds = options.bounds ?? RELIEF_DOMAIN_BOUNDS;
  const bounds = intersectGeoBounds(requestedBounds, RELIEF_DOMAIN_BOUNDS);
  if (!bounds) {
    return;
  }
  const nw = latLngToViewportPx(bounds.north, bounds.west, metrics);
  const se = latLngToViewportPx(bounds.south, bounds.east, metrics);
  const rawW = se.x - nw.x;
  const rawH = se.y - nw.y;
  if (rawW <= 0 || rawH <= 0) {
    return;
  }
  const halfStroke = DOMAIN_OUTLINE_LINE_WIDTH * 0.5;
  const insetX = Math.min(halfStroke, rawW * 0.5);
  const insetY = Math.min(halfStroke, rawH * 0.5);

  ctx.save();
  try {
    ctx.strokeStyle = options.theme === 'dark' ? '#93c5fd' : '#1e3a8a';
    ctx.lineWidth = DOMAIN_OUTLINE_LINE_WIDTH;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(nw.x + insetX, nw.y + insetY, rawW - insetX * 2, rawH - insetY * 2);
    ctx.setLineDash([]);
  } finally {
    ctx.restore();
  }
}

/**
 * Draws optional canonical soaring airfield markers with ICAO label pills.
 */
export function drawAirfieldMarkers(
  ctx: CanvasRenderingContext2D,
  viewport: ViewportState | ViewportMetrics,
  options: AirfieldOverlayOptions,
): void {
  const metrics = resolveMetrics(viewport);
  const airfields = options.airfields ?? CANONICAL_AIRFIELDS;
  const dark = options.theme === 'dark';

  ctx.save();
  try {
    for (let i = 0; i < airfields.length; i++) {
      const af = airfields[i];
      const pos = latLngToViewportPx(af.lat, af.lng, metrics);
      const isSelected = af.id === options.selectedAirfieldId;

      ctx.beginPath();
      ctx.arc(pos.x, pos.y, isSelected ? 7 : 5, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#1d4ed8' : '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = isSelected ? '#ffffff' : '#0f172a';
      ctx.stroke();

      ctx.font = `${isSelected ? '700' : '600'} 11px -apple-system, BlinkMacSystemFont, sans-serif`;
      const label = af.id;
      const measured = ctx.measureText(label);
      const labelWidth = Number.isFinite(measured.width) ? measured.width : label.length * 7;
      ctx.fillStyle = dark ? 'rgba(15,23,42,0.88)' : 'rgba(255,255,255,0.92)';
      ctx.fillRect(pos.x + 9, pos.y - 8, labelWidth + 8, 16);
      ctx.fillStyle = dark ? '#f8fafc' : '#0f172a';
      ctx.fillText(label, pos.x + 13, pos.y + 4);
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Draws optional map feature overlays (`showBorders`, `showDomainOutline`, `showAirfields`)
 * independently over the clean terrain relief default. Performs zero drawing calls when all
 * toggles are false.
 */
export function drawMapFeatureOverlays(
  ctx: CanvasRenderingContext2D,
  viewport: ViewportState,
  options: MapFeatureOverlayOptions,
): void {
  if (!options.showBorders && !options.showDomainOutline && !options.showAirfields) {
    return;
  }
  const metrics = computeViewportMetrics(viewport);

  if (options.showBorders) {
    drawBordersAndCityLabels(ctx, metrics, {
      theme: options.theme,
      style: options.style,
    });
  }

  if (options.showDomainOutline) {
    drawDomainOutline(ctx, metrics, {
      theme: options.theme,
      bounds: options.domainOutlineBounds,
    });
  }

  if (options.showAirfields) {
    drawAirfieldMarkers(ctx, metrics, {
      theme: options.theme,
      selectedAirfieldId: options.selectedAirfieldId,
    });
  }
}
